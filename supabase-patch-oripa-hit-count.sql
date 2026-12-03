-- ============================================================
-- 힛 개수 선택 저장 · 관리자 [발송준비중] → 힛 개수와 함께 상태 변경
-- (2026-12-03)
--
-- 1) orders.hit_count  (이미 supabase-patch-oripa-overlay-v2.sql 에서 추가됨)
--    오리파 개봉에서 실제로 나온 힛 카드 수. 오버레이 남은 힛 = 14 − SUM(hit_count)
--    (status in 'preparing'/'shipped' 인 오리파 주문만 합산)
--
-- 2) public.order_json  → 응답에 hit_count 추가 (관리자 목록에서 확인·수정용)
--
-- 3) public.update_order_status(..., p_hit_count integer default null)
--    · 기존 5개 인자 함수를 지우고 6번째 인자(p_hit_count)를 더해 다시 만듭니다.
--      기존 호출(5개 인자)은 default 로 그대로 동작합니다.
--    · p_hit_count 를 넘기면 같은 UPDATE 안에서 orders.hit_count 도 함께 저장합니다
--      (힛 개수는 '발송준비중'/'발송완료' 로 바꿀 때만 저장, 0~200 사이).
--    · 넘기지 않으면(null) 기존 hit_count 를 건드리지 않습니다.
--
-- 여러 번 실행해도 안전합니다.
-- ============================================================

alter table public.orders
  add column if not exists hit_count integer not null default 0;

comment on column public.orders.hit_count is
  '오리파 개봉에서 실제로 나온 힛 카드 수. 발송준비중 전환 시 관리자가 입력. 오버레이 남은 힛 = 14 - SUM(hit_count) (status in preparing/shipped)';

create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public', 'pg_temp'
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
  'oripa_miss_reward', o.oripa_miss_reward,
  'oripa_qty', coalesce(o.oripa_qty, 0),
  'oripa_amount', coalesce(o.oripa_amount, 0),
  'miss_points', coalesce(o.miss_points, 0),
  'miss_points_awarded', coalesce(o.miss_points_awarded, false),
  'miss_points_awarded_at', o.miss_points_awarded_at,
  'oripa_opened', coalesce(o.oripa_opened, false),
  'oripa_opened_at', o.oripa_opened_at,
  'bonus_points', coalesce(o.bonus_points, 0),
  'bonus_slots', coalesce(o.bonus_slots, 0),
  'bonus_points_awarded', coalesce(o.bonus_points_awarded, false),
  'bonus_points_awarded_at', o.bonus_points_awarded_at,
  'used_points', o.used_points,
  'earned_points', o.earned_points,
  'points_awarded', o.points_awarded,
  'coupon_id', o.coupon_id,
  'coupon_discount', coalesce(o.coupon_discount, 0),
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
-- jsonb_build_object 는 한 번에 100개 인자까지만 받아, 힛 개수는 따로 붙입니다.
|| jsonb_build_object('hit_count', coalesce(o.hit_count, 0))
from public.orders o
where o.id = p_id;
$function$;

-- 기존 5개 인자 함수 제거 (6개 인자 함수와 이름이 겹치면 PostgREST 가 고르지 못합니다)
drop function if exists public.update_order_status(text, text, text, text, text);

create or replace function public.update_order_status(
  p_order_no text,
  p_status text,
  p_pin text default null,
  p_shipping_company text default null,
  p_tracking_no text default null,
  p_hit_count integer default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order    public.orders;
  v_company  text := nullif(btrim(coalesce(p_shipping_company, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking_no, '')), '');
  v_hit      integer := p_hit_count;
begin
  perform private.assert_admin(p_pin);

  if p_status not in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped', 'cancelled') then
    raise exception '알 수 없는 주문 상태입니다: %', p_status using errcode = '22023';
  end if;

  if v_hit is not null then
    if p_status not in ('opened', 'preparing', 'shipped') then
      raise exception '힛 개수는 [개봉완료]·[발송준비중]·[발송완료]로 바꿀 때만 저장할 수 있습니다.' using errcode = '22023';
    end if;
    if v_hit < 0 or v_hit > 200 then
      raise exception '힛 개수는 0~200 사이로 넣어 주세요. (입력: %)', v_hit using errcode = '22023';
    end if;
  end if;

  if p_status = 'cancelled' then
    perform set_config('apo.admin_cancel', 'on', true);
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  if v_order.status = 'cancelled' and p_status <> 'cancelled' then
    raise exception '취소된 주문은 되돌릴 수 없습니다. 재고를 확인 후 새 주문으로 받아 주세요.'
      using errcode = '22023';
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.restore_order_stock(v_order.id);
  end if;

  update public.orders
     set status = p_status,
         shipping_company = case when v_company is null then shipping_company else v_company end,
         tracking_no = case when v_tracking is null then tracking_no else v_tracking end,
         hit_count = case when v_hit is null then coalesce(hit_count, 0) else v_hit end,
         paid_at = case
                     when p_status in ('paid', 'opened', 'preparing', 'shipped') then coalesce(paid_at, now())
                     else paid_at
                   end,
         shipped_at = case
                        when p_status = 'shipped' then coalesce(shipped_at, now())
                        else shipped_at
                      end,
         cancelled_at = case
                          when p_status = 'cancelled' then coalesce(cancelled_at, now())
                          else cancelled_at
                        end,
         oripa_opened = case
                          when p_status in ('opened', 'preparing', 'shipped')
                           and coalesce(oripa_qty, 0) > 0 then true
                          else oripa_opened
                        end,
         oripa_opened_at = case
                             when p_status in ('opened', 'preparing', 'shipped')
                              and coalesce(oripa_qty, 0) > 0 then coalesce(oripa_opened_at, now())
                             else oripa_opened_at
                           end,
         updated_at = now()
   where id = v_order.id;

  if p_status in ('paid', 'shipped') then
    perform private.award_order_points(v_order.id);
    perform private.refund_shipping_for_bundle(v_order.user_id);
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.refund_order_points(v_order.id);
    perform private.revoke_order_points(v_order.id);
  end if;

  return public.order_json(v_order.id);
end;
$function$;

grant execute on function public.update_order_status(text, text, text, text, text, integer) to anon, authenticated;
