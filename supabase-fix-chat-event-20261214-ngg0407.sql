-- ═══════════════════════════════════════════════════════════════════════
-- 채팅 이벤트 — 2026-12-14 @ngg0407(남궁강) 수동 지급 6,000P 정리 (당일 소멸 적용)
--
--  상황
--   · 19:08(#417) · 19:19(#421) 2회 당첨. [지급] 버튼이 실패해서(회원 연결 누락 버그)
--     사장님이 19:21:42 회원 관리 [적립금 지급] 칸으로 6,000P를 직접 넣었다.
--       point_transactions id 315 · amount 6000 · kind 'admin' · memo '채팅이벤트'
--   · 사장님 지시(2026-12-14): "수동 지급분도 채팅 이벤트 규칙대로 오늘 24:00 소멸" 처리.
--
--  하는 일
--   1) 당첨 기록 2건(#417 · #421)을 '지급완료'로 정리한다 → 화면에 [지급]이 다시 뜨지 않아
--      중복 지급(6,000P 더 들어가는 사고)을 막는다. 지급 시각 = 실제 지급 시각(19:21:42).
--   2) 그 6,000P를 '오늘(2026-12-14) 24:00 KST 소멸' 묶음(lot)으로 등록한다.
--      · 수동 지급은 lot 이 안 생겨 자정 소멸 대상이 아니었으므로 규칙에 맞춰 채워 준다.
--      · 원장 번호(source_tx_id = 315)를 남겨 다시 실행해도 두 번 생기지 않는다.
--      · 잔액·원장은 건드리지 않는다. 실제 회수는 오늘 24:00 expire_chat_event_points()가 한다.
-- ═══════════════════════════════════════════════════════════════════════

begin;

-- 안전 확인: 원장 315 가 이 회원의 6,000P 지급 건이 맞는지 (아니면 아무것도 하지 않는다)
do $guard$
declare
  v_ok boolean;
begin
  select (t.amount = 6000 and t.kind = 'admin' and t.user_id = '81fde642-0716-4016-90cc-f25c3df9859b')
    into v_ok
    from public.point_transactions t
   where t.id = 315;

  if not coalesce(v_ok, false) then
    raise exception '원장 315번이 예상과 다릅니다(회원/금액/종류 확인 필요). 아무것도 바꾸지 않았습니다.';
  end if;
end;
$guard$;

-- 1) 당첨 2건 지급완료 처리 ------------------------------------------------
update public.chat_event_winners
   set points_granted = true,
       granted_at     = (select t.created_at from public.point_transactions t where t.id = 315)
 where id in (
         'aa5e092c-6588-4ebb-9910-edf026c540d2',   -- #417회차 19:08
         '2ba4f5a1-da43-40a1-a0fa-88b48110e273'    -- #421회차 19:19
       )
   and not coalesce(points_granted, false);

-- 2) 수동 지급 6,000P → 오늘 24:00 소멸 묶음 --------------------------------
insert into public.chat_event_point_lots
       (user_id, winner_id, source_tx_id, amount, remaining, expires_on, created_at)
select t.user_id,
       null,                      -- 두 당첨 건을 합친 금액이라 특정 당첨 건에 묶지 않는다
       t.id,
       t.amount,
       t.amount,
       (t.created_at at time zone 'Asia/Seoul')::date,   -- 2026-12-14 → 오늘 24:00 소멸
       t.created_at
  from public.point_transactions t
 where t.id = 315
   and not exists (select 1 from public.chat_event_point_lots l where l.source_tx_id = t.id);

commit;

-- ── 실행 후 확인 ────────────────────────────────────────────────────────
--  select w.round_id, r.round_no, w.points_granted, w.granted_at
--    from public.chat_event_winners w join public.chat_event_rounds r on r.id = w.round_id
--   where w.user_key = 'UCUtX3WagwJuvNeL2tR_xVuQ' order by w.won_at;
--
--  select l.id, l.amount, l.remaining, l.expires_on, l.source_tx_id
--    from public.chat_event_point_lots l
--   where l.user_id = '81fde642-0716-4016-90cc-f25c3df9859b';
