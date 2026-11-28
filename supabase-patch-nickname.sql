alter table public.profiles add column if not exists nickname text;

create unique index if not exists profiles_nickname_uniq
  on public.profiles (lower(btrim(nickname)))
  where nickname is not null;

create or replace function public.check_nickname_available(p_nickname text)
returns boolean language plpgsql stable security definer
set search_path = public, auth, pg_temp as $$
declare v_nick text := btrim(coalesce(p_nickname, ''));
begin
  if v_nick = '' then return false; end if;
  if v_nick ~ '\s' then return false; end if;
  if char_length(v_nick) not between 2 and 12 then return false; end if;
  if exists (
       select 1 from public.profiles p
        where p.id != auth.uid()
          and lower(btrim(coalesce(p.nickname, ''))) = lower(v_nick)
     ) then
    return false;
  end if;
  if exists (
       select 1 from auth.users u
        where u.id != auth.uid()
          and lower(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), ''))) = lower(v_nick)
     ) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.my_profile()
returns jsonb language plpgsql stable security definer
set search_path = public, auth, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_phone text;
  v_nick text;
  v_reason text;
begin
  if v_uid is null then
    return jsonb_build_object('user_id', null, 'name', '', 'phone', '', 'nickname', '',
      'needs_phone', true, 'blocked', false, 'block_reason', '');
  end if;
  v_reason := private.identity_blocked_reason(v_uid);
  select nullif(btrim(coalesce(p.name, '')), ''),
         nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
         nullif(btrim(coalesce(p.nickname, '')), '')
    into v_name, v_phone, v_nick
    from public.profiles p where p.id = v_uid;
  if v_phone is null then
    select nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'name'), '')), ''),
           nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')
      into v_name, v_phone
      from auth.users u where u.id = v_uid;
  end if;
  if v_nick is null then
    select nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')
      into v_nick from auth.users u where u.id = v_uid;
  end if;
  return jsonb_build_object(
    'user_id', v_uid, 'name', coalesce(v_name, ''), 'phone', coalesce(v_phone, ''),
    'nickname', coalesce(v_nick, ''), 'needs_phone', v_phone is null,
    'blocked', v_reason is not null, 'block_reason', coalesce(v_reason, ''));
end;
$$;

drop function if exists public.update_my_profile(text, text);

create or replace function public.update_my_profile(
  p_name text default null,
  p_phone text default null,
  p_nickname text default null
)
returns jsonb language plpgsql security definer
set search_path = public, auth, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_digits text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_reason text;
  v_cur text;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_cur_name text;
  v_nick text := nullif(btrim(coalesce(p_nickname, '')), '');
begin
  if v_uid is null then
    raise exception '로그인 후 이용해 주세요.' using errcode = '42501';
  end if;
  v_reason := private.identity_blocked_reason(v_uid);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = '42501';
  end if;
  select nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
         nullif(btrim(coalesce(p.name, '')), '')
    into v_cur, v_cur_name
    from public.profiles p where p.id = v_uid;

  if v_digits != '' then
    if v_cur is not null and v_cur != v_digits then
      raise exception '휴대폰 번호는 직접 바꿀 수 없습니다. 오픈톡으로 문의해 주세요.' using errcode = '42501';
    end if;
    if v_digits !~ '^01[016789][0-9]{7,8}$' then
      raise exception '휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)' using errcode = '22023';
    end if;
    if exists (select 1 from public.blocked_phones b where b.phone_digits = v_digits) then
      raise exception '이용이 제한된 휴대폰 번호입니다. 오픈톡으로 문의해 주세요.' using errcode = '42501';
    end if;
    if exists (
         select 1 from auth.users u
          where u.id != v_uid
            and regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g') = v_digits
       )
       or exists (
         select 1 from public.profiles p
          where p.id != v_uid
            and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits
       ) then
      raise exception '이미 가입된 휴대폰 번호입니다.' using errcode = '22023';
    end if;
  end if;

  if v_nick is not null then
    if v_nick ~ '\s' then
      raise exception '닉네임에는 공백을 쓸 수 없습니다.' using errcode = '22023';
    end if;
    if char_length(v_nick) not between 2 and 12 then
      raise exception '닉네임은 2~12자로 입력해 주세요.' using errcode = '22023';
    end if;
    if exists (
         select 1 from public.profiles p
          where p.id != v_uid
            and lower(btrim(coalesce(p.nickname, ''))) = lower(v_nick)
       ) then
      raise exception '이미 사용 중인 닉네임입니다.' using errcode = '23505';
    end if;
  end if;

  insert into public.profiles (id, name, phone, nickname, updated_at)
  values (v_uid, coalesce(v_name, v_cur_name), nullif(v_digits, ''), v_nick, now())
  on conflict (id) do update
     set name = coalesce(v_name, public.profiles.name),
         phone = coalesce(nullif(v_digits, ''), public.profiles.phone),
         nickname = coalesce(v_nick, public.profiles.nickname),
         updated_at = now();

  update auth.users
     set raw_user_meta_data =
           coalesce(raw_user_meta_data, '{}'::jsonb)
           || jsonb_build_object('name', coalesce(v_name, v_cur_name, ''))
           || case when v_digits != '' then jsonb_build_object('phone', v_digits) else '{}'::jsonb end
           || case when v_nick is not null then jsonb_build_object('apo_nickname', v_nick) else '{}'::jsonb end,
         updated_at = now()
   where id = v_uid;

  return public.my_profile();
end;
$$;

create or replace function private.trg_ensure_profile()
returns trigger language plpgsql security definer
set search_path = public, auth, pg_temp as $$
begin
  insert into public.profiles (id, name, phone, nickname)
  values (
    new.id,
    nullif(btrim(coalesce(jsonb_extract_path_text(new.raw_user_meta_data, 'name'), '')), ''),
    nullif(regexp_replace(coalesce(jsonb_extract_path_text(new.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), ''),
    nullif(btrim(coalesce(jsonb_extract_path_text(new.raw_user_meta_data, 'apo_nickname'), '')), '')
  )
  on conflict (id) do nothing;
  return new;
exception when unique_violation then
  insert into public.profiles (id, name, phone)
  values (
    new.id,
    nullif(btrim(coalesce(jsonb_extract_path_text(new.raw_user_meta_data, 'name'), '')), ''),
    nullif(regexp_replace(coalesce(jsonb_extract_path_text(new.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create or replace function public.admin_list_member_points(
  p_query text default null,
  p_limit integer default 100,
  p_pin text default null
)
returns jsonb language plpgsql stable security definer
set search_path = public, auth, pg_temp as $$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_list jsonb;
begin
  perform private.assert_admin(p_pin);
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', x.id, 'username', x.username, 'name', x.name, 'nickname', x.nickname,
           'phone', x.phone, 'balance', x.balance, 'joined_at', x.created_at,
           'member_grade', x.member_grade, 'card_point_rate', x.card_point_rate
         ) order by x.created_at desc), '[]'::jsonb)
    into v_list
    from (
      select u.id,
             coalesce(nullif(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), ''),
                      split_part(coalesce(u.email, ''), '@', 1)) as username,
             coalesce(nullif(btrim(coalesce(p.name, '')), ''),
                      jsonb_extract_path_text(u.raw_user_meta_data, 'name')) as name,
             coalesce(nullif(btrim(coalesce(p.nickname, '')), ''),
                      nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')) as nickname,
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
          or coalesce(p.nickname, '') ilike '%' || v_q || '%'
          or (length(v_digits) not between 0 and 2
              and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
          or regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') = v_digits
       order by u.created_at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
    ) x;
  return coalesce(v_list, '[]'::jsonb);
end;
$$;

update public.profiles p
   set nickname = btrim(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'))
  from auth.users u
 where u.id = p.id
   and p.nickname is null
   and btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')) != ''
   and (select count(*) from auth.users x
         where lower(btrim(coalesce(jsonb_extract_path_text(x.raw_user_meta_data, 'apo_nickname'), '')))
             = lower(btrim(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname')))) = 1
   and not exists (
         select 1 from public.profiles q
          where q.id != p.id
            and lower(btrim(coalesce(q.nickname, '')))
              = lower(btrim(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname')))
       );

revoke all on function public.check_nickname_available(text) from public;
revoke all on function public.update_my_profile(text, text, text) from public;
revoke all on function public.update_my_profile(text, text, text) from anon;
revoke all on function public.my_profile() from public;
revoke all on function public.my_profile() from anon;

grant execute on function public.check_nickname_available(text) to anon, authenticated;
grant execute on function public.update_my_profile(text, text, text) to authenticated;
grant execute on function public.my_profile() to authenticated;

notify pgrst, 'reload schema';
