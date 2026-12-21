-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 오리파 현황판 '상위 힛 3' (2026-12-22)
--   · products.top_hits jsonb 컬럼 추가 — 최대 3개, [{ "name": "...", "username": "..." }]
--       name     : 카드/상품 이름 (관리자 상품관리에서 직접 입력)
--       username : 당첨자 사이트 아이디 (회원 검색으로 선택, 없으면 미출현)
--   · admin_save_oripa_top_hits(p_product_id, p_items, p_pin) — 관리자 저장 RPC (멱등)
--   · get_oripa_board(p_product_id) — 반환값에 'top_hits' 추가 (멱등)
--   여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- 1) products.top_hits 컬럼
alter table public.products
  add column if not exists top_hits jsonb not null default '[]'::jsonb;

comment on column public.products.top_hits is
  '오리파 현황판 상위 힛 3 — [{"name":"카드/상품 이름","username":"당첨자 사이트 아이디"}] (최대 3개, username 없으면 미출현)';

-- 2) 관리자 저장 RPC — 상위 힛 1~3 저장 (최대 3개로 자르고 공백 정리)
create or replace function public.admin_save_oripa_top_hits(
  p_product_id text,
  p_items jsonb default null,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id text := btrim(coalesce(p_product_id, ''));
  v_items jsonb := '[]'::jsonb;
  v_updated int := 0;
begin
  perform private.assert_admin(p_pin);

  if v_id = '' then
    raise exception '상품 ID가 없습니다.' using errcode = '22023';
  end if;

  if p_items is not null and jsonb_typeof(p_items) = 'array' then
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'name', left(btrim(coalesce(elem->>'name', '')), 60),
               'username', left(btrim(coalesce(elem->>'username', '')), 40)
             ) order by ord
           ), '[]'::jsonb)
      into v_items
      from jsonb_array_elements(p_items) with ordinality as t(elem, ord)
     where ord <= 3;
  end if;

  update public.products
     set top_hits = v_items,
         updated_at = now()
   where id = v_id;
  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception '상품을 찾지 못했습니다.' using errcode = 'P0002';
  end if;

  return jsonb_build_object('ok', true, 'product_id', v_id, 'items', v_items);
end;
$function$;

grant execute on function public.admin_save_oripa_top_hits(text, jsonb, text) to authenticated;

-- 3) 번호판 조회 — top_hits 함께 내려 주기
create or replace function public.get_oripa_board(p_product_id text)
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
  v_seats   jsonb := '[]'::jsonb;
  v_lineup  jsonb := '[]'::jsonb;
  v_bonus   jsonb := null;
  v_hit_reward jsonb := null;
  v_top_hits   jsonb := '[]'::jsonb;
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

  with live as (
    select t.seat_no, t.status
      from public.oripa_tickets t
     where t.product_id = v_id
       and (v_reset is null
            or t.order_id is null
            or exists (select 1 from public.orders o
                        where o.id = t.order_id and o.created_at >= v_reset))
  )
  select coalesce(jsonb_agg(jsonb_build_object('n', seat_no, 's', status) order by seat_no), '[]'::jsonb)
    into v_seats
    from live;

  select coalesce(jsonb_agg(jsonb_build_object('tier', l.tier, 'name', l.name, 'qty', l.qty)
                            order by case l.tier
                                       when 'dia' then 1 when 'gold' then 2 when 'silver' then 3
                                       when 'bronze' then 4 else 5 end), '[]'::jsonb)
    into v_lineup
    from public.oripa_lineup l
   where l.product_id = v_id;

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

  select jsonb_build_object(
           'enabled', coalesce(p.oripa_hit_reward_enabled, false),
           'nth', coalesce(p.oripa_hit_reward_nth, 3),
           'amount', coalesce(p.oripa_hit_reward_amount, 10000),
           'text', coalesce(p.oripa_hit_reward_text, ''),
           'items', coalesce(p.oripa_hit_reward_items, '[]'::jsonb)
         )
    into v_hit_reward
    from public.products p
   where p.id = v_id;

  select coalesce(p.top_hits, '[]'::jsonb)
    into v_top_hits
    from public.products p
   where p.id = v_id;
  v_top_hits := coalesce(v_top_hits, '[]'::jsonb);

  return jsonb_build_object(
    'product_id', v_id,
    'total_slots', v_total,
    'start_no', v_start,
    'end_no', v_end,
    'round_no', v_round,
    'round_reset_at', v_reset,
    'seats', v_seats,
    'lineup', v_lineup,
    'available', coalesce(v_avail, 0),
    'held', coalesce(v_held, 0),
    'sold', coalesce(v_sold, 0),
    'bonus', v_bonus,
    'hit_reward', v_hit_reward,
    'top_hits', v_top_hits
  );
end;
$function$;

grant execute on function public.get_oripa_board(text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
