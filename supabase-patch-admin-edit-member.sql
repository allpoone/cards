alter table public.profiles add column if not exists nickname text;
alter table public.profiles add column if not exists member_grade text not null default 'bronze';

create or replace function private.member_row_info(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, auth
as $$
  select jsonb_build_object(
    'user_id', u.id,
    'email', coalesce(u.email, ''),
    'login_type', case when coalesce(u.email, '') ilike '%@member.allpoone.local' then 'id' else 'email' end,
    'name', coalesce(
      nullif(btrim(coalesce(pr.name, '')), ''),
      nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'name'), '')), ''), ''),
    'nickname', coalesce(
      nullif(btrim(coalesce(pr.nickname, '')), ''),
      nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), ''), ''),
    'username', coalesce(
      nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'username'), '')), ''),
      split_part(coalesce(u.email, ''), '@', 1), ''),
    'phone', coalesce(
      nullif(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), ''),
      nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), ''), ''),
    'member_grade', coalesce(pr.member_grade, 'bronze')
  )
  from auth.users u
  left join public.profiles pr on pr.id = u.id
  where u.id = p_user_id;
$$;

create or replace function private.member_nickname_taken(p_user_id uuid, p_nick text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
           select 1 from public.profiles q
            where q.id != p_user_id
              and lower(btrim(coalesce(q.nickname, ''))) = lower(btrim(p_nick))
         )
      or exists (
           select 1 from auth.users x
            where x.id != p_user_id
              and lower(btrim(coalesce(jsonb_extract_path_text(x.raw_user_meta_data, 'apo_nickname'), ''))) = lower(btrim(p_nick))
         );
$$;

create or replace function private.member_username_taken(p_user_id uuid, p_user text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
           select 1 from auth.users x
            where x.id != p_user_id
              and lower(coalesce(x.email, '')) = lower(btrim(p_user)) || '@member.allpoone.local'
         )
      or exists (
           select 1 from auth.users x
            where x.id != p_user_id
              and lower(btrim(coalesce(jsonb_extract_path_text(x.raw_user_meta_data, 'username'), ''))) = lower(btrim(p_user))
         );
$$;

create or replace function private.member_phone_taken(p_user_id uuid, p_digits text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
           select 1 from public.profiles q
            where q.id != p_user_id
              and regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') = p_digits
         )
      or exists (
           select 1 from auth.users x
            where x.id != p_user_id
              and regexp_replace(coalesce(jsonb_extract_path_text(x.raw_user_meta_data, 'phone'), ''), '\D', '', 'g') = p_digits
         );
$$;

create or replace function public.admin_member_edit_info(
  p_user_id uuid,
  p_pin text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_out jsonb;
begin
  perform private.assert_admin(p_pin);
  if p_user_id is null then
    raise exception '수정할 회원을 골라 주세요.' using errcode = '22023';
  end if;
  v_out := private.member_row_info(p_user_id);
  if v_out is null then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;
  return v_out;
end;
$$;

revoke all on function private.member_row_info(uuid) from public;
revoke all on function private.member_nickname_taken(uuid, text) from public;
revoke all on function private.member_username_taken(uuid, text) from public;
revoke all on function private.member_phone_taken(uuid, text) from public;
revoke all on function public.admin_member_edit_info(uuid, text) from public;

grant execute on function public.admin_member_edit_info(uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
