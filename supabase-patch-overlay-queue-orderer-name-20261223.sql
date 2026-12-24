-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 오버레이 실시간 주문 대기열 주문자 이름 표시 되돌림 (2026-12-23)
--   사용자 요청: "오버레이에 힛뽑은사람은 닉네임으로뜨고 주문자는 이름으로뜨게해야지"
--
--   2026-12-22 supabase-patch-4man-nickname-social-id-20261222.sql 에서
--   private.order_display_name 을 닉네임 우선(profiles.nickname → apo_nickname
--   → username → customer_name)으로 바꾸면서, 실시간 주문 대기열
--   (public.get_oripa_live_queue 4개 오버로드 · public.get_oripa_live_queue_one)의
--   name 이 주문자 실명 대신 회원 닉네임으로 내려가고 있었다.
--   예) APO-20261223-FZR7 주문자 이진석 → 대기열에 "그아악"(닉네임)으로 표시됨.
--
--   수정:
--     private.order_display_name — 주문자 이름(orders.customer_name) 우선,
--     비어 있을 때만 회원 이름(profiles.name → auth meta name → username) → '고객'
--
--   영향 범위(2026-12-23 DB pg_proc 조회): private.order_display_name 은
--   get_oripa_live_queue 4개 오버로드와 get_oripa_live_queue_one 에서만 쓰인다.
--   public.get_oripa_board 의 top_hits(상위 힛 3 당첨자 닉네임 우선)는 그대로 둔다.
--   여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

create or replace function private.order_display_name(p_user_id uuid, p_customer_name text)
returns text
language sql
stable
security definer
set search_path to 'public', 'auth'
as $function$
  select coalesce(
    nullif(btrim(coalesce(p_customer_name, '')), ''),
    nullif(btrim(coalesce((select pr.name from public.profiles pr where pr.id = p_user_id), '')), ''),
    nullif(btrim(coalesce((select jsonb_extract_path_text(u.raw_user_meta_data, 'name') from auth.users u where u.id = p_user_id), '')), ''),
    nullif(btrim(coalesce((select jsonb_extract_path_text(u.raw_user_meta_data, 'username') from auth.users u where u.id = p_user_id), '')), ''),
    '고객'
  );
$function$;

grant execute on function private.order_display_name(uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
