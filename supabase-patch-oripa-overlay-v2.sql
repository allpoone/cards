-- ============================================================
-- 라이브 오버레이 v2 · 힛 카운트 + 3단 주문 대기열(개봉중/개봉대기/입금대기)
--
-- 1) orders.hit_count
--    관리자가 '발송준비중'으로 넘기며 실제 발송한 힛 카드 수를 적어 두는 칸.
--    기본 0, 오버레이의 '남은 힛'은 14 - SUM(hit_count) 로 계산한다.
--
-- 2) public.get_oripa_live_queue(p_limit integer, p_v2 boolean) → jsonb (객체)
--    새 오버레이 전용. 아래를 한 번에 내려준다.
--      remaining_hits : 남은 힛 개수(기본 14 − 발송준비중/발송완료 주문의 hit_count 합, 최소 0)
--      paid           : 입금완료·미개봉 주문 최대 5건 (paid_at ASC, 먼저 입금한 순)
--      paid_total     : 입금완료 주문 전체 건수
--      pending        : 입금대기 주문 최대 2건 (created_at ASC)
--      pending_total  : 입금대기 주문 전체 건수
--    이름은 기존과 같이 첫 글자·마지막 글자만 남기고 가운데를 *로 가린다.
--    (전화·주소·이메일·전체 실명은 반환하지 않는다.)
--
--    ※ 기존 1-인자 함수 get_oripa_live_queue(integer)는 배열을 그대로 돌려주도록
--      남겨 둔다. 지금 라이브(gh-pages)에 떠 있는 이전 오버레이가 그 함수를 쓰기 때문에,
--      새 객체 형식은 p_v2 = true 로 부를 때만 돌려준다.
-- ============================================================

alter table public.orders
  add column if not exists hit_count integer not null default 0;

comment on column public.orders.hit_count is
  '오리파 개봉에서 실제로 나온 힛 카드 수. 발송준비중 전환 시 관리자가 입력. 오버레이 남은 힛 = 14 - SUM(hit_count) (status in preparing/shipped)';

create or replace function public.get_oripa_live_queue(p_limit integer, p_v2 boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_paid_limit    int := 5;   -- 맨 위 개봉중 1건 + 개봉대기 4건
  v_pending_limit int := 2;   -- 맨 밑 입금대기 2건
  v_hits          int := 14;
  v_out           jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  -- 남은 힛: 기본 14개 − 발송준비중/발송완료로 넘어간 오리파 주문의 hit_count 합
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
  paid as (
    select o.id,
           o.created_at,
           coalesce(o.paid_at, o.created_at) as paid_at,
           case
             when btrim(coalesce(o.customer_name, '')) = '' then '고객'
             when char_length(btrim(o.customer_name)) <= 2
               then left(btrim(o.customer_name), 1) || '*'
             else left(btrim(o.customer_name), 1)
                  || repeat('*', char_length(btrim(o.customer_name)) - 2)
                  || right(btrim(o.customer_name), 1)
           end as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats
      from public.orders o
      left join tickets tk on tk.order_id = o.id
     where o.status = 'paid'
       and coalesce(o.oripa_opened, false) = false
       and coalesce(o.admin_hidden, false) = false
       and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
  ),
  pend as (
    select o.id,
           o.created_at,
           case
             when btrim(coalesce(o.customer_name, '')) = '' then '고객'
             when char_length(btrim(o.customer_name)) <= 2
               then left(btrim(o.customer_name), 1) || '*'
             else left(btrim(o.customer_name), 1)
                  || repeat('*', char_length(btrim(o.customer_name)) - 2)
                  || right(btrim(o.customer_name), 1)
           end as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1) as qty,
           coalesce(tk.seats, '{}'::int[]) as seats
      from public.orders o
      left join tickets tk on tk.order_id = o.id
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

revoke all on function public.get_oripa_live_queue(integer, boolean) from public;
grant execute on function public.get_oripa_live_queue(integer, boolean) to anon, authenticated;
