-- ═══════════════════════════════════════════════════════════════════════
-- ⚠️ 이후 v16 `supabase-patch-chat-event-no-blank.sql`(2026-12-09)에서 2명 꽝 칸을 없애고
--    '참여자 1명 이상이면 언제나 꽝 없이 1명 당첨'으로 바뀌었습니다. 이 파일의 4) 추첨 코어와
--    7-1) 상태 RPC 는 v16 적용 전 기준이므로, 다시 실행하면 2명 꽝 규칙이 되살아납니다.
--    DB 반영은 v16 파일을 쓰세요(v16 은 이 파일이 만든 설정·min_participants 함수는 그대로 사용).
-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 v15 — 최소 인원(참여자) 설정 (2026-12-09)
--
--  jun님 요청: "저거 채팅이벤트 최소인원설정도 변경가능하게해줄래??"
--              "그 1명으로 설정하면 1명 있을 때 꽝 없이 그냥 당첨되게"
--
--  1) public.chat_event_config   : min_participants 한 줄 추가(1~50, 기본 1).
--       · 기본 1 = 지금 동작 그대로(응모자 1명 이상이면 추첨).
--  2) private.chat_event_min_participants() : 설정값(1~50 클램프) — 추첨 판단이 모두 이 값을 쓴다.
--  3) public.admin_chat_event_set_min_participants(p_min) : 관리자 [👥 최소 인원] 저장 RPC.
--       · 회차 시간·당첨 포인트와 달리 '규칙'이라 저장 즉시 지금 회차부터 적용된다.
--  4) private.chat_event_draw_locked()
--       · 최소 인원 미만(0명 초과)이면 추첨하지 않고(held) 응모자를 그대로 둔 채
--         이 회차의 시간만큼 타이머를 다시 시작한다.
--       · 최소 인원 1명 + 추첨 가능 1명이면 **꽝 칸 없이 그 1명이 그대로 당첨**(100%).
--       · 2명은 기존 규칙([참여자2 + 꽝1]), 3명 이상은 기존대로 꽝 없이 랜덤 1명.
--       · 반환에 held · min_participants · blank_slots(룰렛 꽝 칸 수) 추가.
--  5) private.chat_event_auto_extend() : 00:00 자동 처리도 '최소 인원' 기준.
--       (미만이면 자동 연장, 이상이면 자동 추첨 → 다음 회차 자동 시작)
--  6) public.admin_start_chat_event_round() : 응모자가 있는데 추첨 가능 인원이
--       최소 인원(최소 2명) 미만이면 응모자를 유지한 채 연장한다(기존 2명 규칙 유지).
--  7) public.get_chat_event_state·admin_chat_event_state : min_participants ·
--       default_min_participants 노출, last_drawn 에 blank_slots 추가(오버레이 룰렛 칸 수).
--
--  기존 회차·기록은 그대로다. 설정값이 1 이면 '1명 꽝 없이 당첨'만 빼고 동작이 이전과 같다.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 설정 표에 최소 인원 컬럼 -------------------------------------------
alter table public.chat_event_config
  add column if not exists min_participants int not null default 1;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.chat_event_config'::regclass
       and conname  = 'chat_event_config_min_participants_range'
  ) then
    alter table public.chat_event_config
      add constraint chat_event_config_min_participants_range check (min_participants between 1 and 50);
  end if;
end $$;

update public.chat_event_config
   set min_participants = 1
 where id = 1
   and (min_participants is null or min_participants < 1 or min_participants > 50);

-- 2) 설정값 읽기 헬퍼 (1~50 클램프) -------------------------------------
create or replace function private.chat_event_min_participants()
returns int
language sql
stable
security definer
set search_path = public, private, pg_temp
as $$
  select least(greatest(coalesce(
           (select c.min_participants from public.chat_event_config c where c.id = 1),
           1), 1), 50);
$$;

-- 3) [최소 인원 저장] RPC — 규칙이라 저장 즉시 지금 회차부터 적용 ---------
create or replace function public.admin_chat_event_set_min_participants(p_min integer)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_ppl      int;
  v_round    public.chat_event_rounds;
  v_entries  int := 0;
  v_cand     int := 0;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
begin
  perform private.assert_admin(null);

  if p_min is null then
    raise exception '최소 인원(명)을 입력해 주세요.' using errcode = 'P0001';
  end if;

  v_ppl := least(greatest(p_min, 1), 50);

  insert into public.chat_event_config (id, min_participants, updated_at)
  values (1, v_ppl, now())
  on conflict (id) do update
     set min_participants = excluded.min_participants,
         updated_at       = now();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    select count(*) into v_entries
      from public.chat_event_entries
     where round_id = v_round.id;

    select count(*) into v_cand
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;
  end if;

  return jsonb_build_object(
    'ok', true,
    'min_participants', v_ppl,
    'default_min_participants', v_ppl,
    'active_round_no', v_round.round_no,
    'active_round_entries', v_entries,
    'active_round_candidates', v_cand,
    'active_round_ends_at', v_round.ends_at
  );
end;
$$;

grant execute on function public.admin_chat_event_set_min_participants(integer) to authenticated;
revoke execute on function public.admin_chat_event_set_min_participants(integer) from public, anon;

-- 4) 추첨 코어 — 최소 인원 · 1명 보장 당첨 ---------------------------------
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
  elsif v_cand >= 3 then
    /* 3명 이상: 꽝 없이 후보 중 랜덤 1명 */
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2
     order by random()
     limit 1;
  elsif v_cand = 1 then
    /* 최소 인원 1명 설정 + 추첨 가능 1명: 꽝 없이 그 1명이 그대로 당첨(100%) */
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2
     order by e.created_at, e.id
     limit 1;
  else
    /* 2명: [참여자1, 참여자2, 꽝] — 3칸 중 하나 */
    select array_agg(e order by e.created_at, e.id) into v_list
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

    v_slot := floor(random() * 3)::int;   -- 0, 1, 2
    if v_slot < v_cand then
      v_pick := v_list[v_slot + 1];
    else
      v_miss := true;                     -- 꽝 칸
    end if;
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
      'blank_slots', 1,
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
    /* 룰렛 꽝 칸 수 — 3명 이상 0칸 · 2명 1칸 · (최소 인원 1명) 1명은 꽝 없이 0칸 */
    'blank_slots', case when v_cand >= 3 then 0 when v_cand = 1 then 0 else 1 end,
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

-- 5) 00:00 자동 처리 — 최소 인원 기준으로 연장/추첨 -----------------------
CREATE OR REPLACE FUNCTION private.chat_event_auto_extend()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_round public.chat_event_rounds;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_cand  int := 0;
  v_ent   int := 0;
  v_draw  jsonb;
  v_min   int;
  v_ppl   int := private.chat_event_min_participants();
begin
  perform pg_advisory_xact_lock(hashtext('apo_chat_event'));

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_round.id is null then
    return jsonb_build_object('extended', false, 'reason', 'no_round');
  end if;

  if v_round.ends_at > now() then
    return jsonb_build_object('extended', false, 'reason', 'running',
                              'round_no', v_round.round_no, 'ends_at', v_round.ends_at);
  end if;

  select count(*) into v_cand
    from public.chat_event_entries e
   where e.round_id = v_round.id
     and (select count(*) from public.chat_event_winners w
           where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

  select count(*) into v_ent
    from public.chat_event_entries
   where round_id = v_round.id;

  /* 최소 인원 미만(0명 포함): 응모자를 그대로 두고 이 회차의 시간만큼 더 — 타이머만 계속 돈다 */
  if v_cand < v_ppl then
    v_min := least(greatest(coalesce(v_round.duration_minutes, private.chat_event_minutes(), 30), 1), 180);
    update public.chat_event_rounds
       set duration_minutes = v_min,
           ends_at = now() + make_interval(mins => v_min)
     where id = v_round.id
       and status = 'active'
       and ends_at <= now()
     returning * into v_round;

    if v_round.id is null then
      return jsonb_build_object('extended', false, 'reason', 'already_closed');
    end if;

    return jsonb_build_object(
      'extended', true,
      'reason', case when v_cand < 1 then 'no_entries' else 'below_min_participants' end,
      'round_no', v_round.round_no,
      'candidates', v_cand,
      'entry_count', v_ent,
      'min_participants', v_ppl,
      'duration_minutes', v_round.duration_minutes,
      'ends_at', v_round.ends_at
    );
  end if;

  /* 최소 인원 이상: 00:00 즉시 자동 추첨 → 마감 후 설정된 시간의 다음 회차 자동 시작 */
  v_draw := private.chat_event_draw_locked();

  if v_draw is null or not coalesce((v_draw ->> 'ok')::boolean, false) then
    return jsonb_build_object('extended', false, 'reason',
                              coalesce(v_draw ->> 'reason', 'draw_failed'),
                              'candidates', v_cand, 'draw', v_draw);
  end if;

  /* 보류(최소 인원)로 돌아온 경우도 회차는 연장된 상태다 */
  if coalesce((v_draw ->> 'held')::boolean, false) then
    return jsonb_build_object(
      'extended', true,
      'reason', 'below_min_participants',
      'candidates', v_cand,
      'entry_count', v_ent,
      'min_participants', v_ppl,
      'round_no', v_draw -> 'round_no',
      'duration_minutes', v_draw -> 'duration_minutes',
      'ends_at', v_draw -> 'ends_at',
      'draw', v_draw
    );
  end if;

  return jsonb_build_object(
    'extended', false,
    'auto_drawn', true,
    'reason', 'auto_drawn',
    'candidates', v_cand,
    'entry_count', v_ent,
    'min_participants', v_ppl,
    'round_no', v_draw -> 'round_no',
    'next_round_no', v_draw -> 'next_round_no',
    'next_ends_at', v_draw -> 'next_ends_at',
    'draw', v_draw
  );
end;
$function$;

-- 6) 새 회차 시작 — 최소 인원(최소 2명) 미만이면 응모자 유지 연장 ----------
CREATE OR REPLACE FUNCTION public.admin_start_chat_event_round(p_duration_minutes integer DEFAULT NULL::integer, p_reward_points integer DEFAULT NULL::integer, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_min   int := least(greatest(coalesce(p_duration_minutes, private.chat_event_minutes(), 30), 1), 180);
  /* 인자가 없으면 [🎁 당첨 포인트] 설정값 — 100~100,000 밖은 다듬는다 */
  v_pt    int := least(greatest(coalesce(p_reward_points, private.chat_event_reward_points(), 5000), 100), 100000);
  /* 응모자를 유지하는 기준 = 최소 인원(설정값)과 기존 2명 중 큰 쪽 */
  v_ppo   int := greatest(2, private.chat_event_min_participants());
  v_round public.chat_event_rounds;
  v_old   public.chat_event_rounds;
  v_pending  int := 0;
  v_cand     int := 0;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
begin
  perform private.assert_admin(null);

  perform pg_advisory_xact_lock(hashtext('apo_chat_event'));

  select * into v_old
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_old.id is not null then
    select count(*) into v_pending
      from public.chat_event_entries
     where round_id = v_old.id;

    select count(*) into v_cand
      from public.chat_event_entries e
     where e.round_id = v_old.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;

    -- 추첨 가능 인원이 최소 인원(최소 2명) 미만이고 응모자가 있으면, 응모자를 날리지 않고 같은 회차를 연장한다.
    if v_pending > 0 and v_cand < v_ppo then
      update public.chat_event_rounds
         set duration_minutes = v_min,
             ends_at = now() + make_interval(mins => v_min)
       where id = v_old.id
       returning * into v_round;

      return jsonb_build_object(
        'ok', true,
        'extended', true,
        'round_no', v_round.round_no,
        'started_at', v_round.started_at,
        'ends_at', v_round.ends_at,
        'duration_minutes', v_round.duration_minutes,
        'reward_points', v_round.reward_points,
        'kept_entries', v_pending,
        'candidates', v_cand,
        'min_participants', private.chat_event_min_participants(),
        'state', public.get_chat_event_state()
      );
    end if;

    if v_pending > 0 and not coalesce(p_force, false) then
      raise exception '아직 추첨하지 않은 응모자 %명이 있습니다. 이 회차를 닫으면 그 응모자로는 추첨할 수 없습니다.', v_pending
        using errcode = 'P0001';
    end if;

    update public.chat_event_rounds
       set status = 'closed'
     where status = 'active';
  end if;

  insert into public.chat_event_rounds (duration_minutes, reward_points, started_at, ends_at, status)
  values (v_min, v_pt, now(), now() + make_interval(mins => v_min), 'active')
  returning * into v_round;

  return jsonb_build_object(
    'ok', true,
    'extended', false,
    'round_no', v_round.round_no,
    'started_at', v_round.started_at,
    'ends_at', v_round.ends_at,
    'duration_minutes', v_round.duration_minutes,
    'reward_points', v_round.reward_points,
    'closed_pending', coalesce(v_pending, 0),
    'candidates', 0,
    'min_participants', private.chat_event_min_participants(),
    'state', public.get_chat_event_state()
  );
end;
$function$;

-- 7-1) 공개 상태 RPC — min_participants · last_drawn.blank_slots -----------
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
      /* 룰렛 꽝 칸 수 — 꽝 회차 1칸 · 3명 이상 0칸 · 1명(최소 인원 1명) 0칸 · 2명 1칸 */
      'blank_slots', case
        when coalesce(v_drawn.is_miss, false) or v_drawn.winner_name = '꽝' then 1
        when v_d_count >= 3 then 0
        when v_d_count <= 1 then 0
        else 1
      end
    ) end,
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$;

-- 7-2) 관리자 상태 RPC — min_participants · default_min_participants --------
CREATE OR REPLACE FUNCTION public.admin_chat_event_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_auto    jsonb;
  v_round   public.chat_event_rounds;
  v_entries jsonb;
  v_count   int;
  v_cand    int := 0;
  v_winners jsonb;
  v_today   date := (now() at time zone 'Asia/Seoul')::date;
  v_left    int := 0;
  v_last    public.chat_event_rounds;
  v_last_cnt int := 0;
  v_rounds  jsonb;
  v_min     int := 30;
  v_ppl     int := 1;
begin
  perform private.assert_admin(null);

  v_min := private.chat_event_minutes();
  v_ppl := private.chat_event_min_participants();

  -- 00:00 도달 · 추첨 가능 인원이 최소 인원 미만이면 응모자를 그대로 두고 자동 연장
  v_auto := private.chat_event_auto_extend();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    v_left := greatest(0, floor(extract(epoch from (v_round.ends_at - now())))::int);

    select coalesce(jsonb_agg(jsonb_build_object(
             'no', t.rn, 'name', t.display_name, 'wins_today', t.wins) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               row_number() over (order by e.created_at, e.id) as rn,
               (select count(*) from public.chat_event_winners w
                 where w.user_key = e.user_key and w.won_date_kst = v_today) as wins
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.created_at, e.id
         limit 300
      ) t;

    select count(*) into v_count
      from public.chat_event_entries
     where round_id = v_round.id;

    select count(*) into v_cand
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;
  else
    v_entries := '[]'::jsonb;
    v_count := 0;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',            t.id,
           'user_key',      t.user_key,
           'user_name',     t.name,
           'name',          t.name,
           'total_wins',    (select count(*) from public.chat_event_winners x
                              where x.user_key = t.user_key),
           'wins',          (select count(*) from public.chat_event_winners x
                              where x.user_key = t.user_key and x.won_date_kst = v_today),
           'time',          t.time,
           'points',        t.pts,
           'reward_points', t.pts,
           'won_at',        t.last_at,
           'points_granted', (select bool_and(coalesce(x.points_granted, false))
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today),
           'unpaid_count',   (select count(*)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)),
           'unpaid_points',  (select coalesce(sum(x.reward_points), 0)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)),
           'pay_winner_id',  (select x.id
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today
                                 and not coalesce(x.points_granted, false)
                               order by x.won_at desc
                               limit 1),
           'granted_at',    (select max(x.granted_at)
                                from public.chat_event_winners x
                               where x.user_key = t.user_key and x.won_date_kst = v_today),
           'member_user_id', t.member_user_id,
           'member_name',   t.member_name,
           'member_phone',  t.member_phone
         ) order by t.last_at desc), '[]'::jsonb)
    into v_winners
    from (
      select distinct on (w.user_key)
             w.id,
             w.user_key,
             w.display_name as name,
             w.reward_points as pts,
             w.won_at as last_at,
             to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI') as time,
             l.user_id   as member_user_id,
             l.member_name,
             l.phone     as member_phone
        from public.chat_event_winners w
        left join public.chat_event_user_links l on l.platform_user_id = w.user_key
       where w.won_date_kst = v_today
       order by w.user_key, w.won_at desc
       limit 20
    ) t;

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

  select * into v_last
    from public.chat_event_rounds
   order by round_no desc
   limit 1;

  if v_last.id is not null then
    select count(*) into v_last_cnt
      from public.chat_event_entries
     where round_id = v_last.id;
  end if;

  return jsonb_build_object(
    'round', case when v_round.id is null then null else jsonb_build_object(
      'id', v_round.id,
      'round_no', v_round.round_no,
      'status', v_round.status,
      'reward_points', v_round.reward_points,
      'duration_minutes', v_round.duration_minutes,
      'started_at', v_round.started_at,
      'ends_at', v_round.ends_at,
      'seconds_left', v_left
    ) end,
    'timer_running', v_left > 0,
    'duration_minutes', coalesce(v_round.duration_minutes, v_min),
    'default_minutes', v_min,
    'default_reward_points', private.chat_event_reward_points(),
    'min_participants', v_ppl,
    'default_min_participants', v_ppl,
    'auto_extend', coalesce(v_auto, '{}'::jsonb),
    'entry_count', coalesce(v_count, 0),
    'candidates', coalesce(v_cand, 0),
    'last_round', case when v_last.id is null then null else jsonb_build_object(
      'id', v_last.id,
      'round_no', v_last.round_no,
      'status', v_last.status,
      'duration_minutes', v_last.duration_minutes,
      'started_at', v_last.started_at,
      'ends_at', v_last.ends_at,
      'winner_name', v_last.winner_name,
      'is_miss', coalesce(v_last.is_miss, false),
      'drawn_at', v_last.drawn_at,
      'entry_count', coalesce(v_last_cnt, 0)
    ) end,
    'entries', coalesce(v_entries, '[]'::jsonb),
    'winners_today', coalesce(v_winners, '[]'::jsonb),
    'draws_today', (select count(*) from public.chat_event_winners where won_date_kst = v_today),
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$;

-- 8) 권한 — 관리자 RPC 만 authenticated 에게 (기존 admin_chat_event_* 와 같은 규칙) ----
grant execute on function public.admin_start_chat_event_round(integer, integer, boolean) to authenticated;
grant execute on function public.admin_chat_event_set_min_participants(integer) to authenticated;
revoke execute on function public.admin_chat_event_set_min_participants(integer) from public, anon;
