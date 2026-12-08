-- ============================================================
-- 라이브 오버레이 · 🏆 주문 MVP Top 3 RPC
--   public.get_oripa_mvp(p_product_id text default null) → jsonb 배열
--
-- 공개(anon) 오버레이에서 호출하므로 SECURITY DEFINER 로 만들고
-- 개인정보(전화·주소·이메일·전체 실명)는 절대 반환하지 않는다.
--   - 이름: 첫 글자 + *(가운데 *) + 마지막 글자 마스킹 (예: 김*수)
--   - 유효 주문 상태: paid / opened / preparing / shipped
--     (입금대기·취소·삭제 제외, 관리자 숨김 주문 제외)
--   - p_product_id 를 넘기면 해당 상품의 오리파 티켓 기준으로 집계하고,
--     null 이면 전체 오리파 주문을 집계한다.
--   - 동일 회원(user_id)·동일 예금주명은 한 사람으로 합산한다.
--   - 누적 구수 합계 Top 3 (많은 순, 같으면 먼저 입금한 사람이 위)
-- ============================================================

create or replace function public.get_oripa_mvp(p_product_id text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_out jsonb := '[]'::jsonb;
begin
  with base as (
    select o.id,
           coalesce(o.user_id::text, 'n:' || btrim(coalesce(o.customer_name, ''))) as person,
           coalesce(nullif(btrim(coalesce(o.customer_name, '')), ''),
                    coalesce(o.depositor_name, ''), '고객')            as name,
           greatest(coalesce(o.oripa_qty, 0), coalesce(tk.qty, 0), 1)  as qty,
           coalesce(o.paid_at, o.card_paid_at, o.created_at)           as paid_at
      from public.orders o
      left join (
            select order_id, count(*)::int as qty
              from public.oripa_tickets
             where (p_product_id is null or product_id = p_product_id)
             group by order_id
          ) tk on tk.order_id = o.id
     where o.status in ('paid', 'opened', 'preparing', 'shipped')
       and coalesce(o.admin_hidden, false) = false
       and ( (p_product_id is null and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0))
          or (p_product_id is not null and coalesce(tk.qty, 0) > 0) )
  ),
  per_person as (
    select person,
           (array_agg(name order by paid_at desc nulls last))[1] as latest_name,
           sum(qty)::int  as total_qty,
           max(paid_at)   as last_paid_at
      from base
     group by person
     order by total_qty desc, last_paid_at asc
     limit 3
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', case
                         when btrim(latest_name) = '' then '고객'
                         when char_length(btrim(latest_name)) <= 2 then left(btrim(latest_name), 1) || '*'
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
