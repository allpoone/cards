# 페이앱(PayApp) 카드결제 — 운영·구조 정리

2026-11-30 구축·배포 완료. 이 문서는 **공개 저장소에 둘 수 있는 내용만** 담습니다.
실제 키(결제 KEY·연동 KEY·연동 VALUE)는 **Supabase Edge Function 시크릿**에만 있고, 이 저장소·코드에는 없습니다.

## 1. 손님이 보는 흐름

1. 주문서 1단계에서 **카드결제** 선택 (계좌이체와 나란히 표시)
2. [주문하기] → 배송지 확인 → [결제하기 · 금액]
3. 주문이 만들어지고 곧바로 **페이앱 결제창**으로 이동 (`payurl`)
   - 카드 / 카카오페이 / 네이버페이 / 토스페이 (판매자 결제 설정이 우선)
   - **1,000원 미만은 카드결제 불가** → 서버가 막고 안내합니다 (계좌이체 유도)
4. 결제 승인 → 페이앱이 `payapp-feedback` 으로 결과를 보냄 → 주문이 **결제완료(paid)**
5. 손님은 매출전표의 [확인]을 누르면 사이트 `?paid=주문번호` 로 돌아와 **결제 확인 화면**을 봅니다
   (실제 확정은 4번 웹훅. 화면은 상태를 조회해서 보여 줄 뿐입니다)

## 2. 서버 구성

| 구성 | 역할 |
|---|---|
| `orders.payment_method` | `bank` / `card` |
| `orders.payapp_mul_no` | 페이앱 결제요청번호 (취소에 필요, 유니크) |
| `orders.payapp_pay_type` | 결제수단 코드 (1 카드, 15 카카오페이, 16 네이버페이, 25 토스페이 …) |
| `orders.payapp_csturl` | 매출전표 URL |
| `orders.card_paid_at` | 카드 승인 시각 |
| `place_order(..., p_payment_method)` | 카드면 **회원등급/개별 적립률**로 적립금 계산 (서버 계산), 1,000원 미만 차단 |
| `confirm_card_payment(...)` | Edge Function 전용. 시크릿 검증 + 금액 검증 + 멱등 + 적립금 지급 + 합배송 환급 |
| `cancel_card_payment(...)` | 취소 웹훅 반영 (재고 복구·적립금 회수) |
| `shop_public_settings.card_pay_enabled` | **카드결제 노출 스위치** (false면 사이트에 "준비중") |

Edge Functions (모두 `verify_jwt=false`, 자체 검증):

| 함수 | 호출자 | 검증 |
|---|---|---|
| `payapp-pay` | 사이트(손님) | 주문번호 + 주문 연락처 일치, 카드 주문·입금대기 상태만, 금액은 **DB 값** |
| `payapp-feedback` | 페이앱 서버 | `userid` + `linkval` + `hash=sha256(userid+responsedate+requestkey)` |
| `payapp-cancel` | 사장님 페이지 | 관리자 JWT(`app_metadata.role='admin'`) + 페이앱 `paycancel` |

시크릿: `PAYAPP_REQUEST_KEY`, `PAYAPP_LINKKEY`, `PAYAPP_LINKVAL`, `ORDER_CONFIRM_SECRET`
(`ORDER_CONFIRM_SECRET`은 DB `private.shop_settings.order_confirm_secret`과 같은 값이어야 RPC가 동작합니다.)

## 3. 사장님 운영

- **결제 확인**: 손님이 카드로 결제하면 주문이 자동으로 `입금완료(결제완료)`가 되고 디스코드에 `💳 [카드결제완료]` 알림이 옵니다. 따로 [입금확인]을 누를 필요 없습니다.
- **취소·환불**: 주문 관리에서 `[카드결제 취소·환불]` → 확인 → 페이앱 승인취소. 취소되면 재고·적립금이 자동으로 돌아오고 주문이 취소로 바뀝니다.
  - **정산 전**에는 `paycancel` 로 바로 취소됩니다.
  - **정산 후**(D+3 이후)에는 `paycancel` 이 거절될 수 있습니다. 그때는 판매자 사이트(국내 IP)에서 환불 요청(`paycancelreq`)으로 처리해 주세요.
- **카드결제 끄기/켜기**: Supabase SQL Editor에서
  `update public.shop_public_settings set card_pay_enabled = false;` (켜려면 `true`)
- **적립률**: 카드결제는 `회원 관리 → 기본 적립률`의 **등급별 카드 적립률**(브론즈~레드다이아)을 쓰고, 회원에게 개별 적립률이 있으면 그 값이 우선입니다. 계좌이체는 기존 기본 적립률 그대로입니다.

## 4. 알려진 제약

- 결제창만 열고 이탈한 주문은 10분 뒤 사이트에서 자동 취소됩니다. 페이앱 쪽에는 미결제 요청이 남지만 돈이 나가지 않으며, 필요하면 판매자 사이트에서 [요청취소]하면 됩니다.
- 10분 자동취소 **뒤에** 결제가 승인되면, 돈이 빠진 것을 우선해 주문을 다시 `결제완료`로 살립니다(취소 시각은 지워집니다).
- 50만원 초과 상품(1,050,000원 / 640,000원)을 카드로 받으면 페이앱이 보증보험을 요청할 수 있습니다.
- 카드 매출의 정산은 서류 심사 완료 후부터입니다(가입 이메일로 오는 전자계약서 + 사업자등록증·신분증·통장사본).
