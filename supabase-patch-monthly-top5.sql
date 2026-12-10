-- ALL PO ONE · 오버레이 '이달의 결제 TOP 5' 월간 집계 RPC (2026-12-10 배포)
--
-- 목적: overlay-event.html 이 60초마다 POST /rest/v1/rpc/get_oripa_monthly_top5 로 불러
--       "이번 달 실제 결제 상위 5명(마스킹 이름 + 결제 금액)" 한 덩어리를 받는다.
--
-- [집계 기준]
--   1) 기간: 매월 1일 00:00 (KST) ~ 지금
--   2) 유효 결제: status ∈ (paid, opened, preparing, shipped) — 취소(cancelled)·입금대기(pending_payment) 제외
--   3) 금액: **실결제 금액**. orders.total_amount 는 place_order 가
--        total_amount = subtotal_amount − used_points + shipping_fee − coupon_discount
--      로 저장한 값이라(= 적립금 사용액이 이미 차감된 금액, 2026-12-10 44건 전수 확인).
--      따라서 적립금을 100% 쓴 주문은 total_amount = 0 이 되어 자동으로 순위에서 빠진다.
--   4) 관리자 테스트 주문(사장님 휴대폰 010-4428-0085 · 가게 번호 010-5590-1170)은 제외.
--   5) 같은 이름이라도 phone 이 다르면 다른 사람으로 센다(동명이인 분리).
--   6) 이름은 첫 글자 + 마지막 글자만 남기고 가운데를 * 로 가린다 (정인 → 정*, 이동근 → 이*근).
--   7) phone·주소·주문번호 등 개인정보는 절대 돌려주지 않는다(집계 결과 4개 컬럼만).
--
-- [실행] Supabase SQL Editor 또는 Management API 로 이 파일을 한 번 실행. 여러 번 실행해도 안전.
-- [확인] select * from public.get_oripa_monthly_top5(5);

drop function if exists public.get_oripa_monthly_top5(int);

create or replace function public.get_oripa_monthly_top5(p_limit int default 5)
returns table (rank int, masked_name text, amount bigint, order_count int)
language sql
security definer
set search_path = public
as $$
  with month_start as (
    select date_trunc('month', (now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul' as ts
  ),
  paid as (
    select
      o.customer_name,
      o.phone,
      o.paid_at,
      /* 적립금 사용액·쿠폰을 뺀 실제 결제 금액(방어적으로 한 번 더 0 미만 차단) */
      greatest(0, o.total_amount)::bigint as paid_now
    from public.orders o, month_start m
    where o.status in ('paid','opened','preparing','shipped')
      and o.paid_at >= m.ts
      and o.paid_at < (m.ts + interval '1 month')
      and o.total_amount > 0                                   /* 0원(적립금 전액결제·테스트) 제외 */
      and coalesce(o.used_points, 0) < coalesce(o.subtotal_amount, 0)   /* 적립금으로 전부 결제한 건 제외 */
      and coalesce(o.phone, '') not in ('01044280085','01055901170','01000000000')  /* 사장님·가게·더미 번호 */
  ),
  agg as (
    select
      case
        when length(btrim(customer_name)) <= 1 then '*'
        when length(btrim(customer_name)) = 2 then left(btrim(customer_name),1) || '*'
        else left(btrim(customer_name),1)
             || repeat('*', length(btrim(customer_name)) - 2)
             || right(btrim(customer_name),1)
      end as nm,
      sum(paid_now)::bigint as amt,
      count(*)::int as cnt,
      min(paid_at) as first_paid
    from paid
    group by customer_name, phone
  )
  select row_number() over (order by amt desc, first_paid asc)::int as rank,
         nm as masked_name,
         amt as amount,
         cnt as order_count
  from agg
  order by amt desc, first_paid asc
  limit greatest(1, least(coalesce(p_limit, 5), 20));
$$;

comment on function public.get_oripa_monthly_top5(int) is
  '이달의 결제 TOP N (매월 1일 00:00 KST~, 유효 결제만, 적립금 사용액 차감 후 실결제 금액, 이름 마스킹, 개인정보 비노출). 오버레이 60초 폴링용.';

grant execute on function public.get_oripa_monthly_top5(int) to anon, authenticated;
