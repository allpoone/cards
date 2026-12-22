-- ══════════════════════════════════════════════════════════════════════════════
-- ALL PO ONE — 이벤트 포인트 정책 (2026-12-22)
--
--  요청: "구독 창파 채팅 게이지 4개 이벤트는 주문당 5천포로"
--        "구독이벤트빼고 창파나이트 채팅이벤트 채팅게이지이벤트 다 다음날되면 없어지게하고"
--
--  정책
--   1) 4개 이벤트 적립금 — 구독 인증 · 창파나이트 출몰 이벤트 · 채팅 이벤트 · 채팅 게이지
--      보너스 룰렛 — 은 주문 1건당 합쳐서 최대 5,000P까지만 사용한다.
--      · 이번 주문 최대 = 일반 적립금 + min(이벤트 적립금, 5,000)
--      · 일반 적립금(가입 축하 5,000P · 구매 적립 · 오리파 선착순 보너스 · 꽝 적립금 ·
--        그 밖의 관리자 지급)은 이번 대상이 아니므로 지금처럼 제한·소멸 없음.
--   2) 구독 인증을 뺀 3개(창파나이트 · 채팅 이벤트 · 채팅 게이지)는 지급한 날의
--      다음날 00:00(KST)에 자동 소멸한다. 구독 인증은 소멸하지 않는다.
--   3) 사용 순서(FIFO / 소멸 임박 우선):
--      오늘 24:00 소멸 예정 이벤트 → 무기한 이벤트(구독 인증) → 일반 적립금
--   4) 주문 취소·환불: 아직 소멸 전인 묶음은 그 묶음 그대로 복원,
--      이미 소멸한 묶음은 일반 적립금으로 복원(소멸한 이벤트는 되살리지 않음).
--   5) 자동 소멸: pg_cron(매분 expire_unpaid_orders → expire_event_points,
--      매일 15:00 UTC = 00:00 KST) + my_points · place_order 진입 시 실시간 정산.
--   6) 기존 회원 잔액은 그대로 둔다 — 지갑 잔액(point_wallets.balance)은 한 푼도 바꾸지 않고,
--      지급 내역(point_transactions)과 기존 채팅 이벤트 묶음을 새 묶음 테이블로 옮겨
--      '일반 적립금 vs 이벤트 적립금'만 구분한다.
--
--  여러 번 실행해도 안전합니다(idempotent).
-- ══════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) 이벤트 포인트 묶음(lot) ──────────────────────────────────────────────
--  source      : subscription(구독 인증) · sirfetchd(창파나이트) · chat(채팅 이벤트) · gauge(채팅 게이지)
--  expires_on  : 이 날(한국시간) 24:00 = 다음날 00:00에 소멸. NULL = 무기한(구독 인증)
create table if not exists public.event_point_lots (
  id             bigserial primary key,
  user_id        uuid not null references auth.users(id) on delete cascade,
  source         text not null check (source in ('subscription', 'sirfetchd', 'chat', 'gauge')),
  amount         integer not null check (amount > 0),
  remaining      integer not null default 0 check (remaining >= 0 and remaining <= amount),
  expires_on     date,
  created_at     timestamptz not null default now(),
  expired_at     timestamptz,
  expired_amount integer not null default 0,
  source_tx_id   bigint references public.point_transactions(id) on delete set null,
  winner_id      uuid references public.chat_event_winners(id) on delete set null,
  label          text
);

create unique index if not exists event_point_lots_source_tx_uidx
  on public.event_point_lots (source_tx_id) where source_tx_id is not null;
create index if not exists event_point_lots_live_idx
  on public.event_point_lots (user_id, expires_on) where remaining > 0;
create index if not exists event_point_lots_winner_idx
  on public.event_point_lots (winner_id);

alter table public.event_point_lots enable row level security;
revoke all on public.event_point_lots from public, anon, authenticated;
revoke all on sequence public.event_point_lots_id_seq from public, anon, authenticated;

-- ── 2) 주문별 이벤트 포인트 차감 내역 (취소·환불 때 정확히 되돌리기 위함) ──────
create table if not exists public.order_point_redemptions (
  id         bigserial primary key,
  order_id   uuid not null references public.orders(id) on delete cascade,
  lot_id     bigint references public.event_point_lots(id) on delete set null,
  source     text not null,
  amount     integer not null check (amount > 0),
  expires_on date,
  created_at timestamptz not null default now()
);

create index if not exists order_point_redemptions_order_idx
  on public.order_point_redemptions (order_id);
create index if not exists order_point_redemptions_lot_idx
  on public.order_point_redemptions (lot_id);

alter table public.order_point_redemptions enable row level security;
revoke all on public.order_point_redemptions from public, anon, authenticated;
revoke all on sequence public.order_point_redemptions_id_seq from public, anon, authenticated;

-- ── 3) 기존 chat_event_point_lots → event_point_lots 이관 ────────────────────
--  (기존 채팅 이벤트 묶음은 그대로 옮기고, 남은 금액·소멸일·원본 거래를 보존한다)
do $mig$
begin
  if to_regclass('public.chat_event_point_lots') is not null then
    insert into public.event_point_lots
      (user_id, source, amount, remaining, expires_on, created_at, expired_at, expired_amount,
       source_tx_id, winner_id, label)
    select l.user_id,
           case when r.round_kind = 'gauge' then 'gauge' else 'chat' end,
           l.amount, l.remaining, l.expires_on, l.created_at, l.expired_at, coalesce(l.expired_amount, 0),
           l.source_tx_id, l.winner_id,
           case when r.round_kind = 'gauge' then '채팅 게이지 보너스 룰렛' else '채팅 이벤트' end
      from public.chat_event_point_lots l
      left join public.chat_event_winners w on w.id = l.winner_id
      left join public.chat_event_rounds r on r.id = w.round_id
     order by l.id;

    drop table public.chat_event_point_lots;
  end if;
end $mig$;

-- ── 4) 오늘 지급된 창파나이트 · 구독 인증 적립금을 이벤트 묶음으로 백필 ─────────
--  · 정책 시행일(오늘, KST) 이전 지급분은 새 규칙의 '다음날 00:00 소멸'로 이미 지난 것으로 본다.
--  · 오늘 지급분 중에서도, 지급 뒤 지갑 잔액이 한 번이라도 그만큼 줄었다면(이미 써버림)
--    묶음으로 만들지 않는다 — 잔액에 없는 이벤트 포인트를 새로 만들어 손실을 내지 않기 위함.
--  · 조건을 만족하는 지급만 '창파나이트 = 오늘 24:00 소멸', '구독 인증 = 무기한' 묶음이 된다.
do $bf$
declare
  v_today     date := (now() at time zone 'Asia/Seoul')::date;
  v_uid       uuid;
  r           record;
  v_committed int;
  v_min_bal   int;
begin
  for v_uid in
    select distinct t.user_id
      from public.point_transactions t
     where t.kind = 'admin' and t.amount > 0
       and (t.memo = '유튜브 구독 인증'
            or btrim(coalesce(t.memo, '')) ilike '%창파나이트%'
            or btrim(coalesce(t.memo, '')) in ('부서진 대파', '그냥', '뚫린 왕관'))
       and (t.created_at at time zone 'Asia/Seoul')::date = v_today
       and not exists (select 1 from public.event_point_lots e where e.source_tx_id = t.id)
     order by t.user_id
  loop
    for r in
      select t.id as tx_id, t.amount, t.created_at, t.memo
        from public.point_transactions t
       where t.user_id = v_uid and t.kind = 'admin' and t.amount > 0
         and (t.memo = '유튜브 구독 인증'
              or btrim(coalesce(t.memo, '')) ilike '%창파나이트%'
              or btrim(coalesce(t.memo, '')) in ('부서진 대파', '그냥', '뚫린 왕관'))
         and (t.created_at at time zone 'Asia/Seoul')::date = v_today
         and not exists (select 1 from public.event_point_lots e where e.source_tx_id = t.id)
       order by t.created_at, t.id
    loop
      /* 이 시각까지 이미 확정된 살아 있는 이벤트 묶음 (기존 채팅 묶음 + 앞서 만든 백필 묶음) */
      select coalesce(sum(e.remaining), 0) into v_committed
        from public.event_point_lots e
       where e.user_id = v_uid
         and e.remaining > 0
         and e.expired_at is null
         and (e.expires_on is null or e.expires_on >= v_today)
         and e.created_at <= r.created_at;

      /* 이 지급 시점 이후의 최소 지갑 잔액 (거래 합계 = 지갑 잔액) */
      select coalesce(min(b.cum), 0) into v_min_bal
        from (select t.created_at, t.id,
                     sum(t.amount) over (order by t.created_at, t.id) as cum
                from public.point_transactions t
               where t.user_id = v_uid) b
       where (b.created_at, b.id) >= (r.created_at, r.tx_id);

      if v_min_bal - v_committed >= r.amount then
        insert into public.event_point_lots
          (user_id, source, amount, remaining, expires_on, created_at, source_tx_id, label)
        values (
          v_uid,
          case when btrim(coalesce(r.memo, '')) = '유튜브 구독 인증' then 'subscription' else 'sirfetchd' end,
          r.amount, r.amount,
          case when btrim(coalesce(r.memo, '')) = '유튜브 구독 인증' then null else v_today end,
          r.created_at, r.tx_id, r.memo
        );
      end if;
    end loop;
  end loop;
end $bf$;

-- ── 5) 한도 · 분류 · 차감 함수 ───────────────────────────────────────────────
create or replace function private.event_point_order_cap()
returns integer
language sql
immutable
as $$ select 5000 $$;

revoke all on function private.event_point_order_cap() from public;

/* 옛 이름 — 이제 이벤트 포인트 한도(5,000P)를 돌려준다. */
create or replace function private.chat_event_order_cap()
returns integer
language sql
immutable
as $$ select private.event_point_order_cap() $$;

revoke all on function private.chat_event_order_cap() from public;

/* 적립 내역(kind, memo)이 4개 이벤트 중 어디에 속하는지 분류한다.
   · subscription : 구독 인증 (유튜브 구독 인증) — 소멸 없음
   · sirfetchd    : 창파나이트 출몰 이벤트 (부서진 대파 / 그냥 / 뚫린 왕관 포함) — 다음날 00:00 소멸
   · chat         : 채팅 이벤트 (일반 채팅·30분 룰렛 당첨) — 다음날 00:00 소멸
   · gauge        : 채팅 게이지 보너스 룰렛 — 다음날 00:00 소멸
   위 4개가 아니면 null (= 일반 적립금). */
create or replace function private.event_point_source(p_kind text, p_memo text)
returns text
language sql
immutable
as $$
  select case
    when p_kind = 'admin' and btrim(coalesce(p_memo, '')) = '유튜브 구독 인증' then 'subscription'
    when p_kind = 'admin' and (
         btrim(coalesce(p_memo, '')) ilike '%창파나이트%'
      or btrim(coalesce(p_memo, '')) in ('부서진 대파', '그냥', '뚫린 왕관')
    ) then 'sirfetchd'
    when p_kind = 'earn'
     and btrim(coalesce(p_memo, '')) like '채팅 이벤트%'
     and btrim(coalesce(p_memo, '')) like '%당첨 적립%' then 'chat'
    else null
  end
$$;

revoke all on function private.event_point_source(text, text) from public;

/* 이벤트 적립금 묶음 차감 — 소멸이 가장 임박한 묶음(오늘 24:00 소멸)부터,
   무기한 묶음(구독 인증)은 그다음에 쓴다.
   p_order_id 를 넘기면 주문별 차감 내역(order_point_redemptions)을 남겨
   주문 취소·환불 때 정확히 되돌릴 수 있게 한다. */
create or replace function private.consume_event_point_lots(p_user_id uuid, p_amount integer, p_order_id uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_left  int  := greatest(0, coalesce(p_amount, 0));
  v_lot   record;
  v_take  int;
  v_total int  := 0;
begin
  if p_user_id is null or v_left <= 0 then
    return 0;
  end if;

  for v_lot in
    select l.id, l.remaining, l.source, l.expires_on
      from public.event_point_lots l
     where l.user_id = p_user_id
       and l.remaining > 0
       and l.expired_at is null
       and (l.expires_on is null or l.expires_on >= v_today)
     order by (l.expires_on is null), l.expires_on, l.created_at, l.id
     for update
  loop
    v_take := least(v_lot.remaining, v_left);
    if v_take > 0 then
      update public.event_point_lots
         set remaining = remaining - v_take
       where id = v_lot.id;

      if p_order_id is not null then
        insert into public.order_point_redemptions (order_id, lot_id, source, amount, expires_on)
        values (p_order_id, v_lot.id, v_lot.source, v_take, v_lot.expires_on);
      end if;

      v_left  := v_left - v_take;
      v_total := v_total + v_take;
    end if;
    exit when v_left <= 0;
  end loop;

  return v_total;
end;
$function$;

revoke all on function private.consume_event_point_lots(uuid, integer, uuid) from public;

/* 옛 이름 — 주문과 무관한 차감(관리자 차감·적립 회수)이 부르는 함수. 이벤트 묶음부터 뺀다. */
create or replace function private.consume_chat_event_lots(p_user_id uuid, p_amount integer)
returns integer
language sql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $$ select private.consume_event_point_lots(p_user_id, p_amount, null) $$;

revoke all on function private.consume_chat_event_lots(uuid, integer) from public;

/* 이벤트 적립금 만료 정산 — 소멸일(expires_on, 한국시간)이 지난 묶음을 지갑 잔액에서 빼고
   'expire' 내역을 남긴다. 구독 인증 묶음(expires_on is null)은 소멸하지 않는다.
   · pg_cron: 매분 expire_unpaid_orders() → 이 함수 / 매일 15:00 UTC(00:00 KST) 별도 작업
   · 실시간: my_points · place_order 가 부를 때마다 한 번씩 정산(지연 만료) */
create or replace function public.expire_event_points()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_user  uuid;
  v_lot   record;
  v_bal   int;
  v_take  int;
  v_lots  int := 0;
  v_total int := 0;
begin
  for v_user in
    select distinct l.user_id
      from public.event_point_lots l
     where l.remaining > 0
       and l.expires_on is not null
       and l.expires_on < v_today
     order by l.user_id
  loop
    /* 주문 차감과 같은 잠금 순서(지갑 → 묶음)로 잠가 교착을 피한다. */
    select coalesce(w.balance, 0)
      into v_bal
      from public.point_wallets w
     where w.user_id = v_user
     for update;
    v_bal := coalesce(v_bal, 0);

    for v_lot in
      select l.id, l.remaining, l.expires_on, l.created_at, l.source
        from public.event_point_lots l
       where l.user_id = v_user
         and l.remaining > 0
         and l.expires_on is not null
         and l.expires_on < v_today
       order by l.expires_on, l.id
       for update
    loop
      /* 지갑 잔액을 0 미만으로 내리지 않는다(다른 사유로 이미 쓴 만큼은 건너뜀). */
      v_take := least(v_lot.remaining, greatest(0, v_bal));

      if v_take > 0 then
        update public.point_wallets
           set balance    = balance - v_take,
               updated_at = now()
         where user_id = v_user;
        v_bal := v_bal - v_take;

        insert into public.point_transactions (user_id, amount, kind, memo)
        values (v_user, -v_take, 'expire',
                case v_lot.source
                  when 'sirfetchd' then '창파나이트 이벤트 미사용 소멸 '
                  when 'gauge'     then '채팅 게이지 이벤트 미사용 소멸 '
                  else '채팅 이벤트 미사용 소멸 '
                end
                || to_char(v_take, 'FM999,999') || 'P ('
                || case when (v_lot.created_at at time zone 'Asia/Seoul')::date < v_lot.expires_on
                        then '이전 지급분'
                        else to_char(v_lot.expires_on, 'YYYY-MM-DD') || ' 지급분'
                   end
                || ')');

        v_total := v_total + v_take;
      end if;

      update public.event_point_lots
         set remaining      = 0,
             expired_at     = now(),
             expired_amount = v_take
       where id = v_lot.id;

      v_lots := v_lots + 1;
    end loop;
  end loop;

  return jsonb_build_object(
    'as_of',          to_char(v_today, 'YYYY-MM-DD'),
    'expired_lots',   v_lots,
    'expired_points', v_total
  );
end;
$function$;

revoke all on function public.expire_event_points() from public, anon, authenticated;
grant execute on function public.expire_event_points() to service_role;

/* 옛 이름 — cron 작업과 기존 호출부가 그대로 쓰도록 새 함수로 넘긴다. */
create or replace function public.expire_chat_event_points()
returns jsonb
language sql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $$ select public.expire_event_points() $$;

-- ── 6) 적립(지급) 경로 — 이벤트 묶음 생성 ─────────────────────────────────────
CREATE OR REPLACE FUNCTION private.chat_event_grant(p_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_win      public.chat_event_winners;
  v_amt      int;
  v_bal      int;
  v_round_no int;
  v_round_kind text := 'time';
  v_tx_id    bigint;
  v_linked   uuid;
begin
  select * into v_win
    from public.chat_event_winners
   where id = p_winner_id
     for update;

  if v_win.id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_winner');
  end if;

  if coalesce(v_win.points_granted, false) then
    select balance into v_bal from public.point_wallets where user_id = v_win.user_id;
    return jsonb_build_object(
      'granted', false, 'already', true, 'amount', v_win.reward_points,
      'balance', coalesce(v_bal, 0), 'user_id', v_win.user_id
    );
  end if;

  /* 이 당첨 건에 회원이 안 붙어 있으면, 같은 유튜브 계정의 회원 연결표에서 찾아 채운다.
     (나중에 회원을 연결한 경우 먼저 당첨된 건이 비어 있는 문제를 스스로 고친다.) */
  if v_win.user_id is null then
    select l.user_id into v_linked
      from public.chat_event_user_links l
     where l.platform_user_id = v_win.user_key
       and l.user_id is not null;

    if v_linked is not null then
      update public.chat_event_winners
         set user_id = v_linked
       where id = v_win.id;
      v_win.user_id := v_linked;
    end if;
  end if;

  if v_win.user_id is null then
    return jsonb_build_object('granted', false, 'reason', 'no_member');
  end if;

  v_amt := greatest(coalesce(v_win.reward_points, 5000), 0);
  if v_amt = 0 then
    return jsonb_build_object('granted', false, 'reason', 'zero');
  end if;

  select round_no, coalesce(round_kind, 'time')
    into v_round_no, v_round_kind
    from public.chat_event_rounds
   where id = v_win.round_id;

  insert into public.point_wallets (user_id, balance, updated_at)
  values (v_win.user_id, 0, now())
  on conflict (user_id) do nothing;

  update public.point_wallets
     set balance    = balance + v_amt,
         updated_at = now()
   where user_id = v_win.user_id
  returning balance into v_bal;

  insert into public.point_transactions (user_id, amount, kind, memo)
  values (v_win.user_id, v_amt, 'earn',
          case when v_round_no is null then '채팅 이벤트 당첨 적립 '
               else '채팅 이벤트 ' || v_round_no || '회차 당첨 적립 ' end
          || to_char(v_amt, 'FM999,999') || 'P')
  returning id into v_tx_id;

  /* 채팅 이벤트·채팅 게이지 적립금은 지급한 날(한국시간) 24:00 = 다음날 00:00에 소멸한다.
     지갑 잔액과 별도로 '묶음(lot)'을 남겨, 주문에서 적립금을 쓸 때
     소멸 예정 묶음부터 차감되게 한다(다 쓴 뒤 자정에 또 깎이지 않게). */
  insert into public.event_point_lots
    (user_id, source, amount, remaining, expires_on, source_tx_id, winner_id, label)
  values
    (v_win.user_id,
     case when v_round_kind = 'gauge' then 'gauge' else 'chat' end,
     v_amt, v_amt, (now() at time zone 'Asia/Seoul')::date, v_tx_id, v_win.id,
     case when v_round_kind = 'gauge' then '채팅 게이지 보너스 룰렛' else '채팅 이벤트' end);

  update public.chat_event_winners
     set points_granted = true,
         granted_at     = now()
   where id = v_win.id;

  return jsonb_build_object(
    'granted', true, 'amount', v_amt, 'balance', coalesce(v_bal, 0),
    'user_id', v_win.user_id,
    'expires_on', to_char((now() at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD')
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_adjust_points(p_user_id uuid, p_amount integer, p_memo text DEFAULT NULL::text, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
      declare
      v_balance int := 0;
      v_new     int := 0;
      v_memo    text;
      v_tx_id   bigint;
      v_src     text;
      begin
      perform private.assert_admin(p_pin);
      if p_user_id is null then
      raise exception '적립금을 지급할 회원을 골라 주세요.' using errcode = '22023';
      end if;
      if p_amount is null or p_amount = 0 then
      raise exception '지급(+) 또는 차감(-)할 적립금을 입력해 주세요.' using errcode = '22023';
      end if;
      if p_amount > 100000000 or p_amount < -100000000 then
      raise exception '한 번에 1억 P 이하로 입력해 주세요.' using errcode = '22023';
      end if;
      if not exists (select 1 from auth.users u where u.id = p_user_id) then
      raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
      end if;
      insert into public.point_wallets (user_id, balance, updated_at)
      values (p_user_id, 0, now())
      on conflict (user_id) do nothing;
      select balance into v_balance
      from public.point_wallets
      where user_id = p_user_id
      for update;
      v_balance := coalesce(v_balance, 0);
      if p_amount < 0 and v_balance + p_amount < 0 then
      raise exception '보유 적립금(%P)보다 많이 차감할 수 없습니다.', v_balance
      using errcode = '22023';
      end if;
      if p_amount < 0 then
      perform private.consume_chat_event_lots(p_user_id, -p_amount);
      end if;
      update public.point_wallets
      set balance    = balance + p_amount,
      updated_at = now()
      where user_id = p_user_id
      returning balance into v_new;
      v_memo := nullif(btrim(coalesce(p_memo, '')), '');
      if v_memo is null then
      v_memo := case when p_amount > 0 then '사장님 지급' else '사장님 차감' end;
      end if;
      insert into public.point_transactions (user_id, amount, kind, memo)
      values (p_user_id, p_amount, 'admin', v_memo)
      returning id into v_tx_id;

      /* 2026-12-22: 지급 메모가 4개 이벤트(구독 인증 · 창파나이트 출몰)면 이벤트 묶음(lot)을 남긴다.
         · 창파나이트: 오늘 24:00 소멸 (다음날 00:00)
         · 구독 인증 : 소멸 없음
         그 밖의 메모(일반 지급)는 이벤트가 아니므로 묶음을 만들지 않는다. */
      if p_amount > 0 then
        v_src := private.event_point_source('admin', v_memo);
        if v_src is not null then
          insert into public.event_point_lots
            (user_id, source, amount, remaining, expires_on, source_tx_id, label)
          values
            (p_user_id, v_src, p_amount, p_amount,
             case when v_src = 'subscription' then null
                  else (now() at time zone 'Asia/Seoul')::date end,
             v_tx_id, v_memo);
        end if;
      end if;
      return jsonb_build_object(
      'user_id', p_user_id,
      'amount',  p_amount,
      'balance', v_new
      );
      end;
      $function$;

CREATE OR REPLACE FUNCTION public.admin_grant_subscription_points(p_user_id uuid, p_points integer, p_pin text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'private', 'pg_temp'
AS $function$
declare
  v_balance int := 0;
  v_new     int := 0;
  v_at      timestamptz;
  v_tx_id   bigint;
  v_dup     boolean;
begin
  perform private.assert_admin(p_pin);

  if p_user_id is null then
    raise exception '적립금을 지급할 회원을 골라 주세요.' using errcode = '22023';
  end if;
  if p_points is null or p_points < 1 then
    raise exception '지급할 구독 인증 포인트를 1P 이상 입력해 주세요.' using errcode = '22023';
  end if;
  if p_points > 100000000 then
    raise exception '한 번에 1억 P 이하로 입력해 주세요.' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception '회원을 찾을 수 없습니다.' using errcode = '22023';
  end if;

  /* 지갑 행을 잠근 뒤 중복을 확인한다 — 동시에 두 번 눌러도 한 번만 통과 */
  insert into public.point_wallets (user_id, balance, updated_at)
  values (p_user_id, 0, now())
  on conflict (user_id) do nothing;

  select balance into v_balance
    from public.point_wallets
   where user_id = p_user_id
     for update;
  v_balance := coalesce(v_balance, 0);

  select exists (
    select 1 from public.point_transactions t
     where t.user_id = p_user_id
       and t.kind = 'admin'
       and t.memo = '유튜브 구독 인증'
       and t.amount > 0
  ) into v_dup;
  if v_dup then
    raise exception '이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회만 지급)' using errcode = '23505';
  end if;

  update public.point_wallets
     set balance    = balance + p_points,
         updated_at = now()
   where user_id = p_user_id
  returning balance into v_new;

  begin
    insert into public.point_transactions (user_id, amount, kind, memo)
    values (p_user_id, p_points, 'admin', '유튜브 구독 인증')
    returning created_at, id into v_at, v_tx_id;
  exception when unique_violation then
    raise exception '이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회만 지급)' using errcode = '23505';
  end;

  /* 2026-12-22: 구독 인증 적립금은 이벤트 포인트 묶음으로 남긴다 — 주문당 5,000P 합산 한도에
     포함되지만 소멸은 없다(expires_on = null). */
  insert into public.event_point_lots
    (user_id, source, amount, remaining, expires_on, source_tx_id, label)
  values
    (p_user_id, 'subscription', p_points, p_points, null, v_tx_id, '유튜브 구독 인증');

  return jsonb_build_object(
    'user_id',    p_user_id,
    'amount',     p_points,
    'balance',    v_new,
    'granted_at', v_at
  );
end;
$function$;

-- ── 7) 주문 취소·환불 — 이벤트 묶음 정확히 복원 ─────────────────────────────
CREATE OR REPLACE FUNCTION private.refund_order_points(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'private', 'public', 'pg_temp'
AS $function$
declare
v_order  public.orders;
v_refund integer := 0;
v_today  date := (now() at time zone 'Asia/Seoul')::date;
v_red    record;
begin
select * into v_order
from public.orders
where id = p_order_id
for update;
if not found then
return 0;
end if;
if v_order.user_id is null or coalesce(v_order.used_points, 0) <= 0 then
return 0;
end if;
if exists (
select 1
from public.point_transactions t
where t.order_no = v_order.order_no
and t.kind = 'refund'
) then
return 0;
end if;
v_refund := v_order.used_points;
insert into public.point_wallets (user_id, balance, updated_at)
values (v_order.user_id, v_refund, now())
on conflict (user_id) do update
set balance    = public.point_wallets.balance + excluded.balance,
updated_at = now();
insert into public.point_transactions (user_id, amount, kind, order_no, memo)
values (v_order.user_id, v_refund, 'refund', v_order.order_no, '주문 취소 적립금 환불');

/* 이 주문에서 쓴 이벤트 적립금 묶음을 정확히 되돌린다.
   · 아직 소멸 전인 묶음(오늘 24:00 소멸 · 구독 인증)은 그 묶음 그대로 복원
   · 이미 소멸한 묶음은 되살리지 않는다 — 지갑 잔액으로만 돌아가 일반 적립금이 된다. */
for v_red in
select r.lot_id, r.amount
from public.order_point_redemptions r
where r.order_id = v_order.id
and r.lot_id is not null
loop
update public.event_point_lots l
set remaining = least(l.amount, l.remaining + v_red.amount)
where l.id = v_red.lot_id
and l.expired_at is null
and (l.expires_on is null or l.expires_on >= v_today);
end loop;

delete from public.order_point_redemptions where order_id = v_order.id;

return v_refund;
end;
$function$;

revoke all on function private.refund_order_points(uuid) from public;

-- ── 8) 마이페이지 · 주문 — 이벤트 포인트 현황·한도·차감 ──────────────────────
CREATE OR REPLACE FUNCTION public.my_points(p_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid      uuid := auth.uid();
  v_balance  int := 0;
  v_rate     numeric := 2;
  v_list     jsonb;
  v_today    date := (now() at time zone 'Asia/Seoul')::date;
  v_event    int := 0;   -- 살아 있는 이벤트 적립금 합계 (구독·창파나이트·채팅·게이지)
  v_expiring int := 0;   -- 오늘 24:00에 소멸하는 이벤트 적립금
  v_exp_on   date;
  v_forever  int := 0;   -- 무기한 이벤트 적립금 (구독 인증)
  v_chat     int := 0;   -- 채팅 이벤트·채팅 게이지 묶음만 (옛 화면 호환)
  v_chat_on  date;
  v_cap      int := 0;
  v_live     int := 0;
  v_max      int := 0;
begin
  if v_uid is null then
    raise exception '로그인 후 이용해 주세요.' using errcode = '28000';
  end if;

  /* 자정이 지난 이벤트 적립금은 마이페이지를 열 때 바로 정리한다(지연 만료). */
  perform public.expire_event_points();

  select coalesce(balance, 0) into v_balance
    from public.point_wallets
   where user_id = v_uid;

  select coalesce(point_rate, 2) into v_rate
    from public.shop_public_settings
   where id = 1;

  select coalesce(sum(l.remaining), 0),
         coalesce(sum(case when l.expires_on = v_today then l.remaining else 0 end), 0),
         min(case when l.expires_on = v_today then l.expires_on end),
         coalesce(sum(case when l.expires_on is null then l.remaining else 0 end), 0),
         coalesce(sum(case when l.source in ('chat', 'gauge') then l.remaining else 0 end), 0),
         min(case when l.source in ('chat', 'gauge') then l.expires_on end)
    into v_event, v_expiring, v_exp_on, v_forever, v_chat, v_chat_on
    from public.event_point_lots l
   where l.user_id = v_uid
     and l.remaining > 0
     and l.expired_at is null
     and (l.expires_on is null or l.expires_on >= v_today);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',         t.id,
           'amount',     t.amount,
           'kind',       t.kind,
           'order_no',   t.order_no,
           'memo',       t.memo,
           'created_at', t.created_at
         ) order by t.created_at desc, t.id desc), '[]'::jsonb)
    into v_list
    from (
      select *
        from public.point_transactions
       where user_id = v_uid
       order by created_at desc, id desc
       limit greatest(1, least(coalesce(p_limit, 30), 100))
    ) t;

  /* 이벤트 적립금(구독 인증 · 창파나이트 · 채팅 이벤트 · 채팅 게이지)은
     주문 1건당 합쳐서 최대 5,000P까지만 쓸 수 있으므로,
     '보유액 그대로'가 아니라 '이번 주문에 쓸 수 있는 금액'을 함께 내려준다. */
  v_cap  := private.event_point_order_cap();
  v_live := least(greatest(coalesce(v_event, 0), 0), greatest(coalesce(v_balance, 0), 0));
  v_max  := (greatest(coalesce(v_balance, 0), 0) - v_live) + least(v_live, v_cap);

  return jsonb_build_object(
    'balance',                  coalesce(v_balance, 0),
    'rate',                     coalesce(v_rate, 2),
    'transactions',             coalesce(v_list, '[]'::jsonb),
    'event_points',             v_live,
    'event_expiring_points',    least(greatest(coalesce(v_expiring, 0), 0), v_live),
    'event_expiring_on',        case when coalesce(v_expiring, 0) > 0 then to_char(v_exp_on, 'YYYY-MM-DD') else null end,
    'event_nonexpiring_points', least(greatest(coalesce(v_forever, 0), 0), v_live),
    'event_order_cap',          v_cap,
    'event_usable',             least(v_live, v_cap),
    'max_usable_points',        v_max,
    /* 옛 화면·캐시 호환 — 채팅 이벤트(게이지 포함) 묶음만 따로 내려준다. */
    'chat_event_points',        least(greatest(coalesce(v_chat, 0), 0), v_live),
    'chat_event_expires_on',    case when coalesce(v_chat, 0) > 0 then to_char(v_chat_on, 'YYYY-MM-DD') else null end,
    'chat_event_order_cap',     v_cap,
    'chat_event_usable',        least(least(greatest(coalesce(v_chat, 0), 0), v_live), v_cap)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.place_order(p_customer jsonb, p_items jsonb, p_use_points integer DEFAULT 0, p_payment_method text DEFAULT 'bank'::text, p_coupon_id text DEFAULT NULL::text, p_oripa_reward text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid        uuid := auth.uid();
  v_require    boolean := false;
  v_rate       numeric(5,2) := 2;
  v_ship_fee   int := 4000;
  v_threshold  int := 100000;
  v_ship       int := 0;
  v_ship_base  int := 0;
  v_ship_able  boolean := false;
  v_row        jsonb;
  v_core       jsonb;
  v_order_id   uuid;
  v_order_no   text;
  v_created    timestamptz;
  v_subtotal   int := 0;
  v_earn_raw   numeric := 0;
  v_has_reg    boolean := false;
  v_reg_total  int := 0;
  v_oripa_qty  int := 0;
  v_oripa_amt  int := 0;
  v_miss_qty   int := 0;
  v_reward     text := nullif(lower(btrim(coalesce(p_oripa_reward, ''))), '');
  v_use        int := greatest(0, coalesce(p_use_points, 0));
  v_balance    int := 0;
  /* 2026-12-22: 이벤트 적립금(구독 인증 · 창파나이트 · 채팅 이벤트 · 채팅 게이지)은
     주문 1건당 합쳐서 최대 5,000P까지만 사용합니다.
     (지갑 잔액 하나에 일반 적립금과 이벤트 적립금이 섞여 있어,
      살아 있는 묶음(event_point_lots)의 남은 합계로 이번 주문의 한도를 계산한다.) */
  v_event       int := 0;   -- 만료 전 이벤트 적립금 잔액 (4개 이벤트 합산)
  v_event_cap   int := 0;   -- 주문 1건당 이벤트 적립금 사용 한도 (5,000P)
  v_event_allow int := 0;   -- 이번 주문에 쓸 수 있는 이벤트 적립금
  v_event_used  int := 0;   -- 이번 주문에서 실제로 쓴 이벤트 적립금
  v_regular     int := 0;   -- 일반(영구) 적립금 잔액
  v_use_max     int := 0;   -- 이번 주문에 쓸 수 있는 적립금 최대
  v_earn       int := 0;
  v_step1      numeric;
  v_step2      numeric;
  v_total      int := 0;
  v_method     text := case when lower(btrim(coalesce(p_payment_method, 'bank'))) = 'card' then 'card' else 'bank' end;
  v_card_rate  numeric := 1;
  v_grade_rates jsonb := '{}'::jsonb;
  v_member_rate numeric;
  v_member_grade text;
  v_coupon_key text := nullif(btrim(coalesce(p_coupon_id, '')), '');
  v_coupon     public.user_coupons;
  v_coupon_disc int := 0;
  v_name       text := nullif(btrim(coalesce(jsonb_extract_path_text(p_customer, 'name'), '')), '');
  v_phone      text := regexp_replace(coalesce(jsonb_extract_path_text(p_customer, 'phone'), ''), '[^0-9]', '', 'g');
begin
  perform public.expire_unpaid_orders();
  /* 이벤트 적립금 — 자정이 지난 미사용분을 주문 직전에 정리한다(지연 만료). */
  perform public.expire_event_points();

  select require_login_to_order, coalesce(point_rate, 2),
         coalesce(shipping_fee, 4000), coalesce(free_shipping_threshold, 100000),
         coalesce(card_point_rate, 1), coalesce(card_grade_rates, '{}'::jsonb)
    into v_require, v_rate, v_ship_fee, v_threshold, v_card_rate, v_grade_rates
  from public.shop_public_settings
  where id = 1;

  if coalesce(v_require, false) and v_uid is null then
    raise exception '이 쇼핑몰은 회원만 주문할 수 있습니다. 로그인 또는 회원가입 후 주문해 주세요.'
      using errcode = '42501';
  end if;

  if v_name is null then
    raise exception '주문자명을 입력해 주세요.' using errcode = '22023';
  end if;
  if length(v_phone) not between 9 and 11 then
    raise exception '연락처를 정확히 입력해 주세요.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '주문할 상품이 없습니다.' using errcode = '22023';
  end if;
  if v_use between 1 and 100000000 and v_uid is null then
    raise exception '적립금은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
  end if;

  -- 쿠폰: 같은 회원이 동시에 두 건으로 쓰지 못하게 회원 단위 잠금
  if v_coupon_key is not null then
    if v_uid is null then
      raise exception '쿠폰은 로그인한 회원만 사용할 수 있습니다.' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtext('apo-coupon:' || v_uid::text));
  end if;

  -- 카드결제: 회원 개별 적립률 → 회원등급 기본 적립률 → 카드 기본 적립률 순서
  if v_method = 'card' then
    if v_uid is not null then
      select p.card_point_rate, p.member_grade
        into v_member_rate, v_member_grade
      from public.profiles p
      where p.id = v_uid;
      v_rate := coalesce(
        v_member_rate,
        (v_grade_rates ->> coalesce(v_member_grade, 'bronze'))::numeric,
        (v_grade_rates ->> 'bronze')::numeric,
        v_card_rate,
        1
      );
    else
      v_rate := coalesce((v_grade_rates ->> 'bronze')::numeric, v_card_rate, 1);
    end if;
  end if;

  v_row := private.create_order_row(p_customer);
  v_order_id := (jsonb_extract_path_text(v_row, 'id'))::uuid;
  v_order_no := jsonb_extract_path_text(v_row, 'order_no');
  v_created := (jsonb_extract_path_text(v_row, 'created_at'))::timestamptz;

  v_core := private.order_core(v_order_id, p_items, v_created, v_rate, (v_method = 'card'));
  v_subtotal := coalesce((jsonb_extract_path_text(v_core, 'subtotal'))::int, 0);
  v_earn_raw := coalesce((jsonb_extract_path_text(v_core, 'earn_raw'))::numeric, 0);
  v_has_reg := coalesce((jsonb_extract_path_text(v_core, 'has_regular'))::boolean, false);
  v_reg_total := coalesce((jsonb_extract_path_text(v_core, 'regular_amount'))::int, 0);

  -- 주문 시점의 상품별 꽝 적립금 설정을 주문 줄에 snapshot 합니다.
  -- (나중에 상품 설정을 바꿔도 이미 들어온 주문은 그대로)
  update public.order_items i
     set oripa_miss_reward_enabled = p.oripa_miss_reward_enabled,
         oripa_miss_reward_amount  = case
                                       when p.type = 'oripa'
                                            and coalesce(p.oripa_miss_reward_enabled, true)
                                       then greatest(0, p.oripa_miss_reward_amount)
                                       else 0
                                     end
    from public.products p
   where p.id = i.product_id
     and i.order_id = v_order_id;

  -- 오리파 구수·금액 (꽝 보상 기본값 · 배송비 계산에 씀)
  select coalesce(sum(case when p.type = 'oripa' then i.qty else 0 end), 0),
         coalesce(sum(case when p.type = 'oripa' then i.line_total else 0 end), 0)
    into v_oripa_qty, v_oripa_amt
  from public.order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = v_order_id;

  -- 꽝 적립금이 켜진(금액 > 0) 오리파 구수
  select coalesce(sum(i.qty), 0)
    into v_miss_qty
  from public.order_items i
  where i.order_id = v_order_id
    and i.oripa_miss_reward_amount > 0;

  -- 2026-12-09: 손님 주문서에서 꽝 보상 선택칸을 없앴습니다. 손님은 고르지 않습니다.
  --  · 꽝 적립금이 켜진(금액 > 0) 오리파가 담기면 기본값 'points_1000'(꽝 적립금 지급)을 자동으로 저장합니다.
  --    (값이 없거나 빈 값, 알 수 없는 값이어도 points_1000)
  --  · 'ar_card' 는 사장님이 따로 지정한 경우에만 그대로 둡니다.
  --  · 꽝 적립금이 꺼진 오리파뿐이거나 오리파가 없으면 null 입니다.
  if v_oripa_qty > 0 and v_miss_qty > 0 then
    if v_reward is distinct from 'ar_card' then
      v_reward := 'points_1000';
    end if;
  else
    v_reward := null;
  end if;

  -- ── 쿠폰 할인 ──────────────────────────────────────────────
  if v_coupon_key is not null then
    perform private.issue_member_coupons(v_uid);

    if v_coupon_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into v_coupon
        from public.user_coupons c
       where c.id = v_coupon_key::uuid
         and c.user_id = v_uid
       for update;
    else
      select * into v_coupon
        from public.user_coupons c
       where c.user_id = v_uid
         and c.kind = v_coupon_key
       for update;
    end if;

    if not found then
      raise exception '사용할 수 없는 쿠폰입니다. 주문서를 새로 열어 주세요.' using errcode = '22023';
    end if;
    if v_coupon.status <> 'available' then
      raise exception '이미 사용했거나 만료된 쿠폰입니다.' using errcode = '22023';
    end if;
    if v_subtotal < v_coupon.min_subtotal then
      raise exception '이 쿠폰은 상품 합계 %원 이상일 때 사용할 수 있습니다.', v_coupon.min_subtotal
        using errcode = '22023';
    end if;

    v_coupon_disc := least(v_coupon.discount_amount, v_subtotal);
  end if;

  -- ── 배송비 ──────────────────────────────────────────────────
  --  · 꽝 적립금/보상 없음(null) : 오리파는 보낼 물건이 없어 제외 → 일반 상품 금액만으로 계산
  --  · points_1000 : 위와 같음 (오리파 제외)
  --  · ar_card     : AR 카드를 보내야 하므로 오리파 금액도 합산 → 상품 합계 전체로 계산
  v_ship_base := v_reg_total;
  v_ship_able := v_has_reg;
  if v_reward = 'ar_card' then
    v_ship_able := true;
    v_ship_base := v_subtotal;
  end if;

  if v_ship_able then
    v_ship := v_ship_fee;
    if v_threshold between 1 and 1000000000
       and v_ship_base not between 0 and v_threshold - 1 then
      v_ship := 0;
    elsif v_uid is not null and exists (
      select 1 from public.orders o
      where o.user_id = v_uid
        and o.status in ('paid', 'opened', 'preparing')
        and o.has_regular
        and o.id <> v_order_id
    ) then
      v_ship := 0;
    end if;
  end if;

  if v_use between 1 and 1000000000 then
    if v_use not between 0 and greatest(0, v_subtotal - v_coupon_disc) + v_ship then
      raise exception '적립금은 쿠폰 할인 후 결제 금액(%)보다 많이 사용할 수 없습니다.',
        greatest(0, v_subtotal - v_coupon_disc) + v_ship
        using errcode = '22023';
    end if;

    select balance into v_balance
    from public.point_wallets
    where user_id = v_uid
    for update;

    if v_balance is null or v_use not between 0 and v_balance then
      raise exception '보유 적립금이 부족합니다. (보유 %P)', coalesce(v_balance, 0) using errcode = '22023';
    end if;

    /* ── 이벤트 적립금 사용 한도 (주문 1건당 합산 최대 5,000P) ────────────────
       · 대상: 구독 인증 · 창파나이트 출몰 · 채팅 이벤트 · 채팅 게이지 보너스 룰렛
       · 일반 적립금 = 지갑 잔액 - 살아 있는 이벤트 적립금(묶음 remaining 합)
       · 이번 주문 최대 = 일반 적립금 + min(이벤트 적립금, 5,000)
       · 이벤트 적립금이 7,000P 있어도 한 주문에서는 5,000P 까지,
         남은 이벤트 적립금은 다음 주문에서 다시 5,000P 한도로 쓸 수 있다
         (소멸 대상 묶음은 그날 24:00에 소멸).
       · 손님이 화면을 조작해 한도를 넘겨 보내도 서버에서 거절한다. */
    v_event_cap := private.event_point_order_cap();

    select coalesce(sum(l.remaining), 0)
      into v_event
      from public.event_point_lots l
     where l.user_id = v_uid
       and l.remaining > 0
       and l.expired_at is null
       and (l.expires_on is null or l.expires_on >= (now() at time zone 'Asia/Seoul')::date);

    v_event       := least(greatest(coalesce(v_event, 0), 0), greatest(v_balance, 0));
    v_regular     := greatest(v_balance, 0) - v_event;
    v_event_allow := least(v_event, v_event_cap);
    v_use_max     := v_regular + v_event_allow;

    if v_use > v_use_max then
      raise exception '이벤트 적립금은 주문 1건당 최대 %P까지 사용할 수 있습니다. 이번 주문에는 최대 %P까지 사용할 수 있습니다.',
        to_char(v_event_cap, 'FM999,999,999'), to_char(v_use_max, 'FM999,999,999')
        using errcode = '22023';
    end if;
  end if;

  -- 적립은 쿠폰 할인·적립금 사용을 뺀 실결제 상품 금액 기준
  if v_coupon_disc > 0 or v_use between 1 and 1000000000 then
    if v_subtotal between 1 and 1000000000 then
      v_earn_raw := v_earn_raw * greatest(0, v_subtotal - v_coupon_disc - v_use)::numeric / v_subtotal::numeric;
    else
      v_earn_raw := 0;
    end if;
  end if;

  v_step1 := round(v_earn_raw / 10.0) * 10;
  v_step2 := round(v_step1 / 100.0) * 100;
  v_earn := greatest(0, v_step2)::int;

  /* 2026-12-15: 비회원 주문(로그인 없음)은 번호·이름이 회원과 같아도 적립금을 계산하지 않습니다. */
  if v_uid is null then
    v_earn := 0;
  end if;
  v_total := v_subtotal - v_coupon_disc - v_use + v_ship;

  -- 페이앱 최소 결제금액 1,000원
  if v_method = 'card' and v_total between 1 and 999 then
    raise exception '카드결제는 1,000원 이상만 가능합니다. (결제 금액 %) 계좌이체를 선택해 주세요.', v_total
      using errcode = '22023';
  end if;

  if v_total = 0 then
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
           used_points = v_use,
           earned_points = v_earn,
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
           payment_method = 'bank',
           status = 'paid',
           paid_at = v_created,
           updated_at = now()
     where id = v_order_id;
  else
    update public.orders
       set total_amount = v_total,
           subtotal_amount = v_subtotal,
           shipping_fee = v_ship,
           has_regular = v_ship_able,
           regular_amount = v_ship_base,
           oripa_miss_reward = v_reward,
           oripa_qty = v_oripa_qty,
           oripa_amount = v_oripa_amt,
           used_points = v_use,
           earned_points = v_earn,
           coupon_id = case when v_coupon_disc > 0 then v_coupon.kind else null end,
           coupon_discount = v_coupon_disc,
           payment_method = v_method,
           updated_at = now()
     where id = v_order_id;
  end if;

  if v_coupon_disc > 0 then
    update public.user_coupons
       set status = 'used',
           used_at = now(),
           used_order_id = v_order_id
     where id = v_coupon.id;
  end if;

  if v_use between 1 and 1000000000 then
    /* 이벤트 적립금(오늘 24:00 소멸분 → 구독 인증)부터 먼저, 나머지는 일반 적립금에서 쓴다.
       이번 주문에서 이벤트 적립금은 한도(5,000P)까지만 차감하고,
       어느 묶음에서 얼마를 썼는지 남겨 취소·환불 때 그대로 되돌린다. */
    v_event_used := least(v_use, v_event_allow);
    if v_event_used > 0 then
      perform private.consume_event_point_lots(v_uid, v_event_used, v_order_id);
    end if;

    update public.point_wallets
       set balance = balance - v_use, updated_at = now()
     where user_id = v_uid;

    insert into public.point_transactions (user_id, amount, kind, order_no, memo)
    values (v_uid, -v_use, 'use', v_order_no, '주문 적립금 사용');
  end if;

  if v_total = 0 then
    perform private.award_order_points(v_order_id);
    perform private.refund_shipping_for_bundle(v_uid);
  end if;

  return public.order_json(v_order_id);
end;
$function$;

-- ── 9) 권한 (기존 함수와 같은 기준으로 맞춘다) ───────────────────────────────
grant execute on function public.my_points(integer) to anon, authenticated, service_role;
grant execute on function public.place_order(jsonb, jsonb, integer, text, text, text) to anon, authenticated, service_role;
grant execute on function public.admin_adjust_points(uuid, integer, text, text) to anon, authenticated, service_role;
grant execute on function public.admin_grant_subscription_points(uuid, integer, text) to anon, authenticated, service_role;

commit;
