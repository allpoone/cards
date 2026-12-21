-- ═══════════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 · 듀얼 룰렛 + 목표 게이지 + 키워드 2배 미션 (2026-12-22)
--   · 30분 정시 룰렛(기존) 1회  +  게이지 100% 보너스 룰렛 1회 (즉시, 시간 무관)
--   · 일반 채팅 +1 / 키워드 포함 채팅 +배수(기본 2) 로 게이지 증가
--   · 게이지 100% 도달 시 보너스 룰렛 1회 발동 후 게이지 0 리셋 (중복 발동 없음)
--   · 하루 당첨 제한: 정시 룰렛 1일 1회 · 게이지 룰렛 1일 1회 (각각 독립)
--   · 관리자 설정: 목표 채팅 수 · 보너스 당첨 포인트 · 키워드 · 배수 · 미션 멘트 · 수동 리셋
--
--  적용 대상: Supabase 프로젝트 mibkujlbkjkvyuugepbp
--  멱등(idempotent) — 여러 번 실행해도 안전.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────────
-- 1) 설정 컬럼 · 라운드 종류 · 게이지 상태 테이블
-- ───────────────────────────────────────────────────────────────────────────
alter table public.chat_event_config
  add column if not exists gauge_goal          int  not null default 50,
  add column if not exists gauge_reward_points int  not null default 3000,
  add column if not exists gauge_keyword       text not null default '올포원 온!',
  add column if not exists gauge_multiplier    int  not null default 2,
  add column if not exists gauge_mission_text  text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.chat_event_config'::regclass
                   and conname = 'chat_event_config_gauge_goal_range') then
    alter table public.chat_event_config
      add constraint chat_event_config_gauge_goal_range check (gauge_goal between 1 and 10000);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.chat_event_config'::regclass
                   and conname = 'chat_event_config_gauge_points_range') then
    alter table public.chat_event_config
      add constraint chat_event_config_gauge_points_range check (gauge_reward_points between 100 and 100000);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.chat_event_config'::regclass
                   and conname = 'chat_event_config_gauge_mult_range') then
    alter table public.chat_event_config
      add constraint chat_event_config_gauge_mult_range check (gauge_multiplier between 1 and 10);
  end if;
end $$;

alter table public.chat_event_rounds
  add column if not exists round_kind  text not null default 'time',
  add column if not exists gauge_cycle int;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.chat_event_rounds'::regclass
                   and conname = 'chat_event_rounds_kind_check') then
    alter table public.chat_event_rounds
      add constraint chat_event_rounds_kind_check check (round_kind in ('time', 'gauge'));
  end if;
end $$;

create index if not exists chat_event_rounds_kind_idx
  on public.chat_event_rounds (round_kind, status, round_no desc);

-- 게이지 현재 상태 (한 줄)
create table if not exists public.chat_event_gauge (
  id            int         primary key default 1,
  cycle_no      int         not null default 1,
  score         int         not null default 0,
  started_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_round_id uuid,
  last_fired_at timestamptz,
  constraint chat_event_gauge_single check (id = 1)
);
insert into public.chat_event_gauge (id) values (1) on conflict (id) do nothing;
alter table public.chat_event_gauge enable row level security;
revoke all on public.chat_event_gauge from anon, authenticated;

-- 게이지 판(cycle)에 쌓인 참여자별 기여도 — 보너스 룰렛 후보·가중치
create table if not exists public.chat_event_gauge_entries (
  cycle_no     int         not null,
  user_key     text        not null,
  display_name text        not null default '시청자',
  points       int         not null default 0,
  chats        int         not null default 0,
  last_norm    text,
  last_chat_at timestamptz,
  created_at   timestamptz not null default now(),
  primary key (cycle_no, user_key)
);
create index if not exists chat_event_gauge_entries_points_idx
  on public.chat_event_gauge_entries (cycle_no, points desc);
alter table public.chat_event_gauge_entries enable row level security;
revoke all on public.chat_event_gauge_entries from anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 2) 설정값 도우미 (chat_event_config 한 줄 → 다듬은 값)
-- ───────────────────────────────────────────────────────────────────────────
create or replace function private.chat_event_gauge_goal()
returns int language sql stable security definer
set search_path = public, private, pg_temp as $$
  select least(greatest(coalesce(
           (select c.gauge_goal from public.chat_event_config c where c.id = 1), 50), 1), 10000);
$$;

create or replace function private.chat_event_gauge_points()
returns int language sql stable security definer
set search_path = public, private, pg_temp as $$
  select least(greatest(coalesce(
           (select c.gauge_reward_points from public.chat_event_config c where c.id = 1), 3000), 100), 100000);
$$;

create or replace function private.chat_event_gauge_keyword()
returns text language sql stable security definer
set search_path = public, private, pg_temp as $$
  select left(btrim(coalesce(
           (select c.gauge_keyword from public.chat_event_config c where c.id = 1), '올포원 온!')), 30);
$$;

create or replace function private.chat_event_gauge_multiplier()
returns int language sql stable security definer
set search_path = public, private, pg_temp as $$
  select least(greatest(coalesce(
           (select c.gauge_multiplier from public.chat_event_config c where c.id = 1), 2), 1), 10);
$$;

create or replace function private.chat_event_gauge_mission_text()
returns text language sql stable security definer
set search_path = public, private, pg_temp as $$
  select left(btrim(coalesce(
           (select c.gauge_mission_text from public.chat_event_config c where c.id = 1), '')), 80);
$$;

revoke all on function private.chat_event_gauge_goal() from public, anon, authenticated;
revoke all on function private.chat_event_gauge_points() from public, anon, authenticated;
revoke all on function private.chat_event_gauge_keyword() from public, anon, authenticated;
revoke all on function private.chat_event_gauge_multiplier() from public, anon, authenticated;
revoke all on function private.chat_event_gauge_mission_text() from public, anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 3) private.chat_event_gauge_fire — 게이지 100% 도달 시 보너스 룰렛 1회
--    (호출자 chat_event_chat 이 pg_advisory_xact_lock('apo_chat_event') 을 잡은 상태)
--    · 현재 판(cycle) 참여자 중 오늘 게이지 룰렛에 아직 당첨되지 않은 사람만 후보
--    · 후보 0명이면 [꽝, 꽝, 꽝] 으로 회차만 기록
--    · chat_event_rounds 에 round_kind='gauge' · status='drawn' 회차를 남긴다
--    · 끝나면 게이지 0 · cycle_no+1 로 새 판 시작
-- ───────────────────────────────────────────────────────────────────────────
create or replace function private.chat_event_gauge_fire(p_cycle_no int)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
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
    'candidates', v_cand,
    'entry_count', v_cand,
    'cycle_entry_count', v_ent,
    'blank_slots', case when v_miss then 3 else 0 end,
    'drawn_at', now(),
    'next_cycle_no', p_cycle_no + 1
  );
end;
$$;

revoke all on function private.chat_event_gauge_fire(int) from public, anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 4) public.chat_event_chat — 채팅 1건: 정시 표 + 게이지(+1 / 키워드 +배수)
--    · 정시 룰렛에서 오늘 이미 당첨된 사람: 정시 표는 늘지 않지만 게이지는 오르고
--      게이지 룰렛 후보로는 남는다(각각 하루 1회 독립).
--    · 게이지 룰렛에서 오늘 이미 당첨된 사람: 게이지도 오르고(전체 게이지 진행) 판 참여 기록에도
--      남지만, 발동 시 추첨 후보에서만 빠진다.
--    · 게이지가 목표에 도달하면 그 자리에서 보너스 룰렛 1회 발동 → 게이지 0 리셋.
-- ───────────────────────────────────────────────────────────────────────────
create or replace function public.chat_event_chat(
  p_user_key   text,
  p_name       text        default null,
  p_message    text        default null,
  p_message_id text        default null,
  p_at         timestamptz default null,
  p_min_gap    numeric     default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_key         text := btrim(coalesce(p_user_key, ''));
  v_name        text := btrim(coalesce(p_name, ''));
  v_msg         text := coalesce(p_message, '');
  v_norm        text;
  v_at          timestamptz := coalesce(p_at, now());
  v_round       public.chat_event_rounds;
  v_ent         public.chat_event_entries;
  v_gent        public.chat_event_gauge_entries;
  v_g           public.chat_event_gauge;
  v_today       date := (now() at time zone 'Asia/Seoul')::date;
  v_wins_time   int := 0;
  v_wins_gauge  int := 0;
  v_count       int := 0;
  v_total       int := 0;
  v_goal        int;
  v_mult        int;
  v_kw          text;
  v_kw_norm     text;
  v_gain        int := 0;
  v_is_kw       boolean := false;
  v_score_before int := 0;
  v_score_after  int := 0;
  v_cycle       int;
  v_timed       boolean := false;
  v_bonus       jsonb := null;
begin
  if v_key = '' then
    return jsonb_build_object('ok', false, 'error', 'nokey');
  end if;
  if v_name = '' then v_name := '시청자'; end if;
  v_name := left(v_name, 20);
  v_norm := private.chat_event_norm(v_msg);

  /* 같은 메시지 id 는 한 번만 — 먼저 선점한 쪽이 이긴다 */
  if p_message_id is not null and btrim(p_message_id) <> '' then
    insert into public.chat_event_messages (message_id, user_key)
    values (btrim(p_message_id), v_key)
    on conflict (message_id) do nothing;
    if not found then
      return jsonb_build_object('ok', true, 'counted', false, 'reason', 'duplicate_message');
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('apo_chat_event'));

  /* 진행 중인 '정시' 회차 (게이지 보너스 회차는 바로 drawn 으로 들어가므로 active 가 아니다) */
  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and coalesce(round_kind, 'time') = 'time'
     and ends_at > now()
   order by started_at desc
   limit 1;

  /* 게이지 상태 한 줄 (없으면 만든다) */
  select * into v_g from public.chat_event_gauge where id = 1 for update;
  if v_g.id is null then
    insert into public.chat_event_gauge (id) values (1) on conflict (id) do nothing;
    select * into v_g from public.chat_event_gauge where id = 1 for update;
  end if;
  v_cycle        := coalesce(v_g.cycle_no, 1);
  v_score_before := coalesce(v_g.score, 0);
  v_goal         := private.chat_event_gauge_goal();
  v_mult         := private.chat_event_gauge_multiplier();
  v_kw           := btrim(coalesce(private.chat_event_gauge_keyword(), ''));
  v_kw_norm      := case when v_kw <> '' then private.chat_event_norm(v_kw) else '' end;

  if v_round.id is not null then
    select * into v_ent
      from public.chat_event_entries
     where round_id = v_round.id and user_key = v_key;
  end if;

  select * into v_gent
    from public.chat_event_gauge_entries
   where cycle_no = v_cycle and user_key = v_key;

  /* 오늘 종류별 당첨 횟수 — 정시 1회 · 게이지 1회 각각 독립 */
  select count(*) into v_wins_time
    from public.chat_event_winners w
    join public.chat_event_rounds wr on wr.id = w.round_id
   where w.user_key = v_key
     and w.won_date_kst = v_today
     and coalesce(wr.round_kind, 'time') = 'time';

  select count(*) into v_wins_gauge
    from public.chat_event_winners w
    join public.chat_event_rounds wr on wr.id = w.round_id
   where w.user_key = v_key
     and w.won_date_kst = v_today
     and wr.round_kind = 'gauge';

  /* ① 한 글자 도배 차단 — 정규화 결과가 2글자 미만이면 무효 (게이지도 오르지 않는다) */
  if char_length(v_norm) < 2 then
    if v_round.id is not null then
      select count(*), coalesce(sum(tickets), 0) into v_count, v_total
        from public.chat_event_entries where round_id = v_round.id;
    end if;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'too_short',
                              'tickets', coalesce(v_ent.tickets, 0),
                              'count', v_count, 'total_tickets', v_total,
                              'gauge_score', v_score_before, 'gauge_goal', v_goal,
                              'gauge_cycle_no', v_cycle);
  end if;

  /* ② 같은 말 연속 입력 차단 — 게이지 판의 직전 인정 메시지와 비교(없으면 정시 회차 기록으로) */
  if (v_gent.last_norm is not null and v_gent.last_norm = v_norm)
     or (v_gent.last_norm is null and v_ent.last_norm is not null and v_ent.last_norm = v_norm) then
    if v_round.id is not null then
      select count(*), coalesce(sum(tickets), 0) into v_count, v_total
        from public.chat_event_entries where round_id = v_round.id;
    end if;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'repeat',
                              'tickets', coalesce(v_ent.tickets, 0),
                              'count', v_count, 'total_tickets', v_total,
                              'gauge_score', v_score_before, 'gauge_goal', v_goal,
                              'gauge_cycle_no', v_cycle);
  end if;

  /* ③ 게이지 증가 — 일반 채팅 +1 · 키워드 포함 채팅 +배수 */
  v_is_kw := (v_kw_norm <> '' and position(v_kw_norm in v_norm) > 0);
  v_gain  := case when v_is_kw then greatest(v_mult, 1) else 1 end;
  v_score_after := v_score_before + v_gain;

  insert into public.chat_event_gauge_entries
         (cycle_no, user_key, display_name, points, chats, last_norm, last_chat_at)
  values (v_cycle, v_key, v_name, v_gain, 1, v_norm, v_at)
  on conflict (cycle_no, user_key) do update
     set points       = public.chat_event_gauge_entries.points + excluded.points,
         chats        = public.chat_event_gauge_entries.chats + 1,
         display_name = excluded.display_name,
         last_norm    = excluded.last_norm,
         last_chat_at = greatest(coalesce(public.chat_event_gauge_entries.last_chat_at, excluded.last_chat_at),
                                 excluded.last_chat_at);

  /* ④ 정시 룰렛 표 — 진행 중 회차가 있고, 오늘 정시 룰렛에 아직 당첨되지 않은 사람만 +1 */
  if v_round.id is not null and v_wins_time < 1 then
    insert into public.chat_event_entries
           (round_id, user_key, display_name, tickets, last_message, last_norm, last_chat_at)
    values (v_round.id, v_key, v_name, 1, left(v_msg, 200), v_norm, v_at)
    on conflict (round_id, user_key) do update
       set tickets       = public.chat_event_entries.tickets + 1,
           display_name  = excluded.display_name,
           last_message  = excluded.last_message,
           last_norm     = excluded.last_norm,
           last_chat_at  = greatest(coalesce(public.chat_event_entries.last_chat_at, excluded.last_chat_at),
                                    excluded.last_chat_at)
    returning * into v_ent;
    v_timed := true;
  elsif v_round.id is not null and v_ent.id is not null then
    /* 정시 룰렛 오늘 당첨자: 표는 늘리지 않고 직전 메시지만 기록 */
    update public.chat_event_entries
       set last_norm    = v_norm,
           last_message = left(v_msg, 200),
           last_chat_at = v_at
     where id = v_ent.id;
  end if;

  /* ⑤ 게이지 저장 → 목표 도달 시 즉시 보너스 룰렛 1회 + 0 리셋 */
  update public.chat_event_gauge
     set score = v_score_after, updated_at = now()
   where id = 1;

  if v_score_after >= v_goal then
    v_bonus := private.chat_event_gauge_fire(v_cycle);
    v_score_after := 0;
    v_cycle := v_cycle + 1;
  end if;

  if v_round.id is not null then
    select count(*), coalesce(sum(tickets), 0) into v_count, v_total
      from public.chat_event_entries where round_id = v_round.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'counted', true,
    'reason', 'counted',
    'timed_counted', v_timed,
    'tickets', coalesce(v_ent.tickets, 0),
    'count', v_count,
    'total_tickets', v_total,
    'wins_today', v_wins_time,
    'wins_gauge_today', v_wins_gauge,
    'gauge_counted', true,
    'gauge_gain', v_gain,
    'gauge_keyword', v_is_kw,
    'gauge_score', v_score_after,
    'gauge_goal', v_goal,
    'gauge_cycle_no', v_cycle,
    'gauge_fired', (v_bonus is not null),
    'bonus_draw', v_bonus
  );
end;
$$;

revoke all on function public.chat_event_chat(text, text, text, text, timestamptz, numeric)
  from public, anon, authenticated;
grant execute on function public.chat_event_chat(text, text, text, text, timestamptz, numeric)
  to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 5) private.chat_event_draw_locked — 정시 룰렛 추첨
--    후보 조건: '오늘 정시 룰렛'에 아직 당첨되지 않은 사람 (< 1)
-- ───────────────────────────────────────────────────────────────────────────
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

-- ───────────────────────────────────────────────────────────────────────────
-- 6) private.chat_event_auto_extend — 정시 회차 자동 연장/추첨
-- ───────────────────────────────────────────────────────────────────────────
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
     and coalesce(round_kind, 'time') = 'time'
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
            join public.chat_event_rounds wr on wr.id = w.round_id
           where w.user_key = e.user_key and w.won_date_kst = v_today
             and coalesce(wr.round_kind, 'time') = 'time') < 1;

  select count(*) into v_ent
    from public.chat_event_entries
   where round_id = v_round.id;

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

  v_draw := private.chat_event_draw_locked();

  if v_draw is null or not coalesce((v_draw ->> 'ok')::boolean, false) then
    return jsonb_build_object('extended', false, 'reason',
                              coalesce(v_draw ->> 'reason', 'draw_failed'),
                              'candidates', v_cand, 'draw', v_draw);
  end if;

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

-- ───────────────────────────────────────────────────────────────────────────
-- 7) public.get_chat_event_state — 오버레이용 상태 + 게이지 + 회차 종류
-- ───────────────────────────────────────────────────────────────────────────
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
  v_d_weights jsonb;
  v_total_tickets int := 0;
  v_d_count  int;
  v_rounds   jsonb;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
  v_min      int  := private.chat_event_minutes();
  v_pts      int  := private.chat_event_reward_points();
  v_ppl      int  := private.chat_event_min_participants();
  v_gauge    jsonb;
begin
  perform private.chat_event_auto_extend();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and coalesce(round_kind, 'time') = 'time'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    v_left := greatest(0, floor(extract(epoch from (v_round.ends_at - now())))::int);

    select coalesce(jsonb_agg(jsonb_build_object('no', t.rn, 'name', t.display_name,
                                                 'tickets', t.tickets) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               e.tickets,
               row_number() over (order by e.tickets desc, e.created_at, e.id) as rn
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.tickets desc, e.created_at, e.id
         limit 300
      ) t;

    select count(*) into v_count
      from public.chat_event_entries
     where round_id = v_round.id;

    select coalesce(sum(tickets), 0) into v_total_tickets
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
           'time', to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI'),
           'kind', coalesce(wr.round_kind, 'time')
         ) order by w.won_at desc), '[]'::jsonb)
    into v_winners
    from (
      select * from public.chat_event_winners
       order by won_at desc
       limit 3
    ) w
    left join public.chat_event_rounds wr on wr.id = w.round_id;

  select * into v_last
    from public.chat_event_winners
   order by won_at desc
   limit 1;

  /* 가장 최근에 추첨이 끝난 회차 (정시·게이지 모두 · 룰렛 연출용) */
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

    select coalesce(jsonb_agg(jsonb_build_object('name', x.display_name, 'tickets', x.tickets)
                              order by x.rn), '[]'::jsonb)
      into v_d_weights
      from (
        select e.display_name,
               e.tickets,
               row_number() over (order by e.tickets desc, e.created_at, e.id) as rn
          from public.chat_event_entries e
         where e.round_id = v_drawn.id
         order by e.tickets desc, e.created_at, e.id
         limit 120
      ) x;

    select count(*) into v_d_count
      from public.chat_event_entries
     where round_id = v_drawn.id;
  else
    v_d_entries := '[]'::jsonb;
    v_d_weights := '[]'::jsonb;
    v_d_count := 0;
  end if;

  /* 오늘(KST) 돌아간 회차 전체 — 정시·게이지 모두 */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  t.id,
           'round_no',            t.round_no,
           'kind',                t.kind,
           'drawn_at',            t.at,
           'time',                to_char(t.at at time zone 'Asia/Seoul', 'HH24:MI'),
           'winner_youtube_name', t.winner_name,
           'winner_name',         t.winner_name,
           'winner_user_key',     t.winner_user_key,
           'winner_user_id',      t.member_user_id,
           'is_miss',             t.is_miss,
           'entry_count',         t.entry_count,
           'entries',             t.entries,
           'entries_detail',      t.entries_detail,
           'prize_points',        t.prize_points
         ) order by t.round_no desc), '[]'::jsonb)
    into v_rounds
    from (
      select r.id,
             r.round_no,
             coalesce(r.round_kind, 'time') as kind,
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
               where x.round_id = r.id) as entries,
             (select coalesce(jsonb_agg(jsonb_build_object(
                       'name', coalesce(nullif(btrim(x.display_name), ''), '시청자'),
                       'tickets', x.tickets) order by x.tickets desc, x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries_detail
        from public.chat_event_rounds r
        left join public.chat_event_user_links l
               on l.platform_user_id = r.winner_user_key
       where r.status = 'drawn'
         and (coalesce(r.drawn_at, r.ends_at) at time zone 'Asia/Seoul')::date = v_today
       order by r.round_no desc
       limit 50
    ) t;

  /* 게이지 상태 · 설정 (오버레이 표시용) */
  select jsonb_build_object(
           'goal',           private.chat_event_gauge_goal(),
           'score',          least(coalesce(g.score, 0), private.chat_event_gauge_goal()),
           'raw_score',      coalesce(g.score, 0),
           'percent',        least(100, round(100.0 * least(coalesce(g.score, 0), private.chat_event_gauge_goal())
                                             / greatest(private.chat_event_gauge_goal(), 1)))::int,
           'remaining',      greatest(0, private.chat_event_gauge_goal() - coalesce(g.score, 0)),
           'cycle_no',       coalesce(g.cycle_no, 1),
           'keyword',        private.chat_event_gauge_keyword(),
           'multiplier',     private.chat_event_gauge_multiplier(),
           'mission_text',   private.chat_event_gauge_mission_text(),
           'bonus_points',   private.chat_event_gauge_points(),
           'last_fired_at',  g.last_fired_at,
           'last_round_id',  g.last_round_id
         )
    into v_gauge
    from public.chat_event_gauge g
   where g.id = 1;

  if v_gauge is null then
    v_gauge := jsonb_build_object(
      'goal', private.chat_event_gauge_goal(), 'score', 0, 'raw_score', 0, 'percent', 0,
      'remaining', private.chat_event_gauge_goal(), 'cycle_no', 1,
      'keyword', private.chat_event_gauge_keyword(),
      'multiplier', private.chat_event_gauge_multiplier(),
      'mission_text', private.chat_event_gauge_mission_text(),
      'bonus_points', private.chat_event_gauge_points()
    );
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
    'tickets_total', coalesce(v_total_tickets, 0),
    'winners', coalesce(v_winners, '[]'::jsonb),
    'last_win_at', v_last.won_at,
    'last_drawn', case when v_drawn.id is null then null else jsonb_build_object(
      'round_id', v_drawn.id,
      'round_no', v_drawn.round_no,
      'kind', coalesce(v_drawn.round_kind, 'time'),
      'gauge_cycle', v_drawn.gauge_cycle,
      'winner_name', v_drawn.winner_name,
      'is_miss', coalesce(v_drawn.is_miss, false),
      'prize_points', v_drawn.reward_points,
      'drawn_at', coalesce(v_drawn.drawn_at, v_drawn.ends_at),
      'entries', coalesce(v_d_entries, '[]'::jsonb),
      'entry_weights', coalesce(v_d_weights, '[]'::jsonb),
      'entry_count', coalesce(v_d_count, 0),
      'min_participants', v_ppl,
      'blank_slots', case
        when coalesce(v_drawn.is_miss, false) or v_drawn.winner_name = '꽝'
             then case when v_d_count >= 1 then 1 else 3 end
        else 0
      end
    ) end,
    'gauge', v_gauge,
    'today_rounds', coalesce(v_rounds, '[]'::jsonb),
    'now', now()
  );
end;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 8) public.admin_chat_event_state — 관리자용 상태 + 종류별 당첨 횟수 + 게이지
-- ───────────────────────────────────────────────────────────────────────────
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
  v_gauge   jsonb;
begin
  perform private.assert_admin(null);

  v_min := private.chat_event_minutes();
  v_ppl := private.chat_event_min_participants();

  v_auto := private.chat_event_auto_extend();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and coalesce(round_kind, 'time') = 'time'
   order by started_at desc
   limit 1;

  if v_round.id is not null then
    v_left := greatest(0, floor(extract(epoch from (v_round.ends_at - now())))::int);

    select coalesce(jsonb_agg(jsonb_build_object(
             'no', t.rn, 'name', t.display_name, 'tickets', t.tickets,
             'wins_today', t.wins, 'wins_time_today', t.wins,
             'wins_gauge_today', t.wins_g, 'wins_total_today', t.wins + t.wins_g) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               e.tickets,
               row_number() over (order by e.tickets desc, e.created_at, e.id) as rn,
               (select count(*) from public.chat_event_winners w
                  join public.chat_event_rounds wr on wr.id = w.round_id
                 where w.user_key = e.user_key and w.won_date_kst = v_today
                   and coalesce(wr.round_kind, 'time') = 'time') as wins,
               (select count(*) from public.chat_event_winners w
                  join public.chat_event_rounds wr on wr.id = w.round_id
                 where w.user_key = e.user_key and w.won_date_kst = v_today
                   and wr.round_kind = 'gauge') as wins_g
          from public.chat_event_entries e
         where e.round_id = v_round.id
         order by e.tickets desc, e.created_at, e.id
         limit 300
      ) t;

    select count(*) into v_count
      from public.chat_event_entries
     where round_id = v_round.id;

    select count(*) into v_cand
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
              join public.chat_event_rounds wr on wr.id = w.round_id
             where w.user_key = e.user_key and w.won_date_kst = v_today
               and coalesce(wr.round_kind, 'time') = 'time') < 1;
  else
    v_entries := '[]'::jsonb;
    v_count := 0;
  end if;

  /* 오늘 당첨자 — 당첨 '건'마다 1행 */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             t.id,
           'winner_id',      t.id,
           'user_key',       t.user_key,
           'user_name',      t.name,
           'name',           t.name,
           'round_no',       t.round_no,
           'kind',           t.kind,
           'round_kind',     t.kind,
           'total_wins',     t.total_wins,
           'wins',           t.wins,
           'wins_time',      t.wins_time,
           'wins_gauge',     t.wins_gauge,
           'time',           t.time,
           'points',         t.pts,
           'reward_points',  t.pts,
           'won_at',         t.won_at,
           'points_granted', t.granted,
           'granted_at',     t.granted_at,
           'unpaid_count',   t.unpaid_count,
           'unpaid_points',  t.unpaid_points,
           'pay_winner_id',  case when t.granted then null else t.id end,
           'member_user_id', coalesce(t.winner_user_id, t.member_user_id),
           'member_name',    t.member_name,
           'member_nickname', t.member_nickname,
           'member_phone',   t.member_phone
         ) order by t.person_last_at desc, t.won_at desc), '[]'::jsonb)
    into v_winners
    from (
      select w.id,
             w.user_key,
             coalesce(nullif(btrim(w.display_name), ''), '시청자') as name,
             coalesce(w.reward_points, 0) as pts,
             w.won_at,
             coalesce(r.round_no, 0) as round_no,
             coalesce(r.round_kind, 'time') as kind,
             to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI') as time,
             coalesce(w.points_granted, false) as granted,
             w.granted_at,
             w.user_id as winner_user_id,
             l.user_id as member_user_id,
             l.member_name,
             coalesce(nullif(btrim(l.member_nickname), ''),
                      (select nullif(btrim(mp.nickname), '')
                         from public.profiles mp
                        where mp.id = coalesce(w.user_id, l.user_id)
                          and (nullif(btrim(coalesce(l.member_name, '')), '') is null
                               or btrim(coalesce(mp.name, '')) = btrim(coalesce(l.member_name, '')))
                      )) as member_nickname,
             l.phone as member_phone,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key) as total_wins,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today) as wins,
             (select count(*) from public.chat_event_winners x
                join public.chat_event_rounds xr on xr.id = x.round_id
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and coalesce(xr.round_kind, 'time') = 'time') as wins_time,
             (select count(*) from public.chat_event_winners x
                join public.chat_event_rounds xr on xr.id = x.round_id
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and xr.round_kind = 'gauge') as wins_gauge,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and not coalesce(x.points_granted, false)) as unpaid_count,
             (select coalesce(sum(x.reward_points), 0) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today
                 and not coalesce(x.points_granted, false)) as unpaid_points,
             (select max(x.won_at) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today) as person_last_at
        from public.chat_event_winners w
        left join public.chat_event_user_links l on l.platform_user_id = w.user_key
        left join public.chat_event_rounds r on r.id = w.round_id
       where w.won_date_kst = v_today
       order by w.won_at desc
       limit 40
    ) t;

  /* 오늘(KST) 돌아간 회차 전체 — 당첨·꽝 모두 (정시·게이지) */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  t.id,
           'round_no',            t.round_no,
           'kind',                t.kind,
           'drawn_at',            t.at,
           'time',                to_char(t.at at time zone 'Asia/Seoul', 'HH24:MI'),
           'winner_youtube_name', t.winner_name,
           'winner_name',         t.winner_name,
           'winner_user_key',     t.winner_user_key,
           'winner_user_id',      t.member_user_id,
           'is_miss',             t.is_miss,
           'entry_count',         t.entry_count,
           'entries',             t.entries,
           'entries_detail',      t.entries_detail,
           'prize_points',        t.prize_points,
           'paid',                t.paid,
           'paid_at',             t.paid_at
         ) order by t.round_no desc), '[]'::jsonb)
    into v_rounds
    from (
      select r.id,
             r.round_no,
             coalesce(r.round_kind, 'time') as kind,
             coalesce(r.drawn_at, r.ends_at) as at,
             case when coalesce(r.is_miss, false) or r.winner_name = '꽝'
                  then null else r.winner_name end as winner_name,
             r.winner_user_key,
             coalesce(coalesce(r.is_miss, false) or r.winner_name = '꽝', false) as is_miss,
             r.reward_points as prize_points,
             (select bool_and(coalesce(w.points_granted, false))
                from public.chat_event_winners w
               where w.round_id = r.id) as paid,
             (select max(w.granted_at)
                from public.chat_event_winners w
               where w.round_id = r.id) as paid_at,
             l.user_id as member_user_id,
             (select count(*) from public.chat_event_entries e where e.round_id = r.id) as entry_count,
             (select coalesce(jsonb_agg(coalesce(nullif(btrim(x.display_name), ''), '시청자')
                                        order by x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries,
             (select coalesce(jsonb_agg(jsonb_build_object(
                       'name', coalesce(nullif(btrim(x.display_name), ''), '시청자'),
                       'tickets', x.tickets) order by x.tickets desc, x.created_at, x.id), '[]'::jsonb)
                from public.chat_event_entries x
               where x.round_id = r.id) as entries_detail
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

  select jsonb_build_object(
           'goal',           private.chat_event_gauge_goal(),
           'score',          least(coalesce(g.score, 0), private.chat_event_gauge_goal()),
           'raw_score',      coalesce(g.score, 0),
           'percent',        least(100, round(100.0 * least(coalesce(g.score, 0), private.chat_event_gauge_goal())
                                             / greatest(private.chat_event_gauge_goal(), 1)))::int,
           'remaining',      greatest(0, private.chat_event_gauge_goal() - coalesce(g.score, 0)),
           'cycle_no',       coalesce(g.cycle_no, 1),
           'keyword',        private.chat_event_gauge_keyword(),
           'multiplier',     private.chat_event_gauge_multiplier(),
           'mission_text',   private.chat_event_gauge_mission_text(),
           'bonus_points',   private.chat_event_gauge_points(),
           'last_fired_at',  g.last_fired_at,
           'last_round_id',  g.last_round_id
         )
    into v_gauge
    from public.chat_event_gauge g
   where g.id = 1;

  if v_gauge is null then
    v_gauge := jsonb_build_object(
      'goal', private.chat_event_gauge_goal(), 'score', 0, 'raw_score', 0, 'percent', 0,
      'remaining', private.chat_event_gauge_goal(), 'cycle_no', 1,
      'keyword', private.chat_event_gauge_keyword(),
      'multiplier', private.chat_event_gauge_multiplier(),
      'mission_text', private.chat_event_gauge_mission_text(),
      'bonus_points', private.chat_event_gauge_points()
    );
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
      'kind', coalesce(v_last.round_kind, 'time'),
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
    'gauge', v_gauge,
    'live', (select jsonb_build_object(
                'video_id', l.video_id,
                'last_poll_at', l.last_poll_at,
                'last_ok_at', l.last_ok_at,
                'last_error', l.last_error,
                'last_count', l.last_count)
               from public.chat_event_live l where l.id = 1),
    'now', now()
  );
end;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 9) 기존 관리자 설정 RPC — active 회차는 '정시'만, 후보 조건은 정시 1회 기준
-- ───────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_chat_event_set_duration(p_minutes integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
     and coalesce(round_kind, 'time') = 'time'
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_chat_event_set_prize(p_points integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_pt    int;
  v_round public.chat_event_rounds;
begin
  perform private.assert_admin(null);

  if p_points is null then
    raise exception '당첨 포인트를 입력해 주세요.' using errcode = 'P0001';
  end if;

  v_pt := least(greatest(p_points, 100), 100000);

  insert into public.chat_event_config (id, reward_points, updated_at)
  values (1, v_pt, now())
  on conflict (id) do update
     set reward_points = excluded.reward_points,
         updated_at    = now();

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and coalesce(round_kind, 'time') = 'time'
   order by started_at desc
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'reward_points', v_pt,
    'default_reward_points', v_pt,
    'active_round_no', v_round.round_no,
    'active_round_reward_points', v_round.reward_points,
    'active_round_ends_at', v_round.ends_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_chat_event_set_min_participants(p_min integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
     and coalesce(round_kind, 'time') = 'time'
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
              join public.chat_event_rounds wr on wr.id = w.round_id
             where w.user_key = e.user_key and w.won_date_kst = v_today
               and coalesce(wr.round_kind, 'time') = 'time') < 1;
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
$function$;

CREATE OR REPLACE FUNCTION public.admin_start_chat_event_round(p_duration_minutes integer DEFAULT NULL::integer, p_reward_points integer DEFAULT NULL::integer, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_min   int := least(greatest(coalesce(p_duration_minutes, private.chat_event_minutes(), 30), 1), 180);
  v_pt    int := least(greatest(coalesce(p_reward_points, private.chat_event_reward_points(), 5000), 100), 100000);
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
     and coalesce(round_kind, 'time') = 'time'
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
              join public.chat_event_rounds wr on wr.id = w.round_id
             where w.user_key = e.user_key and w.won_date_kst = v_today
               and coalesce(wr.round_kind, 'time') = 'time') < 1;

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
     where status = 'active'
       and coalesce(round_kind, 'time') = 'time';
  end if;

  insert into public.chat_event_rounds (round_kind, duration_minutes, reward_points, started_at, ends_at, status)
  values ('time', v_min, v_pt, now(), now() + make_interval(mins => v_min), 'active')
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

-- ───────────────────────────────────────────────────────────────────────────
-- 10) 새 관리자 RPC — 게이지 설정 저장 · 게이지 수동 리셋
-- ───────────────────────────────────────────────────────────────────────────
create or replace function public.admin_chat_event_set_gauge(
  p_goal         integer,
  p_points       integer,
  p_keyword      text default null,
  p_multiplier   integer default null,
  p_mission_text text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_goal    int  := least(greatest(coalesce(p_goal, 50), 1), 10000);
  v_pts     int  := least(greatest(coalesce(p_points, 3000), 100), 100000);
  v_mult    int  := least(greatest(coalesce(p_multiplier, 2), 1), 10);
  v_kw      text := left(btrim(coalesce(p_keyword, '')), 30);
  v_mission text := left(btrim(coalesce(p_mission_text, '')), 80);
  v_g       public.chat_event_gauge;
begin
  perform private.assert_admin(null);

  if p_goal is null then
    raise exception '목표 채팅 수(게이지량)를 입력해 주세요.' using errcode = 'P0001';
  end if;
  if p_points is null then
    raise exception '보너스 룰렛 당첨 포인트를 입력해 주세요.' using errcode = 'P0001';
  end if;

  insert into public.chat_event_config
         (id, gauge_goal, gauge_reward_points, gauge_keyword, gauge_multiplier, gauge_mission_text, updated_at)
  values (1, v_goal, v_pts, v_kw, v_mult, v_mission, now())
  on conflict (id) do update
     set gauge_goal          = excluded.gauge_goal,
         gauge_reward_points = excluded.gauge_reward_points,
         gauge_keyword       = excluded.gauge_keyword,
         gauge_multiplier    = excluded.gauge_multiplier,
         gauge_mission_text  = excluded.gauge_mission_text,
         updated_at          = now();

  select * into v_g from public.chat_event_gauge where id = 1;

  return jsonb_build_object(
    'ok', true,
    'gauge_goal', v_goal,
    'gauge_reward_points', v_pts,
    'gauge_keyword', v_kw,
    'gauge_multiplier', v_mult,
    'gauge_mission_text', v_mission,
    'score', coalesce(v_g.score, 0),
    'cycle_no', coalesce(v_g.cycle_no, 1)
  );
end;
$$;

revoke all on function public.admin_chat_event_set_gauge(integer, integer, text, integer, text)
  from public, anon;
grant execute on function public.admin_chat_event_set_gauge(integer, integer, text, integer, text)
  to authenticated;

create or replace function public.admin_chat_event_gauge_reset()
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_g   public.chat_event_gauge;
  v_old int := 0;
begin
  perform private.assert_admin(null);
  perform pg_advisory_xact_lock(hashtext('apo_chat_event'));

  select * into v_g from public.chat_event_gauge where id = 1 for update;
  if v_g.id is null then
    insert into public.chat_event_gauge (id) values (1) on conflict (id) do nothing;
    select * into v_g from public.chat_event_gauge where id = 1 for update;
  end if;
  v_old := coalesce(v_g.score, 0);

  update public.chat_event_gauge
     set score = 0,
         cycle_no = coalesce(cycle_no, 1) + 1,
         started_at = now(),
         updated_at = now()
   where id = 1
   returning * into v_g;

  return jsonb_build_object(
    'ok', true,
    'previous_score', v_old,
    'score', 0,
    'cycle_no', v_g.cycle_no,
    'started_at', v_g.started_at
  );
end;
$$;

revoke all on function public.admin_chat_event_gauge_reset() from public, anon;
grant execute on function public.admin_chat_event_gauge_reset() to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 11) 오버레이 기본 높이를 새 1080×533 비율로 (기존 240 은 이전 테스트값)
-- ───────────────────────────────────────────────────────────────────────────
update public.topbar_config
   set event_height = 533,
       updated_at = now()
 where id = 1
   and event_height = 240;

notify pgrst, 'reload schema';

-- ═══════════════════════════════════════════════════════════════════════════
-- [검증 예시] (트랜잭션 안에서 rollback 하며 확인)
--   select public.get_chat_event_state() -> 'gauge';        -- goal 50 / score 0 ...
--   select public.chat_event_chat('UC_a','테스터A','안녕하세요','m1',now(),2);  -- gauge_score 1
--   select public.chat_event_chat('UC_a','테스터A','올포원 온!','m2',now(),2);  -- gauge_gain 2, gauge_score 3
-- ═══════════════════════════════════════════════════════════════════════════
