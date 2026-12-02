alter table public.profiles add column if not exists member_grade text not null default 'bronze';
alter table public.profiles drop constraint if exists profiles_member_grade_check;
alter table public.profiles add constraint profiles_member_grade_check
  check (member_grade in ('bronze','silver','gold','diamond','red_diamond'));

alter table public.profiles add column if not exists card_point_rate numeric(5,2);
alter table public.profiles drop constraint if exists profiles_member_card_rate_check;
alter table public.profiles add constraint profiles_member_card_rate_check
  check (card_point_rate is null or card_point_rate between 0 and 50);

alter table public.shop_public_settings add column if not exists card_grade_rates jsonb not null
  default '{"bronze":0.5,"silver":1,"gold":1.5,"diamond":2,"red_diamond":3}'::jsonb;

create or replace function public.admin_set_card_grade_rates(
  p_rates jsonb,
  p_pin   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_txt text;
  v_rate numeric(5,2);
  v_out jsonb := '{}'::jsonb;
  v_n integer := 0;
begin
  perform private.assert_admin(p_pin);
  if p_rates is null or jsonb_typeof(p_rates) != 'object' then
    raise exception '등급별 적립률을 입력해 주세요.' using errcode = '22023';
  end if;
  for v_key, v_txt in select key, value from jsonb_each_text(p_rates) loop
    if v_key not in ('bronze','silver','gold','diamond','red_diamond') then
      raise exception '알 수 없는 회원등급입니다: %', v_key using errcode = '22023';
    end if;
    if v_txt is null or v_txt !~ '^[0-9]+(\.[0-9]+)?$' then
      raise exception '적립률은 0 ~ 50 사이 숫자로 입력해 주세요.' using errcode = '22023';
    end if;
    v_rate := round(v_txt::numeric, 2);
    if v_rate not between 0 and 50 then
      raise exception '적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_rate);
    v_n := v_n + 1;
  end loop;
  if v_n != 5 then
    raise exception '등급별 적립률 5개를 모두 입력해 주세요.' using errcode = '22023';
  end if;
  insert into public.shop_public_settings (id, card_grade_rates, updated_at)
  values (1, v_out, now())
  on conflict (id) do update
     set card_grade_rates = excluded.card_grade_rates, updated_at = now();
  return jsonb_build_object('card_grade_rates', v_out, 'updated_at', now());
end;
$$;

create or replace function public.admin_set_member_grade(
  p_user_id uuid,
  p_grade text,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_grade text := nullif(btrim(coalesce(p_grade, '')), '');
  v_rate numeric;
begin
  perform private.assert_admin(p_pin);
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;
  if v_grade is null or v_grade not in ('bronze','silver','gold','diamond','red_diamond') then
    raise exception '회원등급을 골라 주세요.' using errcode = '22023';
  end if;
  insert into public.profiles (id, member_grade, updated_at)
  values (p_user_id, v_grade, now())
  on conflict (id) do update
     set member_grade = excluded.member_grade, updated_at = now();
  select p.card_point_rate into v_rate from public.profiles p where p.id = p_user_id;
  return jsonb_build_object('user_id', p_user_id, 'member_grade', v_grade, 'card_point_rate', v_rate);
end;
$$;

create or replace function public.admin_set_member_card_rate(
  p_user_id uuid,
  p_rate numeric default null,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_rate numeric(5,2);
begin
  perform private.assert_admin(p_pin);
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;
  if p_rate is null then
    v_rate := null;
  else
    if p_rate not between 0 and 50 then
      raise exception '적립률은 0 ~ 50 사이로 입력해 주세요.' using errcode = '22023';
    end if;
    v_rate := round(p_rate::numeric, 2);
  end if;
  insert into public.profiles (id, card_point_rate, updated_at)
  values (p_user_id, v_rate, now())
  on conflict (id) do update
     set card_point_rate = excluded.card_point_rate, updated_at = now();
  return jsonb_build_object('user_id', p_user_id, 'card_point_rate', v_rate);
end;
$$;

create or replace function public.admin_list_member_points(
  p_query text default null,
  p_limit integer default 100,
  p_pin text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_list jsonb;
begin
  perform private.assert_admin(p_pin);
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', x.id,
           'username', x.username,
           'name', x.name,
           'phone', x.phone,
           'balance', x.balance,
           'joined_at', x.created_at,
           'member_grade', x.member_grade,
           'card_point_rate', x.card_point_rate
         ) order by x.created_at desc), '[]'::jsonb)
    into v_list
    from (
      select u.id,
             coalesce(
               nullif(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), ''),
               split_part(coalesce(u.email, ''), '@', 1)
             ) as username,
             coalesce(nullif(btrim(coalesce(p.name, '')), ''),
                      jsonb_extract_path_text(u.raw_user_meta_data, 'name')) as name,
             coalesce(nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
                      nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')) as phone,
             coalesce(w.balance, 0) as balance,
             u.created_at,
             coalesce(p.member_grade, 'bronze') as member_grade,
             p.card_point_rate as card_point_rate
        from auth.users u
        left join public.profiles p on p.id = u.id
        left join public.point_wallets w on w.user_id = u.id
       where v_q is null
          or coalesce(u.email, '') ilike '%' || v_q || '%'
          or coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), '') ilike '%' || v_q || '%'
          or coalesce(p.name, '') ilike '%' || v_q || '%'
          or (length(v_digits) not between 0 and 2
              and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
          or regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits
       order by u.created_at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
    ) x;
  return coalesce(v_list, '[]'::jsonb);
end;
$$;

revoke all on function public.admin_set_card_grade_rates(jsonb, text) from public;
revoke all on function public.admin_set_member_grade(uuid, text, text) from public;
revoke all on function public.admin_set_member_card_rate(uuid, numeric, text) from public;

grant execute on function public.admin_set_card_grade_rates(jsonb, text) to anon, authenticated;
grant execute on function public.admin_set_member_grade(uuid, text, text) to anon, authenticated;
grant execute on function public.admin_set_member_card_rate(uuid, numeric, text) to anon, authenticated;

notify pgrst, 'reload schema';
