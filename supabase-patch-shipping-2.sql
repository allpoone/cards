drop function if exists public.update_order_status(text, text, text);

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

comment on function public.update_order_status(text, text, text, text, text) is
  '관리자용 주문 상태 변경. 발송완료 때 택배사·송장번호를 함께 저장하고, 취소하면 재고를 복구합니다.';

grant execute on function public.update_order_status(text, text, text, text, text) to anon, authenticated;

create or replace function public.my_shipping_info()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_total int := 0;
  v_has   boolean := false;
begin
  if v_uid is null then
    return jsonb_build_object('has_paid_unshipped_regular', false, 'regular_total', 0);
  end if;

  select coalesce(sum(regular_amount), 0),
         coalesce(bool_or(has_regular), false)
    into v_total, v_has
    from public.orders
   where user_id = v_uid
     and status = 'paid'
     and has_regular;

  return jsonb_build_object(
    'has_paid_unshipped_regular', coalesce(v_has, false),
    'regular_total', coalesce(v_total, 0)
  );
end;
$$;

comment on function public.my_shipping_info() is
  '로그인 회원의 미발송 입금완료 일반상품 주문 유무와 금액 합계 (합배송 무료 표시용).';

grant execute on function public.my_shipping_info() to anon, authenticated;

create or replace function public.admin_set_shipping_settings(
  p_fee       integer,
  p_threshold integer,
  p_pin       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fee int := coalesce(p_fee, 4000);
  v_th   int := coalesce(p_threshold, 100000);
begin
  perform private.assert_admin(p_pin);

  if v_fee not between 0 and 1000000 then
    raise exception '기본 배송비는 0원부터 1,000,000원까지 설정할 수 있습니다.'
      using errcode = '22023';
  end if;

  if v_th not between 0 and 100000000 then
    raise exception '무료배송 기준 금액은 0원부터 100,000,000원까지 설정할 수 있습니다.'
      using errcode = '22023';
  end if;

  insert into public.shop_public_settings (id, shipping_fee, free_shipping_threshold, updated_at)
  values (1, v_fee, v_th, now())
  on conflict (id) do update
     set shipping_fee = excluded.shipping_fee,
         free_shipping_threshold = excluded.free_shipping_threshold,
         updated_at = now();

  return jsonb_build_object('shipping_fee', v_fee, 'free_shipping_threshold', v_th);
end;
$$;

comment on function public.admin_set_shipping_settings(integer, integer, text) is
  '사장님: 기본 택배비와 무료배송 기준 금액 저장.';

grant execute on function public.admin_set_shipping_settings(integer, integer, text) to anon, authenticated;
