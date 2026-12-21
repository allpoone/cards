-- ═══════════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 · 제외 규칙 해제 패치 (2026-12-22)
--   · 사용자 지시: "ㅋㅋ도 걍 적용해", "제외없이 채팅이벤트 둘다 그냥 다 적용하자"
--   · public.chat_event_chat 에서 아래 두 제외 규칙을 완전히 제거한다.
--       ① `char_length(v_norm) < 2` → reason 'too_short' (1글자·ㅋㅋ·ㅎㅎ·숫자 등)
--       ② `v_gent.last_norm = v_norm` → reason 'repeat' (같은 말 연속 입력)
--   · 남기는 제외는 두 가지뿐:
--       - p_message_id 중복 방지(duplicate_message)
--       - 완전 빈 공백 메시지(btrim(v_msg) = '' → reason 'empty')
--   · 1글자, ㅋㅋ, ㅎㅎ, 같은 말 연속 입력까지 정시 룰렛 표 + 게이지 점수 둘 다 카운팅된다.
--   · 키워드 매칭(v_kw_norm <> '' and position(v_kw_norm in v_norm) > 0)은 기존 그대로.
--
--  적용 대상: Supabase 프로젝트 mibkujlbkjkvyuugepbp
--  멱등(idempotent) — 여러 번 실행해도 안전.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────────
-- 4) public.chat_event_chat — 채팅 1건: 정시 표 + 게이지(+1 / 키워드 +배수)
--    · 2026-12-22: 1글자·ㅋㅋ·ㅎㅎ·같은 말 연속 제외 규칙을 모두 해제 — 빈 메시지(공백)와
--      중복 message_id(duplicate_message)만 막고, 모든 채팅이 정시 표와 게이지에 동시에 반영된다.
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

  /* ① 빈 메시지(공백뿐)만 제외 — 1글자·ㅋㅋ·ㅎㅎ·같은 말 연속까지 모든 채팅을 인정한다 */
  if btrim(v_msg) = '' then
    if v_round.id is not null then
      select count(*), coalesce(sum(tickets), 0) into v_count, v_total
        from public.chat_event_entries where round_id = v_round.id;
    end if;
    return jsonb_build_object('ok', true, 'counted', false, 'reason', 'empty',
                              'tickets', coalesce(v_ent.tickets, 0),
                              'count', v_count, 'total_tickets', v_total,
                              'gauge_score', v_score_before, 'gauge_goal', v_goal,
                              'gauge_cycle_no', v_cycle);
  end if;

  /* ② 게이지 증가 — 일반 채팅 +1 · 키워드 포함 채팅 +배수 */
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

  /* ③ 정시 룰렛 표 — 진행 중 회차가 있고, 오늘 정시 룰렛에 아직 당첨되지 않은 사람만 +1 */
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

  /* ④ 게이지 저장 → 목표 도달 시 즉시 보너스 룰렛 1회 + 0 리셋 */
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


notify pgrst, 'reload schema';

-- ═══════════════════════════════════════════════════════════════════════════
-- [검증 예시] (트랜잭션 안에서 rollback 하며 확인)
--   begin;
--   update public.chat_event_config set gauge_goal = 10000 where id = 1;
--   select public.chat_event_chat('UC_test','테스터','ㅋㅋ','m1',now(),0);      -- counted true, gauge_gain 1
--   select public.chat_event_chat('UC_test','테스터','ㅋㅋ','m2',now(),0);      -- 같은 말 연속 counted true
--   select public.chat_event_chat('UC_test','테스터','1','m3',now(),0);         -- 1글자 counted true
--   select public.chat_event_chat('UC_test','테스터','ㅎㅎ','m4',now(),0);      -- counted true
--   select public.chat_event_chat('UC_test','테스터','올포원 두과자~','m5',now(),0); -- 키워드 gauge_gain 배수
--   select public.chat_event_chat('UC_test','테스터','   ','m6',now(),0);       -- counted false, reason empty
--   select public.chat_event_chat('UC_test','테스터','ㅋㅋ','m1',now(),0);      -- counted false, duplicate_message
--   rollback;
-- ═══════════════════════════════════════════════════════════════════════════
