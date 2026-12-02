-- ============================================================
-- 라이브 오버레이 · 실시간 주문 대기열 RPC
--   public.get_oripa_live_queue(p_limit int default 6) → jsonb 배열
--
-- 공개(anon) 오버레이에서 호출하므로 SECURITY DEFINER 로 만들고
-- 개인정보(전화·주소·이메일·전체 실명)는 절대 반환하지 않는다.
--   - 이름: 첫 글자 + * + (가운데 *) + 마지막 글자로 마스킹
--   - 오리파 구매 구수, 선택 번호, 상태(paid/pending), 접수 시각만 반환
--   - 입금대기(pending_payment)·입금완료(paid)만, 접수순 최대 6건
--   - 발송완료/취소 처리되면 자동으로 빠진다.
-- 관리자에서 숨긴 주문(admin_hidden)은 대기열에도 올리지 않는다.
-- ============================================================

create or replace function public.get_oripa_live_queue(p_limit integer default 6)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 10);
  v_out   jsonb := '[]'::jsonb;
begin
  -- 미입금 만료 주문을 먼저 정리해 대기열에 유령 주문이 남지 않게 한다.
  perform public.expire_unpaid_orders();

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', case
                         when r.name is null or btrim(r.name) = '' then '고객'
                         when char_length(btrim(r.name)) = 1 then left(btrim(r.name), 1) || '*'
                         when char_length(btrim(r.name)) = 2 then left(btrim(r.name), 1) || '*'
                         else left(btrim(r.name), 1)
                              || repeat('*', char_length(btrim(r.name)) - 2)
                              || right(btrim(r.name), 1)
                       end,
               'qty', r.qty,
               'seats', to_jsonb(r.seats),
               'status', case when r.status = 'paid' then 'paid' else 'pending' end,
               'created_at', r.created_at
             )
             order by r.created_at asc
           ),
           '[]'::jsonb
         )
    into v_out
    from (
      select o.customer_name as name,
             o.created_at,
             o.status,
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
       where o.status in ('pending_payment', 'paid')
         and coalesce(o.admin_hidden, false) = false
         and (coalesce(o.oripa_qty, 0) > 0 or coalesce(tk.qty, 0) > 0)
       order by o.created_at asc
       limit v_limit
    ) r;

  return v_out;
end;
$function$;

revoke all on function public.get_oripa_live_queue(integer) from public;
grant execute on function public.get_oripa_live_queue(integer) to anon, authenticated;
