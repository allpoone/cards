-- ============================================================
-- 오리파 주문 [당첨]·[꽝] 표시 (2026-12-09)
--
-- 1) orders.oripa_result  text  null | 'win'(당첨) | 'miss'(꽝)
--    · 관리자 주문 관리 카드에서 직접 고르고 바꿀 수 있습니다.
--    · 입금완료·개봉완료·발송준비중·발송완료 주문에서 쓸 수 있습니다.
--
-- 2) public.admin_set_oripa_result(p_order_no, p_result, p_pin)
--    · 결과만 저장합니다. 상태·재고·적립금은 건드리지 않습니다.
--    · [당첨]으로 바꿔도 이미 지급한 꽝 적립금은 회수하지 않습니다
--      (신규 지정 시 꽝 적립금은 지급되지 않습니다).
--
-- 3) public.order_json → 응답에 oripa_result 추가
--
-- 4) public.admin_award_oripa_miss_points → [당첨]으로 표시된 주문에는
--    꽝 적립금을 지급하지 않도록 막습니다.
--
-- 여러 번 실행해도 안전합니다.
-- ============================================================

alter table public.orders
  add column if not exists oripa_result text;

alter table public.orders drop constraint if exists orders_oripa_result_check;
alter table public.orders add constraint orders_oripa_result_check
  check (oripa_result is null or oripa_result in ('win', 'miss'));

comment on column public.orders.oripa_result is
  '오리파 개봉 결과 — win(당첨) / miss(꽝). 관리자 주문 관리에서 지정·변경. 적립금 지급과는 별개.';

/* ── 주문 JSON (oripa_result 추가) ───────────────────────── */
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
      'product_type', (select p.type from public.products p where p.id = i.product_id),
      'unit_price', i.unit_price,
      'qty', i.qty,
      'line_total', i.line_total,
      'seat_numbers', coalesce(i.seat_numbers, '{}'::int[]),
      'oripa_miss_reward_enabled', coalesce(i.oripa_miss_reward_enabled, true),
      'oripa_miss_reward_amount', coalesce(i.oripa_miss_reward_amount, 0)
    ) order by i.id)
    from public.order_items i
    where i.order_id = o.id
  ), '[]'::jsonb)
)
-- jsonb_build_object 는 한 번에 100개 인자까지만 받아, 힛 개수·당첨 결과는 따로 붙입니다.
|| jsonb_build_object(
     'hit_count', coalesce(o.hit_count, 0),
     'oripa_result', o.oripa_result
   )
from public.orders o
where o.id = p_id;
$function$;

/* ── 관리자: 당첨 결과(당첨/꽝) 지정·변경 ─────────────────── */
create or replace function public.admin_set_oripa_result(
  p_order_no text,
  p_result text,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order  public.orders;
  v_result text := nullif(btrim(coalesce(p_result, '')), '');
begin
  perform private.assert_admin(p_pin);

  if v_result is not null and v_result not in ('win', 'miss') then
    raise exception '당첨 결과는 win(당첨) 또는 miss(꽝)만 고를 수 있습니다.' using errcode = '22023';
  end if;

  select * into v_order
    from public.orders
   where upper(order_no) = upper(btrim(p_order_no))
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  if coalesce(v_order.oripa_qty, 0) <= 0 then
    raise exception '오리파 주문이 아닙니다.' using errcode = '22023';
  end if;

  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
    raise exception '입금완료된 오리파 주문만 당첨 결과를 표시할 수 있습니다. (현재 상태: %)', v_order.status
      using errcode = '22023';
  end if;

  update public.orders
     set oripa_result = v_result,
         updated_at = now()
   where id = v_order.id;

  return public.order_json(v_order.id);
end;
$function$;

grant execute on function public.admin_set_oripa_result(text, text, text) to anon, authenticated;

/* ── 꽝 적립금 지급: [당첨] 주문에는 지급 금지 ─────────────── */
CREATE OR REPLACE FUNCTION public.admin_award_oripa_miss_points(p_order_no text, p_slots integer DEFAULT NULL::integer, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order    public.orders;
  v_slots    int;
  v_balance  int;
  v_miss_qty int := 0;
  v_amount   int := 0;
  v_left     int;
  v_take     int;
  v_unit_min int;
  v_unit_max int;
  r          record;
begin
  perform private.assert_admin(p_pin);

  if p_order_no is null or btrim(p_order_no) = '' then
    raise exception '주문번호를 입력해 주세요.' using errcode = '22023';
  end if;

  select * into v_order
    from public.orders
   where upper(order_no) = upper(btrim(p_order_no))
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;
  if coalesce(v_order.oripa_miss_reward, '') <> 'points_1000' then
    raise exception '적립금 보상(꽝 적립금)을 고른 주문이 아닙니다.' using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
    raise exception '입금완료된 주문만 꽝 적립금을 지급할 수 있습니다. (현재 상태: %)', v_order.status
      using errcode = '22023';
  end if;
  if coalesce(v_order.oripa_result, '') = 'win' then
    raise exception '[당첨]으로 표시된 주문에는 꽝 적립금을 지급할 수 없습니다. 주문 카드에서 [꽝]으로 바꾼 뒤 지급해 주세요.'
      using errcode = '22023';
  end if;
  if coalesce(v_order.miss_points_awarded, false) then
    raise exception '이미 꽝 적립금을 지급한 주문입니다. (%P)', coalesce(v_order.miss_points, 0)
      using errcode = '22023';
  end if;
  if v_order.user_id is null then
    raise exception '비회원 주문에는 적립금을 지급할 수 없습니다. 회원에게 직접 지급해 주세요.'
      using errcode = '22023';
  end if;

  select coalesce(sum(qty), 0), min(oripa_miss_reward_amount), max(oripa_miss_reward_amount)
    into v_miss_qty, v_unit_min, v_unit_max
    from public.order_items
   where order_id = v_order.id
     and oripa_miss_reward_amount > 0;

  if coalesce(v_miss_qty, 0) <= 0 then
    raise exception '이 주문의 오리파 상품은 꽝 적립금이 꺼져 있습니다. [개봉완료]만 처리해 주세요.'
      using errcode = '22023';
  end if;

  v_slots := coalesce(p_slots, coalesce(v_order.oripa_qty, 0));
  if v_slots < 0 or v_slots > coalesce(v_order.oripa_qty, 0) then
    raise exception '꽝 구수는 0~%구 사이로 넣어 주세요.', coalesce(v_order.oripa_qty, 0)
      using errcode = '22023';
  end if;

  -- 주문 줄 순서대로 구수를 채우며 각 줄의 구당 금액으로 계산합니다.
  v_left := least(v_slots, v_miss_qty);
  for r in
    select i.qty, i.oripa_miss_reward_amount as amount
      from public.order_items i
     where i.order_id = v_order.id
       and i.oripa_miss_reward_amount > 0
     order by i.id
  loop
    exit when v_left <= 0;
    v_take := least(v_left, r.qty);
    v_amount := v_amount + v_take * r.amount;
    v_left := v_left - v_take;
  end loop;

  if v_amount > 0 then
    insert into public.point_wallets (user_id, balance, updated_at)
    values (v_order.user_id, v_amount, now())
    on conflict (user_id) do update
      set balance = public.point_wallets.balance + excluded.balance,
          updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_order.user_id, v_amount, 'oripa_miss', v_order.order_no,
            '오리파 꽝 적립금 ' || least(v_slots, v_miss_qty) || '구 × ' ||
            (case when v_unit_min = v_unit_max then to_char(v_unit_min, 'FM999,999,999')
                  else to_char(v_unit_min, 'FM999,999,999') || '~' || to_char(v_unit_max, 'FM999,999,999')
             end) || 'P');
  end if;

  update public.orders
     set miss_points = v_amount,
         miss_points_awarded = true,
         miss_points_awarded_at = now(),
         -- 꽝 적립금을 지급했으면 결과가 비어 있을 때 [꽝]으로 표시해 둡니다.
         oripa_result = case when oripa_result is null then 'miss' else oripa_result end,
         status = case when status = 'paid' then 'opened' else status end,
         oripa_opened = true,
         oripa_opened_at = coalesce(oripa_opened_at, now()),
         updated_at = now()
   where id = v_order.id;

  select balance into v_balance
    from public.point_wallets
   where user_id = v_order.user_id;

  return jsonb_build_object(
    'order_no', v_order.order_no,
    'slots', least(v_slots, v_miss_qty),
    'amount', v_amount,
    'balance', coalesce(v_balance, 0),
    'awarded_at', now()
  );
end;
$function$;
