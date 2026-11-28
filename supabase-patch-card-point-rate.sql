alter table public.shop_public_settings
  add column if not exists card_point_rate numeric(5,2) not null default 1.00;

alter table public.shop_public_settings
  drop constraint if exists shop_public_settings_card_point_rate_check;
alter table public.shop_public_settings
  add constraint shop_public_settings_card_point_rate_check
  check (card_point_rate between 0 and 50);

comment on column public.shop_public_settings.card_point_rate is
  '카드결제(PG) 주문에 적용하는 기본 적립률(%). 기본 1%.';

create or replace function public.admin_set_card_point_rate(
  p_rate numeric,
  p_pin  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rate numeric(5,2);
begin
  perform private.assert_admin(p_pin);

  if p_rate is null or p_rate not between 0 and 50 then
    raise exception '카드결제 적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
  end if;

  v_rate := round(p_rate::numeric, 2);

  insert into public.shop_public_settings (id, card_point_rate, updated_at)
  values (1, v_rate, now())
  on conflict (id) do update
     set card_point_rate = excluded.card_point_rate,
         updated_at = now();

  return jsonb_build_object('card_point_rate', v_rate, 'updated_at', now());
end;
$$;

revoke all on function public.admin_set_card_point_rate(numeric, text) from public;
grant execute on function public.admin_set_card_point_rate(numeric, text) to anon, authenticated;

select
  (select point_rate from public.shop_public_settings where id = 1) as "계좌입금적립률",
  (select card_point_rate from public.shop_public_settings where id = 1) as "카드결제적립률";

notify pgrst, 'reload schema';
