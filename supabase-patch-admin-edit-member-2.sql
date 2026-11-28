create or replace function public.admin_update_member_profile(
  p_user_id  uuid,
  p_name     text default null,
  p_nickname text default null,
  p_username text default null,
  p_phone    text default null,
  p_grade    text default null,
  p_pin      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_info      jsonb;
  v_inner     boolean;
  v_mail      text;
  v_old_name  text;
  v_old_nick  text;
  v_old_user  text;
  v_old_phone text;
  v_old_grade text;
  v_new_name  text;
  v_new_nick  text;
  v_new_user  text;
  v_new_phone text;
  v_new_grade text;
  v_new_mail  text;
  v_name_in   text := nullif(btrim(coalesce(p_name, '')), '');
  v_nick_in   text;
  v_user_in   text;
  v_digits    text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_grade_in  text := lower(btrim(coalesce(p_grade, '')));
begin
  perform private.assert_admin(p_pin);
  if p_user_id is null then
    raise exception '수정할 회원을 골라 주세요.' using errcode = '22023';
  end if;

  v_info := private.member_row_info(p_user_id);
  if v_info is null then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  v_mail := coalesce(jsonb_extract_path_text(v_info, 'email'), '');
  v_inner := jsonb_extract_path_text(v_info, 'login_type') = 'id';
  v_old_name := jsonb_extract_path_text(v_info, 'name');
  v_old_nick := nullif(jsonb_extract_path_text(v_info, 'nickname'), '');
  v_old_user := jsonb_extract_path_text(v_info, 'username');
  v_old_phone := nullif(jsonb_extract_path_text(v_info, 'phone'), '');
  v_old_grade := coalesce(jsonb_extract_path_text(v_info, 'member_grade'), 'bronze');

  if v_name_in is not null then
    if char_length(v_name_in) not between 1 and 30 then
      raise exception '이름은 30자까지 입력할 수 있습니다.' using errcode = '22023';
    end if;
    v_new_name := v_name_in;
  else
    v_new_name := v_old_name;
  end if;

  if p_nickname is null then
    v_new_nick := v_old_nick;
  else
    v_nick_in := btrim(coalesce(p_nickname, ''));
    if v_nick_in = '' then
      v_new_nick := null;
    else
      if v_nick_in ~ '\s' then
        raise exception '닉네임에는 공백을 쓸 수 없습니다.' using errcode = '22023';
      end if;
      if char_length(v_nick_in) not between 2 and 12 then
        raise exception '닉네임은 2~12자로 입력해 주세요.' using errcode = '22023';
      end if;
      if private.member_nickname_taken(p_user_id, v_nick_in) then
        raise exception '이미 사용 중인 닉네임입니다.' using errcode = '23505';
      end if;
      v_new_nick := v_nick_in;
    end if;
  end if;

  v_new_user := v_old_user;
  v_new_mail := v_mail;

  if p_username is not null then
    v_user_in := lower(btrim(coalesce(p_username, '')));
    if v_user_in != '' then
      if v_user_in !~ '^[a-z0-9_-]{4,20}$' then
        raise exception '아이디는 영문 소문자·숫자·_·- 4~20자로 입력해 주세요.' using errcode = '22023';
      end if;
      if v_user_in != v_old_user then
        if not v_inner then
          raise exception '카카오·이메일로 로그인하는 계정은 아이디를 바꿀 수 없습니다. 이름·닉네임·번호·등급만 고칠 수 있습니다.' using errcode = '42501';
        end if;
        if private.member_username_taken(p_user_id, v_user_in) then
          raise exception '이미 사용 중인 아이디입니다.' using errcode = '23505';
        end if;
        v_new_mail := v_user_in || '@member.allpoone.local';
      end if;
      v_new_user := v_user_in;
    end if;
  end if;

  v_new_phone := v_old_phone;
  if v_digits != '' and v_digits != coalesce(v_old_phone, '') then
    if v_digits !~ '^01[016789][0-9]{7,8}$' then
      raise exception '휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)' using errcode = '22023';
    end if;
    if exists (select 1 from public.blocked_phones b where b.phone_digits = v_digits) then
      raise exception '차단된 번호입니다. 차단을 먼저 해제해 주세요.' using errcode = '22023';
    end if;
    if private.member_phone_taken(p_user_id, v_digits) then
      raise exception '이미 다른 회원이 쓰는 번호입니다.' using errcode = '22023';
    end if;
    v_new_phone := v_digits;
  end if;

  v_new_grade := v_old_grade;
  if v_grade_in != '' then
    if v_grade_in not in ('bronze', 'silver', 'gold', 'diamond', 'red_diamond') then
      raise exception '회원등급을 다시 골라 주세요.' using errcode = '22023';
    end if;
    v_new_grade := v_grade_in;
  end if;

  insert into public.profiles (id, name, nickname, phone, updated_at)
  values (p_user_id, v_new_name, v_new_nick, v_new_phone, now())
  on conflict (id) do update
     set name       = coalesce(excluded.name, public.profiles.name),
         nickname   = excluded.nickname,
         phone      = coalesce(excluded.phone, public.profiles.phone),
         updated_at = now();

  update public.profiles
     set member_grade = v_new_grade,
         updated_at = now()
   where id = p_user_id
     and member_grade is distinct from v_new_grade;

  update auth.users u
     set email = case when v_new_mail != '' then v_new_mail else u.email end,
         raw_user_meta_data =
           (coalesce(u.raw_user_meta_data, '{}'::jsonb) - 'apo_nickname')
           || jsonb_build_object('name', coalesce(v_new_name, ''))
           || case when v_new_phone is not null then jsonb_build_object('phone', v_new_phone) else '{}'::jsonb end
           || case when v_inner and v_new_user is not null then jsonb_build_object('username', v_new_user) else '{}'::jsonb end
           || case when v_new_nick is not null then jsonb_build_object('apo_nickname', v_new_nick) else '{}'::jsonb end,
         updated_at = now()
   where u.id = p_user_id;

  if v_inner and v_new_mail != '' and v_new_mail != v_mail then
    update auth.identities
       set identity_data = jsonb_set(coalesce(identity_data, '{}'::jsonb), '{email}', to_jsonb(v_new_mail)),
           updated_at = now()
     where user_id = p_user_id
       and provider = 'email';
  end if;

  return jsonb_build_object(
    'user_id', p_user_id,
    'name', coalesce(v_new_name, ''),
    'nickname', coalesce(v_new_nick, ''),
    'username', coalesce(v_new_user, ''),
    'phone', coalesce(v_new_phone, ''),
    'member_grade', v_new_grade,
    'login_type', case when v_inner then 'id' else 'email' end,
    'id_changed', (v_inner and v_new_user != v_old_user)
  );
end;
$$;

revoke all on function public.admin_update_member_profile(uuid, text, text, text, text, text, text) from public;

grant execute on function public.admin_update_member_profile(uuid, text, text, text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
