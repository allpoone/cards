-- ============================================================
-- 오리파 새 회차 초기화 + 팔린 번호 복구
-- ------------------------------------------------------------
-- · products.oripa_round_reset_at / oripa_round_no 추가
-- · get_oripa_board / get_oripa_live_queue / get_oripa_live_queue_one
--   → 새 회차(oripa_round_reset_at) 이전 주문은 번호판·대기열 집계에서 제외
-- · admin_reset_oripa_round(p_product_id)
--   → 기존 주문·매출·고객 기록은 그대로 두고 번호판·재고만 1번부터 새로 시작
-- · admin_restore_oripa_seat(p_product_id, p_seat_no)
--   → 팔린 번호 하나를 다시 판매 가능으로 복구 (재고 +1)
-- ------------------------------------------------------------
-- 주의: orders / order_items / order_tickets / point_transactions 는 절대 지우지 않습니다.
--       오직 oripa_tickets(번호판) 상태와 집계 기준 시점만 바꿉니다.
-- ============================================================

begin;

-- 1) 상품에 회차 정보 칸 추가 ------------------------------------------------
alter table public.products
  add column if not exists oripa_round_reset_at timestamptz;

alter table public.products
  add column if not exists oripa_round_no integer not null default 1;

comment on column public.products.oripa_round_reset_at is
  '오리파 새 회차 시작 시각 — 이 시각 이전에 만들어진 주문은 번호판·대기열 집계에서 뺍니다.';
comment on column public.products.oripa_round_no is
  '오리파 회차 번호 — [새 회차 초기화]를 누를 때마다 1씩 올라갑니다.';

-- 2) 번호판 조회 — 회차 기준 반영 -------------------------------------------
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
           'remaining', greatest(0, b.total_slots - b.awarded_slots)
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
    'round_reset_at', v_reset,
    'seats', v_seats,
    'lineup', v_lineup,
    'available', coalesce(v_avail, 0),
    'held', coalesce(v_held, 0),
    'sold', coalesce(v_sold, 0),
    'bonus', v_bonus
  );
end;
$function$;

grant execute on function public.get_oripa_board(text) to anon, authenticated;

-- 3) 한 상품 대기열 — 새 회차 이전 주문 제외 ---------------------------------
create or replace function public.get_oripa_live_queue_one(p_product_id text, p_limit integer default 6)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id            text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_paid_limit    int  := least(greatest(coalesce(p_limit, 6), 1), 8);
  v_pending_limit int  := 2;
  v_price         int;
  v_reset         timestamptz;
  v_out           jsonb;
begin
  if v_id is null then
    return jsonb_build_object('product_id', null, 'paid_total', 0, 'pending_total', 0,
                              'paid', '[]'::jsonb, 'pending', '[]'::jsonb);
  end if;

  perform public.expire_unpaid_orders();

  select p.price, p.oripa_round_reset_at into v_price, v_reset
    from public.products p where p.id = v_id;

  with tickets as (
    select order_id,
           count(*)::int                        as qty,
           array_agg(seat_no order by seat_no)  as seats,
           array_agg(distinct product_id)       as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  item_numbers as (
    select oi.order_id,
           oi.product_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     where oi.product_id is not null
     group by oi.order_id, oi.product_id
  ),
  base as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           o.status,
           coalesce(nullif(btrim(o.customer_name), ''), '고객') as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where coalesce(o.admin_hidden, false) = false
       and (o.status = 'paid' or o.status = 'pending_payment')
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       and (o.status <> 'paid' or coalesce(o.oripa_opened, false) = false)
  ),
  mine as (
    -- ① 이 상품의 번호(티켓/주문항목)를 고른 주문 — 새 회차 이전 주문은 빼고
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where b.pids is not null and v_id = any(b.pids)
       and (v_reset is null or b.created_at >= v_reset)
    union
    -- ② 상품 ID가 아예 없는 옛 주문만 단가로 붙인다 (같은 가격의 공개 오리파가 이 상품 하나일 때만)
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where (b.pids is null or cardinality(b.pids) = 0)
       and b.unit_price is not null and v_price is not null and b.unit_price = v_price
       and (v_reset is null or b.created_at >= v_reset)
       and (select count(*) from public.products p
             where p.type = 'oripa' and coalesce(p.is_hidden, false) = false
               and p.price = v_price) = 1
  ),
  items as (
    select m.id, m.created_at, m.paid_at,
           case when m.status = 'paid' then 'paid' else 'pending' end as kind,
           jsonb_build_object(
             'name',       m.name,
             'qty',        m.qty,
             'seats',      to_jsonb(m.seats),
             'numbers',    coalesce(
                             (select n.nums from item_numbers n
                               where n.order_id = m.id and n.product_id = v_id),
                             (select array_agg(t.seat_no order by t.seat_no)
                                from public.oripa_tickets t
                               where t.order_id = m.id and t.product_id = v_id),
                             m.seats
                           ),
             'status',     case when m.status = 'paid' then 'paid' else 'pending' end,
             'created_at', m.created_at,
             'paid_at',    m.paid_at,
             'product_id', v_id,
             'unit_price', m.unit_price
           ) as item
      from mine m
  )
  select jsonb_build_object(
           'product_id',    v_id,
           'paid_total',    (select count(*) from items where kind = 'paid'),
           'pending_total', (select count(*) from items where kind = 'pending'),
           'paid', coalesce((
             select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
               from (select * from items where kind = 'paid'
                      order by paid_at asc, created_at asc, id
                      limit v_paid_limit) s
           ), '[]'::jsonb),
           'pending', coalesce((
             select jsonb_agg(s.item order by s.created_at asc, s.id)
               from (select * from items where kind = 'pending'
                      order by created_at asc, id
                      limit v_pending_limit) s
           ), '[]'::jsonb)
         )
    into v_out;

  return v_out;
end;
$function$;

grant execute on function public.get_oripa_live_queue_one(text, integer) to anon, authenticated;

-- 4) 두 상품(좌/우) 대기열 — 상품별 새 회차 이전 주문 제외 -------------------
create or replace function public.get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text, p_left_product_id text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_left_id       text := nullif(btrim(coalesce(p_left_product_id, '')), '');
  v_left_price    int;
  v_left_reset    timestamptz;
  v_right_id      text := nullif(btrim(coalesce(p_right_product_id, '')), '');
  v_right_price   int;
  v_right_reset   timestamptz;
  v_out           jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  -- 오른쪽 상품을 넘기지 않았으면 왼쪽이 아닌 공개 오리파 상품을 자동으로 찾는다.
  if v_right_id is null then
    select p.id into v_right_id
      from public.products p
     where p.type = 'oripa'
       and coalesce(p.is_hidden, false) = false
       and (v_left_id is null or p.id <> v_left_id)
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_right_id is not null then
    select p.price, p.oripa_round_reset_at into v_right_price, v_right_reset
      from public.products p where p.id = v_right_id;
  end if;

  -- 왼쪽 상품을 넘기지 않았으면 공개된 오리파 중 오른쪽이 아닌 첫 상품을 쓴다.
  if v_left_id is null then
    select p.id into v_left_id
      from public.products p
     where p.type = 'oripa'
       and coalesce(p.is_hidden, false) = false
       and (v_right_id is null or p.id <> v_right_id)
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_left_id is not null then
    select p.price, p.oripa_round_reset_at into v_left_price, v_left_reset
      from public.products p where p.id = v_left_id;
  end if;

  -- 남은 힛: 기본 14개 − 발송준비중/발송완료 오리파 주문의 hit_count 합
  select greatest(0, 14 - coalesce(sum(greatest(coalesce(o.hit_count, 0), 0)), 0))
    into v_hits
    from public.orders o
   where o.status in ('preparing', 'shipped')
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t where t.order_id = o.id));

  with tickets as (
    select order_id,
           count(*)::int                        as qty,
           array_agg(seat_no order by seat_no)  as seats,
           array_agg(distinct product_id)       as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  item_numbers as (
    -- 주문서에 저장된 선택 번호 (상품별 · 오름차순)
    select oi.order_id,
           oi.product_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     where oi.product_id is not null
     group by oi.order_id, oi.product_id
  ),
  base as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           o.status,
           coalesce(nullif(btrim(o.customer_name), ''), '고객') as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where coalesce(o.admin_hidden, false) = false
       and (o.status = 'paid' or o.status = 'pending_payment')
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       and (o.status <> 'paid' or coalesce(o.oripa_opened, false) = false)
  ),
  flagged as (
    select b.*,
           (v_right_id is not null and (
              (b.pids is not null and v_right_id = any(b.pids))
              or (b.unit_price is not null and v_right_price is not null and b.unit_price = v_right_price)
           )) as is_right,
           (v_left_id is not null and (
              (b.pids is not null and v_left_id = any(b.pids))
              or (b.unit_price is not null and v_left_price is not null and b.unit_price = v_left_price)
           )) as is_left_raw,
           -- 새 회차 초기화 이전에 들어온 주문 표시 (번호판·대기열에서 빼기)
           (v_right_reset is not null and b.created_at < v_right_reset) as old_right,
           (v_left_reset  is not null and b.created_at < v_left_reset)  as old_left
      from base b
  ),
  scoped as (
    -- 두 상품이 섞인 주문은 오른쪽으로 한 번만 센다.
    select f.*,
           case when v_left_id is not null
                then (f.is_left_raw and not f.is_right)
                else (not f.is_right) end as is_left,
           case when v_left_id is not null
                then (f.is_right or f.is_left_raw)
                else true end            as in_split
      from flagged f
  ),
  items as (
    select f.id,
           f.kind,
           f.is_right,
           f.is_left,
           f.paid_at,
           f.created_at,
           jsonb_build_object(
             'name',       f.name,
             'qty',        f.qty,
             'seats',      to_jsonb(f.seats),
             'numbers',    coalesce(
                             (select n.nums from item_numbers n
                               where n.order_id = f.id
                                 and n.product_id = case when f.is_right then v_right_id else v_left_id end),
                             (select array_agg(t.seat_no order by t.seat_no)
                                from public.oripa_tickets t
                               where t.order_id = f.id
                                 and t.product_id = case when f.is_right then v_right_id else v_left_id end),
                             f.seats
                           ),
             'status',     case when f.kind = 'paid' then 'paid' else 'pending' end,
             'created_at', f.created_at,
             'paid_at',    f.paid_at,
             'product_id', case when f.is_right then v_right_id else v_left_id end,
             'unit_price', f.unit_price
           ) as item
      from (
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right, is_left, old_left, old_right,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from scoped
         where in_split
           and not (case when is_right then old_right else old_left end)
      ) f
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
           'left_product_id', v_left_id,
           'right_product_id', v_right_id,
           'paid_total', (select count(*) from items where kind = 'paid'),
           'pending_total', (select count(*) from items where kind = 'pending'),
           'paid', coalesce((
             select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
               from (select * from items where kind = 'paid'
                      order by paid_at asc, created_at asc, id
                      limit v_paid_limit) s
           ), '[]'::jsonb),
           'pending', coalesce((
             select jsonb_agg(s.item order by s.created_at asc, s.id)
               from (select * from items where kind = 'pending'
                      order by created_at asc, id
                      limit v_pending_limit) s
           ), '[]'::jsonb),
           'left', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_left),
             'pending_total', (select count(*) from items where kind = 'pending' and is_left),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_left
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_left
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           ),
           'right', jsonb_build_object(
             'paid_total',    (select count(*) from items where kind = 'paid'    and is_right),
             'pending_total', (select count(*) from items where kind = 'pending' and is_right),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and is_right
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and is_right
                        order by created_at asc, id
                        limit v_pending_limit) s
             ), '[]'::jsonb)
           )
         )
    into v_out;

  return v_out;
end;
$function$;

grant execute on function public.get_oripa_live_queue(integer, boolean, text, text) to anon, authenticated;

-- 5) [새 회차 초기화] — 주문·매출 기록은 그대로, 번호판·재고만 새로 시작 -----
create or replace function public.admin_reset_oripa_round(p_product_id text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id       text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_type     text;
  v_total    int := 0;
  v_start    int := 1;
  v_round    int := 1;
  v_stock    int := 0;
  v_pending  int := 0;
begin
  perform private.assert_admin(null);

  if v_id is null then
    raise exception '상품을 지정해 주세요.' using errcode = '22023';
  end if;

  select type, coalesce(total_slots, 0), coalesce(oripa_start_no, 1), coalesce(oripa_round_no, 1)
    into v_type, v_total, v_start, v_round
    from public.products where id = v_id;

  if v_type is null then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id using errcode = '22023';
  end if;
  if v_type <> 'oripa' then
    raise exception '오리파 상품에만 회차를 초기화할 수 있습니다.' using errcode = '22023';
  end if;

  perform public.expire_unpaid_orders();

  /* 아직 입금대기 중인 주문이 있으면 초기화하지 않습니다(손님이 고른 번호가 사라질 수 있음). */
  select count(*)::int into v_pending
    from public.orders o
   where o.status = 'pending_payment'
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t
                      where t.order_id = o.id and t.product_id = v_id));
  if v_pending > 0 then
    raise exception '아직 입금대기 중인 주문이 %건 있어 초기화할 수 없습니다. 잠시 뒤(최대 10분) 다시 시도해 주세요.', v_pending
      using errcode = '22023';
  end if;

  /* 번호판만 1번부터 다시 판매 가능하게 되돌립니다.
     주문(orders)·주문항목(order_items.seat_numbers)·적립금 기록은 건드리지 않습니다. */
  update public.oripa_tickets
     set status = 'available', order_id = null, held_until = null, updated_at = now()
   where product_id = v_id;

  if v_total > 0 then
    delete from public.oripa_tickets
     where product_id = v_id
       and (seat_no < v_start or seat_no > v_start + v_total - 1);
    insert into public.oripa_tickets (product_id, seat_no)
    select v_id, g from generate_series(v_start, v_start + v_total - 1) g
    on conflict (product_id, seat_no) do nothing;
  else
    delete from public.oripa_tickets where product_id = v_id;
  end if;

  update public.products
     set oripa_round_no = v_round + 1,
         oripa_round_reset_at = now(),
         updated_at = now()
   where id = v_id;

  perform private.sync_oripa_stock(v_id);
  select stock into v_stock from public.products where id = v_id;

  return jsonb_build_object(
    'product_id',  v_id,
    'round_no',    v_round + 1,
    'total_slots', v_total,
    'start_no',    v_start,
    'stock',       v_stock,
    'board',       public.get_oripa_board(v_id)
  );
end;
$function$;

grant execute on function public.admin_reset_oripa_round(text) to authenticated;

-- 6) [팔린 번호 복구] — 번호 하나를 다시 판매 가능으로, 재고 +1 ---------------
create or replace function public.admin_restore_oripa_seat(p_product_id text, p_seat_no integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id     text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_seat   int := floor(coalesce(p_seat_no, 0));
  v_type   text;
  v_status text;
  v_stock  int := 0;
begin
  perform private.assert_admin(null);

  if v_id is null then
    raise exception '상품을 지정해 주세요.' using errcode = '22023';
  end if;
  if v_seat < 1 then
    raise exception '복구할 번호를 확인해 주세요.' using errcode = '22023';
  end if;

  select type into v_type from public.products where id = v_id;
  if v_type is null then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id using errcode = '22023';
  end if;

  select status into v_status
    from public.oripa_tickets
   where product_id = v_id and seat_no = v_seat
   for update;

  if v_status is null then
    raise exception '번호판에 %번이 없습니다.', v_seat using errcode = '22023';
  end if;

  /* 팔린(sold)·입금대기(held) 번호를 판매 가능으로 되돌립니다.
     주문 기록(orders / order_items)은 그대로 두고 번호판만 다시 엽니다. */
  if v_status <> 'available' then
    update public.oripa_tickets
       set status = 'available', order_id = null, held_until = null, updated_at = now()
     where product_id = v_id and seat_no = v_seat;
  end if;

  perform private.sync_oripa_stock(v_id);
  select stock into v_stock from public.products where id = v_id;

  return jsonb_build_object(
    'product_id', v_id,
    'seat_no',    v_seat,
    'was',        v_status,
    'status',     'available',
    'stock',      v_stock,
    'board',      public.get_oripa_board(v_id)
  );
end;
$function$;

grant execute on function public.admin_restore_oripa_seat(text, integer) to authenticated;

commit;
