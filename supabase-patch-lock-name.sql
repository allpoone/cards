-- ALL PO ONE — 회원은 이름을 직접 바꿀 수 없게 잠급니다 (오픈톡 문의)
-- supabase-patch-nickname.sql 의 public.update_my_profile 을 대체합니다.
-- 이름·휴대폰은 한 번 등록하면 본인이 못 바꾸고, 닉네임·비밀번호만 바꿀 수 있습니다.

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

  -- 이름: 처음 등록할 때만 받고, 이미 있으면 바꿀 수 없습니다.
  if v_name is not null and v_cur_name is not null and v_name != v_cur_name then
    raise exception '이름은 직접 바꿀 수 없습니다. 오픈톡으로 문의해 주세요.' using errcode = '42501';
  end if;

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
  values (v_uid, coalesce(v_cur_name, v_name), nullif(v_digits, ''), v_nick, now())
  on conflict (id) do update
     set name = coalesce(profiles.name, excluded.name),
         phone = coalesce(nullif(v_digits, ''), profiles.phone),
         nickname = coalesce(v_nick, profiles.nickname),
         updated_at = now();

  update auth.users
     set raw_user_meta_data =
           coalesce(raw_user_meta_data, '{}'::jsonb)
           || jsonb_build_object('name', coalesce(v_cur_name, v_name, ''))
           || case when v_digits != '' then jsonb_build_object('phone', v_digits) else '{}'::jsonb end
           || case when v_nick is not null then jsonb_build_object('apo_nickname', v_nick) else '{}'::jsonb end,
         updated_at = now()
   where id = v_uid;

  return public.my_profile();
end;
$$;

revoke all on function public.update_my_profile(text, text, text) from public;
revoke all on function public.update_my_profile(text, text, text) from anon;
grant execute on function public.update_my_profile(text, text, text) to authenticated;

notify pgrst, 'reload schema';
