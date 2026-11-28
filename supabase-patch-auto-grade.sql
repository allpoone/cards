alter table public.profiles add column if not exists member_grade text not null default 'bronze';

alter table public.shop_public_settings add column if not exists grade_thresholds jsonb not null
  default '{"bronze":0,"silver":0,"gold":0,"diamond":0,"red_diamond":0}'::jsonb;

create or replace function private.grade_rank(p_grade text)
returns integer
language sql
immutable
as $$
  select case lower(btrim(coalesce(p_grade, '')))
           when 'silver' then 1
           when 'gold' then 2
           when 'diamond' then 3
           when 'red_diamond' then 4
           else 0
         end;
$$;

create or replace function private.member_paid_total(p_user_id uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(sum(o.total_amount), 0)::bigint
    from public.orders o
   where o.user_id = p_user_id
     and o.status in ('paid', 'shipped');
$$;

create or replace function private.member_auto_grade(p_total bigint)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_th   jsonb;
  v_keys text[] := array['silver', 'gold', 'diamond', 'red_diamond'];
  v_key  text;
  v_val  text;
  v_num  bigint;
  v_out  text := 'bronze';
  v_sum  bigint := coalesce(p_total, 0);
begin
  select s.grade_thresholds into v_th from public.shop_public_settings s where s.id = 1;
  if v_th is null then
    return 'bronze';
  end if;
  foreach v_key in array v_keys loop
    v_val := btrim(coalesce(jsonb_extract_path_text(v_th, v_key), ''));
    continue when v_val !~ '^[0-9]+$';
    v_num := v_val::bigint;
    continue when v_num = 0;
    if greatest(v_sum, v_num) = v_sum then
      v_out := v_key;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function private.sync_member_grade(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cur  text;
  v_next text;
begin
  if p_user_id is null then
    return null;
  end if;

  select coalesce(pr.member_grade, 'bronze') into v_cur
    from public.profiles pr
   where pr.id = p_user_id;
  if not found then
    return null;
  end if;

  v_next := private.member_auto_grade(private.member_paid_total(p_user_id));

  if greatest(private.grade_rank(v_next), private.grade_rank(v_cur)) = private.grade_rank(v_next)
     and private.grade_rank(v_next) != private.grade_rank(v_cur) then
    update public.profiles
       set member_grade = v_next,
           updated_at = now()
     where id = p_user_id;
    return v_next;
  end if;

  return v_cur;
end;
$$;

create or replace function private.resync_all_member_grades()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_n  integer := 0;
begin
  for v_id in select pr.id from public.profiles pr loop
    if private.sync_member_grade(v_id) is not null then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

create or replace function private.trg_orders_auto_grade()
returns trigger
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
begin
  if new.user_id is not null and new.status in ('paid', 'shipped') then
    perform private.sync_member_grade(new.user_id);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_auto_grade on public.orders;
create trigger orders_auto_grade
after insert or update of status on public.orders
for each row execute function private.trg_orders_auto_grade();

create or replace function public.admin_set_grade_settings(
  p_rates      jsonb,
  p_thresholds jsonb default null,
  p_pin        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_keys  text[] := array['bronze', 'silver', 'gold', 'diamond', 'red_diamond'];
  v_key   text;
  v_num   numeric;
  v_txt   text;
  v_rates jsonb := '{}'::jsonb;
  v_th    jsonb := '{}'::jsonb;
begin
  perform private.assert_admin(p_pin);

  foreach v_key in array v_keys loop
    v_txt := btrim(coalesce(jsonb_extract_path_text(p_rates, v_key), ''));
    if v_txt !~ '^[0-9]+(\.[0-9]+)?$' then
      raise exception '등급별 적립률 5개를 0 ~ 50 사이 숫자로 입력해 주세요.' using errcode = '22023';
    end if;
    v_num := round(v_txt::numeric, 2);
    if v_num not between 0 and 50 then
      raise exception '등급별 적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
    end if;
    v_rates := v_rates || jsonb_build_object(v_key, v_num);
  end loop;

  foreach v_key in array v_keys loop
    if v_key = 'bronze' then
      v_th := v_th || jsonb_build_object('bronze', 0);
      continue;
    end if;
    v_txt := regexp_replace(coalesce(jsonb_extract_path_text(p_thresholds, v_key), ''), '\D', '', 'g');
    if v_txt = '' then
      v_num := 0;
    else
      v_num := v_txt::numeric;
    end if;
    if v_num not between 0 and 1000000000 then
      raise exception '자동등업 기준 금액은 0원 ~ 10억원 사이로 입력해 주세요.' using errcode = '22023';
    end if;
    v_th := v_th || jsonb_build_object(v_key, trunc(v_num)::bigint);
  end loop;

  insert into public.shop_public_settings (id, card_grade_rates, grade_thresholds, updated_at)
  values (1, v_rates, v_th, now())
  on conflict (id) do update
     set card_grade_rates = excluded.card_grade_rates,
         grade_thresholds = excluded.grade_thresholds,
         updated_at = now();

  perform private.resync_all_member_grades();

  return jsonb_build_object('card_grade_rates', v_rates, 'grade_thresholds', v_th);
end;
$$;

revoke all on function private.grade_rank(text) from public;
revoke all on function private.member_paid_total(uuid) from public;
revoke all on function private.member_auto_grade(bigint) from public;
revoke all on function private.sync_member_grade(uuid) from public;
revoke all on function private.resync_all_member_grades() from public;
revoke all on function private.trg_orders_auto_grade() from public;
revoke all on function public.admin_set_grade_settings(jsonb, jsonb, text) from public;

grant execute on function public.admin_set_grade_settings(jsonb, jsonb, text) to anon, authenticated;

notify pgrst, 'reload schema';
