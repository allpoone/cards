-- ═══════════════════════════════════════════════════════════════════════
-- 창파나이트 출몰 이벤트 — 👑 왕관 단독 출몰 + 확률 설정 (2026-12-27 · v5)
--
--  jun님 요청(2026-12-26):
--    "창파나이트 나오는거있지 그거 왕관말고 두개는 없애고"
--    "왕관만 몇퍼센트확률나오게할지 설정하기해줘"
--    "응 그래서 시간마다 확률못들면 안나오고 확률 되면 나오게"
--   → 부서진 대파(broken)·그냥(plain) 2종을 없애고 왕관(crown) 하나만 출몰한다.
--     등장 간격마다 w_crown(0~100%) 확률을 굴려, 들면 duration_seconds 동안 출몰하고
--     못 들면 그 주기는 아무것도 나오지 않는다. (0% = 자동 출몰 없음, 100% = 매 간격 출몰)
--
--  바꾸는 것
--   1) 화면 설정 행: w_broken · w_plain · p_broken · p_plain 을 0 으로 정리
--      (w_crown=5, p_crown=3000, interval_seconds=40, duration_seconds=20, enabled=true,
--       notice_text 는 그대로 둔다 — updated_at 도 건드리지 않는다)
--   2) 제약 screen_event_config_weights: '합 > 0' · '합계 100' 성격의 제약을 없애고
--      세 확률 각각 0~100 만 허용한다 → w_crown = 0% 저장 가능
--   3) admin_save_screen_event_config RPC:
--      · 왕관 확률(p_w_crown 0~100) · 왕관 포인트(p_crown)만 반영
--      · w_broken / w_plain / p_broken / p_plain 은 항상 0 으로 저장
--      · '합이 0 이면 65/30/5 로 되돌리던' 로직 제거 (0% 를 그대로 저장)
--      · 옛 관리자 화면(캐시)이 보내는 인자와 함수 서명은 그대로 두어 호환
--  4) admin_get_screen_event_config · admin_trigger_screen_event 는 변경 없음
--     (반환 jsonb 에는 w_broken 등이 0 으로 나온다)
--
--  여러 번 실행해도 안전(멱등).
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 확률 제약 — 합계/합>0 조건을 없애고 각 값 0~100 만 ---------------------
alter table public.screen_event_config drop constraint if exists screen_event_config_weights;
alter table public.screen_event_config
  add constraint screen_event_config_weights
  check (w_broken between 0 and 100 and w_plain between 0 and 100 and w_crown between 0 and 100);

-- 2) 기존 행 정리 — 왕관 외 2종 확률·포인트는 0 으로 (나머지 값·updated_at 유지) ---
update public.screen_event_config
   set w_broken = 0,
       w_plain  = 0,
       p_broken = 0,
       p_plain  = 0
 where id = 1;

-- 3) 저장 RPC — 왕관 확률·왕관 포인트만 반영 ------------------------------------
create or replace function public.admin_save_screen_event_config(
  p_enabled          boolean,
  p_duration_seconds integer,
  p_notice_text      text,
  p_w_broken         integer default 0,     /* 옛 관리자 화면 호환용 — 무시하고 0 저장 */
  p_w_plain          integer default 0,     /* 〃 */
  p_w_crown          integer default 5,
  p_interval_seconds integer default null,
  p_interval_minutes integer default null,
  p_broken           integer default 0,     /* 〃 */
  p_plain            integer default 0,     /* 〃 */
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
    (id, enabled, interval_seconds, interval_minutes, duration_seconds, notice_text,
     w_broken, w_plain, w_crown, p_broken, p_plain, p_crown, updated_at)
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

grant execute on function public.admin_save_screen_event_config(boolean, integer, text, integer, integer, integer, integer, integer, integer, integer, integer) to authenticated;
revoke execute on function public.admin_save_screen_event_config(boolean, integer, text, integer, integer, integer, integer, integer, integer, integer, integer) from public, anon;

-- PostgREST 스키마 캐시 새로고침
notify pgrst, 'reload schema';
