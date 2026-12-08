-- ============================================================
-- 라이브 오버레이 · 반반(5만원 오리파 / 3만원 이브이오리파) 분리 패치
--   1) get_oripa_live_queue(p_limit, p_v2, p_right_product_id)
--   2) get_oripa_mvp(p_product_id)  — 상품별(좌/우) 집계로 확장
--
--  · 기존 2인자 get_oripa_live_queue(p_limit, p_v2)는 그대로 둔다(호환).
--  · 새 3인자 함수는 p_right_product_id(오른쪽 이브이오리파 상품)를 받아
--    주문을 left / right 로 나눠서 돌려준다.
--       right = 오리파 티켓의 product_id 가 오른쪽 상품이거나,
--               주문 단가(oripa_amount / oripa_qty)가 오른쪽 상품 가격인 주문
--       left  = 그 밖의 모든 오리파 주문(기존 2만원 오리파 등 이전 주문 포함)
--  · 각 주문 항목에 product_id · unit_price 를 함께 반환한다.
--  · 개인정보(전화·주소·이메일·전체 실명)는 반환하지 않는다(이름 마스킹 유지).
-- ============================================================

create or replace function public.get_oripa_live_queue(
  p_limit integer,
  p_v2 boolean,
  p_right_product_id text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_paid_limit    int := least(greatest(coalesce(p_limit, 5), 1), 8);
  v_pending_limit int := 2;
  v_hits          int := 14;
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
           case
             when btrim(coalesce(o.customer_name, '')) = '' then '고객'
             when char_length(btrim(o.customer_name)) <= 2
               then left(btrim(o.customer_name), 1) || '*'
             else left(btrim(o.customer_name), 1)
                  || repeat('*', char_length(btrim(o.customer_name)) - 2)
                  || right(btrim(o.customer_name), 1)
           end as name,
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
           )) as is_right
      from base b
  ),
  items as (
    select f.id,
           f.kind,
           f.is_right,
           f.paid_at,
           f.created_at,
           jsonb_build_object(
             'name',       f.name,
             'qty',        f.qty,
             'seats',      to_jsonb(f.seats),
             'status',     case when f.kind = 'paid' then 'paid' else 'pending' end,
             'created_at', f.created_at,
             'paid_at',    f.paid_at,
             'product_id', case when f.is_right then v_right_id else null end,
             'unit_price', f.unit_price
           ) as item
      from (
        select id, created_at, paid_at, name, qty, seats, unit_price, is_right,
               case when status = 'paid' then 'paid' else 'pending' end as kind
          from flagged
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
             'paid_total',    (select count(*) from items where kind = 'paid'    and not is_right),
             'pending_total', (select count(*) from items where kind = 'pending' and not is_right),
             'paid', coalesce((
               select jsonb_agg(s.item order by s.paid_at asc, s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'paid' and not is_right
                        order by paid_at asc, created_at asc, id
                        limit v_paid_limit) s
             ), '[]'::jsonb),
             'pending', coalesce((
               select jsonb_agg(s.item order by s.created_at asc, s.id)
                 from (select * from items
                        where kind = 'pending' and not is_right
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

revoke all on function public.get_oripa_live_queue(integer, boolean, text) from public;
grant execute on function public.get_oripa_live_queue(integer, boolean, text) to anon, authenticated;


-- ============================================================
-- 🏆 주문 MVP — 상품별(좌/우) 집계
--   · p_product_id = null  → 전체 오리파 주문 (기존과 동일)
--   · p_product_id = 오른쪽(3만원 이브이오리파) 상품 → 오른쪽 주문만
--   · 그 밖의 상품 id(왼쪽 5만원 오리파) → 오른쪽으로 분류되지 않은 모든 주문
--     (기존 2만원 오리파 등 이전 주문 포함 — 대기열 왼쪽 열과 같은 기준)
-- ============================================================

create or replace function public.get_oripa_mvp(p_product_id text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_right_id    text;
  v_right_price int;
  v_is_right    boolean := false;
  v_out         jsonb := '[]'::jsonb;
begin
  select p.id, p.price into v_right_id, v_right_price
    from public.products p
   where p.type = 'oripa'
     and p.price = 30000
     and coalesce(p.is_hidden, false) = false
   order by p.sort_order asc nulls last
   limit 1;

  if v_right_id is not null and p_product_id is not null then
    v_is_right := (p_product_id = v_right_id);
  end if;

  with tickets as (
    select order_id,
           count(*)::int                  as qty,
           array_agg(distinct product_id) as pids
      from public.oripa_tickets
     where order_id is not null
     group by order_id
  ),
  base as (
    select o.id,
           coalesce(o.user_id::text, 'n:' || btrim(coalesce(o.customer_name, ''))) as person,
           coalesce(nullif(btrim(coalesce(o.customer_name, '')), ''),
                    coalesce(o.depositor_name, ''), '고객')                      as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1)            as qty,
           coalesce(o.paid_at, o.card_paid_at, o.created_at)                     as paid_at,
           case
             when coalesce(o.oripa_qty, 0) > 0 and coalesce(o.oripa_amount, 0) > 0
               then round(o.oripa_amount::numeric / o.oripa_qty)::int
           end as unit_price,
           tk.pids
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where o.status in ('paid', 'opened', 'preparing', 'shipped')
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  ),
  flagged as (
    select b.*,
           (v_right_id is not null and (
              (b.pids is not null and v_right_id = any(b.pids))
              or (b.unit_price is not null and v_right_price is not null and b.unit_price = v_right_price)
           )) as is_right
      from base b
  ),
  per_person as (
    select person,
           (array_agg(name order by paid_at desc nulls last))[1] as latest_name,
           sum(qty)::int  as total_qty,
           max(paid_at)   as last_paid_at
      from flagged f
     where p_product_id is null
        or (v_is_right and f.is_right)
        or (not v_is_right and not f.is_right)
     group by person
     order by sum(qty) desc, max(paid_at) asc
     limit 3
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', case
                         when btrim(latest_name) = '' then '고객'
                         when char_length(btrim(latest_name)) <= 2
                           then left(btrim(latest_name), 1) || '*'
                         else left(btrim(latest_name), 1)
                              || repeat('*', char_length(btrim(latest_name)) - 2)
                              || right(btrim(latest_name), 1)
                       end,
               'qty', total_qty
             )
             order by total_qty desc, last_paid_at asc
           ),
           '[]'::jsonb
         )
    into v_out
    from per_person;

  return v_out;
end;
$function$;

revoke all on function public.get_oripa_mvp(text) from public;
grant execute on function public.get_oripa_mvp(text) to anon, authenticated;
