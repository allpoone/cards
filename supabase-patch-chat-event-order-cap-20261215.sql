-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 적립금 — 주문 1건당 최대 3,000P 사용 제한 (2026-12-15)
--
--  요청: "채팅이벤트에서 받은 적립금은 한번에 사용못하게 3천포
--         두번 받으면 한번주문에 3천포만 사용가능하게"
--
--  동작
--   · 한도: private.chat_event_order_cap() = 3000 (바꾸려면 이 함수만 고친다)
--   · 주문(place_order)
--       일반 적립금   = 지갑 잔액 - 만료 전 채팅 이벤트 적립금(묶음 remaining 합)
--       이번 주문 최대 = 일반 적립금 + min(채팅 이벤트 적립금, 3000)
--       요청 금액이 이 최대를 넘으면 서버가 거절한다(화면 조작 방어).
--       실제 차감도 채팅 이벤트 묶음에서는 최대 3000P 까지만 빠진다.
--   · 같은 날 두 번 당첨(3,000P + 3,000P) → 1번 주문 3,000P, 2번 주문 3,000P
--     로 나눠 쓸 수 있고, 남은 금액은 기존처럼 그날 24:00(KST)에 소멸한다.
--   · 일반 적립금(가입 5,000P · 구매 적립 · 선착순 보너스 · 꽝 적립금)은
--     지금처럼 한도 없이 사용한다.
--   · 마이페이지/주문서(my_points)가 chat_event_order_cap · chat_event_usable ·
--     max_usable_points 를 함께 내려주어 화면에서 '사용 가능 적립금'을 그대로 쓸 수 있다.
--   · 주문 취소·회수(refund_order_points / revoke_order_points / admin_adjust_points)
--     로직은 그대로다. 취소 환불은 지갑 잔액으로 돌아오고 묶음은 되살리지 않는다
--     (이미 쓴 채팅 이벤트 적립금이 소멸 시각을 넘겨 부활하지 않게 하는 기존 규칙).
--
--  적용: Supabase SQL Editor 또는 work/sbq.py 로 이 파일 전체 실행.
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 주문 1건당 채팅 이벤트 적립금 사용 한도(한 곳에서만 고치면 된다) ------
create or replace function private.chat_event_order_cap()
returns integer
language sql
immutable
as $$ select 3000 $$;

revoke all on function private.chat_event_order_cap() from public;


-- 2) 주문 — 한도 초과 사용 거절 + 채팅 이벤트 적립금 차감은 한도까지만 -----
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
  /* 2026-12-15: 채팅 이벤트 적립금은 주문 1건당 최대 3,000P까지만 사용합니다.
     (지갑 잔액 하나에 일반 적립금과 채팅 이벤트 적립금이 섞여 있어,
      만료 전 묶음(chat_event_point_lots)의 남은 합계로 이번 주문의 한도를 계산한다.) */
  v_chat       int := 0;   -- 만료 전 채팅 이벤트 적립금 잔액
  v_chat_cap   int := 0;   -- 주문 1건당 채팅 이벤트 적립금 사용 한도
  v_chat_allow int := 0;   -- 이번 주문에 쓸 수 있는 채팅 이벤트 적립금
  v_regular    int := 0;   -- 일반(영구) 적립금 잔액
  v_use_max    int := 0;   -- 이번 주문에 쓸 수 있는 적립금 최대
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
  /* 채팅 이벤트 적립금 — 자정이 지난 미사용분을 주문 직전에 정리한다(지연 만료). */
  perform public.expire_chat_event_points();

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

    /* ── 채팅 이벤트 적립금 사용 한도 (주문 1건당 최대 3,000P) ────────────────
       · 일반 적립금 = 지갑 잔액 - 만료 전 채팅 이벤트 적립금
       · 이번 주문 최대 = 일반 적립금 + min(채팅 이벤트 적립금, 3,000)
       · 6,000P 를 들고 있어도 한 주문에서는 3,000P 까지, 남은 3,000P 는
         소멸 전(당일 24:00) 다음 주문에서 다시 3,000P 한도로 쓸 수 있다.
       · 손님이 화면을 조작해 한도를 넘겨 보내도 서버에서 거절한다. */
    v_chat_cap := private.chat_event_order_cap();

    select coalesce(sum(l.remaining), 0)
      into v_chat
      from public.chat_event_point_lots l
     where l.user_id = v_uid
       and l.remaining > 0
       and l.expires_on >= (now() at time zone 'Asia/Seoul')::date;

    v_chat      := least(greatest(coalesce(v_chat, 0), 0), greatest(v_balance, 0));
    v_regular   := greatest(v_balance, 0) - v_chat;
    v_chat_allow := least(v_chat, v_chat_cap);
    v_use_max   := v_regular + v_chat_allow;

    if v_use > v_use_max then
      raise exception '채팅 이벤트 적립금은 주문 1건당 최대 %P까지 사용할 수 있습니다. 이번 주문에는 최대 %P까지 사용할 수 있습니다.',
        to_char(v_chat_cap, 'FM999,999,999'), to_char(v_use_max, 'FM999,999,999')
        using errcode = '22023';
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

  /* 2026-12-15: 비회원 주문(로그인 없음)은 번호·이름이 회원과 같아도 적립금을 계산하지 않습니다. */
  if v_uid is null then
    v_earn := 0;
  end if;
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
    /* 채팅 이벤트 적립금(당일 소멸분)부터 먼저 쓴 것으로 기록한다.
       단 이번 주문에서 채팅 이벤트 적립금은 한도(3,000P)까지만 차감한다. */
    perform private.consume_chat_event_lots(v_uid, least(v_use, v_chat_allow));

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
;


-- 3) 마이페이지 적립금 — 이번 주문에 쓸 수 있는 최대 금액 안내 --------------
CREATE OR REPLACE FUNCTION public.my_points(p_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid      uuid := auth.uid();
  v_balance  int := 0;
  v_rate     numeric := 2;
  v_list     jsonb;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
  v_event    int := 0;
  v_event_on date;
  /* 2026-12-15: 주문 1건에 쓸 수 있는 금액 — 일반 적립금 + min(채팅 이벤트 적립금, 한도) */
  v_chat     int := 0;
  v_cap      int := 0;
  v_max      int := 0;
begin
  if v_uid is null then
    raise exception '로그인 후 이용해 주세요.' using errcode = '28000';
  end if;

  /* 자정이 지난 채팅 이벤트 적립금은 마이페이지를 열 때 바로 정리한다(지연 만료). */
  perform public.expire_chat_event_points();

  select coalesce(balance, 0) into v_balance
    from public.point_wallets
   where user_id = v_uid;

  select coalesce(point_rate, 2) into v_rate
    from public.shop_public_settings
   where id = 1;

  /* 오늘 자정에 소멸하는 채팅 이벤트 적립금(남은 금액) */
  select coalesce(sum(remaining), 0), min(expires_on)
    into v_event, v_event_on
    from public.chat_event_point_lots
   where user_id = v_uid
     and remaining > 0
     and expires_on >= v_today;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',         t.id,
           'amount',     t.amount,
           'kind',       t.kind,
           'order_no',   t.order_no,
           'memo',       t.memo,
           'created_at', t.created_at
         ) order by t.created_at desc, t.id desc), '[]'::jsonb)
    into v_list
    from (
      select *
        from public.point_transactions
       where user_id = v_uid
       order by created_at desc, id desc
       limit greatest(1, least(coalesce(p_limit, 30), 100))
    ) t;

  /* 채팅 이벤트 적립금은 주문 1건당 한도까지만 쓸 수 있으므로,
     '보유액 그대로'가 아니라 '이번 주문에 쓸 수 있는 금액'을 함께 내려준다. */
  v_cap  := private.chat_event_order_cap();
  v_chat := least(greatest(coalesce(v_event, 0), 0), greatest(coalesce(v_balance, 0), 0));
  v_max  := (greatest(coalesce(v_balance, 0), 0) - v_chat) + least(v_chat, v_cap);

  return jsonb_build_object(
    'balance',               coalesce(v_balance, 0),
    'rate',                  coalesce(v_rate, 2),
    'transactions',          coalesce(v_list, '[]'::jsonb),
    'chat_event_points',     coalesce(v_event, 0),
    'chat_event_expires_on', case when coalesce(v_event, 0) > 0 then to_char(v_event_on, 'YYYY-MM-DD') else null end,
    'chat_event_order_cap',  v_cap,
    'chat_event_usable',     least(v_chat, v_cap),
    'max_usable_points',     v_max
  );
end;
$function$
;


-- 4) PostgREST 스키마 캐시 새로고침 ---------------------------------------
notify pgrst, 'reload schema';
