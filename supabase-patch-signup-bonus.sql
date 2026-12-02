-- ALL PO ONE · 신규 회원가입 축하 적립금 5,000P (2026-11-30)
-- 가입(이메일 회원가입 · 카카오 첫 로그인)으로 auth.users 행이 생기면 자동으로 적립합니다.
--  · point_wallets 5,000P + point_transactions(kind = 'signup') 1건
--  · 같은 회원에게 두 번 지급하지 않습니다(signup 기록이 있으면 건너뜀)
--  · 이미 가입한 회원(트리거 설치 전 가입자)에게는 소급 지급하지 않습니다.
--  · 금액은 public.shop_public_settings.signup_bonus 로 바꿀 수 있습니다(기본 5,000).

-- 1) 적립금 내역 종류에 'signup' 추가
alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions
  add constraint point_transactions_kind_check
  check (kind = any (array['earn'::text, 'use'::text, 'refund'::text, 'admin'::text, 'shipping_refund'::text, 'signup'::text]));

-- 2) 설정값(가입 축하 적립금)
alter table public.shop_public_settings
  add column if not exists signup_bonus integer not null default 5000;

update public.shop_public_settings set signup_bonus = 5000 where id = 1 and (signup_bonus is null or signup_bonus = 0);

-- 3) 가입 축하 적립금 지급 (중복 방지)
create or replace function private.trg_signup_bonus()
returns trigger
language plpgsql
security definer
set search_path to 'private', 'public', 'auth', 'pg_temp'
as $function$
declare
  v_amount int := 5000;
begin
  select coalesce(signup_bonus, 5000) into v_amount
  from public.shop_public_settings
  where id = 1;

  if v_amount is null or v_amount <= 0 then
    return new;
  end if;

  -- 이미 지급했으면 건너뜁니다.
  if exists (
    select 1 from public.point_transactions
    where user_id = new.id and kind = 'signup'
  ) then
    return new;
  end if;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (new.id, v_amount, now())
  on conflict (user_id) do update
    set balance = public.point_wallets.balance + excluded.balance,
        updated_at = now();

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (new.id, v_amount, 'signup', null, '가입 축하 적립금');

  return new;
end;
$function$;

drop trigger if exists signup_bonus on auth.users;
create trigger signup_bonus
  after insert on auth.users
  for each row execute function private.trg_signup_bonus();

-- 확인용
-- select user_id, kind, amount, memo from public.point_transactions where kind = 'signup';
