-- ALL PO ONE · 첫 주문 할인 쿠폰 시스템 (2026-12-02)
--
-- 정책 (최종)
--  · 가입 5,000P 적립금은 완전히 없앱니다(auth.users 트리거 제거 · signup_bonus = 0).
--  · 첫 주문 전 회원에게 '첫 주문 10,000원 할인 쿠폰 (6만 원 이상 주문 시)' 1장.
--  · 첫 주문에 그 쿠폰을 쓰면 10,000원 할인으로 끝 (다른 쿠폰 발급 없음).
--  · 첫 주문을 쿠폰 없이 완료하면 → 1만 원 쿠폰은 소멸하고,
--    쓰지 않은 첫 주문분 5,000원 할인 쿠폰(최소 주문 금액 없음) 1장이 다음 주문용으로 발급됩니다.
--  · 쿠폰은 주문서에서 고르고, 결제 전에 취소되면 다시 살아납니다.
--
-- 여러 번 실행해도 안전합니다.

begin;

-- ── 1) 가입 즉시 5,000P 지급 트리거 제거 ────────────────────────
drop trigger if exists signup_bonus on auth.users;
drop function if exists private.trg_signup_bonus();
update public.shop_public_settings set signup_bonus = 0 where id = 1;

-- ── 2) 쿠폰 설정 ──────────────────────────────────────────────
alter table public.shop_public_settings
  add column if not exists coupon_enabled boolean not null default true,
  add column if not exists coupon_discount integer not null default 10000,
  add column if not exists coupon_min_subtotal integer not null default 60000,
  add column if not exists coupon_next_discount integer not null default 5000,
  add column if not exists coupon_next_min_subtotal integer not null default 0;

-- 손님 페이지가 설정을 읽을 수 있도록 (새 열 포함) 표 단위 SELECT 권한
grant select on public.shop_public_settings to anon, authenticated;

-- ── 3) 주문 쿠폰 열 ────────────────────────────────────────────
alter table public.orders
  add column if not exists coupon_id text,
  add column if not exists coupon_discount integer not null default 0;

-- ── 4) 회원 쿠폰함 ────────────────────────────────────────────
create table if not exists public.user_coupons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,                         -- first_order_10000 | second_order_5000
  title text not null,
  discount_amount integer not null check (discount_amount > 0),
  min_subtotal integer not null default 0 check (min_subtotal >= 0),
  status text not null default 'available' check (status in ('available', 'used', 'expired')),
  issued_at timestamptz not null default now(),
  used_at timestamptz,
  used_order_id uuid references public.orders(id) on delete set null,
  constraint user_coupons_user_kind_key unique (user_id, kind)
);
create index if not exists user_coupons_user_status_idx on public.user_coupons (user_id, status);

alter table public.user_coupons enable row level security;
drop policy if exists user_coupons_own_read on public.user_coupons;
create policy user_coupons_own_read on public.user_coupons
  for select to authenticated using (user_id = auth.uid());

-- ── 5) 적립금 내역 종류 정리 (5,000P 가입 적립은 없어짐) ────────
alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions
  add constraint point_transactions_kind_check
  check (kind = any (array[
    'earn'::text, 'use'::text, 'refund'::text, 'admin'::text,
    'shipping_refund'::text, 'signup'::text
  ]));

-- ── 6) 쿠폰 발급 ──────────────────────────────────────────────
--  첫 주문 전 회원에게 1만 원 쿠폰 1장 (이미 받았으면 아무것도 하지 않음)
create or replace function private.issue_member_coupons(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_on   boolean := false;
  v_disc integer := 0;
  v_min  integer := 0;
begin
  if p_user_id is null then
    return;
  end if;

  select coalesce(coupon_enabled, false),
         coalesce(coupon_discount, 0),
         coalesce(coupon_min_subtotal, 0)
    into v_on, v_disc, v_min
    from public.shop_public_settings
   where id = 1;

  if not coalesce(v_on, false) or coalesce(v_disc, 0) <= 0 then
    return;
  end if;

  -- 아직 첫 주문을 마치지 않은 회원에게만
  if exists (
    select 1 from public.orders o
     where o.user_id = p_user_id
       and o.status in ('paid', 'shipped')
  ) then
    return;
  end if;

  if exists (
    select 1 from public.user_coupons c
     where c.user_id = p_user_id
       and c.kind = 'first_order_10000'
  ) then
    return;
  end if;

  insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
  values (
    p_user_id,
    'first_order_10000',
    format('첫 주문 %s원 할인 쿠폰', to_char(v_disc, 'FM999,999,999')),
    v_disc,
    v_min
  )
  on conflict (user_id, kind) do nothing;
end;
$$;
revoke all on function private.issue_member_coupons(uuid) from public;

-- ── 7) 첫 주문 결제 완료 시 쿠폰 정리 ───────────────────────────
--  · 쿠폰을 쓰고 첫 주문 완료 → 남는 쿠폰 없음
--  · 쿠폰 없이 첫 주문 완료 → 1만 원 쿠폰 소멸 + 다음 주문용 5,000원 쿠폰 발급
create or replace function private.settle_first_order_coupons(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_order public.orders;
  v_disc  integer := 0;
  v_min   integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found or v_order.user_id is null then
    return;
  end if;

  -- 이 회원의 첫 결제가 아니면 손대지 않습니다.
  if exists (
    select 1 from public.orders o
     where o.user_id = v_order.user_id
       and o.id <> v_order.id
       and o.status in ('paid', 'shipped')
       and coalesce(o.paid_at, o.created_at) <= coalesce(v_order.paid_at, now())
  ) then
    return;
  end if;

  if coalesce(v_order.coupon_discount, 0) > 0 then
    return;
  end if;

  update public.user_coupons
     set status = 'expired',
         used_at = null,
         used_order_id = null
   where user_id = v_order.user_id
     and kind = 'first_order_10000'
     and status = 'available';

  select coalesce(coupon_next_discount, 0),
         coalesce(coupon_next_min_subtotal, 0)
    into v_disc, v_min
    from public.shop_public_settings
   where id = 1;

  if coalesce(v_disc, 0) <= 0 then
    return;
  end if;

  if exists (
    select 1 from public.user_coupons c
     where c.user_id = v_order.user_id
       and c.kind = 'second_order_5000'
  ) then
    return;
  end if;

  insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
  values (
    v_order.user_id,
    'second_order_5000',
    format('%s원 할인 쿠폰', to_char(v_disc, 'FM999,999,999')),
    v_disc,
    v_min
  )
  on conflict (user_id, kind) do nothing;
end;
$$;
revoke all on function private.settle_first_order_coupons(uuid) from public;

-- ── 8) 주문 취소 시 쿠폰 되돌리기 ──────────────────────────────
create or replace function private.release_order_coupon(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  update public.user_coupons
     set status = 'available',
         used_at = null,
         used_order_id = null
   where used_order_id = p_order_id
     and status = 'used';
end;
$$;
revoke all on function private.release_order_coupon(uuid) from public;

-- ── 9) 주문서에서 부르는 내 쿠폰 목록 ──────────────────────────
create or replace function public.my_coupons(p_subtotal integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_sub integer := greatest(0, coalesce(p_subtotal, 0));
  v_out jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('coupons', '[]'::jsonb);
  end if;

  perform private.issue_member_coupons(v_uid);

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', c.id,
             'kind', c.kind,
             'title', c.title,
             'discount_amount', c.discount_amount,
             'min_subtotal', c.min_subtotal,
             'usable', (v_sub >= c.min_subtotal),
             'reason', case when v_sub >= c.min_subtotal then 'ok' else 'min' end
           )
           order by c.discount_amount desc, c.issued_at
         ), '[]'::jsonb)
    into v_out
    from public.user_coupons c
   where c.user_id = v_uid
     and c.status = 'available';

  return jsonb_build_object('coupons', coalesce(v_out, '[]'::jsonb));
end;
$$;
grant execute on function public.my_coupons(integer) to anon, authenticated;

-- ── 10) 적립금 지급 — 첫 주문 쿠폰 정리까지 함께 ────────────────
create or replace function private.award_order_points(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_order public.orders;
  v_earn  integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 첫 주문 결제 완료 → 쿠폰 정리(1만 원 쿠폰 소멸 / 5,000원 쿠폰 발급)
  perform private.settle_first_order_coupons(p_order_id);

  if v_order.points_awarded then
    return 0;
  end if;

  v_earn := greatest(0, coalesce(v_order.earned_points, 0));
  if v_order.user_id is null or v_earn = 0 then
    update public.orders
       set points_awarded = true,
           updated_at = now()
     where id = p_order_id
       and points_awarded = false;
    return 0;
  end if;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (v_order.user_id, v_earn, now())
  on conflict (user_id) do update
    set balance = public.point_wallets.balance + excluded.balance,
        updated_at = now();

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (v_order.user_id, v_earn, 'earn', v_order.order_no, '입금 확인 적립');

  update public.orders
     set points_awarded = true,
         updated_at = now()
   where id = p_order_id;

  return v_earn;
end;
$$;

-- ── 11) 재고 복구 함수 — 주문 취소 때 쿠폰도 함께 되돌립니다 ────
create or replace function private.restore_order_stock(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_item record;
begin
  perform private.release_order_coupon(p_order_id);

  for v_item in
    select product_id, sum(qty)::int as qty
      from public.order_items
     where order_id = p_order_id
     group by product_id
     order by product_id
  loop
    update public.products
       set stock = stock + v_item.qty,
           status = case when stock + v_item.qty > 0 and status in ('sold', 'soldout')
                         then 'available' else status end,
           updated_at = now()
     where id = v_item.product_id;
  end loop;
end;
$$;

-- ── 12) place_order — 쿠폰 할인 반영 ───────────────────────────
drop function if exists public.place_order(jsonb, jsonb, integer, text);

create or replace function public.place_order(
  p_customer       jsonb,
  p_items          jsonb,
  p_use_points     integer default 0,
  p_payment_method text default 'bank',
  p_coupon_id      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  v_coupon_key text := nullif(btrim(coalesce(p_coupon_id, '')), '');
  v_coupon     public.user_coupons;
  v_coupon_disc int := 0;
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

  -- 쿠폰: 같은 회원이 동시에 두 건으로 쓰지 못하게 회원 단위 잠금
  if v_coupon_key is not null then
    if v_uid is null then
      raise exception '쿠폰은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtext('apo-coupon:' || v_uid::text));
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

  -- ── 쿠폰 할인 ──────────────────────────────────────────────
  if v_coupon_key is not null then
    perform private.issue_member_coupons(v_uid);

    if v_coupon_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into v_coupon
        from public.user_coupons c
       where c.id = v_coupon_key::uuid
         and c.user_id = v_uid
       for update;
    else
      select * into v_coupon
        from public.user_coupons c
       where c.user_id = v_uid
         and c.kind = v_coupon_key
       for update;
    end if;

    if not found then
      raise exception '사용할 수 없는 쿠폰입니다. 주문서를 새로 열어 주세요.' using errcode = '22023';
    end if;
    if v_coupon.status <> 'available' then
      raise exception '이미 사용했거나 만료된 쿠폰입니다.' using errcode = '22023';
    end if;
    if v_subtotal < v_coupon.min_subtotal then
      raise exception '이 쿠폰은 상품 합계 %원 이상일 때 사용할 수 있습니다.', v_coupon.min_subtotal
        using errcode = '22023';
    end if;

    v_coupon_disc := least(v_coupon.discount_amount, v_subtotal);
  end if;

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
    if v_use not between 0 and greatest(0, v_subtotal - v_coupon_disc) + v_ship then
      raise exception '적립금은 쿠폰 할인 후 결제 금액(%)보다 많이 사용할 수 없습니다.',
        greatest(0, v_subtotal - v_coupon_disc) + v_ship
        using errcode = '22023';
    end if;

    select balance into v_balance
    from public.point_wallets
    where user_id = v_uid
    for update;

    if v_balance is null or v_use not between 0 and v_balance then
      raise exception '보유 적립금이 부족합니다. (보유 %P)', coalesce(v_balance, 0) using errcode = '22023';
    end if;
  end if;

  -- 적립은 쿠폰 할인·적립금 사용을 뺀 실결제 상품 금액 기준
  if v_coupon_disc > 0 or v_use between 1 and 1000000000 then
    if v_subtotal between 1 and 1000000000 then
      v_earn_raw := v_earn_raw * greatest(0, v_subtotal - v_coupon_disc - v_use)::numeric / v_subtotal::numeric;
    else
      v_earn_raw := 0;
    end if;
  end if;

  v_step1 := round(v_earn_raw / 10.0) * 10;
  v_step2 := round(v_step1 / 100.0) * 100;
  v_earn := greatest(0, v_step2)::int;
  v_total := v_subtotal - v_coupon_disc - v_use + v_ship;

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
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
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
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
           payment_method = v_method,
           updated_at = now()
     where id = v_order_id;
  end if;

  if v_coupon_disc > 0 then
    update public.user_coupons
       set status = 'used',
           used_at = now(),
           used_order_id = v_order_id
     where id = v_coupon.id;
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
$$;
grant execute on function public.place_order(jsonb, jsonb, integer, text, text) to anon, authenticated;

-- ── 13) 주문 JSON 에 쿠폰 정보 ─────────────────────────────────
create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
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
from public.orders o
where o.id = p_id;
$$;
grant execute on function public.order_json(uuid) to anon, authenticated;

commit;
