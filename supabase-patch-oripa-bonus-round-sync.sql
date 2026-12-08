-- ============================================================
-- 오리파 선착순 적립금 — "켠 시점 기준" 카운트 + 상품 회차 초기화 연동
-- ------------------------------------------------------------
-- 문제: 선착순을 껐다 켜거나 상품 회차를 새로 초기화해도 예전에 지급한 구수
--       (awarded_slots)가 그대로 남아, 남은 구수가 0구부터 다시 시작하지 않았습니다.
-- 해결:
--   1) oripa_bonus_programs.started_at 추가
--      → 이 시각 이후에 "입금완료"된 주문의 구수만 선착순 구간을 씁니다.
--        켜기 전에 팔린 구수는 세지 않습니다(이미 지급한 적립금·주문 기록은 그대로).
--   2) admin_save_oripa_bonus
--      → 꺼짐(OFF) → 켜짐(ON) : awarded_slots = 0, started_at = now()  (켠 순간부터 0구)
--      → 켜짐 유지(숫자만 수정) : 진행 중 카운트 그대로
--      → p_reset = true (새 라운드 버튼) : awarded_slots = 0, started_at = now()
--   3) admin_reset_oripa_round (상품 [새 회차 초기화])
--      → 연결된 선착순 적립금도 awarded_slots = 0, started_at = now() 로 함께 초기화
--   4) award_oripa_bonus / revoke_oripa_bonus
--      → created_at 대신 started_at 기준으로 대상 주문을 가릅니다.
--        (회차 초기화·재켜기 뒤에 취소분 재배정이 옛 주문에 채워지지 않게)
--   5) get_oripa_board : bonus 에 started_at 함께 내려 줍니다.
-- ------------------------------------------------------------
-- 지급된 적립금(point_transactions / point_wallets)과 주문 기록은 건드리지 않습니다.
-- ============================================================

begin;

-- ── 1) started_at 칸 ────────────────────────────────────────
alter table public.oripa_bonus_programs
  add column if not exists started_at timestamptz;

/* 기존 행은 프로그램을 만든 시각을 시작 시각으로 둡니다(진행 중 카운트는 그대로). */
update public.oripa_bonus_programs
   set started_at = created_at
 where started_at is null;

alter table public.oripa_bonus_programs
  alter column started_at set default now();

update public.oripa_bonus_programs
   set started_at = now()
 where started_at is null;

alter table public.oripa_bonus_programs
  alter column started_at set not null;

comment on column public.oripa_bonus_programs.started_at is
  '선착순 라운드 시작 시각 — 이 시각 이후 입금완료된 주문만 선착순 구간을 씁니다. 선착순을 켤 때·새 라운드 시작·상품 새 회차 초기화 때 now() 로 갱신됩니다.';

-- ── 2) 설정 저장 — 꺼짐→켜짐에 0구부터 ─────────────────────
create or replace function public.admin_save_oripa_bonus(
  p_product_id text,
  p_total_slots integer default 10,
  p_points_per_slot integer default 0,
  p_is_active boolean default true,
  p_reset boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = 'public', 'pg_temp'
as $function$
declare
  v_id         text := nullif(btrim(coalesce(p_product_id, '')), '');
  v_type       text;
  v_total      int;
  v_points     int;
  v_was_active boolean;
  v_zero       boolean := false;
  v_row        public.oripa_bonus_programs;
begin
  perform private.assert_admin(null);

  if v_id is null then
    raise exception '상품을 지정해 주세요.' using errcode = '22023';
  end if;

  select type into v_type from public.products where id = v_id;
  if v_type is null then
    raise exception '상품을 찾을 수 없습니다: %', p_product_id using errcode = '22023';
  end if;
  if v_type <> 'oripa' then
    raise exception '선착순 적립금은 오리파 상품에만 설정할 수 있습니다.' using errcode = '22023';
  end if;

  v_total  := greatest(1, least(1000, coalesce(p_total_slots, 10)));
  v_points := greatest(0, least(1000000, coalesce(p_points_per_slot, 0)));

  /* 지금 저장된 상태 — 꺼짐이었는지 확인해 "켠 시점"을 잡습니다. */
  select is_active into v_was_active
    from public.oripa_bonus_programs
   where product_id = v_id
   for update;

  /* 0구부터 다시 세는 경우:
     · [새 라운드 시작] 버튼(p_reset)
     · 꺼짐 → 켜짐 전환 (켠 순간부터 새로 셈) */
  v_zero := coalesce(p_reset, false)
            or (v_was_active is false and coalesce(p_is_active, true));

  insert into public.oripa_bonus_programs as b
    (product_id, total_slots, points_per_slot, awarded_slots, is_active, started_at, note)
  values
    (v_id, v_total, v_points, 0, coalesce(p_is_active, true), now(), '사장님 화면에서 설정')
  on conflict (product_id) do update
    set total_slots     = excluded.total_slots,
        points_per_slot = excluded.points_per_slot,
        is_active       = excluded.is_active,
        /* 켠 순간·새 라운드에서만 지급 구수를 0으로. 그 외에는 진행 중 카운트 보존. */
        awarded_slots   = case when v_zero then 0 else b.awarded_slots end,
        started_at      = case when v_zero then now() else b.started_at end,
        updated_at      = now();

  select * into v_row from public.oripa_bonus_programs where product_id = v_id;

  return jsonb_build_object(
    'product_id', v_row.product_id,
    'total_slots', v_row.total_slots,
    'points_per_slot', v_row.points_per_slot,
    'awarded_slots', v_row.awarded_slots,
    'remaining', greatest(0, v_row.total_slots - v_row.awarded_slots),
    'is_active', v_row.is_active,
    'started_at', v_row.started_at,
    'reset', coalesce(p_reset, false),
    'restarted', v_zero
  );
end;
$function$;

comment on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) is
  '오리파 선착순 적립금 설정 — 꺼짐→켜짐 전환이나 p_reset=true 면 지급 구수를 0으로 되돌리고 started_at=now() 로 "켠 시점"부터 다시 셉니다. 켜진 상태에서 숫자만 바꾸면 진행 중 카운트는 그대로 둡니다.';

revoke all on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) from public;
grant execute on function public.admin_save_oripa_bonus(text, integer, integer, boolean, boolean) to authenticated;

-- ── 3) 지급 — started_at 이후 입금완료 주문만 ───────────────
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

    -- 선착순을 켠 시점(started_at)보다 먼저 입금완료된 주문은 대상이 아닙니다.
    if coalesce(v_order.paid_at, v_order.created_at) < v_prog.started_at then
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
            '오리파 선착순 보너스 ' || v_slots || '구');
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
  '오리파 선착순 보너스 지급. 회원 주문만, 선착순을 켠 시각(started_at) 이후 입금완료된 구수만 남은 구간까지 지급하고 주문에 지급 구수·금액을 남깁니다.';

-- ── 4) 회수 — 재배정도 started_at 이후 주문만 ───────────────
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
  -- 이 선착순을 켠 시각(started_at) 이후 입금완료된 주문만 대상입니다.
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
         and coalesce(o.paid_at, o.created_at) >= v_prog.started_at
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
              '오리파 선착순 보너스 ' || v_add || '구 (취소분 재배정)');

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
  '주문 취소 시 오리파 선착순 보너스 적립금 회수 + 선착순 구간 반환. 비워진 구간은 선착순을 켠 시각(started_at) 이후 보너스를 덜 받은 주문에 먼저 산 순서대로 다시 채웁니다.';

-- ── 5) 상품 [새 회차 초기화] — 선착순도 함께 0구부터 ────────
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

-- ── 6) 번호판 조회 — bonus 에 started_at 함께 ───────────────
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
           'remaining', greatest(0, b.total_slots - b.awarded_slots),
           'started_at', b.started_at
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

-- ── 7) 지금 남아 있는 잘못된 카운트 맞추기 ─────────────────
-- 4만원 100구 오리파: 2026-12-08 19:15(KST) 상품 새 회차 초기화 이후 아직 새 주문이 없는데
-- 예전에 지급한 10구가 그대로 남아 있었습니다 → 켠 시점부터 0구로 다시 셉니다.
update public.oripa_bonus_programs
   set awarded_slots = 0,
       started_at    = now(),
       updated_at    = now()
 where product_id = 'db-b921a371c2';

notify pgrst, 'reload schema';

commit;
