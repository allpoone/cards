-- ============================================================
-- ALL PO ONE — 오리파 상품별 '꽝 적립금' ON/OFF · 구당 금액
-- (2026-12-03 · 사용자 요청: "오리파 상품등록할때 꽝 적립금 있게할건지
--  있으면 얼마로할건지 선택하게해줘 없으면 그냥 개봉완료만 누르고 적립금은 안들어가게")
--
-- 1) products.oripa_miss_reward_enabled / oripa_miss_reward_amount
--      · 기존 상품은 전부 ON + 1,000P 로 채워져 지금 진행 중인 오리파와 똑같이 동작합니다.
-- 2) order_items 에 주문 시점의 설정을 snapshot (enabled · amount)
--      · 나중에 상품 설정을 바꿔도 이미 들어온 주문의 꽝 적립금은 그대로입니다.
--      · 일반 상품 줄은 amount = 0 → 꽝 적립금 계산에서 빠집니다.
-- 3) admin_upsert_product : 상품 저장 때 두 값을 함께 저장
-- 4) place_order : 꽝 적립금이 켜진 오리파가 있을 때만 보상 선택을 요구,
--                  모두 꺼져 있으면 보상 선택 없이 주문(배송비는 일반 상품 기준 = 적립금 선택과 같음)
-- 5) order_json : 주문 상품 줄에 enabled · amount 를 내려 관리자·손님 화면이 상품별 금액을 씁니다.
-- 6) admin_award_oripa_miss_points : 1,000P 하드코딩 대신 상품별 금액 × 구수로 지급
--      (여러 오리파 상품이 섞이면 주문 줄 순서대로 구수를 채워 각 줄 금액으로 계산)
--
-- 여러 번 실행해도 안전합니다.
-- ============================================================

-- ── 1) products 컬럼 ───────────────────────────────────────
alter table public.products
  add column if not exists oripa_miss_reward_enabled boolean not null default true,
  add column if not exists oripa_miss_reward_amount  integer not null default 1000;

alter table public.products drop constraint if exists products_oripa_miss_reward_amount_check;
alter table public.products add constraint products_oripa_miss_reward_amount_check
  check (oripa_miss_reward_amount between 0 and 1000000);

comment on column public.products.oripa_miss_reward_enabled is
  '오리파 꽝 적립금(꽝 보상) 지급 여부. false 면 손님은 꽝 보상을 고르지 않고, 사장님은 [개봉완료]만 처리합니다.';
comment on column public.products.oripa_miss_reward_amount is
  '오리파 꽝 1구당 적립금(P). enabled = false 이거나 0 이면 지급하지 않습니다. 기본 1,000P.';

-- ── 2) order_items snapshot ────────────────────────────────
alter table public.order_items
  add column if not exists oripa_miss_reward_enabled boolean not null default true,
  add column if not exists oripa_miss_reward_amount  integer not null default 0;

comment on column public.order_items.oripa_miss_reward_amount is
  '주문 시점의 오리파 꽝 1구당 적립금(P) snapshot. 일반 상품 줄은 0.';

-- 기존 주문 줄: 상품 설정(기본 ON·1,000P)으로 채웁니다. 일반 상품 줄은 0.
update public.order_items i
   set oripa_miss_reward_enabled = p.oripa_miss_reward_enabled,
       oripa_miss_reward_amount  = case
                                     when p.type = 'oripa' then greatest(0, p.oripa_miss_reward_amount)
                                     else 0
                                   end
  from public.products p
 where p.id = i.product_id;

-- ── 3) admin_upsert_product : 꽝 적립금 두 칸 추가 ─────────
drop function if exists public.admin_upsert_product(text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean);

create or replace function public.admin_upsert_product(
  p_id          text,
  p_name        text,
  p_type        text,
  p_game        text,
  p_price       integer,
  p_stock       integer,
  p_edition     text default null,
  p_subtitle    text default null,
  p_image_url   text default null,
  p_earn_points boolean default true,
  p_pin         text default null,
  p_point_rate  numeric default null,
  p_is_hidden   boolean default null,
  p_oripa_miss_reward_enabled boolean default null,
  p_oripa_miss_reward_amount  integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id      text := nullif(btrim(coalesce(p_id, '')), '');
  v_row     public.products;
  v_sort    integer;
  v_new     boolean := false;
  v_edition text;
  v_earn    boolean := coalesce(p_earn_points, true);
  v_rate    numeric(5,2);
  v_miss_on boolean;
  v_miss_pt integer;
begin
  perform private.assert_admin(p_pin);

  if p_name is null or btrim(p_name) = '' then
    raise exception '상품명을 입력해 주세요.' using errcode = '22023';
  end if;
  if p_type is null or p_type not in ('box', 'oripa', 'etc') then
    raise exception '상품 유형은 box / oripa / etc 중 하나여야 합니다.' using errcode = '22023';
  end if;
  if p_game is null or p_game not in ('pokemon', 'onepiece', 'other') then
    raise exception '종목은 pokemon / onepiece / other 중 하나여야 합니다.' using errcode = '22023';
  end if;
  if p_edition is not null and btrim(p_edition) != ''
     and btrim(p_edition) not in ('KR', 'JP', 'EN') then
    raise exception '판본은 KR / JP / EN 중 하나이거나 비워 두어야 합니다.' using errcode = '22023';
  end if;

  v_edition := nullif(upper(btrim(coalesce(p_edition, ''))), '');
  if p_price is null or greatest(p_price, 0) != p_price then
    raise exception '가격은 0원 이상이어야 합니다.' using errcode = '22023';
  end if;
  if p_price > 100000000 then
    raise exception '가격이 너무 큽니다. (1억 원 이하로 입력해 주세요)' using errcode = '22023';
  end if;
  if p_stock is null or greatest(p_stock, 0) != p_stock then
    raise exception '재고는 0 이상이어야 합니다.' using errcode = '22023';
  end if;
  if p_stock > 99999 then
    raise exception '재고는 99,999개 이하로 입력해 주세요.' using errcode = '22023';
  end if;

  if p_point_rate is null then
    v_rate := null;
  elsif p_point_rate not between 0 and 50 then
    raise exception '상품 적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
  else
    v_rate := round(p_point_rate::numeric, 2);
  end if;

  if p_oripa_miss_reward_amount is not null
     and (p_oripa_miss_reward_amount < 0 or p_oripa_miss_reward_amount > 1000000) then
    raise exception '구당 꽝 적립금은 0 ~ 1,000,000P 사이로 입력해 주세요.' using errcode = '22023';
  end if;

  if v_id is null then
    v_id := 'db-' || lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  end if;

  if v_id !~ '^[a-z0-9][a-z0-9-]{1,60}$' then
    raise exception '상품 ID는 영문 소문자·숫자·-(붙임표)로 2~61자여야 합니다: %', v_id
      using errcode = '22023';
  end if;

  select * into v_row
    from public.products
   where id = v_id
     for update;

  if not found then
    select coalesce(max(sort_order), 0) + 10 into v_sort from public.products;

    v_miss_on := coalesce(p_oripa_miss_reward_enabled, true);
    v_miss_pt := coalesce(p_oripa_miss_reward_amount, 1000);

    insert into public.products (
      id, name, type, game, edition, price, stock, status, sort_order,
      subtitle, image_url, earn_points, point_rate, is_hidden,
      oripa_miss_reward_enabled, oripa_miss_reward_amount, updated_at
    ) values (
      v_id, btrim(p_name), p_type, p_game, v_edition, p_price, p_stock,
      case when p_stock = 0 then 'sold' else 'available' end,
      v_sort,
      nullif(btrim(coalesce(p_subtitle, '')), ''),
      nullif(btrim(coalesce(p_image_url, '')), ''),
      v_earn,
      v_rate,
      coalesce(p_is_hidden, false),
      v_miss_on,
      v_miss_pt,
      now()
    )
    returning * into v_row;

    v_new := true;
  else
    v_miss_on := coalesce(p_oripa_miss_reward_enabled, v_row.oripa_miss_reward_enabled);
    v_miss_pt := coalesce(p_oripa_miss_reward_amount, v_row.oripa_miss_reward_amount);

    update public.products
       set name      = btrim(p_name),
           type      = p_type,
           game      = p_game,
           edition   = v_edition,
           price     = p_price,
           stock     = p_stock,
           status    = case
                         when p_stock = 0 then 'sold'
                         when status in ('sold', 'soldout') then 'available'
                         else status
                       end,
           subtitle  = nullif(btrim(coalesce(p_subtitle, '')), ''),
           image_url = nullif(btrim(coalesce(p_image_url, '')), ''),
           earn_points = v_earn,
           point_rate  = coalesce(v_rate, point_rate),
           is_hidden   = coalesce(p_is_hidden, is_hidden),
           oripa_miss_reward_enabled = v_miss_on,
           oripa_miss_reward_amount  = v_miss_pt,
           updated_at = now()
     where id = v_id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id',       v_row.id,
    'name',     v_row.name,
    'type',     v_row.type,
    'game',     v_row.game,
    'price',    v_row.price,
    'stock',    v_row.stock,
    'status',   v_row.status,
    'edition',  v_row.edition,
    'subtitle', v_row.subtitle,
    'image_url', v_row.image_url,
    'earn_points', v_row.earn_points,
    'point_rate', v_row.point_rate,
    'is_hidden', v_row.is_hidden,
    'oripa_miss_reward_enabled', v_row.oripa_miss_reward_enabled,
    'oripa_miss_reward_amount', v_row.oripa_miss_reward_amount,
    'created',  v_new
  );
end;
$$;

create or replace function public.admin_update_product(
  p_product_id text,
  p_name       text,
  p_price      integer,
  p_stock      integer,
  p_pin        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.products;
begin
  perform private.assert_admin(p_pin);

  select * into v_row
    from public.products
   where id = p_product_id;

  if not found then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id
      using errcode = '22023';
  end if;

  return public.admin_upsert_product(
    p_id          := p_product_id,
    p_name        := p_name,
    p_type        := v_row.type,
    p_game        := v_row.game,
    p_price       := p_price,
    p_stock       := p_stock,
    p_edition     := v_row.edition,
    p_subtitle    := v_row.subtitle,
    p_image_url   := v_row.image_url,
    p_earn_points := v_row.earn_points,
    p_point_rate  := v_row.point_rate,
    p_is_hidden   := v_row.is_hidden,
    p_oripa_miss_reward_enabled := v_row.oripa_miss_reward_enabled,
    p_oripa_miss_reward_amount  := v_row.oripa_miss_reward_amount,
    p_pin         := p_pin
  );
end;
$$;

grant execute on function public.admin_upsert_product(text, text, text, text, integer, integer, text, text, text, boolean, text, numeric, boolean, boolean, integer) to anon, authenticated;
grant execute on function public.admin_update_product(text, text, integer, integer, text) to anon, authenticated;

-- ── 4) place_order : 상품별 꽝 적립금 반영 ────────────────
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
  v_miss_qty   int := 0;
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

  -- 주문 시점의 상품별 꽝 적립금 설정을 주문 줄에 snapshot 합니다.
  -- (나중에 상품 설정을 바꿔도 이미 들어온 주문은 그대로)
  update public.order_items i
     set oripa_miss_reward_enabled = p.oripa_miss_reward_enabled,
         oripa_miss_reward_amount  = case
                                       when p.type = 'oripa' then greatest(0, p.oripa_miss_reward_amount)
                                       else 0
                                     end
    from public.products p
   where p.id = i.product_id
     and i.order_id = v_order_id;

  -- 오리파 구수·금액 (꽝 보상 기본값 · 배송비 계산에 씀)
  select coalesce(sum(case when p.type = 'oripa' then i.qty else 0 end), 0),
         coalesce(sum(case when p.type = 'oripa' then i.line_total else 0 end), 0)
    into v_oripa_qty, v_oripa_amt
  from public.order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = v_order_id;

  -- 꽝 적립금이 켜진(금액 > 0) 오리파 구수
  select coalesce(sum(i.qty), 0)
    into v_miss_qty
  from public.order_items i
  where i.order_id = v_order_id
    and i.oripa_miss_reward_amount > 0;

  -- 꽝 적립금이 켜진 오리파가 있을 때만 보상 선택이 필수입니다.
  --  (모두 꺼져 있으면 손님은 고르지 않고, 사장님은 [개봉완료]만 처리)
  if v_oripa_qty > 0 and v_miss_qty > 0 then
    if v_reward is null or v_reward not in ('ar_card', 'points_1000') then
      raise exception '오리파 꽝 상품 보상을 선택해 주세요. (AR 카드 1장 / 꽝 적립금)'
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
  --  · 꽝 적립금/보상 없음(null) : 오리파는 보낼 물건이 없어 제외 → 일반 상품 금액만으로 계산
  --  · points_1000 : 위와 같음 (오리파 제외)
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
        and o.status in ('paid', 'opened', 'preparing')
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
  '장바구니 주문 생성. 재고를 원자적으로 차감하고 0이면 자동 품절 처리. 적립금 사용·적립 예정 계산, 쿠폰 할인, 오리파 꽝 보상(상품별 꽝 적립금 ON/OFF·구당 금액 / AR 카드=오리파도 배송비 합산 / 적립금·없음=오리파 제외)에 따른 배송비·합배송 무료 계산. 로그인 회원이면 user_id 저장.';

grant execute on function public.place_order(jsonb, jsonb, integer, text, text, text) to anon, authenticated;

-- ── 5) order_json : 주문 줄에 꽝 적립금 snapshot 내려 주기 ──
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
  'oripa_opened', coalesce(o.oripa_opened, false),
  'oripa_opened_at', o.oripa_opened_at,
  'bonus_points', coalesce(o.bonus_points, 0),
  'bonus_slots', coalesce(o.bonus_slots, 0),
  'bonus_points_awarded', coalesce(o.bonus_points_awarded, false),
  'bonus_points_awarded_at', o.bonus_points_awarded_at,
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
      'product_type', (select p.type from public.products p where p.id = i.product_id),
      'unit_price', i.unit_price,
      'qty', i.qty,
      'line_total', i.line_total,
      'seat_numbers', coalesce(i.seat_numbers, '{}'::int[]),
      'oripa_miss_reward_enabled', coalesce(i.oripa_miss_reward_enabled, true),
      'oripa_miss_reward_amount', coalesce(i.oripa_miss_reward_amount, 0)
    ) order by i.id)
    from public.order_items i
    where i.order_id = o.id
  ), '[]'::jsonb)
)
-- jsonb_build_object 는 한 번에 100개 인자까지만 받아, 힛 개수는 따로 붙입니다.
|| jsonb_build_object('hit_count', coalesce(o.hit_count, 0))
from public.orders o
where o.id = p_id;
$function$;

-- ── 6) admin_award_oripa_miss_points : 상품별 금액 × 구수 ──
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
  v_order    public.orders;
  v_slots    int;
  v_balance  int;
  v_miss_qty int := 0;
  v_amount   int := 0;
  v_left     int;
  v_take     int;
  v_unit_min int;
  v_unit_max int;
  r          record;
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
    raise exception '적립금 보상(꽝 적립금)을 고른 주문이 아닙니다.' using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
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

  select coalesce(sum(qty), 0), min(oripa_miss_reward_amount), max(oripa_miss_reward_amount)
    into v_miss_qty, v_unit_min, v_unit_max
    from public.order_items
   where order_id = v_order.id
     and oripa_miss_reward_amount > 0;

  if coalesce(v_miss_qty, 0) <= 0 then
    raise exception '이 주문의 오리파 상품은 꽝 적립금이 꺼져 있습니다. [개봉완료]만 처리해 주세요.'
      using errcode = '22023';
  end if;

  v_slots := coalesce(p_slots, coalesce(v_order.oripa_qty, 0));
  if v_slots < 0 or v_slots > coalesce(v_order.oripa_qty, 0) then
    raise exception '꽝 구수는 0~%구 사이로 넣어 주세요.', coalesce(v_order.oripa_qty, 0)
      using errcode = '22023';
  end if;

  -- 주문 줄 순서대로 구수를 채우며 각 줄의 구당 금액으로 계산합니다.
  v_left := least(v_slots, v_miss_qty);
  for r in
    select i.qty, i.oripa_miss_reward_amount as amount
      from public.order_items i
     where i.order_id = v_order.id
       and i.oripa_miss_reward_amount > 0
     order by i.id
  loop
    exit when v_left <= 0;
    v_take := least(v_left, r.qty);
    v_amount := v_amount + v_take * r.amount;
    v_left := v_left - v_take;
  end loop;

  if v_amount > 0 then
    insert into public.point_wallets (user_id, balance, updated_at)
    values (v_order.user_id, v_amount, now())
    on conflict (user_id) do update
      set balance = public.point_wallets.balance + excluded.balance,
          updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_order.user_id, v_amount, 'oripa_miss', v_order.order_no,
            '오리파 꽝 적립금 ' || least(v_slots, v_miss_qty) || '구 × ' ||
            (case when v_unit_min = v_unit_max then to_char(v_unit_min, 'FM999,999,999')
                  else to_char(v_unit_min, 'FM999,999,999') || '~' || to_char(v_unit_max, 'FM999,999,999')
             end) || 'P');
  end if;

  update public.orders
     set miss_points = v_amount,
         miss_points_awarded = true,
         miss_points_awarded_at = now(),
         status = case when status = 'paid' then 'opened' else status end,
         oripa_opened = true,
         oripa_opened_at = coalesce(oripa_opened_at, now()),
         updated_at = now()
   where id = v_order.id;

  select balance into v_balance
    from public.point_wallets
   where user_id = v_order.user_id;

  return jsonb_build_object(
    'order_no', v_order.order_no,
    'slots', least(v_slots, v_miss_qty),
    'amount', v_amount,
    'balance', coalesce(v_balance, 0),
    'awarded_at', now()
  );
end;
$function$;

comment on function public.admin_award_oripa_miss_points(text, integer, text) is
  '오리파 꽝 보상 적립금을 지급. 구당 금액은 주문 시점 상품 설정(1,000P 하드코딩 아님)을 따르고, 여러 오리파 상품이 섞이면 주문 줄 순서대로 계산. 기본값은 주문의 전체 오리파 구수이며 0~전체 구수로 조절. 한 주문에 한 번만 지급.';

grant execute on function public.admin_award_oripa_miss_points(text, integer, text) to authenticated;
