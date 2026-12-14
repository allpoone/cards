-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 v20 — 채팅 횟수 비례 가중치 추첨 (2026-12-14 작성)
--
--  jun님 요청: "채팅 많이 친 사람이 당첨확률 높게"
--              "!손 뿐만 아니라 일반 채팅도 다 응모되게"
--              "너무 같은거 연속으로 치는건 안되게 (ㅋㅋㅋㅋ 치고 다음에 ㅋㅋ 는 안 되게)"
--              "그리고 한글자 도배같은것도안되게해줘"  (2026-12-14 추가)
--
--  바뀌는 것
--   1) chat_event_entries 에 tickets(표) · last_message · last_norm · last_chat_at 추가
--      — 회차마다 사람 1명 = 1행, 그 사람이 인정받은 채팅 수가 tickets.
--   2) public.chat_event_chat(...) : 채팅 1건을 표로 세는 RPC(Edge Function 전용)
--      · message_id 중복 제거(chat_event_messages)
--      · 한 글자 도배 차단 — 정규화 결과가 2글자 미만(0·1글자)이면 무효(reason 'too_short')
--        ㅋ / ㅋㅋㅋㅋ / ㅎㅎㅎ / 1111 / 아 / 아아아 → 1글자 → 무효
--        안녕 / 대박 / 가즈아 / 와 ㅋㅋ → 2글자 이상 → 표 +1
--      · 같은 말 연속 도배 차단 — 정규화(공백·문장부호 제거 + 반복문자 축약) 후 직전과 같으면 무효
--        ㅋㅋㅋㅋ → ㅋ / ㅋㅋ → ㅋ / ㅋㅋㅋ! → ㅋ / ㅎㅎㅎ → ㅎ / 와아아아 → 와아 / 1111 → 1
--      · 2초 안 연타는 1표만(쿨타임)
--   3) public.chat_event_join(!손) — 2026-12-14부터 화면·안내에서는 !손 을 쓰지 않는다(일반 채팅 자동응모).
--      StreamElements 명령이 남아 있어도 1표로 동작하도록 예전과 똑같이 둔다(호환용 · 문구는 '!손 응모').
--   4) private.chat_event_draw_locked : 표 수 비례 확률로 당첨자 1명.
--   5) get_chat_event_state / admin_chat_event_state : entries[].tickets, last_drawn.entry_weights 추가.
--   6) public.chat_event_live + public.chat_event_poll : 유튜브 라이브 채팅 폴러 트리거(pg_net).
--
--  기존 회차·당첨 기록은 그대로. 기존 응모 행은 tickets=1 로 채워져 예전과 똑같이 동작한다.
--  ⚠️ 이 파일 하나로 롤백 가능: 맨 아래 [롤백] 블록 참고.
-- ═══════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────
-- 1) 표(tickets) · 도배 방지용 컬럼
-- ───────────────────────────────────────────────────────────────────────
alter table public.chat_event_entries
  add column if not exists tickets        int          not null default 1,
  add column if not exists last_message   text,
  add column if not exists last_norm      text,
  add column if not exists last_chat_at   timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.chat_event_entries'::regclass
       and conname  = 'chat_event_entries_tickets_range'
  ) then
    alter table public.chat_event_entries
      add constraint chat_event_entries_tickets_range check (tickets between 1 and 100000);
  end if;
end $$;

create index if not exists chat_event_entries_tickets_idx
  on public.chat_event_entries (round_id, tickets desc);

-- ───────────────────────────────────────────────────────────────────────
-- 2) 이미 센 메시지(중복 수집 방지) — 폴러가 같은 배치를 두 번 읽어도 표가 안 늘어난다
-- ───────────────────────────────────────────────────────────────────────
create table if not exists public.chat_event_messages (
  message_id  text        primary key,
  round_id    uuid,
  user_key    text,
  received_at timestamptz not null default now()
);
create index if not exists chat_event_messages_received_idx
  on public.chat_event_messages (received_at);

alter table public.chat_event_messages enable row level security;
revoke all on public.chat_event_messages from anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────
-- 3) 채팅 정규화 — 공백·문장부호 제거 후 같은 글자 반복을 1개로 축약
--    'ㅋㅋㅋㅋ' / 'ㅋㅋ' / 'ㅋㅋㅋ!'  → 'ㅋ'
--    'ㅎㅎㅎ' → 'ㅎ' · '와아아아' → '와아' · '1111' → '1' · 'Hi!!' → 'hi'
-- ───────────────────────────────────────────────────────────────────────
create or replace function private.chat_event_norm(p_text text)
returns text
language sql
immutable
as $$
  select left(
           regexp_replace(
             regexp_replace(lower(coalesce(p_text, '')),
                            '[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]', '', 'g'),
             '(.)\1+', '\1', 'g'),
         200);
$$;

-- ───────────────────────────────────────────────────────────────────────
-- 4) 채팅 1건을 표로 세는 RPC — Edge Function(service_role)만 호출
-- ───────────────────────────────────────────────────────────────────────
create or replace function public.chat_event_chat(
  p_user_key   text,
  p_name       text        default null,
  p_message    text        default null,
  p_message_id text        default null,
  p_at         timestamptz default null,
  p_min_gap    numeric     default 2
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_key    text := btrim(coalesce(p_user_key, ''));
  v_name   text := btrim(coalesce(p_name, ''));
  v_msg    text := coalesce(p_message, '');
  v_norm   text;
  v_at     timestamptz := coalesce(p_at, now());
  v_round  public.chat_event_rounds;
  v_ent    public.chat_event_entries;
  v_wins   int;
  v_count  int := 0;
  v_total  int := 0;
  v_gap    numeric := least(greatest(coalesce(p_min_gap, 2), 0), 30);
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

  select * into v_round
    from public.chat_event_rounds
   where status = 'active'
     and ends_at > now()
   order by started_at desc
   limit 1;

  if v_round.id is null then
    return jsonb_build_object('ok', false, 'error', 'notime');
  end if;

  select count(*) into v_wins
    from public.chat_event_winners
   where user_key = v_key
     and won_date_kst = (now() at time zone 'Asia/Seoul')::date;

  if v_wins >= 2 then
    select count(*), coalesce(sum(tickets), 0) into v_count, v_total
      from public.chat_event_entries where round_id = v_round.id;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'wins_today', 'wins_today', v_wins,
                              'count', v_count, 'total_tickets', v_total);
  end if;

  select * into v_ent
    from public.chat_event_entries
   where round_id = v_round.id
     and user_key = v_key;

  /* ① 한 글자 도배 차단 — 정규화 결과가 2글자 미만(0·1글자)이면 표를 주지 않는다.
     'ㅋ' · 'ㅋㅋㅋㅋ' · 'ㅎㅎㅎ' · '1111' · '아' · '아아아' → 1글자 → 무효
     '안녕' · '대박' · '가즈아' · '와 ㅋㅋ' → 2글자 이상 → 표 +1 (직전과 같으면 아래 ②에서 무효) */
  if char_length(v_norm) < 2 then
    select count(*), coalesce(sum(tickets), 0) into v_count, v_total
      from public.chat_event_entries where round_id = v_round.id;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'too_short',
                              'tickets', coalesce(v_ent.tickets, 1),
                              'count', v_count, 'total_tickets', v_total);
  end if;

  /* ② 같은 말 연속 도배 — 정규화 값이 직전과 같으면 표를 주지 않는다 */
  if v_ent.id is not null
     and v_ent.last_norm is not null
     and v_ent.last_norm = v_norm then
    select count(*), coalesce(sum(tickets), 0) into v_count, v_total
      from public.chat_event_entries where round_id = v_round.id;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'repeat',
                              'tickets', coalesce(v_ent.tickets, 1),
                              'count', v_count, 'total_tickets', v_total);
  end if;

  /* ③ 연타 쿨타임(기본 2초) */
  if v_ent.id is not null
     and v_ent.last_chat_at is not null
     and v_gap > 0
     and (v_at - v_ent.last_chat_at) < make_interval(secs => v_gap) then
    select count(*), coalesce(sum(tickets), 0) into v_count, v_total
      from public.chat_event_entries where round_id = v_round.id;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'cooldown',
                              'tickets', coalesce(v_ent.tickets, 1),
                              'count', v_count, 'total_tickets', v_total);
  end if;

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

  select count(*), coalesce(sum(tickets), 0)
    into v_count, v_total
    from public.chat_event_entries
   where round_id = v_round.id;

  return jsonb_build_object(
    'ok', true,
    'counted', true,
    'reason', 'counted',
    'tickets', v_ent.tickets,
    'count', v_count,
    'total_tickets', v_total,
    'round_no', v_round.round_no
  );
end;
$$;

revoke all on function public.chat_event_chat(text, text, text, text, timestamptz, numeric)
  from public, anon, authenticated;
grant execute on function public.chat_event_chat(text, text, text, text, timestamptz, numeric)
  to service_role;

-- ───────────────────────────────────────────────────────────────────────
-- 5) !손 응모(호환용) — StreamElements → chat-event-join → 여기
--    · 2026-12-14부터 화면 안내에서는 !손 을 뺐다(일반 채팅 자동응모). 명령이 남아 있어도 1표로 동작하게 둔다.
--    · 정규화 글자 수 규칙에 걸리지 않도록 message 를 '!손 응모' 로 넘긴다(정규화 '손응모' = 3글자).
-- ───────────────────────────────────────────────────────────────────────
create or replace function public.chat_event_join(p_user_key text, p_name text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_key   text := btrim(coalesce(p_user_key, ''));
  v_name  text := btrim(coalesce(p_name, ''));
  v_res   jsonb;
  v_tk    int := 1;
  v_count int := 0;
  v_wins  int := 0;
begin
  if v_key = '' then
    return jsonb_build_object('ok', false, 'error', 'nokey',
      'message', '응모 정보를 확인하지 못했어요. 잠시 후 다시 !손 을 입력해 주세요.');
  end if;
  if v_name = '' then v_name := '시청자'; end if;
  v_name := left(v_name, 20);

  v_res := public.chat_event_chat(v_key, v_name, '!손 응모', null, now(), 2);

  if coalesce(v_res ->> 'error', '') = 'notime' then
    return jsonb_build_object('ok', false, 'error', 'notime',
      'message', '지금은 이벤트 응모 시간이 아니에요! 이벤트가 시작되면 !손 을 다시 입력해 주세요.');
  end if;
  if coalesce(v_res ->> 'error', '') = 'nokey' then
    return jsonb_build_object('ok', false, 'error', 'nokey',
      'message', '응모 정보를 확인하지 못했어요. 잠시 후 다시 !손 을 입력해 주세요.');
  end if;

  v_tk    := coalesce((v_res ->> 'tickets')::int, 1);
  v_count := coalesce((v_res ->> 'count')::int, 0);
  v_wins  := coalesce((v_res ->> 'wins_today')::int, 0);

  if coalesce(v_res ->> 'reason', '') = 'wins_today' then
    return jsonb_build_object('ok', false, 'error', 'limit', 'wins_today', v_wins,
      'message', '@' || v_name || ' 님은 오늘 이미 2회 당첨되셨어요!');
  end if;

  if coalesce((v_res ->> 'counted')::boolean, false) then
    return jsonb_build_object('ok', true, 'new', v_tk = 1, 'count', v_count, 'tickets', v_tk,
      'wins_today', v_wins,
      'message', '🖐 @' || v_name || ' 님 응모 완료! (참여 ' || v_count || '명 · 내 표 ' || v_tk || '표)');
  end if;

  if coalesce(v_res ->> 'reason', '') = 'repeat' then
    return jsonb_build_object('ok', true, 'new', false, 'count', v_count, 'tickets', v_tk,
      'message', '@' || v_name || ' 님, 같은 채팅은 한 번만 인정돼요! (내 표 ' || v_tk || '표)');
  end if;

  return jsonb_build_object('ok', true, 'new', false, 'count', v_count, 'tickets', v_tk,
    'message', '@' || v_name || ' 님 응모 중! (참여 ' || v_count || '명 · 내 표 ' || v_tk || '표)');
end;
$$;

-- ───────────────────────────────────────────────────────────────────────
-- 6) 유튜브 라이브 채팅 폴러 — 폴링 상태 한 줄 + 트리거 RPC
--    · 실제 수집은 Edge Function `chat-event-poll` 이 한다(비밀키는 DB에만).
--    · 오버레이/관리자 화면이 chat_event_poll() 을 불러 4초에 한 번만 Edge Function 을 깨운다.
--    · 오버레이가 꺼져 있어도 pg_cron 이 1분마다 한 번씩 보험으로 돌린다.
-- ───────────────────────────────────────────────────────────────────────
create table if not exists public.chat_event_live (
  id           int         primary key default 1,
  video_id     text,
  continuation text,
  last_poll_at timestamptz,
  last_ok_at   timestamptz,
  last_error   text,
  last_count   int         not null default 0,
  updated_at   timestamptz not null default now(),
  constraint chat_event_live_single check (id = 1)
);
insert into public.chat_event_live (id) values (1) on conflict (id) do nothing;
alter table public.chat_event_live enable row level security;
revoke all on public.chat_event_live from anon, authenticated;

alter table private.shop_settings
  add column if not exists chat_poll_url text;   -- 배포 때 채운다: …/functions/v1/chat-event-poll?k=<CHAT_POLL_KEY>

create or replace function public.chat_event_poll(p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_live public.chat_event_live;
  v_url  text;
begin
  select * into v_live from public.chat_event_live where id = 1;
  if v_live.id is null then
    return jsonb_build_object('ok', false, 'error', 'not_ready');
  end if;

  /* 4초 안에 또 부르면 그냥 넘어간다(여러 오버레이·관리자 창이 동시에 불러도 유튜브 호출은 한 번) */
  if not coalesce(p_force, false)
     and v_live.last_poll_at is not null
     and now() - v_live.last_poll_at < interval '4 seconds' then
    return jsonb_build_object('ok', true, 'skipped', true,
                              'next_in_ms', greatest(0, 4000 - (extract(epoch from (now() - v_live.last_poll_at)) * 1000)::int));
  end if;

  select chat_poll_url into v_url from private.shop_settings where id = 1;
  if coalesce(btrim(v_url), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'no_url');
  end if;

  update public.chat_event_live set last_poll_at = now(), updated_at = now() where id = 1;
  perform net.http_get(url := v_url, timeout_milliseconds := 6000);
  return jsonb_build_object('ok', true, 'fired', true);
end;
$$;

grant execute on function public.chat_event_poll(boolean) to anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────
-- 7) 함수 본문 교체 (운영 DB에서 받은 최신 정의에 가중치만 반영)
-- ───────────────────────────────────────────────────────────────────────
-- private.chat_event_draw_locked() — 가중치 추첨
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
    /* 참여자 1명 이상: 꽝 칸 없이 후보 중 1명 — v20 은 **표(tickets) 수 비례** 확률로 뽑는다.
       (지수 경쟁 방식: -ln(U)/w 가 가장 작은 사람이 당첨 → 확률 ∝ w.
        10표 vs 5표면 10/15 : 5/15. 룰렛 칸 넓이와 같은 비율이라 화면과 실제 확률이 일치한다.) */
    select e.* into v_pick
      from public.chat_event_entries e
     where e.round_id = v_round.id
       and (select count(*) from public.chat_event_winners w
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2
     order by (-1 * ln(greatest(random(), 1e-9))) / greatest(coalesce(e.tickets, 1), 1)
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

-- public.get_chat_event_state() — entries[].tickets / last_drawn.entry_weights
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

    /* v20 — 표(tickets) 수를 함께 내려준다. 순서는 표 많은 사람부터(동률이면 먼저 응모한 순). */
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
           'entries_detail',      t.entries_detail,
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
      'winner_name', v_drawn.winner_name,
      'is_miss', coalesce(v_drawn.is_miss, false),
      'prize_points', v_drawn.reward_points,
      'drawn_at', coalesce(v_drawn.drawn_at, v_drawn.ends_at),
      'entries', coalesce(v_d_entries, '[]'::jsonb),
      /* v20 — 룰렛 칸 넓이용 [{name, tickets}] */
      'entry_weights', coalesce(v_d_weights, '[]'::jsonb),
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

-- public.admin_chat_event_state() — entries[].tickets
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

    /* v20 — 표(tickets) 수 포함, 표 많은 순 */
    select coalesce(jsonb_agg(jsonb_build_object(
             'no', t.rn, 'name', t.display_name, 'tickets', t.tickets,
             'wins_today', t.wins) order by t.rn), '[]'::jsonb)
      into v_entries
      from (
        select e.display_name,
               e.tickets,
               row_number() over (order by e.tickets desc, e.created_at, e.id) as rn,
               (select count(*) from public.chat_event_winners w
                 where w.user_key = e.user_key and w.won_date_kst = v_today) as wins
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
             where w.user_key = e.user_key and w.won_date_kst = v_today) < 2;
  else
    v_entries := '[]'::jsonb;
    v_count := 0;
  end if;

  /* ── 오늘 당첨자 — 당첨 '건'마다 1행 (같은 사람 2회면 카드 2개) ──
     · 각 행이 자기 winner_id(pay_winner_id)를 갖고 있어 건별로 [지급]할 수 있다.
     · member_user_id 는 당첨 건의 user_id → 없으면 연결표 값(연결돼 있으면 지급 가능). */
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             t.id,
           'winner_id',      t.id,
           'user_key',       t.user_key,
           'user_name',      t.name,
           'name',           t.name,
           'round_no',       t.round_no,
           'total_wins',     t.total_wins,
           'wins',           t.wins,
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
             to_char(w.won_at at time zone 'Asia/Seoul', 'HH24:MI') as time,
             coalesce(w.points_granted, false) as granted,
             w.granted_at,
             w.user_id as winner_user_id,
             l.user_id as member_user_id,
             l.member_name,
             l.phone as member_phone,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key) as total_wins,
             (select count(*) from public.chat_event_winners x
               where x.user_key = w.user_key and x.won_date_kst = v_today) as wins,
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
           'entries_detail',      t.entries_detail,
           'prize_points',        t.prize_points,
           'paid',                t.paid,
           'paid_at',             t.paid_at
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
    /* v20 — 유튜브 일반 채팅 수집 폴러 상태(관리자 화면 한 줄 표시) */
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

-- ───────────────────────────────────────────────────────────────────────
-- 8) 청소·보험 cron (이미 있으면 이름으로 교체)
-- ───────────────────────────────────────────────────────────────────────
do $$ begin perform cron.unschedule('apo_chat_event_messages_cleanup'); exception when others then null; end $$;
do $$ begin perform cron.unschedule('apo_chat_event_poll');            exception when others then null; end $$;

select cron.schedule('apo_chat_event_messages_cleanup', '0 4 * * *',
  $$delete from public.chat_event_messages where received_at < now() - interval '3 days'$$);

select cron.schedule('apo_chat_event_poll', '* * * * *',
  $$select public.chat_event_poll(false)$$);

-- ═══════════════════════════════════════════════════════════════════════
-- [검증] 적용 뒤 아래 select 로 확인
--   select private.chat_event_norm('ㅋㅋㅋㅋ'), private.chat_event_norm('ㅋㅋ'),
--          private.chat_event_norm('ㅋㅋㅋ!'), private.chat_event_norm('와아아아'),
--          private.chat_event_norm('1111');   -- 모두 ㅋ / ㅋ / ㅋ / 와아 / 1
--   -- 한 글자 도배 차단: char_length(norm) < 2 → reason 'too_short'
--   select public.chat_event_chat('UC_test','테스터','ㅋㅋㅋ','m1',now(),2);   -- counted=false, too_short
--   select public.chat_event_chat('UC_test','테스터','안녕','m2',now(),2);      -- counted=true
--   select round_no, status, tickets from public.chat_event_entries order by created_at desc limit 10;
-- ═══════════════════════════════════════════════════════════════════════
-- [롤백] 가중치만 끄고 예전 동작(1명 1표)으로 되돌리려면:
--   update public.chat_event_entries set tickets = 1;                -- 모두 1표로
--   (그리고 chat-event-poll Edge Function 을 지우고:)
--   select cron.unschedule('apo_chat_event_poll');
--   select cron.unschedule('apo_chat_event_messages_cleanup');
--   drop function if exists public.chat_event_chat(text,text,text,text,timestamptz,numeric);
--   drop function if exists private.chat_event_norm(text);
--   alter table public.chat_event_entries drop column if exists last_message, last_norm, last_chat_at;
--   alter table public.chat_event_entries drop column if exists tickets;
--   drop table if exists public.chat_event_messages;
--   drop table if exists public.chat_event_live;
--   alter table private.shop_settings drop column if exists chat_poll_url;
--   -- 이후 예전 정의 파일(supabase-patch-chat-event-no-blank.sql 등)로 함수 3종 재적용
-- ═══════════════════════════════════════════════════════════════════════
