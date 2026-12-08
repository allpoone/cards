-- ─────────────────────────────────────────────────────────────
-- 오버레이 실시간 주문 대기열 · 현재 진행자 이름을 마스킹 없이 전체 표시
--   (2026-12-07) 기존 함수는 '이*근' / '김*' 처럼 가운데를 별표로 가렸다.
--   이 패치를 적용하면 주문서에 적힌 이름이 글자 수와 관계없이 그대로 나온다.
--   대상: get_oripa_live_queue(4개 시그니처) + get_oripa_live_queue_one
--   빈 이름만 '고객'으로 대체한다.
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 10);
  v_out   jsonb := '[]'::jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', coalesce(nullif(btrim(r.name), ''), '고객'),
               'qty', r.qty,
               'seats', to_jsonb(r.seats),
               'status', 'paid',
               'created_at', r.created_at,
               'paid_at', r.paid_at
             )
             order by r.paid_at asc, r.created_at asc
           ),
           '[]'::jsonb
         )
    into v_out
    from (
      select o.customer_name as name,
             o.created_at,
             coalesce(o.paid_at, o.created_at) as paid_at,
             greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
             coalesce(tk.seats, '{}'::int[]) as seats
        from public.orders o
        left join (
              select order_id,
                     count(*)::int as qty,
                     array_agg(seat_no order by seat_no) as seats
                from public.oripa_tickets
               where order_id is not null
               group by order_id
            ) tk on tk.order_id = o.id
       where o.status = 'paid'
         and coalesce(o.oripa_opened, false) = false
         and coalesce(o.admin_hidden, false) = false
         and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       order by coalesce(o.paid_at, o.created_at) asc
       limit v_limit
    ) r;

  return v_out;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := 5;
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_out           jsonb;
begin
  perform public.expire_unpaid_orders();

  select greatest(0, 14 - coalesce(sum(greatest(coalesce(o.hit_count, 0), 0)), 0))
    into v_hits
    from public.orders o
   where o.status in ('preparing', 'shipped')
     and (coalesce(o.oripa_qty, 0) > 0
          or exists (select 1 from public.oripa_tickets t where t.order_id = o.id));

  with tickets as (
    select order_id,
           count(*)::int                      as qty,
           array_agg(seat_no order by seat_no) as seats
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  onums as (
    select oi.order_id,
           array_agg(s.seat order by s.seat)::int[] as nums
      from public.order_items oi
      cross join lateral unnest(coalesce(oi.seat_numbers, '{}'::int[])) as s(seat)
     group by oi.order_id
  ),
  paid as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           coalesce(nullif(btrim(o.customer_name), ''), '고객') as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           coalesce(no.nums, tk.seats, '{}'::int[]) as numbers
      from public.orders o
      left join tickets tk on tk.order_id = o.id
      left join onums no on no.order_id = o.id
     where o.status = 'paid'
       and coalesce(o.oripa_opened, false) = false
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  ),
  pend as (
    select o.id,
           o.created_at,
           coalesce(nullif(btrim(o.customer_name), ''), '고객') as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats,
           coalesce(no.nums, tk.seats, '{}'::int[]) as numbers
      from public.orders o
      left join tickets tk on tk.order_id = o.id
      left join onums no on no.order_id = o.id
     where o.status = 'pending_payment'
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
           'paid_total', (select count(*) from paid),
           'paid', coalesce((
             select jsonb_agg(
                      jsonb_build_object(
                        'name', p.name,
                        'qty', p.qty,
                        'seats', to_jsonb(p.seats),
                        'numbers', to_jsonb(p.numbers),
                        'status', 'paid',
                        'created_at', p.created_at,
                        'paid_at', p.paid_at
                      )
                      order by p.paid_at asc, p.created_at asc, p.id
                    )
               from (select * from paid
                      order by paid_at asc, created_at asc
                      limit v_paid_limit) p
           ), '[]'::jsonb),
           'pending_total', (select count(*) from pend),
           'pending', coalesce((
             select jsonb_agg(
                      jsonb_build_object(
                        'name', p.name,
                        'qty', p.qty,
                        'seats', to_jsonb(p.seats),
                        'numbers', to_jsonb(p.numbers),
                        'status', 'pending',
                        'created_at', p.created_at
                      )
                      order by p.created_at asc, p.id
                    )
               from (select * from pend
                      order by created_at asc
                      limit v_pending_limit) p
           ), '[]'::jsonb)
         )
    into v_out;

  return v_out;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_left_id       text;
  v_left_price    int;
  v_right_id      text := nullif(btrim(coalesce(p_right_product_id, '')), '');
  v_right_price   int;
  v_out           jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  -- 오른쪽 상품을 넘기지 않았으면 공개된 3만원 오리파 상품을 자동으로 찾는다.
  if v_right_id is null then
    select p.id into v_right_id
      from public.products p
     where p.type = 'oripa'
       and p.price = 30000
       and coalesce(p.is_hidden, false) = false
     order by p.sort_order asc nulls last
     limit 1;
  end if;
  if v_right_id is not null then
    select p.price into v_right_price from public.products p where p.id = v_right_id;
  end if;

  -- 왼쪽 상품 = 공개된 5만원 오리파 상품. 이 상품(티켓 product_id / 단가)에
  -- 걸리지 않는 오리파 주문은 예전 판(2만원 등)으로 보고 대기열에서 뺀다.
  select p.id, p.price into v_left_id, v_left_price
    from public.products p
   where p.type = 'oripa'
     and p.price = 50000
     and coalesce(p.is_hidden, false) = false
   order by p.sort_order asc nulls last
   limit 1;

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
           )) as is_left_raw
      from base b
  ),
  scoped as (
    -- 오른쪽이 우선(두 상품이 섞인 주문은 오른쪽 한 번만). 어느 쪽에도 걸리지
    -- 않는 주문(예전 2만원 오리파 등)은 in_split = false 로 버린다.
    select f.*,
           (f.is_left_raw and not f.is_right) as is_left,
           (f.is_right or f.is_left_raw)      as in_split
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
             'status',     case when f.kind = 'paid' then 'paid' else 'pending' end,
             'created_at', f.created_at,
             'paid_at',    f.paid_at,
             'product_id', case when f.is_right then v_right_id else v_left_id end,
             'unit_price', f.unit_price
           ) as item
      from (
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right, is_left,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from scoped
         where in_split
      ) f
  )
  select jsonb_build_object(
           'remaining_hits', v_hits,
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

CREATE OR REPLACE FUNCTION public.get_oripa_live_queue(p_limit integer, p_v2 boolean, p_right_product_id text, p_left_product_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
  v_left_id       text := nullif(btrim(coalesce(p_left_product_id, '')), '');
  v_left_price    int;
  v_right_id      text := nullif(btrim(coalesce(p_right_product_id, '')), '');
  v_right_price   int;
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
    select p.price into v_right_price from public.products p where p.id = v_right_id;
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
    select p.price into v_left_price from public.products p where p.id = v_left_id;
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
           )) as is_left_raw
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
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right, is_left,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from scoped
         where in_split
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

CREATE OR REPLACE FUNCTION public.get_oripa_live_queue_one(p_product_id text, p_limit integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id            text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_paid_limit    int  := least(greatest(coalesce(p_limit, 6), 1), 8);
  v_pending_limit int  := 2;
  v_price         int;
  v_out           jsonb;
begin
  if v_id is null then
    return jsonb_build_object('product_id', null, 'paid_total', 0, 'pending_total', 0,
                              'paid', '[]'::jsonb, 'pending', '[]'::jsonb);
  end if;

  perform public.expire_unpaid_orders();

  select p.price into v_price from public.products p where p.id = v_id;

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
    -- ① 이 상품의 번호(티켓/주문항목)를 고른 주문
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where b.pids is not null and v_id = any(b.pids)
    union
    -- ② 상품 ID가 아예 없는 옛 주문만 단가로 붙인다 (같은 가격의 공개 오리파가 이 상품 하나일 때만)
    select b.id, b.created_at, b.paid_at, b.status, b.name, b.qty, b.seats, b.unit_price
      from base b
     where (b.pids is null or cardinality(b.pids) = 0)
       and b.unit_price is not null and v_price is not null and b.unit_price = v_price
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
