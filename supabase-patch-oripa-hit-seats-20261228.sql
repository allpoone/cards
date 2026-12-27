-- ══════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 오리파 힛 번호 표시 (2026-12-28)
--   관리자 [배송준비중]에서 '힛 개수(0/1/2/3개)' 대신 주문 때 고른 '번호'를 골라
--   힛(HIT) 번호를 번호판에 표시하고, 손님 구매하기 번호판에서도 그 번호를
--   👑 힛 카드로 보여 줍니다.
--
--   1) public.oripa_tickets.is_hit boolean not null default false
--        · 관리자가 [배송준비중]으로 넘길 때 고른 힛 번호만 true
--   2) public.orders.hit_seats jsonb not null default '[]'::jsonb
--        · [{ "product_id": "db-...", "seat_no": 27 }, ...] — 그 주문에서 나온 힛 번호
--   3) public.order_json — 응답에 hit_seats 추가 (관리자 목록·주문 카드에서 확인)
--   4) public.get_oripa_board — seats 각 항목에 'h' (is_hit) 추가
--        · seats: [{ "n": 27, "s": "sold", "h": true }, ...]
--   5) public.update_order_status(…, p_hit_seats jsonb default null)
--        · [배송준비중] 전환 때 p_hit_seats 를 받아 이 주문의 oripa_tickets.is_hit 갱신
--          (선택한 번호 true, 같은 주문의 미선택 번호 false) + orders.hit_seats 저장
--        · p_hit_seats 는 [{product_id, seat_no}] 또는 [27, 89] 둘 다 받습니다.
--   6) admin_reset_oripa_round · admin_restore_oripa_seat · private.restore_order_stock ·
--      trg_orders_oripa_seats — 번호가 풀리거나 회차를 초기화할 때 is_hit = false
--
--   ⚠ 아직 실 DB 에 실행하지 않았습니다. (도안 확정 후 Supabase SQL Editor 에서 1회 실행)
--   여러 번 실행해도 안전합니다.
-- ══════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) 칸 추가 ───────────────────────────────────────────────
alter table public.oripa_tickets
  add column if not exists is_hit boolean not null default false;

comment on column public.oripa_tickets.is_hit is
  '오리파 힛(HIT) 번호 — 관리자가 [배송준비중]에서 그 주문의 번호를 골라 true 로 표시. 손님 번호판에서 👑 힛 카드로 보입니다.';

alter table public.orders
  add column if not exists hit_seats jsonb not null default '[]'::jsonb;

comment on column public.orders.hit_seats is
  '이 주문에서 나온 힛 번호 — [{"product_id":"db-...","seat_no":27}, ...]. [배송준비중] 전환 때 선택한 번호.';

-- ── 2) 주문 JSON (hit_seats 추가) ────────────────────────────
create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
select jsonb_build_object(
  'order_no', o.order_no,
  'status', o.status,
  'admin_hidden', coalesce(o.admin_hidden, false),
  'created_at', o.created_at,
  'updated_at', o.updated_at,
  'paid_at', o.paid_at,
  'shipped_at', o.shipped_at,
  'cancelled_at', o.cancelled_at,
  'total_amount', o.total_amount,
  'subtotal_amount', o.subtotal_amount,
  'shipping_fee', o.shipping_fee,
  'shipping_company', o.shipping_company,
  'tracking_no', o.tracking_no,
  'shipping_refunded', coalesce(o.shipping_refunded, false),
  'shipping_refunded_at', o.shipping_refunded_at,
  'has_regular', coalesce(o.has_regular, false),
  'regular_amount', o.regular_amount,
  'oripa_miss_reward', o.oripa_miss_reward,
  'oripa_qty', coalesce(o.oripa_qty, 0),
  'oripa_amount', coalesce(o.oripa_amount, 0),
  'miss_points', coalesce(o.miss_points, 0),
  'miss_points_awarded', coalesce(o.miss_points_awarded, false),
  'miss_points_awarded_at', o.miss_points_awarded_at,
  'oripa_opened', coalesce(o.oripa_opened, false),
  'oripa_opened_at', o.oripa_opened_at,
  'bonus_points', coalesce(o.bonus_points, 0),
  'bonus_slots', coalesce(o.bonus_slots, 0),
  'bonus_points_awarded', coalesce(o.bonus_points_awarded, false),
  'bonus_points_awarded_at', o.bonus_points_awarded_at,
  'used_points', o.used_points,
  'earned_points', o.earned_points,
  'points_awarded', o.points_awarded,
  'coupon_id', o.coupon_id,
  'coupon_discount', coalesce(o.coupon_discount, 0),
  'payment_method', coalesce(o.payment_method, 'bank'),
  'payapp_mul_no', o.payapp_mul_no,
  'payapp_pay_type', o.payapp_pay_type,
  'payapp_csturl', o.payapp_csturl,
  'card_paid_at', o.card_paid_at,
  'customer_name', o.customer_name,
  'depositor_name', o.depositor_name,
  'phone', o.phone,
  'postcode', o.postcode,
  'address', o.address,
  'address_detail', o.address_detail,
  'memo', o.memo,
  'user_id', o.user_id,
  'is_member', (o.user_id is not null),
  'expires_at', case when o.status = 'pending_payment'
    then o.created_at + interval '10 minutes'
    else null end,
  'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'product_id', i.product_id,
      'product_name', i.product_name,
      'product_type', (select p.type from public.products p where p.id = i.product_id),
      'unit_price', i.unit_price,
      'qty', i.qty,
      'line_total', i.line_total,
      'seat_numbers', coalesce(i.seat_numbers, '{}'::int[]),
      'oripa_miss_reward_enabled', coalesce(i.oripa_miss_reward_enabled, true),
      'oripa_miss_reward_amount', coalesce(i.oripa_miss_reward_amount, 0)
    ) order by i.id)
    from public.order_items i
    where i.order_id = o.id
  ), '[]'::jsonb)
)
-- jsonb_build_object 는 한 번에 100개 인자까지만 받아, 힛 개수·당첨 결과·힛 번호는 따로 붙입니다.
|| jsonb_build_object(
     'hit_count', coalesce(o.hit_count, 0),
     'oripa_result', o.oripa_result,
     'hit_seats', coalesce(o.hit_seats, '[]'::jsonb)
   )
from public.orders o
where o.id = p_id;
$function$;

-- ── 3) 번호판 조회 — seats 각 항목에 'h' (힛 여부) 추가 ──────
CREATE OR REPLACE FUNCTION public.get_oripa_board(p_product_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    select t.seat_no, t.status, coalesce(t.is_hit, false) as is_hit
      from public.oripa_tickets t
     where t.product_id = v_id
       and (v_reset is null
            or t.order_id is null
            or exists (select 1 from public.orders o
                        where o.id = t.order_id and o.created_at >= v_reset))
  )
  select coalesce(jsonb_agg(jsonb_build_object('n', seat_no, 's', status, 'h', is_hit) order by seat_no), '[]'::jsonb)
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

  /* 상위 힛 3 당첨자는 닉네임 우선 — 저장값이 예전 사이트 아이디여도 회원 닉네임으로 바꿔 내려 준다 */
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'name', coalesce(elem->>'name', ''),
             'nickname', coalesce(
               nullif(btrim(coalesce(elem->>'nickname', '')), ''),
               private.member_nickname_by_login(elem->>'username'),
               ''
             ),
             'username', coalesce(
               nullif(btrim(coalesce(elem->>'nickname', '')), ''),
               private.member_nickname_by_login(elem->>'username'),
               nullif(btrim(coalesce(elem->>'username', '')), ''),
               ''
             )
           ) order by ord
         ), '[]'::jsonb)
    into v_top_hits
    from jsonb_array_elements(coalesce(
           (select p.top_hits from public.products p where p.id = v_id), '[]'::jsonb
         )) with ordinality as t(elem, ord)
   where ord <= 3;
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

-- ── 4) 주문 상태 변경 + 힛 번호 저장 (p_hit_seats 추가) ──────
--    인자가 늘어나므로 기존 7개 인자 함수를 지우고 다시 만듭니다.
--    (기존 호출은 default 로 그대로 동작합니다)
drop function if exists public.update_order_status(text, text, text, text, text, integer, text);

create or replace function public.update_order_status(
  p_order_no text,
  p_status text,
  p_pin text default null,
  p_shipping_company text default null,
  p_tracking_no text default null,
  p_hit_count integer default null,
  p_prize_note text default null,
  p_hit_seats jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order        public.orders;
  v_company      text := nullif(btrim(coalesce(p_shipping_company, '')), '');
  v_tracking     text := nullif(btrim(coalesce(p_tracking_no, '')), '');
  v_hit          integer := p_hit_count;
  v_note_set     boolean := p_prize_note is not null;
  v_note         text := nullif(btrim(coalesce(p_prize_note, '')), '');
  v_seats_set    boolean := p_hit_seats is not null;
  v_hit_seats    jsonb := '[]'::jsonb;
  v_seat_count   integer := 0;
begin
  perform private.assert_admin(p_pin);

  if p_status not in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped', 'cancelled') then
    raise exception '알 수 없는 주문 상태입니다: %', p_status using errcode = '22023';
  end if;

  if v_hit is not null then
    if p_status not in ('opened', 'preparing', 'shipped') then
      raise exception '힛 개수는 [개봉완료]·[발송준비중]·[발송완료]로 바꿀 때만 저장할 수 있습니다.' using errcode = '22023';
    end if;
    if v_hit < 0 or v_hit > 200 then
      raise exception '힛 개수는 0~200 사이로 넣어 주세요. (입력: %)', v_hit using errcode = '22023';
    end if;
  end if;

  if v_seats_set then
    if p_status not in ('opened', 'preparing', 'shipped', 'cancelled') then
      raise exception '힛 번호는 [개봉완료]·[배송준비중]·[배송완료]로 바꿀 때만 저장할 수 있습니다.' using errcode = '22023';
    end if;
    if jsonb_typeof(p_hit_seats) <> 'array' then
      raise exception '힛 번호는 배열로 보내 주세요.' using errcode = '22023';
    end if;
  end if;

  if v_note is not null and char_length(v_note) > 200 then
    raise exception '당첨 상품 메모는 200자까지 쓸 수 있습니다. (입력: %자)', char_length(v_note) using errcode = '22023';
  end if;

  if p_status = 'cancelled' then
    perform set_config('apo.admin_cancel', 'on', true);
  end if;

  select * into v_order
    from public.orders
   where order_no = btrim(p_order_no)
   for update;

  if not found then
    raise exception '주문을 찾을 수 없습니다: %', p_order_no using errcode = '22023';
  end if;

  if v_order.status = 'cancelled' and p_status <> 'cancelled' then
    raise exception '취소된 주문은 되돌릴 수 없습니다. 재고를 확인 후 새 주문으로 받아 주세요.'
      using errcode = '22023';
  end if;

  /* 힛 번호 정리 — [{product_id, seat_no}] 또는 [27, 89] 모두 받아
     이 주문의 주문항목에 실제로 있는 번호인지 확인하고 [{product_id, seat_no}] 로 맞춥니다. */
  if v_seats_set and p_status <> 'cancelled' then
    with elems as (
      select elem,
             case when jsonb_typeof(elem) = 'object'
                  then nullif(btrim(coalesce(elem ->> 'product_id', '')), '')
                  else null end as pid,
             case when jsonb_typeof(elem) = 'object'
                  then floor(coalesce((elem ->> 'seat_no')::numeric, 0))::int
                  else floor(coalesce(elem #>> '{}', '0')::numeric, 0)::int end as sn
        from jsonb_array_elements(p_hit_seats) elem
    ),
    resolved as (
      select coalesce(e.pid,
               (select i.product_id
                  from public.order_items i
                 where i.order_id = v_order.id
                   and e.sn = any(coalesce(i.seat_numbers, '{}'::int[]))
                 order by i.id
                 limit 1)
             ) as pid,
             e.sn
        from elems e
    )
    select coalesce(jsonb_agg(jsonb_build_object('product_id', pid, 'seat_no', sn) order by pid, sn), '[]'::jsonb),
           count(*)::int
      into v_hit_seats, v_seat_count
      from (select distinct pid, sn from resolved where sn > 0 and pid is not null) x;

    if exists (
      select 1
        from jsonb_array_elements(v_hit_seats) e
       where not exists (
         select 1
           from public.oripa_tickets t
          where t.order_id = v_order.id
            and t.product_id = e ->> 'product_id'
            and t.seat_no = (e ->> 'seat_no')::int
       )
    ) then
      raise exception '이 주문에서 고른 번호가 아닙니다.' using errcode = '22023';
    end if;

    if v_hit is not null and v_hit <> v_seat_count then
      raise exception '힛 개수(%)와 선택한 번호 수(%)가 다릅니다.', v_hit, v_seat_count using errcode = '22023';
    end if;
  elsif v_seats_set and p_status = 'cancelled' then
    v_hit_seats := '[]'::jsonb;
    v_seat_count := 0;
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.restore_order_stock(v_order.id);
  end if;

  /* 힛 번호 표시 — 이 주문의 번호는 모두 false 로 되돌린 뒤 선택한 번호만 true */
  if v_seats_set and p_status <> 'cancelled' then
    update public.oripa_tickets
       set is_hit = false,
           updated_at = now()
     where order_id = v_order.id
       and is_hit = true;

    update public.oripa_tickets t
       set is_hit = true,
           updated_at = now()
      from jsonb_array_elements(v_hit_seats) e
     where t.order_id = v_order.id
       and t.product_id = e ->> 'product_id'
       and t.seat_no = (e ->> 'seat_no')::int;
  end if;

  update public.orders
     set status = p_status,
         shipping_company = case when v_company is null then shipping_company else v_company end,
         tracking_no = case when v_tracking is null then tracking_no else v_tracking end,
         hit_count = case
                       when p_status = 'cancelled' then 0
                       when v_hit is not null then v_hit
                       when v_seats_set then v_seat_count
                       else coalesce(hit_count, 0)
                     end,
         hit_seats = case
                       when p_status = 'cancelled' then '[]'::jsonb
                       when v_seats_set then v_hit_seats
                       else coalesce(hit_seats, '[]'::jsonb)
                     end,
         prize_note = case when v_note_set then v_note else prize_note end,
         paid_at = case
                     when p_status in ('paid', 'opened', 'preparing', 'shipped') then coalesce(paid_at, now())
                     else paid_at
                   end,
         shipped_at = case
                        when p_status = 'shipped' then coalesce(shipped_at, now())
                        else shipped_at
                      end,
         cancelled_at = case
                          when p_status = 'cancelled' then coalesce(cancelled_at, now())
                          else cancelled_at
                        end,
         oripa_opened = case
                          when p_status in ('opened', 'preparing', 'shipped')
                           and coalesce(oripa_qty, 0) > 0 then true
                          else oripa_opened
                        end,
         oripa_opened_at = case
                             when p_status in ('opened', 'preparing', 'shipped')
                              and coalesce(oripa_qty, 0) > 0 then coalesce(oripa_opened_at, now())
                             else oripa_opened_at
                           end,
         updated_at = now()
   where id = v_order.id;

  if p_status in ('paid', 'shipped') then
    perform private.award_order_points(v_order.id);
    perform private.refund_shipping_for_bundle(v_order.user_id);
  end if;

  if p_status = 'cancelled' and v_order.status <> 'cancelled' then
    perform private.refund_order_points(v_order.id);
    perform private.revoke_order_points(v_order.id);
  end if;

  return public.order_json(v_order.id)
    || jsonb_build_object(
         'prize_note',
         case when v_note_set then coalesce(v_note, '') else coalesce(v_order.prize_note, '') end
       );
end;
$function$;

comment on function public.update_order_status(text, text, text, text, text, integer, text, jsonb) is
  '관리자 주문 상태 변경. p_hit_count(힛 개수, 0~200) · p_prize_note(당첨 상품/발송 메모) · p_hit_seats(힛 번호 [{product_id,seat_no}] 또는 [번호])는 넘길 때만 저장합니다.';

grant execute on function public.update_order_status(text, text, text, text, text, integer, text, jsonb)
  to anon, authenticated;

-- ── 5) [새 회차 초기화] — is_hit 도 false 로 ──────────────────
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
  v_bonus    jsonb := null;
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
     set status = 'available', order_id = null, held_until = null, is_hit = false, updated_at = now()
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

  /* 연결된 선착순 적립금도 이번 회차와 함께 0구부터 새로 셉니다.
     (이미 지급한 적립금·지급 내역은 회수하지 않고 그대로 둡니다) */
  update public.oripa_bonus_programs
     set awarded_slots = 0,
         started_at    = now(),
         updated_at    = now()
   where product_id = v_id;

  select jsonb_build_object(
           'active', b.is_active,
           'total_slots', b.total_slots,
           'points_per_slot', b.points_per_slot,
           'awarded_slots', b.awarded_slots,
           'remaining', greatest(0, b.total_slots - b.awarded_slots),
           'started_at', b.started_at
         )
    into v_bonus
    from public.oripa_bonus_programs b
   where b.product_id = v_id;

  perform private.sync_oripa_stock(v_id);
  select stock into v_stock from public.products where id = v_id;

  return jsonb_build_object(
    'product_id',  v_id,
    'round_no',    v_round + 1,
    'total_slots', v_total,
    'start_no',    v_start,
    'stock',       v_stock,
    'bonus',       v_bonus,
    'board',       public.get_oripa_board(v_id)
  );
end;
$function$;

grant execute on function public.admin_reset_oripa_round(text) to authenticated;

-- ── 6) [팔린 번호 복구] — is_hit 도 false 로 ──────────────────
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
  v_hit    boolean := false;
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

  select status, coalesce(is_hit, false) into v_status, v_hit
    from public.oripa_tickets
   where product_id = v_id and seat_no = v_seat
   for update;

  if v_status is null then
    raise exception '번호판에 %번이 없습니다.', v_seat using errcode = '22023';
  end if;

  /* 팔린(sold)·입금대기(held) 번호를 판매 가능으로 되돌립니다.
     주문 기록(orders / order_items)은 그대로 두고 번호판만 다시 엽니다. */
  if v_status <> 'available' or v_hit then
    update public.oripa_tickets
       set status = 'available', order_id = null, held_until = null, is_hit = false, updated_at = now()
     where product_id = v_id and seat_no = v_seat;
  end if;

  perform private.sync_oripa_stock(v_id);
  select stock into v_stock from public.products where id = v_id;

  return jsonb_build_object(
    'product_id', v_id,
    'seat_no',    v_seat,
    'was',        v_status,
    'was_hit',    v_hit,
    'status',     'available',
    'stock',      v_stock,
    'board',      public.get_oripa_board(v_id)
  );
end;
$function$;

grant execute on function public.admin_restore_oripa_seat(text, integer) to authenticated;

-- ── 7) 주문 취소 재고 복구 — 이 주문 번호의 is_hit 도 초기화 ──
create or replace function private.restore_order_stock(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = private, public, pg_temp
as $$
declare
  v_item record;
begin
  perform private.release_order_coupon(p_order_id);

  update public.oripa_tickets
     set is_hit = false,
         updated_at = now()
   where order_id = p_order_id
     and is_hit = true;

  for v_item in
    select product_id, sum(qty)::int as qty
      from public.order_items
     where order_id = p_order_id
     group by product_id
     order by product_id
  loop
    update public.products
       set stock = stock + v_item.qty,
           status = case when stock + v_item.qty > 0 and status in ('sold', 'soldout')
                         then 'available' else status end,
           updated_at = now()
     where id = v_item.product_id;
  end loop;
end;
$$;

-- ── 8) 주문 상태 트리거 — 번호가 풀리면 is_hit 도 false ──────
CREATE OR REPLACE FUNCTION private.trg_orders_oripa_seats()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
begin
  if new.status in ('paid', 'opened', 'preparing', 'shipped') and old.status = 'pending_payment' then
    update public.oripa_tickets
       set status = 'sold', held_until = null, updated_at = now()
     where order_id = new.id and status = 'held';
  elsif new.status = 'cancelled' and old.status in ('pending_payment', 'paid', 'opened', 'preparing', 'shipped') then
    update public.oripa_tickets
       set status = 'available', order_id = null, held_until = null, is_hit = false, updated_at = now()
     where order_id = new.id and status in ('held', 'sold');
  end if;
  return new;
end;
$function$;

notify pgrst, 'reload schema';

commit;
