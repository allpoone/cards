/* ============================================================
   ALL PO ONE — shop.js
   ------------------------------------------------------------
   장바구니 드로어 · 계좌이체 주문서 · 주문 완료(입금 안내) ·
   손님용 주문 조회 화면을 담당합니다.
   데이터는 store.js(APOStore)를 통해서만 읽고 씁니다.
   ============================================================ */

(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var CFG = typeof SITE_CONFIG !== "undefined" ? SITE_CONFIG : {};
  var LS_BUYER = "apo.buyer.v1";

  var STATUS = {
    pending_payment: { label: "입금대기", cls: "pending", desc: "입금을 기다리고 있습니다." },
    paid: { label: "입금완료", cls: "paid", desc: "입금이 확인되었습니다. 배송 준비 중입니다." },
    opened: { label: "개봉완료", cls: "opened", desc: "오리파 상자 개봉과 꽝 보상 처리가 끝났습니다." },
    preparing: { label: "배송준비중", cls: "preparing", desc: "상자를 열었고, 보낼 카드를 포장하고 있습니다." },
    shipped: { label: "배송완료", cls: "shipped", desc: "상품이 배송되었습니다." },
    cancelled: { label: "취소됨", cls: "cancelled", desc: "주문이 취소되었습니다." },
  };

  var TIMELINE = ["pending_payment", "paid", "preparing", "shipped"];

  var lastFocus = null;
  var lookupMode = "no";
  var busy = false;

  /* ── 유틸 ─────────────────────────────────────────────── */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function won(n) {
    return "₩" + (Number(n) || 0).toLocaleString("ko-KR");
  }

  /* 적립금 표기: 1,200P */
  function pts(n) {
    return (Number(n) || 0).toLocaleString("ko-KR") + "P";
  }

  /* 숫자와 단위(P)를 서로 다른 색으로 그리는 마크업 — 0P · 1,200P */
  /* 입력칸에 보이는 천 단위 쉼표 — 숫자만 남기고 세 자리마다 쉼표를 붙입니다. */
  function commaNum(v) {
    var d = String(v == null ? "" : v).replace(/[^0-9]/g, "");
    if (d === "") return "";
    return String(Number(d)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  /* 입력 중에도 커서 위치를 지키며 쉼표를 붙입니다.
     실제 동작은 공용 comma-input.js(window.APOCommaInput)가 맡습니다 — 쉼표에 닿은 커서에서
     Backspace/Delete 를 누르면 쉼표가 아니라 그 너머의 숫자를 지우고 다시 포맷합니다.
     (comma-input.js 를 못 불러온 경우에만 아래 예전 구현이 대신합니다.) */
  function formatCommaInput(el) {
    if (!el || !el.value) return;
    if (window.APOCommaInput && window.APOCommaInput.format) {
      window.APOCommaInput.format(el, { normalize: true });
      return;
    }
    var before = el.value;
    var caret = el.selectionStart == null ? before.length : el.selectionStart;
    var digitsBefore = before.slice(0, caret).replace(/[^0-9]/g, "").length;
    var next = commaNum(before);
    if (next === before) return;
    el.value = next;
    var pos = 0;
    var seen = 0;
    while (pos < next.length && seen < digitsBefore) {
      if (/[0-9]/.test(next.charAt(pos))) seen++;
      pos++;
    }
    try { el.setSelectionRange(pos, pos); } catch (e) { /* 입력칸이 아니면 무시 */ }
  }

  function ptsHtml(n) {
    return '<span class="pt-num">' + (Number(n) || 0).toLocaleString("ko-KR") +
      '</span><span class="pt-unit">P</span>';
  }

  function digits(s) {
    return String(s == null ? "" : s).replace(/[^0-9]/g, "");
  }

  function toast(msg, kind) {
    if (window.APO && APO.toast) return APO.toast(msg, kind);
    return null;
  }

  function store() {
    return window.APOStore || null;
  }

  function statusOf(o) {
    return STATUS[o && o.status] || STATUS.pending_payment;
  }

  function statusPill(status) {
    var s = STATUS[status] || STATUS.pending_payment;
    return '<span class="status-pill" data-status="' + esc(s.cls) + '">' + esc(s.label) + "</span>";
  }

  /* 카드결제 주문은 '입금완료' 대신 '결제완료'로 보여 줍니다. */
  function statusPillFor(order) {
    if (order && order.payment_method === "card" && order.status === "paid") {
      return '<span class="status-pill" data-status="paid">결제완료</span>';
    }
    return statusPill(order && order.status);
  }

  function stamp(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "." + p(d.getMonth() + 1) + "." + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function phoneText(v) {
    var d = digits(v);
    if (d.length === 11) return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
    if (d.length === 10) return d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
    return d;
  }

  function copy(text, okMsg) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
    var done = function (ok) {
      toast(ok ? (okMsg || "복사했습니다.") : "복사에 실패했습니다. 길게 눌러 직접 복사해 주세요.", ok ? "ok" : "warn");
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(fallback()); });
    } else {
      done(fallback());
    }
  }

  /* 계좌 정보 */
  function bankInfo() {
    var b = CFG.bankAccount || {};
    var bank = String(b.bank || "").trim();
    var number = String(b.number || "").trim();
    var holder = String(b.holder || "").trim();
    return {
      bank: bank,
      number: number,
      holder: holder,
      ready: !!(bank && number),
      line: [bank, number, holder ? "예금주 " + holder : ""].filter(Boolean).join(" "),
    };
  }

  function bankMarkup(compact) {
    var b = bankInfo();
    if (!b.ready) {
      return (
        '<div class="bank bank--empty">' +
        '<p class="bank__label">입금 계좌</p>' +
        '<p class="bank__pending">계좌 정보 준비 중입니다.</p>' +
        '<p class="bank__note">판매자 오픈톡으로 입금 계좌를 문의해 주세요. 계좌가 등록되면 이 화면에 바로 표시됩니다.</p>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-inquire>오픈톡으로 문의</button>' +
        "</div>"
      );
    }
    return (
      '<div class="bank">' +
      '<p class="bank__label">입금 계좌</p>' +
      (compact
        ? '<p class="bank__line">' + esc(b.line) + "</p>"
        : '<div class="bank__rows">' +
          (b.bank ? '<div><span>은행</span><b>' + esc(b.bank) + "</b></div>" : "") +
          '<div><span>계좌번호</span><b class="bank__num">' + esc(b.number) + "</b></div>" +
          (b.holder ? '<div><span>예금주</span><b>' + esc(b.holder) + "</b></div>" : "") +
          "</div>") +
      '<button class="btn btn--ghost btn--sm" type="button" data-copy="bank">계좌 복사</button>' +
      "</div>"
    );
  }

  /* ── 화면 상태 헬퍼 ───────────────────────────────────── */
  function anyOverlay() {
    var ids = ["cartDrawer", "checkoutModal", "doneModal", "lookupModal", "detailModal", "authModal", "mypageModal", "profileModal"];
    for (var i = 0; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el && !el.hidden) return true;
    }
    return false;
  }

  function syncLock() {
    /* app.js 의 APONav(상품 상세 · 마이페이지)와 함께 잠금을 맞춥니다. */
    if (window.APONav && APONav.refreshLock) {
      APONav.refreshLock();
      return;
    }
    document.body.classList.toggle("modal-open", anyOverlay());
  }

  function openEl(el) {
    if (!el) return;
    if (!anyOverlay()) lastFocus = document.activeElement;
    el.hidden = false;
    syncLock();
  }

  function closeEl(el) {
    if (!el || el.hidden) return;
    el.hidden = true;
    syncLock();
    if (!anyOverlay()) stopTicker();
    if (!anyOverlay() && lastFocus && lastFocus.focus) {
      try { lastFocus.focus(); } catch (e) { /* 무시 */ }
    }
  }

  /* ============================================================
     화면 히스토리 연결 — 휴대폰 뒤로가기 지원 (app.js 의 APONav)
     마이페이지 · 장바구니 · 주문서 · 주문완료 · 주문조회 · 로그인
     ============================================================ */
  var navViews = [];

  function regView(view, isOpen, hide, show) {
    navViews.push(view);
    if (window.APONav) APONav.register(view, { isOpen: isOpen, hide: hide, show: show });
  }

  function wireNav() {
    if (!window.APONav) return;

    /* 마이페이지 (#mypage) */
    regView(
      "mypage",
      function () { return $("mypageModal") && !$("mypageModal").hidden; },
      function () {
        var el = $("mypageModal");
        if (!el || el.hidden) return;
        el.hidden = true;
        stopTicker();
        APONav.refreshLock();
      },
      function (id, st) {
        openMypage(st && st.tab ? st.tab : "orders");
      }
    );

    /* 장바구니 · 주문서 · 주문완료 · 주문조회 · 로그인 — 창 (URL 없음) */
    regView(
      "cart",
      function () { return $("cartDrawer") && !$("cartDrawer").hidden; },
      function () { var el = $("cartDrawer"); if (el) el.hidden = true; APONav.refreshLock(); },
      function () { openCart(); }
    );
    regView(
      "checkout",
      function () { return $("checkoutModal") && !$("checkoutModal").hidden; },
      function () {
        var el = $("checkoutModal");
        if (!el || el.hidden) return;
        el.hidden = true;
        /* 주문서를 그냥 닫았으면 바로구매 줄만 비우고 장바구니는 그대로 둡니다. */
        var s2 = store();
        if (s2 && s2.clearDirect) s2.clearDirect();
        APONav.refreshLock();
        /* 바로구매로 연 주문서였고 뒤에 상품 상세가 남아 있으면, 그 화면으로 돌아갑니다. */
        var dm = $("detailModal");
        if (dm && !dm.hidden) return;
        if (s2 && s2.cart().length) openCart();
      },
      function () { openCheckout(); }
    );
    regView(
      "done",
      function () { return $("doneModal") && !$("doneModal").hidden; },
      function () { var el = $("doneModal"); if (el) el.hidden = true; APONav.refreshLock(); },
      function () { /* 주문 완료는 다시 그릴 수 없습니다 — 그냥 닫습니다 */ }
    );
    regView(
      "lookup",
      function () { return $("lookupModal") && !$("lookupModal").hidden; },
      function () { var el = $("lookupModal"); if (el) el.hidden = true; APONav.refreshLock(); },
      function () { openLookup(); }
    );
    regView(
      "auth",
      function () { return $("authModal") && !$("authModal").hidden; },
      function () { authNext = ""; var el = $("authModal"); if (el) el.hidden = true; APONav.refreshLock(); },
      function () { openAuth("login", {}); }
    );
  }

  /* 열기 · 닫기 + 히스토리 한 칸 */
  function navOpen(view) {
    if (window.APONav) APONav.show(view);
  }

  /* 흐름이 끝난 화면(주문 완료) — 이전 기록을 지우고 새 칸으로 */
  function navFresh(view) {
    if (window.APONav) APONav.show(view, "", "fresh");
  }

  function navClose(view) {
    if (window.APONav) APONav.close(view);
    else {
      /* APONav 가 없으면(예전 캐시) 예전처럼 그냥 닫습니다 */
      var map = { cart: "cartDrawer", checkout: "checkoutModal", done: "doneModal", lookup: "lookupModal", auth: "authModal", mypage: "mypageModal" };
      closeEl($(map[view]));
    }
  }


  /* ── 장바구니 ─────────────────────────────────────────── */
  function artStyle(p) {
    return "--c1:" + (p.c1 || "#1b2233") + ";--c2:" + (p.c2 || "#3b4a63") +
      ";--accent:" + (p.accent || "#fff") + ";";
  }

  /* 선택한 번호를 "(#7, #19, #24)" 형태로 */
  function seatTagOf(it) {
    var v = it && (it.seat_numbers || it.seats);
    if (!Array.isArray(v) || !v.length) return "";
    return "(" + v.map(function (n) { return "#" + Number(n); }).join(", ") + ")";
  }

  function itemNameHtml(it) {
    var tag = seatTagOf(it);
    return esc(it.product_name) + (tag ? ' <em class="seat-nums">' + esc(tag) + "</em>" : "");
  }

  function renderCart() {
    var s = store();
    if (!s) return;

    /* 주문서가 열려 있는 채로 장바구니 수량이 바뀌면 이벤트 적립금 한도(총 수량 × 5,000P)를 바로 다시 계산 */
    if (typeof repaintCheckout === "function" && $("checkoutModal") && !$("checkoutModal").hidden) repaintCheckout();

    var lines = s.cart();
    var count = s.cartCount();
    var total = s.cartTotal();
    var quote = s.shippingQuote ? s.shippingQuote(lines) : null;
    var fee = quote && quote.ready ? Number(quote.fee) || 0 : 0;

    /* 회원이면 합배송 무료 여부를 서버에 한 번 물어보고 그림을 다시 그립니다. */
    if (currentUser() && s.shippingReady && s.shippingReady() && s.refreshShippingInfo && !s.shippingFresh()) {
      s.refreshShippingInfo().catch(function () { /* 무시 */ });
    }

    /* 헤더 · 플로팅 바 */
    var badge = $("cartBadge");
    if (badge) {
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.hidden = count === 0;
    }
    var headerTotal = $("cartHeaderTotal");
    if (headerTotal) {
      headerTotal.textContent = count ? won(total) : "";
      headerTotal.hidden = count === 0;
    }
    var bar = $("cartBar");
    if (bar) {
      bar.hidden = count === 0;
      $("cartBarCount").textContent = count;
      $("cartBarTotal").textContent = won(total);
    }
    var titleN = $("cartTitleCount");
    if (titleN) titleN.textContent = count ? "(" + count + ")" : "";

    var body = $("cartBody");
    var foot = $("cartFoot");
    if (!body || !foot) return;

    if (!lines.length) {
      body.innerHTML =
        '<div class="cart-empty">' +
        '<p class="cart-empty__icon" aria-hidden="true">🛒</p>' +
        '<p class="cart-empty__title">장바구니가 비어 있습니다</p>' +
        '<p class="cart-empty__desc">마음에 드는 박스·오리파를 담아 보세요.</p>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-close-cart>상품 둘러보기</button>' +
        "</div>";
      foot.hidden = true;
      foot.innerHTML = "";
      return;
    }

    body.innerHTML = lines.map(function (l) {
      var p = l.product;
      var tag = seatTagOf(l);
      var seatMode = !!(l.seats && l.seats.length);
      return (
        '<article class="cart-line" data-id="' + esc(p.id) + '">' +
        '<div class="cart-line__art" style="' + artStyle(p) + '" aria-hidden="true">' +
        '<span class="cart-line__glyph">' + esc(p.glyph || "📦") + "</span>" +
        "</div>" +
        '<div class="cart-line__info">' +
        '<h3 class="cart-line__name">' + esc(p.name) +
        (tag ? ' <em class="seat-nums">' + esc(tag) + "</em>" : "") + "</h3>" +
        '<p class="cart-line__meta">' + esc(SITE_CONFIG.shopName) + " · " + esc(s.unitOf(p)) + "당 " + won(l.unitPrice) + "</p>" +
        '<div class="cart-line__row">' +
        (seatMode
          ? '<span class="cart-line__seatsum">' + l.qty + esc(s.unitOf(p)) + " 선택</span>"
          : '<div class="qty qty--sm" role="group" aria-label="' + esc(p.name) + ' 수량">' +
            '<button class="qty__btn" type="button" data-cart-step="-1" data-id="' + esc(p.id) + '" aria-label="수량 줄이기">−</button>' +
            '<input class="qty__input" type="number" inputmode="numeric" min="1" max="' + p.stock +
            '" value="' + l.qty + '" data-cart-qty="' + esc(p.id) + '" aria-label="수량" />' +
            '<button class="qty__btn" type="button" data-cart-step="1" data-id="' + esc(p.id) + '" aria-label="수량 늘리기">+</button>' +
            "</div>") +
        '<strong class="cart-line__sum">' + won(l.lineTotal) + "</strong>" +
        "</div>" +
        '<p class="cart-line__stock">남은 수량 ' + p.stock + esc(s.unitOf(p)) + "</p>" +
        "</div>" +
        '<button class="cart-line__del" type="button" data-cart-remove="' + esc(p.id) + '" aria-label="' + esc(p.name) + ' 삭제">×</button>' +
        "</article>"
      );
    }).join("");

    foot.hidden = false;
    foot.innerHTML =
      '<div class="cart-sum">' +
      "<span>총 상품 금액</span>" +
      "<strong>" + won(total) + "</strong>" +
      "</div>" +
      (quote && quote.ready
        ? '<div class="cart-sum cart-sum--ship">' +
          "<span>배송비</span>" +
          shipCellMarkup(quote, fee) + "</div>" +
          '<div class="cart-sum cart-sum--total"><span>결제 예정</span><strong>' + won(total + fee) + "</strong></div>"
        : "") +
      (quote && quote.ready && quote.reason === "charged" && quote.threshold >= 1 && quote.shipBase >= 1
        ? '<p class="cart-ship-note">' + won(Math.max(0, quote.threshold - quote.shipBase)) + " 더 담으면 무료배송이에요 · 합배송 합계가 " + won(quote.threshold) + "을 넘으면 낸 배송비는 적립금으로 돌려드려요.</p>"
        : quote && quote.ready && quote.bundle
          ? '<p class="cart-ship-note">아직 배송 전인 주문과 함께 보내드려 배송비가 무료예요.</p>'
          : "") +
      '<p class="cart-note">' + (store() && store().cardPayEnabled && store().cardPayEnabled()
        ? "계좌이체 또는 카드결제 · 입금·결제 확인 후 순차 배송됩니다.<br />계좌이체 주문은 <b>10분 내</b> 미입금 시 자동 취소됩니다."
        : "계좌이체 주문 · 입금 확인 후 순차 배송됩니다.<br />주문 후 <b>10분 내</b> 미입금 시 자동 취소됩니다.") + "</p>" +
      '<button class="btn btn--gold btn--block" type="button" data-go-checkout>주문하기</button>';
  }

  function openCart() {
    renderCart();
    var el = $("cartDrawer");
    var wasHidden = el && el.hidden;
    openEl(el);
    if (wasHidden) navOpen("cart");
    var closeBtn = el && el.querySelector("[data-close-cart]");
    if (closeBtn) closeBtn.focus();
  }

  function closeCart() {
    navClose("cart");
  }

  function stepCart(id, delta) {
    var s = store();
    if (!s) return;
    var line = null;
    s.cart().forEach(function (l) { if (l.id === id) line = l; });
    if (!line) return;
    var p = s.getProduct(id);
    var next = Math.min(p ? p.stock : line.qty, Math.max(0, line.qty + delta));
    if (line.qty + delta > (p ? p.stock : line.qty)) {
      toast("남은 재고가 " + p.stock + s.unitOf(p) + "입니다.", "warn");
      return;
    }
    s.setQty(id, next);
  }

  /* ── 주문서 ───────────────────────────────────────────── */
  function savedBuyer() {
    try { return JSON.parse(localStorage.getItem(LS_BUYER) || "null") || {}; } catch (e) { return {}; }
  }

  function saveBuyer(form) {
    try {
      localStorage.setItem(LS_BUYER, JSON.stringify({
        name: form.name, phone: form.phone, postcode: form.postcode,
        address: form.address, address_detail: form.address_detail,
      }));
    } catch (e) { /* 무시 */ }
  }

  /* 배송비 줄 — 배지가 먼저, 금액은 오른쪽 끝 (주문서 · 장바구니 · 상세 공통 규칙)
     무료일 때는 금액 대신 사유 배지만 둘다 ("10만원 이상 무료" 같은 말이 두 번 반복되지 않게) */
  function shipCellMarkup(quote, fee) {
    var label = quote && quote.label ? String(quote.label) : "";
    if (fee > 0) {
      return (
        '<span class="ship-cell">' +
        (label ? '<em class="ship-tag">' + esc(label) + "</em>" : "") +
        "<b>" + won(fee) + "</b>" +
        "</span>"
      );
    }
    if (label && label !== "무료배송") {
      return '<span class="ship-cell"><em class="ship-tag">' + esc(label) + "</em></span>";
    }
    return '<span class="ship-cell"><b>무료</b></span>';
  }

  /* 결제 수단 제목 옆 적립률 배지 — 계좌이체는 가게 기본 3%, 카드는 회원 등급별 값(0.5% 등).
     적립금은 로그인 회원에게만 쌓이므로 비회원에게는 붙이지 않습니다. */
  function payRateBadge(method) {
    var s = store();
    if (!s || !s.myEarnRate || !currentUser()) return "";
    var rate = Number(s.myEarnRate(method)) || 0;
    if (!(rate > 0)) return "";
    return '<span class="pay-opt__rate">' + (Math.round(rate * 100) / 100) + "% 적립</span>";
  }

  /* 결제 수단 — 계좌이체(bank) / 카드결제(card).
     카드는 DB 스위치(shop_public_settings.card_pay_enabled)가 켜졌을 때만 그립니다(꺼져 있으면 카드 선택 박스 자체를 숨김). */
  function payMethodMarkup() {
    var s = store();
    var cardOn = !!(s && s.cardPayEnabled && s.cardPayEnabled());
    if (checkoutPay !== "card") checkoutPay = "bank";
    if (!cardOn) checkoutPay = "bank";
    var bankOn = checkoutPay === "bank";
    return (
      '<fieldset class="co-fieldset">' +
      "<legend>결제 수단</legend>" +
      '<div class="pay-list" role="radiogroup" aria-label="결제 수단">' +
      '<label class="pay-opt ' + (bankOn ? "is-on" : "") + '">' +
      '<input type="radio" name="payMethod" value="bank"' + (bankOn ? " checked" : "") + " />" +
      '<span class="pay-opt__radio" aria-hidden="true"></span>' +
      '<span class="pay-opt__body"><span class="pay-opt__title"><b>계좌이체</b>' + payRateBadge("bank") +
        '</span><em>주문서를 보내면 입금 계좌와 주문번호가 나옵니다</em></span>' +
      "</label>" +
      (cardOn
        ? '<label class="pay-opt ' + (bankOn ? "" : "is-on") + '" data-pay-card>' +
          '<input type="radio" name="payMethod" value="card"' + (bankOn ? "" : " checked") + " />" +
          '<span class="pay-opt__radio" aria-hidden="true"></span>' +
          '<span class="pay-opt__body"><span class="pay-opt__title"><b>카드결제</b>' + payRateBadge("card") +
            '</span><em>카드 · 카카오페이 · 네이버페이 · 토스페이 (1,000원 이상)</em></span>' +
          "</label>"
        : "") +
      "</div>" +
      "</fieldset>"
    );
  }

  /* ── 주문서 1단계 통합 박스 ─────────────────────────────
     예전에는 [주문 상품] 박스와 [보유 적립금] 박스가 따로 있어서
     상품 합계 · 배송비 · 입금액이 위아래로 두 번씩 나왔습니다.
     지금은 한 카드 안에서 상품 → 적립금 → 정산 요약 순서로 한 번만 보여 줍니다. */
  function summaryItemsMarkup(lines) {
    return (
      '<p class="co-summary__label">주문 상품 ' + lines.length + "종</p>" +
      '<ul class="co-summary__list">' +
        lines.map(function (l) {
          var unit = l.unitPrice != null ? Number(l.unitPrice) : Math.round((Number(l.lineTotal) || 0) / (Number(l.qty) || 1));
          return '<li><span class="co-summary__name">' + esc(l.product.name) +
            (seatTagOf(l) ? ' <em class="seat-nums">' + esc(seatTagOf(l)) + "</em>" : "") +
            ' <em class="unit-price">(' + won(unit) + " × " + l.qty + ")</em></span><b>" + won(l.lineTotal) + "</b></li>";
        }).join("") +
        "</ul>"
    );
  }

  /* 적립금 영역 — 로그인 회원이고 적립금 기능이 켜져 있을 때만 (비회원이면 통째로 생략) */
  function pointsOn(user) {
    var s = store();
    return !!(user && s && s.pointsReady && s.pointsReady());
  }

  /* 지금 적용되는 적립률을 "(3%)"처럼 — 회원 등급·결제수단별 값이 그대로 반영됩니다. */
  function earnRateTag() {
    var s = store();
    var rate = s && s.myEarnRate ? Number(s.myEarnRate(payMethodNow())) || 0 : 0;
    if (!(rate > 0)) return "";
    return " (" + (Math.round(rate * 100) / 100) + "%)";
  }

  /* 입력칸 바로 아래 '이번 주문 사용 가능' 강조 박스 (사장님 확정 2안, 2026-12-15)
     이벤트 적립금(구독 인증 · 창파나이트 · 채팅 이벤트 · 채팅 게이지)은 2026-12-26부터
     '총 구매 수량 1개(1구)당 최대 5,000P' (한도 = 5,000P × 총 수량 — 2개면 10,000P)를
     쓸 수 있어(event_unit_cap·event_points) 그 한도도 함께 적어 둡니다.
     단, 한도 문구는 이벤트 적립금을 실제로 보유한 회원에게만 보여 줍니다 —
     일반 적립금만 있는 회원에게는 해당 없는 안내라 넣지 않습니다. (2026-12-15 사장님 지시) */
  /* 이벤트 적립금 한도 안내 문구 — 1개당 한도 × 총 수량 (수량이 바뀌면 바로 다시 계산) */
  function eventCapNote(st) {
    if (!st) return "";
    var cap = Number(st.eventCap) || 0;
    var unitCap = Number(st.eventUnitCap) || 0;
    var qty = Number(st.qty) || 1;
    var hasEvent = Number(st.eventPoints) > 0;
    if (!(cap > 0 && hasEvent)) return "";
    return qty > 1
      ? "이벤트 적립금 1개당 최대 " + pts(unitCap) + " · 총 " + qty + "개 최대 " + pts(cap)
      : "이벤트 적립금 1개당 최대 " + pts(unitCap);
  }

  function usableBoxMarkup(st, payLimit) {
    if (!st || st.balance == null) return "";
    var usable = st.maxUsable == null ? st.balance : st.maxUsable;
    if (payLimit != null) usable = Math.min(usable, Math.max(0, Number(payLimit) || 0));
    var capTxt = eventCapNote(st);
    return (
      '<p class="co-points__max" id="coPointsMax">' +
      '이번 주문 사용 가능 <b id="coPointMax">' + pts(usable) + "</b> " +
      (capTxt ? "<em>(" + capTxt + ")</em>" : "") +
      "</p>"
    );
  }

  function pointsSectionMarkup(st) {
    if (!st) return "";
    var balance = st.balance;
    return (
      '<div class="co-points" id="coPoints">' +
      '<div class="co-points__head">' +
      '<span class="co-points__label">보유 적립금</span>' +
      '<strong class="co-points__balance" id="coPointBalance">' +
      (balance == null ? "조회 중…" : pts(balance)) + "</strong>" +
      (st.excluded
        ? '<span class="co-points__note">적립 제외 상품 ' + st.excluded + "종</span>"
        : "") +
      "</div>" +
      '<div class="co-points__row">' +
      '<input id="coUsePoints" type="tel" inputmode="numeric" autocomplete="off" data-comma="normalize" placeholder="0" aria-label="사용할 적립금" value="' +
      (checkoutUsePoints > 0 ? commaNum(checkoutUsePoints) : "0") + '"' +
      (balance === 0 ? " disabled" : "") + " />" +
      '<span class="co-points__unit">P</span>' +
      '<button class="btn btn--ghost btn--xs" type="button" data-use-all-points' +
      (balance === 0 ? " disabled" : "") + ">전액 사용</button>" +
      "</div>" +
      usableBoxMarkup(st, null) +
      '<p class="co-points__hint" id="coPointsHint">' + esc(earnHint(st)) + "</p>" +
      "</div>"
    );
  }

  /* ── 쿠폰 ──────────────────────────────────────────────
     DB(my_coupons)가 내려준 '사용 가능한 쿠폰'만 그립니다.
     · 빨간 알림등 — 쿠폰을 1장이라도 들고 있으면 한눈에 보이게
     · 최소 주문 금액(첫 주문 쿠폰은 기본 상품 합계 10만원) 미만이면 고를 수 없게 두고
       얼마 더 담아야 하는지 안내 (기준은 서버가 내려주는 min_subtotal) */
  function couponDiscount(subtotal) {
    var sub = Math.max(0, Number(subtotal) || 0);
    if (!checkoutCouponId) return 0;
    for (var i = 0; i < checkoutCoupons.length; i++) {
      var c = checkoutCoupons[i];
      if (c.id === checkoutCouponId) {
        if (!c.usable) return 0;
        return Math.min(Number(c.discount) || 0, sub);
      }
    }
    return 0;
  }

  function couponAlertMarkup() {
    if (!checkoutCoupons.length) return "";
    return '<span class="co-coupon__alert" aria-label="사용 가능한 쿠폰 ' + checkoutCoupons.length + '장">' +
      '<i class="co-coupon__dot" aria-hidden="true"></i>' + checkoutCoupons.length + "장</span>";
  }

  function couponSectionMarkup() {
    var s0 = store();
    if (s0 && s0.couponEnabled && !s0.couponEnabled()) return "";   /* 첫주문 할인 쿠폰 2026-12-05 폐지 */
    var list = checkoutCoupons || [];
    if (!list.length) return "";
    var usable = list.filter(function (c) { return c.usable; });
    var opts = ['<option value="">쿠폰을 선택해 주세요</option>'];
    list.forEach(function (c) {
      var label = c.title + (c.usable ? "" : " — " + won(c.min) + " 이상 주문 시");
      opts.push('<option value="' + esc(c.id) + '"' + (c.usable ? "" : " disabled") + ">" + esc(label) + "</option>");
    });
    var hint = usable.length
      ? "쿠폰을 고르면 결제 금액에서 바로 할인됩니다."
      : "상품을 " + won(Math.min.apply(null, list.map(function (c) { return c.min; }))) + " 이상 담으면 쿠폰을 쓸 수 있어요.";
    return (
      '<div class="co-coupon" id="coCoupon">' +
      '<div class="co-coupon__head">' +
      '<span class="co-coupon__label">쿠폰</span>' +
      couponAlertMarkup() +
      "</div>" +
      '<div class="co-coupon__select">' +
      '<select id="coCouponSelect" aria-label="사용할 쿠폰">' + opts.join("") + "</select>" +
      "</div>" +
      '<p class="co-coupon__hint" id="coCouponHint">' + esc(hint) + "</p>" +
      "</div>"
    );
  }

  /* ── 오리파 꽝 보상 표시 ──────────────────────────────
     2026-12-04: 손님 주문서의 '오리파 꽝 상품 선택(AR 카드 / 꽝 적립금)'을 없앴습니다.
     꽝 보상은 사장님이 주문관리에서 [적립금 지급]으로 직접 처리하므로,
     손님에게는 고르는 칸 없이 지급 예정 금액만 보여 줍니다. */

  /* 구당 금액 표시 — 1,000P / 1,000~2,000P */
  function missUnitLabel(info) {
    var f = function (n) { return (Number(n) || 0).toLocaleString("ko-KR"); };
    if (!info || info.qty <= 0) return "";
    if (info.min === info.max) return f(info.min) + "P";
    return f(info.min) + "~" + f(info.max) + "P";
  }

  /* 주문 1건의 꽝 적립금 표시 — 최대 금액과 구수×구당 금액 */
  function orderMiss(o) {
    var s = store();
    if (s && s.orderMissInfo) return s.orderMissInfo(o);
    return { lines: [], qty: 0, min: 0, max: 0, totalMax: 0, uniform: true };
  }

  function missOrderAmount(o) {
    var info = orderMiss(o);
    if (!info.qty) return "";
    var f = function (n) { return (Number(n) || 0).toLocaleString("ko-KR"); };
    return "최대 " + f(info.totalMax) + "P";
  }

  function missOrderLine(o) {
    var info = orderMiss(o);
    if (!info.qty) return "";
    var f = function (n) { return (Number(n) || 0).toLocaleString("ko-KR"); };
    return " (" + f(info.qty) + "구 × " + missUnitLabel(info) + " · 최대 " + f(info.totalMax) + "P)";
  }

  /* 미당첨 보상 적립금 '문구' 표시 스위치
     2026-12-18: 지급 기능·주문 데이터는 그대로 두고 손님 화면 안내 문구만 숨깁니다.
     다시 보여 주려면 true로 바꿉니다. */
  var SHOW_MISS_REWARD_TEXT = false;

  /* 주문 1건의 꽝 보상 종류 — 보상 칸이 비어 저장된 예전 주문도
     주문 줄에 꽝 적립금이 켜진 오리파가 있으면 'points_1000' 으로 봅니다. */
  function missKind(o) {
    if (!o) return "";
    if (o.oripa_miss_reward === "ar_card") return "ar_card";
    if (o.oripa_miss_reward === "points_1000") return "points_1000";
    return orderMiss(o).qty > 0 ? "points_1000" : "";
  }

  /* 쿠폰함을 서버에서 받아 옵니다 (주문 금액 기준으로 쓸 수 있는지까지). */
  function fillCheckoutCoupon() {
    var s = store();
    var slot = $("coCouponSlot");
    if (!s || !slot || !s.myCoupons) return;
    /* 첫주문 할인 쿠폰은 2026-12-05 폐지 — 사장님이 다시 켜면(coupon_enabled=true) 그대로 살아납니다. */
    if (s.couponEnabled && !s.couponEnabled()) { checkoutCoupons = []; slot.innerHTML = ""; return; }
    var sub = s.checkoutTotal ? s.checkoutTotal() : 0;
    slot.innerHTML = '<div class="co-coupon co-coupon--loading"><span class="co-coupon__label">쿠폰</span> 확인 중…</div>';
    s.myCoupons(sub)
      .then(function (list) {
        checkoutCoupons = list || [];
        var box = $("coCouponSlot");
        if (!box) return;
        box.innerHTML = couponSectionMarkup();
        var sel = $("coCouponSelect");
        if (sel) sel.addEventListener("change", applyCouponChoice);
      })
      .catch(function () {
        checkoutCoupons = [];
        var box = $("coCouponSlot");
        if (box) box.innerHTML = "";
      });
  }

  /* 쿠폰 선택을 바꾸면 정산 금액만 다시 그립니다. */
  function applyCouponChoice() {
    var sel = $("coCouponSelect");
    var id = sel ? String(sel.value || "") : "";
    var picked = null;
    for (var i = 0; i < checkoutCoupons.length; i++) {
      if (checkoutCoupons[i].id === id) picked = checkoutCoupons[i];
    }
    if (id && (!picked || !picked.usable)) {
      checkoutCouponId = "";
      if (sel) sel.value = "";
      picked = null;
    } else {
      checkoutCouponId = id;
    }
    var hint = $("coCouponHint");
    if (hint) {
      hint.textContent = picked
        ? "쿠폰 " + won(picked.discount) + " 할인을 적용했습니다."
        : "쿠폰을 고르면 결제 금액에서 바로 할인됩니다.";
    }
    repaintCheckout();
  }

  /* ── 오리파 선착순 첫 9구 보너스 ───────────────────────
     주문 상품 중 보너스 프로그램이 걸린 오리파의 구수를 모아, 남은 선착순 구간 안에서만
     지급 예정액을 계산합니다. (지급 자체는 서버가 입금확인 때 처리) */
  function oripaBonusFor(lines) {
    var s = window.APOStore;
    if (!s || !s.bonusOf) return null;
    var slots = 0, per = 0, remaining = 0, total = 0;
    (lines || []).forEach(function (line) {
      if (!line || !line.product || line.product.type !== "oripa") return;
      var qty = Math.max(0, Number(line.qty) || (line.seats ? line.seats.length : 0) || 0);
      if (!qty) return;
      var b = s.bonusOf(line.product.id) || line.product.bonus || null;
      if (!b || b.active === false) return;
      var t = Math.max(0, Math.floor(Number(b.total_slots != null ? b.total_slots : b.total) || 0));
      var p = Math.max(0, Math.floor(Number(b.points_per_slot != null ? b.points_per_slot : b.pointsPerSlot) || 0));
      var rem = b.remaining != null
        ? Math.max(0, Math.floor(Number(b.remaining) || 0))
        : Math.max(0, t - Math.floor(Number(b.awarded_slots != null ? b.awarded_slots : b.awarded) || 0));
      if (t <= 0 || p <= 0) return;
      total = t;
      per = p;
      remaining += rem;
      slots += qty;
    });
    if (!per || !slots) return null;
    var eligible = Math.min(slots, remaining);
    return { slots: slots, eligible: eligible, points: eligible * per, remaining: remaining, total: total, per: per };
  }

  /* 정산 요약 — 상품 합계 / 배송비 / (회원) 적립금 사용 / 결제 금액 / (회원) 결제완료 시 적립
     (계좌이체·카드결제 같은 라벨 — 결제 수단에 따라 문구가 갈리지 않게 통일) */
  function settleRowsMarkup(subtotal, quote, st, lines) {
    var fee = quote && quote.ready ? Number(quote.fee) || 0 : 0;
    var use = st ? Number(checkoutUsePoints) || 0 : 0;
    var disc = couponDiscount(subtotal);
    var rows = [
      '<div class="co-summary__row"><span>상품 합계</span><b>' + won(subtotal) + "</b></div>",
    ];
    if (quote && quote.ready) {
      rows.push(
        '<div class="co-summary__row co-summary__row--ship"><span>배송비</span>' + shipCellMarkup(quote, fee) + "</div>"
      );
      if (quote.bundle) {
        rows.push('<p class="co-summary__note">아직 배송 전인 주문과 함께 보내드려 배송비가 무료입니다.</p>');
      } else if (quote.reason === "charged" && quote.threshold >= 1 && quote.shipBase >= 1) {
        rows.push('<p class="co-summary__note">' + won(Math.max(0, quote.threshold - quote.shipBase)) +
          " 더 담으면 무료배송이에요.</p>");
      } else if (quote.reason === "oripa") {
        rows.push('<p class="co-summary__note">오리파 상품은 배송비가 부과되지 않습니다.</p>');
      } else if (quote.reason === "threshold") {
        rows.push('<p class="co-summary__note">' + (quote.arCard ? "상품 합계" : "일반 상품") + " " + won(quote.threshold) + " 이상 주문은 배송비가 무료입니다.</p>");
      }
    }
    if (disc > 0) {
      rows.push('<div class="co-summary__row co-summary__row--coupon"><span>쿠폰 할인</span><b id="coCouponAmt">- ' + won(disc) + "</b></div>");
    }
    if (st) {
      rows.push('<div class="co-summary__row co-summary__row--use"><span>적립금 사용</span><b id="coUsed">- ' + won(use) + "</b></div>");
    }
    rows.push('<div class="co-summary__total"><span>결제 금액</span><strong id="coFinal">' +
      won(Math.max(0, subtotal - disc + fee - use)) + "</strong></div>");
    if (st) {
      rows.push('<div class="co-summary__row co-summary__row--earn"><span>결제완료 시 적립' + earnRateTag() + '</span><b id="coEarn">' +
        pts(earnFor(st, use, disc)) + "</b></div>");
    }
    var bonus = oripaBonusFor(lines);
    if (bonus && bonus.points > 0) {
      if (st) {
        rows.push('<div class="co-summary__row co-summary__row--bonus"><span>🔥 선착순 첫 ' + bonus.total + '구 보너스 <em>(' +
          bonus.eligible + "구 × " + pts(bonus.per) + ')</em></span><b id="coBonus">+' + pts(bonus.points) + "</b></div>");
        rows.push('<p class="co-summary__note">입금 확인되면 기본 적립과 따로 더해집니다 · 남은 선착순 ' +
          bonus.remaining + "구 / " + bonus.total + "구</p>");
      } else {
        rows.push('<p class="co-summary__note">🔥 선착순 첫 ' + bonus.total + '구 보너스 ' + pts(bonus.points) +
          "는 로그인 회원에게 적립됩니다.</p>");
      }
    }
    return rows.join("");
  }

  function settleMarkup(subtotal, quote, st, lines) {
    return '<div class="co-settle" id="coSettle">' + settleRowsMarkup(subtotal, quote, st, lines) + "</div>";
  }

  /* 통합 박스 안쪽 — 상품 목록 + (회원) 적립금 영역 + 정산 요약
     다시 그릴 때(배송비가 늦게 올 때) 적립금 입력칸과 [전액 사용] 버튼의
     입력값·이벤트가 살아 있도록 상품 목록과 정산 요약만 부분 갱신합니다. */
  function summaryInner(lines, subtotal, quote, user) {
    var st = pointsOn(user) ? pointsCalcState() : null;
    return (
      '<div id="coSummaryItems">' + summaryItemsMarkup(lines) + "</div>" +
      pointsSectionMarkup(st) +
      '<div id="coCouponSlot"></div>' +
      settleMarkup(subtotal, quote, st, lines)
    );
  }

  function summaryMarkup(lines, subtotal, quote, user) {
    return '<div class="co-summary" id="coSummary">' + summaryInner(lines, subtotal, quote, user) + "</div>";
  }

  /* ── 적립금 (주문서 계산) ─────────────────────────────── */
  var checkoutUsePoints = 0;
  /* 한도에 걸려 금액을 깎았을 때 그 이유를 입력칸 아래에 남겨 둡니다. */
  var checkoutClampHint = "";

  /* 쿠폰 — 주문서에서 고른 쿠폰 id 와, 서버가 내려준 사용 가능한 쿠폰 목록 */
  var checkoutCouponId = "";
  var checkoutCoupons = [];

  /* 주문서 단계 — 1: 주문서·배송지 확인, 2: 결제 */
  var checkoutStep = 1;

  /* 결제 수단 — "bank"(계좌이체) / "card"(페이앱 카드결제) */
  var checkoutPay = "bank";

  function payMethodNow() {
    var s = store();
    if (checkoutPay === "card" && s && s.cardPayEnabled && s.cardPayEnabled()) return "card";
    return "bank";
  }

  function pointsCalcState() {
    var s = store();
    if (!s) return null;
    /* 주문서 기준: 바로구매면 그 1건, 아니면 장바구니 */
    var lines = s.checkoutLines ? s.checkoutLines() : s.cart();
    var total = s.checkoutTotal ? s.checkoutTotal() : s.cartTotal();
    var quote = s.shippingQuote ? s.shippingQuote(lines) : null;
    var fee = quote && quote.ready ? Number(quote.fee) || 0 : 0;
    var rates = [];
    lines.forEach(function (l) {
      if (!l.product || l.product.earnPoints === false) return;
      var r = s.productRate ? s.productRate(l.product) : s.pointRate();
      if (r > 0 && rates.indexOf(r) === -1) rates.push(r);
    });
    var excluded = lines.filter(function (l) { return l.product && l.product.earnPoints === false; }).length;
    var cached = s.cachedPoints ? s.cachedPoints() : null;
    /* 2026-12-26: 이벤트 적립금 한도 = 1개(1구)당 5,000P × 총 구매 수량(주문 내 모든 상품 qty 합).
       수량이 바뀌면(장바구니 수량 변경 → repaintCheckout) 이 자리에서 바로 다시 계산합니다. */
    var qty = lines.reduce(function (n, l) { return n + Math.max(0, Number(l && l.qty) || 0); }, 0);
    if (!(qty > 0)) qty = 1;
    var eventUnitCap = cached ? Number(cached.event_unit_cap != null ? cached.event_unit_cap : cached.event_order_cap) || 0 : 0;
    var eventCap = eventUnitCap > 0 ? eventUnitCap * qty : 0;
    var eventPoints = cached ? Number(cached.event_points) || 0 : 0;
    var balance = cached ? Number(cached.balance) || 0 : 0;
    var regular = Math.max(0, balance - eventPoints);
    var eventUsable = eventCap > 0 ? Math.min(eventPoints, eventCap) : eventPoints;
    var maxUsable = null;
    if (cached) {
      maxUsable = eventCap > 0
        ? regular + eventUsable
        : (cached.max_usable_points != null ? Number(cached.max_usable_points) || 0 : balance);
    }
    return {
      lines: lines,
      qty: qty,
      total: total,
      quote: quote,
      fee: fee,
      rates: rates,
      excluded: excluded,
      rate: rates.length === 1 ? rates[0] : (rates.length ? null : 0),
      balance: cached ? Number(cached.balance) || 0 : null,
      /* 이번 주문에 쓸 수 있는 최대 = 일반 적립금 + min(이벤트 적립금, 1개당 한도 × 총 수량) */
      maxUsable: maxUsable,
      eventPoints: eventPoints,
      eventExpiringPoints: cached ? Number(cached.event_expiring_points) || 0 : 0,
      eventNonexpiringPoints: cached ? Number(cached.event_nonexpiring_points) || 0 : 0,
      eventUsable: cached ? eventUsable : 0,
      eventUnitCap: eventUnitCap,
      eventCap: eventCap,
      chatEventPoints: cached ? Number(cached.chat_event_points) || 0 : 0,
      chatEventUsable: cached
        ? (cached.chat_event_usable != null ? Number(cached.chat_event_usable) || 0 : Number(cached.chat_event_points) || 0)
        : 0,
      chatEventCap: cached ? Number(cached.chat_event_order_cap) || 0 : 0,
    };
  }

  /* 실결제 금액 기준 적립 예정 포인트 (상품별 적립률 · 서버와 같은 방식)
     서버는 '쿠폰 할인 + 적립금 사용'을 뺀 상품 금액에 적립률을 곱합니다.
     calcEarnForLinesAt 은 세 번째 숫자만큼 빼고 계산하므로 둘을 합쳐서 넘깁니다. */
  function earnFor(state, use, discount) {
    var s = store();
    if (!s || !state || state.total <= 0) return 0;
    var method = payMethodNow();
    var spent = Math.round(Number(use) || 0) + Math.round(Number(discount) || 0);
    if (s.calcEarnForLinesAt) {
      return s.calcEarnForLinesAt(state.lines, state.total, spent, function () { return s.myEarnRate(method); });
    }
    if (s.calcEarnForLines) return s.calcEarnForLines(state.lines, state.total, spent);
    return 0;
  }

  function earnHint(st) {
    if (st == null) return "";
    /* 숫자(기본 적립률)로도 부를 수 있습니다. */
    if (typeof st === "number") st = { rates: st > 0 ? [st] : [] };
    var rates = st.rates || [];
    if (!rates.length) return "지금은 적립률이 0%인 상품만 담겨 있습니다.";
    /* 계좌이체·카드결제 같은 문구 — 적용 비율(%)은 아래 적립 예정 줄에 괄호로 함께 보여 줍니다. */
    return "결제 수단별 적립률로 적립됩니다 · 상품 금액(적립금 사용분 제외) 기준, 배송비는 적립 대상이 아니고 적립 제외 상품은 빠지고 100원 단위로 반올림됩니다.";
  }

  /* ── 청약철회 · 환불 안내 동의 (1단계 필수 체크) ─────────────
     개봉 전(미개봉) 7일 이내 청약철회 가능 / 개봉 후 환불 제한을 구분해 안내합니다. */
  var REFUND_AGREE_TEXT =
    "상품을 개봉하지 않은 상태로 수령한 날부터 7일 이내에는 청약철회(환불)가 가능하며, 개봉하거나 포장·실링을 훼손한 뒤에는 환불이 제한됩니다.";

  /* 주문서 맨 아래 작은 안내 — 단계에 따라 내용을 바꿉니다.
     1단계에서는 결제(입금) 안내를 미리 꺼내지 않고 청약철회·환불 안내로 둡니다. */
  var CO_AGREE_NOTE = {
    1:
      "상품을 개봉하지 않은 상태로 수령한 날부터 <b>7일 이내에는 청약철회(환불)가 가능</b>하며, " +
      "<b>개봉하거나 포장·실링을 훼손한 뒤에는 환불이 제한</b>됩니다. " +
      "[주문하기]를 누르면 주문자 정보와 배송지 입력으로 넘어갑니다.",
    2:
      "[결제하기]를 누르면 입금대기 상태로 접수되며, <b>10분 안에 입금하지 않으면 자동으로 취소</b>됩니다(재고는 다시 판매됩니다). 입금 확인 후 배송이 시작됩니다.",
  };

  /* 2단계 안내문 — 카드결제는 결제창 이동과 2분 자동취소를 알려 줍니다. */
  function coAgreeNote(step) {
    if (step !== 2) return CO_AGREE_NOTE[1];
    if (payMethodNow() === "card") {
      return "[결제하기]를 누르면 카드결제창으로 이동합니다. 카드 주문은 <b>2분 안에 결제하지 않으면 자동으로 취소</b>됩니다(재고는 다시 판매됩니다). 결제가 확인되면 배송이 시작됩니다.";
    }
    return CO_AGREE_NOTE[2];
  }

  function setAgreeNote(step) {
    var note = $("coAgreeNote");
    if (note) note.innerHTML = coAgreeNote(step === 2 ? 2 : 1);
  }

  /* ── 결제 전 화면 — 오리파 확률·잔여 수량·최저 구성·배송/환불 고지 ────
     상품 상세의 같은 공개 표(app.js oddsMarkup)를 주문서 1단계에도 보여 줍니다. */
  function oripaDisclosureMarkup(lines) {
    var seen = {};
    var items = [];
    (lines || []).forEach(function (l) {
      var p = l && l.product;
      if (!p || p.type !== "oripa" || seen[p.id]) return;
      seen[p.id] = true;
      items.push(p);
    });
    var oddsFn = window.APOOdds && window.APOOdds.markup;
    if (!items.length || !oddsFn) return "";
    return (
      '<div class="co-odds" id="coOddsDisclosure" aria-label="오리파 확률 및 배송·환불 안내">' +
      '<h3 class="co-odds__title">오리파 상품 정보 공개</h3>' +
      '<p class="co-odds__lede">결제 전에 상품 구성·당첨 확률·잔여 수량·최저 구성 상품과 배송·환불 기준을 확인해 주세요.</p>' +
      items.map(function (p) {
        return (
          '<div class="co-odds__item">' +
          '<p class="co-odds__name">' + esc(p.name) + "</p>" +
          oddsFn(p) +
          "</div>"
        );
      }).join("") +
      "</div>"
    );
  }

  function refundAgreeMarkup() {
    return (
      '<label class="co-agree" id="coAgreeBox" for="coRefundAgree">' +
      '<input type="checkbox" id="coRefundAgree" name="refund_agree" value="Y" aria-describedby="coRefundErr" />' +
      '<span class="co-agree__text">' +
      '<b>[필수] 개봉 후 환불 제한 및 청약철회 안내에 동의합니다</b>' +
      '<em>' + esc(REFUND_AGREE_TEXT) + "</em>" +
      "</span>" +
      "</label>" +
      '<p class="co-agree__err" id="coRefundErr" hidden>청약철회·환불 안내에 동의해 주세요.</p>' +
      '<p class="co-agree__legal">주문하면 <a href="terms.html" target="_blank" rel="noopener">이용약관</a> 및 ' +
      '<a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>에 동의한 것으로 봅니다.</p>'
    );
  }

  function setRefundAgreeError(on) {
    var wrap = $("coAgreeBox");
    var box = $("coRefundAgree");
    var err = $("coRefundErr");
    if (wrap) wrap.classList.toggle("is-invalid", !!on);
    if (err) err.hidden = !on;
    if (box) {
      if (on) box.setAttribute("aria-invalid", "true");
      else box.removeAttribute("aria-invalid");
    }
  }

  /* 입력에 따라 결제 금액·적립 예정 포인트를 다시 계산 */
  function updateCheckoutPoints() {
    var s = store();
    if (!s) return;
    var st = pointsCalcState();
    if (!st) return;
    var input = $("coUsePoints");
    var hint = $("coPointsHint");
    var disc = couponDiscount(st.total);
    var payLimit = Math.max(0, st.total - disc) + (Number(st.fee) || 0);
    /* 이벤트 적립금은 한도(1개당 5,000P × 총 수량)까지만 → 보유액이 아니라 '사용 가능액'으로 자릅니다. */
    var usable = st.maxUsable == null ? (st.balance == null ? 0 : st.balance) : st.maxUsable;
    var maxUse = Math.min(usable, payLimit);
    var use = input ? Math.floor(Number(String(input.value).replace(/[^0-9]/g, "")) || 0) : 0;

    if (use > maxUse) {
      use = maxUse;
      if (st.maxUsable != null && st.maxUsable < (st.balance || 0) && st.maxUsable <= payLimit) {
        /* 이벤트 적립금 한도(1개당 5,000P × 총 수량)에 걸린 경우 */
        checkoutClampHint = "이벤트 적립금은 상품 1개당 최대 " + pts(st.eventUnitCap)
          + "(총 " + st.qty + "개 → 최대 " + pts(st.eventCap) + ")까지 사용할 수 있어요. 이번 주문에는 "
          + pts(maxUse) + "까지 사용할 수 있습니다.";
      } else if (st.balance != null && st.balance < payLimit) {
        checkoutClampHint = "보유 적립금(" + pts(st.balance) + ")까지만 사용할 수 있습니다.";
      } else {
        checkoutClampHint = "결제 금액(상품 " + won(st.total) + (Number(st.fee) ? " + 배송비 " + won(st.fee) : "") + ")까지만 사용할 수 있습니다.";
      }
    }
    if (hint) {
      if (use > 0 && use === maxUse && checkoutClampHint) {
        /* 금액을 깎은 이유는 입력이 끝난 뒤에도 그대로 보여 줍니다. */
        hint.textContent = checkoutClampHint;
      } else {
        checkoutClampHint = "";
        hint.textContent = earnHint(st);
      }
    }
    if (input && String(input.value).replace(/[^0-9]/g, "") !== String(use)) {
      input.value = use > 0 ? commaNum(use) : "0";
    }
    checkoutUsePoints = use;

    /* 입력칸 아래 강조 박스의 숫자도 실제로 쓸 수 있는 금액에 맞춥니다.
       적립금이 늦게 도착해 박스가 없다면 이 자리에서 그립니다. */
    var boxNum = $("coPointMax");
    if (boxNum) {
      boxNum.textContent = pts(maxUse);
      /* 수량이 바뀌면 한도 문구도 즉시 다시 (1개당 5,000P · 총 2개 최대 10,000P) */
      var boxEm = document.querySelector("#coPointsMax em");
      var capTxt = eventCapNote(st);
      if (capTxt) {
        if (boxEm) boxEm.textContent = "(" + capTxt + ")";
        else boxNum.insertAdjacentHTML("afterend", " <em>(" + capTxt + ")</em>");
      } else if (boxEm) {
        boxEm.parentNode.removeChild(boxEm);
      }
    } else if (!$("coPointsMax")) {
      var pointsRow = document.querySelector("#coPoints .co-points__row");
      if (pointsRow) pointsRow.insertAdjacentHTML("afterend", usableBoxMarkup(st, payLimit));
    }

    var finalPay = Math.max(0, st.total - disc + (Number(st.fee) || 0) - use);
    var earn = earnFor(st, use, disc);
    if ($("coUsed")) $("coUsed").textContent = "- " + won(use);
    if ($("coCouponAmt")) $("coCouponAmt").textContent = "- " + won(disc);
    if ($("coFinal")) $("coFinal").textContent = won(finalPay);
    if ($("coEarn")) $("coEarn").textContent = pts(earn);
    var submit = $("checkoutSubmit");
    if (submit) {
      submit.dataset.label = "결제하기 · " + won(finalPay);
      if (!submit.disabled) submit.textContent = submit.dataset.label;
    }
    /* 1단계 [주문하기 · ₩금액]도 같은 금액으로 */
    var next = $("coNext");
    if (next) {
      next.dataset.label = "주문하기 · " + won(finalPay);
      next.textContent = next.dataset.label;
    }
    /* 2단계 하단 한 줄 요약 */
    if ($("coPayLineAmt")) $("coPayLineAmt").textContent = won(finalPay);
    var note = $("coPayLineNote");
    if (note) {
      var parts = ["상품 " + won(st.total)];
      if (st.fee) parts.push("배송비 " + won(st.fee));
      if (disc > 0) parts.push("쿠폰 -" + won(disc));
      if (use > 0) parts.push("적립금 -" + won(use));
      note.textContent = parts.join(" · ");
      note.hidden = !(st.fee || use > 0 || disc > 0);
    }
  }

  /* 주문서에 적립금이 늦게 도착하면 값만 채워 줍니다. */
  function fillCheckoutPoints() {
    var s = store();
    if (!s || !$("coPointBalance")) return;
    s.myPoints()
      .then(function (p) {
        if (!$("coPointBalance")) return;
        $("coPointBalance").textContent = pts(p.balance);
        /* 보유 적립금 뒤에 붙는 '이번 주문 사용 가능' 박스 숫자는 updateCheckoutPoints 가 맞춥니다. */
        var input = $("coUsePoints");
        var allBtn = document.querySelector("[data-use-all-points]");
        if (input && p.balance > 0) input.disabled = false;
        if (allBtn && p.balance > 0) allBtn.disabled = false;
        updateCheckoutPoints();
      })
      .catch(function () { /* 업그레이드 전이면 조용히 0P */ });
  }

  /* ── 도로명주소 검색 (카카오 · 다음 우편번호 API, 무료·회원가입 불필요) ── */
  function openPostcodeSearch() {
    var box = $("postcodeBox");
    var inner = document.querySelector("[data-postcode-inner]");
    if (!box || !inner) return;

    /* 스크립트 로드 실패 · 오프라인 대비 */
    if (!window.daum || !window.daum.Postcode) {
      toast("주소 검색을 불러오지 못했습니다. 인터넷 연결을 확인하거나 직접 입력해 주세요.", "warn");
      return;
    }

    inner.innerHTML = "";
    new window.daum.Postcode({
      oncomplete: function (data) {
        var zip = $("coPostcode");
        var addr = $("coAddress");
        if (zip) zip.value = data.zonecode || "";
        if (addr) addr.value = data.roadAddress || data.jibunAddress || "";
        var zipErr = document.querySelector('[data-err="coPostcode"]');
        var addrErr = document.querySelector('[data-err="coAddress"]');
        if (zipErr) zipErr.hidden = true;
        if (addrErr) addrErr.hidden = true;
        box.hidden = true;
        inner.innerHTML = "";
        var detail = $("coAddressDetail");
        if (detail) detail.focus();
      },
      onresize: function (size) {
        box.style.height = size.height + "px";
      },
    }).embed(inner);

    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function openCheckout(mode) {
    var s = store();
    if (!s) return;
    /* "direct" = 바로구매(그 상품 1건만), "cart" = 장바구니 전체, 없으면 지금 상태 그대로 */
    if (s.setCheckoutMode) s.setCheckoutMode(mode);
    var lines = s.checkoutLines ? s.checkoutLines() : s.cart();
    if (!lines.length) {
      var wasDirect = s.checkoutMode && s.checkoutMode() === "direct";
      if (s.clearDirect) s.clearDirect();
      toast(wasDirect
        ? "바로 구매할 상품을 찾지 못했습니다. 품절이거나 판매가 중지됐을 수 있습니다."
        : "장바구니가 비어 있습니다.", "warn");
      return;
    }

    var user = currentUser();
    var mustLogin = s.requireLogin ? s.requireLogin() : false;

    /* 사장님이 [회원 로그인 필수] 로 바꿔 두었으면 먼저 로그인 */
    if (mustLogin && !user) {
      closeEl($("cartDrawer"));
      openAuth("login", {
        notice: "이 쇼핑몰은 회원만 주문할 수 있습니다. 로그인 또는 회원가입 후 주문해 주세요.",
        next: "checkout",
      });
      return;
    }

    /* 오리파 꽝 보상은 손님이 고르지 않습니다 — 사장님이 주문관리에서 [적립금 지급]으로 처리합니다.
       (store 가 기본값 'points_1000'을 서버에 넘겨 배송비는 기존 일반 상품 기준으로 계산됩니다) */
    var total = s.checkoutTotal ? s.checkoutTotal() : s.cartTotal();
    var quote = s.shippingQuote ? s.shippingQuote(lines) : null;
    var payTotal = total + (quote ? Number(quote.fee) || 0 : 0);
    var saved = savedBuyer();
    var meta = user && s.userMeta ? s.userMeta() : {};

    /* 회원인데 이름·휴대폰이 비어 있으면(카카오 첫 로그인) 주문 전에 입력을 먼저 받습니다. */
    if (user && (!metaName(meta) || !digits(meta.phone))) {
      closeEl($("cartDrawer"));
      authNext = "checkout";
      if ($("profileModal") && $("profileModal").hidden) openProfileCompletion(true);
      else profileGate = true;
      toast("주문 전에 이름과 휴대폰 번호를 먼저 등록해 주세요.", "warn");
      return;
    }
    var ship = (meta && meta.shipping) || {};
    /* 로그인 회원은 계정에 저장된 정보 → 없으면 이 브라우저에 저장된 정보 */
    var buyer = {
      name: (meta && meta.name) || saved.name || "",
      phone: meta && meta.phone ? phoneText(meta.phone) : (saved.phone || ""),
      postcode: ship.postcode || saved.postcode || "",
      address: ship.address || saved.address || "",
      address_detail: ship.address_detail || saved.address_detail || "",
    };
    var demo = s.isDemo();

    /* 로그인 회원은 이름·입금자명·휴대폰이 모두 회원 정보로 고정됩니다.
       (DB 트리거도 회원 주문은 profiles 값으로 강제합니다) */
    var memberFixed = !!(user && meta && meta.name && meta.phone);

    var accountLine = user
      ? '<p class="co__member">' + esc(userLabel(user)) + "님 계정으로 주문합니다. <span>" + esc(userContact(user)) + "</span></p>"
      : '<div class="co__guest">' +
        '<p>지금은 <b>비회원</b>으로 주문합니다. 로그인하면 배송지가 자동으로 채워지고 [주문내역]에서 내역을 볼 수 있습니다.</p>' +
        '<button class="btn btn--ghost btn--xs" type="button" data-auth-open="login" data-auth-next="checkout">로그인 / 회원가입 후 주문하기</button>' +
        "</div>";

    var submitLabel = "결제하기 · " + won(payTotal);
    var closeLabel = s.checkoutIsDirect && s.checkoutIsDirect() ? "바로구매 그만 두기" : "장바구니로 돌아가기";

    checkoutUsePoints = 0;
    checkoutClampHint = "";
    checkoutStep = 1;
    checkoutCouponId = "";
    checkoutCoupons = [];

    $("checkoutBody").innerHTML =
      '<div class="co">' +
      '<p class="co__eyebrow">ORDER · CHECKOUT</p>' +
      '<h2 class="co__title" id="checkoutTitle">주문서 · 결제 확인</h2>' +
      '<p class="co__lede" id="checkoutLede">결제 수단과 상품·금액을 확인하고 [주문하기]를 누르면 배송지 입력으로 넘어갑니다. 마지막 [결제하기]를 눌러야 주문이 접수됩니다.</p>' +
      '<ol class="co-steps" aria-label="주문 단계">' +
      '<li class="co-steps__item is-on" data-co-chip="1"><b>1</b> 결제 확인</li>' +
      '<li class="co-steps__item" data-co-chip="2"><b>2</b> 배송지</li>' +
      "</ol>" +
      accountLine +
      (demo
        ? '<p class="co__demo">DB 연동 전 테스트 모드입니다. 주문은 이 브라우저에만 저장되고, 관리자 페이지(admin.html)에서 확인할 수 있습니다.</p>'
        : "") +
      '<form id="checkoutForm" class="co-form" novalidate>' +
      '<div class="co-step" data-co-step="1">' +
      payMethodMarkup() +

      summaryMarkup(lines, total, quote, user) +

      oripaDisclosureMarkup(lines) +

      refundAgreeMarkup() +
      "</div>" +

      /* ── 2단계: 주문자 정보 · 배송지 ───────── */
      '<div class="co-step" data-co-step="2" hidden>' +
      '<fieldset class="co-fieldset">' +
      '<legend>주문자 정보</legend>' +
      /* 회원은 주문자명을 따로 받지 않습니다 (계정 이름으로 고정 · DB도 같은 규칙) */
      (memberFixed
        ? ""
        : '<div class="field">' +
          '<label for="coName">주문자명 <span class="req">*</span></label>' +
          '<input id="coName" name="name" type="text" autocomplete="name" maxlength="30" placeholder="홍길동" value="' + esc(buyer.name || "") + '" />' +
          '<p class="field__err" data-err="coName" hidden></p>' +
          "</div>") +
      '<div class="field">' +
      '<label for="coDepositor">입금자명' +
      (memberFixed ? "" : ' <span class="opt">(주문자와 다를 때만)</span>') + '</label>' +
      '<input id="coDepositor" name="depositor" type="text" maxlength="30" placeholder="실제 입금자 이름"' +
      (memberFixed
        ? ' readonly aria-readonly="true" class="is-locked" value="' + esc(meta.name || "") + '"'
        : "") + " />" +
      (memberFixed
        ? '<p class="field__hint"><b>회원 정보로 고정됩니다.</b> 실제 입금자가 다르면 입금 전에 오픈톡으로 알려 주세요.</p>'
        : '<p class="field__hint">은행 이체 시 표시되는 이름이 다르면 적어 주세요. 확인이 빨라집니다.</p>') +
      "</div>" +
      '<div class="field">' +
      '<label for="coPhone">연락처(휴대폰) <span class="req">*</span></label>' +
      '<input id="coPhone" name="phone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="010-0000-0000" value="' + esc(buyer.phone || "") + '"' +
      (memberFixed ? ' readonly aria-readonly="true" class="is-locked"' : "") + " />" +
      (memberFixed
        ? '<p class="field__hint"><b>회원 정보로 고정됩니다.</b> 번호 변경은 오픈톡으로 문의해 주세요.</p>'
        : "") +
      '<p class="field__err" data-err="coPhone" hidden></p>' +
      "</div>" +
      "</fieldset>" +

      '<fieldset class="co-fieldset">' +
      "<legend>배송지</legend>" +
      '<div class="field field--zip">' +
      '<label for="coPostcode">우편번호 <span class="req">*</span></label>' +
      '<div class="zip-row">' +
      '<input id="coPostcode" name="postcode" type="text" inputmode="numeric" autocomplete="postal-code" maxlength="6" placeholder="00000" value="' + esc(buyer.postcode || "") + '" />' +
      '<button class="btn btn--ghost" type="button" id="coFindAddr">주소 찾기</button>' +
      "</div>" +
      '<p class="field__err" data-err="coPostcode" hidden></p>' +
      "</div>" +
      '<div class="postcode-embed" id="postcodeBox" hidden>' +
      '<button class="postcode-embed__close" type="button" data-postcode-close aria-label="주소 검색 닫기">닫기 ×</button>' +
      '<div class="postcode-embed__inner" data-postcode-inner></div>' +
      "</div>" +
      '<div class="field">' +
      '<label for="coAddress">주소 <span class="req">*</span></label>' +
      '<input id="coAddress" name="address" type="text" autocomplete="street-address" maxlength="120" placeholder="서울특별시 강남구 테헤란로 1" value="' + esc(buyer.address || "") + '" />' +
      '<p class="field__err" data-err="coAddress" hidden></p>' +
      "</div>" +
      '<div class="field">' +
      '<label for="coAddressDetail">상세주소</label>' +
      '<input id="coAddressDetail" name="address_detail" type="text" maxlength="80" placeholder="101동 1001호" value="' + esc(buyer.address_detail || "") + '" />' +
      "</div>" +
      '<div class="field field--memo">' +
      '<label for="coMemoPreset">배송 메모 <span class="opt">(선택)</span></label>' +
      '<div class="select-wrap">' +
      '<select id="coMemoPreset" name="memo_preset" autocomplete="off">' +
      '<option value="">배송 메모를 선택해 주세요</option>' +
      '<option value="문 앞에 놓아 주세요">문 앞에 놓아 주세요</option>' +
      '<option value="부재 시 문 앞에 놓아 주세요">부재 시 문 앞에 놓아 주세요</option>' +
      '<option value="경비실에 맡겨 주세요">경비실에 맡겨 주세요</option>' +
      '<option value="배송 전 연락 바랍니다">배송 전 연락 바랍니다</option>' +
      '<option value="__custom">직접 입력</option>' +
      "</select>" +
      "</div>" +
      '<input id="coMemo" name="memo" type="text" maxlength="120" placeholder="예: 문 앞에 놓아 주세요" hidden />' +
      "</div>" +
      "</fieldset>" +
      '<div class="co-payline" id="coPayLine">' +
      '<span>최종 결제 금액</span><strong id="coPayLineAmt">' + won(payTotal) + "</strong>" +
      "</div>" +
      '<p class="co-payline__note" id="coPayLineNote" hidden></p>' +
      "</div>" +

      '<div class="co-err" id="checkoutError" hidden></div>' +

      '<div class="co-actions" data-co-actions="1">' +
      '<button class="btn btn--gold btn--block" type="button" data-co-next id="coNext" data-label="주문하기 · ' + won(payTotal) + '">주문하기 · ' + won(payTotal) + "</button>" +
      '<button class="btn btn--ghost btn--block" type="button" data-close-checkout>' + esc(closeLabel) + "</button>" +
      "</div>" +
      '<div class="co-actions" data-co-actions="2" hidden>' +
      '<button class="btn btn--gold btn--block" type="submit" id="checkoutSubmit">' + esc(submitLabel) + "</button>" +
      '<button class="btn btn--ghost btn--block" type="button" data-co-back>← 이전</button>' +
      "</div>" +
      '<p class="co__agree" id="coAgreeNote"></p>' +
      "</form>" +
      "</div>";

    $("checkoutForm").addEventListener("submit", submitOrder);
    /* 결제 수단을 바꾸면 적립 예상·버튼 금액 문구를 새 기준으로 다시 그립니다. */
    $("checkoutForm").addEventListener("change", function (e) {
      var t = e.target;
      if (!t) return;
      if (t.name !== "payMethod") return;
      checkoutPay = t.value === "card" ? "card" : "bank";
      var opts = $("checkoutForm").querySelectorAll(".pay-opt");
      for (var i = 0; i < opts.length; i++) {
        var input = opts[i].querySelector("input[name='payMethod']");
        opts[i].classList.toggle("is-on", !!(input && input.checked));
      }
      /* 버튼 금액·적립 예상·라벨을 결제수단 기준으로 다시 그립니다. */
      if (typeof repaintCheckout === "function") repaintCheckout();
      else updateCheckoutPoints();
    });
    var nextBtn = document.querySelector("#checkoutForm [data-co-next]");
    if (nextBtn) nextBtn.addEventListener("click", goCheckoutStep2);
    /* 동의 체크를 하면 빨간 안내를 바로 지웁니다. */
    var agreeBox = $("coRefundAgree");
    if (agreeBox) {
      agreeBox.addEventListener("change", function () {
        if (agreeBox.checked) setRefundAgreeError(false);
      });
    }
    var backBtn = document.querySelector("#checkoutForm [data-co-back]");
    if (backBtn) {
      backBtn.addEventListener("click", function () {
        setCheckoutStep(1);
      });
    }
    setCheckoutStep(1, { focus: false });

    /* 입력을 고치면 그 칸의 빨간 안내를 바로 지웁니다. */
    ["coName", "coPhone", "coPostcode", "coAddress"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener("input", function () {
        setFieldError(id, "");
        var box = $("checkoutError");
        if (box) box.hidden = true;
      });
    });

    /* ── 배송 메모: 자주 쓰는 문구(프리셋) 또는 직접 입력 ── */
    var memoPreset = $("coMemoPreset");
    var memoCustom = $("coMemo");
    if (memoPreset && memoCustom) {
      memoPreset.addEventListener("change", function () {
        var custom = memoPreset.value === "__custom";
        memoCustom.hidden = !custom;
        if (custom) {
          /* [직접 입력]을 고른 것은 사장님(구매자)의 직접 선택이므로 입력칸으로 포커스를 옮깁니다. */
          setTimeout(function () { try { memoCustom.focus({ preventScroll: true }); } catch (e) {} }, 40);
        }
      });
    }

    /* ── 도로명주소 검색 (카카오 · 다음 우편번호, 임베드 방식) ── */
    var findBtn = $("coFindAddr");
    if (findBtn) findBtn.addEventListener("click", openPostcodeSearch);
    var pcClose = document.querySelector("[data-postcode-close]");
    if (pcClose) {
      pcClose.addEventListener("click", function () {
        var box = $("postcodeBox");
        if (box) box.hidden = true;
      });
    }

    /* 장바구니 드로어는 그대로 두고(가려질 뿐) 주문서로 넘어갑니다 —
       폰 뒤로가기로 주문서에서 장바구니로 자연스럽게 돌아옵니다. */
    openEl($("checkoutModal"));
    navOpen("checkout");

    /* 적립금 사용칸 */
    var useInput = $("coUsePoints");
    if (useInput) {
      useInput.addEventListener("input", function () {
        formatCommaInput(useInput);
        updateCheckoutPoints();
      });
      useInput.addEventListener("blur", updateCheckoutPoints);
    }
    var allPointsBtn = document.querySelector("[data-use-all-points]");
    if (allPointsBtn) {
      allPointsBtn.addEventListener("click", function () {
        var st = pointsCalcState();
        if (!st || st.balance == null) return;
        if ($("coUsePoints")) {
          var stFee = Number(st.fee) || 0;
          var usable = st.maxUsable == null ? st.balance : Math.min(st.maxUsable, st.balance);
          $("coUsePoints").value = commaNum(Math.min(usable, st.total + stFee));
        }
        updateCheckoutPoints();
      });
    }
    if (user) fillCheckoutPoints();
    if (user && s.couponReady && s.couponReady()) fillCheckoutCoupon();
    /* 합배송 여부를 서버에 한 번 물어 보고, 늦게 도착하면 금액만 다시 그립니다. */
    if (user && s.shippingReady && s.shippingReady() && s.refreshShippingInfo && !s.shippingFresh()) {
      s.refreshShippingInfo(true).then(function () { repaintCheckout(); }).catch(function () { /* 무시 */ });
    }
    /* 주문서를 열 때도 어떤 입력칸에도 자동 포커스를 주지 않습니다.
       (모바일에서 키보드가 바로 올라와 화면을 가리는 문제) */
  }

  /* ── 주문서 2단계 ───────────────────────────────────────
     1단계(결제 수단·상품·적립금) → [주문하기 · ₩금액] → 2단계(주문자·배송지)
     → [결제하기 · ₩금액]에서 배송지 검사를 통과해야 placeOrder 가 실행됩니다. */
  function setCheckoutStep(step, opts) {
    checkoutStep = step === 2 ? 2 : 1;
    var form = $("checkoutForm");
    if (!form) return;
    var blocks = form.querySelectorAll("[data-co-step]");
    for (var i = 0; i < blocks.length; i++) {
      blocks[i].hidden = Number(blocks[i].getAttribute("data-co-step")) !== checkoutStep;
    }
    var bars = form.querySelectorAll("[data-co-actions]");
    for (var j = 0; j < bars.length; j++) {
      bars[j].hidden = Number(bars[j].getAttribute("data-co-actions")) !== checkoutStep;
    }
    /* 단계 표시(co-steps)는 form 바깥(#checkoutBody)에 있으므로 body 기준으로 찾습니다. */
    var chips = $("checkoutBody").querySelectorAll("[data-co-chip]");
    for (var k = 0; k < chips.length; k++) {
      var n = Number(chips[k].getAttribute("data-co-chip"));
      chips[k].classList.toggle("is-on", n === checkoutStep);
      chips[k].classList.toggle("is-done", n < checkoutStep);
    }
    if ($("checkoutTitle")) {
      $("checkoutTitle").textContent = checkoutStep === 2 ? "주문서 · 배송지 확인" : "주문서 · 결제 확인";
    }
    if ($("checkoutLede")) {
      $("checkoutLede").textContent = checkoutStep === 2
        ? "주문자 정보와 배송지를 확인하고 [결제하기]를 누르면 입금 계좌와 주문번호가 나옵니다."
        : "결제 수단과 상품·금액을 확인하고 [주문하기]를 누르면 배송지 입력으로 넘어갑니다. 마지막 [결제하기]를 눌러야 주문이 접수됩니다.";
    }
    var errBox = $("checkoutError");
    if (errBox) errBox.hidden = true;

    /* 맨 아래 작은 안내도 단계에 맞춥니다 (1단계: 환불 불가 / 2단계: 결제·입금 안내) */
    setAgreeNote(checkoutStep);

    /* 창을 위로 올려 새 단계의 처음부터 보이게 */
    var dialog = document.querySelector("#checkoutModal .modal__dialog");
    var body = document.querySelector("#checkoutModal .modal__body");
    if (dialog) dialog.scrollTop = 0;
    if (body) body.scrollTop = 0;
    if (window.scrollTo) { try { window.scrollTo(0, 0); } catch (e) { /* 무시 */ } }

    if (checkoutStep === 2) {
      updateCheckoutPoints();
      /* 2단계(배송지)에서는 어떤 칸에도 자동 포커스를 주지 않습니다.
         회원은 주소가 이미 채워져 있고, 포커스가 잡히면 모바일 숫자 키보드가
         바로 올라와 모달 상단을 가립니다. 스크롤만 맨 위로 맞춥니다. */
      var active = document.activeElement;
      if (active && active !== document.body && active.blur) {
        try { active.blur(); } catch (e) { /* 무시 */ }
      }
    } else if (!opts || opts.focus !== false) {
      var payBtn = $("coNext");
      if (payBtn) setTimeout(function () { try { payBtn.focus(); } catch (e) {} }, 60);
    }
  }

  /* 1단계 입력을 읽습니다 (회원은 이름·입금자명·연락처를 회원 정보로 고정). */
  function readCheckoutForm() {
    var s = store();
    var form = {
      name: (($("coName") || {}).value || "").trim(),
      depositor: ($("coDepositor") ? $("coDepositor").value : "").trim(),
      phone: ($("coPhone") ? $("coPhone").value : "").trim(),
      postcode: ($("coPostcode") ? $("coPostcode").value : "").trim(),
      address: ($("coAddress") ? $("coAddress").value : "").trim(),
      address_detail: ($("coAddressDetail") ? $("coAddressDetail").value : "").trim(),
      memo: readCheckoutMemo(),
      usePoints: checkoutUsePoints || 0,
      couponId: checkoutCouponId || "",
      oripaReward: "points_1000",
    };
    var meta = currentUser() && s && s.userMeta ? s.userMeta() : {};
    if (meta && meta.name && meta.phone) {
      form.name = String(meta.name);
      form.depositor = String(meta.name);
      form.phone = phoneText(digits(meta.phone));
    }
    return form;
  }

  /* 1단계 → 2단계: 금액·수단 확인과 [환불 불가 동의] 체크를 확인하고 넘어갑니다.
     (나머지 입력 검사는 마지막 [결제하기]에서) */
  function goCheckoutStep2() {
    var agree = $("coRefundAgree");
    if (agree && !agree.checked) {
      setRefundAgreeError(true);
      var wrap = $("coAgreeBox");
      if (wrap && wrap.scrollIntoView) {
        try { wrap.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) { /* 무시 */ }
      }
      try { agree.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
      return false;
    }
    setRefundAgreeError(false);
    setCheckoutStep(2);
    return true;
  }

  /* 주문서 금액 칸만 다시 그림 (배송비·합배송 정보가 늦게 올 때) */
  function repaintCheckout() {
    var s = store();
    if (!s) return;
    var modal = $("checkoutModal");
    if (!modal || modal.hidden) return;
    var lines = s.checkoutLines ? s.checkoutLines() : s.cart();
    if (!lines.length) return;
    var sub = s.checkoutTotal ? s.checkoutTotal() : s.cartTotal();
    var quote = s.shippingQuote ? s.shippingQuote(lines) : null;
    /* 통합 박스에서 상품 목록·정산 요약만 다시 그립니다.
       적립금 입력칸([전액 사용] 포함)은 그대로 두어 입력값과 이벤트가 살아 있습니다. */
    if ($("coSummaryItems")) $("coSummaryItems").innerHTML = summaryItemsMarkup(lines);
    if ($("coSettle")) $("coSettle").innerHTML = settleRowsMarkup(sub, quote, pointsOn(currentUser()) ? pointsCalcState() : null, lines);
    updateCheckoutPoints();
  }

  /* 배송 메모: 프리셋을 고르면 그 문구 그대로, [직접 입력]이면 입력칸의 값을 씁니다. */
  function readCheckoutMemo() {
    var preset = $("coMemoPreset");
    var custom = $("coMemo");
    var typed = custom ? String(custom.value || "").trim() : "";
    if (!preset) return typed;
    if (preset.value === "__custom") return typed;
    return String(preset.value || "").trim();
  }

  function setFieldError(id, msg) {
    var input = $(id);
    var err = document.querySelector('[data-err="' + id + '"]');
    if (input) input.classList.toggle("is-invalid", !!msg);
    if (err) {
      err.textContent = msg || "";
      err.hidden = !msg;
    }
  }

  function validate(form) {
    var errors = [];
    setFieldError("coName", "");
    setFieldError("coPhone", "");
    setFieldError("coPostcode", "");
    setFieldError("coAddress", "");

    if (!form.name) { setFieldError("coName", "주문자명을 입력해 주세요."); errors.push("coName"); }
    var d = digits(form.phone);
    if (!d) { setFieldError("coPhone", "연락처를 입력해 주세요."); errors.push("coPhone"); }
    else if (d.length < 9 || d.length > 11 || d[0] !== "0") {
      setFieldError("coPhone", "휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)");
      errors.push("coPhone");
    }
    var zip = digits(form.postcode);
    if (!zip) { setFieldError("coPostcode", "우편번호를 입력해 주세요."); errors.push("coPostcode"); }
    else if (zip.length !== 5) { setFieldError("coPostcode", "우편번호 5자리를 입력해 주세요."); errors.push("coPostcode"); }
    if (!form.address || form.address.length < 2) {
      setFieldError("coAddress", "주소를 입력해 주세요.");
      errors.push("coAddress");
    }
    return errors;
  }

  function submitOrder(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (busy) return;
    var s = store();
    if (!s) return;

    /* 1단계에서는 주문을 넣지 않고 배송지 단계로만 넘깁니다. */
    if (checkoutStep !== 2) {
      goCheckoutStep2();
      return;
    }

    var form = readCheckoutForm();

    var bad = validate(form);
    var errBox = $("checkoutError");
    if (bad.length) {
      if (errBox) {
        errBox.textContent = "입력하지 않았거나 형식이 맞지 않는 항목이 있습니다.";
        errBox.hidden = false;
      }
      var first = $(bad[0]);
      if (first) first.focus();
      return;
    }
    if (errBox) errBox.hidden = true;

    var method = payMethodNow();
    form.paymentMethod = method;

    var btn = $("checkoutSubmit");
    busy = true;
    if (btn) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = "주문 처리 중…";
    }

    s.placeOrder(form).then(function (order) {
      busy = false;
      saveBuyer(form);
      /* 로그인 회원이면 최근 배송지를 계정에도 저장 (다음 주문 때 자동 입력) */
      if (currentUser() && s.saveShipping) s.saveShipping(form);
      closeEl($("checkoutModal"));
      closeCart();
      renderCart();
      /* 카드결제: 주문을 만든 뒤 페이앱 결제창으로 이동합니다. */
      if (method === "card" && Number(order.total_amount) > 0 && String(order.status) === "pending_payment") {
        lastCardOrder = order;
        lastCardPhone = form.phone;
        goPayapp(order, form.phone);
        return;
      }
      showDone(order);
    }).catch(function (err) {
      busy = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = btn.dataset.label || "주문하기";
      }
      var box = $("checkoutError");
      if (box) {
        box.textContent = (err && err.message) || "주문을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
        box.hidden = false;
      }
      if (err && (err.code === "OUT_OF_STOCK" || err.code === "EMPTY_CART")) {
        s.reload();
        renderCart();
        if (err.code === "EMPTY_CART") {
          if (s.clearDirect) s.clearDirect();
          closeEl($("checkoutModal"));
        }
      }
    });
  }

  /* ── 입금 마감 (10분) 카운트다운 ─────────────────────── */
  var tickHandle = null;
  var expiring = false;

  function mmss(ms) {
    var t = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(t / 60);
    var s = t % 60;
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }

  function expiryMarkup(order, compact) {
    if (!order || order.status !== "pending_payment") return "";
    var s = store();
    var at = s && s.expiresAtOf ? s.expiresAtOf(order) : 0;
    if (!at) return "";
    return (
      '<p class="expire' + (compact ? " expire--compact" : "") + '">' +
      '<span class="expire__icon" aria-hidden="true">⏰</span>' +
      '<span>입금 마감 <b data-expire-at="' + at + '">' + mmss(at - Date.now()) + "</b> 남음</span>" +
      '<span class="expire__note">10분 내 미입금 시 자동 취소</span>' +
      "</p>"
    );
  }

  function paintCountdowns() {
    var nodes = document.querySelectorAll("[data-expire-at]");
    if (!nodes.length) {
      stopTicker();
      return;
    }
    var now = Date.now();
    var justExpired = false;

    for (var i = 0; i < nodes.length; i++) {
      var at = Number(nodes[i].getAttribute("data-expire-at")) || 0;
      var left = at - now;
      if (left <= 0) {
        nodes[i].textContent = "00:00";
        if (!nodes[i].getAttribute("data-expired")) {
          nodes[i].setAttribute("data-expired", "1");
          justExpired = true;
        }
      } else {
        nodes[i].textContent = mmss(left);
      }
    }

    if (justExpired && !expiring) {
      expiring = true;
      onExpired();
    }
  }

  function startTicker() {
    paintCountdowns();
    if (tickHandle) return;
    tickHandle = setInterval(paintCountdowns, 1000);
  }

  function stopTicker() {
    if (!tickHandle) return;
    clearInterval(tickHandle);
    tickHandle = null;
  }

  /* 10분이 지나면 서버에 정리를 요청하고 화면을 새로 고칩니다. */
  function onExpired() {
    var s = store();
    if (!s) {
      expiring = false;
      return;
    }
    s.expireNow()
      .then(function (res) {
        if (res && res.expired) {
          toast("입금 시간(10분)이 지나 주문이 자동 취소되었습니다. 재고는 다시 판매됩니다.", "warn");
          renderCart();
        }
        if (!$("lookupModal").hidden) runLookup();
      })
      .catch(function () { /* 무시 */ })
      .then(function () { expiring = false; });
  }

  function askCancel(orderNo, name, phone) {
    var s = store();
    if (!s) return;
    var ok = window.confirm(
      orderNo + " 주문을 취소할까요?\n취소하면 담았던 상품의 재고가 바로 되돌아갑니다."
    );
    if (!ok) return;

    s.cancelMyOrder(orderNo, name, phone)
      .then(function () {
        toast("주문을 취소했습니다. 재고가 복구되었습니다.", "ok");
        renderCart();
        if (!$("lookupModal").hidden) runLookup();
        refreshMypage();
      })
      .catch(function (err) {
        toast((err && err.message) || "주문을 취소하지 못했습니다.", "warn");
      });
  }

  /* ── 주문 완료 · 입금 안내 ────────────────────────────── */
  function showDone(order) {
    var s = store();
    var st = statusOf(order);
    var demo = order.mode === "demo";
    /* 적립금 전액 결제(0원)는 주문과 동시에 입금완료(paid)로 저장됩니다. */
    var paid = String(order.status) === "paid" || String(order.status) === "shipped";
    var usedPt = order.user_id ? Number(order.used_points) || 0 : 0;
    var earnedPt = order.user_id ? Number(order.earned_points) || 0 : 0;
    var bonusPt = order.user_id ? Number(order.bonus_points) || 0 : 0;

    $("doneBody").innerHTML =
      '<div class="done">' +
      '<p class="done__eyebrow">' + (paid ? "PAYMENT COMPLETE" : "ORDER RECEIVED") + "</p>" +
      '<h2 class="done__title" id="doneTitle">' +
      (paid ? "적립금 전액 결제가 완료되었습니다" : "주문이 접수되었습니다") + "</h2>" +
      '<p class="done__sub">' +
      (paid
        ? "입금하실 금액이 없습니다. 결제가 완료되어 배송 준비를 시작합니다."
        : "아래 계좌로 입금해 주시면 확인 후 배송됩니다.") + "</p>" +

      '<div class="done__meta">' +
      '<div class="done__meta-row">' +
      '<span class="done__meta-label">주문번호</span>' +
      '<strong class="done__no" id="doneOrderNo">' + esc(order.order_no) + "</strong>" +
      '<button class="btn btn--ghost btn--xs" type="button" data-copy="order">복사</button>' +
      "</div>" +
      '<div class="done__meta-row">' +
      '<span class="done__meta-label">현재 상태</span>' +
      statusPill(order.status) +
      "</div>" +
      "</div>" +

      expiryMarkup(order, false) +

      (paid ? "" : bankMarkup(false)) +

      '<div class="done__amount">' +
      "<span>" + (paid ? "결제 금액" : "입금 금액") + "</span>" +
      "<strong>" + won(order.total_amount) + "</strong>" +
      "</div>" +
      (Number(order.shipping_fee) > 0
        ? '<p class="done__ship">상품 ' + won(order.subtotal_amount) + " + 배송비 " + won(order.shipping_fee) + "</p>"
        : "") +
      (Number(order.oripa_qty) > 0 && missKind(order) && (order.user_id || missKind(order) === "ar_card") &&
        (SHOW_MISS_REWARD_TEXT || missKind(order) !== "points_1000")
        ? '<p class="done__oripa">' + (missKind(order) === "points_1000"
          ? "💰 오리파 미당첨 보상 · 입금 확인 후 미당첨 구수만큼 적립해 드립니다." + missOrderLine(order)
          : "🃏 오리파 꽝 보상 · 일본판 AR 카드 1장을 함께 보내드립니다.") + "</p>"
        : "") +
      (Number(order.coupon_discount) > 0
        ? '<p class="done__coupon">🎟️ 쿠폰 할인 - ' + won(order.coupon_discount) + " 적용</p>"
        : "") +

      (usedPt > 0 || earnedPt > 0 || bonusPt > 0
        ? '<div class="done__points">' +
          (usedPt > 0
            ? "<p>적립금 " + pts(usedPt) + " 사용" + (paid ? " (전액 결제)" : " (주문 금액에서 차감)") + "</p>"
            : "") +
          (earnedPt > 0
            ? (paid
              ? "<p><b>" + pts(earnedPt) + " 적립되었습니다.</b></p>"
              : "<p><b>입금 확인되면 " + pts(earnedPt) + " 적립</b>됩니다.</p>")
            : "") +
          (bonusPt > 0
            ? "<p><b>🔥 선착순 보너스 " + pts(bonusPt) + "도 함께 적립되었습니다.</b> (" +
              (Number(order.bonus_slots) || 0) + "구)</p>"
            : "") +
          "</div>"
        : "") +

      '<ul class="done__items">' +
      (order.items || []).map(function (it) {
        return "<li><span>" + itemNameHtml(it) + ' <em>×' + it.qty + "</em></span><b>" + won(it.line_total) + "</b></li>";
      }).join("") +
      "</ul>" +

      '<div class="done__box">' +
      (paid
        ? "<p>적립금 전액 결제로 결제가 완료되었습니다. 입금 확인이 필요한 단계가 없습니다.</p>"
        : '<p>' + esc(CFG.transferNotice || "입금 확인 후 주문 상태가 [입금완료]로 변경됩니다.") + "</p>") +
      (CFG.shippingNotice ? "<p>" + esc(CFG.shippingNotice) + "</p>" : "") +
      (!paid && !bankInfo().ready ? '<p class="done__box-warn">입금 계좌가 아직 등록되지 않았습니다. 오픈톡으로 계좌를 문의해 주세요.</p>' : "") +
      "</div>" +

      (demo
        ? '<p class="done__demo">DB 연동 전 테스트 모드입니다. 이 주문은 이 브라우저에만 저장되며, 관리자 페이지(admin.html)에서 상태를 바꿔 볼 수 있습니다.</p>'
        : "") +

      '<div class="done__actions">' +
      '<button class="btn btn--ghost btn--sm" type="button" data-open-lookup="' + esc(order.order_no) + '">내 주문 조회</button>' +
      '<button class="btn btn--gold btn--sm" type="button" data-close-done>확인</button>' +
      "</div>" +

      '<p class="done__save">주문번호를 꼭 저장해 두세요. [내 주문 조회]에서 주문 상태를 확인할 수 있습니다.</p>' +
      "</div>";

    if (!s) return;
    openEl($("doneModal"));
    navFresh("done");
    startTicker();
    var ok = $("doneModal").querySelector("[data-close-done]");
    if (ok) ok.focus();
  }

  /* ── 카드결제 화면 ──────────────────────────────────── */
  var lastCardOrder = null;
  var lastCardPhone = "";
  var cardPollTimer = null;

  function showCardShell(inner) {
    $("doneBody").innerHTML = '<div class="done done--card">' + inner + "</div>";
    openEl($("doneModal"));
    navFresh("done");
  }

  /* 결제창으로 이동하기 직전 화면 */
  function showCardWaiting(order) {
    showCardShell(
      '<p class="done__eyebrow">CARD PAYMENT</p>' +
      '<h2 class="done__title">카드 결제창으로 이동합니다</h2>' +
      '<p class="done__sub">잠시만 기다려 주세요. 결제창이 뜨지 않으면 아래 버튼을 눌러 주세요.</p>' +
      '<div class="done__meta">' +
      '<div class="done__meta-row"><span class="done__meta-label">주문번호</span>' +
      '<strong class="done__no">' + esc(order.order_no) + "</strong></div>" +
      (Number(order.total_amount) > 0
        ? '<div class="done__meta-row"><span class="done__meta-label">결제 금액</span><strong>' + won(order.total_amount) + "</strong></div>"
        : "") +
      "</div>" +
      '<div class="done__actions">' +
      '<button class="btn btn--ghost btn--sm" type="button" data-card-retry>결제창 다시 열기</button>' +
      "</div>"
    );
  }

  /* 결제창을 열지 못했을 때 */
  function showCardFailed(order, message) {
    showCardShell(
      '<p class="done__eyebrow">CARD PAYMENT</p>' +
      '<h2 class="done__title">결제창을 열지 못했습니다</h2>' +
      '<p class="done__sub">' + esc(message || "잠시 후 다시 시도해 주세요.") + "</p>" +
      '<div class="done__meta">' +
      '<div class="done__meta-row"><span class="done__meta-label">주문번호</span>' +
      '<strong class="done__no">' + esc(order.order_no) + "</strong></div>" +
      '<div class="done__meta-row"><span class="done__meta-label">결제 금액</span><strong>' + won(order.total_amount) + "</strong></div>" +
      "</div>" +
      '<div class="done__box"><p>카드 주문은 <b>2분간</b> 유지됩니다. 그 안에 결제하지 않으면 자동 취소되고 재고는 다시 돌아갑니다.</p></div>' +
      '<div class="done__actions">' +
      '<button class="btn btn--gold btn--sm" type="button" data-card-retry>결제창 다시 열기</button>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-close-done>나중에 하기</button>' +
      "</div>"
    );
  }

  /* ── 결제창에서 뒤로 돌아온 경우 ────────────────────────
     페이앱 결제창으로 넘어가기 직전의 주문을 sessionStorage 에 적어 둡니다.
     결제를 마치지 않고 뒤로 돌아오면(= ?paid= 복귀가 아니면) 그 주문을 바로 취소해
     재고가 2분씩 묶여 있지 않도록 합니다. */
  var PENDING_CARD_KEY = "allpoone_pending_card";

  function readPendingCard() {
    try {
      var raw = sessionStorage.getItem(PENDING_CARD_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.order_no) return null;
      /* 6시간이 지난 기록은 버립니다. */
      if (o.at && Date.now() - Number(o.at) > 6 * 3600 * 1000) {
        sessionStorage.removeItem(PENDING_CARD_KEY);
        return null;
      }
      return o;
    } catch (e) {
      return null;
    }
  }

  function clearPendingCard() {
    try { sessionStorage.removeItem(PENDING_CARD_KEY); } catch (e) { /* 무시 */ }
  }

  /* 미결제 카드 주문이 남아 있으면 취소합니다. 이미 결제된 주문은 서버가 그대로 둡니다. */
  function abortAbandonedCard() {
    var p = readPendingCard();
    if (!p) return Promise.resolve(false);
    var s = store();
    if (!s || !s.cancelPendingCardOrder) {
      clearPendingCard();
      return Promise.resolve(false);
    }
    return s.cancelPendingCardOrder(p.order_no, digits(p.phone))
      .then(function (res) {
        clearPendingCard();
        var st = res && res.status;
        if (st === "cancelled") {
          renderCart();
          refreshMypage();
          toast("결제를 마치지 않고 돌아오셔서 주문을 취소했습니다. 상품은 다시 주문할 수 있습니다.", "warn");
        }
        return st === "cancelled";
      })
      .catch(function () {
        clearPendingCard();
        return false;
      });
  }

  /* 카드결제 요청 → 결제창으로 이동 */
  function goPayapp(order, phone) {
    var s = store();
    if (!order) return;
    if (!s || !s.payappPay) {
      showCardFailed(order, "지금은 카드결제를 시작할 수 없습니다.");
      return;
    }
    showCardWaiting(order);
    s.payappPay(order.order_no, phone || lastCardPhone).then(function (res) {
      try { sessionStorage.setItem("apo_card_order", order.order_no); } catch (e) { /* 무시 */ }
      try {
        sessionStorage.setItem(PENDING_CARD_KEY, JSON.stringify({
          order_no: order.order_no,
          phone: digits(phone || lastCardPhone),
          mul_no: res && res.mul_no ? Number(res.mul_no) : null,
          at: Date.now()
        }));
      } catch (e) { /* 무시 */ }
      window.location.href = res.payurl;
    }).catch(function (err) {
      showCardFailed(order, (err && err.message) || "결제창을 열지 못했습니다.");
    });
  }

  /* 결제창에서 돌아온 화면 — ?paid=주문번호 */
  function cardReturnMarkup(order, state) {
    var paid = order && ["paid", "opened", "preparing", "shipped"].indexOf(order.status) >= 0;
    var cancelled = order && order.status === "cancelled";
    var waiting = state === "waiting";
    return (
      '<p class="done__eyebrow">CARD PAYMENT</p>' +
      '<h2 class="done__title">' +
      (paid ? "카드 결제가 완료되었습니다" : cancelled ? "결제가 취소되었습니다" : waiting ? "결제 확인 중입니다" : "결제 결과를 확인하지 못했습니다") +
      "</h2>" +
      '<p class="done__sub">' +
      (paid
        ? "결제가 정상적으로 처리되었습니다. 배송 준비를 시작합니다."
        : cancelled
          ? "주문이 취소되었습니다. 다시 주문하시려면 상품 목록에서 진행해 주세요."
          : "카드사 승인 결과를 확인하고 있습니다. 보통 몇 초면 끝나고, 늦어지면 아래 [다시 확인]을 눌러 주세요.") +
      "</p>" +
      (order
        ? '<div class="done__meta">' +
          '<div class="done__meta-row"><span class="done__meta-label">주문번호</span>' +
          '<strong class="done__no">' + esc(order.order_no) + "</strong>" +
          '<button class="btn btn--ghost btn--xs" type="button" data-copy="order" data-order-no="' + esc(order.order_no) + '">복사</button></div>' +
          '<div class="done__meta-row"><span class="done__meta-label">현재 상태</span>' + statusPillFor(order) + "</div>" +
          "</div>" +
          '<div class="done__amount"><span>결제 금액</span><strong>' + won(order.total_amount) + "</strong></div>" +
          (order.user_id && Number(order.earned_points) > 0
            ? '<div class="done__points"><p>' + (paid ? "<b>" + pts(order.earned_points) + " 적립되었습니다.</b>" : "결제가 확인되면 " + pts(order.earned_points) + " 적립") + "</p></div>"
            : "") +
          (paid && order.payapp_csturl
            ? '<p class="done__save"><a href="' + esc(order.payapp_csturl) + '" target="_blank" rel="noopener noreferrer">매출전표 보기</a></p>'
            : "")
        : '<p class="done__sub">주문번호로 조회해 주세요.</p>') +
      '<div class="done__actions">' +
      (paid || cancelled ? "" : '<button class="btn btn--gold btn--sm" type="button" data-card-check>다시 확인</button>') +
      '<button class="btn btn--ghost btn--sm" type="button" data-open-lookup="' + esc(order ? order.order_no : "") + '">내 주문 조회</button>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-close-done>확인</button>' +
      "</div>"
    );
  }

  /* 결제창 복귀 처리: 주문 상태를 확인해 화면을 그립니다. (금액·적립금은 서버 웹훅이 확정) */
  function handleCardReturn(orderNo) {
    var s = store();
    if (!s) return;
    if (cardPollTimer) { clearInterval(cardPollTimer); cardPollTimer = null; }
    var buyer = null;
    try { buyer = JSON.parse(localStorage.getItem(LS_BUYER) || "null"); } catch (e) { buyer = null; }
    var tries = 0;

    function paint(order, state) {
      $("doneBody").innerHTML = '<div class="done done--card">' + cardReturnMarkup(order, state) + "</div>";
    }
    function check() {
      if (!buyer || !buyer.name || !buyer.phone) {
        paint(null, "unknown");
        return Promise.resolve();
      }
      return s.lookupOrders({ orderNo: orderNo, name: buyer.name, phone: buyer.phone })
        .then(function (list) {
          var order = list && list.length ? list[0] : null;
          paint(order, order && order.status === "pending_payment" ? "waiting" : "");
          return order;
        })
        .catch(function () { paint(null, "unknown"); });
    }

    openEl($("doneModal"));
    navFresh("done");
    paint(null, "waiting");
    check().then(function (order) {
      if (order && order.status === "pending_payment") {
        cardPollTimer = setInterval(function () {
          tries += 1;
          check().then(function (o) {
            if ((o && o.status !== "pending_payment") || tries >= 8) {
              clearInterval(cardPollTimer);
              cardPollTimer = null;
            }
          });
        }, 2500);
      }
    });
  }

  /* ── 주문 조회 ────────────────────────────────────────── */
  function lookupIdentityMarkup() {
    return (
      '<div class="lookup__panes">' +
      '<div class="lookup__pane" data-pane="no"' + (lookupMode === "no" ? "" : " hidden") + ">" +
      '<div class="field">' +
      '<label for="lookupNo">주문번호</label>' +
      '<input id="lookupNo" type="text" autocomplete="off" placeholder="APO-20261116-ABCD" maxlength="24" />' +
      "</div>" +
      "</div>" +
      '<div class="lookup__pane" data-pane="info"' + (lookupMode === "info" ? "" : " hidden") + ">" +
      '<div class="lookup__grid">' +
      '<div class="field">' +
      '<label for="lookupName">주문자명</label>' +
      '<input id="lookupName" type="text" autocomplete="name" maxlength="30" placeholder="홍길동" />' +
      "</div>" +
      '<div class="field">' +
      '<label for="lookupPhone">연락처</label>' +
      '<input id="lookupPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="010-0000-0000" />' +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  function openLookup(orderNo) {
    var s = store();
    var user = currentUser();
    lookupMode = user ? "me" : "no";

    $("lookupBody").innerHTML =
      '<div class="lookup">' +
      '<h2 class="lookup__title" id="lookupTitle">' + (user ? "내 주문" : "내 주문 조회") + "</h2>" +
      '<p class="lookup__lede">' +
      (user
        ? esc(userLabel(user)) + "님으로 주문한 내역입니다."
        : "주문번호 또는 주문자명 + 연락처로 주문 상태를 확인하세요.") +
      "</p>" +
      '<div class="lookup__tabs" role="group" aria-label="조회 방법">' +
      (user
        ? '<button class="lookup__tab" type="button" data-lookup-mode="me" aria-pressed="true">내 주문</button>'
        : "") +
      '<button class="lookup__tab" type="button" data-lookup-mode="no" aria-pressed="' + (user ? "false" : "true") + '">주문번호로 조회</button>' +
      '<button class="lookup__tab" type="button" data-lookup-mode="info" aria-pressed="false">연락처 + 주문자명</button>' +
      "</div>" +
      '<form id="lookupForm" class="lookup__form" novalidate' + (user ? " hidden" : "") + ">" +
      lookupIdentityMarkup() +
      '<button class="btn btn--gold btn--block" type="submit" id="lookupSubmit">조회하기</button>' +
      "</form>" +
      '<div class="lookup__results" id="lookupResults" aria-live="polite"></div>' +
      "</div>";

    $("lookupForm").addEventListener("submit", runLookup);
    openEl($("lookupModal"));
    navOpen("lookup");
    startTicker();

    if (user) {
      runLookup();
    } else if (orderNo) {
      $("lookupNo").value = orderNo;
      setTimeout(function () { runLookup(); }, 80);
    } else {
      var input = $("lookupNo");
      if (input) setTimeout(function () { input.focus(); }, 60);
    }
  }

  /* 배송완료 주문의 택배사 · 송장번호 · 복사 · 배송 조회
     기본은 접어 두고, 주문 카드의 [배송중 · 눌러서 송장번호 보기] 줄을 누르면 펼쳐집니다. */
  function trackingMarkup(o) {
    if (!o || o.status !== "shipped") return "";
    var company = String(o.shipping_company || "").trim();
    var no = String(o.tracking_no || "").trim();
    if (!no) return "";
    var url = "https://search.naver.com/search.naver?query=" +
      encodeURIComponent((company ? company + " " : "") + no + " 운송장");
    return (
      '<details class="track-box">' +
      '<summary class="track-toggle">' +
      '<span class="track-toggle__badge">🚚 배송중</span>' +
      '<span class="track-toggle__hint">눌러서 송장번호 보기</span>' +
      '<span class="track-toggle__hint track-toggle__hint--open">송장번호 접기</span>' +
      '<span class="track-toggle__arrow" aria-hidden="true">▾</span>' +
      "</summary>" +
      '<div class="track">' +
      '<p class="track__title">🚚 배송 정보</p>' +
      '<div class="track__row"><span>택배사</span><b>' + esc(company || "택배") + "</b></div>" +
      '<div class="track__row"><span>송장번호</span><b class="track__no">' + esc(no) + "</b></div>" +
      '<div class="track__actions">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-copy="tracking" data-tracking="' + esc(no) + '">복사</button>' +
      '<a class="btn btn--gold btn--xs" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">배송 조회</a>' +
      "</div>" +
      "</div>" +
      "</details>"
    );
  }

  /* 결제수단 배지 + 카드 매출전표 링크 */
  function paymentBadgeMarkup(o) {
    var card = o.payment_method === "card";
    return '<p class="pay-badge ' + (card ? "pay-badge--card" : "pay-badge--bank") + '">' +
      (card ? "💳 카드결제" : "🏦 계좌이체") +
      (card && o.payapp_csturl
        ? ' <a href="' + esc(o.payapp_csturl) + '" target="_blank" rel="noopener noreferrer">매출전표</a>'
        : "") +
      "</p>";
  }

  function orderCard(o) {
    var s = store();
    var st = statusOf(o);
    /* 개봉완료 주문은 입금대기 → 입금완료 → 개봉완료 3단계로 끝까지 채워 보여 줍니다. */
    var steps = o.status === "opened" ? ["pending_payment", "paid", "opened"] : TIMELINE;
    var stepIndex = o.status === "cancelled" ? -1 : steps.indexOf(o.status);
    /* 결제창을 떠난 카드 주문 — 입금(10분) 타이머 안내 대신 짧은 결제 미완료 안내만 보여 줍니다. */
    var cardPending = o.status === "pending_payment" && o.payment_method === "card";

    var timeline = o.status === "cancelled"
      ? '<p class="order-card__cancelled">취소된 주문입니다. 재고는 다시 판매 가능 상태로 복구되었습니다.</p>'
      : '<ol class="timeline">' +
        steps.map(function (k, i) {
          var done = i <= stepIndex;
          return '<li class="timeline__item' + (done ? " is-done" : "") + '">' +
            '<span class="timeline__dot" aria-hidden="true"></span>' +
            '<span class="timeline__label">' + esc(STATUS[k].label) + "</span></li>";
        }).join("") +
        "</ol>";

    return (
      '<article class="order-card" data-status="' + esc(st.cls) + '">' +
      '<header class="order-card__head">' +
      '<div>' +
      '<p class="order-card__no">' + esc(o.order_no) + "</p>" +
      '<p class="order-card__date">' + esc(stamp(o.created_at)) + " 주문</p>" +
      "</div>" +
      statusPillFor(o) +
      "</header>" +
      '<p class="order-card__desc">' + esc(cardPending ? "결제가 완료되지 않았습니다." : st.desc) + "</p>" +
      paymentBadgeMarkup(o) +
      (cardPending ? "" : expiryMarkup(o, true)) +
      timeline +
      '<ul class="order-card__items">' +
      (o.items || []).map(function (it) {
        return "<li><span>" + itemNameHtml(it) + ' <em>×' + it.qty + "</em></span><b>" + won(it.line_total) + "</b></li>";
      }).join("") +
      "</ul>" +
      '<div class="order-card__total"><span>' + (o.payment_method === "card" ? "결제 금액" : "총 입금액") + "</span><strong>" + won(o.total_amount) + "</strong></div>" +
      (Number(o.shipping_fee) > 0
        ? '<p class="order-card__ship">상품 ' + won(o.subtotal_amount || (Number(o.total_amount) - Number(o.shipping_fee))) +
          " + 배송비 " + won(o.shipping_fee) +
          (o.shipping_refunded ? ' <em class="ship-tag ship-tag--done">합배송 배송비 ' + pts(o.shipping_fee) + " 환급</em>" : "") + "</p>"
        : "") +
      (Number(o.coupon_discount) > 0
        ? '<p class="order-card__coupon">🎟️ 쿠폰 할인 <b>-' + won(o.coupon_discount) + "</b></p>"
        : "") +
      /* 꽝 보상 — 적립금 보상은 로그인 회원 주문에만(비회원은 적립금을 받을 수 없어 표시하지 않음). */
      (Number(o.oripa_qty) > 0 && missKind(o) && (o.user_id || missKind(o) === "ar_card") &&
        (SHOW_MISS_REWARD_TEXT || missKind(o) !== "points_1000")
        ? '<p class="order-card__oripa">' + (missKind(o) === "points_1000"
          ? "💰 오리파 미당첨 보상 " + missOrderAmount(o) +
            (o.miss_points_awarded ? " 적립 완료" : " 적립 예정")
          : "🃏 오리파 꽝 보상 AR 카드 1장") + "</p>"
        : "") +
      trackingMarkup(o) +
      /* 적립금 줄은 로그인 회원 주문에만 — 비회원 주문은 번호·이름이 같아도 적립 표시를 하지 않습니다. */
      (o.user_id && (Number(o.used_points) > 0 || Number(o.earned_points) > 0 || Number(o.bonus_points) > 0)
        ? '<div class="order-card__points">' +
          (Number(o.used_points) > 0 ? "<span>적립금 사용 <b>-" + pts(o.used_points) + "</b></span>" : "") +
          (Number(o.earned_points) > 0
            ? "<span>" + (o.points_awarded ? "적립 완료" : "적립 예정") + " <b>+" + pts(o.earned_points) + "</b></span>"
            : "") +
          (Number(o.bonus_points) > 0
            ? "<span>🔥 선착순 보너스 <b>+" + pts(o.bonus_points) + "</b></span>"
            : "") +
          "</div>"
        : "") +
      (o.status === "pending_payment" && o.payment_method !== "card" ? bankMarkup(true) : "") +
      '<dl class="order-card__info">' +
      "<dt>주문자</dt><dd>" + esc(o.customer_name) + (o.depositor_name && o.depositor_name !== o.customer_name ? " (입금자 " + esc(o.depositor_name) + ")" : "") + "</dd>" +
      "<dt>연락처</dt><dd>" + esc(phoneText(o.phone)) + "</dd>" +
      "<dt>배송지</dt><dd>" + esc([o.postcode ? "(" + o.postcode + ")" : "", o.address, o.address_detail].filter(Boolean).join(" ")) + "</dd>" +
      (o.memo ? "<dt>배송 메모</dt><dd>" + esc(o.memo) + "</dd>" : "") +
      "</dl>" +
      '<div class="order-card__actions">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-copy="order" data-order-no="' + esc(o.order_no) + '">주문번호 복사</button>' +
      (o.status === "pending_payment" && o.payment_method === "card"
        ? '<button class="btn btn--gold btn--xs" type="button" data-card-pay="' + esc(o.order_no) + '" data-card-phone="' + esc(digits(o.phone)) + '">카드결제 계속</button>'
        : "") +
      (o.status === "pending_payment"
        ? '<button class="btn btn--danger btn--xs" type="button" data-cancel-order="' + esc(o.order_no) +
          '" data-cancel-name="' + esc(o.customer_name) + '" data-cancel-phone="' + esc(digits(o.phone)) +
          '">주문 취소</button>'
        : "") +
      "</div>" +
      "</article>"
    );
  }

  function runLookup(e) {
    if (e && e.preventDefault) e.preventDefault();
    var s = store();
    if (!s) return;

    var results = $("lookupResults");
    var query = { orderNo: "", name: "", phone: "" };

    /* 로그인 회원: 주문번호 없이 내 주문 전체 */
    if (lookupMode === "me") {
      results.innerHTML = '<p class="lookup__loading">불러오는 중…</p>';
      s.myOrders()
        .then(function (list) {
          if (!list || !list.length) {
            results.innerHTML =
              '<div class="lookup__empty">' +
              "<p>아직 주문 내역이 없습니다.</p>" +
              '<p class="lookup__empty-desc">이 계정으로 주문하면 이곳에 바로 표시됩니다. 다른 이름·연락처로 주문했다면 [주문번호로 조회]를 사용해 주세요.</p>' +
              '<button class="btn btn--ghost btn--sm" type="button" data-close-lookup>상품 보러 가기</button>' +
              "</div>";
            return;
          }
          results.innerHTML =
            '<p class="lookup__count">' + list.length + "건의 주문을 찾았습니다.</p>" +
            list.map(orderCard).join("");
        })
        .catch(function (err) {
          results.innerHTML =
            '<p class="lookup__hint">' +
            esc((err && err.message) || "주문 내역을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.") +
            "</p>";
        });
      return;
    }

    if (lookupMode === "no") {
      query.orderNo = ($("lookupNo").value || "").trim();
      if (!query.orderNo) {
        results.innerHTML = '<p class="lookup__hint">주문번호를 입력해 주세요.</p>';
        $("lookupNo").focus();
        return;
      }
    } else {
      query.name = ($("lookupName").value || "").trim();
      query.phone = digits($("lookupPhone").value);
      if (!query.name || query.phone.length < 9) {
        results.innerHTML = '<p class="lookup__hint">주문자명과 연락처를 정확히 입력해 주세요.</p>';
        return;
      }
    }

    results.innerHTML = '<p class="lookup__loading">조회 중…</p>';

    s.lookupOrders(query).then(function (list) {
      if (!list || !list.length) {
        results.innerHTML =
          '<div class="lookup__empty">' +
          "<p>해당 주문을 찾을 수 없습니다.</p>" +
          '<p class="lookup__empty-desc">주문번호와 연락처를 다시 확인해 주세요. 찾기 어려우면 오픈톡으로 문의해 주세요.</p>' +
          '<button class="btn btn--kakao btn--sm" type="button" data-inquire>오픈톡 문의</button>' +
          "</div>";
        return;
      }
      results.innerHTML =
        '<p class="lookup__count">' + list.length + "건의 주문을 찾았습니다.</p>" +
        list.map(orderCard).join("");
    }).catch(function (err) {
      results.innerHTML = '<p class="lookup__hint">' +
        esc((err && err.message) || "조회에 실패했습니다. 잠시 후 다시 시도해 주세요.") + "</p>";
    });
  }

  /* ============================================================
     회원 — 로그인 · 회원가입 · 계정 표시
     ============================================================ */
  var authMode = "login";
  var authNotice = "";
  var authNext = "";
  var authBusy = false;

  function authSdk() {
    return store();
  }

  function currentUser() {
    var s = authSdk();
    return s && s.user ? s.user() : null;
  }

  /* 손님 계정의 아이디 (내부 이메일 @member.allpoone.local 은 화면에 내보내지 않습니다) */
  function memberId(user) {
    if (!user) return "";
    var s = authSdk();
    if (s && s.displayId) return s.displayId(user);
    var meta = user.user_metadata || {};
    if (meta.username) return String(meta.username);
    var mail = String(user.email || "");
    if (/@member\.allpoone\.local$/i.test(mail)) return mail.split("@")[0];
    return "";
  }

  function userLabel(user) {
    if (!user) return "";
    var s = authSdk();
    /* 닉네임을 정했으면 어디서나 닉네임으로 보여 줍니다. */
    var nick = s && s.nickname ? s.nickname(user) : "";
    if (nick) return nick;
    var id = memberId(user);
    if (id) return id;
    var meta = user.user_metadata || {};
    var nm = metaName(meta);
    if (nm) return nm;
    var mail = String(user.email || "");
    return mail ? mail.split("@")[0] : "회원";
  }

  /* 현재 회원이 설정한 닉네임 (없으면 빈 문자열) */
  function myNickname(user) {
    var s = authSdk();
    return s && s.nickname ? s.nickname(user || currentUser()) : "";
  }

  /* 카카오처럼 이메일이 없는 계정인지 (이메일·비밀번호 로그인 수단이 없음) */
  function hasEmailLogin(user) {
    var ident = (user && user.identities) || [];
    var i;
    for (i = 0; i < ident.length; i++) {
      if (ident[i] && ident[i].provider === "email") return true;
    }
    if (ident.length) return false;
    return !!String((user && user.email) || "");
  }

  /* 계정 줄에 보여줄 로그인 정보 — 손님은 아이디, 사장님은 이메일 */
  function userContact(user) {
    if (!user) return "";
    var id = memberId(user);
    if (id) return "아이디 " + id;
    var mail = String(user.email || "");
    return mail || "카카오 로그인 계정";
  }

  /* ── 닉네임 중복확인 ─────────────────────────────────────
     회원가입 · 카카오 첫 로그인 · 마이페이지 내 정보에서 같이 씁니다.
     중복확인을 통과해야 저장되고, 서버(패치 전)에서는 막지 않고 통과시킵니다. */
  var nickCheck = { auth: null, profile: null, mypage: null };
  var NICK_INPUT = { auth: "authNickname", profile: "profileNickname", mypage: "mpNickname" };
  var NICK_HINT = { auth: "authNickHint", profile: "profileNickHint", mypage: "mpNickHint" };
  var NICK_BTN = { auth: "[data-check-nick=\"auth\"]", profile: "[data-check-nick=\"profile\"]", mypage: "[data-check-nick=\"mypage\"]" };

  function nickProblem(value) {
    var s = authSdk();
    var v = String(value == null ? "" : value).trim();
    if (s && s.nicknameProblem) return s.nicknameProblem(v);
    if (!v) return "닉네임을 입력해 주세요.";
    if (/\s/.test(v)) return "닉네임에는 공백을 쓸 수 없습니다.";
    if (v.length < 2 || v.length > 12) return "닉네임은 2~12자로 입력해 주세요.";
    return "";
  }

  function setNickHint(kind, msg, state) {
    var el = $(NICK_HINT[kind]);
    if (!el) return;
    el.textContent = msg || "";
    if (state) el.setAttribute("data-state", state);
    else el.removeAttribute("data-state");
  }

  function nickValue(kind) {
    var el = $(NICK_INPUT[kind]);
    return el ? String(el.value || "").trim() : "";
  }

  /* 중복확인 버튼 — 통과하면 nickCheck[kind] 에 통과한 값을 남깁니다. */
  function runNickCheck(kind) {
    var s = authSdk();
    var v = nickValue(kind);
    var input = $(NICK_INPUT[kind]);
    var btn = document.querySelector(NICK_BTN[kind]);
    var label = btn ? btn.dataset.label || btn.textContent : "중복확인";
    nickCheck[kind] = null;

    var bad = nickProblem(v);
    if (bad) {
      setNickHint(kind, bad, "bad");
      if (input) input.focus();
      return Promise.resolve(null);
    }

    if (btn) { btn.disabled = true; btn.textContent = "확인 중…"; }
    setNickHint(kind, "중복을 확인하는 중…", "wait");

    var ask = s && s.checkNicknameAvailable
      ? s.checkNicknameAvailable(v)
      : Promise.resolve({ ok: true, checked: false });

    var done = function (res) {
      if (btn) { btn.disabled = false; btn.textContent = label; }
      if (res && res.ok === false) {
        setNickHint(kind, res.message || "이미 사용 중인 닉네임입니다.", "bad");
        return null;
      }
      if (res && res.checked === false) {
        /* 서버 확인이 안 되는 경우(패치 전 등)에는 막지 않고 통과시킵니다. */
        setNickHint(kind, "지금은 중복확인을 하지 못했습니다. 그대로 저장할 수 있습니다.", "warn");
        nickCheck[kind] = { value: v, ok: true, checked: false };
        return nickCheck[kind];
      }
      setNickHint(kind, "사용할 수 있는 닉네임입니다.", "ok");
      nickCheck[kind] = { value: v, ok: true, checked: true };
      return nickCheck[kind];
    };

    return ask.then(done, function () {
      return done({ ok: true, checked: false });
    });
  }

  /* 저장 전 확인 — 중복확인을 통과한 값 그대로인가 */
  function nickCheckPassed(kind, value) {
    var st = nickCheck[kind];
    return !!(st && st.ok && st.value === String(value == null ? "" : value).trim());
  }

  /* 닉네임 입력줄 (입력 + 중복확인 버튼) */
  function nickFieldHtml(kind, value, hint) {
    return (
      "<div class=\"field\">" +
      '<label for="' + NICK_INPUT[kind] + '">닉네임 <span class="req">*</span></label>' +
      '<div class="nick-row">' +
      '<input id="' + NICK_INPUT[kind] + '" type="text" maxlength="12" autocomplete="nickname" autocapitalize="off" spellcheck="false" placeholder="2~12자, 공백 없이" value="' + esc(value || "") + '" />' +
      '<button class="btn btn--ghost btn--sm nick-row__btn" type="button" data-check-nick="' + kind + '">중복확인</button>' +
      "</div>" +
      '<p class="field__hint" id="' + NICK_HINT[kind] + '" data-hint="' + esc(hint) + '">' + esc(hint) + "</p>" +
      '<p class="field__err" data-err="' + NICK_INPUT[kind] + '" hidden></p>' +
      "</div>"
    );
  }

  /* 헤더·마이페이지 제목에 닉네임을 바로 반영 */
  function paintAccountName() {
    var user = currentUser();
    if (!user) return;
    var name = userLabel(user) + "님";
    var mail = $("headerUserMail");
    if (mail) {
      mail.textContent = userLabel(user);
      mail.setAttribute("data-nick", myNickname(user) ? "1" : "0");
    }
    if ($("mypagePageTitle")) $("mypagePageTitle").textContent = name;
    var t2 = $("mypageTitle");
    if (t2) t2.textContent = name;
  }

  /* 헤더: 로그인 전에는 [로그인], 로그인 후에는 아이디 + 보유 적립금 + [내 주문] + [로그아웃] */
  function renderAccount() {
    var user = currentUser();
    var openBtn = $("authOpenBtn");
    var box = $("headerUser");
    var mail = $("headerUserMail");

    if (openBtn) openBtn.hidden = !!user;
    if (box) box.hidden = !user;

    /* 사장님 페이지 링크는 관리자 계정으로 로그인했을 때만 (푸터 아래) */
    var adminLink = $("adminLink");
    if (adminLink) {
      var s = authSdk();
      adminLink.hidden = !(user && s && s.isAdminUser && s.isAdminUser(user));
    }
    if (mail && user) {
      mail.textContent = userLabel(user);
      /* 좁은 화면에서는 짧은 닉네임만 보이고, 닉네임이 없으면 예전처럼 숨깁니다. */
      mail.setAttribute("data-nick", myNickname(user) ? "1" : "0");
      mail.title = (myNickname(user) ? "닉네임 " + myNickname(user) + " · " : "") +
        (memberId(user) ? "아이디 " + memberId(user) : String(user.email || ""));
    }

    paintHeaderPoints();
  }

  /* 헤더 적립금 배지 */
  function paintHeaderPoints() {
    var el = $("headerPoints");
    if (!el) return;
    var user = currentUser();
    var s = store();
    var ready = !!(s && s.pointsReady && s.pointsReady());
    if (!user || !ready) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    var cached = s.cachedPoints ? s.cachedPoints() : null;
    if (cached) {
      el.innerHTML = ptsHtml(cached.balance);
      el.hidden = false;
      el.title = "보유 적립금 " + pts(cached.balance);
      return;
    }
    el.innerHTML = '<span class="pt-num">…</span><span class="pt-unit">P</span>';
    el.hidden = false;
    if (s && s.myPoints) {
      s.myPoints().then(function (p) {
        if (!currentUser()) return;
        el.innerHTML = ptsHtml(p.balance);
        el.title = "보유 적립금 " + pts(p.balance);
        if ($("authPointsBalance")) fillAuthPoints(p);
      }).catch(function () {
        /* 업그레이드 전 DB → 배지는 숨김 */
        el.hidden = true;
      });
    }
  }

  /* 적립금 내역 줄 — 계정 모달과 마이페이지가 함께 씁니다. */
  function pointsRowsHtml(rows, limit) {
    var list = (rows || []).slice(0, limit || 12);
    if (!list.length) return '<li class="pt-row pt-row--empty">아직 적립금 내역이 없습니다.</li>';
    return list.map(function (t) {
      var plus = t.amount > 0;
      var label = t.kind === "earn" ? "적립"
        : t.kind === "use" ? "사용"
        : t.kind === "refund" ? "환불"
        : t.kind === "shipping_refund" ? "배송비 환급"
        : t.kind === "oripa_miss" ? "오리파 꽝 보상"
        : t.kind === "signup" ? "가입 축하"
        : t.kind === "expire" ? "소멸"
        : "조정";
      return '<li class="pt-row">' +
        '<div class="pt-row__main"><b class="pt-row__label" data-kind="' + esc(t.kind) + '">' + esc(label) + "</b>" +
        '<span class="pt-row__memo">' + esc(t.memo || t.order_no || "") + "</span></div>" +
        '<div class="pt-row__side"><b class="pt-row__amt' + (plus ? " is-plus" : " is-minus") + '">' +
        (plus ? "+" : "-") + pts(Math.abs(t.amount)) + "</b>" +
        '<span class="pt-row__date">' + esc(stamp(t.created_at)) + "</span></div></li>";
    }).join("");
  }

  /* 계정 모달의 적립금 영역 */
  function fillAuthPoints(data) {
    if (!$("authPointsBalance")) return;
    $("authPointsBalance").textContent = pts(data.balance);
    var rateEl = $("authPointsRate");
    if (rateEl) rateEl.textContent = earnHint(data.rate);
    fillEventHint($("authPointsEvent"), data);
    var list = $("authPointsList");
    if (!list) return;
    list.innerHTML = pointsRowsHtml(data.transactions, 12);
  }

  function loadAuthPoints() {
    var s = store();
    if (!s || !currentUser() || !$("authPointsBalance")) return;
    var cached = s.cachedPoints ? s.cachedPoints() : null;
    if (cached) fillAuthPoints(cached);
    s.myPoints()
      .then(function (p) { if ($("authPointsBalance")) fillAuthPoints(p); })
      .catch(function (err) {
        if ($("authPointsBalance")) $("authPointsBalance").textContent = "-";
        var rateEl = $("authPointsRate");
        if (rateEl) rateEl.textContent = (err && err.code === "NEED_UPGRADE")
          ? "적립금은 DB 업그레이드(supabase-upgrade-v3.sql) 후에 사용할 수 있습니다."
          : "적립금을 불러오지 못했습니다.";
      });
  }

  /* ── 회원가입 혜택 안내 ──────────────────────────────
     제목 바로 아래 · [로그인 | 회원가입] 토글 위에 골드 박스로 넣습니다.
     가입 즉시 적립금(기본 5,000P) + 첫 주문 1만원 할인 쿠폰(기본 상품 합계 10만원 이상) 안내.
     첫 주문 쿠폰에 못 쓰면 다음 주문 5천원 쿠폰을 준다는 정책도 함께 알립니다.
     금액·기준은 DB 설정(shop_public_settings.signup_bonus · coupon_*)을 따릅니다. */
  var SIGNUP_BONUS = 5000;

  function signupBonusPoints() {
    var s = store();
    /* 설정이 왔으면 DB 값(signup_bonus)을 그대로 따릅니다 — 0이면 안내도 0. */
    if (s && s.settingsReady && s.settingsReady() && s.signupBonusPoints) {
      var v = Number(s.signupBonusPoints());
      if (isFinite(v) && v >= 0) return v;
    }
    return SIGNUP_BONUS;
  }

  function signupBonusMarkup() {
    var s = store();
    /* 설정이 아직 안 왔으면 기본값(5,000P + 첫 주문 1만원 쿠폰)으로 안내하고,
       설정이 왔으면 DB 스위치(coupon_enabled)·금액을 그대로 따릅니다. */
    var loaded = !!(s && s.settingsReady && s.settingsReady());
    var bonus = signupBonusPoints();
    var enabled = loaded ? !!(s && s.couponEnabled && s.couponEnabled()) : true;
    var disc = enabled ? (s && s.couponDiscount ? Number(s.couponDiscount()) || 0 : 10000) : 0;
    var min = s && s.couponMinSubtotal ? Number(s.couponMinSubtotal()) : 90000;
    var next = enabled ? (s && s.couponNextDiscount ? Number(s.couponNextDiscount()) || 0 : 5000) : 0;
    if (!(bonus > 0) && !(disc > 0)) return "";
    var num = function (n) { return Number(n).toLocaleString("ko-KR"); };
    var head = bonus > 0
      ? "🎁 회원가입 즉시 <b>" + num(bonus) + "P 지급!</b>"
      : "🎁 회원가입하면 <b>" + num(disc) + "원 할인!</b>";
    var lines = [];
    if (bonus > 0) lines.push("가입하자마자 " + num(bonus) + "P 적립금이 바로 들어옵니다.");
    if (disc > 0) {
      lines.push((min > 0 ? "첫 주문 상품 합계 " + num(min) + "원 이상이면 " : "첫 주문에 ")
        + num(disc) + "원 할인 쿠폰을 쓸 수 있어요."
        + (next > 0 ? " 첫 주문에 못 쓰면 다음 주문 " + num(next) + "원 할인 쿠폰을 드려요." : ""));
    }
    return '<p class="auth__bonus">' + head + "<br />" +
      "<span>" + lines.join(" ") + "</span></p>";
  }

  /* ── 주민번호 앞자리(생년월일 6자리) ──────────────────────
     · 뒷자리는 받지 않습니다. 숫자 6자리만.
     · YY 가 올해 두 자리 이하이면 20YY, 크면 19YY 로 계산합니다.
     · 실제 달력에 있는 날짜인지 확인하고, 만 19세 미만은 가입을 막습니다(기준일: KST 오늘). */
  function kstToday() {
    var d = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function birth6FromDate(iso) {
    var m = /^(19|20)\d{2}-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
    return m ? m[1].slice(2) + m[2] + m[3] : "";
  }
  function parseBirth6(raw) {
    var v = String(raw == null ? "" : raw).replace(/\D/g, "");
    if (!v) return { ok: false, msg: "주민번호 앞자리(생년월일 6자리)를 입력해 주세요." };
    if (v.length !== 6) return { ok: false, msg: "생년월일은 숫자 6자리로 입력해 주세요. (예: 970725)" };
    var yy = parseInt(v.slice(0, 2), 10);
    var mm = parseInt(v.slice(2, 4), 10);
    var dd = parseInt(v.slice(4, 6), 10);
    var today = kstToday();
    var year = yy <= today.y % 100 ? 2000 + yy : 1900 + yy;
    if (mm < 1 || mm > 12) return { ok: false, msg: "없는 생년월일입니다. 달을 다시 확인해 주세요. (예: 970725)" };
    var leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    var dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mm - 1];
    if (dd < 1 || dd > dim) return { ok: false, msg: "없는 생년월일입니다. 날짜를 다시 확인해 주세요. (예: 970725)" };
    var passed = today.m > mm || (today.m === mm && today.d >= dd);
    var age = today.y - year - (passed ? 0 : 1);
    if (age < 19) return { ok: false, underage: true, msg: "만 19세 이상 성인만 가입할 수 있습니다." };
    if (age > 120) return { ok: false, msg: "생년월일을 다시 확인해 주세요. (예: 970725)" };
    return { ok: true, yymmdd: v, date: year + "-" + pad2(mm) + "-" + pad2(dd) };
  }
  /* 생년월일 입력 칸 + 안내 + 생일 쿠폰 배너 (회원가입·카카오 프로필 완성 공용) */
  function birthFieldHtml(prefix, value) {
    var id = prefix + "Birth";
    return (
      '<div class="field">' +
      '<label for="' + id + '">주민번호 앞자리 (생년월일 6자리) <span class="req">*</span></label>' +
      '<div class="birth-row">' +
      '<input id="' + id + '" type="text" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="예: 970725" value="' + esc(birth6FromDate(value) || "") + '" />' +
      '<span class="birth-row__tail" aria-hidden="true">- •••••••</span>' +
      "</div>" +
      '<p class="field__hint">만 19세 이상 성인만 가입할 수 있습니다. (뒷자리는 수집하지 않아요)</p>' +
      '<p class="field__err" data-err="' + id + '" hidden></p>' +
      "</div>" +
      '<div class="auth__birth-banner">' +
      '<b>🎂 생일 축하 할인쿠폰 지급!</b>' +
      "<span>입력하신 생일에 맞춰 생일 할인쿠폰을 챙겨드려요 🎁</span>" +
      "</div>"
    );
  }

  function authPaneMarkup() {
    var s = authSdk();
    var user = currentUser();
    var demo = s && s.isDemo ? s.isDemo() : false;

    if (user) {
      var meta = user.user_metadata || {};
      return (
        '<div class="auth">' +
        '<p class="auth__eyebrow">MY ACCOUNT</p>' +
        '<h2 class="auth__title" id="authTitle">' + esc(userLabel(user)) + "님</h2>" +
        '<p class="auth__lede">' + esc(userContact(user)) + "<br />" +
        (meta.phone ? "연락처 " + esc(phoneText(meta.phone)) : "연락처를 등록하면 주문서가 자동으로 채워집니다.") +
        "</p>" +
        '<div class="auth__points" id="authPoints">' +
        '<div class="auth__points-head">' +
        "<span>보유 적립금</span>" +
        '<strong id="authPointsBalance">…P</strong>' +
        "</div>" +
        '<p class="auth__points-rate" id="authPointsRate">적립금을 불러오는 중…</p>' +
        '<p class="auth__points-event" id="authPointsEvent" hidden></p>' +
        '<ul class="auth__points-list" id="authPointsList"></ul>' +
        "</div>" +
        '<div class="auth__actions">' +
        '<button class="btn btn--gold btn--block" type="button" data-open-lookup>주문내역 보기</button>' +
        '<button class="btn btn--ghost btn--block" type="button" data-auth-logout>로그아웃</button>' +
        '<button class="btn btn--text" type="button" data-close-auth>닫기</button>' +
        "</div>" +
        "</div>"
      );
    }

    var isSignup = authMode === "signup";

    return (
      '<div class="auth">' +
      '<p class="auth__eyebrow">MEMBER</p>' +
      '<h2 class="auth__title" id="authTitle">' + (isSignup ? "회원가입" : "로그인") + "</h2>" +
      signupBonusMarkup() +
      '<p class="auth__lede">로그인하면 주문할 때 배송지가 자동으로 채워지고, [주문내역]에서 주문·결제 내역을 바로 볼 수 있습니다.</p>' +
      (authNotice ? '<p class="auth__notice">' + esc(authNotice) + "</p>" : "") +
      (demo
        ? '<p class="auth__notice auth__notice--warn">지금은 DB 연동 전 테스트 모드입니다. 회원 로그인 대신 비회원 주문으로 진행해 주세요.</p>'
        : "") +
      '<div class="auth__tabs" role="group" aria-label="로그인 또는 회원가입">' +
      '<button class="auth__tab" type="button" data-auth-mode="login" aria-pressed="' + (isSignup ? "false" : "true") + '">로그인</button>' +
      '<button class="auth__tab" type="button" data-auth-mode="signup" aria-pressed="' + (isSignup ? "true" : "false") + '">회원가입</button>' +
      "</div>" +
      '<form id="authForm" class="auth__form" novalidate>' +
      '<div class="field">' +
      '<label for="authId">' +
      (isSignup
        ? '아이디 <span class="req">*</span>'
        : '아이디 <span class="req">*</span>') +
      "</label>" +
      '<input id="authId" type="text" inputmode="text" autocomplete="username" autocapitalize="off" spellcheck="false" maxlength="' +
        (isSignup ? "20" : "80") + '" placeholder="' +
        (isSignup ? "영문·숫자 4~20자" : "아이디 입력") + '" />' +
      '<p class="field__hint">' +
      (isSignup
        ? "영문 소문자·숫자·_·- 4~20자. @(이메일)는 쓸 수 없습니다."
        : "가입하신 아이디로 로그인해 주세요.") +
      "</p>" +
      '<p class="field__err" data-err="authId" hidden></p>' +
      "</div>" +
      (isSignup
        ? '<div class="auth__grid">' +
          '<div class="field">' +
          '<label for="authPassword">비밀번호 <span class="req">*</span></label>' +
          '<input id="authPassword" type="password" autocomplete="new-password" maxlength="72" placeholder="6자 이상" />' +
          '<p class="field__err" data-err="authPassword" hidden></p>' +
          "</div>" +
          '<div class="field">' +
          '<label for="authPassword2">비밀번호 확인 <span class="req">*</span></label>' +
          '<input id="authPassword2" type="password" autocomplete="new-password" maxlength="72" placeholder="한 번 더 입력" />' +
          '<p class="field__err" data-err="authPassword2" hidden></p>' +
          "</div>" +
          "</div>"
        : '<div class="field">' +
          '<label for="authPassword">비밀번호 <span class="req">*</span></label>' +
          '<input id="authPassword" type="password" autocomplete="current-password" maxlength="72" placeholder="비밀번호" />' +
          '<p class="field__err" data-err="authPassword" hidden></p>' +
          "</div>") +
      (isSignup
        ? '<div class="auth__grid">' +
          '<div class="field">' +
          '<label for="authName">이름 <span class="req">*</span></label>' +
          '<input id="authName" type="text" autocomplete="name" maxlength="30" placeholder="홍길동" required aria-required="true" />' +
          "</div>" +
          '<div class="field">' +
          '<label for="authPhone">휴대폰 번호 <span class="req">*</span></label>' +
          '<input id="authPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="010-0000-0000" />' +
          '<p class="field__err" data-err="authPhone" hidden></p>' +
          "</div>" +
          "</div>" +
          '<p class="field__hint">휴대폰 번호는 주문서에 자동으로 채워집니다. 같은 번호로는 한 번만 가입할 수 있습니다.</p>' +
          nickFieldHtml("auth", "", "사이트 위쪽과 마이페이지에 표시되는 이름입니다. 2~12자, 공백 없이.") +
          birthFieldHtml("auth", "")
        : "") +
      '<p class="auth__error" id="authError" role="alert" hidden></p>' +
      '<button class="btn btn--gold btn--block" type="submit" id="authSubmit"' + (demo ? " disabled" : "") + ">" +
      (isSignup ? "가입하기" : "로그인") +
      "</button>" +
      "</form>" +
      (demo
        ? ""
        : '<div class="auth__or"><span>또는</span></div>' +
          '<button class="btn btn--kakao-login btn--block" type="button" data-kakao-login>' +
          '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 3C7.03 3 3 6.2 3 10.14c0 2.53 1.68 4.75 4.21 6.02-.14.5-.53 1.86-.6 2.15-.1.4.16.4.34.29.14-.09 2.2-1.5 3.09-2.09.63.09 1.29.14 1.96.14 4.97 0 9-3.2 9-7.14S16.97 3 12 3z"/></svg>' +
          "카카오로 로그인</button>") +
      '<div class="auth__foot">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-auth-guest>비회원으로 주문하기</button>' +
      '<span class="auth__foot-note">' +
      (isSignup
        ? "아이디·비밀번호만으로 가입합니다. 이메일 주소는 받지 않습니다."
        : "비밀번호를 잊으면 사장님께 오픈톡으로 문의해 주세요.") +
      "</span>" +
      "</div>" +
      (isSignup
        ? '<p class="auth__legal">가입하면 <a href="terms.html" target="_blank" rel="noopener">이용약관</a> 및 ' +
          '<a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>에 동의한 것으로 봅니다.</p>'
        : "") +
      "</div>"
    );
  }

  function renderAuth() {
    var body = $("authBody");
    if (!body) return;
    nickCheck.auth = null;   /* 화면을 다시 그리면 중복확인 결과도 새로 */
    body.innerHTML = authPaneMarkup();
    var first = $("authId");
    if (first && !currentUser()) setTimeout(function () { try { first.focus(); } catch (e) {} }, 60);
    if (currentUser()) loadAuthPoints();
  }

  function openAuth(mode, opts) {
    opts = opts || {};
    if (currentUser()) {
      authMode = "login";
      authNotice = "";
      authNext = "";
      renderAuth();
      openEl($("authModal"));
      navOpen("auth");
      return;
    }
    authMode = mode === "signup" ? "signup" : "login";
    authNotice = opts.notice || "";
    authNext = opts.next || "";
    renderAuth();
    openEl($("authModal"));
    navOpen("auth");
  }

  function setAuthMode(mode) {
    authMode = mode === "signup" ? "signup" : "login";
    authNotice = "";
    renderAuth();
  }

  function setAuthError(msg) {
    var box = $("authError");
    if (!box) return;
    box.textContent = msg || "";
    box.hidden = !msg;
  }

  function setAuthBusy(on, label) {
    authBusy = !!on;
    var btn = $("authSubmit");
    if (!btn) return;
    btn.disabled = !!on;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = label || "처리 중…";
    } else if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
    }
  }

  function afterAuth(res, isSignup) {
    setAuthBusy(false);
    renderAccount();

    if (res && res.needsConfirm) {
      authMode = "login";
      authNotice = res.message;
      renderAuth();
      var box = $("authError");
      if (box) {
        box.textContent = res.message;
        box.hidden = false;
      }
      return;
    }

    var user = (res && res.user) || currentUser();
    navClose("auth");
    var welcome = (userLabel(user) || "회원") + "님 " + (isSignup ? "환영합니다!" : "로그인했습니다.");
    if (isSignup) {
      var bonus = signupBonusPoints();
      if (bonus > 0) welcome += " 가입 축하 " + bonus.toLocaleString("ko-KR") + "P가 적립됐어요.";
    }
    toast(welcome, "ok");

    if (authNext === "checkout") openCheckout();
    authNext = "";
  }

  function submitAuth(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (authBusy) return;
    var s = authSdk();
    if (!s) return;

    var loginRaw = ($("authId") ? $("authId").value : "").trim();
    var pw = $("authPassword") ? $("authPassword").value : "";
    var isSignup = authMode === "signup";
    var hasAt = loginRaw.indexOf("@") >= 0;

    setAuthError("");
    ["authId", "authPassword", "authPassword2", "authPhone", "authNickname", "authBirth"].forEach(function (k) { setFieldError(k, ""); });
    if (!loginRaw) {
      setAuthError("아이디를 입력해 주세요.");
      if ($("authId")) $("authId").focus();
      return;
    }
    if (isSignup) {
      if (hasAt) {
        setAuthError("아이디에는 @를 쓸 수 없습니다. 영문 소문자·숫자·_·- 4~20자로 입력해 주세요.");
        if ($("authId")) $("authId").focus();
        return;
      }
      if (!/^[a-z0-9_-]{4,20}$/.test(loginRaw.toLowerCase())) {
        setAuthError("아이디는 영문 소문자·숫자·_·- 4~20자로 입력해 주세요.");
        if ($("authId")) $("authId").focus();
        return;
      }
    } else if (hasAt) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(loginRaw)) {
        setAuthError("이메일 형식을 확인해 주세요.");
        return;
      }
    } else if (!/^[a-zA-Z0-9_-]{2,64}$/.test(loginRaw)) {
      setAuthError("아이디는 영문·숫자·_·- 2~64자로 입력해 주세요.");
      return;
    }
    if (!pw) { setAuthError("비밀번호를 입력해 주세요."); if ($("authPassword")) $("authPassword").focus(); return; }
    if (isSignup && pw.length < 6) {
      setAuthError("비밀번호는 6자 이상으로 입력해 주세요.");
      setFieldError("authPassword", "비밀번호는 6자 이상으로 입력해 주세요.");
      if ($("authPassword")) $("authPassword").focus();
      return;
    }
    if (isSignup) {
      var pw2 = $("authPassword2") ? $("authPassword2").value : "";
      if (!pw2) {
        setAuthError("비밀번호 확인 칸에 비밀번호를 한 번 더 입력해 주세요.");
        setFieldError("authPassword2", "비밀번호를 한 번 더 입력해 주세요.");
        if ($("authPassword2")) $("authPassword2").focus();
        return;
      }
      if (pw !== pw2) {
        setAuthError("비밀번호가 서로 다릅니다. 비밀번호와 비밀번호 확인을 다시 맞춰 주세요.");
        setFieldError("authPassword2", "비밀번호가 서로 다릅니다.");
        if ($("authPassword2")) $("authPassword2").focus();
        return;
      }
    }

    var name = $("authName") ? ($("authName").value || "").trim() : "";
    var phone = $("authPhone") ? digits($("authPhone").value) : "";

    if (isSignup) {
      if (!name) {
        setAuthError("이름을 입력해 주세요.");
        if ($("authName")) $("authName").focus();
        return;
      }
      if (!phone) {
        setAuthError("휴대폰 번호를 입력해 주세요.");
        if ($("authPhone")) $("authPhone").focus();
        return;
      }
      if (!/^01[016789][0-9]{7,8}$/.test(phone)) {
        setAuthError("휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)");
        if ($("authPhone")) $("authPhone").focus();
        return;
      }
      var nickname = nickValue("auth");
      var nickBad = nickProblem(nickname);
      if (nickBad) {
        setAuthError(nickBad);
        if ($("authNickname")) $("authNickname").focus();
        return;
      }
      if (!nickCheckPassed("auth", nickname)) {
        setAuthError("닉네임 중복확인을 먼저 해 주세요.");
        setNickHint("auth", "[중복확인]을 놓렀어요. 버튼을 누르면 바로 확인합니다.", "bad");
        if ($("authNickname")) $("authNickname").focus();
        return;
      }
      var birth = parseBirth6($("authBirth") ? $("authBirth").value : "");
      if (!birth.ok) {
        setAuthError(birth.msg);
        setFieldError("authBirth", birth.msg);
        if ($("authBirth")) $("authBirth").focus();
        return;
      }
    }

    setAuthBusy(true, isSignup ? "가입 중…" : "로그인 중…");

    /* 가입 전에 같은 번호가 있는지 확인 — DB 함수가 없으면 그냥 진행합니다. */
    var ready = isSignup && s.checkPhoneAvailable
      ? s.checkPhoneAvailable(phone)
      : Promise.resolve({ ok: true });

    ready
      .then(function (chk) {
        if (chk && chk.ok === false) {
          setAuthBusy(false);
          setAuthError("이미 가입된 휴대폰 번호입니다.");
          if ($("authPhone")) $("authPhone").focus();
          return null;
        }
        return isSignup
          ? s.signUpUser(loginRaw, pw, { name: name, phone: phone, nickname: nickValue("auth"), birthDate: birth.date })
          : s.signInUser(loginRaw, pw);
      })
      .then(function (res) {
        if (!res) return;
        afterAuth(res, isSignup);
      })
      .catch(function (err) {
        setAuthBusy(false);
        setAuthError((err && err.message) || (isSignup ? "가입하지 못했습니다." : "로그인하지 못했습니다."));
      });
  }

  function doLogoutUser() {
    var s = authSdk();
    if (!s) return;
    s.signOutUser().then(function () {
      renderAccount();
      navClose("auth");
      if ($("mypageModal") && !$("mypageModal").hidden) {
        mypageTab = "orders";
        renderMypage();
      }
      toast("로그아웃했습니다.", "ok");
    });
  }

  /* ============================================================
     카카오 로그인 · 프로필 완성 모달
     ============================================================ */
  function startKakaoLogin() {
    var s = authSdk();
    if (!s || !s.signInWithKakao) return;
    setAuthError("");
    var btn = document.querySelector("[data-kakao-login]");
    if (btn) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = "카카오로 이동 중…";
    }
    s.signInWithKakao()
      .then(function (res) {
        /* 성공하면 카카오 화면으로 이동합니다. */
        if (!(res && res.redirecting)) {
          if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label || "카카오로 로그인"; }
        }
      })
      .catch(function (err) {
        if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label || "카카오로 로그인"; }
        var msg = (err && err.message) || "카카오 로그인을 시작하지 못했습니다.";
        if (/provider.*not|unsupported|invalid/i.test(msg)) {
          msg = "카카오 로그인이 아직 준비 중입니다. 잠시 후 다시 시도해 주세요.";
        }
        setAuthError(msg);
      });
  }

  var profileSaving = false;
  var profileGate = false;   /* 강제 입력 중 — 닫기·배경클릭·Esc 로는 빠져나올 수 없습니다 */

  function profileIncomplete(p) {
    if (!p) return false;
    return !String(p.name || "").trim() || !digits(p.phone);
  }

  /* 카카오 등에서 넘어온 이름 후보 (없으면 빈 값) */
  function metaName(meta) {
    var m = meta || {};
    var candidates = [m.name, m.full_name, m.nickname, m.preferred_username, m.user_name];
    for (var i = 0; i < candidates.length; i++) {
      var v = String(candidates[i] == null ? "" : candidates[i]).trim();
      if (v) return v;
    }
    return "";
  }

  function profileError(msg) {
    var box = $("profileError");
    if (!box) return;
    box.textContent = msg || "";
    box.hidden = !msg;
  }

  function profileBusy(on) {
    var btn = $("profileSave");
    if (!btn) return;
    btn.disabled = !!on;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = "저장 중…";
    } else if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
    }
  }

  function openProfileCompletion(force, p) {
    var s = authSdk();
    var user = currentUser();
    if (!s || !user) return;
    var meta = user.user_metadata || {};
    var name = metaName(meta) || String((p && p.name) || "").trim();
    var phone = digits(meta.phone) || digits(p && p.phone);
    var nick = (s && s.nickname ? s.nickname(user) : "") || String((p && p.nickname) || "").trim();
    /* 이미 저장된 닉네임을 그대로 보여 주면 다시 중복확인을 받지 않습니다. */
    nickCheck.profile = nick ? { value: nick, ok: true, checked: true } : null;

    profileGate = force !== false;   /* 기본값: 강제 모드 */

    $("profileBody").innerHTML =
      '<div class="auth">' +
      '<p class="auth__eyebrow">PROFILE</p>' +
      '<h2 class="auth__title" id="profileTitle">가입 정보 입력</h2>' +
      '<p class="auth__lede">' +
      (profileGate
        ? '쇼핑몰을 이용하려면 <b>이름</b>·<b>닉네임</b>·<b>휴대폰 번호</b>를 꼭 입력해야 합니다.\n입력하지 않고는 주문·마이페이지를 쓸 수 없습니다.'
        : '쇼핑몰 이용에 필요한 <b>이름</b>·<b>닉네임</b>·<b>휴대폰 번호</b>를 한 번만 등록해 주세요.') +
      '\n등록한 번호는 주문서에 자동으로 채워지고, 이후에는 직접 바꿀 수 없습니다 (번호 변경은 오픈톡으로 문의해 주세요).</p>' +
      '<form id="profileForm" class="auth__form" novalidate>' +
      '<div class="field">' +
      '<label for="profileName">이름 <span class="req">*</span></label>' +
      '<input id="profileName" type="text" autocomplete="name" maxlength="30" placeholder="홍길동" value="' + esc(name) + '" />' +
      '<p class="field__err" id="profileNameErr" hidden></p>' +
      "</div>" +
      '<div class="field">' +
      '<label for="profilePhone">휴대폰 번호 <span class="req">*</span></label>' +
      '<input id="profilePhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="010-0000-0000" value="' + esc(phoneText(phone)) + '" />' +
      '<p class="field__err" id="profilePhoneErr" hidden></p>' +
      "</div>" +
      nickFieldHtml("profile", nick, "쇼핑몰에 표시할 이름입니다. 2~12자, 공백 없이.") +
      birthFieldHtml("profile", String(meta.birth_date || (p && p.birth_date) || "")) +
      '<p class="auth__error" id="profileError" role="alert" hidden></p>' +
      '<button class="btn btn--gold btn--block" type="submit" id="profileSave">가입 완료</button>' +
      '<button class="btn btn--text btn--block" type="button" data-auth-logout>다른 계정으로 로그인</button>' +
      "</form>" +
      "</div>";

    /* 강제 모드에서는 닫기(X) 단추를 숨깁니다. */
    var closeBtn = document.querySelector('#profileModal .modal__close');
    if (closeBtn) closeBtn.style.display = profileGate ? "none" : "";

    openEl($("profileModal"));
    var first = $(name ? "profilePhone" : "profileName");
    if (first) setTimeout(function () { try { first.focus(); } catch (e) {} }, 80);
  }

  function closeProfileCompletion() {
    if (profileGate) {
      toast("이름·닉네임·휴대폰 번호를 입력해야 계속할 수 있습니다.", "warn");
      return;
    }
    var closeBtn = document.querySelector('#profileModal .modal__close');
    if (closeBtn) closeBtn.style.display = "";
    closeEl($("profileModal"));
  }

  function submitProfileCompletion() {
    var s = authSdk();
    var user = currentUser();
    if (!s || !user || profileSaving) return;
    var name = (($("profileName") || {}).value || "").trim();
    var phone = digits(($("profilePhone") || {}).value || "");
    var phoneErr = $("profilePhoneErr");
    if (phoneErr) { phoneErr.textContent = ""; phoneErr.hidden = true; }
    setFieldError("profileBirth", "");
    profileError("");

    if (!name) {
      var nameErr = $("profileNameErr");
      if (nameErr) { nameErr.textContent = "이름을 입력해 주세요."; nameErr.hidden = false; }
      profileError("이름을 입력해 주세요.");
      if ($("profileName")) $("profileName").focus();
      return;
    }
    if (!phone || !/^01[016789][0-9]{7,8}$/.test(phone)) {
      if (phoneErr) {
        phoneErr.textContent = "휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)";
        phoneErr.hidden = false;
      }
      if ($("profilePhone")) $("profilePhone").focus();
      return;
    }

    var nick = nickValue("profile");
    var nickBad = nickProblem(nick);
    if (nickBad) {
      profileError(nickBad);
      setNickHint("profile", nickBad, "bad");
      if ($("profileNickname")) $("profileNickname").focus();
      return;
    }
    if (!nickCheckPassed("profile", nick)) {
      profileError("닉네임 중복확인을 먼저 해 주세요.");
      setNickHint("profile", "[중복확인]을 놓렀어요. 버튼을 누르면 바로 확인합니다.", "bad");
      if ($("profileNickname")) $("profileNickname").focus();
      return;
    }
    var pBirth = parseBirth6($("profileBirth") ? $("profileBirth").value : "");
    if (!pBirth.ok) {
      profileError(pBirth.msg);
      setFieldError("profileBirth", pBirth.msg);
      if ($("profileBirth")) $("profileBirth").focus();
      return;
    }

    profileBusy(true);
    var ready = s.checkPhoneAvailable ? s.checkPhoneAvailable(phone) : Promise.resolve({ ok: true });
    ready
      .then(function (chk) {
        if (chk && chk.ok === false) {
          profileBusy(false);
          if (phoneErr) {
            phoneErr.textContent = "이미 가입된 휴대폰 번호입니다.";
            phoneErr.hidden = false;
          }
          if ($("profilePhone")) $("profilePhone").focus();
          return null;
        }
        return s.saveMyProfile(name, phone, nick, pBirth.date);
      })
      .then(function (res) {
        if (!res) return;
        profileBusy(false);
        profileGate = false;
        var closeBtn = document.querySelector('#profileModal .modal__close');
        if (closeBtn) closeBtn.style.display = "";
        closeEl($("profileModal"));
        renderAccount();
        paintAccountName();
        toast("가입 정보를 등록했습니다. 쇼핑을 시작해 보세요!", "ok");
        /* 헤더·마이페이지 이름/번호를 즉시 새 값으로 */
        if (authSdk() && authSdk().myProfile) authSdk().myProfile(true).catch(function () {});
        if (!$("mypageModal").hidden) renderMypage();
        if (authNext === "checkout") { openCheckout(); authNext = ""; }
      })
      .catch(function (err) {
        profileBusy(false);
        profileError((err && err.message) || "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
      });
  }

  /* 로그인 직후: 이름·번호가 비었으면 프로필 입력을 강제로 엽니다.
     차단된 카카오 계정이면 즉시 로그아웃 + 안내합니다. */
  function checkProfileCompletion() {
    var s = authSdk();
    var user = currentUser();
    if (!s || !user || !s.myProfile) return Promise.resolve();
    if (s.isAdminUser && s.isAdminUser(user)) return Promise.resolve();
    return s.myProfile(true)
      .then(function (p) {
        var now = currentUser();
        if (!now) return;
        if (p && p.blocked) {
          profileGate = false;
          s.signOutUser().then(function () {
            renderAccount();
            var el = $("profileModal");
            if (el) el.hidden = true;
            toast(p.block_reason || "이용이 제한된 카카오 계정입니다. 오픈톡으로 문의해 주세요.", "warn");
          });
          return;
        }

        /* DB 프로필이 없으면(패치 전·오류) 카카오 메타데이터로 판단합니다. */
        var meta = now.user_metadata || {};
        var need = p
          ? profileIncomplete(p)
          : (!metaName(meta) || !digits(meta.phone));

        if (need) {
          var el2 = $("profileModal");
          if (!el2 || el2.hidden) openProfileCompletion(true, p);
          else profileGate = true;
        } else {
          profileGate = false;
          var el3 = $("profileModal");
          if (el3 && !el3.hidden) {
            var closeBtn = document.querySelector('#profileModal .modal__close');
            if (closeBtn) closeBtn.style.display = "";
            closeEl(el3);
          }
        }
        /* 프로필(닉네임 포함)을 읽은 뒤 헤더·마이페이지 제목을 다시 맞춥니다. */
        renderAccount();
        paintAccountName();
      })
      .catch(function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 프로필 확인 실패:", err);
      });
  }

  /* ============================================================
     마이페이지 — 주문내역 · 적립금 · 내 정보 / 비회원 주문 조회
     ============================================================ */
  var mypageTab = "orders";
  var mpLookupMode = "no";
  var mpLastQuery = null;
  var mpSaveBusy = false;
  var mpOrders = null;
  var mpOrderFilter = "all";

  /* 탭 순서: 주문내역 → 적립금 → 내 정보 (기본은 맨 앞 탭인 주문내역) */
  function mypageTabsMarkup(active) {
    var tabs = [
      { k: "orders", label: "주문내역" },
      { k: "points", label: "적립금" },
      { k: "info", label: "내 정보" }
    ];
    return (
      '<div class="mypage__tabs" role="tablist" aria-label="마이페이지 메뉴">' +
      tabs.map(function (t) {
        return '<button class="mypage__tab" type="button" role="tab" data-mypage-tab="' + t.k + '" aria-selected="' +
          (active === t.k ? "true" : "false") + '">' + t.label + "</button>";
      }).join("") +
      "</div>"
    );
  }

  function mypageInfoMarkup(user) {
    var meta = (user && user.user_metadata) || {};
    var loginId = memberId(user);
    var mail = String((user && user.email) || "");
    /* 아이디 계정 → 아이디, 이메일 계정 → 이메일, 카카오 계정 → 안내 문구 */
    var id = loginId || mail;
    var idLabel = loginId ? "아이디" : (mail ? "이메일" : "로그인 계정");
    var idHint = loginId
      ? "아이디는 바꿀 수 없습니다."
      : (mail
          ? "가입한 이메일이 표시됩니다. 바꿀 수 없습니다."
          : "카카오 계정으로 로그인했습니다. 이메일 제공에 동의하지 않아 이메일은 표시되지 않습니다.");
    var name = metaName(meta);
    var phone = digits(meta.phone);
    var nick = myNickname(user);
    nickCheck.mypage = nick ? { value: nick, ok: true, checked: true } : null;
    var pwBlock = hasEmailLogin(user)
      ? '<div class="mypage__grid">' +
        '<div class="field">' +
        '<label for="mpPw">새 비밀번호 <span class="opt">선택</span></label>' +
        '<input id="mpPw" type="password" autocomplete="new-password" maxlength="72" placeholder="바꿀 때만 입력" />' +
        '<p class="field__err" data-err="mpPw" hidden></p>' +
        "</div>" +
        '<div class="field">' +
        '<label for="mpPw2">새 비밀번호 확인</label>' +
        '<input id="mpPw2" type="password" autocomplete="new-password" maxlength="72" placeholder="한 번 더 입력" />' +
        '<p class="field__err" data-err="mpPw2" hidden></p>' +
        "</div>" +
        "</div>"
      : '<p class="mypage__hint">카카오 계정은 비밀번호가 없습니다. 비밀번호는 카카오에서 관리합니다.</p>';
    return (
      '<form id="mypageForm" class="mypage__form" novalidate>' +
      '<div class="field">' +
      '<label for="mpId">' + idLabel + '</label>' +
      '<input id="mpId" type="text" value="' + esc(id || "카카오 로그인 계정") + '" readonly aria-readonly="true" class="is-locked" />' +
      '<p class="field__hint">' + idHint + "</p>" +
      "</div>" +
      '<div class="field">' +
      '<label for="mpName">이름 <span class="req">*</span></label>' +
      '<input id="mpName" type="text" autocomplete="name" maxlength="30" value="' + esc(name) + '" placeholder="홍길동"' +
      (name ? ' readonly aria-readonly="true" class="is-locked"' : "") + " />" +
      (name
        ? '<p class="field__hint">이름 변경은 <b>오픈톡으로 문의</b>해 주세요. (직접 바꿀 수 없습니다)</p>'
        : '<p class="field__hint">주문서와 입금자명에 쓰이는 이름입니다. 한 번 등록하면 직접 바꿀 수 없습니다.</p>') +
      '<p class="field__err" data-err="mpName" hidden></p>' +
      "</div>" +
      nickFieldHtml("mypage", nick, "사이트 위쪽과 마이페이지에 표시되는 이름입니다. 바꾸면 [중복확인]을 해 주세요.") +
      '<div class="field">' +
      '<label for="mpPhone">휴대폰 번호 <span class="req">*</span></label>' +
      '<input id="mpPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" value="' + esc(phoneText(phone)) + '" placeholder="010-0000-0000"' +
      (phone ? ' readonly aria-readonly="true" class="is-locked"' : "") + " />" +
      (phone
        ? '<p class="field__hint">번호 변경은 <b>오픈톡으로 문의</b>해 주세요. (직접 바꿀 수 없습니다)</p>'
        : '<p class="field__hint">주문서 연락처로 자동 입력됩니다. 같은 번호로는 한 번만 가입할 수 있습니다.</p>') +
      '<p class="field__err" data-err="mpPhone" hidden></p>' +
      "</div>" +
      pwBlock +
      '<p class="auth__error" id="mypageError" role="alert" hidden></p>' +
      '<button class="btn btn--gold btn--block" type="submit" id="mypageSave">저장</button>' +
      '<p class="mypage__hint">저장하면 사이트 위쪽과 마이페이지의 닉네임이 바로 바뀝니다.</p>' +
      "</form>"
    );
  }

  function mypageOrdersMarkup() {
    return (
      '<div class="chips mypage__order-filters" id="mypageOrderFilters" role="group" aria-label="주문내역 필터"></div>' +
      '<div class="mypage__orders" id="mypageOrders"><p class="lookup__loading">불러오는 중…</p></div>'
    );
  }

  function mypagePointsMarkup() {
    return (
      '<div class="mypage__points">' +
      '<div class="mypage__balance">' +
      "<span>보유 적립금</span>" +
      '<strong id="mypagePointsBalance">…P</strong>' +
      '<p id="mypagePointsRate">적립금을 불러오는 중…</p>' +
      '<p class="mypage__event-hint" id="mypagePointsEvent" hidden></p>' +
      "</div>" +
      '<ul class="auth__points-list mypage__points-list" id="mypagePointsList"><li class="pt-row pt-row--empty">불러오는 중…</li></ul>' +
      "</div>"
    );
  }

  function mypageGuestMarkup() {
    var no = mpLookupMode === "no";
    return (
      '<div class="mypage">' +
      '<p class="mypage__eyebrow">LOGIN</p>' +
      '<h2 class="mypage__title" id="mypageTitle">로그인</h2>' +
      '<p class="mypage__lede">로그인하시면 내 정보 · 주문내역 · 적립금을 한곳에서 관리할 수 있어요.</p>' +
      '<button class="btn btn--gold btn--block mypage__login" type="button" data-auth-open="login">로그인 / 회원가입</button>' +
      '<div class="mypage__sep"><span>비회원 주문 조회</span></div>' +
      '<p class="mypage__note">주문번호 또는 주문자명 + 연락처로 주문 상태를 확인할 수 있어요.</p>' +
      '<div class="lookup__tabs" role="group" aria-label="조회 방법">' +
      '<button class="lookup__tab" type="button" data-mp-mode="no" aria-pressed="' + (no ? "true" : "false") + '">주문번호로 조회</button>' +
      '<button class="lookup__tab" type="button" data-mp-mode="info" aria-pressed="' + (no ? "false" : "true") + '">연락처 + 주문자명</button>' +
      "</div>" +
      '<form id="mpLookupForm" class="lookup__form" novalidate>' +
      '<div class="lookup__panes">' +
      '<div class="lookup__pane" data-mp-pane="no"' + (no ? "" : " hidden") + ">" +
      '<div class="field">' +
      '<label for="mpLookupNo">주문번호</label>' +
      '<input id="mpLookupNo" type="text" autocomplete="off" placeholder="APO-20261116-ABCD" maxlength="24" />' +
      "</div>" +
      "</div>" +
      '<div class="lookup__pane" data-mp-pane="info"' + (no ? " hidden" : "") + ">" +
      '<div class="lookup__grid">' +
      '<div class="field">' +
      '<label for="mpLookupName">주문자명</label>' +
      '<input id="mpLookupName" type="text" autocomplete="name" maxlength="30" placeholder="홍길동" />' +
      "</div>" +
      '<div class="field">' +
      '<label for="mpLookupPhone">연락처</label>' +
      '<input id="mpLookupPhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="13" placeholder="010-0000-0000" />' +
      "</div>" +
      "</div>" +
      "</div>" +
      "</div>" +
      '<button class="btn btn--ghost btn--block" type="submit" id="mpLookupSubmit">조회하기</button>' +
      "</form>" +
      '<div class="lookup__results" id="mpLookupResults" aria-live="polite"></div>' +
      "</div>"
    );
  }

  function renderMypage() {
    var body = $("mypageBody");
    if (!body) return;
    var user = currentUser();
    var head = $("mypagePageTitle");
    if (head) head.textContent = user ? userLabel(user) + "님" : "로그인";

    if (!user) {
      body.innerHTML = mypageGuestMarkup();
      return;
    }

    var meta = user.user_metadata || {};
    var sub = [userContact(user)];
    if (meta.phone) sub.push("연락처 " + phoneText(meta.phone));

    body.innerHTML =
      '<div class="mypage">' +
      '<div class="mypage__head">' +
      '<div class="mypage__head-main">' +
      '<p class="mypage__eyebrow">MY PAGE</p>' +
      '<h2 class="mypage__title" id="mypageTitle">' + esc(userLabel(user)) + "님</h2>" +
      '<p class="mypage__lede">' + esc(sub.filter(Boolean).join(" · ")) + "</p>" +
      "</div>" +
      '<button class="mypage__logout" type="button" data-mypage-logout aria-label="로그아웃">' +
      '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h9"/></svg>' +
      "<span>로그아웃</span>" +
      "</button>" +
      "</div>" +
      mypageTabsMarkup(mypageTab) +
      '<div class="mypage__panel" data-mypage-pane="info"' + (mypageTab === "info" ? "" : " hidden") + ">" +
      mypageInfoMarkup(user) +
      "</div>" +
      '<div class="mypage__panel" data-mypage-pane="orders"' + (mypageTab === "orders" ? "" : " hidden") + ">" +
      mypageOrdersMarkup() +
      "</div>" +
      '<div class="mypage__panel" data-mypage-pane="points"' + (mypageTab === "points" ? "" : " hidden") + ">" +
      mypagePointsMarkup() +
      "</div>" +
      "</div>";

    applyMypageTab();
  }

  /* 탭 표시만 바꿉니다 (입력 중인 값이 지워지지 않도록 다시 그리지 않음) */
  function applyMypageTab() {
    var tabs = document.querySelectorAll("#mypageBody [data-mypage-tab]");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute("aria-selected", tabs[i].getAttribute("data-mypage-tab") === mypageTab ? "true" : "false");
    }
    var panes = document.querySelectorAll("#mypageBody [data-mypage-pane]");
    for (var j = 0; j < panes.length; j++) {
      panes[j].hidden = panes[j].getAttribute("data-mypage-pane") !== mypageTab;
    }
    if (mypageTab === "orders") loadMypageOrders();
    if (mypageTab === "points") loadMypagePoints();
  }

  function mypageTabKey(tab) {
    /* 마이페이지 기본 탭은 맨 앞 탭인 주문내역입니다. ("points"·"info" 는 지정해서 열 때만) */
    return tab === "points" || tab === "info" ? tab : "orders";
  }

  function setMypageTab(tab) {
    mypageTab = mypageTabKey(tab);
    applyMypageTab();
  }

  function openMypage(tab) {
    var el = $("mypageModal");
    var wasHidden = el && el.hidden;
    mypageTab = mypageTabKey(tab);
    mpLookupMode = "no";
    mpLastQuery = null;
    mpOrders = null;
    mpOrderFilter = "all";
    renderMypage();
    openEl(el);
    if (wasHidden) {
      var mb = $("mypageBody");
      if (mb) mb.scrollTop = 0;
    }
    startTicker();
    if (wasHidden) navOpen("mypage");
    /* 뒤로가기로 돌아올 때 같은 탭이 다시 열리도록 지금 탭을 기록합니다. */
    if (window.APONav) APONav.relabel("mypage", { tab: mypageTab });
    /* 비로그인: 자동 포커스를 잡지 않습니다 (모바일 키보드가 저절로 올라오지 않게). */
  }

  function loadMypageOrders() {
    var box = $("mypageOrders");
    var s = store();
    if (!box || !s || !currentUser()) return;
    box.innerHTML = '<p class="lookup__loading">불러오는 중…</p>';
    s.myOrders()
      .then(function (list) {
        if (!$("mypageOrders")) return;
        mpOrders = list || [];
        renderMypageOrders();
      })
      .catch(function (err) {
        if (!$("mypageOrders")) return;
        box.innerHTML = '<p class="lookup__hint">' +
          esc((err && err.message) || "주문 내역을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.") + "</p>";
      });
  }

  /* 배송 관련 주문 — 배송준비중 · 배송완료 */
  function isShippingOrder(o) {
    return !!o && (o.status === "preparing" || o.status === "shipped");
  }

  /* 주문내역 필터 칩 — 전체 · 배송목록(배송준비중 · 배송완료) + 건수 */
  function renderMypageOrderFilters() {
    var box = $("mypageOrderFilters");
    if (!box) return;
    var list = mpOrders || [];
    var shipping = list.filter(isShippingOrder).length;
    var chips = [
      { k: "all", label: "전체", n: list.length },
      { k: "shipping", label: "배송목록", n: shipping }
    ];
    box.innerHTML = chips.map(function (c) {
      return '<button class="chip" type="button" data-order-filter="' + c.k + '" aria-pressed="' +
        (mpOrderFilter === c.k ? "true" : "false") + '">' + c.label +
        '<span class="chip__n">' + c.n + "</span></button>";
    }).join("");
  }

  function renderMypageOrders() {
    var box = $("mypageOrders");
    if (!box) return;
    renderMypageOrderFilters();

    var all = mpOrders || [];
    var list = mpOrderFilter === "shipping" ? all.filter(isShippingOrder) : all;

    if (!list.length) {
      box.innerHTML =
        '<div class="lookup__empty">' +
        "<p>" + (all.length ? "배송 관련 주문이 없습니다." : "아직 주문 내역이 없습니다.") + "</p>" +
        '<p class="lookup__empty-desc">' +
        (all.length
          ? "배송준비중·배송완료 주문이 생기면 이곳에 표시됩니다."
          : "이 계정으로 주문하면 이곳에 바로 표시됩니다. 다른 이름·연락처로 주문했다면 비회원 주문 조회를 이용해 주세요.") +
        "</p>" +
        (all.length ? "" : '<button class="btn btn--ghost btn--sm" type="button" data-close-mypage>상품 보러 가기</button>') +
        "</div>";
      return;
    }

    box.innerHTML =
      '<p class="lookup__count">' + list.length + "건의 주문을 찾았습니다.</p>" +
      list.map(orderCard).join("");
  }

  /* 이벤트 적립금 안내 — 오늘 24:00에 소멸하는 금액·구독 인증(무기한)·1개당 한도(총 수량 × 5,000P)와 우선 차감 순서를 알려 줍니다. */
  function eventHintText(data) {
    if (!data) return "";
    var total = Number(data.event_points) || 0;
    if (total <= 0) return "";
    var exp = Number(data.event_expiring_points) || 0;
    var forever = Number(data.event_nonexpiring_points) || 0;
    var unitCap = Number(data.event_unit_cap != null ? data.event_unit_cap : data.event_order_cap) || 0;
    var parts = [];
    if (exp > 0) parts.push("창파나이트·채팅 이벤트·채팅 게이지 적립금 " + pts(exp) + "는 오늘 24:00(다음날 00:00)에 소멸됩니다.");
    if (forever > 0) parts.push("구독 인증 적립금 " + pts(forever) + "는 소멸되지 않습니다.");
    if (unitCap > 0) parts.push("이벤트 적립금은 상품 1개(1구)당 최대 " + pts(unitCap) + "(총 수량 × " + pts(unitCap) + " — 2개면 " + pts(unitCap * 2) + ")까지 사용할 수 있고, 소멸 예정 → 구독 인증 → 일반 적립금 순서로 차감됩니다.");
    return parts.join(" ");
  }

  function fillEventHint(el, data) {
    if (!el) return;
    var text = eventHintText(data);
    el.textContent = text;
    el.hidden = !text;
  }

  function fillMypagePoints(data) {
    var bal = $("mypagePointsBalance");
    if (!bal) return;
    bal.innerHTML = ptsHtml(data.balance);
    var rateEl = $("mypagePointsRate");
    if (rateEl) rateEl.textContent = earnHint(data.rate);
    fillEventHint($("mypagePointsEvent"), data);
    var list = $("mypagePointsList");
    if (list) list.innerHTML = pointsRowsHtml(data.transactions, 30);
  }

  function loadMypagePoints() {
    var s = store();
    if (!s || !currentUser() || !$("mypagePointsBalance")) return;
    var ready = s.pointsReady ? s.pointsReady() : false;
    var rateEl = $("mypagePointsRate");
    var list = $("mypagePointsList");

    if (!ready) {
      $("mypagePointsBalance").innerHTML = ptsHtml(0);
      if (rateEl) {
        rateEl.textContent = "적립금 기능이 아직 준비되지 않았습니다. DB 업그레이드(supabase-upgrade-v3.sql) 후에 표시됩니다.";
      }
      if (list) list.innerHTML = '<li class="pt-row pt-row--empty">적립금 내역이 없습니다.</li>';
      return;
    }

    var cached = s.cachedPoints ? s.cachedPoints() : null;
    if (cached) fillMypagePoints(cached);

    s.myPoints()
      .then(fillMypagePoints)
      .catch(function (err) {
        if (!$("mypagePointsBalance")) return;
        $("mypagePointsBalance").textContent = "-";
        if (rateEl) {
          rateEl.textContent = (err && err.code === "NEED_UPGRADE")
            ? "적립금은 DB 업그레이드(supabase-upgrade-v3.sql) 후에 사용할 수 있습니다."
            : "적립금을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        }
      });
  }

  /* 비회원 주문 조회 (마이페이지 안) */
  function setMpLookupMode(mode) {
    mpLookupMode = mode === "info" ? "info" : "no";
    var tabs = document.querySelectorAll("#mypageBody [data-mp-mode]");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute("aria-pressed", tabs[i].getAttribute("data-mp-mode") === mpLookupMode ? "true" : "false");
    }
    var panes = document.querySelectorAll("#mypageBody [data-mp-pane]");
    for (var j = 0; j < panes.length; j++) {
      panes[j].hidden = panes[j].getAttribute("data-mp-pane") !== mpLookupMode;
    }
    var focusEl = mpLookupMode === "no" ? $("mpLookupNo") : $("mpLookupName");
    if (focusEl) focusEl.focus();
  }

  function runMypageLookup() {
    var s = store();
    var results = $("mpLookupResults");
    if (!s || !results) return;

    var query = { orderNo: "", name: "", phone: "" };
    if (mpLookupMode === "no") {
      query.orderNo = (($("mpLookupNo") || {}).value || "").trim();
      if (!query.orderNo) {
        results.innerHTML = '<p class="lookup__hint">주문번호를 입력해 주세요.</p>';
        if ($("mpLookupNo")) $("mpLookupNo").focus();
        return;
      }
    } else {
      query.name = (($("mpLookupName") || {}).value || "").trim();
      query.phone = digits(($("mpLookupPhone") || {}).value || "");
      if (!query.name || query.phone.length < 9) {
        results.innerHTML = '<p class="lookup__hint">주문자명과 연락처를 정확히 입력해 주세요.</p>';
        return;
      }
    }

    mpLastQuery = { mode: mpLookupMode, query: query };
    results.innerHTML = '<p class="lookup__loading">조회 중…</p>';

    s.lookupOrders(query)
      .then(function (list) {
        if (!$("mpLookupResults")) return;
        if (!list || !list.length) {
          results.innerHTML =
            '<div class="lookup__empty">' +
            "<p>해당 주문을 찾을 수 없습니다.</p>" +
            '<p class="lookup__empty-desc">주문번호와 연락처를 다시 확인해 주세요. 찾기 어려우면 오픈톡으로 문의해 주세요.</p>' +
            '<button class="btn btn--kakao btn--sm" type="button" data-inquire>오픈톡 문의</button>' +
            "</div>";
          return;
        }
        results.innerHTML =
          '<p class="lookup__count">' + list.length + "건의 주문을 찾았습니다.</p>" +
          list.map(orderCard).join("");
      })
      .catch(function (err) {
        if (!$("mpLookupResults")) return;
        results.innerHTML = '<p class="lookup__hint">' +
          esc((err && err.message) || "조회에 실패했습니다. 잠시 후 다시 시도해 주세요.") + "</p>";
      });
  }

  /* 주문 취소 뒤 화면 갱신 */
  function refreshMypage() {
    var modal = $("mypageModal");
    if (!modal || modal.hidden) return;
    if (currentUser()) {
      if (mypageTab === "orders") loadMypageOrders();
      return;
    }
    if (mpLastQuery) runMypageLookup();
  }

  function setMpFieldError(name, msg) {
    var el = document.querySelector('#mypageBody [data-err="' + name + '"]');
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function setMpBusy(on) {
    mpSaveBusy = !!on;
    var btn = $("mypageSave");
    if (!btn) return;
    btn.disabled = !!on;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = "저장 중…";
    } else if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
    }
  }

  function saveMypageProfile(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (mpSaveBusy) return;
    var s = store();
    var user = currentUser();
    if (!s || !user) return;

    var meta = user.user_metadata || {};
    var oldName = metaName(meta);
    var oldPhone = digits(meta.phone);
    /* 번호가 이미 등록된 회원은 번호를 바꿀 수 없습니다 (readonly — 서버도 막습니다). */
    var phoneLocked = !!oldPhone;

    var name = (($("mpName") || {}).value || "").trim();
    var phone = phoneLocked ? oldPhone : digits(($("mpPhone") || {}).value || "");
    var savedNick = myNickname(user);
    var nick = nickValue("mypage");
    var pw = ($("mpPw") || {}).value || "";
    var pw2 = ($("mpPw2") || {}).value || "";

    ["mpName", "mpPhone", "mpNickname", "mpPw", "mpPw2"].forEach(function (k) { setMpFieldError(k, ""); });
    var box = $("mypageError");
    if (box) { box.textContent = ""; box.hidden = true; }

    var bad = null;
    if (!name) { setMpFieldError("mpName", "이름을 입력해 주세요."); bad = bad || "mpName"; }
    var nickBadMsg = nickProblem(nick);
    if (nickBadMsg) { setMpFieldError("mpNickname", nickBadMsg); bad = bad || "mpNickname"; }
    else if (nick !== savedNick && !nickCheckPassed("mypage", nick)) {
      setMpFieldError("mpNickname", "닉네임 중복확인을 먼저 해 주세요.");
      setNickHint("mypage", "바꿀 닉네임은 [중복확인]을 먼저 해 주세요.", "bad");
      bad = bad || "mpNickname";
    }
    if (!phone) { setMpFieldError("mpPhone", "휴대폰 번호를 입력해 주세요."); bad = bad || "mpPhone"; }
    else if (!/^01[016789][0-9]{7,8}$/.test(phone)) {
      setMpFieldError("mpPhone", "휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)");
      bad = bad || "mpPhone";
    }
    if (pw) {
      if (pw.length < 6) { setMpFieldError("mpPw", "비밀번호는 6자 이상으로 입력해 주세요."); bad = bad || "mpPw"; }
      else if (pw !== pw2) { setMpFieldError("mpPw2", "새 비밀번호가 서로 다릅니다."); bad = bad || "mpPw2"; }
    } else if (pw2) {
      setMpFieldError("mpPw2", "바꿀 비밀번호를 위 칸에 먼저 입력해 주세요.");
      bad = bad || "mpPw2";
    }
    if (bad) {
      var first = $(bad);
      if (first) first.focus();
      return;
    }

    var phoneChanged = phone !== oldPhone && !phoneLocked;
    if (!phoneChanged && name === oldName && !pw && nick === savedNick) {
      toast("바뀐 내용이 없습니다.", "info");
      return;
    }

    setMpBusy(true);

    /* 최초 1회 번호 등록일 때만 중복 가입 확인 */
    var check = phoneChanged && s.checkPhoneAvailable
      ? s.checkPhoneAvailable(phone)
      : Promise.resolve({ ok: true });

    check
      .then(function (chk) {
        if (chk && chk.ok === false) {
          setMpBusy(false);
          setMpFieldError("mpPhone", "이미 가입된 휴대폰 번호입니다.");
          if ($("mpPhone")) $("mpPhone").focus();
          return null;
        }
        /* 번호를 처음 등록하는 회원(카카오 등)은 saveMyProfile 로 프로필에 저장합니다. */
        var saving = (!phoneLocked && phone && phoneChanged)
          ? s.saveMyProfile(name, phone, nick).then(function () {
              return pw ? s.updateProfile({ password: pw }) : null;
            })
          : s.updateProfile({ name: name, password: pw, nickname: nick !== savedNick ? nick : undefined });
        return saving.then(function () {
          setMpBusy(false);
          renderAccount();
          if ($("mpPw")) $("mpPw").value = "";
          if ($("mpPw2")) $("mpPw2").value = "";
          var now = currentUser();
          var nowMeta = (now && now.user_metadata) || {};
          if ($("mpName")) $("mpName").value = String(nowMeta.name || name);
          if ($("mpPhone")) $("mpPhone").value = phoneText(digits(nowMeta.phone) || phone);
          /* 닉네임도 새 값으로 (중복확인 통과 기록 유지) */
          var nowNick = myNickname(now);
          if ($("mpNickname")) $("mpNickname").value = nowNick;
          nickCheck.mypage = nowNick ? { value: nowNick, ok: true, checked: true } : null;
          if (nowNick && nowNick !== savedNick) setNickHint("mypage", "닉네임을 \"" + nowNick + "\"(으)로 바꿨습니다.", "ok");
          /* 모달 제목·안내줄도 새 값으로 */
          if ($("mypageTitle") && now) $("mypageTitle").textContent = userLabel(now) + "님";
          if ($("mypagePageTitle") && now) $("mypagePageTitle").textContent = userLabel(now) + "님";
          var lede = document.querySelector("#mypageBody .mypage__lede");
          if (lede && now) {
            var parts = [userContact(now)];
            if (nowMeta.phone) parts.push("연락처 " + phoneText(nowMeta.phone));
            lede.textContent = parts.filter(Boolean).join(" · ");
          }
          toast(pw ? "개인정보와 비밀번호를 바꿨습니다." : "개인정보를 저장했습니다.", "ok");
        });
      })
      .catch(function (err) {
        setMpBusy(false);
        var errBox = $("mypageError");
        if (errBox) {
          errBox.textContent = (err && err.message) || "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
          errBox.hidden = false;
        }
      });
  }

  /* ── 이벤트 연결 ──────────────────────────────────────── */
  /* 요소가 없어도(null) 오류 없이 넘어가는 안전한 연결 */
  function on(el, ev, fn) {
    if (!el || !el.addEventListener) return false;
    el.addEventListener(ev, fn);
    return true;
  }

  function setLookupMode(mode) {
    lookupMode = mode;
    var tabs = document.querySelectorAll("[data-lookup-mode]");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute("aria-pressed", tabs[i].getAttribute("data-lookup-mode") === mode ? "true" : "false");
    }
    var panes = document.querySelectorAll(".lookup__pane");
    for (var j = 0; j < panes.length; j++) {
      panes[j].hidden = panes[j].getAttribute("data-pane") !== mode;
    }
    var form = $("lookupForm");
    if (form) form.hidden = mode === "me";
    if (mode === "me") {
      runLookup();
      return;
    }
    var focusEl = mode === "no" ? $("lookupNo") : $("lookupName");
    if (focusEl) focusEl.focus();
  }

  function wire() {
    /* 결제창에서 뒤로가기(bfcache 복귀)로 돌아온 경우 — 남아 있는 카드 주문을 바로 정리합니다. */
    window.addEventListener("pageshow", function (e) {
      if (!e || !e.persisted) return;
      var paid = "";
      try { paid = new URLSearchParams(location.search).get("paid") || ""; } catch (err) { paid = ""; }
      if (paid) return;
      setTimeout(abortAbandonedCard, 150);
    });

    document.addEventListener("click", function (e) {
      var t = e.target;

      if (t.closest("[data-open-cart]")) {
        e.preventDefault();
        openCart();
        return;
      }
      if (t.closest("[data-open-lookup]")) {
        e.preventDefault();
        var btn = t.closest("[data-open-lookup]");
        var orderNo = btn.getAttribute("data-open-lookup") || "";
        closeEl($("doneModal"));
        closeEl($("authModal"));
        closeEl($("mypageModal"));
        closeCart();
        /* 로그인 회원은 마이페이지(주문내역), 비회원은 주문 조회 */
        if (currentUser()) openMypage("orders");
        else openLookup(orderNo);
        return;
      }

      /* ── 회원 ── */
      if (t.closest("#mypageBtn")) {
        e.preventDefault();
        closeEl($("checkoutModal"));
        closeEl($("authModal"));
        closeCart();
        openMypage("orders");
        return;
      }
      var mpTab = t.closest("[data-mypage-tab]");
      if (mpTab) {
        e.preventDefault();
        setMypageTab(mpTab.getAttribute("data-mypage-tab"));
        return;
      }
      var mpFilter = t.closest("#mypageOrderFilters [data-order-filter]");
      if (mpFilter) {
        e.preventDefault();
        mpOrderFilter = mpFilter.getAttribute("data-order-filter") || "all";
        renderMypageOrders();
        return;
      }
      if (t.closest("[data-close-mypage]")) {
        e.preventDefault();
        navClose("mypage");
        return;
      }
      if (t.closest("[data-mypage-logout]")) {
        e.preventDefault();
        doLogoutUser();
        return;
      }
      var mpMode = t.closest("[data-mp-mode]");
      if (mpMode) {
        e.preventDefault();
        setMpLookupMode(mpMode.getAttribute("data-mp-mode"));
        return;
      }
      var authOpen = t.closest("[data-auth-open]");
      if (authOpen) {
        e.preventDefault();
        closeEl($("checkoutModal"));
        closeEl($("mypageModal"));
        openAuth(authOpen.getAttribute("data-auth-open"), {
          next: authOpen.getAttribute("data-auth-next") || "",
        });
        return;
      }
      var authTab = t.closest("[data-auth-mode]");
      if (authTab) {
        e.preventDefault();
        setAuthMode(authTab.getAttribute("data-auth-mode"));
        return;
      }
      var nickBtn = t.closest("[data-check-nick]");
      if (nickBtn) {
        e.preventDefault();
        runNickCheck(nickBtn.getAttribute("data-check-nick"));
        return;
      }
      if (t.closest("[data-auth-guest]")) {
        e.preventDefault();
        var wasNext = authNext;
        authNext = "";
        navClose("auth");
        if (wasNext === "checkout") openCheckout();
        return;
      }
      if (t.closest("[data-auth-logout]")) {
        e.preventDefault();
        doLogoutUser();
        return;
      }
      if (t.closest("[data-kakao-login]")) {
        e.preventDefault();
        startKakaoLogin();
        return;
      }
      if (t.closest("[data-close-profile]")) {
        e.preventDefault();
        closeProfileCompletion();
        return;
      }
      if (t.closest("[data-profile-save]")) {
        e.preventDefault();
        submitProfileCompletion();
        return;
      }
      if (t.closest("[data-close-cart]")) {
        e.preventDefault();
        closeCart();
        return;
      }
      if (t.closest("[data-go-checkout]")) {
        e.preventDefault();
        openCheckout("cart");
        return;
      }

      var stepBtn = t.closest("[data-cart-step]");
      if (stepBtn) {
        e.preventDefault();
        stepCart(stepBtn.getAttribute("data-id"), Number(stepBtn.getAttribute("data-cart-step")));
        return;
      }
      var delBtn = t.closest("[data-cart-remove]");
      if (delBtn) {
        e.preventDefault();
        var s = store();
        if (s) {
          s.removeFromCart(delBtn.getAttribute("data-cart-remove"));
          toast("장바구니에서 삭제했습니다.", "ok");
        }
        return;
      }

      if (t.closest("[data-card-pay]")) {
        e.preventDefault();
        var payBtn = t.closest("[data-card-pay]");
        var payNo = payBtn.getAttribute("data-card-pay") || "";
        var payPhone = payBtn.getAttribute("data-card-phone") || "";
        if (payNo) {
          lastCardOrder = { order_no: payNo, total_amount: 0 };
          lastCardPhone = payPhone;
          closeEl($("lookupModal"));
          closeEl($("mypageModal"));
          goPayapp({ order_no: payNo, total_amount: 0 }, payPhone);
        }
        return;
      }
      if (t.closest("[data-card-retry]")) {
        e.preventDefault();
        if (lastCardOrder) goPayapp(lastCardOrder, lastCardPhone);
        return;
      }
      if (t.closest("[data-card-check]")) {
        e.preventDefault();
        var cardNo = lastCardOrder ? lastCardOrder.order_no : (($("doneOrderNo") || {}).textContent || "");
        if (cardNo) handleCardReturn(String(cardNo).trim());
        return;
      }

      var copyBtn = t.closest("[data-copy]");
      if (copyBtn) {
        var kind = copyBtn.getAttribute("data-copy");
        if (kind === "bank") {
          var b = bankInfo();
          if (!b.ready) {
            toast("입금 계좌가 아직 등록되지 않았습니다.", "warn");
            return;
          }
          copy(b.line, "계좌 정보를 복사했습니다.");
          return;
        }
        if (kind === "order") {
          var no = copyBtn.getAttribute("data-order-no") ||
            (($("doneOrderNo") && $("doneOrderNo").textContent) || "");
          if (no) copy(no, "주문번호를 복사했습니다.");
          return;
        }
        if (kind === "tracking") {
          var tr = copyBtn.getAttribute("data-tracking") || "";
          if (tr) copy(tr, "송장번호를 복사했습니다.");
          return;
        }
      }

      var modeBtn = t.closest("[data-lookup-mode]");
      if (modeBtn) {
        e.preventDefault();
        setLookupMode(modeBtn.getAttribute("data-lookup-mode"));
        return;
      }

      var cancelBtn = t.closest("[data-cancel-order]");
      if (cancelBtn) {
        e.preventDefault();
        askCancel(
          cancelBtn.getAttribute("data-cancel-order"),
          cancelBtn.getAttribute("data-cancel-name") || "",
          cancelBtn.getAttribute("data-cancel-phone") || ""
        );
        return;
      }
    });

    $("checkoutModal").addEventListener("click", function (e) {
      if (!e.target.closest("[data-close-checkout]")) return;
      /* 닫으면 장바구니로 돌아가기 — checkout 화면의 hide 에서 처리합니다 */
      navClose("checkout");
    });
    $("doneModal").addEventListener("click", function (e) {
      if (e.target.closest("[data-close-done]")) navClose("done");
    });
    $("lookupModal").addEventListener("click", function (e) {
      if (e.target.closest("[data-close-lookup]")) navClose("lookup");
    });
    $("authModal").addEventListener("click", function (e) {
      if (e.target.closest("[data-close-auth]")) {
        authNext = "";
        navClose("auth");
      }
    });
    $("authModal").addEventListener("submit", submitAuth);
    /* 프로필 모달 내용은 열 때 그려지므로(profileBody) 안쪽 요소는 그때 존재합니다.
       여기서 바로 잡으면 null 오류로 아래 연결이 전부 멈춥니다. */
    on($("profileModal"), "submit", function (e) {
      e.preventDefault();
      submitProfileCompletion();
    });
    on($("profileModal"), "keydown", function (e) {
      if (e.key === "Enter" && e.target && e.target.id === "profilePhone") {
        e.preventDefault();
        submitProfileCompletion();
      }
    });

    $("mypageModal").addEventListener("click", function (e) {
      if (e.target.closest("[data-close-mypage]")) closeEl($("mypageModal"));
    });
    $("mypageModal").addEventListener("submit", function (e) {
      if (e.target && e.target.id === "mypageForm") return saveMypageProfile(e);
      if (e.target && e.target.id === "mpLookupForm") {
        e.preventDefault();
        return runMypageLookup();
      }
    });

    if ($("authOpenBtn")) {
      $("authOpenBtn").addEventListener("click", function () { openAuth("login", {}); });
    }
    $("cartDrawer").addEventListener("click", function (e) {
      if (e.target.closest("[data-close-cart]")) closeEl($("cartDrawer"));
    });

    /* 수량 직접 입력 */
    document.addEventListener("change", function (e) {
      var input = e.target.closest("[data-cart-qty]");
      if (!input) return;
      var s = store();
      if (!s) return;
      s.setQty(input.getAttribute("data-cart-qty"), Number(input.value) || 1);
    });

    /* 닉네임 입력을 고치면 중복확인 결과를 무효로 */
    document.addEventListener("input", function (e) {
      var el = e.target;
      if (!el || !el.id) return;
      if (el.id === "authBirth" || el.id === "profileBirth") {
        var bclean = String(el.value || "").replace(/\D/g, "").slice(0, 6);
        if (bclean !== el.value) el.value = bclean;
        setFieldError(el.id, "");
        return;
      }
      var kind = el.id === "authNickname" ? "auth"
        : el.id === "profileNickname" ? "profile"
        : el.id === "mpNickname" ? "mypage" : "";
      if (!kind) return;
      var st = nickCheck[kind];
      if (st && st.value === String(el.value || "").trim()) return;
      nickCheck[kind] = null;
      var hint = $(NICK_HINT[kind]);
      if (hint && hint.getAttribute("data-state")) {
        hint.textContent = hint.getAttribute("data-hint") || "";
        hint.removeAttribute("data-state");
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if ($("profileModal") && !$("profileModal").hidden) { closeProfileCompletion(); return; }
      if (!$("authModal").hidden) { authNext = ""; navClose("auth"); return; }
      if (!$("mypageModal").hidden) { navClose("mypage"); return; }
      if (!$("checkoutModal").hidden) { navClose("checkout"); return; }
      if (!$("doneModal").hidden) { navClose("done"); return; }
      if (!$("lookupModal").hidden) { navClose("lookup"); return; }
      if (!$("cartDrawer").hidden) { closeCart(); return; }
    });

    window.addEventListener("apo:cart", renderCart);
    window.addEventListener("apo:products", renderCart);
    window.addEventListener("apo:orders", renderCart);
    window.addEventListener("apo:shipping", function () {
      renderCart();
      if ($("checkoutModal") && !$("checkoutModal").hidden) repaintCheckout();
    });
    window.addEventListener("apo:auth", function () {
      renderAccount();
      checkProfileCompletion();
    });
    window.addEventListener("apo:settings", renderAccount);
    window.addEventListener("apo:points", function () { renderAccount(); if (!$("authModal").hidden) loadAuthPoints(); });
  }

  /* ── 테스트 모드 안내 / 초기 렌더 ─────────────────────── */
  function renderModeBanner() {
    var s = store();
    var banner = $("demoBanner");
    if (!s || !banner) return;

    if (s.isDemo()) {
      var text = $("demoBannerText");
      if (s.configured && s.dbError()) {
        if (text) text.textContent = "DB에 연결하지 못해 테스트 모드로 동작 중입니다. 주문은 이 브라우저에만 저장됩니다.";
        banner.setAttribute("data-state", "error");
      } else {
        if (text) text.textContent = "DB 연동 전 테스트 모드입니다. 지금 넣은 주문은 이 브라우저에만 저장되며, 관리자 페이지(admin.html)에서 확인할 수 있습니다.";
        banner.setAttribute("data-state", "demo");
      }
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  /* 로그인 상태 확인 전 헤더 깜빡임 방지 — 확인이 끝나면 풉니다. */
  function endAuthPending() {
    if (document.body && document.body.classList) document.body.classList.remove("auth-pending");
  }

  function boot() {
    var s = store();
    if (!s) { endAuthPending(); return; }

    /* 관리자 페이지 [로그아웃] 뒤 ./?login=1 로 들어온 경우 — 로그인 창을 자동으로 엽니다.
       주소에 남은 ?login=1 은 바로 지워서, 새로고침해도 창이 또 열리지 않게 합니다. */
    var loginWanted = false;
    try {
      var loginParam = new URLSearchParams(location.search).get("login");
      loginWanted = loginParam === "1" || loginParam === "true";
      if (loginWanted) history.replaceState(null, "", location.pathname + location.hash);
    } catch (e) { loginWanted = false; }

    /* 화면 연결을 먼저 겁니다 — 아래 init() 보다 먼저 걸어야
       OAuth 복귀 직후의 apo:auth 신호(프로필 확인 포함)를 놓치지 않습니다. */
    try { wire(); } catch (e) {
      if (window.console && console.warn) console.warn("[ALL PO ONE] 화면 연결 일부 실패:", e);
    }
    try { wireNav(); } catch (e) {
      if (window.console && console.warn) console.warn("[ALL PO ONE] 뒤로가기 연결 실패:", e);
    }

    s.init().then(function () {
      renderModeBanner();
      renderAccount();
      renderCart();

      /* 공유 링크(#mypage)로 바로 열기 */
      if (window.APONav && location.hash === "#mypage") {
        APONav.seed("mypage", "");
        openMypage("orders");
      }

      var afterSession = function () {
        renderAccount();
        endAuthPending();
        /* 카카오 로그인 복귀 등 — 이름·번호가 비었으면 즉시 입력을 강제합니다. */
        checkProfileCompletion();
        /* 관리자 페이지에서 [로그아웃] → ./?login=1 로 들어오면 로그인 창을 바로 엽니다.
           (이미 로그인되어 있으면 그냥 그대로 있고, 주소의 ?login=1 은 깔끔하게 지움) */
        if (loginWanted && !currentUser()) {
          setTimeout(function () { openAuth("login", {}); }, 120);
        }
      };

      /* 페이앱 결제창에서 돌아온 경우 — ?paid=주문번호 */
      var paidParam = "";
      try { paidParam = new URLSearchParams(location.search).get("paid") || ""; } catch (e) { paidParam = ""; }
      if (paidParam) {
        clearPendingCard();
        var cleanUrl = location.pathname + location.hash;
        try { history.replaceState(null, "", cleanUrl); } catch (e) { /* 무시 */ }
        setTimeout(function () { handleCardReturn(paidParam.trim().toUpperCase()); }, 150);
      } else {
        /* 결제를 마치지 않고 결제창에서 돌아온 경우 — 남아 있는 카드 주문을 바로 정리합니다. */
        setTimeout(abortAbandonedCard, 250);
      }

      /* 결제창에서 돌아온 직후 버퍼가 남아 있으면 정리 */
      try {
        var backNo = sessionStorage.getItem("apo_card_order");
        if (backNo) sessionStorage.removeItem("apo_card_order");
      } catch (e) { /* 무시 */ }

      if (s.loadSession) {
        s.loadSession().then(afterSession, afterSession);
      } else {
        afterSession();
      }
      /* 인증이 느리거나 막힌 경우에도 버튼은 보이게 (3초 안전장치) */
      setTimeout(endAuthPending, 3000);
    }, function () { endAuthPending(); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.APOShop = {
    openCart: openCart,
    closeCart: closeCart,
    openCheckout: openCheckout,
    openLookup: openLookup,
    renderCart: renderCart,
    statusLabel: function (k) { return (STATUS[k] || STATUS.pending_payment).label; },
  };
})();
