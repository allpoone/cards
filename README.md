# ALL PO ONE — 올포원

포켓몬 · 원피스 **미개봉 박스 & 오리파** 판매 쇼케이스 사이트입니다.
빌드 도구 없이 순수 HTML/CSS/JS로만 동작하며, GitHub Pages로 배포됩니다.

- 사이트 주소: 이 저장소의 **Settings → Pages** 에 표시되는 주소
- 배포 브랜치: `gh-pages` (작업 브랜치는 `main`)

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 손님 화면 구조 (보통 수정할 필요 없음) |
| `styles.css` | 디자인 |
| `cards.js` | **샵 설정 · 계좌 · 오픈톡 링크 + 카드 디자인 값** |
| `store.js` | 재고 · 장바구니 · 주문 데이터 처리 (Supabase / localStorage) |
| `app.js` | 상품 카드 · 상세 화면 동작 |
| `shop.js` | 장바구니 · 주문서 · 로그인/회원가입 · 입금 안내 · 주문 조회 · 주문 취소 |
| `admin.html` · `admin.js` · `admin.css` | **사장님 페이지** (주문 처리 · 상품 추가/수정/삭제 · 사진 · 주문 설정) |
| `overlay.html` | **유튜브 라이브 오버레이** — 방송 화면 위에 얹는 투명 배경 안내판(구매링크 한 줄 · 실시간 남은 구수 · 입금완료 주문 대기열 · 첫 주문 할인) |
| `supabase-schema.sql` | Supabase 테이블 · RLS · RPC 함수 (DB 연동할 때 실행) |
| `supabase-upgrade-v2.sql` | **이미 1차 스키마를 실행한 경우**에 한 번 더 실행하는 증분 SQL (상품 관리·회원·사진) |
| `supabase-upgrade-v3.sql` | **적립금(포인트) 증분 SQL** — 가장 최근 것. 이 파일만 [Run] 하면 됩니다 (휴대폰 중복확인 포함) |
| `supabase-patch-product-rate.sql` | **상품별 적립률(%) + 상품 숨김(비공개) + 주문이력 상품 삭제 패치** — v3 실행 뒤 한 번 더 [Run] (오늘 배포분부터 통합) |
| `supabase-patch-product-photo-edit-20261228.sql` | **대표 사진 편집(X 표시 · SOLD OUT 도장) 재편집** — `products.photo_edit` 칸(깨끗한 원본 주소 + 도장 배열)과 관리자 저장 RPC(`admin_set_product_photo_edit`). 저장 후 다시 열어도 도장을 하나씩 선택·복사·삭제·수정 (2026-12-28 적용됨) |
| `supabase-patch-oripa-seats.sql` | **오리파 번호판(번호 선택) + 번호 잠금 + 당첨 라인업 5등급 + 디코 알림 번호 표시** — ①번 파일 (테이블·함수·트리거) |
| `supabase-patch-oripa-start-no.sql` | **오리파 시작 번호(101번부터 등)** — `products.oripa_start_no` 칸 + `sync_oripa_tickets`·`admin_upsert_product`·`get_oripa_board` 개정 (기존 상품은 1번부터 그대로) |
| `supabase-patch-oripa-seats-2.sql` | 위 패치의 **②번 파일** (`place_order` — 주문할 때 번호를 잠그고 중복을 막는 함수) |
| `supabase-patch-card-point-rate.sql` | **카드결제 기본 적립률(%)** — 사장님 페이지 `기본 적립률` 에 계좌입금·카드결제 2줄을 쓰려면 한 번 [Run] (카드 기본 1%) |
| `supabase-payapp-*.sql` | **페이앱 카드결제** DB 패치(주문 결제수단·결제요청번호·확정/취소 RPC). 구조와 운영은 `docs/payapp-card-payment.md` |
| `supabase-patch-card-2min-abandon.sql` | **카드 주문 2분 자동취소 + 결제창 뒤로가기 즉시취소** — `expire_unpaid_orders`(카드 2분·계좌 10분), `cancel_pending_card_order` (한 번 [Run], 2026-11-30 이미 적용됨) |
| `supabase-patch-signup-5000p-10k-coupon.sql` | **가입 즉시 5,000P + 첫 주문 10만원 이상 1만원 쿠폰 (2026-12-04 적용됨)** — `signup_bonus = 5000`·`coupon_min_subtotal = 100000`, `auth.users` INSERT 트리거 `signup_bonus`(중복 지급 방지) 재설치, `issue_member_coupons` 제목을 설정값에서 생성. 여러 번 실행 안전 |
| `supabase-patch-signup-bonus.sql` | ~~신규 가입 축하 적립금 5,000P~~ — 2026-12-02 폐지 → **2026-12-04 다시 적용**(위 `supabase-patch-signup-5000p-10k-coupon.sql` 이 트리거를 새로 설치합니다). 이 파일은 기록용 |
| `supabase-patch-first-order-coupon.sql` | **첫 주문 할인 쿠폰 v1** — 가입 5,000P 폐지, 첫 주문 10,000원 할인 쿠폰(6만 원 이상) / 쿠폰 없이 첫 주문하면 다음 주문 5,000원 쿠폰 자동 발급. `user_coupons` 테이블 · `my_coupons` · `place_order`(5번째 인자 `p_coupon_id`) · `order_json` (2026-12-02 적용, **v2로 대체됨**) |
| `supabase-patch-first-order-coupon-2.sql` | **첫 주문 할인 쿠폰 v2 (2026-12-03)** — 가입 즉시 첫주문 쿠폰 2장 시도. **→ 같은 날 v3로 정정됨** (기록용) |
| `supabase-patch-first-order-coupon-3.sql` | **첫 주문 할인 쿠폰 v3 (2026-12-03)** — 가입 시 `첫주문 할인 (6만원 이상 1만원 할인)` 1장, 첫 주문에 쿠폰을 안 쓰면 결제 완료 시 1만원 소멸 + **다음 주문용 5,000원 쿠폰** 발급. **→ 2026-12-04 `signup-5000p-10k-coupon` 패치로 10만원 기준·가입 5,000P로 교체됨** (기록용) |
| `supabase-patch-shipping-1.sql` | **배송비·합배송·송장 ①** — 설정/주문 열 추가, `order_json` (배송비·택배사·송장 포함), 합배송 배송비 적립금 환급 함수 |
| `supabase-patch-shipping-2.sql` | 위 패치 **②** — `update_order_status`(택배사·송장 저장), `my_shipping_info`, `admin_set_shipping_settings` |
| `supabase-patch-shipping-3.sql` | 위 패치 **③** — `create_order_row`, `order_core` (일반상품/오리파 금액 구분) |
| `supabase-patch-shipping-4.sql` | 위 패치 **④** — `place_order` (배송비 계산·합배송 무료) |
| `supabase-patch-shipping-5.sql` | 위 패치 **⑤** — `auto_confirm_deposit` (자동 입금확인 때도 합배송 배송비 환급 확인 + **KB스타기업뱅킹 `입출금통지 …입금 100 잔액46,600` 형식 금액 파싱**, 2026-12-21 + **입금자명 띄어쓰기·성/이름 어순 무관 매칭**, 2026-12-29) |
| `supabase-patch-clear-product-point-rate.sql` | **상품별 적립률 정리** — 예전 상품에 남아 있던 `point_rate` 를 모두 비워, 적립률이 언제나 [회원 관리] 기본 적립률만 따르게 함 (한 번 [Run]) |
| `supabase-patch-discord-paid-only.sql` | **디스코드 새 주문 알림 끄기** — 새 주문은 디스코드로 보내지 않고, 입금완료 · 적립금 전액결제 · 사장님 직접 취소 알림만 남김 (한 번 [Run]) |
| `supabase-patch-order-member-label.sql` | **주문 카드에 회원 아이디 표시** — `admin_list_orders` 가 주문마다 `member_username`(아이디) · `member_name` · `member_nickname` 을 함께 내려줍니다. 적립 완료/예정 앞에 `아이디 · 적립 완료` / `비회원 · 적립 완료` 로 보입니다 (한 번 [Run], 2026-12-12 적용됨) |
| `logo.png` | 가게 로고 원본 (1254×1254, og:image·apple-touch-icon 용) |
| `logo-160.png` | 헤더·파비콘용 소형 로고 (160×160) |

## 자주 하는 수정

### 1) 오픈톡 · 유튜브 라이브 링크 연결

`cards.js` 의 `SITE_CONFIG` 에서 두 줄만 채우면 됩니다.

```js
openKakaoUrl: "https://open.kakao.com/o/abcd1234",   // 오픈톡 방 주소
youtubeUrl: "https://www.youtube.com/@채널/live",     // 라이브 주소
```

- `openKakaoUrl` 이 비어 있으면 [오픈톡 문의] 버튼을 눌렀을 때
  "오픈톡 링크가 아직 연결되지 않았습니다" 안내가 뜨고, [정보 복사하기]는 그대로 동작합니다.
- `youtubeUrl` 을 넣으면 상단에 [유튜브 라이브] 버튼이 생깁니다.

### 2) 상품 추가 · 수정

> **DB 모드(Supabase 연동 후)에서는 `admin.html` 에서 전부 합니다.**
> 사장님 페이지 → **상품 관리** → **[+ 새 상품 추가]** / 각 상품 **[수정]·[저장]·[삭제]**.
> 이름·가격·재고·한줄설명·사진까지 코드 수정 없이 바뀌고, 손님 사이트에 바로 반영됩니다.
> 이 파일(`cards.js`)의 `PRODUCTS` 는 카드 색·아이콘 같은 **디자인 값**을 위해 남겨 둡니다.
> (DB 에만 있는 상품은 종목에 맞는 기본 색·아이콘으로 자동 표시됩니다.)

테스트 모드(DB 연동 전)에서는 아래처럼 `cards.js` 의 `PRODUCTS` 배열에 항목을 추가합니다.
필드 설명은 파일 안 주석에 있습니다.

**미개봉 박스**

```js
{
  id: "box-새상품",
  type: "box",                 // box | oripa | single
  game: "pokemon",             // pokemon | onepiece
  name: "테라스탈 페스티벌 ex 박스",
  series: "테라스탈 페스티벌 ex",   // 검색에 쓰입니다
  setCode: "SV8a",
  language: "JP",              // JP | KR | EN
  shrink: "O",                 // O | X | CARTON
  stock: 4,                    // 현재 재고 (장바구니 담기 가능 수량)
  remaining: 4,                // 남은 수량 (stock 과 같게)
  price: 320000,               // 박스당 가격
  status: "available",         // available | low | soldout
  c1: "#1a1040", c2: "#7c3aed", accent: "#c4b5fd", glyph: "💎",
  sample: false
}
```

**오리파**

```js
{
  id: "oripa-새회차",
  type: "oripa",
  game: "onepiece",
  name: "OP-09 오리파",
  series: "신세계",
  language: "JP",
  price: 9900,                 // 1구 가격
  stock: 18,                   // 현재 남은 구수
  totalUnits: 50,              // 총 구수
  remainingUnits: 18,          // 남은 구수 (stock 과 같게)
  status: "low",
  prizes: [
    { label: "메인 어타리", name: "루피 리더 패러렐 PSA 10" },
    { label: "라스트원상", name: "OP-09 박스 1박스" }
  ],
  lineupNote: "메인 1개 · 라스트원상 1개 구성",
  c1: "#5c0f14", c2: "#ef4444", accent: "#fca5a5", glyph: "🎰",
  sample: false
}
```

`remainingUnits` 를 0으로 두면 자동으로 **완판** 표시되고 장바구니 담기가 막힙니다.
주문이 들어가 재고가 0이 되면 사이트가 자동으로 품절 처리합니다.

### 3) 실물 사진 넣기

DB 모드에서는 **사장님 페이지 → 상품 관리 → [수정] → [사진 선택]** 으로 폰 사진을 바로 올릴 수 있습니다.
(최대 1200px 로 줄여 Supabase Storage `product-images` 버킷에 저장되고, 그 주소가 상품 사진으로 자동 입력됩니다.)

사진 주소를 직접 넣고 싶으면 `images/` 폴더에 사진을 넣고 `image: "images/파일명.jpg"` 를 추가해도 됩니다.
(권장 비율 5:7 세로)

### 4) 샘플 표시 끄기

실제 상품으로 모두 교체한 뒤 `SITE_CONFIG.showSampleBanner` 를 `false` 로 바꾸고,
각 상품의 `sample: true` 를 지웁니다.

## 장바구니 · 계좌이체 주문

손님은 상품 카드의 **[장바구니 담기]** → 헤더(모바일은 하단 바) 장바구니 →
수량 조절 → **[주문하기]** → 주문서 작성 → **계좌이체로 주문하기** 순서로 주문합니다.
카드는 이미지·제목을 누르면 상세 모달이 열리고, 하단 버튼은 **[장바구니 담기] · [구매하기]** 두 개뿐입니다.
[구매하기] 는 **그 상품 1건만** 계좌이체 주문서로 넘어갑니다(장바구니에 이미 담겨 있어도 막히지 않음, 품절·재고·회원필수 검사 동일).

### 바로구매(독립 결제) 규칙

- **[구매하기] 는 장바구니에 담지 않습니다.** 고른 상품(수량 또는 오리파 번호) 1건만 `store.js` 의 `directLines` 에 담겨 주문서로 갑니다. (`checkoutLines()` / `checkoutTotal()` / `placeOrder()` 가 바로구매일 때는 `directLines` 만 계산합니다)
- 주문서에서 **[장바구니로 돌아가기]**(바로구매일 때는 **[바로구매 그만 두기]**) 또는 닫기(뒤로가기·Esc)를 하면 **바로구매 줄만 비우고 장바구니는 그대로** 남습니다.
- 바로구매 **주문이 성공하면 장바구니에 같은 상품이 있었을 때 그 상품만 자동으로 정리**됩니다.
  - 일반 상품: 장바구니의 그 `product_id` 줄만 제거 (다른 상품은 유지)
  - 오리파: 장바구니에 담겨 있던 번호 중 **방금 구매한 번호만** 제거 (남은 번호가 없으면 줄 제거)
- **[장바구니 담기]** 는 예전처럼 재고 한도 검사를 합니다. (이미 재고만큼 담겨 있으면 `남은 재고(N박스)까지 담겨 있습니다.`)
- DB(SQL) 변경은 없습니다 — 프론트(`store.js` · `shop.js` · `app.js`)만 바뀝니다.

- 품절·완판 상품은 담기 버튼이 비활성화되고, 남은 재고보다 많이 담을 수 없습니다.
- 주문이 접수되면 `APO-YYYYMMDD-XXXX` 형식의 주문번호가 만들어지고 상태는 **입금대기**가 됩니다.
- 손님은 **[내 주문 조회]** 에서 주문번호 또는 주문자명+연락처로 상태를 확인할 수 있습니다.
  (`입금대기` → `입금완료` → `배송완료`, 또는 `취소됨`)

### 1) 입금 계좌 넣기 (가장 먼저 할 일)

`cards.js` 의 `SITE_CONFIG` 에서 세 줄만 채우면 주문 완료 화면에 바로 표시됩니다.

```js
bankAccount: {
  bank: "카카오뱅크",
  number: "3333-01-1234567",
  holder: "예금주 이름",
},
```

비워 두면 "계좌 정보 준비 중" 안내가 뜨고, 손님은 오픈톡으로 문의하게 됩니다.

### 2) 테스트 모드 (지금 상태)

`supabaseUrl` 이 비어 있으면 **DB 연동 전 테스트 모드**로 동작합니다.

- 주문·재고·주문내역이 이 브라우저(localStorage)에만 저장됩니다.
- 화면 위에 작은 파란 배너로 테스트 모드임을 안내합니다.
- 같은 브라우저에서 `admin.html` 을 열면 방금 넣은 테스트 주문을 그대로 처리해 볼 수 있습니다.

### 3) 실제 DB로 전환 (Supabase)

1. [supabase.com](https://supabase.com) 에서 프로젝트를 만듭니다. (무료 플랜 가능)
2. **SQL Editor** 에 `supabase-schema.sql` 전체를 붙여넣고 실행합니다.
3. **사장님 계정(관리자)을 만듭니다.**
   - **Authentication → Users → [Add user]**
   - 이메일 `admin@example.com`, 비밀번호는 본인이 정하는 값, **Auto Confirm User** 체크
   - 다시 **SQL Editor** 에서 아래를 실행해 관리자 권한을 줍니다.

   ```sql
   update auth.users
      set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'admin')
    where email = 'admin@example.com';
   ```

   > 관리자 권한은 이 `app_metadata.role = 'admin'` 하나로만 결정됩니다. 값은 서버가 서명한
   > JWT 안에 들어 있어 브라우저에서 위조할 수 없고, 사이트 코드에는 비밀번호·PIN 이 없습니다.

4. **Project Settings → API** 의 `Project URL` 과 공개 키(`publishable` 또는 예전 `anon public`)를 `cards.js` 에 넣습니다.

   ```js
   supabaseUrl: "https://xxxxxxxx.supabase.co",
   supabaseAnonKey: "sb_publishable_...",   // 예전 프로젝트는 "eyJhbGciOi..."
   ```

   > `sb_publishable_...` 는 JWT 가 아닌 신형 공개 키입니다. `apikey` 헤더로는 그대로 동작하고,
   > `store.js` 가 이 경우 `Authorization: Bearer <공개키>` 헤더를 자동으로 빼고 보냅니다.
   > (예전 `eyJ...` anon 키는 지금처럼 `apikey` + `Authorization: Bearer` 를 함께 씁니다.)

5. `./deploy.sh "Supabase 연동"` 으로 배포하면 파란 테스트 배너가 사라지고 실제 DB 로 저장됩니다.

DB 로 바꾸면 재고 차감이 **원자적(atomic)** 으로 처리되어, 동시에 여러 명이 주문해도
재고가 음수가 되지 않습니다. 재고가 0이 되는 순간 자동으로 품절(`sold`) 처리됩니다.

### 4) 2차 업그레이드 (회원 · 상품 관리 · 사진 · 10분 자동취소)

이미 1차 스키마를 실행한 프로젝트는 **`supabase-upgrade-v2.sql` 을 한 번 더** 실행합니다.

1. Supabase → **SQL Editor** → 새 쿼리
2. `supabase-upgrade-v2.sql` **전체를 복사해 붙여넣고 [Run]** (여러 번 실행해도 안전합니다)
3. 마지막 결과창에 `상품수 · 로그인필수 · 사진버킷` 값이 나오면 정상

이 파일이 추가하는 것:

- 상품 `subtitle`(한줄설명) · `image_url`(사진) 열, 사진 저장소 `product-images` 버킷
- 상품 함수: `admin_update_product`(이름·가격·재고), `admin_upsert_product`(추가/수정), `admin_delete_product`
- 회원 주문: `orders.user_id`, `my_orders()`, 사장님 설정 `shop_public_settings` + `admin_set_require_login()`
- 주문 취소: `cancel_my_order()`(입금대기만), `expire_unpaid_orders()`(10분 미입금 자동 취소 + 재고 복구)

---

## 오리파 번호판 (시작 번호 ~ 끝 번호)

오리파 상품은 **재고(＝총 구수 N)** 와 **시작 번호**를 정하면 **시작 번호 ~ 시작 번호+N-1** 번호판이 자동으로 만들어지고, 손님이 번호를 직접 골라 참여합니다.

1. Supabase → **SQL Editor** → `supabase-patch-oripa-seats.sql` **전체 복사 → [Run]**
2. 이어서 `supabase-patch-oripa-seats-2.sql`, `supabase-patch-oripa-start-no.sql` 도 같은 방법으로 **[Run]**
   - 세 파일 모두 **여러 번 실행해도 안전**합니다. (주석·`<` 문자 없이 만들어 모바일 붙여넣기에 맞췄습니다)
   - 1번은 표·트리거·조회 함수, 2번은 주문 함수(`place_order`), `start-no` 는 시작 번호 칸·함수 개정입니다.
3. 사장님 페이지 → **상품 관리** → 오리파 상품 **[수정]** → **재고** + **시작 번호**(기본 `1`) + 다이아·골드·실버·브론즈·라스트원상 라인업 입력 → **[저장]**
   - **새 오리파 상품은 재고 수만큼 `시작 번호` 부터** 번호판이 자동으로 만들어집니다. (총 구수 입력칸은 2026-12-04 없앴습니다)
   - 예) 재고 `30` · 시작 번호 `15` → **`15~44번`** / 재고 `100` · 시작 번호 `101` → **`101~200번`** (칸 아래에 바로 보입니다)
   - **이미 등록한 오리파는 재고를 고쳐도 번호판 총 구수가 그대로 유지**됩니다 (팔린 번호·입금대기 번호도 유지).
   - 시작 번호를 바꾸려는데 **팔렸거나 입금대기 중인 번호가 새 범위 밖에 있으면** 저장이 막히고 `이미 팔렸거나 입금대기 중인 번호(#5)가 있어 …` 안내가 나옵니다 (그 주문을 먼저 취소한 뒤 다시 저장).
   - 오리파 **잔여 수량은 '선택 가능한 번호 개수'로 자동 계산**됩니다.
4. 손님 화면: 오리파 상세 → **번호 선택판**(6열) → 고른 번호가 곧 수량 → `선택 번호 #7 #19 #24 · 3구` → [장바구니 담기]/[바로구매]

### 상태 표시

| 표시 | 뜻 |
| --- | --- |
| 빈 칸 | 선택 가능 |
| 금색 칸 | 내가 선택 |
| 취소선 | 팔림 (입금확인 완료) |
| 취소선 + 노란 점 | 입금대기 (다른 손님이 10분간 잠금) |

- 주문하면 그 번호가 **10분간 잠기고**, 입금이 확인되지 않아 주문이 자동 취소되면 **다시 열립니다**.
- 이미 팔렸거나 입금대기 중인 번호를 고르면 `이미 선택된 번호가 있습니다: #7, #19` 로 막힙니다. (동시에 같은 번호를 주문해도 한 명만 성공)
- 장바구니·주문서·주문 조회·사장님 주문 카드·**디스코드 알림**에 `OP-05 오리파 (#7, #19, #24)` 처럼 함께 표시됩니다.
- 패치를 실행하기 전에는 번호판 없이 **기존 수량(구) 선택**으로 그대로 동작합니다.

## 적립금(포인트)

회원에게 **입금 확인된 주문 금액의 2%(기본)** 를 적립금으로 드립니다.
필요한 SQL 은 **`supabase-upgrade-v3.sql` 하나**입니다. (휴대폰 중복확인 함수도 같이 들어 있습니다)
상품마다 적립률을 따로 정하려면 **`supabase-patch-product-rate.sql`** 을 한 번 더 [Run] 하면 됩니다.
같은 파일에 **상품 숨김(비공개) 스위치**와 **주문 이력이 있는 상품 삭제**까지 함께 들어 있습니다.

1. Supabase → **SQL Editor** → 새 쿼리
2. `supabase-upgrade-v3.sql` **전체를 복사해 붙여넣고 [Run]** (여러 번 실행해도 안전합니다)
3. 결과창에 `기본적립률 · 적립상품수 · 숨김상품수 · 49900원_2퍼_적립(=1000)` 이 나오면 정상
4. (상품별 적립률 · 숨김 · 주문이력 상품 삭제를 쓸 때) `supabase-patch-product-rate.sql` 도 같은 방법으로 한 번 [Run]

### 규칙

- **적립 시점**: 주문만 넣었을 때가 아니라 **[입금완료]로 바뀌는 순간** 자동 적립 (`auto_confirm_deposit` 포함)
- **반올림**: 1의 자리 반올림 → 다시 10의 자리 반올림(100원 단위)
  - `49,900원 × 2% = 998 → 1,000P`, `846 → 900P`, `844 → 800P`
- **적립 대상 금액**: 적립 ON 상품의 **(금액 × 그 상품 적립률)** 합계. 적립금을 쓰면 **실결제 비율만큼 빼고** 계산합니다.
- **사용**: 로그인 회원만. 주문서에서 보유 적립금을 입력 or [전액 사용] → **결제 금액**이 줄어듭니다.
- **취소**: 사용한 적립금은 그대로 환불, 이미 적립된 포인트는 회수(잔액이 모자라면 0까지만).
- **상품별 ON/OFF**: 사장님 페이지 → 상품 관리 → 수정 → [적립금 지급] 체크
- **상품별 적립률**: 같은 줄의 `[ 2 ] %` 칸에 상품마다 다른 % 를 적습니다 (0~50%, 비우면 기본 적립률)
  - 체크를 끄면 그 상품은 0P, 적힌 % 는 저장되어 다시 켜면 그대로 돌아옵니다.
- **기본 적립률 변경**: 사장님 페이지 → 주문 설정 → 기본 적립률(%) 저장 (0~50%) — 상품 적립률을 비워 둔 상품에 적용
- **수동 지급/차감**: 사장님 페이지 → 회원 적립금 → 회원 검색 → 적립금 조정
- **신규 가입 축하 적립금**: 가입(아이디 가입 · 카카오 첫 로그인)하면 자동 **5,000P** 지급 (`supabase-patch-signup-bonus.sql`, 2026-11-30 적용). `point_transactions.kind='signup'` 으로 기록되고 마이페이지 적립금 탭에 `가입 축하` 로 보입니다. 금액은 `shop_public_settings.signup_bonus`(기본 5000)로 바꿉니다. 이미 가입한 회원에게는 소급 지급되지 않고, 같은 회원에게 두 번 지급되지 않습니다.

### 이벤트 적립금 (2026-12-22 — `supabase-patch-event-points-20261222.sql` · 2026-12-26 수량당 한도 — `supabase-patch-event-points-qty-cap-20261226.sql`)

**진행 중인 4개 이벤트 — 구독 인증 · 창파나이트 출몰 이벤트 · 채팅 이벤트 · 채팅 게이지 보너스 룰렛 — 로 지급한 적립금**은 일반 적립금과 따로 묶어(`event_point_lots`) 셉니다.

- **수량당 한도 (2026-12-26)**: 4개 이벤트 적립금은 **총 구매 수량 1개(1구)당 합쳐서 최대 5,000P** — 한도 = `5,000P × 총 구매 수량` (`private.event_point_order_cap_for_qty(qty)`). 1개 5,000P · 2개 10,000P · 3개 15,000P. 이번 주문 최대 = **일반 적립금 + min(이벤트 적립금, 5,000P × 총 수량)**. 화면(주문서, 수량 변경 시 즉시 재계산)과 서버(`place_order`가 주문 줄 `order_items.qty` 합계로 검증)가 함께 막습니다. `my_points`는 1개당 한도(`event_unit_cap`)를 내려줍니다. (2026-12-22~26 이전에는 주문 1건당 5,000P 고정이었습니다.)
- **다음날 00:00 소멸**: 창파나이트 · 채팅 이벤트 · 채팅 게이지는 지급한 날의 다음날 00:00(KST)에 자동 소멸합니다(`public.expire_event_points()`, pg_cron 매분 + 매일 00:00 + `my_points`·`place_order` 진입 시 정산). **구독 인증은 소멸하지 않습니다.**
- **사용 순서**: 오늘 24:00 소멸 예정 이벤트 → 무기한 이벤트(구독 인증) → 일반 적립금.
- **취소·환불**: 아직 소멸 전인 묶음은 그 묶음 그대로 복원, 이미 소멸한 묶음은 일반 적립금으로만 돌아갑니다(소멸한 이벤트는 되살리지 않음).
- **일반 적립금** (가입 축하 5,000P · 구매 적립 · 오리파 선착순 보너스 · 꽝 적립금 · 그 밖의 관리자 지급)은 이번 대상이 아니므로 제한·소멸 없이 그대로입니다.
- 만료·차감과 무관하게 **지갑 잔액(`point_wallets.balance`)은 한 푼도 바꾸지 않고** 지급 내역으로만 구분합니다. 지급 경로: 채팅·게이지(`chat_event_grant`) · 구독 인증(`admin_grant_subscription_points`) · 창파나이트(`admin_adjust_points` 메모가 `창파나이트 출몰 이벤트`).
- **채팅·게이지 당첨 자동 지급 (2026-12-29 — `supabase-patch-chat-gauge-auto-grant-20261229.sql`)**: 유튜브 계정이 회원과 연결돼 있으면(`chat_event_user_links.user_id`, 관리자 화면의 [회원 연결]) **정시(채팅) 룰렛·게이지 보너스 룰렛 당첨 즉시** `private.chat_event_grant` 가 자동으로 호출돼 적립금이 들어갑니다(지급 금액·당일 소멸·기록 방식은 [지급] 버튼과 100% 동일 — `point_wallets` · `point_transactions` · `event_point_lots(source 'chat'/'gauge', 지급한 날 자정 소멸)` · `chat_event_winners.points_granted=true`). 회원 미연결(비회원) 당첨자는 예전처럼 미지급으로 남아 관리자가 오픈톡 확인 후 회원 연결 → [지급] 버튼으로 지급합니다. 매칭 기준은 유튜브 채널 ID 뿐이며 닉네임으로 회원을 추정하지 않습니다. 중복 지급은 기존처럼 `points_granted` 검사로 막습니다. 과거 미지급 건은 소급 지급하지 않습니다.

> 적립금 데이터는 `point_wallets`(잔액) · `point_transactions`(내역) 두 표에 쌓이고,
> 손님 브라우저에서는 직접 읽거나 쓸 수 없습니다. 모든 처리는 서버 함수(RPC)로만 이루어집니다.

## 사장님 페이지 (`admin.html`)

주소: `https://allpoone.github.io/cards/admin.html`

상단 **5개 탭**으로 나뉩니다: **주문 관리**(매출 요약·주문 처리) · **상품 관리**(주문 설정·상품·오리파 번호판) · **회원 적립금**(회원별 적립금) · **회원 관리**(기본 적립률·회원 정보·차단) · **입금 로그**(자동 입금 확인).

- **로그인**: Supabase Auth 이메일 + 비밀번호 (`admin@example.com`)
  - 로그인한 계정의 `app_metadata.role` 이 `admin` 이어야 열립니다.
  - 세션은 브라우저에 보관되어 새로고침해도 유지되고, **[로그아웃]** 으로 해제됩니다.
  - 관리자 권한이 없는 계정으로 로그인하면 "관리자 권한이 없는 계정입니다" 안내가 뜹니다.
- **주문 관리**: 전체 / 입금대기 / 입금완료 / 배송완료 / 취소 필터
  - **[입금확인 완료]** → `입금완료`
  - **[배송준비중]**: 오리파 주문은 **이번 주문에서 나온 힛 개수** 창이 먼저 뜹니다(0~3개 빠른 선택 / 직접입력). 그 창의 **🏷️ 당첨 상품 / 배송 메모(선택)** 칸에 이 주문에서 나온 카드 이름을 적으면
    주문 카드에 `🏷️ 당첨 상품 …` 상자로 남아 택배 포장할 때 바로 보입니다. 나중에 상자 오른쪽 **[수정]** 으로 고치거나 비워서 지울 수 있고,
    힛이 나온 오리파 주문(`배송준비중`·`배송완료`·`개봉완료`)에는 카드에 **[🏷️ 당첨 상품 적기]** 버튼이 있습니다. (`orders.prize_note`, 손님 화면에는 나가지 않습니다)
    → `supabase-patch-order-prize-note.sql` 을 SQL Editor 에서 한 번 실행해야 합니다.
  - **[배송완료]** → `배송완료`
  - **[미입금 취소(재고복구)]** → `취소됨` + 차감했던 재고 자동 복구 + 품절 해제
- **주문 설정**: [비로그인(게스트) 주문 허용 ↔ 회원 로그인 필수] 스위치
  - 켜면 로그인한 회원만 주문할 수 있습니다. (서버 함수 `place_order` 에서도 같이 막습니다)
- **상품 관리**: 상품명 · 가격 · 재고 · 한줄설명 · 사진을 고치고 **[저장]** → 사이트에 즉시 반영
  - **[+ 새 상품 추가]**: 이름 · 분류(box/oripa/single) · 종목(pokemon/onepiece) · 가격 · 재고 · 사진을 넣고 저장 (새 상품은 항상 공개로 만들어집니다)
  - **[숨김] / [숨김 해제]** (상품 카드 오른쪽): 폼 입력이나 [저장] 없이 누르는 즉시 손님 사이트 목록·검색·장바구니에서 빼거나 다시 공개합니다. 숨긴 상품은 `숨김` 배지와 함께 [숨긴 상품] 필터에 계속 남습니다. (`is_hidden`)
  - **[수정]** 폼에는 숨김 항목이 없습니다. 숨김 여부는 카드의 [숨김]·[숨김 해제] 버튼으로만 바꾸고, 폼에서 다른 값을 고쳐 [저장]해도 숨김 상태는 그대로 유지됩니다.
  - **탭 기억**: [상품 관리]·[회원 관리] 등 다른 탭을 보다가 새로고침해도 그 탭으로 열립니다. 주소 해시(`admin.html#products` · `#members` · `#manage` · `#events`)로 바로 열 수도 있습니다.
  - **[삭제]**: **주문 이력이 있어도 삭제할 수 있습니다.** 상품 행만 지워지고 기존 주문의 영수증 기록(상품명·금액·수량)은 그대로 남습니다. (`order_items.product_id` 는 `on delete set null`)
  - **[사진 선택]**: 폰 사진을 1200px 로 줄여 Storage 에 올리고 상품 사진으로 지정
  - 재고가 0이 되면 자동으로 품절 처리

> 잠금은 Supabase Auth 로그인이지만, 실제 서버 보안은 `supabase-schema.sql` 의 RLS +
> 관리자 함수(`update_order_status`, `admin_set_stock`)가 담당합니다. 서버 함수는 요청의
> JWT 안 `app_metadata.role = 'admin'` 을 직접 확인하므로, 코드를 뜯어봐도 관리자 작업은
> 불가능합니다. 관리자를 추가하려면 그 계정에도 위 역할 부여 SQL 을 실행하면 됩니다.

### 주문 상태 흐름

```
입금대기 (pending_payment)
   ├─ [입금확인 완료]      → 입금완료 (paid) ─ [배송완료] → 배송완료 (shipped)
   ├─ [미입금 취소]        → 취소됨 (cancelled, 재고 복구)
   ├─ 10분 미입금 자동취소 → 취소됨 (cancelled, 재고 복구)   ← 계좌이체(bank)
   └─ 2분 미결제 자동취소  → 취소됨 (cancelled, 재고 복구)   ← 카드결제(card)
```

- 주문 카드 버튼: 실수로 누르지 않도록 **[취소]는 왼쪽**, 주 액션인 **[입금확인 완료] / [배송완료]는 오른쪽 끝**에 있습니다.
- **[삭제]** 버튼은 **취소됨(cancelled)** 주문에만 나오며, 확인 후 주문을 **완전히 삭제**합니다. (주문 안의 상품 기록도 함께 사라지고, 되돌릴 수 없습니다)
- **[목록에서 숨기기]** 버튼은 **배송완료(shipped)** 주문에만 나옵니다. → **사장님 목록에서만** 숨겨지고(`orders.admin_hidden = true`), **손님의 마이페이지 주문 내역에는 그대로 남습니다.**
- 입금대기·입금완료 주문에는 두 버튼 모두 없습니다. (필요하면 먼저 [취소] 로 바꾸세요)
- 이 기능을 쓰려면 `supabase-patch-delete-order.sql` 을 SQL Editor 에서 한 번 실행해야 합니다. (또는 `supabase-upgrade-v3.sql` 재실행)

### 회원 · 비회원

- 손님은 헤더 **[로그인]** 으로 **아이디 + 비밀번호**로 회원가입·로그인을 합니다.
  - 아이디: 영문 소문자·숫자·`_`·`-` 4~20자 (`@` 불가). 내부적으로는 `<아이디>@member.allpoone.local` 을 Supabase Auth 이메일로 써서 저장합니다.
  - 로그인 창에 `@` 가 들어간 값을 넣으면 변환 없이 그대로 이메일 로그인합니다. → 사장님은 손님 사이트에서도 본인 관리자 이메일로 로그인하면 푸터에 [사장님 페이지] 가 나타납니다.
    - 손님 화면의 로그인 창은 **[아이디]** 만 표시합니다. ("관리자 이메일" 안내 문구 없음)
  - `admin.html` 은 기존처럼 관리자 이메일 + 비밀번호 로그인입니다.
  - 회원가입 시 **이름과 휴대폰 번호는 필수**입니다. 이름이 비어 있으면 가입을 막습니다.
    - 휴대폰 번호는 숫자 10~11자리, `01[016789]` 로 시작합니다.
    - 같은 번호로 이미 가입된 계정이 있으면 가입을 막습니다. → `check_phone_available` RPC 필요 (아래 SQL)
    - DB 에 함수가 없으면 막지 않고 그냥 가입됩니다. (에러로 멈추지 않음)
  - 가입한 이름·휴대폰 번호는 주문서에 자동으로 채워집니다. 가입된 번호가 있으면 주문서 연락처는 **수정 불가(잠금)** 로 표시됩니다. (비회원은 직접 입력, 번호 변경은 **마이페이지 → 내 정보**)
  - 아이디 가입은 Supabase **Authentication → Sign In / Providers → Email → Confirm email** 이 꺼져 있어야 가입 직후 바로 로그인됩니다. (켜져 있으면 가입 화면에 관리자 설정 안내가 뜹니다)
  - 회원: 주문서에 이름·연락처·최근 배송지가 자동 입력되고, **[마이페이지]** 에서 주문 내역을 바로 봅니다.
  - 비회원: 이름·연락처·주소를 직접 입력하고, 주문번호 또는 이름 + 연락처로 조회합니다.
- **[로그인 필수]** 를 켜면 비회원은 주문할 수 없습니다.

#### 회원가입 혜택 · 첫 주문 할인 쿠폰 (2026-12-04)

- **회원가입(일반 가입·카카오 첫 로그인)하면 즉시 `5,000P` 적립금**이 들어옵니다. (`auth.users` INSERT 트리거 `signup_bonus`)
  - 같은 회원에게 두 번 지급하지 않습니다(`point_transactions.kind = 'signup'` 기록으로 확인).
  - 금액 바꾸기: `shop_public_settings.signup_bonus` (0으로 두면 지급·안내 모두 꺼짐).
- **회원가입하면 `첫주문 10,000원 할인 쿠폰` 1장**도 바로 들어갑니다. (`auth.users` INSERT 트리거 `issue_signup_coupons`)
  - 사용 조건: **상품 합계 100,000원 이상**, **10,000원 할인**, 첫 주문 1회
  - **최소 주문 금액은 적립금·쿠폰을 빼기 전 상품 합계(subtotal) 기준**입니다. 그래서 10만원어치를 담고 **가입 5,000P + 1만원 쿠폰을 함께 쓰면 85,000원**으로 결제됩니다.
  - 주문서 1단계 `쿠폰` 칸에서 고르면 정산 요약에 `쿠폰 할인 - ₩10,000` 이 생기고 결제 금액이 바로 줄어듭니다.
  - 쿠폰을 보유한 회원에게는 쿠폰 칸 라벨 옆에 **빨간 알림등(● N장)** 이 보입니다.
- **첫 주문을 쿠폰 없이 완료하면**(상품 합계 10만원 미만 등) — 1만원 쿠폰은 소멸하고, **다음 주문용 `5,000원 할인 쿠폰` 1장**이 자동 발급됩니다. (최소 주문 금액 없음)
- 첫 주문에서 1만원 쿠폰을 쓰면 10,000원 할인으로 끝입니다. 첫 주문이 입금확인되면 첫 주문 쿠폰은 끝입니다.
- 결제 전에 주문이 취소(미입금 자동취소 포함)되면 **쿠폰은 다시 살아납니다.**
- 적립금은 **쿠폰 할인과 적립금 사용을 뺀 실결제 상품 금액** 기준으로 쌓이고, 적립금 사용 한도도 `상품 합계 − 쿠폰 할인 + 배송비` 입니다.
- 금액·기준 바꾸기: `shop_public_settings` 의 `signup_bonus`(가입 적립금) · `coupon_enabled`(켬/끔) · `coupon_discount`·`coupon_min_subtotal`(첫 주문 쿠폰) · `coupon_next_discount`·`coupon_next_min_subtotal`(쿠폰 없이 첫 주문한 회원에게 줄 쿠폰).
- 쿠폰함은 `public.user_coupons` (본인 것만 SELECT, 쓰기·발급은 서버 함수만), 주문에는 `orders.coupon_id`·`orders.coupon_discount` 가 남습니다.
- 사장님 페이지 주문 카드에도 **🎟️ 쿠폰 할인** 줄이 표시됩니다.
- **손님 화면 안내 문구**는 로그인 창 배너 하나로 통일: `🎁 회원가입 즉시 5,000P 지급!` / `가입하자마자 5,000P 적립금이 바로 들어옵니다. 첫 주문 상품 합계 100,000원 이상이면 10,000원 할인 쿠폰을 쓸 수 있어요…`

#### 마이페이지 (헤더 오른쪽 아이콘)

- 헤더에는 로그인 후 **보유 적립금 배지(`0P`) · [마이페이지] · [장바구니]** 만 보입니다. (로그아웃은 마이페이지 안에 있습니다)
  - 적립금 배지는 숫자와 `P` 를 서로 다른 색으로 표시하는 **보기 전용** 표시입니다. 눌러도 아무 창이 열리지 않습니다. (적립금 내역은 마이페이지의 **적립금** 탭에서 봅니다)
  - 헤더 **[마이페이지]** 아이콘은 사람(프로필) 실루엣입니다. 누르면 마이페이지가 열리고 **내 정보** 탭이 기본으로 선택됩니다.
- **로그인 상태**: `내 정보` · `주문내역` · `적립금` 세 탭 (기본 탭은 내 정보)
  - 내 정보: 아이디(읽기 전용) · 이름 · 휴대폰 번호 · 새 비밀번호(선택 + 확인). 저장하면 Supabase `auth.updateUser` 로 실제 계정이 바뀌고, 헤더·주문서 자동 입력 값도 즉시 반영됩니다.
    - 휴대폰 번호를 바꾸면 형식(010 등 9~11자리)을 확인하고, 기존 번호와 다를 때만 `check_phone_available` 로 중복 가입을 확인합니다.
  - 주문내역: 상태 배지 · 상품 목록 · 적립금 사용/적립 · 입금대기 주문 직접 취소
    - 상단에 필터 칩 **전체 · 배송목록** (각 칩에 건수) 이 있습니다. `배송목록`은 배송준비중(`preparing`) · 배송완료(`shipped`) 주문만 보여 줍니다.
    - 배송완료(`shipped`) 주문에 송장번호가 있으면 `🚚 배송중 · 눌러서 송장번호 보기` 줄이 접힌 채로 표시되고, 누르면 택배사·송장번호·복사·배송 조회가 펼쳐집니다 (다시 누르면 접힘).
    - 개봉완료(`opened`) 주문은 `입금대기 → 입금완료 → 개봉완료` 3단계 타임라인으로 끝까지 채워 표시합니다.
    - 주문 완료·결제 복귀·[내 주문 조회] 로 들어오면 기본으로 이 탭이 열립니다.
  - 적립금: 보유 적립금(숫자·단위 색 구분) + 적립/사용/환불 내역
  - 모달 하단 **[로그아웃]** 버튼
- **비로그인 상태**: 로그인 안내 + `[로그인 / 회원가입]` 버튼, 그 아래에 기존 **비회원 주문 조회**(주문번호 / 연락처 + 주문자명) 폼이 그대로 동작합니다.
- 푸터의 **[내 주문 조회]** 는 로그인 시 마이페이지(주문내역 탭), 비로그인 시 비회원 조회를 엽니다.

#### 휴대폰 번호 중복 확인 SQL (한 번만 실행)

Supabase **SQL Editor** 에 붙여넣고 [Run] 하면 회원가입 중복 차단이 켜집니다.

```sql
create or replace function public.check_phone_available(p_phone text)
returns boolean language sql security definer set search_path = public, auth as $$
  select not exists (
    select 1 from auth.users u
     where regexp_replace(coalesce(u.raw_user_meta_data ->> 'phone',''), '\D', '', 'g')
         = regexp_replace(coalesce(p_phone,''), '\D', '', 'g')
       and regexp_replace(coalesce(p_phone,''), '\D', '', 'g') <> ''
  );
$$;
grant execute on function public.check_phone_available(text) to anon, authenticated;
```
- **입금대기 주문은 10분 안에 입금**해야 합니다. 지나면 자동 취소되고 재고가 되돌아갑니다.
  (주문 완료 화면과 주문 조회에 남은 시간이 표시됩니다.) 카드결제 주문은 **2분**이며, 마이페이지에서는 타이머 대신 `결제가 완료되지 않았습니다` 안내와 `[카드결제 계속]` `[주문 취소]` 버튼만 보입니다.
  자동취소는 DB 예약작업(`pg_cron` · `apo-expire-unpaid-orders`, 1분마다 `expire_unpaid_orders()`)이 돌려서, 사장님·손님이 사이트에 들어오지 않아도 제때 정리됩니다.
- 입금대기 상태에서는 손님이 **[주문 취소]** 로 직접 취소할 수 있습니다. (입금 확인 후에는 오픈톡 문의)

## 자동 입금 확인 (은행 알림 → 입금완료)

Supabase 연동 후에는 **안드로이드 MacroDroid** 같은 앱으로 은행 입금 푸시 알림을 받아
`auto_confirm_deposit` 함수를 호출하면, 1초 만에 주문이 **[입금완료]** 로 바뀝니다.
(테스트 모드에서는 동작하지 않습니다.)

### 1) 시크릿 확인

Supabase **SQL Editor** 에서 실행하면 자동 입금 확인용 시크릿이 나옵니다. (설치할 때 무작위 생성)

```sql
select deposit_secret from private.shop_settings;
```

> `supabase-schema.sql` 의 **맨 마지막 줄**이 이 쿼리입니다. 파일 전체를 [Run] 하면 결과창에
> `deposit_secret` 값이 바로 나오니, 그 값을 복사해 두세요.

바꾸고 싶으면:

```sql
update private.shop_settings set deposit_secret = '길고-복잡한-임의의-문자열' where id = 1;
```

### 2) 호출 주소

```
POST https://<프로젝트>.supabase.co/rest/v1/rpc/auto_confirm_deposit
headers:
  apikey: <공개 키>
  Content-Type: application/json
  (Authorization: Bearer <공개 키>  ← eyJ... anon 키일 때만. sb_publishable_ 키는 넣지 않습니다.)
body:
  {"p_notification_text": "홍길동 50,000원 입금", "p_secret": "<deposit_secret>"}
```

터미널에서 먼저 확인:

```bash
curl -s -X POST 'https://<프로젝트>.supabase.co/rest/v1/rpc/auto_confirm_deposit' \
  -H 'apikey: <공개 키>' \
  -H 'Content-Type: application/json' \
  -d '{"p_notification_text":"홍길동 50,000원 입금","p_secret":"<deposit_secret>"}'
```

### 3) MacroDroid 설정

1. **트리거**: `알림(Notification) 수신` → 은행 앱 선택 → (선택) 알림 내용에 `입금` 포함
2. **동작**: `HTTP 요청(HTTP Request)`
   - Method: `POST`
   - URL: 위 주소
   - Content-Type: `application/json`
   - Body: `{"p_notification_text":"[알림 텍스트 변수]","p_secret":"<deposit_secret>"}`
   - 헤더: `apikey` 만 (`sb_publishable_...` 키) · `Content-Type: application/json`
     - 예전 `eyJ...` anon 키를 쓴다면 `Authorization: Bearer <anon key>` 도 함께
3. 알림 텍스트 변수는 MacroDroid 의 `알림 제목/내용` 매직 텍스트를 그대로 넣으면 됩니다.

### 4) 응답과 안전장치

| 응답 `status` | 의미 | 처리 |
| --- | --- | --- |
| `matched` | 주문 1건을 찾아 `입금완료` 처리 | 그대로 배송 준비 |
| `ambiguous` | 같은 금액·입금자명의 입금대기 주문이 2건 이상 | **자동 확정하지 않음** → 관리자 페이지에서 직접 확인 |
| `unmatched` | 금액·입금자명이 맞는 주문이 없음 (`no_candidate`), 이미 처리된 주문, 알림에 금액 없음 | 관리자 페이지에서 확인 |

- 금액 추출은 두 단계입니다.
  1. **KB스타기업뱅킹 `입출금통지` 형식** — 알림 맨 끝의 `…입금 {금액} …잔액{잔액}$` 에서만 읽습니다. (예: `입출금통지 이＊모(올포원)님 12/21 00:50 234937-**-***459 권지헌 전자금융입금 100 잔액46,600` → 100) 앞쪽 입금자명에 `입금 50000 잔액10` 같은 글자를 넣어도 맨 끝의 실제 금액만 잡습니다.
  2. **기존 형식(`원` 표기)** — 1순위가 없을 때만 `입금`이 있는 줄의 `숫자 + 원`을 먼저 읽고(케이뱅크 `케이뱅크 입금 20,000원` 등), `잔액`·`잔고` 뒤 숫자는 건너뜁니다. 출금 통지는 입금으로 처리하지 않습니다.
- 입금자명 매칭(2026-12-29): 주문의 `입금자명`(없으면 주문자명)과 알림 텍스트를 아래 셋 중 하나라도 맞으면 후보로 봅니다.
  1. 알림 원문에 입금자명이 **그대로 포함** (기존)
  2. 공백만 다를 때 — 양쪽 공백을 모두 빼고 포함 비교 (`마로 정` ↔ `마로정`)
  3. 성·이름 **어순**이 다를 때 — 공백을 뺀 입금자명의 글자 집합이 알림의 **연속된 토큰 묶음**(2~20자)과 정확히 일치 (`마로 정` ↔ `정마로`). 글자 하나하나가 아니라 묶음 전체의 글자 집합을 비교하고 1글자 이름은 제외해, 예금주 마스킹 `이＊모` 같은 다른 글자에 우연히 겹치지 않습니다.
- 같은 금액·조건에 후보가 **정확히 1건**일 때만 자동 확정하고, 2건 이상이면 `ambiguous`로 남겨 자동 확정하지 않습니다.
- 모든 시도는 `deposit_events` 에 남고, 사장님 페이지의 **자동 입금 확인 로그** 에서 확인할 수 있습니다.
- 시크릿은 anon 키와 별개입니다. 시크릿을 모르면 다른 사람이 주문 상태를 바꿀 수 없습니다.

## 로고 교체

새 로고 이미지를 `logo.png` 에 덮어쓰고, 같은 이미지를 160×160으로 줄여 `logo-160.png` 에 저장한 뒤 `./deploy.sh "로고 교체"` 를 실행하면 됩니다.

```bash
python3 -c "from PIL import Image; im=Image.open('logo.png').convert('RGB'); im.resize((160,160), Image.LANCZOS).save('logo-160.png')"
```

## 라이브 오버레이 (`overlay.html`)

유튜브 라이브 화면 위에 얹는 **투명 배경 안내판**입니다. 배경이 투명하므로 PRISM Live Studio의
`소스 추가 → 웹 브라우저` 에 주소를 넣으면 방송 화면 위에 그대로 올라갑니다(세로 1080×1920 기준).

- 주소: `https://allpoone.github.io/cards/overlay.html`
- 미리보기: `https://allpoone.github.io/cards/overlay.html?preview=1` (확인용 어두운 배경이 깔립니다)
- 상품 지정: `?product=db-268f35abe3` — 생략하면 **공개된 오리파 상품**을 자동으로 찾습니다(없으면 `db-268f35abe3`).
- 여백 조절: `?top=9&bottom=15` — 위/아래 여백을 vh 단위로 바로 조정(기본 6 / 13.2). 유튜브 제목·채팅창과 겹치면 바꿔서 쓰면 됩니다.
- 표시 내용(위→아래): ① `📌 구매링크 · 채널 프로필 링크 클릭!` 한 줄(오른쪽에 `실시간`) → ② `회원가입 즉시 5,000P 지급!` / `첫주문 10만원↑ 1만원 할인쿠폰!` 배너(2줄) →
  ③ `1구 2만원 · 200구 오리파` + ALL PO ONE 로고 · `남은 구수 / 총 구수 · 힛 N개` + 잔여/총 구수 카운터 → ④ `🏆 주문 MVP` 1·2·3위 한 줄 →
  ⑤ **실시간 주문 대기열**(투명 배경): 맨 위 `개봉중` 1건(가장 먼저 입금) → `개봉대기` 최대 4건 + `+ 그 외 개봉대기 N건` → 맨 밑 `입금대기` 최대 2건 + `+ 그 외 입금대기 N건`.
- `힛 N개` = 남은 힛 카드 수. 기본 14개에서 `배송준비중`·`배송완료` 주문의 `orders.hit_count` 합만큼 빠집니다(`supabase-patch-oripa-overlay-v2.sql`).
- 주문 대기열 데모: `?preview=1&demo=1` — 실제 주문 없이 `개봉중 1 + 개봉대기 4 + 그 외 2 + 입금대기 2 + 그 외 1` 레이아웃을 확인합니다.
- **실시간 갱신**: 3초마다 Supabase `get_oripa_board` RPC로 잔여·총 구수를 다시 그리고, `get_oripa_live_queue(p_limit, p_v2 := true)` 로
  `remaining_hits` · `paid`(최대 5건, `paid_at` 오름차순) · `paid_total` · `pending`(최대 2건, `created_at` 오름차순) · `pending_total` 을 받아 대기열을 그립니다.
  (1-인자 `get_oripa_live_queue(integer)`는 예전 배열 형식 그대로 남아 있어 이전 오버레이도 계속 동작합니다.)
  통신이 끊기면 직전 숫자를 그대로 두고 오른쪽 위 표시만 `연결 중` 으로 바뀝니다(값 유지).
  품절이면 잔여가 빨갛게 바뀌고 `전 구수 매진` 띠가 표시됩니다.
- 상품을 바꾸거나 가격·구수를 바꾸면 오버레이는 다음 조회에서 자동으로 따라갑니다(별도 수정 불필요).

## 3D 홀로그램 카드 쇼케이스 (`overlay-showcase.html`)

사람이 없거나 잠깐 조용할 때 화면 가운데에 띄워 두는 **어그로용 카드 쇼케이스**입니다.
PSA 10 아크릴 슬랩에 당첨 카드를 한 장씩 보여 주고, 3.8초마다 360° 플립으로 다음 카드로 넘어갑니다.

- 주소: `https://allpoone.github.io/cards/overlay-showcase.html` (PRISM 웹 브라우저 소스 · 배경 투명)
- 미리보기·녹화: `https://allpoone.github.io/cards/overlay-showcase.html?bg=1` (어두운 스튜디오 배경)
- 기준 캔버스는 **600×800(세로)** 이고, PRISM 소스 창을 키우거나 줄여도 통째로 확대·축소되어 **가운데 정렬**됩니다(잘림 없음).
- 연출: 부유(float) + 3D 틸트(perspective rotateX/rotateY) + 무지개 프리즘 홀로그램 광택 + 흐르는 글래어,
  3.8초마다 골드·시안 빛 파동과 함께 Y축 **360° 플립**(뒷면은 다크 골드 `ALL PO ONE` 엠블럼) → 다음 카드.
- 하단 필 배지: `LAST ONE`/`HIT CARD` 칩 + 카드명 + 한 줄 어그로 문구가 카드와 함께 전환됩니다.
- **카드 바꾸기**: 파일 안 `CARDS` 배열(`img` · `name`(슬랩 라벨) · `full`(배지) · `tag` · `icon` · `msg`)만 고치면 됩니다.
- 카드 이미지는 `img/showcase/` 에 있는 460×640 PNG 를 상대경로로 읽습니다. 새 카드는 같은 폴더에 넣고 `CARDS` 에 한 줄 추가하세요.
- 카드 1장당 시간·전환 시점은 CSS `--cycle`(기본 3800ms)과 JS `CYCLE`/`SWAP_AT` 가 같아야 합니다(지금은 3800 / 3150).
- 검수용: `window.__showcase.seek(ms)` 로 애니메이션을 원하는 시각에 멈춰 프레임을 뽑을 수 있습니다(`window.__showcase.play()` 로 재개).

## 오버레이 자동 새로고침 (2026-12-15)

PRISM 주소에 `?v=27` 같은 버전 번호를 **다시 넣지 않아도**, 배포하면 오버레이가 저절로 최신으로 바뀝니다.

- 대상: `overlay-4man.html`, `overlay-ev.html`, `overlay-8gu.html`, `overlay-event.html`, `overlay.html`, `overlay-event-v18.html`, `overlay-showcase.html`
- PRISM 에는 **쿼리 없는 주소**만 넣어 두면 됩니다.
  - `https://allpoone.github.io/cards/overlay-4man.html` (3만·4만)
  - `https://allpoone.github.io/cards/overlay-ev.html` (2.5만)
- 구조: 각 오버레이 파일 `<head>` 에 `var BUILD_VER = "…";` 한 줄이 있고, `deploy.sh` 가 배포할 때마다
  ① 이번에 실제로 바뀐 오버레이 파일의 `BUILD_VER` 를 새 값(초 단위 시각)으로 바꾸고
  ② `overlay-version.json`(`{"version": …, "files": {"overlay-4man.html": …, …}}`)을 다시 씁니다.
- 각 페이지는 20초마다 `overlay-version.json?_=시각` 을 `cache: no-store` 로 확인해,
  **자기 파일 버전이 지금보다 새로우면** `?v=새버전` 을 붙인 주소로 `location.replace` 합니다.
  (`demo` · `pick` · `preview` · `id` 등 다른 파라미터는 그대로 유지, 옛 버전으로는 되돌리지 않음)
- GitHub Pages 캐시가 `max-age=600` 이라 그냥 `reload()` 하면 옛 HTML 이 다시 오므로, `?v=` 값이 바뀐 주소로 문서째 새로 받습니다.
- 같은 버전으로 두 번 연속 새로고침하지 않도록 `sessionStorage('apo.ov.reload')` 로 막아 두었습니다(무한 루프 방지).
- **주의**: `var BUILD_VER = "…";` 줄 형식(변수명·큰따옴표)을 바꾸면 `deploy.sh` 가 더 이상 버전을 못 올립니다. 그대로 두세요.
- 오버레이를 안 건드린 배포(상품·관리자만 수정 등)는 버전을 올리지 않으므로, 방송 중 오버레이가 괜히 새로고침되지 않습니다.
- 동작 확인(배포 후): 주소를 열어 둔 채 오버레이를 수정·배포하고 20~90초 기다리면 주소 끝 `?v=` 가 새 값으로 바뀝니다.

## 배포 방법

GitHub Pages는 이 저장소의 **`gh-pages` 브랜치**를 바라봅니다.
`main` 에서 작업한 뒤 스크립트로 배포하면 됩니다.

```bash
./deploy.sh "상품 3종 추가"
```

수동으로 할 때는:

```bash
git push origin main
git push origin main:gh-pages
```

`gh-pages` 가 `non-fast-forward` 로 거절되면(그 브랜치에만 있는 커밋이 있을 때), `main` 을 `gh-pages` 에 합쳐서 올립니다.

```bash
git fetch origin gh-pages
git checkout -B gh-pages-deploy origin/gh-pages
git merge main -m "Merge branch 'main' into gh-pages"
git push origin HEAD:gh-pages --no-verify
git checkout main && git branch -D gh-pages-deploy
```

푸시 후 1~2분 안에 사이트에 반영됩니다.
