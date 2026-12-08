-- ============================================================
-- 오리파 선착순 적립금 이벤트 — 사장님 화면에서 켜고/끄고/수정 + 새 라운드 시작
-- ------------------------------------------------------------
-- · admin_save_oripa_bonus(p_product_id, p_total_slots, p_points_per_slot, p_is_active, p_reset)
--   - 관리자만 실행할 수 있습니다(private.assert_admin).
--   - 표(oripa_bonus_programs)에 그 상품 프로그램이 없으면 새로 만듭니다.
--   - p_reset = false : 총 구수·구당 포인트·ON/OFF 만 고칩니다.
--                       이미 지급한 구수(awarded_slots)는 절대 건드리지 않습니다.
--   - p_reset = true  : 새 라운드 시작 — awarded_slots 를 0 으로 되돌립니다.
--                       (이미 지급한 적립금·주문 기록은 그대로 남습니다)
-- · 손님 화면(app.js)과 방송 오버레이(overlay-*.html)는 get_oripa_board().bonus 를
--   그대로 읽으므로, 이 함수로 값이 바뀌면 다음 조회부터 자동으로 반영됩니다.
-- ============================================================

begin;

create or replace function public.admin_save_oripa_bonus(
  p_product_id text,
  p_total_slots integer default 10,
  p_points_per_slot integer default 0,
  p_is_active boolean default true,
  p_reset boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $function$
declare
  v_id     text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_type   text;
  v_total  int;
  v_points int;
  v_row    public.oripa_bonus_programs;
begin
  perform private.assert_admin(null);

  if v_id is null then
    raise exception '상품을 지정해 주세요.' using errcode = '22023';
  end if;

  select type into v_type from public.products where id = v_id;
  if v_type is null then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id using errcode = '22023';
  end if;
  if v_type <> 'oripa' then
    raise exception '선착순 적립금은 오리파 상품에만 설정할 수 있습니다.' using errcode = '22023';
  end if;

  v_total  := greatest(1, least(1000, coalesce(p_total_slots, 10)));
  v_points := greatest(0, least(1000000, coalesce(p_points_per_slot, 0)));

  insert into public.oripa_bonus_programs as b
    (product_id, total_slots, points_per_slot, awarded_slots, is_active, note)
  values
    (v_id, v_total, v_points, 0, coalesce(p_is_active, true), '사장님 화면에서 설정')
  on conflict (product_id) do update
    set total_slots     = excluded.total_slots,
        points_per_slot = excluded.points_per_slot,
        is_active       = excluded.is_active,
        /* 새 라운드를 시작할 때만 지급 구수를 0으로 되돌립니다. */
        awarded_slots   = case when coalesce(p_reset, false) then 0
                               else b.awarded_slots end,
        updated_at      = now();

  select * into v_row from public.oripa_bonus_programs where product_id = v_id;

  return jsonb_build_object(
    'product_id', v_row.product_id,
    'total_slots', v_row.total_slots,
    'points_per_slot', v_row.points_per_slot,
    'awarded_slots', v_row.awarded_slots,
    'remaining', greatest(0, v_row.total_slots - v_row.awarded_slots),
    'is_active', v_row.is_active,
    'reset', coalesce(p_reset, false)
  );
end;
$function$;

comment on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) is
  '오리파 선착순 적립금 이벤트 설정 — 총 구수·구당 포인트·ON/OFF 저장, p_reset=true 면 지급 구수를 0으로 되돌려 새 라운드를 시작합니다. 지급 구수는 p_reset 이 아니면 그대로 둡니다.';

revoke all on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) from public;
grant execute on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
