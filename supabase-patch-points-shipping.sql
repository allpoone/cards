-- 적립금으로 배송비까지 결제 (place_order 교체용)
-- 적립금 사용 상한: 상품 합계(v_subtotal) 에서 상품 합계 + 배송비(v_subtotal + v_ship) 로 확대
-- 적립 예정 포인트: 그대로 상품 실결제액(상품 합계 - 사용 적립금) 기준, greatest 로 0 미만 방지
-- 최종 입금액이 0원이면 즉시 입금완료(paid). 여러 번 실행해도 안전. SQL Editor 에서 1회 실행.

create or replace function public.place_order(
  p_customer   jsonb,
  p_items      jsonb,
  p_use_points integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_require   boolean := false;
  v_rate      numeric(5,2) := 2;
  v_ship_fee  int := 4000;
  v_threshold int := 100000;
  v_ship      int := 0;
  v_row       jsonb;
  v_core      jsonb;
  v_order_id  uuid;
  v_order_no  text;
  v_created   timestamptz;
  v_subtotal  int := 0;
  v_earn_raw  numeric := 0;
  v_has_reg   boolean := false;
  v_reg_total int := 0;
  v_use       int := greatest(0, coalesce(p_use_points, 0));
  v_balance   int := 0;
  v_earn      int := 0;
  v_step1     numeric;
  v_step2     numeric;
  v_total     int := 0;
  v_name      text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'name'), '')), '');
  v_phone     text := regexp_replace(coalesce(jsonb_extract_path_text(p_customer, 'phone'), ''), '[^0-9]', '', 'g');
begin
  perform public.expire_unpaid_orders();

  select require_login_to_order, coalesce(point_rate, 2),
         coalesce(shipping_fee, 4000), coalesce(free_shipping_threshold, 100000)
    into v_require, v_rate, v_ship_fee, v_threshold
    from public.shop_public_settings
   where id = 1;

  if coalesce(v_require, false) and v_uid is null then
    raise exception '이 쇼핑몰은 회원만 주문할 수 있습니다. 로그인 또는 회원가입 후 주문해 주세요.'
      using errcode = '42501';
  end if;
  if v_name is null then
    raise exception '주문자명을 입력해 주세요.' using errcode = '22023';
  end if;
  if length(v_phone) not between 9 and 11 then
    raise exception '연락처를 정확히 입력해 주세요.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) != 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '주문할 상품이 없습니다.' using errcode = '22023';
  end if;
  if v_use between 1 and 100000000 and v_uid is null then
    raise exception '적립금은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
  end if;

  v_row := private.create_order_row(p_customer);
  v_order_id := (jsonb_extract_path_text(v_row, 'id'))::uuid;
  v_order_no := jsonb_extract_path_text(v_row, 'order_no');
  v_created := (jsonb_extract_path_text(v_row, 'created_at'))::timestamptz;

  v_core := private.order_core(v_order_id, p_items, v_created, v_rate);
  v_subtotal := coalesce((jsonb_extract_path_text(v_core, 'subtotal'))::int, 0);
  v_earn_raw := coalesce((jsonb_extract_path_text(v_core, 'earn_raw'))::numeric, 0);
  v_has_reg := coalesce((jsonb_extract_path_text(v_core, 'has_regular'))::boolean, false);
  v_reg_total := coalesce((jsonb_extract_path_text(v_core, 'regular_amount'))::int, 0);

  if v_has_reg then
    v_ship := v_ship_fee;
    if v_threshold between 1 and 1000000000
       and v_reg_total not between 0 and v_threshold - 1 then
      v_ship := 0;
    elsif v_uid is not null and exists (
      select 1
        from public.orders o
       where o.user_id = v_uid
         and o.status = 'paid'
         and o.has_regular
         and o.id != v_order_id
    ) then
      v_ship := 0;
    end if;
  end if;

  if v_use between 1 and 1000000000 then
    if v_use not between 0 and v_subtotal + v_ship then
      raise exception '적립금은 상품 금액과 배송비를 합한 결제 금액(%)보다 많이 사용할 수 없습니다.', v_subtotal + v_ship
        using errcode = '22023';
    end if;

    select balance
      into v_balance
      from public.point_wallets
     where user_id = v_uid
       for update;

    if v_balance is null or v_use not between 0 and v_balance then
      raise exception '보유 적립금이 부족합니다. (보유 %P)', coalesce(v_balance, 0)
        using errcode = '22023';
    end if;

    if v_subtotal between 1 and 1000000000 then
      v_earn_raw := v_earn_raw * greatest(0, v_subtotal - v_use)::numeric / v_subtotal::numeric;
    else
      v_earn_raw := 0;
    end if;
  end if;

  v_step1 := round(v_earn_raw / 10.0) * 10;
  v_step2 := round(v_step1 / 100.0) * 100;
  v_earn  := greatest(0, v_step2)::int;
  v_total := v_subtotal - v_use + v_ship;

  if v_total = 0 then
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_has_reg,
           regular_amount = v_reg_total,
           used_points = v_use,
           earned_points = v_earn,
           status = 'paid',
           paid_at = v_created,
           updated_at = now()
     where id = v_order_id;
  else
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_has_reg,
           regular_amount = v_reg_total,
           used_points = v_use,
           earned_points = v_earn,
           updated_at = now()
     where id = v_order_id;
  end if;

  if v_use between 1 and 1000000000 then
    update public.point_wallets
       set balance = balance - v_use,
           updated_at = now()
     where user_id = v_uid;

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_uid, -v_use, 'use', v_order_no, '주문 적립금 사용');
  end if;

  if v_total = 0 then
    perform private.award_order_points(v_order_id);
    perform private.refund_shipping_for_bundle(v_uid);
  end if;

  return public.order_json(v_order_id);
end;
$$;


grant execute on function public.place_order(jsonb, jsonb, integer) to anon, authenticated;
