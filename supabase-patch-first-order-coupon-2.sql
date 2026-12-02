-- ALL PO ONE · 첫 주문 할인 쿠폰 시스템 v2 (2026-12-03)
--
-- 정책 (최종)
--  · 회원가입(일반 가입·카카오 첫 로그인) 즉시 첫주문 쿠폰 2장을 넣어 줍니다.
--      1) 첫주문 할인 (6만원 이상 1만원 할인)  — 최소 주문 60,000원 / 10,000원 할인
--      2) 첫주문 할인 (전 상품 5천원 할인)     — 최소 주문 0원 / 5,000원 할인
--  · 첫 주문에는 두 장 중 1장만 사용할 수 있습니다.
--  · 첫 주문을 접수하거나 결제 완료하면 쓰지 않은 나머지 첫주문 쿠폰은 자동 만료됩니다.
--      - 주문 접수: user_coupons UPDATE 트리거가 나머지 첫주문 쿠폰을 expired 로 내립니다.
--      - 결제 완료: settle_first_order_coupons 가 남은 첫주문 쿠폰을 정리합니다.
--      - 그 주문이 취소(미입금 만료·사장님 취소)되면 만료됐던 첫주문 쿠폰도 다시 살아납니다.
--  · 가입 5,000P 적립은 계속 없습니다(signup_bonus = 0).
--
-- 여러 번 실행해도 안전합니다.

begin;

-- ── 1) 첫주문 쿠폰 2장 발급 ────────────────────────────────────
--  이미 첫 주문을 마친 회원에게는 발급하지 않고, 아직 첫 주문이 없는 회원에게만
--  없는 쿠폰을 채워 넣습니다(기존 가입자 백필에도 그대로 씁니다).
create or replace function private.issue_member_coupons(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_on        boolean := false;
  v_disc      integer := 0;
  v_min       integer := 0;
  v_next_disc integer := 0;
  v_next_min  integer := 0;
begin
  if p_user_id is null then
    return;
  end if;

  select coalesce(coupon_enabled, false),
         coalesce(coupon_discount, 0),
         coalesce(coupon_min_subtotal, 0),
         coalesce(coupon_next_discount, 0),
         coalesce(coupon_next_min_subtotal, 0)
    into v_on, v_disc, v_min, v_next_disc, v_next_min
    from public.shop_public_settings
   where id = 1;

  if not coalesce(v_on, false) then
    return;
  end if;

  -- 아직 첫 주문(결제 완료·발송)을 마치지 않은 회원에게만
  if exists (
    select 1 from public.orders o
     where o.user_id = p_user_id
       and o.status in ('paid', 'shipped')
  ) then
    return;
  end if;

  -- 1) 6만원 이상 1만원 할인
  if coalesce(v_disc, 0) > 0 then
    insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
    values (
      p_user_id,
      'first_order_10000',
      '첫주문 할인 (6만원 이상 1만원 할인)',
      v_disc,
      greatest(0, coalesce(v_min, 0))
    )
    on conflict (user_id, kind) do nothing;
  end if;

  -- 2) 전 상품 5천원 할인 — 6만원 미만 첫 주문에도 실제로 할인이 들어가도록
  if coalesce(v_next_disc, 0) > 0 then
    insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
    values (
      p_user_id,
      'first_order_5000',
      '첫주문 할인 (전 상품 5천원 할인)',
      v_next_disc,
      greatest(0, coalesce(v_next_min, 0))
    )
    on conflict (user_id, kind) do nothing;
  end if;
end;
$$;
revoke all on function private.issue_member_coupons(uuid) from public;

-- ── 2) 회원가입 즉시 발급 트리거 ───────────────────────────────
--  일반 가입·카카오 로그인 모두 auth.users INSERT 를 거치므로 여기서 발급합니다.
--  쿠폰 발급이 실패해도 회원가입 자체는 막지 않습니다.
create or replace function private.trg_issue_signup_coupons()
returns trigger
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  begin
    perform private.issue_member_coupons(new.id);
  exception when others then
    null;
  end;
  return new;
end;
$$;
revoke all on function private.trg_issue_signup_coupons() from public;

drop trigger if exists issue_signup_coupons on auth.users;
create trigger issue_signup_coupons
  after insert on auth.users
  for each row execute function private.trg_issue_signup_coupons();

-- ── 3) 첫주문 쿠폰은 한 장만 — 주문 접수와 함께 나머지 만료 ─────
--  place_order 가 쓴 쿠폰을 status='used' 로 바꾸면, 같은 회원의 다른 첫주문 쿠폰을
--  expired 로 내립니다. used_order_id 를 남겨 두어 주문이 취소되면 되살릴 수 있습니다.
create or replace function private.trg_first_order_coupon_used()
returns trigger
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  if new.kind in ('first_order_10000', 'first_order_5000')
     and new.status = 'used'
     and coalesce(old.status, '') <> 'used' then
    update public.user_coupons
       set status = 'expired',
           used_at = null,
           used_order_id = coalesce(new.used_order_id, used_order_id)
     where user_id = new.user_id
       and kind in ('first_order_10000', 'first_order_5000')
       and kind <> new.kind
       and status = 'available';
  end if;
  return new;
end;
$$;
revoke all on function private.trg_first_order_coupon_used() from public;

drop trigger if exists first_order_coupon_used on public.user_coupons;
create trigger first_order_coupon_used
  after update on public.user_coupons
  for each row execute function private.trg_first_order_coupon_used();

-- ── 4) 첫 주문 결제 완료 시 남은 첫주문 쿠폰 정리 ───────────────
--  두 장 중 한 장을 썼든 안 썼든, 첫 결제가 끝나면 첫주문 쿠폰은 모두 정리됩니다.
--  (다음 주문용 5천원 쿠폰을 따로 발급하던 예전 규칙은 없앴습니다.)
create or replace function private.settle_first_order_coupons(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_order public.orders;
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

  update public.user_coupons
     set status = 'expired',
         used_at = null,
         used_order_id = coalesce(used_order_id, v_order.id)
   where user_id = v_order.user_id
     and kind in ('first_order_10000', 'first_order_5000')
     and status = 'available';
end;
$$;
revoke all on function private.settle_first_order_coupons(uuid) from public;

-- ── 5) 주문 취소 시 쿠폰 되돌리기 ──────────────────────────────
--  쓴 쿠폰을 되살리고, 그 주문 때문에 만료됐던 첫주문 쿠폰도 함께 되살립니다.
--  단, 다른 결제 완료 주문이 남아 있으면 첫주문 쿠폰은 되살리지 않습니다.
create or replace function private.release_order_coupon(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_uid uuid;
begin
  select o.user_id into v_uid
    from public.orders o
   where o.id = p_order_id;

  update public.user_coupons
     set status = 'available',
         used_at = null,
         used_order_id = null
   where used_order_id = p_order_id
     and status = 'used';

  if v_uid is not null and not exists (
    select 1 from public.orders o
     where o.user_id = v_uid
       and o.id <> p_order_id
       and o.status in ('paid', 'shipped')
  ) then
    update public.user_coupons
       set status = 'available',
           used_at = null,
           used_order_id = null
     where user_id = v_uid
       and kind in ('first_order_10000', 'first_order_5000')
       and status = 'expired'
       and used_order_id = p_order_id;
  end if;
end;
$$;
revoke all on function private.release_order_coupon(uuid) from public;

-- ── 6) 기존 가입자 백필 ────────────────────────────────────────
--  아직 첫 주문이 없는 기존 회원에게도 두 장이 빠짐없이 들어가게 합니다.
select private.issue_member_coupons(id) from auth.users;


-- ── 7) place_order — 첫 주문 접수 시 남은 첫주문 쿠폰 정리 ────────
--  쿠폰을 쓰지 않고 첫 주문을 접수해도, 남은 첫주문 쿠폰은 그 주문에 묶어 만료합니다.
--  (주문이 취소·미입금 만료되면 release_order_coupon 이 used_order_id 로 찾아 되살립니다.)
CREATE OR REPLACE FUNCTION public.place_order(p_customer jsonb, p_items jsonb, p_use_points integer DEFAULT 0, p_payment_method text DEFAULT 'bank'::text, p_coupon_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  -- 첫 주문 접수 → 이 주문에 쓰지 않은 첫주문 쿠폰도 함께 만료합니다.
  -- (주문이 취소·미입금 만료되면 release_order_coupon 이 다시 살려 냅니다.)
  if v_uid is not null then
    update public.user_coupons
       set status = 'expired',
           used_at = null,
           used_order_id = v_order_id
     where user_id = v_uid
       and kind in ('first_order_10000', 'first_order_5000')
       and status = 'available';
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
grant execute on function public.place_order(jsonb, jsonb, integer, text, text) to anon, authenticated;

commit;
