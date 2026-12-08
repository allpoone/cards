# 오리파 선착순 첫 9구 보너스 (구당 3,000P)

2026-12-03 라이브 홍보용으로 만든 이벤트입니다. **모든 손님을 통틀어 먼저 결제(입금)된 1~9번째 구**에
기본 적립률(계좌이체 3% 등)과 **별도로 구당 3,000P**를 더 줍니다. 최대 9구 = **27,000P**입니다.

- 대상 상품: `db-268f35abe3` (200구 2만원 오리파!!, 1구 20,000원)
- 세팅 SQL: `supabase-patch-oripa-bonus.sql` (적용 완료)
- 프론트: 상품 상세 띠(`app.js`), 주문서 정산 줄(`shop.js`), 방송 오버레이(`overlay.html`)

## 동작 규칙

| 상황 | 결과 |
| --- | --- |
| 입금완료(`paid`) 처리 | 그 주문의 오리파 구수만큼 보너스 지급(남은 구간까지만) |
| 9구가 이미 나감 | 보너스 0원, 주문에는 "지급 처리됨"만 기록 |
| 주문 취소 | 보너스 회수(지갑에서 차감) + 선착순 구간 반환 |
| 취소로 구간이 비었을 때 | 이미 결제한 주문 중 **보너스를 덜 받은 주문에 먼저 산 순서대로** 다시 채워 줌 |
| 비회원 주문 | 적립금을 받을 계정이 없어 보너스 없음. **선착순 구간도 소모하지 않음** |
| 서버 순서 | 같은 상품 보너스 계산은 `pg_advisory_xact_lock('apo-oripa-bonus')`으로 한 건씩 처리 |
| 지갑 잔액이 모자라 회수 못 함 | 있는 만큼만 회수(마이너스 잔액 없음) |

보너스 지급 시점은 기존 적립과 같습니다 — 입금확인(`update_order_status`)·자동 입금확인
(`auto_confirm_deposit`)·카드결제 확인(`confirm_card_payment`)·적립금 전액결제(`place_order` 0원) 모두
`private.award_order_points`를 거치고, 그 안에서 `private.award_oripa_bonus`가 호출됩니다.
취소는 `update_order_status('cancelled')`·`cancel_my_order` → `private.revoke_order_points` →
`private.revoke_oripa_bonus` 순서로 회수합니다.

## DB 객체

- `public.oripa_bonus_programs` — 상품별 프로그램
  - `total_slots`(총 구수, 현재 9) · `points_per_slot`(구당 포인트, 기본 3000) · `awarded_slots`(이미 지급한 구수) · `is_active`
  - 손님 화면이 남은 구수를 읽어 갑니다(공개 읽기 허용).
- `public.oripa_bonus_awards` — 주문별 지급 내역(주문·상품·구수·포인트). 회수·재배정 계산용, 공개하지 않음.
- `public.orders` 새 컬럼 — `bonus_points`, `bonus_slots`, `bonus_points_awarded`, `bonus_points_awarded_at`
- `public.point_transactions.kind` 에 `oripa_bonus` 추가
- 함수 — `private.award_oripa_bonus(uuid)`, `private.revoke_oripa_bonus(uuid)`, `public.get_oripa_board()`가 `bonus` 값을 함께 반환

## 사장님 조작

```sql
-- 이벤트 잠시 멈추기(사이트·오버레이 띠도 바로 사라짐)
update public.oripa_bonus_programs set is_active = false where product_id = 'db-268f35abe3';

-- 다시 켜기 (켠 시각부터 0구로 다시 셈)
update public.oripa_bonus_programs
   set is_active = true, awarded_slots = 0, started_at = now(), updated_at = now()
 where product_id = 'db-268f35abe3';

-- 구당 포인트·총 구수 바꾸기
update public.oripa_bonus_programs
   set points_per_slot = 5000, total_slots = 9, updated_at = now()
 where product_id = 'db-268f35abe3';

-- 같은 상품으로 새 라운드 시작(주의: 이미 받은 보너스는 회수되지 않습니다)
update public.oripa_bonus_programs
   set awarded_slots = 0, started_at = now(), updated_at = now()
 where product_id = 'db-268f35abe3';

-- 다른 오리파 상품에 걸기
insert into public.oripa_bonus_programs (product_id, total_slots, points_per_slot)
values ('<상품 id>', 9, 3000)
on conflict (product_id) do update set is_active = true, updated_at = now();

-- 진행 상황 보기
select p.name, b.total_slots, b.awarded_slots, b.total_slots - b.awarded_slots as remaining,
       b.points_per_slot, b.is_active
  from public.oripa_bonus_programs b join public.products p on p.id = b.product_id;
```

`awarded_slots`는 지급·회수가 일어날 때마다 함수가 직접 고칩니다. 손으로 고치면 실제 지급 내역
(`oripa_bonus_awards`)과 어긋날 수 있으니, 새 라운드를 열 때만 0으로 되돌려 주세요.

## 켠 시점부터 세기 (2026-12-09)

`supabase-patch-oripa-bonus-round-sync.sql` 적용 이후로는 **선착순을 켠 시각이 기준**입니다.

- `oripa_bonus_programs.started_at` — 이 시각 이후에 **입금완료**된 주문의 구수만 선착순 구간을 씁니다.
  켜기 전에 팔린 구수(예: 100구 중 80구가 이미 남은 상태)는 세지 않습니다.
- 관리자 화면에서 **꺼짐 → 켜짐**으로 저장하면 `awarded_slots = 0`, `started_at = now()` 로 바뀌어
  바로 `남은 10구 / 총 10구`에서 시작하고, 그 뒤 1구가 팔리면 `9구 남음`이 됩니다.
- 켜진 상태에서 구수·포인트만 고치면 진행 중 카운트는 그대로 둡니다.
- **[새 회차 초기화]** 를 누르면 번호판·재고와 함께 선착순 남은 구수도 0구부터 다시 셉니다.
- 이미 지급한 적립금과 `oripa_bonus_awards` 지급 내역은 회수하지 않습니다(주문 취소 시 회수만).

2026-12-09 07:09(KST) 확인: `db-b921a371c2`(4만원 100구) 가 12-08 19:15 회차 초기화 이전에 지급한
10구를 그대로 들고 있어 `남은 30구 / 30구`로 맞췄습니다. `db-d115e5adf7`(2.5만원) 정상 진행 중 6/10은 그대로 둡니다.

## 검증 기록

- 2026-12-03 (5구 → 9구 변경 전): DB 로직(트랜잭션 롤백 테스트) 3구→9,000P / 다음 3구→2구만 6,000P /
  5구 소진 뒤 0P / 비회원 0P·구간 유지 / 취소 시 회수·재배정 / 중복 호출 무시 / 지갑 증가 합계 15,000P
- 2026-12-03 (9구 변경 후): `oripa_bonus_programs.total_slots = 9`, `awarded_slots = 0`, `is_active = true` 확인.
  공개 `get_oripa_board` 응답 `bonus = {total_slots: 9, remaining: 9, awarded_slots: 0, points_per_slot: 3000}`.
  상품 상세 띠·주문서 정산 줄·방송 오버레이에서 `선착순 첫 9구` / `남은 9 / 9구` 노출 확인.
