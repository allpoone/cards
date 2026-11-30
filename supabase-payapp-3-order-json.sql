-- 2026-11-30 페이앱 카드결제 3단계: order_json 에 결제 정보 추가 + 기존 함수 보완
create or replace function public.order_json(p_id uuid)
returns jsonb
language sql stable security definer set search_path to 'public', 'pg_temp'
as $function$
  select jsonb_build_object(
    'order_no', o.order_no,
    'status', o.status,
    'admin_hidden', coalesce(o.admin_hidden, false),
    'created_at', o.created_at,
    'updated_at', o.updated_at,
    'paid_at', o.paid_at,
    'shipped_at', o.shipped_at,
    'cancelled_at', o.cancelled_at,
    'total_amount', o.total_amount,
    'subtotal_amount', o.subtotal_amount,
    'shipping_fee', o.shipping_fee,
    'shipping_company', o.shipping_company,
    'tracking_no', o.tracking_no,
    'shipping_refunded', coalesce(o.shipping_refunded, false),
    'shipping_refunded_at', o.shipping_refunded_at,
    'has_regular', coalesce(o.has_regular, false),
    'regular_amount', o.regular_amount,
    'used_points', o.used_points,
    'earned_points', o.earned_points,
    'points_awarded', o.points_awarded,
    'payment_method', coalesce(o.payment_method, 'bank'),
    'payapp_mul_no', o.payapp_mul_no,
    'payapp_pay_type', o.payapp_pay_type,
    'payapp_csturl', o.payapp_csturl,
    'card_paid_at', o.card_paid_at,
    'customer_name', o.customer_name,
    'depositor_name', o.depositor_name,
    'phone', o.phone,
    'postcode', o.postcode,
    'address', o.address,
    'address_detail', o.address_detail,
    'memo', o.memo,
    'user_id', o.user_id,
    'is_member', (o.user_id is not null),
    'expires_at', case when o.status = 'pending_payment'
                       then o.created_at + interval '10 minutes'
                       else null end,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', i.product_id,
        'product_name', i.product_name,
        'unit_price', i.unit_price,
        'qty', i.qty,
        'line_total', i.line_total,
        'seat_numbers', coalesce(i.seat_numbers, '{}'::int[])
      ) order by i.id)
      from public.order_items i
      where i.order_id = o.id
    ), '[]'::jsonb)
  )
  from public.orders o
  where o.id = p_id;
$function$;
