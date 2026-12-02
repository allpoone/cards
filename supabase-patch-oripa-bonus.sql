-- ============================================================
-- ALL PO ONE — 오리파 "선착순 첫 5구 · 구당 3,000P 보너스"
--   · 대상 상품: db-268f35abe3 (200구 2만원 오리파!!)
--   · 전체 선착순(모든 손님 통틀어) 유효 주문 1~5번째 구에 구당 3,000P 추가 적립
--     (기본 적립률로 쌓이는 적립금과 별도로 더해 줍니다)
--   · 입금완료 등 적립 처리 시점에 지급 → 5구를 넘는 구간은 자동으로 보너스 없음
--   · 주문 취소 → 보너스 회수 + 선착순 구간 반환(뒤에 산 주문이 덜 받았으면 그 주문에 채워 줌)
--   · 5구가 모두 나가면 사이트·방송 오버레이 안내가 자동으로 사라집니다.
--
--   1) oripa_bonus_programs : 상품별 보너스 프로그램(총 구수·구당 포인트·지급된 구수)
--   2) oripa_bonus_awards   : 주문별 보너스 지급 내역(회수·재계산용)
--   3) orders 컬럼          : bonus_points · bonus_slots · bonus_points_awarded(+시각)
--   4) private.award_oripa_bonus / private.revoke_oripa_bonus
--   5) award_order_points · revoke_order_points 에 연결
--   6) order_json · get_oripa_board 에 보너스 정보 추가
-- ============================================================

-- ── 1) 보너스 프로그램 표 ───────────────────────────────────
create table if not exists public.oripa_bonus_programs (
  product_id      text primary key references public.products(id) on delete cascade,
  total_slots     integer not null default 5,
  points_per_slot integer not null default 3000,
  awarded_slots   integer not null default 0,
  is_active       boolean not null default true,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint oripa_bonus_programs_total_chk   check (total_slots between 1 and 1000),
  constraint oripa_bonus_programs_points_chk  check (points_per_slot >= 0),
  constraint oripa_bonus_programs_awarded_chk check (awarded_slots >= 0)
);

comment on table public.oripa_bonus_programs is
  '오리파 선착순 보너스 프로그램 — 상품별 총 구수·구당 포인트·이미 지급한 구수';

alter table public.oripa_bonus_programs enable row level security;
drop policy if exists oripa_bonus_public_read on public.oripa_bonus_programs;
create policy oripa_bonus_public_read on public.oripa_bonus_programs for select using (true);
grant select on public.oripa_bonus_programs to anon, authenticated;

-- ── 2) 주문별 지급 내역 ─────────────────────────────────────
create table if not exists public.oripa_bonus_awards (
  id          bigserial primary key,
  order_id    uuid not null references public.orders(id) on delete cascade,
  product_id  text not null references public.products(id) on delete cascade,
  slots       integer not null default 0,
  points      integer not null default 0,
  created_at  timestamptz not null default now(),
  unique (order_id, product_id)
);

comment on table public.oripa_bonus_awards is
  '오리파 선착순 보너스 지급 내역 — 주문 취소 시 정확히 회수하고, 비워진 구간을 다시 채우는 데 씁니다';

create index if not exists oripa_bonus_awards_product_idx
  on public.oripa_bonus_awards (product_id);

alter table public.oripa_bonus_awards enable row level security;
-- 손님에게는 열지 않습니다. (정책 없음 = anon 접근 불가, 서버 함수만 사용)

-- ── 3) orders 컬럼 ──────────────────────────────────────────
alter table public.orders add column if not exists bonus_points integer not null default 0;
alter table public.orders add column if not exists bonus_slots integer not null default 0;
alter table public.orders add column if not exists bonus_points_awarded boolean not null default false;
alter table public.orders add column if not exists bonus_points_awarded_at timestamptz;

comment on column public.orders.bonus_points is '오리파 선착순 보너스로 지급한 적립금';
comment on column public.orders.bonus_slots is '오리파 선착순 보너스가 적용된 구수';
comment on column public.orders.bonus_points_awarded is '선착순 보너스 지급 처리 여부(중복 지급 방지)';

-- 적립금 내역 종류에 'oripa_bonus' 추가
alter table public.point_transactions drop constraint if exists point_transactions_kind_check;
alter table public.point_transactions add constraint point_transactions_kind_check
  check (kind in ('earn', 'use', 'refund', 'admin', 'shipping_refund', 'signup', 'oripa_miss', 'oripa_bonus'));

-- ── 4) 프로그램 등록(대상 상품) ────────────────────────────
insert into public.oripa_bonus_programs (product_id, total_slots, points_per_slot, is_active, note)
values ('db-268f35abe3', 5, 3000, true, '선착순 첫 5구 · 구당 3,000P 보너스')
on conflict (product_id) do update
  set total_slots     = excluded.total_slots,
      points_per_slot = excluded.points_per_slot,
      is_active       = true,
      updated_at      = now();

-- ── 5) 보너스 지급 ──────────────────────────────────────────
create or replace function private.award_oripa_bonus(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = 'private', 'public', 'pg_temp'
as $function$
declare
  v_order  public.orders;
  v_prog   public.oripa_bonus_programs;
  v_pid    text;
  v_qty    int := 0;
  v_left   int := 0;
  v_add    int := 0;
  v_slots  int := 0;
  v_amount int := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 이미 처리한 주문이면 그대로 (같은 주문에 두 번 지급하지 않습니다)
  if coalesce(v_order.bonus_points_awarded, false) then
    return 0;
  end if;
  if v_order.status not in ('paid', 'opened', 'preparing', 'shipped') then
    return 0;
  end if;

  -- 적립금은 회원에게만 쌓입니다. 비회원 주문은 선착순 구간을 쓰지 않고 넘어갑니다.
  if v_order.user_id is null then
    update public.orders
       set bonus_points = 0,
           bonus_slots = 0,
           bonus_points_awarded = true,
           bonus_points_awarded_at = now(),
           updated_at = now()
     where id = p_order_id;
    return 0;
  end if;

  -- 같은 상품의 보너스 계산이 겹치지 않게 상품 단위로 한 줄씩 세웁니다.
  perform pg_advisory_xact_lock(hashtext('apo-oripa-bonus'));

  for v_pid in
    select b.product_id
      from public.oripa_bonus_programs b
     where b.is_active
       and exists (select 1 from public.order_items i
                    where i.order_id = p_order_id and i.product_id = b.product_id)
     order by b.product_id
  loop
    select * into v_prog
      from public.oripa_bonus_programs
     where product_id = v_pid
     for update;

    -- 프로그램이 시작되기 전에 결제된 주문은 대상이 아닙니다.
    if coalesce(v_order.paid_at, v_order.created_at) < v_prog.created_at then
      continue;
    end if;

    select coalesce(sum(i.qty), 0) into v_qty
      from public.order_items i
     where i.order_id = p_order_id
       and i.product_id = v_pid;

    v_left := greatest(0, v_prog.total_slots - v_prog.awarded_slots);
    v_add  := least(v_qty, v_left);

    if v_add > 0 then
      update public.oripa_bonus_programs
         set awarded_slots = awarded_slots + v_add,
             updated_at = now()
       where product_id = v_pid;

      insert into public.oripa_bonus_awards (order_id, product_id, slots, points)
      values (p_order_id, v_pid, v_add, v_add * v_prog.points_per_slot)
      on conflict (order_id, product_id) do update
        set slots = public.oripa_bonus_awards.slots + excluded.slots,
            points = public.oripa_bonus_awards.points + excluded.points;

      v_slots  := v_slots + v_add;
      v_amount := v_amount + v_add * v_prog.points_per_slot;
    end if;
  end loop;

  if v_amount > 0 then
    insert into public.point_wallets (user_id, balance, updated_at)
    values (v_order.user_id, v_amount, now())
    on conflict (user_id) do update
      set balance = public.point_wallets.balance + excluded.balance,
          updated_at = now();

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_order.user_id, v_amount, 'oripa_bonus', v_order.order_no,
            '오리파 선착순 첫 5구 보너스 ' || v_slots || '구');
  end if;

  update public.orders
     set bonus_points = v_amount,
         bonus_slots = v_slots,
         bonus_points_awarded = true,
         bonus_points_awarded_at = now(),
         updated_at = now()
   where id = p_order_id;

  return v_amount;
end;
$function$;

comment on function private.award_oripa_bonus(uuid) is
  '오리파 선착순 첫 5구 보너스(구당 3,000P) 지급. 회원 주문만 대상이며, 남은 구간까지만 지급하고 주문에 지급 구수·금액을 남깁니다.';

-- ── 6) 보너스 회수 + 비워진 구간 다시 채우기 ───────────────
create or replace function private.revoke_oripa_bonus(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = 'private', 'public', 'pg_temp'
as $function$
declare
  v_order  public.orders;
  v_row    public.oripa_bonus_awards;
  v_slots  int := 0;
  v_amount int := 0;
  v_take   int := 0;
  v_prog   public.oripa_bonus_programs;
  v_cand   record;
  v_room   int := 0;
  v_gap    int := 0;
  v_add    int := 0;
  v_pid    text;
  v_pids   text[] := '{}'::text[];
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtext('apo-oripa-bonus'));

  for v_row in
    select * from public.oripa_bonus_awards
     where order_id = p_order_id
     order by product_id
  loop
    v_slots  := v_slots + greatest(0, v_row.slots);
    v_amount := v_amount + greatest(0, v_row.points);

    update public.oripa_bonus_programs
       set awarded_slots = greatest(0, awarded_slots - greatest(0, v_row.slots)),
           updated_at = now()
     where product_id = v_row.product_id;

    v_pids := v_pids || v_row.product_id;
  end loop;

  if v_slots > 0 or v_amount > 0 then
    delete from public.oripa_bonus_awards where order_id = p_order_id;

    update public.orders
       set bonus_points = 0,
           bonus_slots = 0,
           bonus_points_awarded = false,
           bonus_points_awarded_at = null,
           updated_at = now()
     where id = p_order_id;
  end if;

  -- 적립금 지갑에서 회수 (이미 써 버렸으면 남은 만큼만)
  if v_amount > 0 and v_order.user_id is not null then
    select least(coalesce(balance, 0), v_amount)
      into v_take
      from public.point_wallets
     where user_id = v_order.user_id
     for update;

    if v_take is not null and v_take > 0 then
      update public.point_wallets
         set balance = greatest(0, balance - v_take),
             updated_at = now()
       where user_id = v_order.user_id;

      insert into public.point_transactions (user_id, amount, kind, order_no, memo)
      values (v_order.user_id, -v_take, 'oripa_bonus', v_order.order_no,
              '주문 취소로 선착순 보너스 회수');
    end if;
  end if;

  -- 비워진 구간을, 이미 결제했지만 보너스를 덜 받은 주문에 먼저 산 순서대로 채워 줍니다.
  foreach v_pid in array v_pids
  loop
    select * into v_prog
      from public.oripa_bonus_programs
     where product_id = v_pid
     for update;
    if not found then
      continue;
    end if;

    loop
      v_room := greatest(0, v_prog.total_slots - v_prog.awarded_slots);
      exit when v_room <= 0;

      select o.id,
             o.order_no,
             o.user_id,
             coalesce((select sum(i.qty) from public.order_items i
                        where i.order_id = o.id and i.product_id = v_pid), 0) as qty,
             coalesce((select a.slots from public.oripa_bonus_awards a
                        where a.order_id = o.id and a.product_id = v_pid), 0) as got
        into v_cand
        from public.orders o
       where o.status in ('paid', 'opened', 'preparing', 'shipped')
         and o.user_id is not null
         and coalesce(o.bonus_points_awarded, false)
         and coalesce(o.paid_at, o.created_at) >= v_prog.created_at
         and exists (select 1 from public.order_items i
                      where i.order_id = o.id and i.product_id = v_pid)
         and coalesce((select sum(i.qty) from public.order_items i
                        where i.order_id = o.id and i.product_id = v_pid), 0)
             > coalesce((select a.slots from public.oripa_bonus_awards a
                          where a.order_id = o.id and a.product_id = v_pid), 0)
       order by coalesce(o.paid_at, o.created_at) asc, o.created_at asc, o.id
       limit 1;

      exit when not found;

      v_gap := v_cand.qty - v_cand.got;
      v_add := least(v_gap, v_room);
      exit when v_add <= 0;

      insert into public.oripa_bonus_awards (order_id, product_id, slots, points)
      values (v_cand.id, v_pid, v_add, v_add * v_prog.points_per_slot)
      on conflict (order_id, product_id) do update
        set slots = public.oripa_bonus_awards.slots + excluded.slots,
            points = public.oripa_bonus_awards.points + excluded.points;

      update public.oripa_bonus_programs
         set awarded_slots = awarded_slots + v_add,
             updated_at = now()
       where product_id = v_pid;

      insert into public.point_wallets (user_id, balance, updated_at)
      values (v_cand.user_id, v_add * v_prog.points_per_slot, now())
      on conflict (user_id) do update
        set balance = public.point_wallets.balance + excluded.balance,
            updated_at = now();

      insert into public.point_transactions (user_id, amount, kind, order_no, memo)
      values (v_cand.user_id, v_add * v_prog.points_per_slot, 'oripa_bonus', v_cand.order_no,
              '오리파 선착순 첫 5구 보너스 ' || v_add || '구 (취소분 재배정)');

      update public.orders
         set bonus_points = coalesce(bonus_points, 0) + v_add * v_prog.points_per_slot,
             bonus_slots = coalesce(bonus_slots, 0) + v_add,
             updated_at = now()
       where id = v_cand.id;

      v_prog.awarded_slots := v_prog.awarded_slots + v_add;
    end loop;
  end loop;

  return v_amount;
end;
$function$;

comment on function private.revoke_oripa_bonus(uuid) is
  '주문 취소 시 오리파 선착순 보너스 적립금 회수 + 선착순 구간 반환. 비워진 구간은 보너스를 덜 받은 주문에 먼저 산 순서대로 다시 채웁니다.';

-- ── 7) 적립 처리에 보너스 연결 ──────────────────────────────
create or replace function private.award_order_points(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = 'private', 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_earn  integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 첫 주문 결제 완료 → 쿠폰 정리(1만 원 쿠폰 소멸 / 5,000원 쿠폰 발급)
  perform private.settle_first_order_coupons(p_order_id);

  -- 오리파 선착순 보너스는 기본 적립과 따로, 주문당 한 번만 지급합니다.
  perform private.award_oripa_bonus(p_order_id);

  if v_order.points_awarded then
    return 0;
  end if;

  v_earn := greatest(0, coalesce(v_order.earned_points, 0));
  if v_order.user_id is null or v_earn = 0 then
    update public.orders
       set points_awarded = true,
           updated_at = now()
     where id = p_order_id
       and points_awarded = false;
    return 0;
  end if;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (v_order.user_id, v_earn, now())
  on conflict (user_id) do update
    set balance = public.point_wallets.balance + excluded.balance,
        updated_at = now();

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (v_order.user_id, v_earn, 'earn', v_order.order_no, '입금 확인 적립');

  update public.orders
     set points_awarded = true,
         updated_at = now()
   where id = p_order_id;

  return v_earn;
end;
$function$;

-- ── 8) 취소 시 보너스 회수 연결 ─────────────────────────────
create or replace function private.revoke_order_points(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = 'private', 'public', 'pg_temp'
as $function$
declare
  v_order public.orders;
  v_earn  integer := 0;
  v_take  integer := 0;
begin
  select * into v_order
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 0;
  end if;

  -- 오리파 선착순 보너스도 함께 회수합니다.
  perform private.revoke_oripa_bonus(p_order_id);

  if v_order.user_id is null or v_order.points_awarded = false then
    return 0;
  end if;

  v_earn := greatest(0, coalesce(v_order.earned_points, 0));

  update public.orders
     set points_awarded = false,
         updated_at = now()
   where id = p_order_id;

  if v_earn = 0 then
    return 0;
  end if;

  select least(coalesce(balance, 0), v_earn)
    into v_take
    from public.point_wallets
   where user_id = v_order.user_id
   for update;

  if v_take is null or v_take <= 0 then
    return 0;
  end if;

  update public.point_wallets
     set balance    = greatest(0, balance - v_take),
         updated_at = now()
   where user_id = v_order.user_id;

  insert into public.point_transactions (user_id, amount, kind, order_no, memo)
  values (v_order.user_id, -v_take, 'admin', v_order.order_no, '주문 취소로 적립 회수');

  return v_take;
end;
$function$;

-- ── 9) order_json : 보너스 필드 추가 ───────────────────────
create or replace function public.order_json(p_id uuid)
returns jsonb
language sql
stable security definer
set search_path = 'public', 'pg_temp'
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
      'unit_price', i.unit_price,
      'qty', i.qty,
      'line_total', i.line_total,
      'seat_numbers', coalesce(i.seat_numbers, '{}'::int[])
    ) order by i.id)
    from public.order_items i
    where i.order_id = o.id
  ), '[]'::jsonb)
)
from public.orders o
where o.id = p_id;
$function$;

-- ── 10) get_oripa_board : 보너스 잔여 구간 함께 내려 주기 ───
create or replace function public.get_oripa_board(p_product_id text)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $function$
declare
  v_id      text := btrim(coalesce(p_product_id, ''));
  v_total   int := 0;
  v_max     int := 0;
  v_avail   int := 0;
  v_held    int := 0;
  v_sold    int := 0;
  v_seats   jsonb := '[]'::jsonb;
  v_lineup  jsonb := '[]'::jsonb;
  v_bonus   jsonb := null;
begin
  perform public.expire_unpaid_orders();

  select coalesce(total_slots, 0) into v_total from public.products where id = v_id;
  v_total := coalesce(v_total, 0);

  select coalesce(max(seat_no), 0) into v_max
    from public.oripa_tickets where product_id = v_id;
  if v_max > v_total then
    v_total := v_max;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('n', t.seat_no, 's', t.status) order by t.seat_no), '[]'::jsonb)
    into v_seats
    from public.oripa_tickets t
   where t.product_id = v_id;

  select coalesce(jsonb_agg(jsonb_build_object('tier', l.tier, 'name', l.name, 'qty', l.qty)
                            order by case l.tier
                                       when 'dia' then 1 when 'gold' then 2 when 'silver' then 3
                                       when 'bronze' then 4 else 5 end), '[]'::jsonb)
    into v_lineup
    from public.oripa_lineup l
   where l.product_id = v_id;

  select count(*) filter (where status = 'available')::int,
         count(*) filter (where status = 'held')::int,
         count(*) filter (where status = 'sold')::int
    into v_avail, v_held, v_sold
    from public.oripa_tickets where product_id = v_id;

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

notify pgrst, 'reload schema';
