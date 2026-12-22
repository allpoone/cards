-- ============================================================================
-- ALL PO ONE — 초저지연 실시간 채팅창(chat.html)용 채팅 폴러 패치 (2026-12-22 v27)
-- 운영 DB 적용용 (여러 번 실행해도 안전)
--
--  · public.chat_event_poll(p_force): 최소 간격 4초 → 0.5초(500ms) 단축
--    (오버레이·크론이 pg_net 으로 Edge Function 을 깨우는 간격)
--  · chat.html 은 Edge Function `chat-event-poll?public=1` 을 브라우저에서 직접 호출한다.
--    → 동시 실행 방지(lease) + 0.5초 최소 간격을 DB 에서 원자적으로 판정하는
--      public.chat_event_claim_poll(p_min_ms, p_lease_ms) / public.chat_event_release_poll() 추가.
--      (service_role 전용 — Edge Function 만 호출)
--  · chat_event_live 에 lease_until · last_claim_at 컬럼 추가.
-- ============================================================================

alter table public.chat_event_live add column if not exists lease_until timestamptz;
alter table public.chat_event_live add column if not exists last_claim_at timestamptz;
-- (직전 시도에서 추가했던 poll_request_id 는 사용하지 않는다)
alter table public.chat_event_live drop column if exists poll_request_id;

-- ── 1) Edge Function 호출 잠금: 0.5초 최소 간격 + lease(동시 실행 방지) ────────────────
create or replace function public.chat_event_claim_poll(
  p_min_ms integer default 500,
  p_lease_ms integer default 5000
) returns jsonb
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
    /* 잠금 성공 시 chat_event_live 행을 함께 돌려줘 Edge Function 이 getLive() 왕복을 줄인다 */
    select * into v_live from public.chat_event_live where id = 1;
    return jsonb_build_object('claimed', true, 'live', to_jsonb(v_live));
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

revoke all on function public.chat_event_claim_poll(integer, integer) from public, anon, authenticated;
grant execute on function public.chat_event_claim_poll(integer, integer) to service_role;

create or replace function public.chat_event_release_poll()
returns void
language sql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  update public.chat_event_live
     set lease_until = null, updated_at = now()
   where id = 1 and lease_until is not null;
$function$;

revoke all on function public.chat_event_release_poll() from public, anon, authenticated;
grant execute on function public.chat_event_release_poll() to service_role;

-- ── 2) public.chat_event_poll(): 4초 → 0.5초 쿨다운 (pg_net 으로 Edge Function 깨우기) ─────
create or replace function public.chat_event_poll(p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_live public.chat_event_live;
  v_url  text;
begin
  select * into v_live from public.chat_event_live where id = 1;
  if v_live.id is null then
    return jsonb_build_object('ok', false, 'error', 'not_ready');
  end if;

  /* chat.html 이 Edge Function(?public=1)을 직접 연속 호출 중이면(최근 3초 내 claim) pg_net 으로 또 깨우지 않는다 */
  if not coalesce(p_force, false)
     and v_live.last_claim_at is not null
     and now() - v_live.last_claim_at < interval '3 seconds' then
    return jsonb_build_object('ok', true, 'skipped', true, 'direct', true, 'next_in_ms', 300);
  end if;

  /* 0.5초 안에 또 부르면 그냥 넘어간다(여러 오버레이·관리자 창이 동시에 불러도 유튜브 호출은 한 번) */
  if not coalesce(p_force, false)
     and v_live.last_poll_at is not null
     and now() - v_live.last_poll_at < interval '0.5 seconds' then
    return jsonb_build_object('ok', true, 'skipped', true,
                              'next_in_ms', greatest(0, ceil(500 - (extract(epoch from (now() - v_live.last_poll_at)) * 1000))::int));
  end if;

  select chat_poll_url into v_url from private.shop_settings where id = 1;
  if coalesce(btrim(v_url), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'no_url');
  end if;

  update public.chat_event_live set last_poll_at = now(), updated_at = now() where id = 1;
  perform net.http_get(url := v_url, timeout_milliseconds := 6000);
  return jsonb_build_object('ok', true, 'fired', true);
end;
$function$;

notify pgrst, 'reload schema';
