-- ALL PO ONE · 카드결제 미결제 주문 정리 (2026-11-30)
-- 1) expire_unpaid_orders: 카드(card) 입금대기 주문은 2분, 계좌이체(bank)는 기존 10분 후 자동 취소
-- 2) cancel_pending_card_order: 결제창에서 뒤로 돌아온 손님이 미결제 카드 주문을 즉시 취소(재고·적립금 복구)
-- 안전장치: 2분이 지나 취소된 뒤에도 실제 페이앱 승인 웹훅이 오면 confirm_card_payment 가 주문을 paid 로 되살립니다(기존 동작 유지).

create or replace function public.expire_unpaid_orders()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id    uuid;
  v_count int := 0;
begin
  for v_id in
    select id
    from public.orders
    where status = 'pending_payment'
      and created_at < now() - (case
            when coalesce(payment_method, 'bank') = 'card' then interval '2 minutes'
            else interval '10 minutes'
          end)
    order by created_at
    for update skip locked
  loop
    perform private.restore_order_stock(v_id);
    perform private.refund_order_points(v_id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = coalesce(cancelled_at, now()),
           updated_at = now()
     where id = v_id;
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('expired', v_count);
end;
$function$;

-- 손님이 결제창에서 뒤로 돌아왔을 때 미결제 카드 주문을 바로 정리합니다.
-- 확인: 카드 주문 + 입금대기 + 주문 연락처 일치 (페이앱 결제요청(payapp-pay)과 같은 수준의 확인)
create or replace function public.cancel_pending_card_order(p_order_no text, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_no    text := nullif(upper(btrim(coalesce(p_order_no, ''))), '');
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_order public.orders;
begin
  if v_no is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_order
  from public.orders
  where upper(order_no) = v_no
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;
  if v_order.status in ('paid', 'shipped') then
    return jsonb_build_object('status', 'paid', 'order_no', v_order.order_no);
  end if;
  if length(v_phone) < 9
     or regexp_replace(coalesce(v_order.phone, ''), '[^0-9]', '', 'g') <> v_phone then
    raise exception '주문 연락처와 일치하지 않습니다.' using errcode = '28000';
  end if;

  perform private.restore_order_stock(v_order.id);
  perform private.refund_order_points(v_order.id);
  update public.orders
     set status = 'cancelled',
         cancelled_at = coalesce(cancelled_at, now()),
         updated_at = now()
   where id = v_order.id;

  return jsonb_build_object('status', 'cancelled', 'order_no', v_order.order_no);
end;
$function$;

revoke all on function public.cancel_pending_card_order(text, text) from public;
grant execute on function public.cancel_pending_card_order(text, text) to anon, authenticated;

-- 확인용
-- select public.expire_unpaid_orders();
-- select public.cancel_pending_card_order('APO-20260101-ABCD', '01000000000');
