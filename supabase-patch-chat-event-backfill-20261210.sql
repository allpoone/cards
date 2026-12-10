-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 적립금 — 패치 이전 지급분 '오늘 24:00 소멸' 백필 (2026-12-10)
--
--  요청(2026-12-10): "이전에 지급한거도 오늘지나면 다없애게해줘"
--
--  무엇을 하나
--   · supabase-patch-chat-event-daily-expire.sql('당일 소멸 패치')은 그날 지급분만
--     묶음(lot)으로 남기고, 그 이전 지급분(2026-12-05~12-09)은 소급 회수하지 않도록
--     두었다. 이 패치가 그 이전 지급분 중 '아직 쓰지 않고 남은 금액'을
--     expires_on = 오늘(2026-12-10 KST) 묶음으로 채워, 오늘 24:00에 함께 소멸시킨다.
--
--  남은 금액을 어떻게 구하나 (중요)
--   · 지갑 잔액에는 채팅 이벤트 적립금과 가입 5,000P·주문 적립·오리파 선착순 보너스·
--     꽝 적립금이 섞여 있고, 어떤 포인트를 썼는지는 원장에 남아 있지 않다.
--   · 그래서 '채팅 이벤트 적립금부터 먼저 쓴다'(2026-12-10부터 적용 중인 규칙)를
--     과거 원장에 그대로 적용해 계산한다: point_transactions 전체를 시간순으로
--     재생하며, 지출이 생기면 먼저 받은 이벤트 적립금부터 차감(FIFO)한다.
--   · 결과: 이미 주문 등으로 다 쓴 지급분은 0(묶음 없음), 남은 지급분만 오늘 소멸
--     묶음이 된다. 다른 사유로 받은 적립금(오리파 보너스·꽝 적립금 등)은 건드리지 않는다.
--   · 계산은 원장에서 그때그때 다시 구한다(금액 하드코딩 없음).
--
--  멱등·안전
--   · 묶음에 원장 번호(source_tx_id)를 남기고 유일 인덱스로 막는다. 다시 실행해도
--     같은 지급분이 두 번 들어가지 않는다.
--   · 오늘 이미 만들어진 묶음(당일 소멸 패치 9번, 예: @아무거나준-d2q 3,000P)은
--     원장과 연결해 두고 건너뛴다(중복 없음).
--   · 오늘 이미 있는 묶음의 남은 금액을 뺀 지갑 잔액을 넘지 않게 잰다.
--   · 이 패치 자체는 지갑 잔액·포인트 내역을 바꾸지 않는다. 실제 회수는 오늘 24:00
--     expire_chat_event_points()가 한다(내역 kind='expire').
-- ═══════════════════════════════════════════════════════════════════════

-- 1) 묶음에 '어느 지급 건인지' 원장 번호를 남긴다 (멱등 키) -----------------
alter table public.chat_event_point_lots
  add column if not exists source_tx_id bigint;

alter table public.chat_event_point_lots
  drop constraint if exists chat_event_point_lots_source_tx_fk;

alter table public.chat_event_point_lots
  add constraint chat_event_point_lots_source_tx_fk
  foreign key (source_tx_id) references public.point_transactions (id) on delete set null;

create unique index if not exists chat_event_point_lots_source_tx_uidx
  on public.chat_event_point_lots (source_tx_id)
  where source_tx_id is not null;


-- 2) 오늘 이미 만들어진 묶음(당일 지급분)을 원장과 연결한다 ------------------
--    (같은 지급 건에 묶음이 두 번 생기지 않게 하는 기준이 된다)
update public.chat_event_point_lots l
   set source_tx_id = t.id
  from public.chat_event_winners w
  join public.point_transactions t
    on t.user_id     = w.user_id
   and t.created_at  = w.granted_at
   and t.kind        = 'earn'
   and t.memo like '채팅 이벤트%당첨 적립%'
 where l.winner_id     = w.id
   and l.source_tx_id is null
   and not exists (select 1 from public.chat_event_point_lots x where x.source_tx_id = t.id);


-- 3) 패치 이전(오늘 00:00 KST 이전) 지급분 중 미사용 잔액 백필 --------------
--    · pool  : 원장을 시간순으로 재생했을 때 남은 이벤트 적립금(이벤트 우선 차감)
--    · rem   : 지급 건별 남은 금액 = min(지급액, max(0, 그 건까지 누적 지급 - 총 소진))
--    · rem2  : 오늘 이미 있는 묶음을 뺀 지갑 잔액을 넘지 않게, 오래된 지급분부터 깎아 맞춘 값
insert into public.chat_event_point_lots
       (user_id, winner_id, source_tx_id, amount, remaining, expires_on, created_at)
with cfg as (
  select (now() at time zone 'Asia/Seoul')::date as today,
         (date_trunc('day', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul' as start_ts
),
/* 오늘 이전에 지급된 채팅 이벤트 적립금(= 원장 earn + '채팅 이벤트 … 당첨 적립') */
ev as (
  select t.id, t.user_id, t.created_at, t.amount
    from public.point_transactions t, cfg
   where t.kind = 'earn'
     and t.memo like '채팅 이벤트%당첨 적립%'
     and t.created_at < cfg.start_ts
     and t.user_id is not null
),
/* 원장 재생용: 이벤트 지급은 +, 지출은 -, 그 밖의 적립은 0(이벤트 잔액에 영향 없음) */
dx as (
  select t.user_id, t.created_at, t.id,
         case when t.amount > 0 and t.kind = 'earn' and t.memo like '채팅 이벤트%당첨 적립%' then t.amount
              when t.amount < 0 then t.amount
              else 0 end as d
    from public.point_transactions t
   where t.user_id in (select user_id from ev)
     and t.created_at < (select start_ts from cfg)
),
/* 남은 이벤트 적립금 = max(0, 뒤에서부터 더한 값의 최대)  ← 이벤트 우선 차감(FIFO) 결과 */
pool as (
  select user_id, greatest(0, max(sfx))::int as pool
    from (
      select user_id,
             sum(d) over (partition by user_id
                          order by created_at, id
                          rows between current row and unbounded following) as sfx
        from dx
    ) s
   group by user_id
),
grant_total as (
  select user_id, sum(amount)::int as total from ev group by user_id
),
lots as (
  select e.id, e.user_id, e.created_at, e.amount,
         sum(e.amount) over (partition by e.user_id
                             order by e.created_at, e.id
                             rows between unbounded preceding and current row)::int as cum,
         g.total, p.pool,
         coalesce(pw.balance, 0) as bal,
         coalesce((select sum(l.remaining) from public.chat_event_point_lots l
                    where l.user_id = e.user_id and l.remaining > 0), 0) as existing_lots
    from ev e
    join grant_total g on g.user_id = e.user_id
    join pool        p on p.user_id = e.user_id
    left join public.point_wallets pw on pw.user_id = e.user_id
   where not exists (select 1 from public.chat_event_point_lots l where l.source_tx_id = e.id)
),
calc as (
  select l.*,
         least(l.amount, greatest(0, l.cum - (l.total - l.pool))) as rem,
         l.bal - l.existing_lots as avail
    from lots l
),
ord as (
  select c.*,
         sum(c.rem) over (partition by c.user_id) as sum_rem,
         sum(c.rem) over (partition by c.user_id
                          order by c.created_at, c.id
                          rows between unbounded preceding and 1 preceding) as cum_before
    from calc c
)
select o.user_id,
       (select w.id from public.chat_event_winners w
         where w.user_id = o.user_id and w.granted_at = o.created_at
         limit 1) as winner_id,
       o.id as source_tx_id,
       o.amount,
       greatest(0, o.rem - greatest(0, (o.sum_rem - o.avail) - coalesce(o.cum_before, 0))) as remaining,
       (select today from cfg) as expires_on,
       o.created_at
  from ord o
 where o.rem > 0
   and greatest(0, o.rem - greatest(0, (o.sum_rem - o.avail) - coalesce(o.cum_before, 0))) > 0;


-- 4) 소멸 내역 문구 — 이전 지급분은 '지급일'이 오늘이 아니므로 구분해 적는다 ----
CREATE OR REPLACE FUNCTION public.expire_chat_event_points()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
      from public.chat_event_point_lots l
     where l.remaining > 0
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
      select l.id, l.remaining, l.expires_on, l.created_at
        from public.chat_event_point_lots l
       where l.user_id = v_user
         and l.remaining > 0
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

        /* 백필된 이전 지급분은 지급일이 오늘이 아니므로 '이전 지급분'으로 적는다. */
        insert into public.point_transactions (user_id, amount, kind, memo)
        values (v_user, -v_take, 'expire',
                '채팅 이벤트 미사용 소멸 ' || to_char(v_take, 'FM999,999') || 'P ('
                || case when (v_lot.created_at at time zone 'Asia/Seoul')::date < v_lot.expires_on
                        then '이전 지급분'
                        else to_char(v_lot.expires_on, 'YYYY-MM-DD') || ' 지급분'
                   end
                || ')');

        v_total := v_total + v_take;
      end if;

      update public.chat_event_point_lots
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

revoke all on function public.expire_chat_event_points() from public;
revoke all on function public.expire_chat_event_points() from anon, authenticated;

notify pgrst, 'reload schema';

-- ── 실행 후 확인용 ─────────────────────────────────────────────────────
-- 회원별 '오늘 24:00 소멸 예정' 금액(마이페이지 my_points 의 chat_event_points 와 같다)
--   select p.nickname, sum(l.remaining) as event_points, min(l.expires_on) as expires_on
--     from public.chat_event_point_lots l left join public.profiles p on p.id = l.user_id
--    where l.remaining > 0
--    group by p.nickname order by 2 desc;
