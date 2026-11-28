create or replace function private.create_order_row(p_customer jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_created timestamptz := now();
  v_uid uuid := auth.uid();
  v_order_no text;
  v_suffix text;
  v_attempt int := 0;
  v_ok boolean := false;
  v_id uuid;
  v_name     text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'name'), '')), '');
  v_depositor text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'depositor'), '')), '');
begin
  while not v_ok and v_attempt between 0 and 19 loop
    v_attempt := v_attempt + 1;
    select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
      into v_suffix
      from generate_series(1, 4);
    v_order_no := 'APO-' || to_char(v_created at time zone 'Asia/Seoul', 'YYYYMMDD') || '-' || v_suffix;
    begin
      insert into public.orders (
        order_no, status, customer_name, depositor_name, phone,
        postcode, address, address_detail, memo, user_id, total_amount,
        created_at, updated_at
      ) values (
        v_order_no, 'pending_payment', v_name, coalesce(v_depositor, v_name),
        regexp_replace(coalesce(jsonb_extract_path_text(p_customer, 'phone'), ''), '[^0-9]', '', 'g'),
        nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'postcode'), '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'address'), '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'address_detail'), '')), ''),
        nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'memo'), '')), ''),
        v_uid, 0, v_created, v_created
      )
      returning id into v_id;
      v_ok := true;
    exception when unique_violation then
      v_ok := false;
    end;
  end loop;
  if not v_ok then
    raise exception '주문번호를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
  end if;
  return jsonb_build_object('id', v_id, 'order_no', v_order_no, 'created_at', v_created);
end;
$$;
revoke all on function private.create_order_row(jsonb) from public;
create or replace function private.order_core(
  p_order_id uuid,
  p_items    jsonb,
  p_created  timestamptz,
  p_rate     numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
    if v_type != 'oripa' then
      v_has_reg := true;
      v_reg_total := v_reg_total + (v_price * v_qty);
    end if;
    if v_item.seats is not null then
      if v_type != 'oripa' then
        raise exception '번호 선택은 오리파 상품에서만 쓸 수 있습니다: %', v_item.product_id
          using errcode = '22023';
      end if;
      perform 1
        from public.oripa_tickets t
       where t.product_id = v_item.product_id
         and t.seat_no = any(v_item.seats)
         for update;
      select coalesce(array_agg(t.seat_no order by t.seat_no), '{}'::int[])
        into v_free
        from public.oripa_tickets t
       where t.product_id = v_item.product_id
         and t.seat_no = any(v_item.seats)
         and t.status = 'available';
      if coalesce(array_length(v_free, 1), 0) != v_qty then
        select array_agg(s order by s)
          into v_bad
          from unnest(v_item.seats) s
         where not (s = any(v_free));
        raise exception '이미 선택된 번호가 있습니다: #%',
          array_to_string(coalesce(v_bad, v_item.seats), ', #')
          using errcode = '22023';
      end if;
      update public.oripa_tickets
         set status = 'held',
             order_id = p_order_id,
             held_until = p_created + interval '10 minutes',
             updated_at = now()
       where product_id = v_item.product_id
         and seat_no = any(v_item.seats)
         and status = 'available';
    else
      if v_qty not between 1 and v_stock then
        raise exception '% 의 남은 재고가 %개입니다. 수량을 조정해 주세요.',
          v_item.product_id, v_stock
          using errcode = '22023';
      end if;
      update public.products
         set stock = stock - v_qty, status = case when greatest(stock - v_qty, 0) = 0 then 'sold' else status end, updated_at = now()
       where id = v_item.product_id;
    end if;
    insert into public.order_items (order_id, product_id, product_name, unit_price, qty, line_total, seat_numbers)
    values (p_order_id, v_item.product_id, v_pname, v_price, v_qty, v_price * v_qty, v_item.seats);
  end loop;
  select coalesce(sum(i.line_total), 0),
         coalesce(sum(case when p.earn_points
                           then i.line_total * (coalesce(p.point_rate, p_rate) / 100.0)
                           else 0 end), 0)
    into v_subtotal, v_earn_raw
    from public.order_items i
    join public.products p on p.id = i.product_id
   where i.order_id = p_order_id;
  return jsonb_build_object('subtotal', v_subtotal, 'earn_raw', v_earn_raw, 'has_regular', v_has_reg, 'regular_amount', v_reg_total);
end;
$$;
revoke all on function private.order_core(uuid, jsonb, timestamptz, numeric) from public;
