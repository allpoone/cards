-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 v16 — 룰렛 '꽝' 칸 완전 제거 (2026-12-09)
--
--  jun님 요청: "룰렛 최소인원이 2명인데 2명인상태에서돌리니까 꽝이하나들어가서 3개로돌리네"
--              "꽝은 이제 그냥 빼줘"
--
--  1) private.chat_event_draw_locked()
--       · 참여자(추첨 가능) 1명 이상이면 인원수와 상관없이 **꽝 칸 없이** 후보 중 랜덤 1명 당첨.
--         (기존: 2명이면 [참여자2 + 꽝1] 3칸 → 꽝이 나올 수 있었음. 이제 2명이면 2칸 룰렛)
--       · 추첨 가능 인원 0명(응모 0명 포함)일 때만 [꽝, 꽝, 꽝] — 당첨자·적립금 없이 회차만 마감.
--       · 반환 blank_slots: 당첨 0 · 꽝(응모 0명) 3 · 꽝(응모는 있으나 추첨 가능 0명) 1.
--  2) public.get_chat_event_state()
--       · last_drawn.blank_slots 도 같은 규칙(참여자 1명 이상 0칸)으로 내려준다.
--
--  최소 인원(👥) 동작은 그대로다 — 최소 인원 미만이면 추첨하지 않고 응모자를 유지한 채 연장.
--  회차·기록·다른 RPC 는 건드리지 않는다.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 추첨 코어 — 참여자 1명 이상이면 꽝 없이 1명 ---------------------------------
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
  v_list  public.chat_event_entries[];
  v_slot  int;
  v_cand  int;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_win   public.chat_event_winners;
  v_wins  int;
  v_link  public.chat_event_user_links;
  v_miss  boolean := false;
  v_min   int := private.chat_event_minutes();
  v_pts   int := private.chat_event_reward_points();   /* 설정된 당첨 포인트 — 다음 회차부터 */
  v_ppl   int := private.chat_event_min_participants(); /* 설정된 최소 인원 — 지금 회차부터 */
  v_ext   int;
  v_ent   int := 0;
begin
  /* 잠금은 호출자(chat_event_auto_extend / admin_draw_chat_event_winner)가 잡는다.
     회차 행에도 FOR UPDATE 를 걸어 동시 폴링이 같은 회차를 두 번 마감하지 못하게 한다. */
  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1
   for update;

  if v_round.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_round');
  end if;

  /* 추첨 가능 인원 = 이 회차 응모자 중 오늘 2회 당첨되지 않은 사람 */
  select count(*) into v_cand
    from public.chat_event_entries e
   where e.round_id = v_round.id
     and (select count(*) from public.chat_event_winners w
           where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

  select count(*) into v_ent
    from public.chat_event_entries
   where round_id = v_round.id;

  /* ── 최소 인원 미만(응모자는 있음): 추첨하지 않고 보류 ────────────────
     응모자를 그대로 두고 이 회차의 시간만큼 타이머를 다시 시작한다.
     (0명은 아래 꽝 마감 — 관리자가 빈 회차를 정리할 수 있게 그대로 둔다) */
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
    /* 0명: [꽝, 꽝, 꽝] — 당첨자·적립금 없이 회차만 마감 */
    v_miss := true;
  else
    /* 참여자 1명 이상: 꽝 칸 없이 후보 중 랜덤 1명 — 2명이면 2칸 룰렛 그대로 1명 당첨 */
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2
     order by random()
     limit 1;
  end if;

  /* ── 꽝: 회차만 마감하고 오늘 당첨자 목록·적립금은 건드리지 않는다 ── */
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

    /* 다음 회차를 곧바로 연다 */
    insert into public.chat_event_rounds (duration_minutes, reward_points, started_at, ends_at, status)
    values (v_min, v_pts, now(), now() + make_interval(mins => v_min), 'active')
    returning * into v_next;

    return jsonb_build_object(
      'ok', true,
      'held', false,
      'miss', true,
      'is_miss', true,
      'reason', 'miss',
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
      /* 응모자 0명이면 [꽝, 꽝, 꽝] 3칸 · 응모자는 있으나 추첨 가능 0명이면 이름 + 꽝 1칸 */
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

  /* ── 당첨: 회차를 먼저 조건부로 마감(중복 방지)한 뒤 당첨 기록 ── */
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

  /* 이미 회원과 연결된 유튜브 계정이면 user_id 만 자동으로 연결한다.
     적립금은 절대 자동 지급하지 않는다 — 사장님이 오픈톡에서 확인한 뒤
     admin.html [지급] 버튼(admin_grant_chat_event_winner)으로 직접 지급한다. */
  select * into v_link
    from public.chat_event_user_links l
   where l.platform_user_id = v_pick.user_key;

  if v_link.user_id is not null then
    update public.chat_event_winners
       set user_id = v_link.user_id
     where id = v_win.id;

    select * into v_win from public.chat_event_winners where id = v_win.id;
  end if;

  select count(*) into v_wins
    from public.chat_event_winners
   where user_key = v_pick.user_key and won_date_kst = v_today;

  /* 다음 회차를 곧바로 연다 — 룰렛이 끝나면 새 타이머가 이미 돌고 있다 */
  insert into public.chat_event_rounds (duration_minutes, reward_points, started_at, ends_at, status)
  values (v_min, v_pts, now(), now() + make_interval(mins => v_min), 'active')
  returning * into v_next;

  return jsonb_build_object(
    'ok', true,
    'held', false,
    'miss', false,
    'is_miss', false,
    'reason', 'win',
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
    /* 룰렛 꽝 칸 수 — 참여자 1명 이상이면 언제나 0칸(꽝 없이 참여자만) */
    'blank_slots', 0,
    'won_at', v_win.won_at,
    'auto_granted', false,
    'points_granted', coalesce(v_win.points_granted, false),
    'linked_phone', v_link.phone,
    'linked_member', v_link.member_name,
    'balance', null,
    'next_round_id', v_next.id,
    'next_round_no', v_next.round_no,
    'next_duration_minutes', v_next.duration_minutes,
    'next_reward_points', v_next.reward_points,
    'next_started_at', v_next.started_at,
    'next_ends_at', v_next.ends_at
  );
end;
$function$;

-- 2) 공개 상태 RPC — last_drawn.blank_slots (참여자 1명 이상 0칸) ----------------
CREATE OR REPLACE FUNCTION public.get_chat_event_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_round    public.chat_event_rounds;
  v_entries  jsonb;
  v_count    int;
  v_winners  jsonb;
  v_last     public.chat_event_winners;
  v_left     int;
  v_drawn    public.chat_event_rounds;
  v_d_entries jsonb;
  v_d_count  int;
  v_rounds   jsonb;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
  v_min      int  := private.chat_event_minutes();
  v_pts      int  := private.chat_event_reward_points();
  v_ppl      int  := private.chat_event_min_participants();
begin
  -- 00:00 도달 시: 최소 인원 미만이면 같은 회차 자동 연장, 이상이면 즉시 자동 추첨 + 다음 회차 시작
  perform private.chat_event_auto_extend();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    v_left := greatest(0, floor(extract(epoch from (v_round.ends_at - now())))::int);

    select coalesce(jsonb_agg(jsonb_build_object('no', t.rn, 'name', t.display_name) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               row_number() over (order by e.created_at, e.id) as rn
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.created_at, e.id
         limit 300
      ) t;

    select count(*) into v_count
      from public.chat_event_entries
     where round_id = v_round.id;
  else
    v_entries := '[]'::jsonb;
    v_count := 0;
    v_left := 0;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', w.display_name,
           'points', w.reward_points,
           'won_at', w.won_at,
           'time', to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI')
         ) order by w.won_at desc), '[]'::jsonb)
    into v_winners
    from (
      select * from public.chat_event_winners
       order by won_at desc
       limit 3
    ) w;

  select * into v_last
    from public.chat_event_winners
   order by won_at desc
   limit 1;

  -- 가장 최근에 추첨이 끝난 회차 (룰렛 연출용 · 꽝 회차도 포함)
  --  새 active 회차가 이미 열려 있어도 방금 마감된 drawn 회차를 계속 내려준다.
  select * into v_drawn
    from public.chat_event_rounds
   where status = 'drawn'
     and winner_name is not null
   order by coalesce(drawn_at, ends_at) desc, round_no desc
   limit 1;

  if v_drawn.id is not null then
    select coalesce(jsonb_agg(x.display_name order by x.rn), '[]'::jsonb)
      into v_d_entries
      from (
        select e.display_name,
               row_number() over (order by e.created_at, e.id) as rn
          from public.chat_event_entries e
         where e.round_id = v_drawn.id
         order by e.created_at, e.id
         limit 120
      ) x;

    select count(*) into v_d_count
      from public.chat_event_entries
     where round_id = v_drawn.id;
  else
    v_d_entries := '[]'::jsonb;
    v_d_count := 0;
  end if;

  /* ── 오늘(KST) 돌아간 회차 전체 — 당첨·꽝 모두, 최신 회차부터 최대 50건 ── */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  t.id,
           'round_no',            t.round_no,
           'drawn_at',            t.at,
           'time',                to_char(t.at at time zone 'Asia/Seoul', 'HH24:MI'),
           'winner_youtube_name', t.winner_name,
           'winner_name',         t.winner_name,
           'winner_user_key',     t.winner_user_key,
           'winner_user_id',      t.member_user_id,
           'is_miss',             t.is_miss,
           'entry_count',         t.entry_count,
           'entries',             t.entries,
           'prize_points',        t.prize_points
         ) order by t.round_no desc), '[]'::jsonb)
    into v_rounds
    from (
      select r.id,
             r.round_no,
             coalesce(r.drawn_at, r.ends_at) as at,
             case when coalesce(r.is_miss, false) or r.winner_name = '꽝'
                  then null else r.winner_name end as winner_name,
             r.winner_user_key,
             coalesce(coalesce(r.is_miss, false) or r.winner_name = '꽝', false) as is_miss,
             r.reward_points as prize_points,
             l.user_id as member_user_id,
             (select count(*) from public.chat_event_entries e where e.round_id = r.id) as entry_count,
             (select coalesce(jsonb_agg(coalesce(nullif(btrim(x.display_name), ''), '시청자')
                                        order by x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries
        from public.chat_event_rounds r
        left join public.chat_event_user_links l
               on l.platform_user_id = r.winner_user_key
       where r.status = 'drawn'
         and (coalesce(r.drawn_at, r.ends_at) at time zone 'Asia/Seoul')::date = v_today
       order by r.round_no desc
       limit 50
    ) t;

  return jsonb_build_object(
    'round', case when v_round.id is null then null else jsonb_build_object(
      'id', v_round.id,
      'round_no', v_round.round_no,
      'status', v_round.status,
      'reward_points', v_round.reward_points,
      'duration_minutes', v_round.duration_minutes,
      'started_at', v_round.started_at,
      'ends_at', v_round.ends_at,
      'seconds_left', v_left,
      'remaining_sec', v_left,
      'timer_running', v_left > 0
    ) end,
    'timer_running', v_left > 0,
    'duration_minutes', coalesce(v_round.duration_minutes, v_min),
    'reward_points', coalesce(v_round.reward_points, v_pts),
    'default_reward_points', v_pts,
    'min_participants', v_ppl,
    'entries', coalesce(v_entries, '[]'::jsonb),
    'entry_count', coalesce(v_count, 0),
    'winners', coalesce(v_winners, '[]'::jsonb),
    'last_win_at', v_last.won_at,
    'last_drawn', case when v_drawn.id is null then null else jsonb_build_object(
      'round_id', v_drawn.id,
      'round_no', v_drawn.round_no,
      'winner_name', v_drawn.winner_name,
      'is_miss', coalesce(v_drawn.is_miss, false),
      'prize_points', v_drawn.reward_points,
      'drawn_at', coalesce(v_drawn.drawn_at, v_drawn.ends_at),
      'entries', coalesce(v_d_entries, '[]'::jsonb),
      'entry_count', coalesce(v_d_count, 0),
      'min_participants', v_ppl,
      /* 룰렛 꽝 칸 수 — 참여자 1명 이상이면 꽝 없이 0칸.
         꽝 회차는 응모자 0명이면 [꽝, 꽝, 꽝] 3칸, 응모자는 있으나 추첨 가능 0명이면 이름 + 꽝 1칸 */
      'blank_slots', case
        when coalesce(v_drawn.is_miss, false) or v_drawn.winner_name = '꽝'
             then case when v_d_count >= 1 then 1 else 3 end
        else 0
      end
    ) end,
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$;

-- 3) 권한 — create or replace 라 기존 GRANT 는 그대로 유지된다 -----------------
grant execute on function public.get_chat_event_state() to anon, authenticated;
