-- 오리파 꽝 적립금 자동 적용 (2026-12-09)
--
-- 증상: 손님 주문서에서 꽝 보상 선택칸을 없앴는데, p_oripa_reward 가 비어 오면
--       public.place_order 가 v_reward 를 null 로 저장해
--       관리자 주문내역에 [꽝 적립금 지급] 칸이 뜨지 않고, 지급 RPC 도 거절했습니다.
--       (예: 2026-12-09 08:15 KST 주문 APO-20261209-CQ99 — 상품은 꽝 적립금 1,000P ON)
--
-- 수정:
--   ① place_order — 꽝 적립금이 켜진 오리파가 담기면 보상값이 비어 있어도
--      'points_1000'(꽝 적립금 지급)을 자동 저장. 'ar_card' 만 그대로 둡니다.
--      오리파가 없거나 꽝 적립금이 모두 꺼져 있으면 null (배송비 규칙은 그대로 — 둘 다 일반 상품 기준).
--   ② admin_award_oripa_miss_points — 보상값이 비어 있는 주문도 주문 줄에 꽝 적립금이
--      켜져 있으면 지급할 수 있게 하고, 지급과 함께 oripa_miss_reward 를 'points_1000' 으로 맞춥니다.
--   ③ 기존 누락 주문 보정 (APO-20261209-CQ99).
--
-- 적용: Supabase SQL Editor 또는 Management API(/v1/projects/{ref}/database/query)로 그대로 실행.

-- ── ① place_order ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.place_order(p_customer jsonb, p_items jsonb, p_use_points integer DEFAULT 0, p_payment_method text DEFAULT 'bank'::text, p_coupon_id text DEFAULT NULL::text, p_oripa_reward text DEFAULT NULL::text)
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
                                       when p.type = 'oripa'
                                            and coalesce(p.oripa_miss_reward_enabled, true)
                                       then greatest(0, p.oripa_miss_reward_amount)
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

  -- 2026-12-09: 손님 주문서에서 꽝 보상 선택칸을 없앴습니다. 손님은 고르지 않습니다.
  --  · 꽝 적립금이 켜진(금액 > 0) 오리파가 담기면 기본값 'points_1000'(꽝 적립금 지급)을 자동으로 저장합니다.
  --    (값이 없거나 빈 값, 알 수 없는 값이어도 points_1000)
  --  · 'ar_card' 는 사장님이 따로 지정한 경우에만 그대로 둡니다.
  --  · 꽝 적립금이 꺼진 오리파뿐이거나 오리파가 없으면 null 입니다.
  if v_oripa_qty > 0 and v_miss_qty > 0 then
    if v_reward is distinct from 'ar_card' then
      v_reward := 'points_1000';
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
$function$

-- ── ② admin_award_oripa_miss_points ─────────────────────
CREATE OR REPLACE FUNCTION public.admin_award_oripa_miss_points(p_order_no text, p_slots integer DEFAULT NULL::integer, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  -- 2026-12-09: 주문서 보상 선택칸이 없어 oripa_miss_reward 가 비어 있을 수 있습니다.
  --  주문 줄에 꽝 적립금이 켜진 오리파가 있으면(null/빈 값) 꽝 적립금 주문으로 봅니다.
  if coalesce(v_order.oripa_miss_reward, '') not in ('', 'points_1000') then
    raise exception '적립금 보상(꽝 적립금)을 고른 주문이 아닙니다.' using errcode = '22023';
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
    raise exception '입금완료된 주문만 꽝 적립금을 지급할 수 있습니다. (현재 상태: %)', v_order.status
      using errcode = '22023';
  end if;
  if coalesce(v_order.oripa_result, '') = 'win' then
    raise exception '[당첨]으로 표시된 주문에는 꽝 적립금을 지급할 수 없습니다. 주문 카드에서 [꽝]으로 바꾼 뒤 지급해 주세요.'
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
         -- 보상 칸이 비어 있던 주문도 지급과 함께 'points_1000' 으로 맞춰 둡니다.
         oripa_miss_reward = coalesce(oripa_miss_reward, 'points_1000'),
         -- 꽝 적립금을 지급했으면 결과가 비어 있을 때 [꽝]으로 표시해 둡니다.
         oripa_result = case when oripa_result is null then 'miss' else oripa_result end,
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
$function$

-- ── ③ 기존 누락 주문 보정 ─────────────────────────────────
--  손님 주문서 보상칸이 없어 보상값이 비어 저장된 주문을 'points_1000' 으로 채웁니다.
--  (꽝 적립금이 켜진 오리파 줄이 실제로 있는 주문만)
update public.orders o
   set oripa_miss_reward = 'points_1000',
       updated_at = now()
 where coalesce(o.oripa_miss_reward, '') = ''
   and exists (select 1 from public.order_items i
                where i.order_id = o.id
                  and i.oripa_miss_reward_amount > 0);
