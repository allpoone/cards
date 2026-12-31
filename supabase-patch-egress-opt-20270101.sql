-- 2027-01-01 · Supabase 무료 플랜 송신 대역폭(egress) 5.5GB 초과 대응 — 안전한 DB·폴링 최적화(1단계)
-- ① chat_event_live.tg_alerted_ids(최근 500개 · 약 23KB JSON) 를 별도 테이블 public.chat_event_tg_alerted 로 분리
--    → chat_event_live 행이 가벼워지고 chat_event_claim_poll 응답(매 폴링)이 23KB → 1KB 미만으로 줄어든다.
-- ② 텔레그램 중복 방지: 새 message_id 만 원자적으로 등록하고 새 것만 돌려주는 public.chat_event_tg_claim_new(text[]) 추가
--    (chat-event-poll Edge Function v30 이 이 RPC 를 쓴다 · 오래된 id 는 최근 500개만 유지 — 기존 TG_ID_MEMORY=500 과 동일)
-- ③ chat_event_claim_poll 반환 JSON 에서 tg_alerted_ids 제외 (이중 안전)
-- ④ cron.job_run_details / net._http_response 오래된 로그(2일 이상) 정리 + 매시간 자동 정리 잡 등록
-- 주문·결제 함수(place_order / auto_confirm_deposit / update_order_status)는 건드리지 않는다.
-- 되돌리기: scratch/supabase-backup-20270101/functions_before.sql · chat_event_live_row_before.json

begin;

-- 1) 텔레그램 중복 방지용 최근 message_id 저장 테이블 ─────────────────────────
create table if not exists public.chat_event_tg_alerted (
  message_id text primary key,
  alerted_at timestamptz not null default now()
);
create index if not exists chat_event_tg_alerted_at_idx
  on public.chat_event_tg_alerted (alerted_at desc);

alter table public.chat_event_tg_alerted enable row level security;
revoke all on table public.chat_event_tg_alerted from public, anon, authenticated;
grant all on table public.chat_event_tg_alerted to service_role;

-- 기존 chat_event_live.tg_alerted_ids 값 이전 (오래된 것부터 순서 유지)
insert into public.chat_event_tg_alerted (message_id, alerted_at)
select btrim(e.value),
       now() - ((jsonb_array_length(l.tg_alerted_ids) - e.ordinality) * interval '100 milliseconds')
  from public.chat_event_live l
 cross join lateral jsonb_array_elements_text(l.tg_alerted_ids) with ordinality as e(value, ordinality)
 where l.id = 1
   and jsonb_typeof(l.tg_alerted_ids) = 'array'
   and btrim(coalesce(e.value, '')) <> ''
on conflict (message_id) do nothing;

-- 2) 새 message_id 만 등록하고 '새 것'만 돌려주는 RPC ──────────────────────────
create or replace function public.chat_event_tg_claim_new(p_ids text[])
returns text[]
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_new text[];
begin
  if p_ids is null or coalesce(array_length(p_ids, 1), 0) = 0 then
    return '{}'::text[];
  end if;

  with ins as (
    insert into public.chat_event_tg_alerted (message_id)
    select distinct btrim(x)
      from unnest(p_ids) as x
     where x is not null and btrim(x) <> ''
    on conflict (message_id) do nothing
    returning message_id
  )
  select coalesce(array_agg(message_id), '{}'::text[]) into v_new from ins;

  /* 기존 TG_ID_MEMORY=500 과 같은 기억 길이 — 최근 500개만 유지 */
  if (select count(*) from public.chat_event_tg_alerted) > 500 then
    delete from public.chat_event_tg_alerted
     where message_id not in (
       select message_id
         from public.chat_event_tg_alerted
        order by alerted_at desc, message_id desc
        limit 500
     );
  end if;

  return v_new;
end;
$function$;

revoke all on function public.chat_event_tg_claim_new(text[]) from public, anon, authenticated;
grant execute on function public.chat_event_tg_claim_new(text[]) to service_role;

-- 3) chat_event_claim_poll — 응답의 live JSON 에서 tg_alerted_ids 제외 ─────────
create or replace function public.chat_event_claim_poll(p_min_ms integer default 500, p_lease_ms integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_rows int;
  v_live public.chat_event_live;
  v_min  int := greatest(coalesce(p_min_ms, 500), 0);
  v_lease int := greatest(coalesce(p_lease_ms, 5000), 100);
begin
  /* 단일 UPDATE 가 원자적으로 잠금을 잡는다:
     - 이전 실행의 lease 가 끝났거나 없고
     - 직전 claim 이후 v_min ms 가 지났으면 */
  update public.chat_event_live
     set last_claim_at = now(),
         lease_until = now() + (v_lease * interval '1 millisecond'),
         updated_at = now()
   where id = 1
     and (lease_until is null or lease_until <= now())
     and (last_claim_at is null or now() - last_claim_at >= (v_min * interval '1 millisecond'));
  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    /* 잠금 성공 시 chat_event_live 행을 함께 돌려줘 Edge Function 이 getLive() 왕복을 줄인다.
       2027-01-01: 매 폴링 응답에 23KB 를 싣던 tg_alerted_ids(지금은 별도 테이블)는 빼고 돌려준다. */
    select * into v_live from public.chat_event_live where id = 1;
    return jsonb_build_object('claimed', true, 'live', to_jsonb(v_live) - 'tg_alerted_ids');
  end if;

  select * into v_live from public.chat_event_live where id = 1;
  return jsonb_build_object(
    'claimed', false,
    'busy', coalesce(v_live.lease_until > now(), false),
    'next_in_ms', greatest(30, least(1000,
      case
        when v_live.lease_until is not null and v_live.lease_until > now()
          then ceil(extract(epoch from (v_live.lease_until - now())) * 1000 + 20)::int
        else ceil(v_min - coalesce(extract(epoch from (now() - v_live.last_claim_at)) * 1000, 0) + 20)::int
      end))::int
  );
end;
$function$;

-- 4) chat_event_live 행에서 tg_alerted_ids 비우기(컬럼 정의·NOT NULL 제약은 되돌리기 대비 유지 → 빈 배열) ──
update public.chat_event_live
   set tg_alerted_ids = '[]'::jsonb
 where id = 1
   and tg_alerted_ids is not null
   and tg_alerted_ids <> '[]'::jsonb;

commit;

-- 5) 오래된 시스템 로그 정리 + 매시간 자동 정리 잡 ─────────────────────────────
--    cron.job_run_details 는 1초 폴링 잡(apo_chat_event_poll)으로 하루 8.6만 행씩 쌓여 135MB 까지 커졌다.
--    최근 2일치(~17만 행)만 남기고 지운다. net._http_response 도 2일 이상 된 것만 정리한다.
delete from cron.job_run_details where start_time < now() - interval '2 days';
delete from net._http_response where created < now() - interval '2 days';

select cron.schedule(
  'apo-cleanup-system-logs',
  '17 * * * *',
  $$delete from cron.job_run_details where start_time < now() - interval '2 days'; delete from net._http_response where created < now() - interval '2 days';$$
);
