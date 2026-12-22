-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 🔔 구독 인증 포인트 지급 (계정당 1회) (2026-12-22)
--   1) public.sub_grant_config               구독 인증 기본 포인트 (한 줄, 기본 3000)
--   2) public.point_transactions 부분 UNIQUE  kind='admin' · memo='유튜브 구독 인증' · amount>0 → 계정당 1건
--   3) public.admin_get_subscription_grant_points()       기본 포인트 읽기
--   4) public.admin_save_subscription_grant_points(int)   기본 포인트 저장 (1 ~ 1,000,000)
--   5) public.admin_list_subscription_grants()            지급 완료 회원 목록 (최근 200건)
--   6) public.admin_grant_subscription_points(uuid,int)   적립금 지급 (지갑 + 내역 원자적, 중복이면 예외)
--   여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- 1) 구독 인증 기본 포인트 설정 (한 줄)
create table if not exists public.sub_grant_config (
  id         smallint primary key default 1 check (id = 1),
  points     integer  not null default 3000 check (points between 1 and 1000000),
  updated_at timestamptz not null default now()
);
alter table public.sub_grant_config enable row level security;
insert into public.sub_grant_config (id, points) values (1, 3000)
on conflict (id) do nothing;
revoke all on public.sub_grant_config from anon, authenticated;

-- 2) 계정당 1회 — DB 단 중복 차단 (부분 UNIQUE)
create unique index if not exists point_transactions_sub_grant_once
  on public.point_transactions (user_id)
  where (kind = 'admin' and memo = '유튜브 구독 인증' and amount > 0);

-- 3) 기본 포인트 읽기
create or replace function public.admin_get_subscription_grant_points(p_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v public.sub_grant_config;
begin
  perform private.assert_admin(p_pin);

  select * into v from public.sub_grant_config where id = 1;
  if v.id is null then
    insert into public.sub_grant_config (id, points) values (1, 3000)
    on conflict (id) do nothing;
    select * into v from public.sub_grant_config where id = 1;
  end if;

  return jsonb_build_object('ok', true, 'points', v.points, 'updated_at', v.updated_at);
end;
$function$;

-- 4) 기본 포인트 저장
create or replace function public.admin_save_subscription_grant_points(p_points integer, p_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v     int := p_points;
  v_row public.sub_grant_config;
begin
  perform private.assert_admin(p_pin);

  if v is null or v < 1 or v > 1000000 then
    raise exception '구독 인증 포인트는 1 ~ 1,000,000 사이의 정수로 입력해 주세요.' using errcode = '22023';
  end if;

  insert into public.sub_grant_config (id, points, updated_at)
  values (1, v, now())
  on conflict (id) do update
     set points = excluded.points,
         updated_at = now()
  returning * into v_row;

  return jsonb_build_object('ok', true, 'points', v_row.points, 'updated_at', v_row.updated_at);
end;
$function$;

-- 5) 지급 완료 회원 목록 (최근 순)
create or replace function public.admin_list_subscription_grants(p_pin text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'auth', 'private', 'pg_temp'
as $function$
declare
  v_list jsonb;
begin
  perform private.assert_admin(p_pin);

  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id',    x.user_id,
           'name',       x.name,
           'username',   x.username,
           'nickname',   x.nickname,
           'phone',      x.phone,
           'amount',     x.amount,
           'created_at', x.created_at
         ) order by x.created_at desc, x.id desc), '[]'::jsonb)
    into v_list
    from (
      select t.id, t.user_id, t.amount, t.created_at,
             coalesce(nullif(btrim(coalesce(p.name, '')), ''),
               jsonb_extract_path_text(u.raw_user_meta_data, 'name')) as name,
             private.member_login_id(
               jsonb_extract_path_text(u.raw_user_meta_data, 'username'),
               jsonb_extract_path_text(u.raw_user_meta_data, 'email'),
               u.email,
               coalesce(u.raw_app_meta_data ->> 'provider', ''),
               coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'provider_id'),
                        jsonb_extract_path_text(u.raw_user_meta_data, 'sub'))
             ) as username,
             coalesce(nullif(btrim(coalesce(p.nickname, '')), ''),
               nullif(btrim(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'apo_nickname'), '')), '')) as nickname,
             coalesce(nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
               nullif(regexp_replace(coalesce(jsonb_extract_path_text(u.raw_user_meta_data, 'phone'), ''), '\D', '', 'g'), '')) as phone
        from public.point_transactions t
        left join auth.users u on u.id = t.user_id
        left join public.profiles p on p.id = t.user_id
       where t.kind = 'admin'
         and t.memo = '유튜브 구독 인증'
         and t.amount > 0
       order by t.created_at desc, t.id desc
       limit 200
    ) x;

  return coalesce(v_list, '[]'::jsonb);
end;
$function$;

-- 6) 구독 인증 적립금 지급 (계정당 1회)
create or replace function public.admin_grant_subscription_points(
  p_user_id uuid,
  p_points  integer,
  p_pin     text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth', 'private', 'pg_temp'
as $function$
declare
  v_balance int := 0;
  v_new     int := 0;
  v_at      timestamptz;
  v_dup     boolean;
begin
  perform private.assert_admin(p_pin);

  if p_user_id is null then
    raise exception '적립금을 지급할 회원을 골라 주세요.' using errcode = '22023';
  end if;
  if p_points is null or p_points < 1 then
    raise exception '지급할 구독 인증 포인트를 1P 이상 입력해 주세요.' using errcode = '22023';
  end if;
  if p_points > 100000000 then
    raise exception '한 번에 1억 P 이하로 입력해 주세요.' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  /* 지갑 행을 잠근 뒤 중복을 확인한다 — 동시에 두 번 눌러도 한 번만 통과 */
  insert into public.point_wallets (user_id, balance, updated_at)
  values (p_user_id, 0, now())
  on conflict (user_id) do nothing;

  select balance into v_balance
    from public.point_wallets
   where user_id = p_user_id
     for update;
  v_balance := coalesce(v_balance, 0);

  select exists (
    select 1 from public.point_transactions t
     where t.user_id = p_user_id
       and t.kind = 'admin'
       and t.memo = '유튜브 구독 인증'
       and t.amount > 0
  ) into v_dup;
  if v_dup then
    raise exception '이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회만 지급)' using errcode = '23505';
  end if;

  update public.point_wallets
     set balance    = balance + p_points,
         updated_at = now()
   where user_id = p_user_id
  returning balance into v_new;

  begin
    insert into public.point_transactions (user_id, amount, kind, memo)
    values (p_user_id, p_points, 'admin', '유튜브 구독 인증')
    returning created_at into v_at;
  exception when unique_violation then
    raise exception '이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회만 지급)' using errcode = '23505';
  end;

  return jsonb_build_object(
    'user_id',    p_user_id,
    'amount',     p_points,
    'balance',    v_new,
    'granted_at', v_at
  );
end;
$function$;

-- 7) 실행 권한
grant execute on function public.admin_get_subscription_grant_points(text)           to anon, authenticated;
grant execute on function public.admin_save_subscription_grant_points(integer, text)  to anon, authenticated;
grant execute on function public.admin_list_subscription_grants(text)                 to anon, authenticated;
grant execute on function public.admin_grant_subscription_points(uuid, integer, text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- 설치 확인
select to_regclass('public.sub_grant_config') as config_table,
       (select indexdef from pg_indexes where schemaname = 'public' and indexname = 'point_transactions_sub_grant_once') as once_index,
       (select points from public.sub_grant_config where id = 1) as default_points;
