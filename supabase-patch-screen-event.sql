-- ═══════════════════════════════════════════════════════════════════════
-- 창파나이트 출몰 이벤트 (2026-12-27 · v5 — 👑 왕관 단독 출몰 + 확률 설정)
--
--  jun님 요청(2026-12-26): "창파나이트 나오는거있지 그거 왕관말고 두개는 없애고"
--                          "왕관만 몇퍼센트확률나오게할지 설정하기해줘"
--                          "응 그래서 시간마다 확률못들면 안나오고 확률 되면 나오게"
--   → 부서진 대파·그냥 2종을 없애고 왕관 하나만 출몰.
--     간격마다 w_crown(0~100%) 을 굴려 들면 출몰·못 들면 안 나온다(0% = 자동 출몰 없음).
--     w_broken · w_plain · p_broken · p_plain 은 항상 0 으로 저장(컬럼은 호환용으로 유지).
--     라이브 적용본: supabase-patch-screen-event-crown-only-20261227.sql
--
-- 창파나이트 출몰 이벤트 (2026-12-21 · v4 — 종류별 지급 포인트)
--
--  jun님 요청(2026-12-21): "이거 각 칸 옆에 포인트 몇으로할지 설정할수있게해줘
--                          포인트바꾸면 말풍선도 바뀌게"
--   → p_broken(1000) · p_plain(3000) · p_crown(10000) 컬럼을 추가하고
--     관리자 RPC(읽기·저장·테스트 등장)와 오버레이 말풍선이 이 값을 읽는다.
--
-- 창파나이트 출몰 이벤트 (2026-12-19 · v3 — 등장 간격 초 단위)
--
--  jun님 요청(2026-12-19): "등장 간격을 분 말고 초로 해줘"
--   → interval_seconds(5~3600초) 컬럼을 새로 두고, 예전 분 단위 값(interval_minutes)은
--     처음 한 번만 ×60 해서 옮긴다(1분 → 60초). interval_minutes 는 예전 오버레이/
--     화면 호환용으로 남겨 두고 저장할 때 초 값에서 분으로 다시 채운다.
--
-- 창파나이트 출몰 이벤트 (2026-12-17 · v2 — 3종 등장 확률 포함)
--
--  jun님 요청: "관리자페이지에 채팅이벤트말고 이벤트로 해서 창파나이트 몇분마다
--              몇초동안 나오는지 설정할수있게해줘"
--              + "부서진 대파 / 그냥 / 뚫린 왕관 3종 확률(65 / 30 / 5) 설정"
--
--  1) public.screen_event_config : 한 줄(id=1) 설정 표
--       enabled · interval_seconds(5~3600) · interval_minutes(1~180, 호환용) · duration_seconds(3~120) ·
--       notice_text · test_trigger_at · updated_at
--       + w_broken(65) · w_plain(30) · w_crown(5)  ← 3종 등장 확률(%)
--  2) 오버레이(overlay-sirfetchd.html)는 anon 키로 이 표를 읽는다(SELECT 공개).
--       쓰기는 관리자 RPC 로만 — 표에 INSERT/UPDATE 정책은 열지 않는다.
--  3) 관리자 RPC
--       admin_get_screen_event_config()                 : 설정 읽기
--       admin_save_screen_event_config(...)             : [저장] (확률 포함 7개 인자)
--       admin_trigger_screen_event()                    : [지금 바로 테스트 등장]
--         → test_trigger_at = now() 로 찍고, 오버레이가 3초 폴링에서 새 값을 보면
--           즉시 한 번 등장한다(설정이 꺼져 있어도 테스트는 뜬다).
--
--  확률은 합이 100 이 아니어도 비율대로 뽑는다(오버레이가 정규화).
--  화면에 아무것도 덧그리지 않는 '설정 표 하나 + RPC 셋'이라 기존 기능에는 영향이 없다.
--  여러 번 실행해도 안전(멱등).
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 설정 표 -----------------------------------------------------------
create table if not exists public.screen_event_config (
  id               int primary key default 1,
  enabled          boolean     not null default false,
  interval_minutes int         not null default 10,
  interval_seconds int         not null default 60,
  duration_seconds int         not null default 10,
  notice_text      text        not null default '캡쳐 후 문의톡 보내면 포인트 지급!',
  test_trigger_at  timestamptz,
  updated_at       timestamptz not null default now()
);

-- 1-1) 등장 간격을 초 단위로 — 이미 표가 있는 DB에도 붙는다 --------------
--   컬럼이 없던 표에는 기본 60초로 붙이고, 예전 분 단위 설정은 ×60 해서 한 번만 옮긴다.
--   (지금 DB에 interval_minutes = 1 이 들어 있어도 1초가 아니라 60초가 된다)
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'screen_event_config'
                    and column_name = 'interval_seconds') then
    alter table public.screen_event_config add column interval_seconds int not null default 60;
    update public.screen_event_config
       set interval_seconds = least(greatest(coalesce(interval_minutes, 1) * 60, 5), 3600);
  end if;
end $$;

-- 1-2) 3종 확률 컬럼 (이미 표가 있는 DB에도 붙는다) ---------------------
alter table public.screen_event_config add column if not exists w_broken int not null default 65;
alter table public.screen_event_config add column if not exists w_plain  int not null default 30;
alter table public.screen_event_config add column if not exists w_crown  int not null default 5;

-- 1-3) 3종 지급 포인트 컬럼 (기존 행에는 기본값 1000 / 3000 / 10000 이 채워진다) ---
alter table public.screen_event_config add column if not exists p_broken int not null default 1000;
alter table public.screen_event_config add column if not exists p_plain  int not null default 3000;
alter table public.screen_event_config add column if not exists p_crown  int not null default 10000;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.screen_event_config'::regclass
                    and conname  = 'screen_event_config_single_row') then
    alter table public.screen_event_config
      add constraint screen_event_config_single_row check (id = 1);
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.screen_event_config'::regclass
                    and conname  = 'screen_event_config_range') then
    alter table public.screen_event_config
      add constraint screen_event_config_range
      check (interval_minutes between 1 and 180 and duration_seconds between 3 and 120);
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.screen_event_config'::regclass
                    and conname  = 'screen_event_config_weights') then
    alter table public.screen_event_config
      add constraint screen_event_config_weights
      check (w_broken between 0 and 100 and w_plain between 0 and 100 and w_crown between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.screen_event_config'::regclass
                    and conname  = 'screen_event_config_seconds_range') then
    alter table public.screen_event_config
      add constraint screen_event_config_seconds_range
      check (interval_seconds between 5 and 3600);
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.screen_event_config'::regclass
                    and conname  = 'screen_event_config_points') then
    alter table public.screen_event_config
      add constraint screen_event_config_points
      check (p_broken between 0 and 100000000 and p_plain between 0 and 100000000
             and p_crown between 0 and 100000000);
  end if;
end $$;

insert into public.screen_event_config (id) values (1)
on conflict (id) do nothing;

-- v5 — 왕관 단독: 왕관 외 2종 확률·포인트는 0 으로 정리(다른 값·updated_at 유지)
update public.screen_event_config
   set w_broken = 0, w_plain = 0, p_broken = 0, p_plain = 0
 where id = 1;

-- 2) 오버레이용 공개 읽기 ----------------------------------------------
alter table public.screen_event_config enable row level security;

drop policy if exists "screen_event_config anon read" on public.screen_event_config;
create policy "screen_event_config anon read"
  on public.screen_event_config for select
  to anon, authenticated
  using (true);

grant select on public.screen_event_config to anon, authenticated;
revoke insert, update, delete on public.screen_event_config from anon, authenticated;

-- 3) 관리자 RPC ---------------------------------------------------------
create or replace function public.admin_get_screen_event_config()
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v public.screen_event_config;
begin
  perform private.assert_admin(null);

  select * into v from public.screen_event_config where id = 1;
  if v.id is null then
    insert into public.screen_event_config (id) values (1) returning * into v;
  end if;

  return jsonb_build_object(
    'ok', true,
    'enabled', v.enabled,
    'interval_seconds', v.interval_seconds,
    'interval_minutes', v.interval_minutes,
    'duration_seconds', v.duration_seconds,
    'notice_text', v.notice_text,
    'w_broken', v.w_broken,
    'w_plain', v.w_plain,
    'w_crown', v.w_crown,
    'p_broken', v.p_broken,
    'p_plain', v.p_plain,
    'p_crown', v.p_crown,
    'test_trigger_at', v.test_trigger_at,
    'updated_at', v.updated_at
  );
end;
$$;

-- 인자 목록이 달라지면 옛 판을 지운다(같은 이름으로 남겨 두면 모호해진다).
drop function if exists public.admin_save_screen_event_config(boolean, integer, integer, text);
drop function if exists public.admin_save_screen_event_config(boolean, integer, integer, text, integer, integer, integer);
drop function if exists public.admin_save_screen_event_config(boolean, integer, text, integer, integer, integer, integer, integer);

-- p_interval_seconds(초)가 정식 인자. 배포 직전 예전 관리자 화면이 보내는
-- p_interval_minutes(분)도 같은 함수가 받아 ×60 해서 저장한다(호환).
create or replace function public.admin_save_screen_event_config(
  p_enabled          boolean,
  p_duration_seconds integer,
  p_notice_text      text,
  p_w_broken         integer default 0,
  p_w_plain          integer default 0,
  p_w_crown          integer default 5,
  p_interval_seconds integer default null,
  p_interval_minutes integer default null,
  p_broken           integer default 0,
  p_plain            integer default 0,
  p_crown            integer default 3000
)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v     public.screen_event_config;
  wc    int := least(greatest(coalesce(p_w_crown, 5), 0), 100);
  ptc   int := least(greatest(coalesce(p_crown, 3000), 0), 100000000);
  v_sec int := least(greatest(coalesce(p_interval_seconds, p_interval_minutes * 60, 60), 5), 3600);
  v_min int := least(greatest(ceil(v_sec / 60.0)::int, 1), 180);
begin
  perform private.assert_admin(null);

  insert into public.screen_event_config
    (id, enabled, interval_seconds, interval_minutes, duration_seconds, notice_text, w_broken, w_plain, w_crown, p_broken, p_plain, p_crown, updated_at)
  values (
    1,
    coalesce(p_enabled, false),
    v_sec, v_min,
    least(greatest(coalesce(p_duration_seconds, 10), 3), 120),
    coalesce(nullif(btrim(coalesce(p_notice_text, '')), ''), '캡쳐 후 문의톡 보내면 포인트 지급!'),
    0, 0, wc,
    0, 0, ptc,
    now()
  )
  on conflict (id) do update
     set enabled          = excluded.enabled,
         interval_seconds = excluded.interval_seconds,
         interval_minutes = excluded.interval_minutes,
         duration_seconds = excluded.duration_seconds,
         notice_text      = excluded.notice_text,
         w_broken         = 0,
         w_plain          = 0,
         w_crown          = excluded.w_crown,
         p_broken         = 0,
         p_plain          = 0,
         p_crown          = excluded.p_crown,
         updated_at       = now()
  returning * into v;

  return jsonb_build_object(
    'ok', true,
    'enabled', v.enabled,
    'interval_seconds', v.interval_seconds,
    'interval_minutes', v.interval_minutes,
    'duration_seconds', v.duration_seconds,
    'notice_text', v.notice_text,
    'w_broken', v.w_broken,
    'w_plain', v.w_plain,
    'w_crown', v.w_crown,
    'p_broken', v.p_broken,
    'p_plain', v.p_plain,
    'p_crown', v.p_crown,
    'test_trigger_at', v.test_trigger_at,
    'updated_at', v.updated_at
  );
end;
$$;

create or replace function public.admin_trigger_screen_event()
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_at timestamptz := clock_timestamp();   /* 누를 때마다 새 값이어야 오버레이가 다시 뜬다 */
  v    public.screen_event_config;
begin
  perform private.assert_admin(null);

  insert into public.screen_event_config (id, test_trigger_at, updated_at)
  values (1, v_at, now())
  on conflict (id) do update
     set test_trigger_at = v_at,
         updated_at      = now()
  returning * into v;

  return jsonb_build_object(
    'ok', true,
    'test_trigger_at', v.test_trigger_at,
    'enabled', v.enabled,
    'interval_seconds', v.interval_seconds,
    'interval_minutes', v.interval_minutes,
    'duration_seconds', v.duration_seconds,
    'notice_text', v.notice_text,
    'w_broken', v.w_broken,
    'w_plain', v.w_plain,
    'w_crown', v.w_crown,
    'p_broken', v.p_broken,
    'p_plain', v.p_plain,
    'p_crown', v.p_crown
  );
end;
$$;

grant execute on function public.admin_get_screen_event_config() to authenticated;
grant execute on function public.admin_save_screen_event_config(boolean, integer, text, integer, integer, integer, integer, integer, integer, integer, integer) to authenticated;
grant execute on function public.admin_trigger_screen_event() to authenticated;

revoke execute on function public.admin_get_screen_event_config() from public, anon;
revoke execute on function public.admin_save_screen_event_config(boolean, integer, text, integer, integer, integer, integer, integer, integer, integer, integer) from public, anon;
revoke execute on function public.admin_trigger_screen_event() from public, anon;
