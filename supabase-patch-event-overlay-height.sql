-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 높이 조절 (2026-12-21 · event_height)
--
--  jun님 요청: "관리자 화면에서 채팅 이벤트(overlay-event.html) 높이(세로 두께)를 직접 조절"
--
--  1) public.topbar_config : 한 줄(id=1) 설정 표 — 상단 배너 두께(topbar_height)와 같은 표를 쓴다.
--       event_height int not null default 430 · check 240 ~ 800 (px)
--  2) 오버레이(overlay-event.html)는 anon 키로 이 표를 읽는다(SELECT 공개).
--       쓰기는 관리자 RPC 로만 — 표에 INSERT/UPDATE 정책은 열지 않는다.
--  3) 관리자 RPC
--       admin_get_event_height()                   : 설정 읽기
--       admin_save_event_height(p_height integer)  : [저장] (240~800 밖은 가장 가까운 값으로 보정)
--
--  화면에 아무것도 덧그리지 않는 '설정 컬럼 하나 + RPC 둘'이라 기존 기능에는 영향이 없다.
--  여러 번 실행해도 안전(멱등).
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 설정 표 -----------------------------------------------------------
create table if not exists public.topbar_config (
  id            int primary key default 1,
  topbar_height int         not null default 94,
  event_height  int         not null default 430,
  updated_at    timestamptz not null default now()
);

-- 1-1) 이미 표가 있는 DB에도 컬럼이 빠짐없이 붙는다 ---------------------
alter table public.topbar_config add column if not exists topbar_height int not null default 94;
alter table public.topbar_config add column if not exists event_height  int not null default 430;
alter table public.topbar_config add column if not exists updated_at    timestamptz not null default now();

-- 1-2) 제약(단일 행 · 240~800 범위) --------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.topbar_config'::regclass
                    and conname  = 'topbar_config_single_row') then
    alter table public.topbar_config
      add constraint topbar_config_single_row check (id = 1);
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.topbar_config'::regclass
                    and conname  = 'topbar_config_event_height_range') then
    alter table public.topbar_config
      add constraint topbar_config_event_height_range check (event_height between 240 and 800);
  end if;
end $$;

insert into public.topbar_config (id) values (1)
on conflict (id) do nothing;

-- 기존 값이 범위 밖이면 안쪽으로 보정
update public.topbar_config
   set event_height = least(800, greatest(240, event_height))
 where event_height < 240 or event_height > 800;

-- 2) 오버레이용 공개 읽기 ----------------------------------------------
alter table public.topbar_config enable row level security;

drop policy if exists "topbar_config anon read" on public.topbar_config;
create policy "topbar_config anon read"
  on public.topbar_config for select
  to anon, authenticated
  using (true);

grant select on public.topbar_config to anon, authenticated;
revoke insert, update, delete on public.topbar_config from anon, authenticated;

-- 3) 관리자 RPC ---------------------------------------------------------
create or replace function public.admin_get_event_height()
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v public.topbar_config;
begin
  perform private.assert_admin(null);

  select * into v from public.topbar_config where id = 1;
  if v.id is null then
    insert into public.topbar_config (id) values (1) returning * into v;
  end if;

  return jsonb_build_object(
    'ok', true,
    'event_height', v.event_height,
    'updated_at', v.updated_at
  );
end;
$$;

create or replace function public.admin_save_event_height(p_height integer)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_h int := least(greatest(coalesce(p_height, 430), 240), 800);
  v   public.topbar_config;
begin
  perform private.assert_admin(null);

  insert into public.topbar_config (id, event_height, updated_at)
  values (1, v_h, now())
  on conflict (id) do update
     set event_height = excluded.event_height,
         updated_at   = now()
  returning * into v;

  return jsonb_build_object(
    'ok', true,
    'event_height', v.event_height,
    'updated_at', v.updated_at
  );
end;
$$;

grant execute on function public.admin_get_event_height() to authenticated;
grant execute on function public.admin_save_event_height(integer) to authenticated;

revoke execute on function public.admin_get_event_height() from public, anon;
revoke execute on function public.admin_save_event_height(integer) from public, anon;

-- PostgREST 스키마 캐시 새로고침
notify pgrst, 'reload schema';
