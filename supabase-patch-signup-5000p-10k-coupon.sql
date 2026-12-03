-- ALL PO ONE · 회원가입 즉시 5,000P + 첫 주문 10만원 이상 1만원 할인 쿠폰 (2026-12-04)
--
-- 사장님 요청: "회원가입하면 5천포 즉시 지급에 첫주문 10만원이상 할인 만원 쿠폰 줘"
--
-- 정책
--  · 회원가입(일반 가입 · 카카오 첫 로그인)으로 auth.users 행이 생기면 즉시 5,000P 적립.
--    - point_wallets +5,000 / point_transactions(kind = 'signup') 1건
--    - 같은 회원에게 두 번 지급하지 않습니다(signup 내역이 있으면 건너뜀).
--    - 이미 가입한 회원에게 소급 지급하지 않습니다.
--    - 금액은 public.shop_public_settings.signup_bonus 로 바꿀 수 있습니다.
--  · 첫 주문 쿠폰은 `첫주문 할인 (10만원 이상 1만원 할인)` 1장.
--    - 최소 주문 금액 100,000원은 **적립금·쿠폰을 빼기 전 상품 합계(subtotal)** 기준입니다.
--      (public.place_order / public.my_coupons 가 넘기는 값이 이미 차감 전 subtotal 입니다.)
--    - 따라서 상품 합계 100,000원이면 5,000P + 10,000원 쿠폰을 함께 써서 85,000원 결제가 됩니다.
--  · 첫 주문을 쿠폰 없이 마치면 다음 주문용 5,000원 할인 쿠폰 정책은 그대로 둡니다.
--
-- 여러 번 실행해도 안전합니다.

begin;

-- ── 1) 공개 설정값 ────────────────────────────────────────────
update public.shop_public_settings
   set signup_bonus         = 5000,
       coupon_enabled       = true,
       coupon_discount      = 10000,
       coupon_min_subtotal  = 100000,
       updated_at           = now()
 where id = 1;

-- ── 2) 가입 축하 적립금 5,000P 지급 트리거 (중복 방지) ─────────
create or replace function private.trg_signup_bonus()
returns trigger
language plpgsql
security definer
set search_path = private, public, auth, pg_temp
as $$
declare
  v_amount int := 0;
begin
  select coalesce(signup_bonus, 0) into v_amount
    from public.shop_public_settings
   where id = 1;

  if coalesce(v_amount, 0) <= 0 then
    return new;
  end if;

  -- 이미 지급한 회원이면 건너뜁니다.
  if exists (
    select 1 from public.point_transactions
     where user_id = new.id and kind = 'signup'
  ) then
    return new;
  end if;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (new.id, v_amount, now())
  on conflict (user_id) do update
    set balance    = public.point_wallets.balance + excluded.balance,
        updated_at = now();

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (new.id, v_amount, 'signup', null, '가입 축하 적립금');

  return new;
exception when others then
  -- 가입 자체를 막지 않습니다.
  return new;
end;
$$;

drop trigger if exists signup_bonus on auth.users;
create trigger signup_bonus
  after insert on auth.users
  for each row execute function private.trg_signup_bonus();

-- ── 3) 첫 주문 쿠폰 발급 — 제목도 설정값을 따라가게 ────────────
create or replace function private.issue_member_coupons(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_on    boolean := false;
  v_disc  integer := 0;
  v_min   integer := 0;
  v_title text := '';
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

  -- 아직 첫 주문(결제 완료·발송)을 마치지 않은 회원에게만
  if exists (
    select 1 from public.orders o
     where o.user_id = p_user_id
       and o.status in ('paid', 'opened', 'preparing', 'shipped')
  ) then
    return;
  end if;

  -- 쿠폰 선택칸에는 제목 뒤에 "— 100,000원 이상 주문 시"가 자동으로 붙으므로 제목은 짧게 둡니다.
  v_title := format('첫주문 %s원 할인 쿠폰', to_char(v_disc, 'FM999,999,999'));

  insert into public.user_coupons (user_id, kind, title, discount_amount, min_subtotal)
  values (
    p_user_id,
    'first_order_10000',
    v_title,
    v_disc,
    greatest(0, coalesce(v_min, 0))
  )
  on conflict (user_id, kind) do nothing;
end;
$$;

-- ── 4) 아직 안 쓴 첫 주문 쿠폰은 새 기준(10만원)으로 맞춥니다 ──
update public.user_coupons
   set min_subtotal    = 100000,
       title           = '첫주문 10,000원 할인 쿠폰',
       discount_amount = 10000
 where kind = 'first_order_10000'
   and status = 'available';

commit;

-- 확인용
-- select signup_bonus, coupon_enabled, coupon_discount, coupon_min_subtotal from public.shop_public_settings;
-- select kind, title, discount_amount, min_subtotal, status from public.user_coupons order by issued_at desc limit 20;
