-- 2026-11-30 페이앱(PayApp) 카드결제 1단계: orders/설정 컬럼 추가
alter table public.orders add column if not exists payment_method text not null default 'bank';
alter table public.orders add column if not exists payapp_mul_no bigint;
alter table public.orders add column if not exists payapp_pay_type integer;
alter table public.orders add column if not exists payapp_csturl text;
alter table public.orders add column if not exists card_paid_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_payment_method_chk') then
    alter table public.orders add constraint orders_payment_method_chk
      check (payment_method in ('bank', 'card'));
  end if;
end $$;

create unique index if not exists orders_payapp_mul_no_uidx
  on public.orders (payapp_mul_no) where payapp_mul_no is not null;

alter table private.shop_settings add column if not exists order_confirm_secret text;

alter table public.shop_public_settings add column if not exists card_pay_enabled boolean not null default false;
grant select (card_pay_enabled) on public.shop_public_settings to anon, authenticated;
