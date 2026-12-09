-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 v13 — 회차 시간(분) 설정 (2026-12-09)
--
--  jun님 요청: "채팅 이벤트 시간 설정하게 해 줄 수 있어?? 30분 시작 말고 몇 분 시작으로 할 건지"
--
--  1) public.chat_event_config      : 회차 길이 기본값 한 줄(1~180분, 기본 30).
--       · RLS ON · 정책 없음 → 표를 직접 읽지 못하고 RPC 로만 접근(기존 chat_event_* 표와 동일).
--  2) private.chat_event_minutes()  : 설정값(1~180 클램프) — 모든 함수가 이 값을 쓴다.
--  3) public.admin_chat_event_set_duration(p_minutes) : 관리자 [시간 저장] RPC.
--       · 진행 중인 회차는 건드리지 않는다(안전) → 저장한 시간은 다음 회차부터 적용.
--  4) private.chat_event_auto_extend() : 00:00 0명 자동 연장을 '30분 고정'에서 '회차에 저장된 시간'으로.
--  5) private.chat_event_draw_locked() : 추첨 뒤 자동으로 열리는 다음 회차를 '설정된 시간'으로.
--  6) public.admin_start_chat_event_round() : p_duration_minutes 가 없으면 설정값 사용.
--  7) public.get_chat_event_state·admin_chat_event_state : duration_minutes(지금/다음 회차) · default_minutes(저장값) 노출.
--
--  기존 30분 회차·기록은 그대로다. 설정값이 30 이면 동작이 이전과 100% 같다.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 설정 표 ------------------------------------------------------------
create table if not exists public.chat_event_config (
  id               int primary key default 1,
  duration_minutes int not null default 30,
  updated_at       timestamptz not null default now(),
  constraint chat_event_config_one_row check (id = 1),
  constraint chat_event_config_range  check (duration_minutes between 1 and 180)
);

alter table public.chat_event_config enable row level security;

insert into public.chat_event_config (id, duration_minutes)
values (1, 30)
on conflict (id) do nothing;

-- 2) 설정값 읽기 헬퍼 (1~180 클램프) -------------------------------------
create or replace function private.chat_event_minutes()
returns int
language sql
stable
security definer
set search_path = public, private, pg_temp
as $$
  select least(greatest(coalesce(
           (select c.duration_minutes from public.chat_event_config c where c.id = 1),
           30), 1), 180);
$$;

-- 3) [시간 저장] RPC — 진행 중 회차는 그대로 두고 다음 회차부터 적용 --------
create or replace function public.admin_chat_event_set_duration(p_minutes integer)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_min   int;
  v_round public.chat_event_rounds;
begin
  perform private.assert_admin(null);

  if p_minutes is null then
    raise exception '회차 시간(분)을 입력해 주세요.' using errcode = 'P0001';
  end if;

  v_min := least(greatest(p_minutes, 1), 180);

  insert into public.chat_event_config (id, duration_minutes, updated_at)
  values (1, v_min, now())
  on conflict (id) do update
     set duration_minutes = excluded.duration_minutes,
         updated_at       = now();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
   order by started_at desc
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'duration_minutes', v_min,
    'active_round_no', v_round.round_no,
    'active_round_minutes', v_round.duration_minutes,
    'active_round_ends_at', v_round.ends_at
  );
end;
$$;

grant execute on function public.admin_chat_event_set_duration(integer) to authenticated;

-- 4) 00:00 0명 자동 연장 — 회차 시간만큼 --------------------------------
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
  v_draw  jsonb;
  v_min   int;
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

  /* 0명: 응모자를 그대로 두고 같은 회차를 '이 회차의 시간'만큼 더 — 타이머만 계속 돈다 */
  if v_cand < 1 then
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
      'round_no', v_round.round_no,
      'candidates', v_cand,
      'duration_minutes', v_round.duration_minutes,
      'ends_at', v_round.ends_at
    );
  end if;

  /* 1명 이상: 00:00 즉시 자동 추첨 → 마감 후 다음 30분 회차 자동 시작 */
  v_draw := private.chat_event_draw_locked();

  if v_draw is null or not coalesce((v_draw ->> 'ok')::boolean, false) then
    return jsonb_build_object('extended', false, 'reason',
                              coalesce(v_draw ->> 'reason', 'draw_failed'),
                              'candidates', v_cand, 'draw', v_draw);
  end if;

  return jsonb_build_object(
    'extended', false,
    'auto_drawn', true,
    'reason', 'auto_drawn',
    'candidates', v_cand,
    'round_no', v_draw -> 'round_no',
    'next_round_no', v_draw -> 'next_round_no',
    'next_ends_at', v_draw -> 'next_ends_at',
    'draw', v_draw
  );
end;
$function$

-- 5) 추첨 뒤 다음 회차 — 설정된 시간으로 ---------------------------------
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
  else
    /* 1명: [참여자, 꽝, 꽝] · 2명: [참여자1, 참여자2, 꽝] — 3칸 중 하나 */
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
    values (v_min, v_round.reward_points, now(), now() + make_interval(mins => v_min), 'active')
    returning * into v_next;

    return jsonb_build_object(
      'ok', true,
      'miss', true,
      'is_miss', true,
      'winner_id', null,
      'round_id', v_round.id,
      'round_no', v_round.round_no,
      'name', '꽝',
      'user_key', null,
      'points', 0,
      'wins_today', 0,
      'candidates', v_cand,
      'won_at', now(),
      'auto_granted', false,
      'points_granted', false,
      'linked_phone', null,
      'linked_member', null,
      'balance', null,
      'next_round_id', v_next.id,
      'next_round_no', v_next.round_no,
      'next_duration_minutes', v_next.duration_minutes,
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
  values (v_min, v_round.reward_points, now(), now() + make_interval(mins => v_min), 'active')
  returning * into v_next;

  return jsonb_build_object(
    'ok', true,
    'miss', false,
    'is_miss', false,
    'winner_id', v_win.id,
    'round_id', v_round.id,
    'round_no', v_round.round_no,
    'name', v_pick.display_name,
    'user_key', v_pick.user_key,
    'points', v_round.reward_points,
    'wins_today', v_wins,
    'candidates', v_cand,
    'won_at', v_win.won_at,
    'auto_granted', false,
    'points_granted', coalesce(v_win.points_granted, false),
    'linked_phone', v_link.phone,
    'linked_member', v_link.member_name,
    'balance', null,
    'next_round_id', v_next.id,
    'next_round_no', v_next.round_no,
    'next_duration_minutes', v_next.duration_minutes,
    'next_started_at', v_next.started_at,
    'next_ends_at', v_next.ends_at
  );
end;
$function$

-- 6) 새 회차 시작 — 인자가 없으면 설정값 ---------------------------------
CREATE OR REPLACE FUNCTION public.admin_start_chat_event_round(p_duration_minutes integer DEFAULT NULL::integer, p_reward_points integer DEFAULT 5000, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_min   int := least(greatest(coalesce(p_duration_minutes, private.chat_event_minutes(), 30), 1), 180);
  v_pt    int := greatest(coalesce(p_reward_points, 5000), 0);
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

    -- 추첨 가능 인원이 2명 미만이고 응모자가 있으면, 응모자를 날리지 않고 같은 회차를 30분 연장한다.
    if v_pending > 0 and v_cand < 2 then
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
    'state', public.get_chat_event_state()
  );
end;
$function$

-- 7) 상태 RPC — duration_minutes · default_minutes ---------------------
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
begin
  -- 00:00 도달 시: 0명이면 30분 자동 연장, 1명 이상이면 즉시 자동 추첨 + 다음 회차 시작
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
      'entry_count', coalesce(v_d_count, 0)
    ) end,
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$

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
begin
  perform private.assert_admin(null);

  v_min := private.chat_event_minutes();

  -- 00:00 도달 · 추첨 가능 인원이 0명이면 응모자를 그대로 두고 30분 자동 연장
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
$function$


-- 8) 권한 — 관리자 RPC 만 authenticated 에게 (기존 admin_chat_event_* 와 같은 규칙) ----
grant execute on function public.admin_start_chat_event_round(integer, integer, boolean) to authenticated;
grant execute on function public.admin_chat_event_set_duration(integer) to authenticated;
revoke execute on function public.admin_chat_event_set_duration(integer) from public, anon;
