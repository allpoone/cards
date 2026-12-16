-- ─────────────────────────────────────────────────────────────
-- ALL PO ONE — [회원 관리] 회원 카드의 '총 결제'를 누르면 그 회원의 주문내역
--
--   목적: admin_list_orders 는 최근 300건만 내려 주므로, 회원 카드에서 그 회원의
--         주문내역을 볼 때는 그 회원 것만 따로 받아 옵니다.
--
--   규칙: 로그인 주문만 (o.user_id = p_user_id). 비회원 주문(user_id 없음)은
--         전화번호가 같아도 섞지 않습니다 — 2026-12-15 사장님 지시.
--         상태는 입금대기·입금완료·개봉완료·발송준비중·발송완료·취소 전부 내려 주고,
--         화면에서 '총 결제'(paid·opened·preparing·shipped) 기준 합계와 구분해 보여 줍니다.
--
--   반환: public.order_json(o.id) 와 같은 주문 JSON 배열 (created_at desc)
-- ─────────────────────────────────────────────────────────────

create or replace function public.admin_member_orders(
  p_user_id uuid,
  p_limit   integer default 200,
  p_pin     text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_result jsonb;
begin
  perform private.assert_admin(p_pin);

  if p_user_id is null then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  select coalesce(
           jsonb_agg(
             public.order_json(o.id) || jsonb_build_object('prize_note', coalesce(o.prize_note, ''))
             order by o.created_at desc
           ),
           '[]'::jsonb
         )
    into v_result
    from (
      select o.id, o.created_at, o.prize_note
        from public.orders o
       where o.user_id = p_user_id          -- 로그인 주문만 (비회원 주문 제외)
       order by o.created_at desc
       limit greatest(1, least(coalesce(p_limit, 200), 500))
    ) o;

  return coalesce(v_result, '[]'::jsonb);
end;
$fn$;

comment on function public.admin_member_orders(uuid, integer, text) is
  '사장님: 한 회원의 주문내역(로그인 주문만, 최신순). 회원 카드 총 결제 클릭에 씁니다.';

revoke all on function public.admin_member_orders(uuid, integer, text) from public;
grant execute on function public.admin_member_orders(uuid, integer, text) to anon, authenticated;

notify pgrst, 'reload schema';
