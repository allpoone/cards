-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 적립금 — 당일(한국시간) 미사용분 자정 소멸 (2026-12-10)
--
--  요청: "채팅이벤트 지급한거는 그날 안쓰면 사라지게해줘"
--
--  동작
--   · 지급: private.chat_event_grant 가 지갑에 더하면서, 같은 금액의 '묶음(lot)'을
--           chat_event_point_lots 에 남긴다. 만료일 = 지급한 날(KST) → 그날 23:59:59까지 사용 가능.
--   · 사용: 주문(place_order)·사장님 차감·주문취소 회수 시, 소멸 예정 묶음부터 먼저 차감된다.
--           그래서 당일 주문에 다 쓴 경우 자정에 또 깎이지 않는다.
--   · 소멸: public.expire_chat_event_points()
--             - pg_cron 매일 15:00 UTC(= 00:00 KST) 예약
--             - expire_unpaid_orders(1분마다) · place_order · my_points(마이페이지)에서 지연 만료
--           회수는 지갑 잔액을 0 미만으로 내리지 않고, point_transactions 에
--           kind='expire', memo='채팅 이벤트 당일 미사용 소멸 …' 로 남긴다.
--   · 안전: 이 패치 이전에 지급된 건(2026-12-09 포함)은 손대지 않는다(소급 회수 없음).
--           묶음은 이 패치 이후 지급분부터 생기고, 오늘(2026-12-10 KST) 이미 지급된 건만
--           아래 9)에서 오늘 날짜 묶음으로 한 번 채워 넣는다(그 전 날짜는 제외).
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 채팅 이벤트 적립금 묶음(lot) 테이블 ---------------------------------
create table if not exists public.chat_event_point_lots (
  id             bigserial primary key,
  user_id        uuid not null references auth.users (id) on delete cascade,
  winner_id      uuid references public.chat_event_winners (id) on delete set null,
  amount         integer not null check (amount > 0),
  remaining      integer not null check (remaining >= 0),
  expires_on     date not null,
  created_at     timestamptz not null default now(),
  expired_at     timestamptz,
  expired_amount integer not null default 0,
  check (remaining <= amount)
);

create index if not exists chat_event_point_lots_live_idx
  on public.chat_event_point_lots (user_id, expires_on)
  where remaining > 0;

create index if not exists chat_event_point_lots_winner_idx
  on public.chat_event_point_lots (winner_id);

-- 손님 브라우저에서는 직접 접근할 수 없습니다(RPC/서버 함수 전용).
alter table public.chat_event_point_lots enable row level security;
revoke all on public.chat_event_point_lots from public;
revoke all on public.chat_event_point_lots from anon, authenticated;

-- 2) 적립금 내역 kind 에 'expire'(소멸) 추가 ------------------------------
alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions add constraint point_transactions_kind_check
  check (kind in ('earn', 'use', 'refund', 'admin', 'shipping_refund', 'signup', 'oripa_miss', 'oripa_bonus', 'expire'));

-- 3) 적립금을 쓸 때 소멸 예정 묶음부터 차감 ------------------------------
--    (호출하는 쪽이 point_wallets 행을 먼저 잠근 뒤 부릅니다. 잠금 순서: 지갑 → 묶음)
create or replace function private.consume_chat_event_lots(p_user_id uuid, p_amount integer)
returns integer
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_left  int  := greatest(0, coalesce(p_amount, 0));
  v_lot   record;
  v_take  int;
  v_total int  := 0;
begin
  if p_user_id is null or v_left <= 0 then
    return 0;
  end if;

  for v_lot in
    select l.id, l.remaining
      from public.chat_event_point_lots l
     where l.user_id = p_user_id
       and l.remaining > 0
       and l.expires_on >= v_today      -- 이미 만료된 묶음은 소멸 함수가 정리한다
     order by l.expires_on, l.id        -- 먼저 소멸하는 묶음부터
     for update
  loop
    v_take := least(v_lot.remaining, v_left);
    if v_take > 0 then
      update public.chat_event_point_lots
         set remaining = remaining - v_take
       where id = v_lot.id;
      v_left  := v_left - v_take;
      v_total := v_total + v_take;
    end if;
    exit when v_left <= 0;
  end loop;

  return v_total;
end;
$$;

revoke all on function private.consume_chat_event_lots(uuid, integer) from public;

-- 4) 만료 실행 함수 — 미사용 잔액만 정확히 회수 --------------------------
create or replace function public.expire_chat_event_points()
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_user  uuid;
  v_lot   record;
  v_bal   int;
  v_take  int;
  v_lots  int := 0;
  v_total int := 0;
begin
  for v_user in
    select distinct l.user_id
      from public.chat_event_point_lots l
     where l.remaining > 0
       and l.expires_on < v_today
     order by l.user_id
  loop
    /* 주문 차감과 같은 잠금 순서(지갑 → 묶음)로 잠가 교착을 피한다. */
    select coalesce(w.balance, 0)
      into v_bal
      from public.point_wallets w
     where w.user_id = v_user
     for update;
    v_bal := coalesce(v_bal, 0);

    for v_lot in
      select l.id, l.remaining, l.expires_on
        from public.chat_event_point_lots l
       where l.user_id = v_user
         and l.remaining > 0
         and l.expires_on < v_today
       order by l.expires_on, l.id
       for update
    loop
      /* 지갑 잔액을 0 미만으로 내리지 않는다(다른 사유로 이미 쓴 만큼은 건너뜀). */
      v_take := least(v_lot.remaining, greatest(0, v_bal));

      if v_take > 0 then
        update public.point_wallets
           set balance    = balance - v_take,
               updated_at = now()
         where user_id = v_user;
        v_bal := v_bal - v_take;

        insert into public.point_transactions (user_id, amount, kind, memo)
        values (v_user, -v_take, 'expire',
                '채팅 이벤트 당일 미사용 소멸 ' || to_char(v_take, 'FM999,999') || 'P ('
                || to_char(v_lot.expires_on, 'YYYY-MM-DD') || ' 지급분)');

        v_total := v_total + v_take;
      end if;

      update public.chat_event_point_lots
         set remaining      = 0,
             expired_at     = now(),
             expired_amount = v_take
       where id = v_lot.id;

      v_lots := v_lots + 1;
    end loop;
  end loop;

  return jsonb_build_object(
    'as_of',          to_char(v_today, 'YYYY-MM-DD'),
    'expired_lots',   v_lots,
    'expired_points', v_total
  );
end;
$$;

-- 서버 함수(정의자 권한)에서만 호출합니다. 손님이 직접 부를 수 없습니다.
revoke all on function public.expire_chat_event_points() from public;
revoke all on function public.expire_chat_event_points() from anon, authenticated;

-- 5) 지급 — private.chat_event_grant (당일 소멸 묶음 기록) ----------------

CREATE OR REPLACE FUNCTION private.chat_event_grant(p_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_win      public.chat_event_winners;
  v_amt      int;
  v_bal      int;
  v_round_no int;
begin
  select * into v_win
    from public.chat_event_winners
   where id = p_winner_id
     for update;

  if v_win.id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_winner');
  end if;

  if coalesce(v_win.points_granted, false) then
    select balance into v_bal from public.point_wallets where user_id = v_win.user_id;
    return jsonb_build_object(
      'granted', false, 'already', true, 'amount', v_win.reward_points,
      'balance', coalesce(v_bal, 0), 'user_id', v_win.user_id
    );
  end if;

  if v_win.user_id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_member');
  end if;

  v_amt := greatest(coalesce(v_win.reward_points, 5000), 0);
  if v_amt = 0 then
    return jsonb_build_object('granted', false, 'reason', 'zero');
  end if;

  select round_no into v_round_no
    from public.chat_event_rounds
   where id = v_win.round_id;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (v_win.user_id, 0, now())
  on conflict (user_id) do nothing;

  update public.point_wallets
     set balance    = balance + v_amt,
         updated_at = now()
   where user_id = v_win.user_id
  returning balance into v_bal;

  insert into public.point_transactions (user_id, amount, kind, memo)
  values (v_win.user_id, v_amt, 'earn',
          case when v_round_no is null then '채팅 이벤트 당첨 적립 '
               else '채팅 이벤트 ' || v_round_no || '회차 당첨 적립 ' end
          || to_char(v_amt, 'FM999,999') || 'P');

  /* 채팅 이벤트 적립금은 지급한 날(한국시간) 24:00에 소멸한다.
     지갑 잔액과 별도로 '묶음(lot)'을 남겨, 주문에서 적립금을 쓸 때
     소멸 예정 묶음부터 차감되게 한다(다 쓴 뒤 자정에 또 깎이지 않게). */
  insert into public.chat_event_point_lots (user_id, winner_id, amount, remaining, expires_on)
  values (v_win.user_id, v_win.id, v_amt, v_amt, (now() at time zone 'Asia/Seoul')::date);

  update public.chat_event_winners
     set points_granted = true,
         granted_at     = now()
   where id = v_win.id;

  return jsonb_build_object(
    'granted', true, 'amount', v_amt, 'balance', coalesce(v_bal, 0),
    'user_id', v_win.user_id,
    'expires_on', to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD')
  );
end;
$function$;


-- 6) 주문 — 주문 직전 지연 만료 + 사용분은 소멸 예정 묶음부터 -------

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
    /* 채팅 이벤트 적립금(당일 소멸분)부터 먼저 쓴 것으로 기록한다. */
    perform private.consume_chat_event_lots(v_uid, v_use);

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


-- 8) 마이페이지 적립금 조회 — 지연 만료 + 오늘 소멸 예정 금액 안내 --------
create or replace function public.my_points(p_limit integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_balance  int := 0;
  v_rate     numeric := 2;
  v_list     jsonb;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
  v_event    int := 0;
  v_event_on date;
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

  return jsonb_build_object(
    'balance',               coalesce(v_balance, 0),
    'rate',                  coalesce(v_rate, 2),
    'transactions',          coalesce(v_list, '[]'::jsonb),
    'chat_event_points',     coalesce(v_event, 0),
    'chat_event_expires_on', case when coalesce(v_event, 0) > 0 then to_char(v_event_on, 'YYYY-MM-DD') else null end
  );
end;
$$;

grant execute on function public.my_points(integer) to anon, authenticated;


-- 7) 자동 취소(1분마다) — 만료 정리도 함께 ----------------------------

CREATE OR REPLACE FUNCTION public.expire_unpaid_orders()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id    uuid;
  v_count int := 0;
begin
  /* 채팅 이벤트 적립금 당일 만료 — 1분마다 함께 정리해 자정 직후 바로 반영한다. */
  perform public.expire_chat_event_points();
  for v_id in
    select id
    from public.orders
    where status = 'pending_payment'
      and created_at < now() - (case
            when coalesce(payment_method, 'bank') = 'card' then interval '2 minutes'
            else interval '10 minutes'
          end)
    order by created_at
    for update skip locked
  loop
    perform private.restore_order_stock(v_id);
    perform private.refund_order_points(v_id);
    update public.orders
       set status = 'cancelled',
           cancelled_at = coalesce(cancelled_at, now()),
           updated_at = now()
     where id = v_id;
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('expired', v_count);
end;
$function$;


-- 7-1) 사장님 적립금 차감도 소멸 예정 묶음부터 ----------------------

CREATE OR REPLACE FUNCTION public.admin_adjust_points(p_user_id uuid, p_amount integer, p_memo text DEFAULT NULL::text, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
      declare
      v_balance int := 0;
      v_new     int := 0;
      v_memo    text;
      begin
      perform private.assert_admin(p_pin);
      if p_user_id is null then
      raise exception '적립금을 지급할 회원을 골라 주세요.' using errcode = '22023';
      end if;
      if p_amount is null or p_amount = 0 then
      raise exception '지급(+) 또는 차감(-)할 적립금을 입력해 주세요.' using errcode = '22023';
      end if;
      if p_amount > 100000000 or p_amount < -100000000 then
      raise exception '한 번에 1억 P 이하로 입력해 주세요.' using errcode = '22023';
      end if;
      if not exists (select 1 from auth.users u where u.id = p_user_id) then
      raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
      end if;
      insert into public.point_wallets (user_id, balance, updated_at)
      values (p_user_id, 0, now())
      on conflict (user_id) do nothing;
      select balance into v_balance
      from public.point_wallets
      where user_id = p_user_id
      for update;
      v_balance := coalesce(v_balance, 0);
      if p_amount < 0 and v_balance + p_amount < 0 then
      raise exception '보유 적립금(%P)보다 많이 차감할 수 없습니다.', v_balance
      using errcode = '22023';
      end if;
      if p_amount < 0 then
      perform private.consume_chat_event_lots(p_user_id, -p_amount);
      end if;
      update public.point_wallets
      set balance    = balance + p_amount,
      updated_at = now()
      where user_id = p_user_id
      returning balance into v_new;
      v_memo := nullif(btrim(coalesce(p_memo, '')), '');
      if v_memo is null then
      v_memo := case when p_amount > 0 then '사장님 지급' else '사장님 차감' end;
      end if;
      insert into public.point_transactions (user_id, amount, kind, memo)
      values (p_user_id, p_amount, 'admin', v_memo);
      return jsonb_build_object(
      'user_id', p_user_id,
      'amount',  p_amount,
      'balance', v_new
      );
      end;
      $function$;


-- 7-2) 주문 취소 적립 회수도 소멸 예정 묶음부터 ----------------------

CREATE OR REPLACE FUNCTION private.revoke_order_points(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
declare
  v_order public.orders;
  v_earn  integer := 0;
  v_take  integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 오리파 선착순 보너스도 함께 회수합니다.
  perform private.revoke_oripa_bonus(p_order_id);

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

  perform private.consume_chat_event_lots(v_order.user_id, v_take);

  update public.point_wallets
     set balance    = greatest(0, balance - v_take),
         updated_at = now()
   where user_id = v_order.user_id;

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (v_order.user_id, -v_take, 'admin', v_order.order_no, '주문 취소로 적립 회수');

  return v_take;
end;
$function$;


-- 7-3) 선착순 보너스 회수도 소멸 예정 묶음부터 ------------------------

CREATE OR REPLACE FUNCTION private.revoke_oripa_bonus(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
declare
  v_order  public.orders;
  v_row    public.oripa_bonus_awards;
  v_slots  int := 0;
  v_amount int := 0;
  v_take   int := 0;
  v_prog   public.oripa_bonus_programs;
  v_cand   record;
  v_room   int := 0;
  v_gap    int := 0;
  v_add    int := 0;
  v_pid    text;
  v_pids   text[] := '{}'::text[];
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtext('apo-oripa-bonus'));

  for v_row in
    select * from public.oripa_bonus_awards
     where order_id = p_order_id
     order by product_id
  loop
    v_slots  := v_slots + greatest(0, v_row.slots);
    v_amount := v_amount + greatest(0, v_row.points);

    update public.oripa_bonus_programs
       set awarded_slots = greatest(0, awarded_slots - greatest(0, v_row.slots)),
           updated_at = now()
     where product_id = v_row.product_id;

    v_pids := v_pids || v_row.product_id;
  end loop;

  if v_slots > 0 or v_amount > 0 then
    delete from public.oripa_bonus_awards where order_id = p_order_id;

    update public.orders
       set bonus_points = 0,
           bonus_slots = 0,
           bonus_points_awarded = false,
           bonus_points_awarded_at = null,
           updated_at = now()
     where id = p_order_id;
  end if;

  -- 적립금 지갑에서 회수 (이미 써 버렸으면 남은 만큼만)
  if v_amount > 0 and v_order.user_id is not null then
    select least(coalesce(balance, 0), v_amount)
      into v_take
      from public.point_wallets
     where user_id = v_order.user_id
     for update;

    if v_take is not null and v_take > 0 then
      perform private.consume_chat_event_lots(v_order.user_id, v_take);

      update public.point_wallets
         set balance = greatest(0, balance - v_take),
             updated_at = now()
       where user_id = v_order.user_id;

      insert into public.point_transactions (user_id, amount, kind, order_no, memo)
      values (v_order.user_id, -v_take, 'oripa_bonus', v_order.order_no,
              '주문 취소로 선착순 보너스 회수');
    end if;
  end if;

  -- 비워진 구간을, 이미 결제했지만 보너스를 덜 받은 주문에 먼저 산 순서대로 채워 줍니다.
  -- 이 선착순을 켠 시각(started_at) 이후 입금완료된 주문만 대상입니다.
  foreach v_pid in array v_pids
  loop
    select * into v_prog
      from public.oripa_bonus_programs
     where product_id = v_pid
     for update;
    if not found then
      continue;
    end if;

    loop
      v_room := greatest(0, v_prog.total_slots - v_prog.awarded_slots);
      exit when v_room <= 0;

      select o.id,
             o.order_no,
             o.user_id,
             coalesce((select sum(i.qty) from public.order_items i
                        where i.order_id = o.id and i.product_id = v_pid), 0) as qty,
             coalesce((select a.slots from public.oripa_bonus_awards a
                        where a.order_id = o.id and a.product_id = v_pid), 0) as got
        into v_cand
        from public.orders o
       where o.status in ('paid', 'opened', 'preparing', 'shipped')
         and o.user_id is not null
         and coalesce(o.bonus_points_awarded, false)
         and coalesce(o.paid_at, o.created_at) >= v_prog.started_at
         and exists (select 1 from public.order_items i
                      where i.order_id = o.id and i.product_id = v_pid)
         and coalesce((select sum(i.qty) from public.order_items i
                        where i.order_id = o.id and i.product_id = v_pid), 0)
             > coalesce((select a.slots from public.oripa_bonus_awards a
                          where a.order_id = o.id and a.product_id = v_pid), 0)
       order by coalesce(o.paid_at, o.created_at) asc, o.created_at asc, o.id
       limit 1;

      exit when not found;

      v_gap := v_cand.qty - v_cand.got;
      v_add := least(v_gap, v_room);
      exit when v_add <= 0;

      insert into public.oripa_bonus_awards (order_id, product_id, slots, points)
      values (v_cand.id, v_pid, v_add, v_add * v_prog.points_per_slot)
      on conflict (order_id, product_id) do update
        set slots = public.oripa_bonus_awards.slots + excluded.slots,
            points = public.oripa_bonus_awards.points + excluded.points;

      update public.oripa_bonus_programs
         set awarded_slots = awarded_slots + v_add,
             updated_at = now()
       where product_id = v_pid;

      insert into public.point_wallets (user_id, balance, updated_at)
      values (v_cand.user_id, v_add * v_prog.points_per_slot, now())
      on conflict (user_id) do update
        set balance = public.point_wallets.balance + excluded.balance,
            updated_at = now();

      insert into public.point_transactions (user_id, amount, kind, order_no, memo)
      values (v_cand.user_id, v_add * v_prog.points_per_slot, 'oripa_bonus', v_cand.order_no,
              '오리파 선착순 보너스 ' || v_add || '구 (취소분 재배정)');

      update public.orders
         set bonus_points = coalesce(bonus_points, 0) + v_add * v_prog.points_per_slot,
             bonus_slots = coalesce(bonus_slots, 0) + v_add,
             updated_at = now()
       where id = v_cand.id;

      v_prog.awarded_slots := v_prog.awarded_slots + v_add;
    end loop;
  end loop;

  return v_amount;
end;
$function$;


-- 9) 오늘(2026-12-10 KST) 이미 지급된 채팅 이벤트 적립금만 오늘 날짜 묶음으로 채운다.
--    · 그 이전 날짜(2026-12-09 등) 지급분은 절대 건드리지 않는다(소급 회수 없음).
--    · 이미 묶음이 있는 당첨 건은 건너뛴다(다시 실행해도 안전).
--    · 회원 지갑 잔액을 넘는 금액은 묶음 remaining 을 잔액까지만 잡는다.
do $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_start timestamptz := (date_trunc('day', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul';
begin
  insert into public.chat_event_point_lots (user_id, winner_id, amount, remaining, expires_on, created_at)
  select x.user_id,
         x.id,
         x.amount,
         least(x.amount, greatest(0, x.bal - (x.cum - x.amount))),
         v_today,
         x.granted_at
    from (
      select w.id,
             w.user_id,
             greatest(0, w.reward_points) as amount,
             w.granted_at,
             coalesce(pw.balance, 0) as bal,
             sum(greatest(0, w.reward_points)) over (
               partition by w.user_id
               order by w.granted_at, w.id
               rows between unbounded preceding and current row
             ) as cum
        from public.chat_event_winners w
        left join public.point_wallets pw on pw.user_id = w.user_id
       where w.points_granted
         and w.user_id is not null
         and greatest(0, w.reward_points) > 0
         and w.granted_at >= v_start
         and not exists (select 1 from public.chat_event_point_lots l where l.winner_id = w.id)
    ) x;
end;
$$;

-- 10) 매일 15:00 UTC(= 00:00 KST) 자동 만료 (pg_cron) ---------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'chat-event-daily-expire') then
    perform cron.unschedule('chat-event-daily-expire');
  end if;
  perform cron.schedule(
    'chat-event-daily-expire',
    '0 15 * * *',
    'select public.expire_chat_event_points()'
  );
end;
$$;

notify pgrst, 'reload schema';
