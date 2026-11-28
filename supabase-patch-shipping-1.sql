alter table public.shop_public_settings add column if not exists shipping_fee integer not null default 4000;
alter table public.shop_public_settings add column if not exists free_shipping_threshold integer not null default 100000;
alter table public.shop_public_settings drop constraint if exists shop_public_settings_shipping_fee_check;
alter table public.shop_public_settings add constraint shop_public_settings_shipping_fee_check check (shipping_fee between 0 and 1000000);
alter table public.shop_public_settings drop constraint if exists shop_public_settings_free_ship_check;
alter table public.shop_public_settings add constraint shop_public_settings_free_ship_check check (free_shipping_threshold between 0 and 100000000);

alter table public.orders add column if not exists subtotal_amount integer not null default 0;
alter table public.orders add column if not exists shipping_fee integer not null default 0;
alter table public.orders add column if not exists has_regular boolean not null default false;
alter table public.orders add column if not exists regular_amount integer not null default 0;
alter table public.orders add column if not exists shipping_company text;
alter table public.orders add column if not exists tracking_no text;
alter table public.orders add column if not exists shipping_refunded boolean not null default false;
alter table public.orders add column if not exists shipping_refunded_at timestamptz;

update public.orders
   set subtotal_amount = total_amount + used_points
 where subtotal_amount = 0
   and (total_amount != 0 or used_points != 0);

update public.orders o
   set regular_amount = coalesce(x.regular, 0),
       has_regular = coalesce(x.regular, 0) != 0
  from (
    select i.order_id,
           sum(case when p.type != 'oripa' then i.line_total else 0 end) as regular
      from public.order_items i
      join public.products p on p.id = i.product_id
     group by i.order_id
  ) x
 where x.order_id = o.id;

alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions
  add constraint point_transactions_kind_check
  check (kind in ('earn', 'use', 'refund', 'admin', 'shipping_refund'));

create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'order_no',       o.order_no,
    'status',         o.status,
    'admin_hidden',   coalesce(o.admin_hidden, false),
    'created_at',     o.created_at,
    'updated_at',     o.updated_at,
    'paid_at',        o.paid_at,
    'shipped_at',     o.shipped_at,
    'cancelled_at',   o.cancelled_at,
    'total_amount',   o.total_amount,
    'subtotal_amount', o.subtotal_amount,
    'shipping_fee',   o.shipping_fee,
    'shipping_company', o.shipping_company,
    'tracking_no',    o.tracking_no,
    'shipping_refunded', coalesce(o.shipping_refunded, false),
    'shipping_refunded_at', o.shipping_refunded_at,
    'has_regular',    coalesce(o.has_regular, false),
    'regular_amount', o.regular_amount,
    'used_points',    o.used_points,
    'earned_points',  o.earned_points,
    'points_awarded', o.points_awarded,
    'customer_name',  o.customer_name,
    'depositor_name', o.depositor_name,
    'phone',          o.phone,
    'postcode',       o.postcode,
    'address',        o.address,
    'address_detail', o.address_detail,
    'memo',           o.memo,
    'user_id',        o.user_id,
    'is_member',      (o.user_id is not null),
    'expires_at',     case when o.status = 'pending_payment'
                           then o.created_at + interval '10 minutes'
                           else null end,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id',   i.product_id,
        'product_name', i.product_name,
        'unit_price',   i.unit_price,
        'qty',          i.qty,
        'line_total',   i.line_total,
        'seat_numbers', coalesce(i.seat_numbers, '{}'::int[])
      ) order by i.id)
      from public.order_items i
      where i.order_id = o.id
    ), '[]'::jsonb)
  )
  from public.orders o
  where o.id = p_id;
$$;
revoke all on function public.order_json(uuid) from public;

create or replace function private.refund_shipping_for_bundle(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_threshold int := 100000;
  v_total     int := 0;
  v_row       record;
  v_sum       int := 0;
begin
  if p_user_id is null then
    return 0;
  end if;

  select coalesce(free_shipping_threshold, 100000)
    into v_threshold
    from public.shop_public_settings
   where id = 1;

  if v_threshold is null or v_threshold between -1000000000 and 0 then
    return 0;
  end if;

  select coalesce(sum(regular_amount), 0)
    into v_total
    from public.orders
   where user_id = p_user_id
     and status = 'paid'
     and has_regular;

  if v_total not between v_threshold and 1000000000 then
    return 0;
  end if;

  for v_row in
    select id, order_no, shipping_fee
      from public.orders
     where user_id = p_user_id
       and status = 'paid'
       and has_regular
       and shipping_refunded = false
       and shipping_fee between 1 and 1000000
     order by created_at
  loop
    insert into public.point_wallets (user_id, balance, updated_at)
    values (p_user_id, v_row.shipping_fee, now())
    on conflict (user_id) do update
       set balance    = public.point_wallets.balance + excluded.balance,
           updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (p_user_id, v_row.shipping_fee, 'shipping_refund', v_row.order_no, '합배송 배송비 환급');

    update public.orders
       set shipping_refunded = true,
           shipping_refunded_at = now(),
           updated_at = now()
     where id = v_row.id;

    v_sum := v_sum + v_row.shipping_fee;
  end loop;

  return v_sum;
end;
$$;
revoke all on function private.refund_shipping_for_bundle(uuid) from public;
