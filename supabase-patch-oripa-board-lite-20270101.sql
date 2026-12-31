-- 2027-01-01 · Supabase egress 절감 — 오버레이용 경량 번호판 RPC
-- get_oripa_board 는 seats(전체 번호 상태 배열)·lineup·hit_reward·top_hits 까지 실어 응답이 약 4KB 다.
-- 이벤트 오버레이(overlay-event-v18 / overlay-event / overlay.html)는 total_slots·available·bonus 만 쓰므로
-- 같은 계산을 하되 그 세 값(+sold·held)만 돌려주는 get_oripa_board_lite 를 따로 둔다(응답 약 0.2KB).
-- 기존 get_oripa_board 는 그대로 둔다(4만·8구 오버레이·관리자 화면은 계속 사용).

create or replace function public.get_oripa_board_lite(p_product_id text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id      text := btrim(coalesce(p_product_id, ''));
  v_total   int := 0;
  v_start   int := 1;
  v_end     int := 0;
  v_round   int := 1;
  v_reset   timestamptz;
  v_cnt     int := 0;
  v_min     int := 0;
  v_max     int := 0;
  v_avail   int := 0;
  v_held    int := 0;
  v_sold    int := 0;
  v_bonus   jsonb := null;
begin
  perform public.expire_unpaid_orders();

  select coalesce(total_slots, 0), coalesce(oripa_start_no, 1),
         coalesce(oripa_round_no, 1), oripa_round_reset_at
    into v_total, v_start, v_round, v_reset
    from public.products where id = v_id;
  v_total := coalesce(v_total, 0);
  v_start := greatest(1, coalesce(v_start, 1));
  v_round := coalesce(v_round, 1);

  /* 이번 회차 번호만 셉니다 (회차 초기화 이전 주문이 물고 있던 번호는 제외) */
  with live as (
    select t.seat_no, t.status
      from public.oripa_tickets t
     where t.product_id = v_id
       and (v_reset is null
            or t.order_id is null
            or exists (select 1 from public.orders o
                        where o.id = t.order_id and o.created_at >= v_reset))
  )
  select count(*)::int,
         coalesce(min(seat_no), 0)::int,
         coalesce(max(seat_no), 0)::int,
         count(*) filter (where status = 'available')::int,
         count(*) filter (where status = 'held')::int,
         count(*) filter (where status = 'sold')::int
    into v_cnt, v_min, v_max, v_avail, v_held, v_sold
    from live;

  /* 실제 번호판이 있으면 그 번호를 기준으로 (시작 번호를 바꾸기 전 데이터도 그대로 보임) */
  if v_cnt > 0 then
    if v_min > 0 then v_start := v_min; end if;
    if v_total <= 0 then
      v_total := v_cnt;
    elsif v_max > v_start + v_total - 1 then
      v_total := v_max - v_start + 1;
    end if;
  end if;
  v_end := case when v_total > 0 then v_start + v_total - 1 else 0 end;

  select jsonb_build_object(
           'active', b.is_active,
           'total_slots', b.total_slots,
           'points_per_slot', b.points_per_slot,
           'awarded_slots', greatest(0, least(b.awarded_slots, b.total_slots)),
           'remaining', greatest(0, b.total_slots - b.awarded_slots),
           'started_at', b.started_at
         )
    into v_bonus
    from public.oripa_bonus_programs b
   where b.product_id = v_id;

  return jsonb_build_object(
    'product_id', v_id,
    'total_slots', v_total,
    'start_no', v_start,
    'end_no', v_end,
    'round_no', v_round,
    'available', coalesce(v_avail, 0),
    'held', coalesce(v_held, 0),
    'sold', coalesce(v_sold, 0),
    'bonus', v_bonus
  );
end;
$function$;

revoke all on function public.get_oripa_board_lite(text) from public;
grant execute on function public.get_oripa_board_lite(text) to anon, authenticated, service_role;
