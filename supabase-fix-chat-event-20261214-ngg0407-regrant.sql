-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 — 2026-12-14 @ngg0407(남궁강) 수동 지급 → 정상 지급으로 교체
--
--  사장님 지시(2026-12-14): "그냥 포인트 내역 없애고 채팅이벤트에서 두 건 지급해줘"
--
--  지금 상태(문제)
--   · 19:21:42 회원 관리 [적립금 지급]으로 6,000P가 직접 들어감
--       point_transactions 315 · kind 'admin' · memo '채팅이벤트' · 6,000P
--       (회차·당첨 건과 연결되지 않은, 이벤트 규칙 밖 지급)
--   · 당첨 2건(#417 · #421)은 그 지급에 맞춰 '지급완료'로 표시만 해 둔 상태
--
--  이 패치가 하는 일 (한 트랜잭션)
--   1) 수동 지급 원복 : 위 6,000P 묶음(lot) 삭제 → 지갑 -6,000P → 원장 315 삭제
--   2) 당첨 2건을 '미지급'으로 되돌림
--   3) 고친 지급 로직(private.chat_event_grant — admin_grant_chat_event_winner 가 부르는 함수)으로
--      #417 · #421 을 각각 지급 → 각 건마다 3,000P 적립 + 오늘(2026-12-14) 24:00 소멸 묶음
--   4) 잔액·원장·묶음 정합성 검증(어긋나면 전체 롤백)
--
--  결과: 잔액 11,000P(가입 5,000 + 이벤트 3,000×2) 그대로,
--        원장에는 '채팅 이벤트 417회차/421회차 당첨 적립 3,000P' 2줄,
--        묶음 3,000P × 2 = 6,000P 가 오늘 24:00 소멸 예정, 당첨 2건은 지급완료.
-- ═══════════════════════════════════════════════════════════════════════

begin;

do $guard$
declare
  v_uid   uuid := '81fde642-0716-4016-90cc-f25c3df9859b';   -- 남궁강
  v_bal   int;
  v_tx    public.point_transactions;
  v_lots  int;
  v_wins  int;
begin
  select coalesce(w.balance, 0) into v_bal from public.point_wallets w where w.user_id = v_uid;
  select * into v_tx from public.point_transactions where id = 315;

  select coalesce(sum(l.remaining), 0) into v_lots
    from public.chat_event_point_lots l
   where l.user_id = v_uid and l.remaining > 0;

  select count(*) into v_wins
    from public.chat_event_winners w
   where w.user_key = 'UCUtX3WagwJuvNeL2tR_xVuQ'
     and w.id in ('aa5e092c-6588-4ebb-9910-edf026c540d2', '2ba4f5a1-da43-40a1-a0fa-88b48110e273')
     and coalesce(w.points_granted, false);

  if v_bal <> 11000 then
    raise exception '잔액이 11,000P가 아닙니다(현재 %). 확인 후 다시 실행하세요.', v_bal;
  end if;
  if v_tx.id is null or v_tx.amount <> 6000 or v_tx.kind <> 'admin' or v_tx.user_id <> v_uid then
    raise exception '원장 315번(수동 지급 6,000P)이 예상과 다릅니다. 아무것도 바꾸지 않았습니다.';
  end if;
  if v_lots <> 6000 then
    raise exception '이 회원의 살아 있는 묶음 합계가 6,000P가 아닙니다(현재 %).', v_lots;
  end if;
  if v_wins <> 2 then
    raise exception '당첨 2건이 지급완료 상태가 아닙니다(현재 %건).', v_wins;
  end if;
end;
$guard$;

-- 1) 수동 지급 원복 ---------------------------------------------------------
delete from public.chat_event_point_lots
 where user_id = '81fde642-0716-4016-90cc-f25c3df9859b'
   and source_tx_id = 315;

update public.point_wallets
   set balance    = balance - 6000,
       updated_at = now()
 where user_id = '81fde642-0716-4016-90cc-f25c3df9859b';

delete from public.point_transactions where id = 315;

-- 2) 당첨 2건을 미지급으로 되돌림 ------------------------------------------
update public.chat_event_winners
   set points_granted = false,
       granted_at     = null
 where id in (
         'aa5e092c-6588-4ebb-9910-edf026c540d2',   -- #417회차 19:08
         '2ba4f5a1-da43-40a1-a0fa-88b48110e273'    -- #421회차 19:19
       );

-- 3) 고친 지급 로직으로 두 건 정상 지급 ------------------------------------
select private.chat_event_grant('aa5e092c-6588-4ebb-9910-edf026c540d2') as grant_417;   -- #417회차
select private.chat_event_grant('2ba4f5a1-da43-40a1-a0fa-88b48110e273') as grant_421;   -- #421회차

-- 4) 정합성 검증 — 어긋나면 전체 롤백 --------------------------------------
do $check$
declare
  v_uid  uuid := '81fde642-0716-4016-90cc-f25c3df9859b';
  v_bal  int;
  v_sum  int;
  v_lots int;
  v_wins int;
  v_earn int;
begin
  select coalesce(w.balance, 0) into v_bal from public.point_wallets w where w.user_id = v_uid;
  select coalesce(sum(t.amount), 0) into v_sum from public.point_transactions t where t.user_id = v_uid;

  select coalesce(sum(l.remaining), 0) into v_lots
    from public.chat_event_point_lots l
   where l.user_id = v_uid and l.remaining > 0;

  select count(*) into v_wins
    from public.chat_event_winners w
   where w.id in ('aa5e092c-6588-4ebb-9910-edf026c540d2', '2ba4f5a1-da43-40a1-a0fa-88b48110e273')
     and coalesce(w.points_granted, false);

  select coalesce(sum(t.amount), 0) into v_earn
    from public.point_transactions t
   where t.user_id = v_uid and t.kind = 'earn' and t.memo like '채팅 이벤트%당첨 적립%';

  if v_bal <> 11000 then
    raise exception '검증 실패: 최종 잔액 % (기대 11,000)', v_bal;
  end if;
  if v_sum <> v_bal then
    raise exception '검증 실패: 원장 합계 % 와 잔액 % 가 다릅니다', v_sum, v_bal;
  end if;
  if v_lots <> 6000 then
    raise exception '검증 실패: 오늘 소멸 예정 묶음 합계 % (기대 6,000)', v_lots;
  end if;
  if v_wins <> 2 then
    raise exception '검증 실패: 지급완료 당첨 %건 (기대 2건)', v_wins;
  end if;
  if v_earn <> 6000 then
    raise exception '검증 실패: 채팅 이벤트 적립 원장 합계 % (기대 6,000)', v_earn;
  end if;
end;
$check$;

commit;

-- ── 실행 후 확인용 ──────────────────────────────────────────────────────
--  select id, amount, kind, memo, created_at from public.point_transactions
--   where user_id = '81fde642-0716-4016-90cc-f25c3df9859b' order by id;
--  select id, amount, remaining, expires_on, source_tx_id, expired_at
--    from public.chat_event_point_lots
--   where user_id = '81fde642-0716-4016-90cc-f25c3df9859b' order by id;
--  select r.round_no, w.points_granted, w.granted_at
--    from public.chat_event_winners w join public.chat_event_rounds r on r.id = w.round_id
--   where w.user_key = 'UCUtX3WagwJuvNeL2tR_xVuQ' order by r.round_no;
