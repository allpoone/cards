-- 디스코드 [주문취소] 알림 — 사장님(관리자 페이지)이 직접 취소했을 때만 보냅니다.
-- 손님 직접 취소 · 10분 미입금 자동 취소는 디스코드로 보내지 않습니다.
--
-- 방식
--  · 사장님 취소는 public.update_order_status 로만 일어나므로, 그 함수가 취소 요청을
--    받으면 이 트랜잭션에만 남는 표시(apo.admin_cancel=on)를 남깁니다.
--  · private.oripa_notify 가 [주문취소] 메시지를 그 표시가 있을 때만 디스코드로 넘깁니다.
--  · 새 주문 · 입금완료 · 적립금 전액결제 알림과 메시지 문구는 그대로입니다.
--  · 여러 번 실행해도 안전합니다 (create or replace).

create or replace function public.update_order_status(
  p_order_no         text,
  p_status           text,
  p_pin              text default null,
  p_shipping_company text default null,
  p_tracking_no      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order    public.orders;
  v_company  text := nullif(btrim(coalesce(p_shipping_company, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking_no, '')), '');
begin
  perform private.assert_admin(p_pin);

  if p_status not in ('pending_payment', 'paid', 'shipped', 'cancelled') then
    raise exception '알 수 없는 주문 상태입니다: %', p_status
      using errcode = '22023';
  end if;

  -- 사장님 직접 취소 표시 (트랜잭션이 끝나면 사라짐)
  if p_status = 'cancelled' then
    perform set_config('apo.admin_cancel', 'on', true);
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
     for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no
      using errcode = '22023';
  end if;

  if v_order.status = 'cancelled' and p_status != 'cancelled' then
    raise exception '취소된 주문은 되돌릴 수 없습니다. 재고를 확인 후 새 주문으로 받아 주세요.'
      using errcode = '22023';
  end if;

  if p_status = 'cancelled' and v_order.status != 'cancelled' then
    perform private.restore_order_stock(v_order.id);
  end if;

  update public.orders
     set status = p_status,
         shipping_company = case when v_company is null then shipping_company else v_company end,
         tracking_no = case when v_tracking is null then tracking_no else v_tracking end,
         paid_at = case
                     when p_status in ('paid', 'shipped') then coalesce(paid_at, now())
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
         updated_at = now()
   where id = v_order.id;

  if p_status in ('paid', 'shipped') then
    perform private.award_order_points(v_order.id);
    perform private.refund_shipping_for_bundle(v_order.user_id);
  end if;

  if p_status = 'cancelled' and v_order.status != 'cancelled' then
    perform private.refund_order_points(v_order.id);
    perform private.revoke_order_points(v_order.id);
  end if;

  return public.order_json(v_order.id);
end;
$$;

create or replace function private.oripa_notify(p_message text)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  if position('**[주문취소]**' in p_message) > 0
     and coalesce(current_setting('apo.admin_cancel', true), '') != 'on' then
    return;
  end if;
  perform private.notify_discord(p_message);
exception when others then
  null;
end;
$$;

revoke all on function private.oripa_notify(text) from public;
