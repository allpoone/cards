-- [상품 관리] 오리파 카드에 '이번 회차 결제금액' 표시
-- ─────────────────────────────────────────────────────────────
-- · 이번 회차 = products.oripa_round_reset_at(마지막 [새 회차 초기화] 시각) 이후에 만들어진 주문.
--   (그 값이 없으면 처음부터 — 아직 한 번도 초기화하지 않은 상품)
--   번호판(get_oripa_board)도 같은 기준(주문 created_at)으로 회차를 가르므로, 화면의
--   '팔린 구수'와 '결제금액'이 서로 어긋나지 않습니다.
-- · 세는 주문 상태: paid(입금완료) / opened(개봉완료) / preparing(발송준비중) / shipped(발송완료)
--   → 입금대기·취소·만료는 빠집니다. 주문 관리의 '확정 매출 합계', 회원 관리의
--     '총 결제금액'과 같은 기준입니다.
-- · 금액 3가지
--     gross  = 정가 합계 (order_items.line_total 합 = 1구 가격 × 판 구수)
--     paid   = 실결제 합계 (그 상품 몫의 주문 결제액 — 포인트·쿠폰 할인 반영, 배송비 제외)
--     points = 그 상품 몫으로 쓴 포인트 (paid 를 줄인 만큼)
--   한 주문에 오리파와 다른 상품이 섞여 있으면 line_total 비율로 나눠 셉니다.
-- · [새 회차 초기화](admin_reset_oripa_round)가 oripa_round_reset_at 을 now() 로 밀기 때문에
--   초기화 직후에는 0원부터 다시 쌓입니다. 주문·매출 기록 자체는 지우지 않습니다.
-- · 관리자 전용: private.assert_admin 으로 막고, anon/public 실행 권한은 회수합니다.

create or replace function public.admin_oripa_round_stats(p_product_id text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id  text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_out jsonb;
begin
  perform private.assert_admin(null);

  with prod as (
    select p.id,
           p.name,
           coalesce(p.total_slots, 0)                as total_slots,
           coalesce(p.oripa_start_no, 1)             as start_no,
           coalesce(p.oripa_round_no, 1)             as round_no,
           p.oripa_round_reset_at                    as reset_at
      from public.products p
     where p.type = 'oripa'
       and (v_id is null or p.id = v_id)
  ), lines as (
    select i.product_id,
           i.order_id,
           coalesce(i.qty, 0)            as qty,
           coalesce(i.line_total, 0)     as line_total,
           coalesce(o.total_amount, 0)   as total_amount,
           coalesce(o.shipping_fee, 0)   as shipping_fee,
           coalesce(o.subtotal_amount, 0) as subtotal_amount,
           coalesce(o.used_points, 0)    as used_points,
           o.created_at
      from public.order_items i
      join public.orders o on o.id = i.order_id
     where o.status in ('paid', 'opened', 'preparing', 'shipped')
       and (v_id is null or i.product_id = v_id)
  ), agg as (
    select pr.id,
           count(distinct l.order_id)::int as orders,
           coalesce(sum(l.qty), 0)::bigint  as slots,
           coalesce(sum(l.line_total), 0)::bigint as gross,
           /* 그 상품 몫의 실결제액 = line_total / 주문 정가합계 × (결제액 - 배송비) */
           coalesce(sum(round(
             l.line_total::numeric
             * greatest(l.total_amount - l.shipping_fee, 0)
             / greatest(l.subtotal_amount, l.line_total, 1)
           )), 0)::bigint as paid,
           /* 그 상품 몫으로 쓴 포인트 */
           coalesce(sum(round(
             l.line_total::numeric * l.used_points
             / greatest(l.subtotal_amount, l.line_total, 1)
           )), 0)::bigint as points
      from prod pr
      left join lines l
        on l.product_id = pr.id
       and (pr.reset_at is null or l.created_at >= pr.reset_at)
     group by pr.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id',  pr.id,
           'name',        pr.name,
           'round_no',    pr.round_no,
           'reset_at',    pr.reset_at,
           'total_slots', pr.total_slots,
           'start_no',    pr.start_no,
           'orders',      coalesce(a.orders, 0),
           'slots',       coalesce(a.slots, 0),
           'gross',       coalesce(a.gross, 0),
           'paid',        coalesce(a.paid, 0),
           'points',      coalesce(a.points, 0)
         ) order by pr.id), '[]'::jsonb)
    into v_out
    from prod pr
    left join agg a on a.id = pr.id;

  return v_out;
end;
$function$;

comment on function public.admin_oripa_round_stats(text) is
  '관리자 [상품 관리] — 오리파 상품별 이번 회차(마지막 새 회차 초기화 이후) 판매 구수·정가·실결제·포인트 합계. 상태 paid/opened/preparing/shipped 만 셉니다.';

revoke all on function public.admin_oripa_round_stats(text) from public;
revoke all on function public.admin_oripa_round_stats(text) from anon;
grant execute on function public.admin_oripa_round_stats(text) to authenticated;

notify pgrst, 'reload schema';
