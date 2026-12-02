-- ============================================================
-- ALL PO ONE — 오리파 꽝 상품 보상 선택(AR 카드 / 1구당 1,000P) + 배송비 연동
--   1) orders 컬럼 추가 : oripa_miss_reward · oripa_qty · oripa_amount · 꽝 적립금 지급 기록
--   2) place_order 재작성 : 보상 선택을 받아 배송비·합배송 기준을 서버에서 계산
--        · ar_card     : 오리파 금액도 무료배송(10만원) 합산 기준에 포함, 4,000원 배송비
--        · points_1000 : 오리파만 주문 시 배송비 0원 (일반 상품이 있으면 일반 상품 기준)
--   3) order_json : 새 필드를 화면·관리자에 내려 줌
--   4) admin_award_oripa_miss_points : 사장님이 꽝 구수만큼 1구당 1,000P 즉시 지급(중복 지급 방지)
--   5) 주문 취소 시 꽝 적립금 회수
-- ============================================================

-- ── 1) orders 컬럼 ─────────────────────────────────────────
alter table public.orders add column if not exists oripa_miss_reward text;
alter table public.orders add column if not exists oripa_qty integer not null default 0;
alter table public.orders add column if not exists oripa_amount integer not null default 0;
alter table public.orders add column if not exists miss_points integer not null default 0;
alter table public.orders add column if not exists miss_points_awarded boolean not null default false;
alter table public.orders add column if not exists miss_points_awarded_at timestamptz;

alter table public.orders drop constraint if exists orders_oripa_miss_reward_chk;
alter table public.orders add constraint orders_oripa_miss_reward_chk
  check (oripa_miss_reward is null or oripa_miss_reward in ('ar_card', 'points_1000'));

comment on column public.orders.oripa_miss_reward is
  '오리파 꽝 상품 보상 선택: ar_card(일본판 AR 카드 1장 실물 배송) / points_1000(1구당 1,000P 적립)';
comment on column public.orders.oripa_qty is '주문에 담긴 오리파 구수 합계 (꽝 적립금 기본값)';
comment on column public.orders.oripa_amount is '주문에 담긴 오리파 상품 금액 합계';
comment on column public.orders.miss_points is '오리파 꽝 보상으로 지급한 적립금';
comment on column public.orders.miss_points_awarded is '꽝 적립금 지급 여부 (중복 지급 방지)';

-- 적립금 내역 종류에 'oripa_miss'(오리파 꽝 보상) 추가
alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions add constraint point_transactions_kind_check
  check (kind in ('earn', 'use', 'refund', 'admin', 'shipping_refund', 'signup', 'oripa_miss'));

-- ── 2) order_json : 새 필드 포함 ───────────────────────────
create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable security definer
set search_path = 'public', 'pg_temp'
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
$function$;

-- ── 3) place_order : 꽝 보상 선택 + 배송비 계산 ────────────
drop function if exists public.place_order(jsonb, jsonb, integer, text, text);
drop function if exists public.place_order(jsonb, jsonb, integer);
drop function if exists public.place_order(jsonb, jsonb);

create or replace function public.place_order(
  p_customer     jsonb,
  p_items        jsonb,
  p_use_points   integer default 0,
  p_payment_method text default 'bank',
  p_coupon_id    text default null,
  p_oripa_reward text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $function$
declare
  v_uid        uuid := auth.uid();
  v_require    boolean := false;
  v_rate       numeric(5,2) := 2;
  v_ship_fee   int := 4000;
  v_threshold  int := 100000;
  v_ship       int := 0;
  v_ship_base  int := 0;
  v_ship_able  boolean := false;
  v_row        jsonb;
  v_core       jsonb;
  v_order_id   uuid;
  v_order_no   text;
  v_created    timestamptz;
  v_subtotal   int := 0;
  v_earn_raw   numeric := 0;
  v_has_reg    boolean := false;
  v_reg_total  int := 0;
  v_oripa_qty  int := 0;
  v_oripa_amt  int := 0;
  v_reward     text := nullif(lower(btrim(coalesce(p_oripa_reward, ''))), '');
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

  -- 오리파 구수·금액 (꽝 보상 기본값 · 배송비 계산에 씀)
  select coalesce(sum(case when p.type = 'oripa' then i.qty else 0 end), 0),
         coalesce(sum(case when p.type = 'oripa' then i.line_total else 0 end), 0)
    into v_oripa_qty, v_oripa_amt
  from public.order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = v_order_id;

  -- 오리파가 있으면 꽝 보상 선택이 필수입니다. (오리파가 없으면 무시)
  if v_oripa_qty > 0 then
    if v_reward is null or v_reward not in ('ar_card', 'points_1000') then
      raise exception '오리파 꽝 상품 보상을 선택해 주세요. (AR 카드 1장 / 1구당 1,000P)'
        using errcode = '22023';
    end if;
  else
    v_reward := null;
  end if;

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

  -- ── 배송비 ──────────────────────────────────────────────────
  --  · points_1000 : 오리파는 배송할 물건이 없어 제외 → 일반 상품 금액만으로 계산
  --  · ar_card     : AR 카드를 보내야 하므로 오리파 금액도 합산 → 상품 합계 전체로 계산
  v_ship_base := v_reg_total;
  v_ship_able := v_has_reg;
  if v_reward = 'ar_card' then
    v_ship_able := true;
    v_ship_base := v_subtotal;
  end if;

  if v_ship_able then
    v_ship := v_ship_fee;
    if v_threshold between 1 and 1000000000
       and v_ship_base not between 0 and v_threshold - 1 then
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
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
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
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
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
$function$;

comment on function public.place_order(jsonb, jsonb, integer, text, text, text) is
  '장바구니 주문 생성. 재고를 원자적으로 차감하고 0이면 자동 품절 처리. 적립금 사용·적립 예정 계산, 쿠폰 할인, 오리파 꽝 보상(AR 카드=오리파도 배송비 합산 / 1,000P=오리파 제외)에 따른 배송비·합배송 무료 계산. 로그인 회원이면 user_id 저장.';

grant execute on function public.place_order(jsonb, jsonb, integer, text, text, text) to anon, authenticated;

-- ── 4) 사장님: 꽝 적립금 지급 (1구당 1,000P) ────────────────
create or replace function public.admin_award_oripa_miss_points(
  p_order_no text,
  p_slots    integer default null,
  p_pin      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $function$
declare
  v_order   public.orders;
  v_slots   int;
  v_amount  int;
  v_balance int;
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
    raise exception '적립금 보상(꽝 1구당 1,000P)을 고른 주문이 아닙니다.' using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'shipped') then
    raise exception '입금완료된 주문만 꽝 적립금을 지급할 수 있습니다. (현재 상태: %)', v_order.status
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

  v_slots := coalesce(p_slots, v_order.oripa_qty);
  if v_slots < 0 or v_slots > coalesce(v_order.oripa_qty, 0) then
    raise exception '꽝 구수는 0~%구 사이로 넣어 주세요.', coalesce(v_order.oripa_qty, 0)
      using errcode = '22023';
  end if;

  v_amount := v_slots * 1000;

  if v_amount > 0 then
    insert into public.point_wallets (user_id, balance, updated_at)
    values (v_order.user_id, v_amount, now())
    on conflict (user_id) do update
      set balance = public.point_wallets.balance + excluded.balance,
          updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_order.user_id, v_amount, 'oripa_miss', v_order.order_no,
            '오리파 꽝 적립금 ' || v_slots || '구 × 1,000P');
  end if;

  update public.orders
     set miss_points = v_amount,
         miss_points_awarded = true,
         miss_points_awarded_at = now(),
         updated_at = now()
   where id = v_order.id;

  select balance into v_balance
    from public.point_wallets
   where user_id = v_order.user_id;

  return jsonb_build_object(
    'order_no', v_order.order_no,
    'slots', v_slots,
    'amount', v_amount,
    'balance', coalesce(v_balance, 0),
    'awarded_at', now()
  );
end;
$function$;

comment on function public.admin_award_oripa_miss_points(text, integer, text) is
  '오리파 꽝 보상으로 적립금(1구당 1,000P)을 지급. 기본값은 주문의 전체 오리파 구수이며 0~전체 구수로 조절. 한 주문에 한 번만 지급.';

grant execute on function public.admin_award_oripa_miss_points(text, integer, text) to authenticated;

-- ── 5) 주문 취소 시 꽝 적립금 회수 ─────────────────────────
create or replace function private.revoke_order_points(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = 'private', 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_earn  integer := 0;
  v_take  integer := 0;
  v_miss  integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 꽝 보상 적립금은 결제 적립과 따로 회수합니다.
  v_miss := greatest(0, coalesce(v_order.miss_points, 0));
  if v_order.miss_points_awarded and v_miss > 0 and v_order.user_id is not null then
    select least(coalesce(balance, 0), v_miss)
      into v_take
      from public.point_wallets
     where user_id = v_order.user_id
     for update;

    if v_take is not null and v_take > 0 then
      update public.point_wallets
         set balance = greatest(0, balance - v_take),
             updated_at = now()
       where user_id = v_order.user_id;

      insert into public.point_transactions (user_id, amount, kind, order_no, memo)
      values (v_order.user_id, -v_take, 'oripa_miss', v_order.order_no, '주문 취소로 꽝 적립금 회수');
    end if;

    update public.orders
       set miss_points = 0,
           miss_points_awarded = false,
           miss_points_awarded_at = null,
           updated_at = now()
     where id = p_order_id;
  end if;

  if v_order.user_id is null or v_order.points_awarded = false then
    return 0;
  end if;

  v_earn := greatest(0, coalesce(v_order.earned_points, 0));

  update public.orders
     set points_awarded = false,
         updated_at = now()
   where id = p_order_id;

  if v_earn = 0 then
    return 0;
  end if;

  select least(coalesce(balance, 0), v_earn)
    into v_take
    from public.point_wallets
   where user_id = v_order.user_id
   for update;

  if v_take is null or v_take <= 0 then
    return 0;
  end if;

  update public.point_wallets
     set balance    = greatest(0, balance - v_take),
         updated_at = now()
   where user_id = v_order.user_id;

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (v_order.user_id, -v_take, 'admin', v_order.order_no, '주문 취소로 적립 회수');

  return v_take;
end;
$function$;

notify pgrst, 'reload schema';
