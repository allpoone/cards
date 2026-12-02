-- 2026-11-30 페이앱 카드결제 2단계: RPC 함수 (order_core / place_order / confirm / cancel / order_json)
-- ⚠ 여기에는 어떤 비밀키도 없다. 시크릿은 Edge Function 시크릿으로만 넣는다.

-- (1) private.order_core: 카드일 때 상품별 point_rate를 무시하고 카드 등급 적립률을 쓰도록 인자 추가
create or replace function private.order_core(
  p_order_id uuid,
  p_items jsonb,
  p_created timestamptz,
  p_rate numeric,
  p_ignore_product_rate boolean default false
) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
  v_item      record;
  v_pname     text;
  v_stock     int;
  v_price     int;
  v_type      text;
  v_hidden    boolean;
  v_qty       int := 0;
  v_free      int[] := '{}'::int[];
  v_bad       int[] := null;
  v_subtotal  int := 0;
  v_earn_raw  numeric := 0;
  v_has_reg   boolean := false;
  v_reg_total int := 0;
begin
  for v_item in
    with raw as (
      select jsonb_extract_path_text(e, 'product_id') as pid,
             coalesce((jsonb_extract_path_text(e, 'qty'))::int, 0) as qty,
             case when jsonb_typeof(jsonb_extract_path(e, 'seat_numbers')) = 'array'
                  then jsonb_extract_path(e, 'seat_numbers')
                  else '[]'::jsonb end as seats
      from jsonb_array_elements(p_items) e
    )
    select r.pid as product_id,
           case when coalesce(array_length(s.seats, 1), 0) != 0
                then array_length(s.seats, 1)
                else coalesce(sum(r.qty), 0)::int end as qty,
           s.seats as seats
    from raw r
    left join lateral (
      select array_agg(distinct (x.value)::int order by (x.value)::int) as seats
      from jsonb_array_elements_text(r.seats) x
    ) s on true
    group by r.pid, s.seats
    order by r.pid
  loop
    v_qty := coalesce(v_item.qty, 0);
    if v_qty = 0 then
      raise exception '수량이 올바르지 않습니다: %', v_item.product_id using errcode = '22023';
    end if;

    select p.name, p.price, p.stock, p.type, p.is_hidden
      into v_pname, v_price, v_stock, v_type, v_hidden
    from public.products p
    where p.id = v_item.product_id
    for update;

    if not found then
      raise exception '상품을 찾을 수 없습니다: %', v_item.product_id using errcode = '22023';
    end if;
    if v_hidden then
      raise exception '현재 판매 중이지 않은 상품입니다: %', v_item.product_id using errcode = '22023';
    end if;

    if v_type <> 'oripa' then
      v_has_reg := true;
      v_reg_total := v_reg_total + (v_price * v_qty);
    end if;

    if v_item.seats is not null then
      if v_type <> 'oripa' then
        raise exception '번호 선택은 오리파 상품에서만 쓸 수 있습니다: %', v_item.product_id using errcode = '22023';
      end if;
      perform 1 from public.oripa_tickets t
      where t.product_id = v_item.product_id and t.seat_no = any(v_item.seats)
      for update;
      select coalesce(array_agg(t.seat_no order by t.seat_no), '{}'::int[])
        into v_free
      from public.oripa_tickets t
      where t.product_id = v_item.product_id
        and t.seat_no = any(v_item.seats)
        and t.status = 'available';
      if coalesce(array_length(v_free, 1), 0) <> v_qty then
        select array_agg(s order by s) into v_bad
        from unnest(v_item.seats) s
        where not (s = any(v_free));
        raise exception '이미 선택된 번호가 있습니다: #%',
          array_to_string(coalesce(v_bad, v_item.seats), ', #') using errcode = '22023';
      end if;
      update public.oripa_tickets
         set status = 'held', order_id = p_order_id,
             held_until = p_created + interval '10 minutes', updated_at = now()
       where product_id = v_item.product_id
         and seat_no = any(v_item.seats)
         and status = 'available';
    else
      if v_qty not between 1 and v_stock then
        raise exception '% 의 남은 재고가 %개입니다. 수량을 조정해 주세요.',
          v_item.product_id, v_stock using errcode = '22023';
      end if;
      update public.products
         set stock = stock - v_qty,
             status = case when greatest(stock - v_qty, 0) = 0 then 'sold' else status end,
             updated_at = now()
       where id = v_item.product_id;
    end if;

    insert into public.order_items (order_id, product_id, product_name, unit_price, qty, line_total, seat_numbers)
    values (p_order_id, v_item.product_id, v_pname, v_price, v_qty, v_price * v_qty, v_item.seats);
  end loop;

  select coalesce(sum(i.line_total), 0),
         coalesce(sum(
           case when p.earn_points
                then i.line_total * (
                       case when p_ignore_product_rate then p_rate
                            else coalesce(p.point_rate, p_rate) end / 100.0)
                else 0 end), 0)
    into v_subtotal, v_earn_raw
  from public.order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = p_order_id;

  return jsonb_build_object('subtotal', v_subtotal, 'earn_raw', v_earn_raw,
                            'has_regular', v_has_reg, 'regular_amount', v_reg_total);
end;
$function$;

-- (2) place_order: 결제수단 인자 추가 + 카드 적립률 서버 계산 + 1,000원 미만 카드 차단
drop function if exists public.place_order(jsonb, jsonb, integer);

create or replace function public.place_order(
  p_customer jsonb,
  p_items jsonb,
  p_use_points integer default 0,
  p_payment_method text default 'bank'
) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid        uuid := auth.uid();
  v_require    boolean := false;
  v_rate       numeric(5,2) := 2;
  v_ship_fee   int := 4000;
  v_threshold  int := 100000;
  v_ship       int := 0;
  v_row        jsonb;
  v_core       jsonb;
  v_order_id   uuid;
  v_order_no   text;
  v_created    timestamptz;
  v_subtotal   int := 0;
  v_earn_raw   numeric := 0;
  v_has_reg    boolean := false;
  v_reg_total  int := 0;
  v_use        int := greatest(0, coalesce(p_use_points, 0));
  v_balance    int := 0;
  v_earn       int := 0;
  v_step1      numeric;
  v_step2      numeric;
  v_total      int := 0;
  v_method     text := case when lower(btrim(coalesce(p_payment_method, 'bank'))) = 'card' then 'card' else 'bank' end;
  v_card_rate  numeric := 1;
  v_grade_rates jsonb := '{}'::jsonb;
  v_member_rate numeric;
  v_member_grade text;
  v_name       text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'name'), '')), '');
  v_phone      text := regexp_replace(coalesce(jsonb_extract_path_text(p_customer, 'phone'), ''), '[^0-9]', '', 'g');
begin
  perform public.expire_unpaid_orders();

  select require_login_to_order, coalesce(point_rate, 2),
         coalesce(shipping_fee, 4000), coalesce(free_shipping_threshold, 100000),
         coalesce(card_point_rate, 1), coalesce(card_grade_rates, '{}'::jsonb)
    into v_require, v_rate, v_ship_fee, v_threshold, v_card_rate, v_grade_rates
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
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '주문할 상품이 없습니다.' using errcode = '22023';
  end if;
  if v_use between 1 and 100000000 and v_uid is null then
    raise exception '적립금은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
  end if;

  -- 카드결제: 회원 개별 적립률 → 회원등급 기본 적립률 → 카드 기본 적립률 순서
  if v_method = 'card' then
    if v_uid is not null then
      select p.card_point_rate, p.member_grade
        into v_member_rate, v_member_grade
      from public.profiles p
      where p.id = v_uid;
      v_rate := coalesce(
        v_member_rate,
        (v_grade_rates ->> coalesce(v_member_grade, 'bronze'))::numeric,
        (v_grade_rates ->> 'bronze')::numeric,
        v_card_rate,
        1
      );
    else
      v_rate := coalesce((v_grade_rates ->> 'bronze')::numeric, v_card_rate, 1);
    end if;
  end if;

  v_row := private.create_order_row(p_customer);
  v_order_id := (jsonb_extract_path_text(v_row, 'id'))::uuid;
  v_order_no := jsonb_extract_path_text(v_row, 'order_no');
  v_created := (jsonb_extract_path_text(v_row, 'created_at'))::timestamptz;

  v_core := private.order_core(v_order_id, p_items, v_created, v_rate, (v_method = 'card'));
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
      select 1 from public.orders o
      where o.user_id = v_uid
        and o.status = 'paid'
        and o.has_regular
        and o.id <> v_order_id
    ) then
      v_ship := 0;
    end if;
  end if;

  if v_use between 1 and 1000000000 then
    if v_use not between 0 and v_subtotal + v_ship then
      raise exception '적립금은 상품 금액과 배송비를 합한 결제 금액(%)보다 많이 사용할 수 없습니다.', v_subtotal + v_ship
        using errcode = '22023';
    end if;

    select balance into v_balance
    from public.point_wallets
    where user_id = v_uid
    for update;

    if v_balance is null or v_use not between 0 and v_balance then
      raise exception '보유 적립금이 부족합니다. (보유 %P)', coalesce(v_balance, 0) using errcode = '22023';
    end if;

    if v_subtotal between 1 and 1000000000 then
      v_earn_raw := v_earn_raw * greatest(0, v_subtotal - v_use)::numeric / v_subtotal::numeric;
    else
      v_earn_raw := 0;
    end if;
  end if;

  v_step1 := round(v_earn_raw / 10.0) * 10;
  v_step2 := round(v_step1 / 100.0) * 100;
  v_earn := greatest(0, v_step2)::int;
  v_total := v_subtotal - v_use + v_ship;

  -- 페이앱 최소 결제금액 1,000원
  if v_method = 'card' and v_total between 1 and 999 then
    raise exception '카드결제는 1,000원 이상만 가능합니다. (결제 금액 %) 계좌이체를 선택해 주세요.', v_total
      using errcode = '22023';
  end if;

  if v_total = 0 then
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_has_reg,
           regular_amount = v_reg_total,
           used_points = v_use,
           earned_points = v_earn,
           payment_method = 'bank',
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
           payment_method = v_method,
           updated_at = now()
     where id = v_order_id;
  end if;

  if v_use between 1 and 1000000000 then
    update public.point_wallets
       set balance = balance - v_use, updated_at = now()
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
$function$;

-- (3) 결제 완료 확정 (Edge Function만 호출; 시크릿 검증 + 멱등)
create or replace function public.confirm_card_payment(
  p_order_no text,
  p_mul_no bigint,
  p_price integer,
  p_pay_type integer,
  p_paid_at text,
  p_csturl text,
  p_secret text
) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
  v_secret text;
  v_order  public.orders;
  v_digits text;
  v_paid   timestamptz;
begin
  select order_confirm_secret into v_secret from private.shop_settings where id = 1;
  if v_secret is null or btrim(v_secret) = '' or p_secret is null or btrim(p_secret) <> v_secret then
    raise exception 'confirm secret invalid' using errcode = '28000';
  end if;
  if p_order_no is null or btrim(p_order_no) = '' then
    raise exception 'order_no required' using errcode = '22023';
  end if;

  select * into v_order from public.orders where order_no = btrim(p_order_no) for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;

  if v_order.status in ('paid', 'shipped') then
    update public.orders
       set payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           payapp_pay_type = coalesce(payapp_pay_type, p_pay_type),
           payapp_csturl = coalesce(payapp_csturl, nullif(btrim(coalesce(p_csturl, '')), '')),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;
  if v_order.status <> 'pending_payment' then
    return jsonb_build_object('status', 'ignored', 'order_no', v_order.order_no, 'current', v_order.status);
  end if;
  if p_price is null or p_price <> v_order.total_amount then
    raise exception '결제 금액 불일치 (요청 %, 주문 %)', p_price, v_order.total_amount using errcode = '22023';
  end if;
  if v_order.payapp_mul_no is not null and p_mul_no is not null and v_order.payapp_mul_no <> p_mul_no then
    raise exception '결제요청번호 불일치' using errcode = '22023';
  end if;

  v_digits := regexp_replace(btrim(coalesce(p_paid_at, '')), '[^0-9]', '', 'g');
  if length(v_digits) >= 14 then
    begin
      v_paid := (to_timestamp(substr(v_digits, 1, 14), 'YYYYMMDDHH24MISS') at time zone 'Asia/Seoul');
    exception when others then
      v_paid := null;
    end;
  end if;

  update public.orders
     set status = 'paid',
         paid_at = coalesce(v_paid, now()),
         payment_method = 'card',
         payapp_mul_no = coalesce(p_mul_no, payapp_mul_no),
         payapp_pay_type = p_pay_type,
         payapp_csturl = nullif(btrim(coalesce(p_csturl, '')), ''),
         card_paid_at = now(),
         updated_at = now()
   where id = v_order.id;

  perform private.award_order_points(v_order.id);
  perform private.refund_shipping_for_bundle(v_order.user_id);

  return jsonb_build_object('status', 'paid', 'order_no', v_order.order_no,
                            'earned_points', v_order.earned_points, 'amount', v_order.total_amount);
end;
$function$;

-- (4) 결제 취소/요청취소 반영 (Edge Function만 호출)
create or replace function public.cancel_card_payment(
  p_order_no text,
  p_mul_no bigint,
  p_state integer,
  p_secret text
) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
  v_secret text;
  v_order  public.orders;
begin
  select order_confirm_secret into v_secret from private.shop_settings where id = 1;
  if v_secret is null or btrim(v_secret) = '' or p_secret is null or btrim(p_secret) <> v_secret then
    raise exception 'confirm secret invalid' using errcode = '28000';
  end if;

  select * into v_order from public.orders where order_no = btrim(coalesce(p_order_no, '')) for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'order_no', p_order_no);
  end if;
  if coalesce(v_order.payment_method, 'bank') <> 'card' then
    return jsonb_build_object('status', 'not_card', 'order_no', v_order.order_no);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('status', 'already', 'order_no', v_order.order_no);
  end if;

  if v_order.status = 'pending_payment' then
    perform private.restore_order_stock(v_order.id);
    perform private.refund_order_points(v_order.id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = coalesce(cancelled_at, now()),
           payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'cancelled_unpaid', 'order_no', v_order.order_no, 'pay_state', p_state);
  end if;

  if v_order.status = 'paid' then
    perform private.restore_order_stock(v_order.id);
    perform private.revoke_order_points(v_order.id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = now(),
           payapp_mul_no = coalesce(payapp_mul_no, p_mul_no),
           updated_at = now()
     where id = v_order.id;
    return jsonb_build_object('status', 'cancelled_refunded', 'order_no', v_order.order_no, 'pay_state', p_state);
  end if;

  return jsonb_build_object('status', 'ignored', 'order_no', v_order.order_no, 'current', v_order.status);
end;
$function$;

revoke all on function public.confirm_card_payment(text, bigint, integer, integer, text, text, text) from public;
revoke all on function public.cancel_card_payment(text, bigint, integer, text) from public;
revoke all on function public.confirm_card_payment(text, bigint, integer, integer, text, text, text) from anon, authenticated;
revoke all on function public.cancel_card_payment(text, bigint, integer, text) from anon, authenticated;
grant execute on function public.confirm_card_payment(text, bigint, integer, integer, text, text, text) to service_role;
grant execute on function public.cancel_card_payment(text, bigint, integer, text) to service_role;
