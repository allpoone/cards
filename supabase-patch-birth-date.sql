-- ─────────────────────────────────────────────────────────────
-- ALL PO ONE — 회원 생년월일(주민번호 앞자리 6자리 → YYYY-MM-DD) 저장
--
--   1) public.profiles.birth_date date (nullable) 컬럼 추가
--   2) public.set_my_birth_date(p_birth_date text) — 로그인 회원이 자기 생년월일 저장
--      · 형식(YYYY-MM-DD)·실제 날짜·KST 오늘 기준 만 19세 이상을 서버에서 한 번 더 확인
--      · profiles.birth_date 에 저장하고 my_profile() 결과에 birth_date 를 붙여 돌려줌
--   3) auth.users INSERT 트리거 zz_profile_birth_date — 가입 시 user_metadata.birth_date 를
--      profiles.birth_date 로 옮겨 저장 (ensure_profile 트리거 뒤에 실행되도록 이름 zz_)
--
--   · 뒷자리(주민번호 뒤 7자리)는 어디에도 저장하지 않습니다.
--   · 여러 번 실행해도 안전합니다.
-- ─────────────────────────────────────────────────────────────

alter table public.profiles add column if not exists birth_date date;

create or replace function public.set_my_birth_date(p_birth_date text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth', 'pg_temp'
as $fn$
declare
  v_uid   uuid := auth.uid();
  v       text := btrim(coalesce(p_birth_date, ''));
  v_date  date;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_reason text;
begin
  if v_uid is null then
    raise exception '로그인 후 이용해 주세요.' using errcode = '42501';
  end if;

  v_reason := private.identity_blocked_reason(v_uid);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = '42501';
  end if;

  if v !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception '생년월일이 올바르지 않습니다.' using errcode = '22023';
  end if;

  begin
    v_date := v::date;
  exception when others then
    raise exception '생년월일이 올바르지 않습니다.' using errcode = '22023';
  end;

  if v_date > v_today then
    raise exception '생년월일이 올바르지 않습니다.' using errcode = '22023';
  end if;

  if v_date > (v_today - interval '19 years')::date then
    raise exception '만 19세 이상 성인만 가입할 수 있습니다.' using errcode = '22023';
  end if;

  if v_date < (v_today - interval '120 years')::date then
    raise exception '생년월일을 다시 확인해 주세요.' using errcode = '22023';
  end if;

  insert into public.profiles (id, birth_date, updated_at)
  values (v_uid, v_date, now())
  on conflict (id) do update
     set birth_date = excluded.birth_date,
         updated_at = now();

  return public.my_profile() || jsonb_build_object('birth_date', to_char(v_date, 'YYYY-MM-DD'));
end;
$fn$;

revoke all on function public.set_my_birth_date(text) from public;
grant execute on function public.set_my_birth_date(text) to authenticated;

create or replace function private.trg_profile_birth_date()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'auth', 'pg_temp'
as $fn$
declare
  v text := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'birth_date', '')), '');
begin
  if v is not null and v ~ '^\d{4}-\d{2}-\d{2}$' then
    begin
      update public.profiles
         set birth_date = v::date
       where id = new.id
         and birth_date is null;
    exception when others then
      null;
    end;
  end if;
  return new;
end;
$fn$;

drop trigger if exists zz_profile_birth_date on auth.users;
create trigger zz_profile_birth_date
after insert on auth.users
for each row execute function private.trg_profile_birth_date();

notify pgrst, 'reload schema';
