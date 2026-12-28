-- ══════════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 채팅 이벤트 · 게이지 이벤트: 회원 연결된 당첨자 자동 지급 (2026-12-29)
--
--  요청: "채팅이랑 게이지이벤트 회원등록되어있는사람이 당첨되면 자동지급되게 만들어줘"
--
--  바뀌는 것 (함수 2개만 — 지급 금액·소멸·기록 방식은 기존 [지급] 버튼과 100% 동일)
--   1) private.chat_event_draw_locked()  — 정시(채팅) 룰렛 추첨(수동 추첨 · 타이머 자동 추첨)
--   2) private.chat_event_gauge_fire()   — 게이지 보너스 룰렛 발동
--      두 함수 모두 당첨 기록(chat_event_winners)을 만든 직후, 그 유튜브 계정이
--      chat_event_user_links.user_id 로 회원과 연결돼 있으면(회원 등록된 사람)
--      private.chat_event_grant(winner_id) 를 바로 호출해 적립금을 자동 지급한다.
--      (관리자 [지급] 버튼 admin_grant_chat_event_winner 가 부르는 것과 같은 헬퍼)
--
--   · 지급 내용: 당첨 포인트(정시 = 회차 reward_points · 게이지 = chat_event_gauge_points())
--     → point_wallets.balance + point_transactions(kind 'earn', '채팅 이벤트 N회차 당첨 적립')
--     → event_point_lots(source 'chat' / 'gauge', expires_on = 오늘(KST), label
--       '채팅 이벤트' / '채팅 게이지 보너스 룰렛') → 오늘 자정 24:00 소멸, 수량당 5,000P 한도 적용.
--     → chat_event_winners.points_granted = true, granted_at = now().
--   · 중복 지급 방지: chat_event_grant 가 행 잠금(for update) + points_granted 검사.
--     자동 지급 뒤 관리자 화면 [지급] 버튼은 비활성 '지급 완료'로 보이고,
--     RPC 를 직접 불러도 already=true 로 다시 들어가지 않는다.
--   · 회원 미연결(비회원) · 등록되지 않은 유튜브 계정: 예전 그대로 미지급 → 관리자가
--     오픈톡 확인 후 회원 연결 → [지급] 버튼.
--   · 회원 매칭 기준은 기존과 같은 유튜브 채널 ID(chat_event_user_links.platform_user_id)다.
--     닉네임으로 회원을 추정하지 않으므로 동명이인 오지급이 없다(표시 이름만 같은 다른 계정은 미지급).
--   · 과거 미지급 당첨 건은 소급 지급하지 않는다 — 앞으로 일어나는 추첨부터 적용.
--   · 지급 중 오류가 나도 추첨(당첨 기록)은 남기고 미지급으로 둔다(관리자가 [지급] 가능).
--
--  여러 번 실행해도 안전합니다. 기존 회원 지갑 잔액은 이 패치로 변하지 않습니다.
-- ══════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) private.chat_event_draw_locked() — 정시(채팅) 룰렛 추첨 ──────────────────
CREATE OR REPLACE FUNCTION private.chat_event_draw_locked()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_round public.chat_event_rounds;
  v_next  public.chat_event_rounds;
  v_pick  public.chat_event_entries;
  v_cand  int;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_win   public.chat_event_winners;
  v_wins  int;
  v_link  public.chat_event_user_links;
  v_miss  boolean := false;
  v_min   int := private.chat_event_minutes();
  v_pts   int := private.chat_event_reward_points();
  v_ppl   int := private.chat_event_min_participants();
  v_ext   int;
  v_ent   int := 0;
  v_grant jsonb := null;
  v_auto  boolean := false;
  v_bal   int := null;
begin
  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and coalesce(round_kind, 'time') = 'time'
   order by started_at desc
   limit 1
   for update;

  if v_round.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_round');
  end if;

  /* 추첨 가능 인원 = 이 회차 응모자 중 오늘 '정시 룰렛'에 당첨되지 않은 사람 */
  select count(*) into v_cand
    from public.chat_event_entries e
   where e.round_id = v_round.id
     and (select count(*) from public.chat_event_winners w
            join public.chat_event_rounds wr on wr.id = w.round_id
           where w.user_key = e.user_key and w.won_date_kst = v_today
             and coalesce(wr.round_kind, 'time') = 'time') < 1;

  select count(*) into v_ent
    from public.chat_event_entries
   where round_id = v_round.id;

  /* 최소 인원 미만(응모자는 있음): 추첨하지 않고 보류 */
  if v_cand >= 1 and v_cand < v_ppl then
    v_ext := least(greatest(coalesce(v_round.duration_minutes, v_min, 30), 1), 180);

    update public.chat_event_rounds
       set duration_minutes = v_ext,
           ends_at = now() + make_interval(mins => v_ext)
     where id = v_round.id
       and status = 'active'
     returning * into v_round;

    if v_round.id is null then
      return jsonb_build_object('ok', false, 'reason', 'already_drawn');
    end if;

    return jsonb_build_object(
      'ok', true,
      'held', true,
      'miss', false,
      'is_miss', false,
      'reason', 'min_participants',
      'round_id', v_round.id,
      'round_no', v_round.round_no,
      'name', null,
      'candidates', v_cand,
      'entry_count', v_ent,
      'min_participants', v_ppl,
      'duration_minutes', v_round.duration_minutes,
      'ends_at', v_round.ends_at
    );
  end if;

  if v_cand < 1 then
    v_miss := true;
  else
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
              join public.chat_event_rounds wr on wr.id = w.round_id
             where w.user_key = e.user_key and w.won_date_kst = v_today
               and coalesce(wr.round_kind, 'time') = 'time') < 1
     order by (-1 * ln(greatest(random(), 1e-9))) / greatest(coalesce(e.tickets, 1), 1)
     limit 1;
  end if;

  if v_miss then
    update public.chat_event_rounds
       set status = 'drawn',
           winner_user_key = null,
           winner_name = '꽝',
           is_miss = true,
           drawn_at = now()
     where id = v_round.id
       and status = 'active';

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'already_drawn');
    end if;

    insert into public.chat_event_rounds (round_kind, duration_minutes, reward_points, started_at, ends_at, status)
    values ('time', v_min, v_pts, now(), now() + make_interval(mins => v_min), 'active')
    returning * into v_next;

    return jsonb_build_object(
      'ok', true,
      'held', false,
      'miss', true,
      'is_miss', true,
      'reason', 'miss',
      'kind', 'time',
      'winner_id', null,
      'round_id', v_round.id,
      'round_no', v_round.round_no,
      'name', '꽝',
      'user_key', null,
      'points', 0,
      'wins_today', 0,
      'candidates', v_cand,
      'entry_count', v_ent,
      'min_participants', v_ppl,
      'blank_slots', case when v_ent >= 1 then 1 else 3 end,
      'won_at', now(),
      'auto_granted', false,
      'points_granted', false,
      'linked_phone', null,
      'linked_member', null,
      'balance', null,
      'next_round_id', v_next.id,
      'next_round_no', v_next.round_no,
      'next_duration_minutes', v_next.duration_minutes,
      'next_reward_points', v_next.reward_points,
      'next_started_at', v_next.started_at,
      'next_ends_at', v_next.ends_at
    );
  end if;

  update public.chat_event_rounds
     set status = 'drawn',
         winner_user_key = v_pick.user_key,
         winner_name = v_pick.display_name,
         is_miss = false,
         drawn_at = now()
   where id = v_round.id
     and status = 'active';

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_drawn');
  end if;

  insert into public.chat_event_winners (round_id, user_key, display_name, reward_points, won_date_kst)
  values (v_round.id, v_pick.user_key, v_pick.display_name, v_round.reward_points, v_today)
  returning * into v_win;

  select * into v_link
    from public.chat_event_user_links l
   where l.platform_user_id = v_pick.user_key;

  if v_link.user_id is not null then
    update public.chat_event_winners
       set user_id = v_link.user_id
     where id = v_win.id;
    select * into v_win from public.chat_event_winners where id = v_win.id;
  end if;

  /* 회원 등록(chat_event_user_links.user_id 연결)된 유튜브 계정이 당첨되면
     당첨 즉시 적립금을 자동 지급한다 — [지급] 버튼(admin_grant_chat_event_winner)과
     똑같은 헬퍼 private.chat_event_grant 를 그대로 호출한다.
     · 미연결(비회원) 당첨자는 건드리지 않는다 → 예전처럼 미지급 상태, 관리자가 회원 연결 후 [지급].
     · chat_event_grant 는 points_granted 를 확인하므로 다시 [지급]을 눌러도 중복 지급되지 않는다.
     · 지급 중 오류가 나도 추첨(당첨 기록)은 그대로 남기고 미지급으로 둔다(관리자가 수동 지급 가능). */
  if v_win.user_id is not null then
    begin
      v_grant := private.chat_event_grant(v_win.id);
      v_auto  := coalesce((v_grant ->> 'granted')::boolean, false);
      v_bal   := (v_grant ->> 'balance')::int;
    exception when others then
      v_auto  := false;
      v_bal   := null;
    end;
    select * into v_win from public.chat_event_winners where id = v_win.id;
  end if;

  /* 오늘 정시 룰렛 당첨 횟수 */
  select count(*) into v_wins
    from public.chat_event_winners w
    join public.chat_event_rounds wr on wr.id = w.round_id
   where w.user_key = v_pick.user_key
     and w.won_date_kst = v_today
     and coalesce(wr.round_kind, 'time') = 'time';

  insert into public.chat_event_rounds (round_kind, duration_minutes, reward_points, started_at, ends_at, status)
  values ('time', v_min, v_pts, now(), now() + make_interval(mins => v_min), 'active')
  returning * into v_next;

  return jsonb_build_object(
    'ok', true,
    'held', false,
    'miss', false,
    'is_miss', false,
    'reason', 'win',
    'kind', 'time',
    'winner_id', v_win.id,
    'round_id', v_round.id,
    'round_no', v_round.round_no,
    'name', v_pick.display_name,
    'user_key', v_pick.user_key,
    'points', v_round.reward_points,
    'wins_today', v_wins,
    'candidates', v_cand,
    'entry_count', v_ent,
    'min_participants', v_ppl,
    'blank_slots', 0,
    'won_at', v_win.won_at,
    'auto_granted', v_auto,
    'points_granted', coalesce(v_win.points_granted, false),
    'linked_phone', v_link.phone,
    'linked_member', v_link.member_name,
    'balance', v_bal,
    'next_round_id', v_next.id,
    'next_round_no', v_next.round_no,
    'next_duration_minutes', v_next.duration_minutes,
    'next_reward_points', v_next.reward_points,
    'next_started_at', v_next.started_at,
    'next_ends_at', v_next.ends_at
  );
end;
$function$
;

-- ── 2) private.chat_event_gauge_fire(p_cycle_no) — 게이지 보너스 룰렛 ───────────
CREATE OR REPLACE FUNCTION private.chat_event_gauge_fire(p_cycle_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_g       public.chat_event_gauge;
  v_today   date := (now() at time zone 'Asia/Seoul')::date;
  v_pts     int  := private.chat_event_gauge_points();
  v_pick    public.chat_event_gauge_entries;
  v_cand    int  := 0;
  v_ent     int  := 0;
  v_round   public.chat_event_rounds;
  v_win     public.chat_event_winners;
  v_link    public.chat_event_user_links;
  v_miss    boolean := false;
  v_started timestamptz;
  v_min     int := least(greatest(coalesce(private.chat_event_minutes(), 30), 1), 180);
  v_grant   jsonb := null;
  v_auto    boolean := false;
begin
  select * into v_g from public.chat_event_gauge where id = 1 for update;
  if v_g.id is null or coalesce(v_g.cycle_no, 1) <> p_cycle_no then
    /* 같은 판에 두 번 발동하지 않는다(중복 발동 방지) */
    return jsonb_build_object('ok', false, 'reason', 'already_fired');
  end if;
  v_started := coalesce(v_g.started_at, now());

  select count(*) into v_ent
    from public.chat_event_gauge_entries
   where cycle_no = p_cycle_no;

  select count(*) into v_cand
    from public.chat_event_gauge_entries e
   where e.cycle_no = p_cycle_no
     and (select count(*) from public.chat_event_winners w
            join public.chat_event_rounds wr on wr.id = w.round_id
           where w.user_key = e.user_key and w.won_date_kst = v_today
             and wr.round_kind = 'gauge') < 1;

  if v_cand >= 1 then
    /* 표 수(points) 비례 가중치 추첨 — 정시 룰렛과 같은 지수 경쟁 방식 */
    select e.* into v_pick
      from public.chat_event_gauge_entries e
     where e.cycle_no = p_cycle_no
       and (select count(*) from public.chat_event_winners w
              join public.chat_event_rounds wr on wr.id = w.round_id
             where w.user_key = e.user_key and w.won_date_kst = v_today
               and wr.round_kind = 'gauge') < 1
     order by (-1 * ln(greatest(random(), 1e-9))) / greatest(coalesce(e.points, 1), 1)
     limit 1;
    if v_pick.user_key is null then
      v_cand := 0;
      v_miss := true;
    end if;
  else
    v_miss := true;
  end if;

  insert into public.chat_event_rounds
    (round_kind, gauge_cycle, duration_minutes, reward_points, started_at, ends_at, status,
     winner_user_key, winner_name, is_miss, drawn_at)
  values
    ('gauge', p_cycle_no, v_min, v_pts, v_started, now(), 'drawn',
     case when v_miss then null else v_pick.user_key end,
     case when v_miss then '꽝' else v_pick.display_name end,
     v_miss, now())
  returning * into v_round;

  /* 이번 판의 추첨 가능 참여자를 회차 응모자(룰렛 칸)로 복사 — 칸 넓이 ∝ 게이지 기여도 */
  insert into public.chat_event_entries
    (round_id, user_key, display_name, tickets, last_message, last_norm, last_chat_at, created_at)
  select v_round.id,
         e.user_key,
         e.display_name,
         greatest(least(coalesce(e.points, 1), 100000), 1),
         null,
         e.last_norm,
         e.last_chat_at,
         e.created_at
    from public.chat_event_gauge_entries e
   where e.cycle_no = p_cycle_no
     and (select count(*) from public.chat_event_winners w
            join public.chat_event_rounds wr on wr.id = w.round_id
           where w.user_key = e.user_key and w.won_date_kst = v_today
             and wr.round_kind = 'gauge') < 1
   order by e.points desc, e.created_at, e.user_key;

  if not v_miss then
    insert into public.chat_event_winners (round_id, user_key, display_name, reward_points, won_date_kst)
    values (v_round.id, v_pick.user_key, v_pick.display_name, v_pts, v_today)
    returning * into v_win;

    select * into v_link
      from public.chat_event_user_links l
     where l.platform_user_id = v_pick.user_key;

    if v_link.user_id is not null then
      update public.chat_event_winners
         set user_id = v_link.user_id
       where id = v_win.id;
      select * into v_win from public.chat_event_winners where id = v_win.id;
    end if;

    /* 회원 등록(chat_event_user_links.user_id 연결)된 유튜브 계정이 당첨되면
       당첨 즉시 적립금을 자동 지급한다 — 정시 룰렛·[지급] 버튼과 같은 헬퍼를 그대로 호출.
       미연결(비회원) 당첨자는 미지급 상태로 남긴다. 중복 지급은 chat_event_grant 가 막는다. */
    if v_win.user_id is not null then
      begin
        v_grant := private.chat_event_grant(v_win.id);
        v_auto  := coalesce((v_grant ->> 'granted')::boolean, false);
      exception when others then
        v_auto  := false;
      end;
      select * into v_win from public.chat_event_winners where id = v_win.id;
    end if;
  end if;

  /* 게이지 리셋 + 다음 판 시작 */
  update public.chat_event_gauge
     set score         = 0,
         cycle_no      = p_cycle_no + 1,
         started_at    = now(),
         updated_at    = now(),
         last_round_id = v_round.id,
         last_fired_at = now()
   where id = 1;

  /* 오래된 판 참여 기록 정리(최근 50판만 보관) */
  delete from public.chat_event_gauge_entries where cycle_no <= p_cycle_no - 50;

  return jsonb_build_object(
    'ok', true,
    'is_miss', v_miss,
    'miss', v_miss,
    'kind', 'gauge',
    'round_id', v_round.id,
    'round_no', v_round.round_no,
    'winner_id', case when v_miss then null else v_win.id end,
    'name', case when v_miss then '꽝' else v_pick.display_name end,
    'user_key', case when v_miss then null else v_pick.user_key end,
    'points', case when v_miss then 0 else v_pts end,
    'auto_granted', case when v_miss then false else v_auto end,
    'points_granted', case when v_miss then false else coalesce(v_win.points_granted, false) end,
    'candidates', v_cand,
    'entry_count', v_cand,
    'cycle_entry_count', v_ent,
    'blank_slots', case when v_miss then 3 else 0 end,
    'drawn_at', now(),
    'next_cycle_no', p_cycle_no + 1
  );
end;
$function$
;

commit;
