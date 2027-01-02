/* ============================================================
   ALL PO ONE — admin.js
   사장님 페이지: 주문 상태 처리 · 재고 수정
   데이터는 store.js(APOStore)를 통해서만 다룹니다.
   ============================================================ */

(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var STATUS = {
    pending_payment: { label: "입금대기", cls: "pending" },
    paid: { label: "입금완료", cls: "paid" },
    opened: { label: "개봉완료", cls: "opened" },
    preparing: { label: "배송준비중", cls: "preparing" },
    shipped: { label: "배송완료", cls: "shipped" },
    cancelled: { label: "취소됨", cls: "cancelled" },
  };

  var TYPE = { box: "박스·팩", oripa: "오리파", etc: "기타" };
  var GAME = { pokemon: "포켓몬", onepiece: "원피스", other: "기타" };
  var EDITION = { "": "해당없음", KR: "한판(KR)", JP: "일판(JP)", EN: "영판(EN)" };

  /* 회원등급 5단계 (카드결제 적립률은 등급별로 다릅니다) */
  var GRADES = [
    { key: "bronze", label: "브론즈" },
    { key: "silver", label: "실버" },
    { key: "gold", label: "골드" },
    { key: "diamond", label: "다이아" },
    { key: "red_diamond", label: "레드다이아" },
  ];
  var GRADE_LABEL = { bronze: "브론즈", silver: "실버", gold: "골드", diamond: "다이아", red_diamond: "레드다이아" };

  function gradeText(key) { return GRADE_LABEL[key] || "브론즈"; }

  /* 1,000,000 처럼 천 단위 쉰표 — 입력칸은 숫자만 받고 화면에는 쉼표를 보여 줍니다.
     맨 앞의 -(마이너스)는 적립금 차감처럼 음수 금액에 쓰기 위해 남겨 둡니다. */
  function groupDigits(d) {
    return String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  /* 화면에 값을 넣을 때 쓰는 금액 문자열(앞자리 0은 정리). */
  function commaNum(v) {
    var raw = String(v == null ? "" : v);
    var neg = /^\s*-/.test(raw);
    var d = raw.replace(/[^0-9]/g, "");
    if (d === "") return neg ? "-" : "";
    return (neg ? "-" : "") + groupDigits(String(Number(d)));
  }

  /* 입력 중에 쓰는 금액 문자열 — 사용자가 친 숫자는 하나도 합치지 않고 쉼표만 끼워 넣습니다.
     예) "30,000"에서 앞의 "30"을 지우면 "000"이 그대로 남아, 이어서 "25"를 치면 "25,000"이 됩니다.
     Number()로 바꾸면 "000"이 "0"이 되어 뒤자리까지 사라지므로 입력 중에는 쓰지 않습니다. */
  function commaTyping(v) {
    var raw = String(v == null ? "" : v);
    var neg = /^\s*-/.test(raw);
    var d = raw.replace(/[^0-9]/g, "");
    if (d === "") return neg ? "-" : "";
    return (neg ? "-" : "") + groupDigits(d);
  }

  /* 화면의 쉼표·문자 섞인 금액 문자열에서 숫자만 뽑습니다. */
  function commaValue(v) {
    var d = String(v == null ? "" : v).replace(/[^0-9]/g, "");
    return d === "" ? 0 : Number(d);
  }

  /* [data-comma] 입력칸에 쉼표를 붙입니다.
     실제 동작은 공용 comma-input.js(window.APOCommaInput)가 맡습니다 — 쉼표에 닿은 커서에서
     Backspace/Delete 를 누르면 쉼표가 아니라 그 너머의 숫자를 지우고, 커서는 숫자 개수 기준으로
     되돌려 앞·중간·뒤 어디를 지우고 쳐도 끝으로 튀지 않습니다.
     normalize를 주면(칸을 벗어날 때) 앞자리 0까지 정리합니다.
     (comma-input.js 를 못 불러온 경우에만 아래 예전 구현이 대신합니다.) */
  function formatCommaInput(el, opts) {
    if (!el) return;
    if (window.APOCommaInput && window.APOCommaInput.format) {
      window.APOCommaInput.format(el, opts);
      return;
    }
    var before = el.value;
    if (before == null || before === "") return;
    var next = (opts && opts.normalize) ? commaNum(before) : commaTyping(before);
    if (next === before) return;
    var caret = el.selectionStart;
    /* 커서 위치를 읽을 수 없는 입력칸은 값을 다시 쓰지 않습니다(다시 쓰면 커서가 끝으로 튐). */
    if (caret == null) return;
    var digitsBefore = before.slice(0, caret).replace(/[^0-9]/g, "").length;
    el.value = next;
    var pos = 0;
    var seen = 0;
    while (pos < next.length && seen < digitsBefore) {
      if (/[0-9]/.test(next.charAt(pos))) seen++;
      pos++;
    }
    try { el.setSelectionRange(pos, pos); } catch (e) { /* 입력칸이 아니면 무시 */ }
  }

  /* [회원 수정] 폼 안내문 */
  var MEMBER_EDIT_HINT = "";
  var MEMBER_EDIT_HINT_EMAIL = "";

  function gradeOptions(selected) {
    var sel = GRADE_LABEL[selected] ? selected : "bronze";
    return GRADES.map(function (g) {
      return '<option value="' + g.key + '"' + (g.key === sel ? " selected" : "") + ">" + g.label + "</option>";
    }).join("");
  }

  function gradeBadge(key) {
    if (!GRADE_LABEL[key]) return "";
    return '<span class="grade-badge" data-grade="' + esc(key) + '">' +
      '<i aria-hidden="true">◆</i>' + esc(gradeText(key)) + "</span>";
  }

  function options(defs, selected) {
    return Object.keys(defs).map(function (k) {
      return '<option value="' + k + '"' + (String(selected || "") === k ? " selected" : "") + ">" +
        esc(defs[k]) + "</option>";
    }).join("");
  }

  var orders = [];
  var filter = "all";
  var busy = false;
  /* 카드 안의 초기화·복구 버튼이 도는 동안에는 목록 전체를 다시 그리지 않습니다.
     (목록을 통째로 다시 그리면 다른 카드에 치던 값까지 날아가기 때문 — 카드만 제자리에서 갱신) */
  var productsRenderLock = 0;
  /* 힛(당첨) 번호 — 상품 id → { 좌석 번호: true }. 주문 목록을 읽을 때마다 다시 만듭니다. */
  var hitSeatIndex = {};

  /* ── 사장님 페이지 탭 ─────────────────────────────────── */
  var adminTab = "orders";
  var TAB_KEYS = ["orders", "products", "manage", "event", "events"];
  /* 예전 '회원 적립금' 탭(#members)은 회원 관리 탭으로, '채팅 이벤트' 탭(#chat)은 이벤트 탭(#event)으로 이어 줍니다. */
  var TAB_ALIASES = { members: "manage", sirfetchd: "event", screen: "event", chat: "event" };
  var TAB_MEMORY_KEY = "apo.admin.tab.v1";

  function tabKey(raw) {
    var k = String(raw == null ? "" : raw).trim().toLowerCase();
    return TAB_ALIASES[k] || k;
  }

  function isTabKey(key) { return TAB_KEYS.indexOf(tabKey(key)) >= 0; }

  /* 새로고침해도 보던 탭으로 열리도록 sessionStorage 에도 남깁니다. */
  function rememberTab(key) {
    try { sessionStorage.setItem(TAB_MEMORY_KEY, key); } catch (e) { /* 저장이 막힌 브라우저는 무시 */ }
  }

  function rememberedTab() {
    try {
      var v = sessionStorage.getItem(TAB_MEMORY_KEY);
      return isTabKey(v) ? tabKey(v) : "";
    } catch (e) {
      return "";
    }
  }

  /* 주소(#products · #manage …)에 적힌 탭 */
  function tabFromHash() {
    var raw = String(window.location.hash || "").replace(/^#/, "").trim().toLowerCase();
    return isTabKey(raw) ? tabKey(raw) : "";
  }

  /* 지금 탭을 주소 해시로 남깁니다 — /cards/admin.html#products 처럼 열면 늘 그 탭입니다. */
  function syncTabHash(key) {
    var next = "#" + key;
    if (String(window.location.hash || "") === next) return;
    try {
      if (window.history && history.replaceState) {
        window.history.replaceState(null, "", next);
      } else {
        window.location.hash = key;
      }
    } catch (e) { /* 주소를 못 바꾸는 환경이면 해시 없이 진행 */ }
  }

  /* 처음 열 때 탭: 주소 해시 → 이 창에서 마지막으로 보던 탭 → 주문 관리 */
  function initialAdminTab() {
    return tabFromHash() || rememberedTab() || "orders";
  }

  function renderTabs() {
    var tabs = document.querySelectorAll("[data-admin-tab]");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute("aria-selected", tabs[i].getAttribute("data-admin-tab") === adminTab ? "true" : "false");
    }
    var panes = document.querySelectorAll("[data-admin-pane]");
    for (var j = 0; j < panes.length; j++) {
      panes[j].hidden = panes[j].getAttribute("data-admin-pane") !== adminTab;
    }
  }

  /* 탭 하나에 필요한 데이터만 부릅니다 (보지 않는 탭은 뒤에서 프리패치) */
  function loadTabData(key) {
    if (key === "orders") loadOrders();
    else if (key === "products") { renderProducts(); renderSettings(); }
    else if (key === "manage") {
      renderSettings();
      loadManage();
    }
    else if (key === "event" || key === "chat") {
      /* 예전 '채팅 이벤트' 탭(#chat)은 [이벤트] 탭 하나로 합쳐졌습니다 — 옛 호출이 와도 이벤트 탭 전체를 읽습니다. */
      loadScreenEvent(); loadTopbarHeight(); loadEventOverlayHeight(); loadChatEventGauge(); loadChatEvent();
      seSubLoadDefault(); seSubLoadGrants();
    }
    else if (key === "events") loadEvents();
  }

  function setAdminTab(key) {
    var k = tabKey(key);
    adminTab = isTabKey(k) ? k : "orders";
    rememberTab(adminTab);
    syncTabHash(adminTab);
    renderTabs();
    loadTabData(adminTab);
    /* 회원 관리를 보는 중이 아니면 뒤에서 미리 받아 둡니다 — 탭을 누르면 바로 뜨도록 */
    if (adminTab !== "manage") prefetchManage();
  }

  /* ── 상세 설명 블록 에디터 (products.description 에 문자열로 저장) ── */
  var DESC_TAG = "APO_BLOCKS_V1::";

  function parseDescBlocks(raw) {
    var s = String(raw == null ? "" : raw);
    if (s.indexOf(DESC_TAG) !== 0) {
      return s.trim() ? [{ type: "text", text: s }] : [];
    }
    try {
      var arr = JSON.parse(s.slice(DESC_TAG.length));
      if (!Array.isArray(arr)) return [];
      return arr.map(function (b) {
        if (!b) return null;
        if (b.type === "photo") return { type: "photo", url: String(b.url || "") };
        return { type: "text", text: String(b.text || "") };
      }).filter(Boolean);
    } catch (e) {
      return [{ type: "text", text: s }];
    }
  }

  function serializeDescBlocks(scope) {
    var host = scope ? scope.querySelector("[data-desc-editor]") : null;
    if (!host) return undefined; /* 편집기가 없으면 기존 값을 그대로 둡니다 */
    var blocks = [];
    var nodes = host.querySelectorAll("[data-block]");
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("data-block") === "photo") {
        var u = nodes[i].querySelector("[data-block-url]");
        var url = String(u ? u.value : "").trim();
        if (url) blocks.push({ type: "photo", url: url });
      } else {
        var t = nodes[i].querySelector("[data-block-text]");
        var txt = String(t ? t.value : "").trim();
        if (txt) blocks.push({ type: "text", text: txt });
      }
    }
    return blocks.length ? DESC_TAG + JSON.stringify(blocks) : "";
  }

  function descTools() {
    return (
      '<div class="desc-block__tools">' +
      '<button class="btn btn--text btn--xs" type="button" data-desc-move="-1">▲ 위로</button>' +
      '<button class="btn btn--text btn--xs" type="button" data-desc-move="1">▼ 아래로</button>' +
      '<button class="btn btn--text btn--xs" type="button" data-desc-del>삭제</button>' +
      "</div>"
    );
  }

  function descBlockMarkup(block) {
    if (block && block.type === "photo") {
      var url = String(block.url || "");
      return (
        '<div class="desc-block" data-block="photo">' +
        '<div class="desc-block__photo">' +
        (url ? '<img src="' + esc(url) + '" alt="" />' : '<span class="desc-block__empty">아래에서 사진을 골라 주세요</span>') +
        "</div>" +
        '<div class="desc-block__pick">' +
        '<button class="btn btn--ghost btn--xs" type="button" data-block-pick>사진 선택</button>' +
        '<input type="file" accept="image/*" data-block-file hidden />' +
        '<input type="text" data-block-url maxlength="500" placeholder="사진 주소 (사진을 고르면 자동 입력)" value="' + esc(url) + '" />' +
        "</div>" +
        descTools() +
        "</div>"
      );
    }
    return (
      '<div class="desc-block" data-block="text">' +
      '<textarea data-block-text maxlength="2000" rows="3" placeholder="설명 문단을 입력해 주세요">' +
      esc((block && block.text) || "") +
      "</textarea>" +
      descTools() +
      "</div>"
    );
  }

  function descEditorMarkup(description) {
    var blocks = parseDescBlocks(description);
    return (
      '<div class="pf pf--wide desc-editor" data-desc-editor>' +
      "<span>상세 설명</span>" +
      '<div class="desc-editor__blocks" data-desc-blocks>' +
      (blocks.length
        ? blocks.map(descBlockMarkup).join("")
        : '<p class="desc-editor__empty" data-desc-empty>내용 없음</p>') +
      "</div>" +
      '<div class="desc-editor__actions">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-desc-add="text">+ 글 추가</button>' +
      '<button class="btn btn--ghost btn--xs" type="button" data-desc-add="photo">+ 사진 추가</button>' +
      "</div>" +
      "</div>"
    );
  }

  function refreshDescEmpty(editor) {
    if (!editor) return;
    var box = editor.querySelector("[data-desc-blocks]");
    var empty = editor.querySelector("[data-desc-empty]");
    if (!box || !empty) return;
    empty.hidden = box.querySelectorAll("[data-block]").length > 0;
  }

  function addDescBlock(editor, type) {
    if (!editor) return;
    var box = editor.querySelector("[data-desc-blocks]");
    if (!box) return;
    var wrap = document.createElement("div");
    wrap.innerHTML = descBlockMarkup(type === "photo" ? { type: "photo", url: "" } : { type: "text", text: "" });
    var node = wrap.firstChild;
    box.appendChild(node);
    refreshDescEmpty(editor);
    var focusEl = node.querySelector(type === "photo" ? "[data-block-pick]" : "[data-block-text]");
    if (type === "photo" && focusEl) focusEl.click();
    else if (focusEl) focusEl.focus();
  }

  function moveDescBlock(editor, block, dir) {
    if (!editor || !block || !dir) return;
    var parent = editor.querySelector("[data-desc-blocks]");
    if (!parent) return;
    if (dir < 0 && block.previousElementSibling) parent.insertBefore(block, block.previousElementSibling);
    if (dir > 0 && block.nextElementSibling) parent.insertBefore(block.nextElementSibling, block);
  }

  function renderDescPhotoPreview(block) {
    if (!block) return;
    var urlInput = block.querySelector("[data-block-url]");
    var url = String(urlInput ? urlInput.value : "").trim();
    var pic = block.querySelector(".desc-block__photo");
    if (pic) {
      pic.innerHTML = url
        ? '<img src="' + esc(url) + '" alt="" />'
        : '<span class="desc-block__empty">아래에서 사진을 골라 주세요</span>';
    }
  }

  function uploadDescPhoto(fileInput) {
    var s = window.APOStore;
    var block = fileInput.closest("[data-block]");
    if (!s || !s.uploadProductImage || !block || !fileInput.files || !fileInput.files[0]) return;
    var file = fileInput.files[0];
    var prow = fileInput.closest(".prow");
    var idHint = prow ? prow.getAttribute("data-id") : "new";
    var urlInput = block.querySelector("[data-block-url]");
    var pickBtn = block.querySelector("[data-block-pick]");
    if (pickBtn) { pickBtn.disabled = true; pickBtn.textContent = "올리는 중…"; }

    s.uploadProductImage(file, idHint)
      .then(function (res) {
        if (pickBtn) { pickBtn.disabled = false; pickBtn.textContent = "사진 선택"; }
        if (urlInput) urlInput.value = res.url;
        renderDescPhotoPreview(block);
        if (res.warning) toast(res.warning, "warn");
        else toast("사진을 올렸습니다. [저장]을 누르면 상품에 적용됩니다.", "ok");
      })
      .catch(function (err) {
        if (pickBtn) { pickBtn.disabled = false; pickBtn.textContent = "사진 선택"; }
        toast((err && err.message) || "사진을 올리지 못했습니다.", "warn");
      });
  }

  // 상품별 꽝 적립금 ON/OFF · 구당 금액 (오리파 상품 등록·수정 때만 보입니다)
  // 2026-12-04: 기본 구당 금액을 1,000P → 5,000P 로 올리고, 손님 주문서에는 선택창이 없다는 문구로 정리했습니다.
  var MISS_DEFAULT_AMOUNT = 5000;
  function missRewardMarkup(on, amount, ready) {
    var dis = ready ? "" : " disabled";
    return (
      '<div class="oripa-miss" data-miss-box data-ev-item="miss">' +
      '<label class="oripa-miss__head">' +
      '<span class="oripa-miss__title">꽝 적립금</span>' +
      '<input type="checkbox" data-field="oripa_miss_reward_enabled" data-miss-toggle data-ev-toggle ' +
      (on ? "checked " : "") + dis + "/>" +
      "</label>" +
      '<label class="pf oripa-miss__amount" data-miss-amount' + (on ? "" : " hidden") + '>' +
      '<span>구당 꽝 적립금(P)</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" data-comma maxlength="11" data-field="oripa_miss_reward_amount" value="' +
      esc(commaNum(amount > 0 ? amount : MISS_DEFAULT_AMOUNT)) + '"' + dis + " />" +
      "</label>" +
      "</div>"
    );
  }

  // 체크박스를 켜고 끄면 금액 칸·안내 문구가 따라 바뀝니다.
  function syncMissToggle(input) {
    if (!input) return;
    var box = input.closest("[data-miss-box]");
    if (!box) return;
    var on = !!input.checked;
    var amount = box.querySelector("[data-miss-amount]");
    var note = box.querySelector("[data-miss-off-note]");
    if (amount) amount.hidden = !on;
    if (note) note.hidden = on;
    /* 켤 때 금액이 비어 있으면 기본값(5,000P)을 채워 줍니다 (직접 넣은 값은 그대로 둠) */
    if (on) {
      var amtInput = box.querySelector('[data-field="oripa_miss_reward_amount"]');
      if (amtInput && !(Math.floor(Number(String(amtInput.value).replace(/[^0-9]/g, "")) || 0) > 0)) {
        amtInput.value = commaNum(MISS_DEFAULT_AMOUNT);
      }
    }
  }

  /* ── N번째 힛 적립금 배너 (방송 오버레이 표시용) ──────────────── */
  function hitRewardDefaultText(items, fallbackAmt) {
    var list = Array.isArray(items) ? items : [{ nth: items, amount: fallbackAmt }];
    var clean = [];
    for (var i = 0; i < list.length; i++) {
      var x = list[i] || {};
      var n = Math.max(1, Math.floor(Number(x.nth) || 1));
      var a = Math.max(0, Math.floor(Number(x.amount) || 0));
      clean.push({ nth: n, amount: a });
    }
    if (!clean.length) return "3번째 힛 당첨 시 10,000P 지급!";
    if (clean.length === 1) {
      return clean[0].nth + "번째 힛 당첨 시 " + commaNum(clean[0].amount) + "P 지급!";
    }
    var sameAmt = true;
    for (var j = 1; j < clean.length; j++) {
      if (clean[j].amount !== clean[0].amount) { sameAmt = false; break; }
    }
    if (sameAmt) {
      var nths = clean.map(function (it) { return it.nth; }).join(", ");
      return nths + "번째 힛 당첨 시 " + commaNum(clean[0].amount) + "P 지급!";
    }
    return clean.map(function (it) {
      return it.nth + "번째 힛 " + commaNum(it.amount) + "P";
    }).join(" · ") + " 지급!";
  }

  /* [저장] 안내문에 넣는 짧은 문구 — 예: "3번째·5번째 힛 10,000P" */
  function hitItemsText(res) {
    var items = Array.isArray(res && res.items) ? res.items : [];
    var nths = [];
    for (var i = 0; i < items.length; i++) {
      var x = items[i] || {};
      nths.push(Math.max(1, Math.floor(Number(x.nth) || 1)) + "번째");
    }
    if (!nths.length) nths.push(Math.max(1, Math.floor(Number(res && res.nth) || 3)) + "번째");
    var amt = res && res.amount != null ? res.amount : (items[0] ? items[0].amount : 0);
    return nths.join("·") + " 힛 " + commaNum(amt) + "P";
  }

  function hitRewardRowMarkup(item, canDel) {
    var it = item || {};
    var nth = Math.max(1, Math.floor(Number(it.nth) || 1));
    var amt = Number(it.amount);
    if (!isFinite(amt) || amt < 0) amt = 10000;
    return (
      '<div data-hit-reward-row style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:end;margin-bottom:6px;">' +
      '<label class="pf"><span>몇 번째 힛</span>' +
      '<input type="number" inputmode="numeric" min="1" max="500" step="1" data-field="oripa_hit_reward_nth" value="' + nth + '" /></label>' +
      '<label class="pf"><span>지급 적립금(P)</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" data-comma maxlength="9" data-field="oripa_hit_reward_amount" value="' + esc(commaNum(amt)) + '" /></label>' +
      '<button type="button" class="btn btn--ghost btn--sm" data-hit-reward-del' + (canDel ? "" : " hidden") + ' style="height:38px;padding:0 10px;">삭제</button>' +
      "</div>"
    );
  }

  function hitRewardMarkup(p, isExisting) {
    if (!isExisting) return "";
    var on = p.hitRewardEnabled === true;
    var items = Array.isArray(p.hitRewardItems) && p.hitRewardItems.length
      ? p.hitRewardItems
      : [{
          nth: Math.max(1, Math.floor(Number(p.hitRewardNth) || 3)),
          amount: (p.hitRewardAmount != null && isFinite(Number(p.hitRewardAmount))) ? Math.max(0, Number(p.hitRewardAmount)) : 10000,
        }];
    var txt = p.hitRewardText || hitRewardDefaultText(items);
    var rowsHtml = "";
    for (var i = 0; i < items.length; i++) {
      rowsHtml += hitRewardRowMarkup(items[i], items.length > 1);
    }
    return (
      '<div class="oripa-miss" data-hit-reward-box data-ev-item="hitreward">' +
      '<label class="oripa-miss__head">' +
      '<span class="oripa-miss__title">N번째 힛 적립금 배너</span>' +
      '<input type="checkbox" data-field="oripa_hit_reward_enabled" data-hit-reward-toggle data-ev-toggle ' +
      (on ? "checked " : "") + "/>" +
      "</label>" +
      '<div data-hit-reward-fields' + (on ? "" : " hidden") + ' style="margin-top:8px;">' +
      '<div data-hit-reward-list>' + rowsHtml + "</div>" +
      '<button type="button" class="btn btn--ghost btn--sm" data-hit-reward-add style="margin-bottom:8px;">+ 힛 적립금 추가</button>' +
      '<label class="pf pf--wide" style="display:block;"><span>방송 표시 문구</span>' +
      '<input type="text" maxlength="120" data-field="oripa_hit_reward_text" value="' + esc(txt) + '" /></label>' +
      "</div>" +
      "</div>"
    );
  }

  function syncHitRewardToggle(input) {
    if (!input) return;
    var box = input.closest("[data-hit-reward-box]");
    if (!box) return;
    var on = !!input.checked;
    var fields = box.querySelector("[data-hit-reward-fields]");
    var offNote = box.querySelector("[data-hit-reward-off-note]");
    var onNote = box.querySelector("[data-hit-reward-on-note]");
    if (fields) fields.hidden = !on;
    if (offNote) offNote.hidden = on;
    if (onNote) onNote.hidden = !on;
  }

  /* ── 이벤트 설정 접기/펼치기 (2026-12-27) ────────────────────
     · 체크박스가 켜진 이벤트는 늘 보이고, 꺼진 이벤트는 기본 숨김.
     · 꺼진 이벤트가 하나라도 있으면 [이벤트 설정 펼치기 (N개) ▼] 버튼이 보이고,
       누르면 숨은 이벤트들이 펼쳐집니다(다시 누르면 접힘).
     · 🏆 상위 힛 3은 제목 줄이 늘 보이고, 본문(1~3위 입력칸)은 [펼치기 ▼]로 엽니다. */
  function evItemToggle(item) {
    return item ? item.querySelector("[data-ev-toggle]") : null;
  }

  function evItemOn(item) {
    var t = evItemToggle(item);
    return !!(t && t.checked);
  }

  function syncEventGroup(scope) {
    if (!scope) return;
    var groups = [];
    if (scope.matches && scope.matches("[data-ev-group]")) groups.push(scope);
    else if (scope.querySelectorAll) groups = Array.prototype.slice.call(scope.querySelectorAll("[data-ev-group]"));
    for (var g = 0; g < groups.length; g++) {
      var group = groups[g];
      var open = group.getAttribute("data-ev-open") === "1";
      var items = group.querySelectorAll("[data-ev-item]");
      var offCount = 0;
      for (var i = 0; i < items.length; i++) {
        var on = evItemOn(items[i]);
        if (!on) offCount++;
        items[i].hidden = !(on || open);
      }
      var btn = group.querySelector("[data-ev-more]");
      if (btn) {
        btn.hidden = offCount === 0;
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        btn.textContent = open ? "이벤트 설정 접기 ▲" : "이벤트 설정 펼치기 (" + offCount + "개) ▼";
      }
    }
  }

  function toggleEventGroup(btn) {
    var group = btn ? btn.closest("[data-ev-group]") : null;
    if (!group) return;
    group.setAttribute("data-ev-open", group.getAttribute("data-ev-open") === "1" ? "0" : "1");
    syncEventGroup(group);
  }

  function syncTopHitsFold(box) {
    if (!box) return;
    var open = box.getAttribute("data-fold-open") === "1";
    var body = box.querySelector("[data-top-hits-body]");
    if (body) body.hidden = !open;
    var btn = box.querySelector("[data-top-hits-fold]");
    if (btn) {
      btn.textContent = open ? "접기 ▲" : "펼치기 ▼";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    }
  }

  function toggleTopHitsFold(box) {
    if (!box) return;
    box.setAttribute("data-fold-open", box.getAttribute("data-fold-open") === "1" ? "0" : "1");
    syncTopHitsFold(box);
  }

  function collectHitRewardItems(box) {
    if (!box) return [{ nth: 3, amount: 10000 }];
    var rows = box.querySelectorAll("[data-hit-reward-row]");
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var nthEl = r.querySelector('[data-field="oripa_hit_reward_nth"]');
      var amtEl = r.querySelector('[data-field="oripa_hit_reward_amount"]');
      var n = Math.max(1, Math.floor(Number(nthEl ? nthEl.value : 1) || 1));
      var a = Math.max(0, commaValue(amtEl ? amtEl.value : "0"));
      out.push({ nth: n, amount: a });
    }
    return out.length ? out : [{ nth: 3, amount: 10000 }];
  }

  function refreshHitRewardDelButtons(box) {
    if (!box) return;
    var rows = box.querySelectorAll("[data-hit-reward-row]");
    var show = rows.length > 1;
    for (var i = 0; i < rows.length; i++) {
      var btn = rows[i].querySelector("[data-hit-reward-del]");
      if (btn) btn.hidden = !show;
    }
  }

  function syncHitRewardAutoText(scope) {
    var box = scope ? (scope.matches && scope.matches("[data-hit-reward-box]") ? scope : scope.querySelector("[data-hit-reward-box]")) : null;
    if (!box) return;
    var txtEl = box.querySelector('[data-field="oripa_hit_reward_text"]');
    if (!txtEl) return;
    txtEl.value = hitRewardDefaultText(collectHitRewardItems(box));
  }

  /* ── 선착순 적립금 이벤트 (오리파) ─────────────────────────
     DB(oripa_bonus_programs)의 총 구수·구당 포인트·지급 구수·ON/OFF 를 사장님이 직접 다룹니다.
     · 손님 상세(app.js)·방송 오버레이(overlay-*.html)는 이 값을 그대로 읽어 자동으로 따라갑니다.
     · 이미 지급한 구수는 [저장]으로 값을 고쳐도 그대로 남고, [새 라운드 시작]에서만 0이 됩니다. */
  function bonusPointsDefault(price) {
    var p = Math.max(0, Math.floor(Number(price) || 0));
    if (p <= 0) return 0;
    return Math.max(0, Math.round(p * 0.1 / 100) * 100);   /* 판매가의 10% (100원 단위) */
  }

  function bonusPctText(per, price) {
    var n = Math.max(0, Math.floor(Number(per) || 0));
    var p = Math.max(0, Math.floor(Number(price) || 0));
    if (n <= 0) return "구당 지급할 포인트를 넣어 주십시오";
    if (p <= 0) return "판매가를 먼저 넣어 주십시오";
    var pct = Math.round(n / p * 100 * 10) / 10;
    var txt = Math.abs(pct - Math.round(pct)) < 0.05 ? String(Math.round(pct)) : pct.toFixed(1);
    return "판매가의 " + txt + "% · " + pts(n) + " / " + won(p);
  }

  function bonusProgramMarkup(p, isExisting) {
    var price = Math.max(0, Math.floor(Number(p && p.price) || 0));
    var per = bonusPointsDefault(price);
    var total = 10;
    /* 새 상품은 아직 상품 id 가 없어 적립금 설정을 붙일 수 없습니다 — 저장 뒤 [수정]에서 켭니다. */
    if (isExisting === false) {
      return (
        '<div class="oripa-bonus oripa-bonus--new" data-ev-item="bonus">' +
        '<p class="oripa-bonus__title">선착순 적립금 이벤트</p>' +
        "</div>"
      );
    }
    return (
      '<div class="oripa-bonus" data-bonus-box data-bonus-ready="0" data-bonus-exists="0" data-ev-item="bonus">' +
      '<label class="oripa-miss__head">' +
      '<span class="oripa-bonus__title">선착순 적립금 이벤트</span>' +
      '<input type="checkbox" data-field="bonus_active" data-bonus-toggle data-ev-toggle />' +
      "</label>" +
      '<div class="oripa-bonus__grid" data-bonus-fields hidden>' +
      '<label class="pf"><span>선착순 구수</span>' +
      '<input type="number" inputmode="numeric" min="1" max="1000" step="1" data-field="bonus_total_slots" value="' + total + '" /></label>' +
      '<label class="pf"><span>구당 지급 포인트(P)</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" data-comma maxlength="9" data-field="bonus_points" value="' + esc(commaNum(per)) + '" /></label>' +
      "</div>" +
      '<div class="oripa-bonus__now">' +
      '<p class="oripa-bonus__status" data-bonus-status>불러오는 중…</p>' +
      '<button class="btn btn--ghost btn--xs oripa-bonus__reset" type="button" data-bonus-reset>새 라운드 시작(0구부터)</button>' +
      "</div>" +
      "</div>"
    );
  }

  /* 체크박스를 켜고 끄면 구수·포인트 칸이 따라 열립니다. */
  function syncBonusToggle(input, box) {
    if (!input) return;
    var scope = box || input.closest("[data-bonus-box]");
    if (!scope) return;
    var fields = scope.querySelector("[data-bonus-fields]");
    if (fields) fields.hidden = !input.checked;
  }

  /* "12/09 07:05" — 선착순을 켠 시각 표시용 */
  function bonusStartedText(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return (d.getMonth() + 1) + "/" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  /* 지금 설정을 읽어 카드에 채웁니다(수정 폼을 열 때마다).
     opts.keepInputs: 입력칸(선착순 구수·구당 P·ON/OFF)의 지금 값을 그대로 두고
     진행률 안내문만 새로 읽습니다 — 초기화·복구 버튼을 누른 직후에 사용합니다. */
  function loadBonusProgram(scope, id, opts) {
    var s = window.APOStore;
    var box = scope ? scope.querySelector("[data-bonus-box]") : null;
    if (!box || !id) return;
    var keep = !!(opts && opts.keepInputs);
    var chip = box.querySelector('[data-field="bonus_active"]');
    var totalIn = box.querySelector('[data-field="bonus_total_slots"]');
    var perIn = box.querySelector('[data-field="bonus_points"]');
    var statusEl = box.querySelector("[data-bonus-status]");
    var resetBtn = box.querySelector("[data-bonus-reset]");
    box.setAttribute("data-bonus-ready", "0");
    if (!s || typeof s.oripaBonusProgram !== "function") {
      if (statusEl) statusEl.textContent = "선착순 적립금 설정을 불러오지 못했습니다.";
      return;
    }

    s.oripaBonusProgram(id).then(function (b) {
      if (!box.isConnected) return;
      if (b) {
        box.setAttribute("data-bonus-exists", "1");
        if (chip && !keep) chip.checked = b.is_active !== false;
        if (totalIn && !keep) totalIn.value = b.total_slots || 10;
        if (perIn && !keep) perIn.value = commaNum(b.points_per_slot || 0);
        if (resetBtn) resetBtn.disabled = false;
        var left = Math.max(0, b.total_slots - b.awarded_slots);
        if (statusEl) {
          statusEl.hidden = false;
          if (b.is_active) {
            statusEl.textContent = "남은 " + left + "/" + b.total_slots + "구 · " + b.awarded_slots + "구 지급" +
              (left <= 0 ? " · 마감" : "");
          } else {
            statusEl.textContent = "꺼짐 · " + b.awarded_slots + "/" + b.total_slots + "구 지급";
          }
        }
      } else {
        box.setAttribute("data-bonus-exists", "0");
        if (chip && !keep) chip.checked = false;
        if (totalIn && !keep) totalIn.value = 10;
        if (perIn && !keep) perIn.value = commaNum(bonusPointsDefault(bonusPriceOf(scope)));
        if (resetBtn) resetBtn.disabled = true;
        if (statusEl) { statusEl.textContent = ""; statusEl.hidden = true; }
      }
      box.setAttribute("data-bonus-ready", "1");
      if (!keep) {
        syncBonusToggle(chip, box);
        paintBonusPct(scope);
      }
      /* 선착순 ON/OFF 가 서버 값으로 정해졌으니 이벤트 접기/펼치기 상태를 다시 맞춥니다. */
      syncEventGroup(scope);
    });
  }

  function bonusPriceOf(scope) {
    var priceIn = scope ? scope.querySelector('[data-field="price"]') : null;
    if (priceIn) return commaValue(priceIn.value);
    var row = scope ? scope.closest(".prow") : null;
    var id = row ? row.getAttribute("data-id") : "";
    var s = window.APOStore;
    var p = s && s.getProduct && id ? s.getProduct(id) : null;
    return p ? Number(p.price) || 0 : 0;
  }

  function paintBonusPct(scope) {
    var box = scope ? scope.querySelector("[data-bonus-box]") : null;
    if (!box) return;
    var perIn = box.querySelector('[data-field="bonus_points"]');
    var pctEl = box.querySelector("[data-bonus-pct]");
    if (!perIn || !pctEl) return;
    pctEl.textContent = bonusPctText(commaValue(perIn.value), bonusPriceOf(scope));
  }

  /* ── 🏆 상위 힛 3 (방송 현황판 표시 · 상품관리에서 직접 입력) ─────────
     · 순위 1~3: 카드/상품 이름 직접 입력 + 당첨자 회원 실시간 검색(닉네임·이름·번호)
     · 선택한 회원의 닉네임 우선(m.nickname || m.username || m.name)을 저장 → 오버레이에 '✓ 닉네임님 당첨' 표시
     · 선택하지 않거나 [미출현 초기화] → '미출현 · 도전 가능' */
  function topHitRowMarkup(item, rank) {
    var it = item || {};
    var name = String(it.name || "");
    var username = String(it.username || "");
    var won = !!username;
    return (
      '<div class="top-hit' + (won ? " is-won" : "") + '" data-top-hit data-rank="' + rank + '" data-top-hit-username="' + esc(username) + '">' +
      '<div class="top-hit__head">' +
      '<span class="top-hit__rk" aria-hidden="true">' + rank + '</span>' +
      /* 순위 순서 변경 — 1·2·3순위 자리는 그대로 두고 내용(카드명·당첨자)만 이웃 순위와 맞바꿉니다 */
      '<span class="top-hit__move" role="group" aria-label="' + rank + '순위 순서 변경">' +
      '<button class="top-hit__movebtn" type="button" data-top-hit-move="up" aria-label="' + rank + '순위 위로 이동" title="위로 이동"' + (rank <= 1 ? " disabled" : "") + '>▲</button>' +
      '<button class="top-hit__movebtn" type="button" data-top-hit-move="down" aria-label="' + rank + '순위 아래로 이동" title="아래로 이동"' + (rank >= 3 ? " disabled" : "") + '>▼</button>' +
      '</span>' +
      '</div>' +
      '<div class="top-hit__body">' +
      '<label class="pf top-hit__name"><span>' + rank + '순위 카드/상품 이름</span>' +
      '<input type="text" maxlength="60" data-field="top_hit_name" value="' + esc(name) + '" placeholder="예: 리자몽 ex SAR · PSA10" /></label>' +
      '<div class="top-hit__who">' +
      '<div class="top-hit__search">' +
      '<input type="search" data-top-hit-search placeholder="회원 검색 (닉네임·이름·번호)" aria-label="' + rank + '순위 당첨자 회원 검색" autocomplete="off" autocapitalize="off" spellcheck="false" />' +
      '</div>' +
      '<div class="top-hit__picked">' +
      '<span class="top-hit__pickstate" data-top-hit-state>' + (won ? "✓ " + esc(username) + "님 당첨" : "미출현 · 도전 가능") + '</span>' +
      '<button class="btn btn--ghost btn--xs" type="button" data-top-hit-clear>미출현 초기화</button>' +
      '</div>' +
      '<div class="top-hit__results" data-top-hit-results role="listbox" aria-label="검색된 회원" hidden></div>' +
      '</div>' +
      '</div>' +
      '</div>'
    );
  }

  function topHitResultRow(m, idx) {
    /* 닉네임이 있으면 맨 앞(굵게)에 — 닉네임 우선 표시 */
    var top = String(m.nickname || m.name || m.username || "").trim() || "회원";
    var sub = [
      (m.nickname && m.name && m.name !== m.nickname) ? m.name : "",
      m.username ? "아이디 " + memberIdLabel(m) : "",
      m.phone ? phoneText(m.phone) : "",
    ].filter(Boolean).join(" · ");
    return (
      '<button class="top-hit__result" type="button" role="option" data-top-hit-pick="' + idx + '">' +
      '<b>' + esc(top) + '</b>' +
      (sub ? '<span>' + esc(sub) + '</span>' : '') +
      '</button>'
    );
  }

  function topHitsMarkup(p, isExisting) {
    if (!isExisting) {
      return (
        '<div class="oripa-miss" data-top-hits-box data-top-hits-new="1" data-ev-item="tophits">' +
        '<p class="oripa-miss__title">🏆 상위 힛 3</p>' +
        '</div>'
      );
    }
    var list = Array.isArray(p.topHits) ? p.topHits : [];
    /* 기존 데이터(카드/상품 이름이 하나라도 채워져 있음)가 있으면 켜짐 상태로 시작, 모두 비면 꺼짐 */
    var hasData = false;
    for (var k = 0; k < list.length; k++) {
      var nm = list[k] && list[k].name != null ? String(list[k].name).trim() : "";
      if (nm) { hasData = true; break; }
    }
    var rows = "";
    for (var i = 0; i < 3; i++) rows += topHitRowMarkup(list[i] || null, i + 1);
    return (
      '<div class="oripa-miss top-hits" data-top-hits-box data-ev-item="tophits">' +
      '<div class="oripa-miss__head top-hits__head" data-top-hits-head>' +
      '<p class="oripa-miss__title">🏆 상위 힛 3</p>' +
      '<span class="top-hits__tools">' +
      '<button type="button" class="ev-fold" data-top-hits-fold aria-expanded="false">펼치기 ▼</button>' +
      '<input type="checkbox" data-top-hits-toggle data-ev-toggle aria-label="상위 힛 3 켜기/끄기"' + (hasData ? " checked" : "") + ' />' +
      '</span>' +
      '</div>' +
      '<div class="top-hit-list" data-top-hits-body hidden>' + rows + '</div>' +
      '</div>'
    );
  }

  function collectTopHits(box) {
    /* 켜짐/꺼짐 체크박스를 끄면 빈 목록으로 저장 — 방송 현황판에 뜨지 않습니다. */
    var toggle = box ? box.querySelector("[data-top-hits-toggle]") : null;
    if (toggle && !toggle.checked) return [];
    var rows = box ? box.querySelectorAll("[data-top-hit]") : [];
    var out = [];
    for (var i = 0; i < rows.length && out.length < 3; i++) {
      var r = rows[i];
      var nameEl = r.querySelector('[data-field="top_hit_name"]');
      out.push({
        name: String(nameEl ? nameEl.value : "").trim(),
        username: String(r.getAttribute("data-top-hit-username") || "").trim(),
      });
    }
    while (out.length < 3) out.push({ name: "", username: "" });
    return out;
  }

  function saveTopHitsProgram(row, id) {
    var s = window.APOStore;
    var box = row ? row.querySelector("[data-top-hits-box]") : null;
    if (!s || typeof s.saveOripaTopHits !== "function" || !box || !id) return Promise.resolve(null);
    if (box.getAttribute("data-top-hits-new") === "1") return Promise.resolve(null);
    return s.saveOripaTopHits(id, collectTopHits(box));
  }

  function topHitSetPick(row, username) {
    if (!row) return;
    username = String(username || "").trim();
    row.setAttribute("data-top-hit-username", username);
    row.classList.toggle("is-won", !!username);
    var st = row.querySelector("[data-top-hit-state]");
    if (st) st.textContent = username ? ("✓ " + username + "님 당첨") : "미출현 · 도전 가능";
    var res = row.querySelector("[data-top-hit-results]");
    if (res) { res.hidden = true; res.innerHTML = ""; res._list = null; }
    var src = row.querySelector("[data-top-hit-search]");
    if (src) {
      if (src._timer) { clearTimeout(src._timer); src._timer = 0; }
      src._seq = (src._seq || 0) + 1;
      src._activeQ = ""; src._inflightQ = ""; src._doneQ = ""; src._doneAt = 0;
      src.value = "";
      try { if (document.activeElement === src) src.blur(); } catch (e) {}
    }
  }

  /* 상위 힛 3 — 순서 이동(▲/▼)
     · 1·2·3순위 뱃지와 라벨은 순위 자리에 그대로 두고, 그 안의 내용
       (카드/상품 이름, 당첨자 닉네임·상태 배지·data-top-hit-username, 검색칸)만 이웃 순위와 맞바꿉니다.
     · 검색 드롭다운은 닫고 검색칸 타이머·상태를 초기화합니다.
     · 바뀐 순서는 상품 [저장] 때 collectTopHits 가 DOM 순서대로 읽어 저장합니다. */
  function closeTopHitSearch(row) {
    if (!row) return;
    var res = row.querySelector("[data-top-hit-results]");
    if (res) { res.hidden = true; res.innerHTML = ""; res._list = null; }
    var src = row.querySelector("[data-top-hit-search]");
    if (src) {
      if (src._timer) { clearTimeout(src._timer); src._timer = 0; }
      src._seq = (src._seq || 0) + 1;
      src._activeQ = ""; src._inflightQ = ""; src._doneQ = ""; src._doneAt = 0;
      src.value = "";
      try { if (document.activeElement === src) src.blur(); } catch (e) {}
    }
  }

  function paintTopHitMoveButtons(box) {
    if (!box) return;
    var rows = box.querySelectorAll("[data-top-hit]");
    for (var i = 0; i < rows.length; i++) {
      var up = rows[i].querySelector('[data-top-hit-move="up"]');
      var down = rows[i].querySelector('[data-top-hit-move="down"]');
      if (up) up.disabled = (i === 0);
      if (down) down.disabled = (i === rows.length - 1);
    }
  }

  function topHitMove(btn) {
    var row = btn ? btn.closest("[data-top-hit]") : null;
    var list = row ? row.parentNode : null;
    if (!row || !list) return;
    var box = list.closest ? list.closest("[data-top-hits-box]") : null;
    var rows = Array.prototype.slice.call(list.querySelectorAll("[data-top-hit]"));
    var i = rows.indexOf(row);
    if (i < 0) return;
    var j = i + (btn.getAttribute("data-top-hit-move") === "up" ? -1 : 1);
    if (j < 0 || j >= rows.length) return;
    var a = rows[i], b = rows[j];
    var aName = a.querySelector('[data-field="top_hit_name"]');
    var bName = b.querySelector('[data-field="top_hit_name"]');
    var aVal = aName ? aName.value : "";
    var bVal = bName ? bName.value : "";
    var aUser = String(a.getAttribute("data-top-hit-username") || "").trim();
    var bUser = String(b.getAttribute("data-top-hit-username") || "").trim();
    /* 내용 맞바꿈 — 이름 입력값 + 당첨자(닉네임·상태 배지) */
    if (aName) aName.value = bVal;
    if (bName) bName.value = aVal;
    topHitSetPick(a, bUser);
    topHitSetPick(b, aUser);
    /* 뱃지·라벨·접근성 이름·data-rank 는 DOM 순위 자리에 맞춰 다시 확인 */
    for (var k = 0; k < rows.length; k++) {
      var n = k + 1;
      rows[k].setAttribute("data-rank", String(n));
      var rk = rows[k].querySelector(".top-hit__rk");
      if (rk) rk.textContent = String(n);
      var lbl = rows[k].querySelector(".top-hit__name > span");
      if (lbl) lbl.textContent = n + "순위 카드/상품 이름";
      var grp = rows[k].querySelector(".top-hit__move");
      if (grp) grp.setAttribute("aria-label", n + "순위 순서 변경");
      var src = rows[k].querySelector("[data-top-hit-search]");
      if (src) src.setAttribute("aria-label", n + "순위 당첨자 회원 검색");
      var upB = rows[k].querySelector('[data-top-hit-move="up"]');
      var dnB = rows[k].querySelector('[data-top-hit-move="down"]');
      if (upB) upB.setAttribute("aria-label", n + "순위 위로 이동");
      if (dnB) dnB.setAttribute("aria-label", n + "순위 아래로 이동");
    }
    /* 옮기지 않은 칸에 열려 있던 검색 드롭다운도 닫아 둡니다. */
    for (var m = 0; m < rows.length; m++) {
      if (rows[m] !== a && rows[m] !== b) closeTopHitSearch(rows[m]);
    }
    paintTopHitMoveButtons(box || list);
  }

  function topHitPick(btn) {
    var res = btn ? btn.closest("[data-top-hit-results]") : null;
    var row = btn ? btn.closest("[data-top-hit]") : null;
    var list = (res && res._list) || [];
    var m = list[Number(btn.getAttribute("data-top-hit-pick"))];
    if (!row || !m) return;
    /* 닉네임 우선 — 사이트 아이디가 비어 있는 카카오 회원도 닉네임으로 바로 들어간다 */
    topHitSetPick(row, String(m.nickname || m.username || m.name || "").trim());
  }

  var TOP_HIT_SEARCH_DEBOUNCE = 150;

  /* 상위 힛 3 — 당첨자 회원 실시간 검색
     · 안드로이드 한글 조합 중(밑줄 상태, e.isComposing)에도 멈추지 않고 검색합니다.
       입력칸(input.value)은 읽기만 하므로 조합 중에도 IME 가 깨지지 않습니다.
     · 이미 받아 둔 회원 목록(manageFilterPool)에 있으면 기다리지 않고 즉시 걸러 먼저 보여 주고,
       150ms 멈추면 서버(admin_list_member_points) 결과로 최신화합니다.
     · 같은 검색어로 방금 검색을 예약·진행·완료했으면 다시 묻지 않습니다
       (조합 중 input 뒤 곧바로 오는 compositionend 의 중복 호출 방지). */
  function onTopHitSearchInput(input) {
    var row = input ? input.closest("[data-top-hit]") : null;
    var res = row ? row.querySelector("[data-top-hit-results]") : null;
    if (!res) return;
    var q = String(input.value || "").trim();
    if (input._timer) { clearTimeout(input._timer); input._timer = 0; }
    if (!q) {
      input._seq = (input._seq || 0) + 1;
      input._activeQ = ""; input._inflightQ = ""; input._doneQ = ""; input._doneAt = 0;
      res.hidden = true; res.innerHTML = ""; res._list = null;
      return;
    }
    if (q === input._activeQ) {
      if (input._timer) return;                         /* 이미 같은 q 로 예약됨 */
      if (input._inflightQ === q) return;               /* 이미 같은 q 로 서버 검색 중 */
      if (input._doneQ === q && Date.now() - (input._doneAt || 0) < 2000) return; /* 방금 완료 */
    }
    var seq = (input._seq = (input._seq || 0) + 1);
    input._activeQ = q; input._inflightQ = ""; input._doneQ = ""; input._doneAt = 0;

    /* 1) 이미 받아 둔 회원 목록이 있으면 즉시 로컬 필터 — 체감 0ms */
    var pool = manageFilterPool();
    if (pool.length) {
      var local = filterManageList(pool, q).slice(0, 8);
      if (local.length) {
        res._list = local;
        res.innerHTML = local.map(function (m, i) { return topHitResultRow(m, i); }).join("");
        res.hidden = false;
      }
    }

    /* 2) 150ms 멈추면 서버 검색 결과로 최신화 (로컬에 없어도 여기서 결과가 뜹니다) */
    input._timer = setTimeout(function () {
      input._timer = 0;
      var s = window.APOStore;
      if (!s || typeof s.listMemberPoints !== "function" || s.isDemo()) return;
      input._inflightQ = q;
      s.listMemberPoints(q).then(function (list) {
        if (input._seq !== seq) return;
        if (String(input.value || "").trim() !== q) return;
        input._inflightQ = "";
        input._doneQ = q;
        input._doneAt = Date.now();
        list = Array.isArray(list) ? list.slice(0, 8) : [];
        res._list = list;
        if (!list.length) {
          res.innerHTML = '<p class="top-hit__nores">‘' + esc(q) + '’ 와 맞는 회원이 없습니다.</p>';
          res.hidden = false;
          return;
        }
        res.innerHTML = list.map(function (m, i) { return topHitResultRow(m, i); }).join("");
        res.hidden = false;
      }).catch(function () {
        if (input._seq === seq) input._inflightQ = "";
        /* 일시 오류 — 이미 걸러 둔 로컬 결과를 그대로 둡니다. */
      });
    }, TOP_HIT_SEARCH_DEBOUNCE);
  }

  /* 오리파 시작 번호 입력칸 — 재고 바로 아래에 붙습니다. (새 상품 기본값 1) */
  function startNoFieldMarkup(isNew, value, visible) {
    var n = Math.max(1, Math.floor(Number(value) || 1));
    return (
      '<label class="pf" data-start-no-box' + (visible ? '' : ' hidden') + '>' +
      '<span>시작 번호</span>' +
      '<input type="number" inputmode="numeric" min="1" max="99999" step="1"' +
      (isNew ? ' id="npStartNo"' : ' data-field="oripa_start_no"') +
      ' value="' + n + '" />' +
      '</label>'
    );
  }

  /* 재고 · 시작 번호로 만든 번호판 범위 문구 — 예: "총 30구 (15~44번)" */
  function seatRangeText(count, startNo) {
    var n = Math.max(0, Math.floor(Number(count) || 0));
    var s = Math.max(1, Math.floor(Number(startNo) || 1));
    if (n <= 0) return "";
    return "총 " + n + "구 (" + s + "~" + (s + n - 1) + "번)";
  }

  /* 오리파 당첨 구수 안내 — 꽝 구수와 당첨 확률을 실시간 계산 */
  function winSlotsNoteText(total, win) {
    total = Math.max(0, Math.floor(Number(total) || 0));
    win = Math.max(0, Math.floor(Number(win) || 0));
    if (total <= 0) return "총 구수를 먼저 정하면 꽝 구수·확률이 계산됩니다.";
    if (win > total) return "⚠ 당첨 구수가 총 구수(" + total + "구)보다 큽니다. " + total + "구 이하로 넣어 주세요.";
    var pct = Math.round((win / total) * 10000) / 100;
    return "꽝 " + (total - win) + "구 · 당첨 " + pct + "%";
  }

  /* 오리파 당첨 구수 칸(input)과 아래 안내문을 현재 총 구수에 맞춰 다시 그립니다.
     scope: 상품 수정 행(.prow) 또는 새 상품 폼(#newProductForm) */
  function paintWinSlotsNote(scope) {
    if (!scope || !scope.querySelector) return;
    var winInput = scope.querySelector('#npWinSlots, [data-field="oripa_win_slots"]');
    var note = scope.querySelector("[data-win-slots-note]");
    if (!winInput || !note) return;
    var total = 0;
    if (scope.querySelector("#npWinSlots")) {
      var stockEl = $("npStock");
      total = Math.floor(Number(String(stockEl ? stockEl.value : "").replace(/[^0-9]/g, "")) || 0);
    } else {
      var totalEl = scope.querySelector('[data-field="total_slots"]');
      if (totalEl) total = Math.floor(Number(String(totalEl.value).replace(/[^0-9]/g, "")) || 0);
      if (total <= 0) {
        var stockIn = scope.querySelector('[data-field="stock"]');
        if (stockIn) total = Math.floor(Number(String(stockIn.value).replace(/[^0-9]/g, "")) || 0);
      }
    }
    total = Math.min(total, 500);
    var win = Math.floor(Number(String(winInput.value).replace(/[^0-9]/g, "")) || 0);
    note.textContent = winSlotsNoteText(total, win);
    note.classList.toggle("is-warn", total > 0 && win > total);
  }

  /* 오리파 총 구수 · 번호판 현황 */
  function oripaBoxMarkup(p) {
    var total = Number(p.totalSlots) || 0;
    var winSlots = (p.winSlots == null) ? 1 : Math.max(0, Math.floor(Number(p.winSlots) || 0));
    var startNo = Math.max(1, Math.floor(Number(p.startNo) || 1));
    var show = p.type === "oripa";
    var isExisting = !!p.id;
    var missOn = p.missRewardEnabled !== false;
    var missAmt = Number(p.missRewardAmount);
    if (!isFinite(missAmt) || missAmt < 0) missAmt = MISS_DEFAULT_AMOUNT;
    var missReady = (function () {
      var s = window.APOStore;
      if (!s) return false;
      if (s.isDemo && s.isDemo()) return true;
      return !!(s.missRewardReady && s.missRewardReady());
    })();
    return (
      '<div class="pf pf--wide oripa-box" data-oripa-box' + (show ? "" : " hidden") + '>' +
      '<p class="oripa-box__title">오리파 번호판</p>' +
      '<div class="ev-group" data-ev-group data-ev-open="0">' +
      missRewardMarkup(missOn, missAmt, missReady) +
      bonusProgramMarkup(p, isExisting) +
      hitRewardMarkup(p, isExisting) +
      topHitsMarkup(p, isExisting) +
      '<button type="button" class="ev-more" data-ev-more hidden aria-expanded="false">이벤트 설정 펼치기 ▼</button>' +
      '</div>' +
      roundSalesMarkup(isExisting) +
      '<div class="oripa-box__row">' +
      (isExisting
        ? '<label class="pf"><span>총 구수(번호판)</span>' +
          '<input type="number" inputmode="numeric" min="1" max="500" step="1" data-field="total_slots" value="' +
          (total > 0 ? total : 1) + '" />' +
          '</label>' +
          '<div class="oripa-box__range">' +
          '<p class="oripa-miss__readonly" data-seat-total>' +
          (total > 0 ? seatRangeText(total, startNo) : "번호판이 아직 없습니다") +
          '</p>' +
          '<button class="btn btn--ghost btn--xs oripa-box__reset" type="button" data-round-reset>새 회차 초기화</button>' +
          '</div>'
        : '<div class="pf"><span>번호판 범위</span>' +
          '<p class="oripa-miss__readonly" data-seat-total>' +
          (total > 0 ? seatRangeText(total, startNo) : "새 상품은 재고 수만큼 시작 번호부터 만들어집니다") +
          '</p></div>') +
      '<label class="pf oripa-box__win"><span>당첨 구수</span>' +
      '<input type="number" inputmode="numeric" min="0" max="500" step="1" ' +
      (isExisting ? 'data-field="oripa_win_slots"' : 'id="npWinSlots"') +
      ' value="' + winSlots + '" />' +
      '<span class="pf__note" data-win-slots-note>' +
      esc(winSlotsNoteText(isExisting ? total : 0, winSlots)) +
      '</span></label>' +
      "</div>" +
      '<div class="oripa-seats" data-seat-map hidden></div>' +
      "</div>"
    );
  }

  /* 이번 회차 결제금액 — [새 회차 초기화] 이후 쌓인 그 상품 몫의 결제액.
     값은 서버(admin_oripa_round_stats)가 세고, 여기서는 자리(칸)만 만듭니다. */
  function roundSalesMarkup(isExisting) {
    if (!isExisting) return "";
    return (
      '<div class="oripa-round" data-round-box>' +
      '<div class="oripa-round__head">' +
      '<span class="oripa-round__title">이번 회차 결제금액</span>' +
      '<em class="oripa-round__round" data-round-round></em>' +
      "</div>" +
      '<b class="oripa-round__amount" data-round-amount>불러오는 중…</b>' +
      '<p class="oripa-round__meta" data-round-meta></p>' +
      "</div>"
    );
  }

  /* 카드(접힌 상태)에도 한 줄로 보이는 이번 회차 결제금액 표 — 값은 paintRoundStats 가 채웁니다. */
  function roundPillMarkup(p) {
    if (!p || p.type !== "oripa" || !p.id) return "";
    return '<span class="prow__round" data-round-pill hidden></span>';
  }

  /* ── 이번 회차 결제금액 (상품 관리 · 오리파) ──────────────
     · 회차 기준: products.oripa_round_reset_at — [새 회차 초기화] 때 now() 로 밀립니다.
       그래서 초기화를 누르면 카드 금액이 바로 ₩0 부터 다시 쌓입니다.
     · 세는 주문: 입금완료·개봉완료·배송준비중·배송완료 (주문 관리 '확정 매출 합계'와 같은 기준).
     · 금액: 실결제(포인트·쿠폰 반영, 배송비 제외)를 크게, 정가·구수·건수·포인트 결제를 아래 줄에. */
  var roundStats = { at: 0, busy: false, again: false, byId: {} };

  function paintRoundStatsRow(row, stat) {
    if (!row) return;
    var pill = row.querySelector("[data-round-pill]");
    var box = row.querySelector("[data-round-box]");
    var has = !!stat;
    var num = function (v) { return Math.round(Number(v) || 0); };
    var paid = has ? num(stat.paid) : 0;
    var gross = has ? num(stat.gross) : 0;
    var points = has ? num(stat.points) : 0;
    var slots = has ? num(stat.slots) : 0;
    var orders = has ? num(stat.orders) : 0;
    if (pill) {
      pill.hidden = !has;
      if (has) {
        pill.innerHTML =
          "<em>이번 회차 결제</em> <b>" + esc(won(paid)) + "</b>" +
          (slots > 0 ? ' <span>' + slots + "구</span>" : "");
      }
    }
    if (!box) return;
    box.hidden = !has;
    if (!has) return;
    var roundEl = box.querySelector("[data-round-round]");
    var amtEl = box.querySelector("[data-round-amount]");
    var metaEl = box.querySelector("[data-round-meta]");
    var noteEl = box.querySelector("[data-round-note]");
    if (roundEl) {
      roundEl.textContent = (num(stat.round_no) || 1) + "회차" + (stat.reset_at ? "" : " · 처음부터");
    }
    if (amtEl) amtEl.textContent = won(paid);
    if (metaEl) {
      metaEl.textContent = slots > 0
        ? ("정가 " + won(gross) + " · " + slots + "구" + (orders > 0 ? " · " + orders + "건" : "") +
           (points > 0 ? " · 포인트 결제 " + won(points) : ""))
        : "이번 회차 주문이 아직 없습니다.";
    }
    if (noteEl) {
      var when = stat.reset_at ? bonusStartedText(stat.reset_at) + " [새 회차 초기화] 이후" : "처음부터 누적";
      noteEl.textContent = when + " · 입금완료·개봉완료·배송준비중·배송완료 주문 합계";
    }
  }

  function paintRoundStats() {
    var host = $("stockList");
    if (!host) return;
    var rows = host.querySelectorAll(".prow[data-id]");
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].getAttribute("data-id");
      paintRoundStatsRow(rows[i], roundStats.byId[id]);
    }
  }

  /* 서버에서 이번 회차 금액을 새로 읽어 카드에 칠합니다.
     id 없이 부르면 오리파 전체를 요청 1번으로, id 를 주면 그 상품만(초기화·복구 직후) 읽습니다.
     짧은 시간에 여러 번 불려도 8초 안에서는 마지막 값을 그대로 씁니다. */
  function loadRoundStats(id, force) {
    var s = window.APOStore;
    if (!s || typeof s.oripaRoundStats !== "function" || !loggedIn() || !dbMode()) return;
    var pid = id ? String(id) : null;
    if (!force && roundStats.at && Date.now() - roundStats.at < 8000) {
      paintRoundStats();
      return;
    }
    if (roundStats.busy) { roundStats.again = true; return; }
    roundStats.busy = true;
    s.oripaRoundStats(pid).then(function (list) {
      roundStats.busy = false;
      if (list == null) {
        /* 패치 전 DB — 금액 줄을 숨기고 그대로 둡니다. */
        roundStats.byId = {};
        paintRoundStats();
        return;
      }
      roundStats.at = Date.now();
      (list || []).forEach(function (x) {
        if (x && x.product_id) roundStats.byId[x.product_id] = x;
      });
      paintRoundStats();
      if (roundStats.again) {
        roundStats.again = false;
        loadRoundStats(null, true);
      }
    }, function () {
      /* 서버가 잠깐 막혀도 화면은 그대로 — 다음 새로고침에서 다시 읽습니다. */
      roundStats.busy = false;
      roundStats.at = 0;
    });
  }

  /* 번호판 현황(읽기 전용 그리드) — 서버가 준 실제 번호(시작~끝)를 그대로 그립니다. */
  function loadSeatMap(scope, id, opts) {
    var s = window.APOStore;
    if (!s || !s.getOripaBoard || !scope || !id) return;
    var statusEl = scope.querySelector("[data-seat-status]");
    var mapEl = scope.querySelector("[data-seat-map]");
    var totalEl = scope.querySelector("[data-seat-total]");
    /* 번호판이 아직 없는 오리파도 적립금 카드는 지금 설정을 보여 줍니다. */
    loadBonusProgram(scope, id, opts);
    /* 이번 회차 결제금액 — 수정 폼을 열 때도 최신 값을 칠합니다. */
    loadRoundStats(id);
    s.getOripaBoard(id).then(function (b) {
      if (!mapEl) return;
      if (!b || !b.ready) {
        mapEl.hidden = true;
        if (statusEl) statusEl.textContent = "아직 번호판이 없습니다. [재고] 수만큼 저장하면 [시작 번호]부터 만들어집니다.";
        return;
      }
      var pick = {};
      var c = { available: 0, held: 0, sold: 0 };
      var nums = [];
      (b.seats || []).forEach(function (x) {
        var n = Math.floor(Number(x.n) || 0);
        if (n <= 0) return;
        pick[n] = x.s || "available";
        nums.push(n);
        if (c[x.s] == null) c[x.s] = 0;
        c[x.s]++;
      });
      nums.sort(function (a, b2) { return a - b2; });
      var total = Number(b.total_slots) || nums.length || 0;
      var startNo = nums.length ? nums[0] : Math.max(1, Math.floor(Number(b.start_no) || 1));
      var html = "";
      if (nums.length) {
        nums.forEach(function (n) {
          html += '<span data-s="' + (pick[n] || "available") + '" data-n="' + n + '">' + n + "</span>";
        });
      } else {
        for (var n2 = startNo; n2 < startNo + total; n2++) {
          html += '<span data-s="available" data-n="' + n2 + '">' + n2 + "</span>";
        }
      }
      mapEl.innerHTML = html || '<span class="oripa-seats__empty">번호판이 비어 있습니다.</span>';
      /* 팔린 번호를 누르면 그 번호만 다시 판매 가능으로 복구합니다. */
      if (!mapEl._restoreBound) {
        mapEl._restoreBound = true;
        mapEl.addEventListener("click", function (ev) {
          var cell = ev.target && ev.target.closest ? ev.target.closest("span[data-n]") : null;
          if (!cell || cell.getAttribute("data-s") !== "sold") return;
          var hostRow = mapEl.closest(".prow");
          var pid = hostRow ? hostRow.getAttribute("data-id") : "";
          var seatNo = Math.floor(Number(cell.getAttribute("data-n")) || 0);
          if (!pid || seatNo < 1) return;
          askRestoreSeat(pid, seatNo, hostRow);
        });
      }
      /* 51구 이상은 미리보기가 길어지지 않게 접어서(스크롤) 보여줍니다. */
      mapEl.classList.toggle("is-scroll", total > 50);
      mapEl.hidden = false;
      if (totalEl) totalEl.textContent = seatRangeText(total, startNo);
      if (statusEl) {
        statusEl.textContent = seatRangeText(total, startNo) + " · 판매가능 " + (c.available || 0) +
          " · 입금대기 " + (c.held || 0) + " · 팔린 번호 " + (c.sold || 0);
      }
      /* 같은 상품을 보고 있으니, 선착순 적립금 카드의 현재 진행률도 함께 새로 읽습니다. */
      loadBonusProgram(scope, id, opts);
    });
  }

  function toggleOripaBox(scope, isOripa) {
    var box = scope ? scope.querySelector("[data-oripa-box]") : null;
    if (box) box.hidden = !isOripa;
    var startBox = scope ? scope.querySelector("[data-start-no-box]") : null;
    if (startBox) startBox.hidden = !isOripa;
  }

  /* ── 유틸 ─────────────────────────────────────────────── */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function won(n) {
    return "₩" + (Number(n) || 0).toLocaleString("ko-KR");
  }

  function pts(n) {
    return (Number(n) || 0).toLocaleString("ko-KR") + "P";
  }

  function digits(s) {
    return String(s == null ? "" : s).replace(/[^0-9]/g, "");
  }

  /* 적립률(%) 표기 — 2 / 2.5 / 3.25 */
  function rateText(v) {
    var n = Number(v);
    if (!isFinite(n)) return "0";
    return String(Math.round(n * 100) / 100);
  }

  /* 상점 기본 적립률 (새 상품 폼 기본값) */
  function shopRateText() {
    var s = window.APOStore;
    var r = s && s.pointRate ? Number(s.pointRate()) : 2;
    return isFinite(r) && r >= 0 ? rateText(r) : "2";
  }

  /* 적립금 지급 ON/OFF — 상품마다 따로 정하던 적립률(%) 칸은 없앴습니다.
     적립률은 언제나 [회원 관리] 탭의 기본 적립률(계좌이체 · 카드결제 등급별)만 따릅니다. */
  function earnFieldMarkup(boxAttr, on) {
    var checked = on !== false;
    return (
      '<div class="pf pf--wide">' +
      '<div class="pf__check">' +
      '<label class="pf__earn"><input type="checkbox" ' + (checked ? "checked " : "") + boxAttr + " />" +
      " <span>적립금 지급</span></label>" +
      "</div>" +
      "</div>"
    );
  }

  /* 이 기능이 지금 DB에서 쓸 수 있는지 (테스트 모드에서는 항상 가능) */
  function dbFeature(name) {
    var s = window.APOStore;
    if (!s) return false;
    if (s.isDemo()) return true;
    if (!s.dbHas) return false;
    return !!s.dbHas(name);
  }

  function phoneText(v) {
    var d = digits(v);
    if (d.length === 11) return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
    if (d.length === 10) return d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
    return d;
  }

  /* 회원 아이디 표시 — 카카오 등 소셜로 가입해 사이트 아이디가 없는 회원은
     DB(admin_list_member_points)가 username 에 카카오 계정 이메일/식별자를 넣어 내려 준다.
     이메일처럼 보이면 뒤에 (카카오) 를 붙여 사이트 아이디와 구분한다. */
  function memberIdLabel(m) {
    var u = String((m && m.username) || "").trim();
    if (!u) return "";
    var p = String((m && m.provider) || "").toLowerCase();
    if (p && p !== "email" && u.toLowerCase().indexOf(p) !== 0) {
      return u + " (" + (p === "kakao" ? "카카오" : p) + ")";
    }
    return u;
  }

  function stamp(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "." + p(d.getMonth() + 1) + "." + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function toast(msg, kind) {
    var stack = $("toastStack");
    if (!stack) return;
    var el = document.createElement("div");
    el.className = "toast toast--" + (kind || "info");
    el.setAttribute("role", kind === "warn" ? "alert" : "status");
    el.innerHTML =
      '<span class="toast__icon" aria-hidden="true">' +
      (kind === "ok" ? "✅" : kind === "warn" ? "⚠️" : "💬") + "</span>" +
      '<span class="toast__msg">' + esc(msg) + "</span>";
    stack.appendChild(el);
    setTimeout(function () {
      el.classList.add("toast--out");
      setTimeout(function () { el.remove(); }, 260);
    }, kind === "warn" ? 4200 : 2600);
  }

  /* ============================================================
     로그인 · 잠금 — Supabase Auth(이메일 + 비밀번호)
     ============================================================ */
  function store() { return window.APOStore; }

  function dbMode() {
    var s = store();
    return !!s && !s.isDemo();
  }

  function loggedIn() {
    var s = store();
    if (!s) return false;
    return s.isDemo() ? s.isUnlocked() : s.isAdminSession();
  }

  function setLockMessage(message) {
    var err = $("lockError");
    if (!err) return;
    err.textContent = message || "";
    err.hidden = !message;
  }

  function showHeaderUser(user) {
    var el = $("whoami");
    if (!el) return;
    var email = user && user.email ? String(user.email) : "";
    el.textContent = email;
    el.hidden = !email;
  }

  function showApp(user) {
    var loading = $("adminLoading");
    if (loading) loading.hidden = true;
    $("adminLock").hidden = true;
    $("adminApp").hidden = false;
    var out = $("logoutBtn");
    if (out) {
      out.hidden = false;
      out.textContent = dbMode() ? "로그아웃" : "잠금";
    }
    showHeaderUser(user);
    loadAll();
  }

  function showLock(message) {
    var loading = $("adminLoading");
    if (loading) loading.hidden = true;
    $("adminApp").hidden = true;
    $("adminLock").hidden = false;
    $("logoutBtn").hidden = true;
    showHeaderUser(null);
    orders = [];
    setLockMessage(message);
    var inline = $("logoutInline");
    if (inline) inline.hidden = true;
    var pw = $("adminPassword");
    if (pw) pw.value = "";
    if (dbMode()) {
      var mail = $("adminEmail");
      if (mail) mail.focus();
    }
  }

  /* 로그인은 됐지만 관리자 권한(app_metadata.role)이 없는 계정 */
  function showNoAdmin(user, message) {
    var email = user && user.email ? String(user.email) : "";
    var msg = message || ("관리자 권한이 없는 계정입니다." + (email ? " (" + email + ")" : ""));
    showLock(msg);
    var inline = $("logoutInline");
    if (inline) inline.hidden = false;
  }

  function setLoginBusy(on) {
    var btn = $("loginBtn");
    if (!btn) return;
    btn.disabled = !!on;
    btn.textContent = on ? "로그인 중…" : "로그인";
  }

  /* DB 모드 = 이메일 로그인 / 테스트 모드 = 로컬 열기 */
  function applyLockMode() {
    var demo = !dbMode();
    var form = $("loginForm");
    var demoBox = $("demoLock");
    var desc = $("lockDesc");
    var hint = $("lockHint");
    if (form) form.hidden = demo;
    if (demoBox) demoBox.hidden = !demo;
    if (desc) desc.hidden = demo;
    if (hint) hint.hidden = demo;
  }

  function doLogout() {
    var s = store();
    if (!s) return;
    var demo = !dbMode();
    /* 테스트 모드 = DB 로그인이 없으므로 예전처럼 화면만 잠깐 잠깁니다. */
    if (demo) {
      showLock("");
      s.signOut().then(function () {
        setLockMessage("");
        toast("잠겼습니다.", "ok");
      });
      return;
    }
    /* [로그아웃] → 로그인이 풀린 뒤 곧바로 손님 사이트 로그인 창(?login=1)으로 이동합니다.
       (관리자 로그인 화면을 다시 보여 주지 않고, [사이트로]를 따로 누를 필요도 없게) */
    setOrderState("");
    s.signOut().then(function () {
      setLockMessage("");
      try {
        location.replace("./?login=1");
        return;
      } catch (e) { /* 아주 오래된 브라우저 */ }
      location.href = "./?login=1";
    }, function (err) {
      toast((err && err.message) || "로그아웃하지 못했습니다.", "warn");
      setTimeout(function () { location.reload(); }, 900);
    });
  }

  function doLogin(email, password) {
    var s = store();
    if (!s) return;
    setLockMessage("");
    setLoginBusy(true);
    s.signIn(email, password)
      .then(function (res) {
        setLoginBusy(false);
        if (!res || !res.isAdmin) {
          showNoAdmin(res && res.user, "관리자 권한이 없는 계정입니다. 다른 계정으로 로그인하거나 로그아웃해 주세요.");
          return;
        }
        var hint = $("lockHint");
        if (hint) hint.hidden = false;
        showApp(res.user);
        toast("로그인했습니다.", "ok");
      })
      .catch(function (err) {
        setLoginBusy(false);
        setLockMessage((err && err.message) || "로그인하지 못했습니다.");
        var pw = $("adminPassword");
        if (pw) { pw.value = ""; pw.focus(); }
      });
  }

  function isAuthProblem(msg) {
    return /관리자|권한|JWT|jwt|토큰|token|세션|로그인|permission|not authorized/i.test(String(msg || ""));
  }

  /* ── 테스트 모드 안내 ─────────────────────────────────── */
  function renderModeBanner() {
    var s = window.APOStore;
    var banner = $("demoBanner");
    var text = $("demoBannerText");
    if (!s || !banner) return;
    /* 주문 없을 때 안내 문구도 모드에 맞춥니다. */
    var emptyDesc = $("orderEmptyDesc");
    if (emptyDesc) {
      emptyDesc.textContent = s.isDemo()
        ? "손님이 주문하면 이곳에 바로 표시됩니다. (같은 브라우저 테스트 모드 기준)"
        : "손님이 주문하면 이곳에 바로 표시됩니다. (실시간 DB 기준)";
    }
    if (s.isDemo()) {
      if (text) {
        text.textContent = s.dbError() && s.configured
          ? "DB에 연결하지 못해 테스트 모드로 동작 중입니다. 주문은 이 브라우저에만 저장됩니다."
          : "DB 연동 전 테스트 모드입니다. 주문은 이 브라우저(localStorage)에만 저장되며, 같은 브라우저에서 연 사이트의 주문이 표시됩니다.";
      }
      banner.setAttribute("data-state", s.dbError() && s.configured ? "error" : "demo");
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  /* ── 주문 목록 ────────────────────────────────────────── */
  /* 자동 새로고침: 상태 변경·탭 전환 뒤 최신 주문을 다시 불러옵니다.
     연타해도 요청은 한 번만 돌고, 불러오는 중에 들어온 요청은 끝난 뒤
     한 번만 이어 받아 화면을 최신 상태로 맞춥니다(중복 요청·깜빡임 방지). */
  var orderLoadInFlight = null;   /* 지금 돌고 있는 요청 */
  var orderLoadAgain = null;      /* 그 요청이 끝난 뒤 이어 붙일 요청 */
  var orderLoadedAt = 0;          /* 마지막으로 목록을 받은 시각 */

  function markOrdersBusy(on) {
    busy = !!on;
    var list = $("orderList");
    if (list) list.setAttribute("aria-busy", on ? "true" : "false");
  }

  function loadOrders() {
    var s = window.APOStore;
    if (!s) return Promise.resolve([]);

    /* 이미 불러오는 중이면: 새 요청은 하나만 예약해 두고 그 결과를 돌려줍니다. */
    if (orderLoadInFlight) {
      if (!orderLoadAgain) {
        var runAgain = function () {
          orderLoadAgain = null;
          return loadOrders();
        };
        orderLoadAgain = orderLoadInFlight.then(runAgain, runAgain);
      }
      return orderLoadAgain;
    }

    markOrdersBusy(true);
    var p = s.listOrders()
      .then(function (list) {
        orders = list || [];
        orders.sort(function (a, b) {
          return new Date(b.created_at) - new Date(a.created_at);
        });
        orderLoadedAt = Date.now();
        hitSeatIndex = buildHitSeatIndex(orders);
        renderOrders();
        return orders;
      })
      .catch(function (err) {
        var msg = (err && err.message) || "주문을 불러오지 못했습니다.";
        toast(msg, "warn");
        if (isAuthProblem(msg)) showLock(msg);
        return [];
      })
      .then(function (v) { orderLoadInFlight = null; markOrdersBusy(false); return v; });

    orderLoadInFlight = p;
    return p;
  }

  function statusPill(status) {
    var s = STATUS[status] || STATUS.pending_payment;
    return '<span class="status-pill" data-status="' + esc(s.cls) + '">' + esc(s.label) + "</span>";
  }

  function orderActions(o) {
    var no = esc(o.order_no);
    var card = o.payment_method === "card";
    var isOripa = (Number(o.oripa_qty) || 0) > 0;
    /* 숨긴 주문: 다시 보이기 (숨김 해제) — 이미 숨긴 주문에는 목록에서 숨기기 버튼을 다시 내지 않습니다. */
    var isHidden = o.admin_hidden === true;
    var unhide = isHidden
      ? '<button class="btn btn--gold btn--xs" type="button" data-act="unhide" data-no="' + no + '">다시 보이기</button>'
      : "";
    var hideBtn = isHidden
      ? ""
      : '<button class="btn btn--ghost btn--xs" type="button" data-act="hide" data-no="' + no + '">목록에서 숨기기</button>';
    var hidePrimaryBtn = isHidden
      ? ""
      : '<button class="btn btn--ghost btn--xs aorder__primary" type="button" data-act="hide" data-no="' + no + '">목록에서 숨기기</button>';
    var cardCancel = '<button class="btn btn--danger btn--xs" type="button" data-card-cancel="' + no + '">카드결제 취소·환불</button>';
    var cancelBtn = card
      ? cardCancel
      : '<button class="btn btn--danger btn--xs" type="button" data-act="cancelled" data-no="' + no + '">주문 취소(재고복구)</button>';
    var prepBtn = '<button class="btn btn--ghost btn--xs aorder__primary" type="button" data-act="preparing" data-no="' + no + '">배송준비중</button>';
    var shipBtn = '<button class="btn btn--ghost btn--xs aorder__primary" type="button" data-act="shipped" data-no="' + no + '">배송완료</button>';
    var openBtn = '<button class="btn btn--gold btn--xs aorder__primary" type="button" data-act="opened" data-no="' + no + '">개봉완료</button>';
    /* 오리파 주문 중 꽝 적립금(보상)이 없는 주문 — [개봉완료]만 누르면 적립금 없이 넘어갑니다.
       보상 칸이 비어 저장된 주문도 주문 줄에 꽝 적립금이 켜진 오리파가 있으면 꽝 적립금 주문으로 봅니다. */
    var oripaNoReward = isOripa && !missKindOf(o);

    if (o.status === "pending_payment") {
      if (card) {
        return cardCancel + '<span class="aorder__done">카드 결제 대기</span>';
      }
      return (
        cancelBtn +
        '<button class="btn btn--gold btn--xs aorder__primary" type="button" data-act="paid" data-no="' + no + '">입금확인 완료</button>'
      );
    }
    /* 입금완료: 오리파는 [적립금 지급](꽝 보상 칸)과 [배송준비중]으로 나뉘다.
       꽝 적립금이 꺼진(또는 보상 없는) 오리파는 [개봉완료]만 누르면 됩니다. */
    if (o.status === "paid") {
      if (isOripa) return cancelBtn + (oripaNoReward ? openBtn : "") + prepBtn;
      return cancelBtn + shipBtn;
    }
    /* 개봉완료: 적립금 지급까지 끝난 오리파 주문. 실물 힛카드가 있으면 배송준비중으로 넘긴다. */
    if (o.status === "opened") {
      return (
        '<span class="aorder__done">개봉 완료</span>' +
        '<button class="btn btn--ghost btn--xs aorder__primary" type="button" data-act="preparing" data-no="' + no + '">배송준비중</button>'
      );
    }
    /* 배송준비중: 송장번호를 넣고 [배송완료]를 누른다.
       실수로 넘겼을 때를 위해 [개봉완료 되돌리기](힛 0개 초기화)도 둔다. */
    if (o.status === "preparing") {
      return cancelBtn +
        '<button class="btn btn--ghost btn--xs" type="button" data-act="reopen" data-no="' + no + '">개봉완료 되돌리기</button>' +
        shipBtn;
    }
    /* 배송완료: 송장 수정·숨기기와 함께, 실수로 넘겼을 때를 위한
       [배송준비중 되돌리기](힛 개수는 그대로 보존)도 둔다. */
    if (o.status === "shipped") {
      return (
        unhide +
        '<span class="aorder__done">배송 처리 완료</span>' +
        '<button class="btn btn--ghost btn--xs" type="button" data-act="shipped" data-no="' + no + '">송장 수정</button>' +
        '<button class="btn btn--ghost btn--xs" type="button" data-act="backprep" data-no="' + no + '">배송준비중 되돌리기</button>' +
        hidePrimaryBtn
      );
    }
    return (
      unhide +
      hideBtn +
      '<button class="btn btn--danger btn--xs aorder__primary" type="button" data-del-order="' + no + '">완전 삭제</button>'
    );
  }

  /* ── 오리파 꽝 보상 (AR 카드 / 상품별 꽝 적립금) ─────────
     고객이 고른 보상을 카드에 선명하게 보여 주고, 적립금 보상은 지급 버튼을 둡니다.
     금액은 1,000P 고정이 아니라 주문한 상품의 구당 꽝 적립금 × 구수입니다. */
  var REWARD_LABEL = { ar_card: "🃏 AR 카드 받기", points_1000: "💰 꽝 적립금 받기" };

  function missInfoOf(o) {
    var s = window.APOStore;
    if (s && s.orderMissInfo) return s.orderMissInfo(o);
    if (o.oripa_miss_reward === "points_1000" && (Number(o.oripa_qty) || 0) > 0) {
      return { lines: [{ qty: Number(o.oripa_qty), amount: 1000 }], qty: Number(o.oripa_qty), min: 1000, max: 1000, totalMax: Number(o.oripa_qty) * 1000, uniform: true };
    }
    return { lines: [], qty: 0, min: 0, max: 0, totalMax: 0, uniform: true };
  }

  /* 주문 1건의 꽝 보상 종류 — 'ar_card' · 'points_1000' · ''(없음)
     orders.oripa_miss_reward 가 비어 있어도(2026-12-09 이전 주문 등)
     주문 줄(order_items)에 꽝 적립금이 켜진 오리파가 있으면 꽝 적립금 주문으로 봅니다. */
  function missKindOf(o) {
    if (!o) return "";
    if (o.oripa_miss_reward === "ar_card") return "ar_card";
    if (o.oripa_miss_reward === "points_1000") return "points_1000";
    var info = missInfoOf(o);
    return info && info.qty > 0 ? "points_1000" : "";
  }

  function missUnitText(info) {
    if (!info || info.qty <= 0) return "";
    var f = function (n) { return (Number(n) || 0).toLocaleString("ko-KR"); };
    if (info.uniform || info.min === info.max) return f(info.min) + "P";
    return f(info.min) + "~" + f(info.max) + "P";
  }

  function missPointsFor(o, slots) {
    var s = window.APOStore;
    if (s && s.missPointsFor) return s.missPointsFor(o, slots);
    return Math.max(0, Math.floor(Number(slots) || 0)) * 1000;
  }

  /* ── 이름표(별칭) 보조: 힛 개수는 배송으로 넘긴 오리파 주문에만 표시 ── */
  function hitBadge(o) {
    if (["preparing", "shipped"].indexOf(o.status) < 0) return "";
    if ((Number(o.oripa_qty) || 0) <= 0) return "";
    var nums = [];
    (Array.isArray(o.hit_seats) ? o.hit_seats : []).forEach(function (x) {
      var sn = Math.floor(Number(x && typeof x === "object" ? x.seat_no : x) || 0);
      if (sn > 0 && nums.indexOf(sn) < 0) nums.push(sn);
    });
    nums.sort(function (a, b) { return a - b; });
    return '<p class="aorder__hit">🔥 이 주문에서 나온 힛 <b>' + (Number(o.hit_count) || 0) + "개</b>" +
      (nums.length ? '<em class="aorder__hitseats">' + nums.map(function (n) { return "#" + n; }).join(" ") + "</em>" : "") +
      '<span>방송 화면 남은 힛 ' + oripaRemainingHits(null) + "개</span></p>";
  }

  /* ── 당첨 상품 / 배송 메모 ────────────────────────────────
     [배송준비중] 모달에서 적은 "이 주문에서 어떤 상품이 나왔는지"를
     주문 카드에 그대로 보여 줍니다(택배 포장할 때 바로 확인).
     카드의 [수정] 을 누르면 메모만 다시 고칠 수 있습니다. */
  function prizeNoteText(o) {
    return o && o.prize_note ? String(o.prize_note) : "";
  }

  function prizeNoteBadge(o) {
    var note = prizeNoteText(o);
    var no = esc(o.order_no);
    if (!note) {
      /* 배송 단계에서 메모를 깜빡했을 때 — 카드에서 바로 적을 수 있는 작은 버튼.
         힛이 나온 오리파 주문에만 보입니다(꽝·일반 상품 카드는 그대로). */
      if (["opened", "preparing", "shipped"].indexOf(o.status) < 0) return "";
      if ((Number(o.oripa_qty) || 0) <= 0) return "";
      if (o.oripa_result !== "win" && (Number(o.hit_count) || 0) <= 0) return "";
      return '<button class="aorder__prizeadd" type="button" data-prize-edit="' + no + '">🏷️ 당첨 상품 적기</button>';
    }
    return '<p class="aorder__prize">' +
      '<span class="aorder__prize-key">🏷️ 당첨 상품</span>' +
      '<b class="aorder__prize-val">' + esc(note) + '</b>' +
      '<button class="aorder__prizeedit" type="button" data-prize-edit="' + no + '" aria-label="당첨 상품 메모 수정">수정</button>' +
      "</p>";
  }

  function rewardBadge(o) {
    var r = missKindOf(o);
    if (!r || !REWARD_LABEL[r]) return "";
    /* 비회원 주문에는 꽝 적립금을 지급할 수 없으므로 적립금 보상 안내를 띄우지 않습니다. */
    if (!o.user_id && r === "points_1000") return "";
    var qty = Number(o.oripa_qty) || 0;
    var info = missInfoOf(o);
    var unit = r === "points_1000" ? missUnitText(info) : "";
    return '<p class="aorder__oripa" data-reward="' + esc(r) + '">' + REWARD_LABEL[r] +
      (unit ? " <b>구당 " + unit + "</b>" : "") +
      (qty ? " <em>오리파 " + qty + "구</em>" : "") + "</p>";
  }

  /* ── 오리파 당첨 표시 (🏆 당첨) ───────────────────────────
     주문 카드에서 바로 표시하고 바꿉니다. 상태·재고·적립금은 건드리지 않습니다.
     [당첨]으로 표시하면 그 주문에는 꽝 적립금 지급 칸이 나오지 않습니다.
     예전 DB에 oripa_result = 'miss'(꽝)로 남은 주문은 결과 없음과 똑같이 다룹니다. */
  var RESULT_LABEL = { win: "🏆 당첨" };

  /* 카드 맨 위 배지 — [🏆 당첨]으로 표시했을 때만 보입니다. */
  function resultBadge(o) {
    if (o.oripa_result !== "win") return "";
    return '<span class="aorder__result-badge" data-result="win">' + RESULT_LABEL.win + "</span>";
  }

  /* 카드 안 선택 줄 — [🏆 당첨] */
  function resultPickMarkup(o) {
    if ((Number(o.oripa_qty) || 0) <= 0) return "";
    if (["paid", "opened", "preparing", "shipped"].indexOf(o.status) < 0) return "";
    var isWin = o.oripa_result === "win";
    var no = esc(o.order_no);
    return '<div class="aorder__result">' +
      '<span class="aorder__result-title">당첨 표시</span>' +
      '<span class="aorder__result-btns" role="group" aria-label="오리파 당첨 표시">' +
      '<button class="aorder__rbtn" type="button" data-oripa-result="win" data-no="' + no + '" aria-pressed="' + isWin + '">🏆 당첨</button>' +
      "</span></div>";
  }

  /* 사장님: 주문 카드에서 [🏆 당첨] 표시 — 결과만 저장합니다.
     이미 [🏆 당첨]인 주문에서 한 번 더 누르면 표시를 해제합니다. */
  function askSetResult(btn) {
    var s = window.APOStore;
    if (!s || !s.setOripaResult) {
      toast("당첨 표시를 사용할 수 없습니다. (DB 업그레이드 필요)", "warn");
      return;
    }
    var no = btn.getAttribute("data-no");
    var order = null;
    orders.forEach(function (o) { if (o.order_no === no) order = o; });
    if (!order) return;
    var isWin = order.oripa_result === "win";
    var next = isWin ? "" : "win";

    /* 2구 이상 주문은 "일부 당첨 + 나머지 꽝"이 정상이라, 이미 꽝 적립금을 지급했어도
       [당첨]으로 표시할 때 확인창을 띄우지 않습니다(1구 주문일 때만 기존 확인창 유지). */
    var missQty = missInfoOf(order).qty;
    if (next === "win" && order.miss_points_awarded && missQty < 2) {
      var ask = no + "\n\n이 주문은 이미 꽝 적립금 " + pts(Number(order.miss_points) || 0) + "을 지급했습니다.\n" +
        "[당첨]으로 표시해도 이미 지급한 적립금은 회수하지 않습니다.\n\n그래도 [당첨]으로 바꿀까요?";
      if (!window.confirm(ask)) return;
    }

    btn.disabled = true;
    s.setOripaResult(no, next).then(function () {
      var extra = (next === "win" && missQty >= 2 && !order.miss_points_awarded)
        ? " — 나머지 꽝 구수는 꽝 적립금 칸에서 지급해 주세요."
        : "";
      toast(no + (next === "win" ? " · [🏆 당첨]으로 표시했습니다." + extra : " · 🏆 당첨 표시를 해제했습니다."), "ok");
      return loadOrders();
    }).catch(function (err) {
      btn.disabled = false;
      toast((err && err.message) || "당첨 표시를 저장하지 못했습니다.", "warn");
    });
  }

  function missPayoutMarkup(o) {
    if (missKindOf(o) !== "points_1000") return "";
    /* 비회원 주문은 적립금을 쌓을 회원이 없어 지급 칸을 띄우지 않습니다(DB도 지급을 막습니다). */
    if (!o.user_id) return "";
    var info = missInfoOf(o);
    if (info.qty <= 0) return "";
    /* [당첨]으로 표시한 주문 —
       1구 주문은 꽝이 없으므로 지급 칸을 숨기고,
       2구 이상 주문은 "일부 당첨 + 나머지 꽝"일 수 있어 [당첨]이어도 칸을 그대로 둡니다. */
    var winMark = o.oripa_result === "win";
    if (winMark && info.qty < 2) return "";
    if (["paid", "opened", "preparing", "shipped"].indexOf(o.status) < 0) return "";
    if (o.miss_points_awarded) {
      return '<div class="aorder__miss aorder__miss--done">' +
        "<b>꽝 적립금 지급완료</b> " + pts(Number(o.miss_points) || 0) +
        "<span>" + esc(o.miss_points_awarded_at ? stamp(o.miss_points_awarded_at) : "") + "</span></div>";
    }
    /* 2구 이상 [당첨] 주문은 당첨이 1구 이상이므로 꽝은 최대 (전체 − 1)구, 기본값도 그 값. */
    var maxSlots = winMark ? Math.max(1, info.qty - 1) : info.qty;
    var defSlots = maxSlots;
    var unit = missUnitText(info);
    var hint = winMark ? '<span class="aorder__miss-win">🏆 당첨 · 나머지 꽝</span>' : "";
    return '<div class="aorder__miss">' +
      '<span class="aorder__miss-label">꽝 적립금</span>' + hint +
      '<input type="number" inputmode="numeric" min="0" max="' + maxSlots + '" value="' + defSlots + '" data-miss-slots aria-label="꽝 구수" />' +
      '<span>구 × ' + unit + '</span>' +
      '<span class="aorder__miss-preview" data-miss-preview> = ' + pts(missPointsFor(o, defSlots)) + "</span>" +
      '<button class="btn btn--gold btn--xs" type="button" data-miss-award="' + esc(o.order_no) + '">적립금 지급</button>' +
      "</div>";
  }

  /* 사장님: 꽝 적립금 지급 — 구수를 확인받고 지급합니다(한 주문 한 번). */
  function askMissAward(btn) {
    var s = window.APOStore;
    if (!s || !s.awardOripaMissPoints) {
      toast("꽝 적립금 지급을 사용할 수 없습니다.", "warn");
      return;
    }
    var no = btn.getAttribute("data-miss-award");
    var card = btn.closest(".aorder");
    var input = card ? card.querySelector("[data-miss-slots]") : null;
    var order = null;
    orders.forEach(function (o) { if (o.order_no === no) order = o; });
    var info = order ? missInfoOf(order) : { qty: 0 };
    var max = info.qty || 0;
    var winMark = !!(order && order.oripa_result === "win");
    /* [당첨]으로 표시된 2구 이상 주문은 당첨이 1구 이상이므로 꽝 구수는 최대 (전체 − 1)구. */
    var limit = winMark && max >= 2 ? max - 1 : max;
    var slots = input ? Number(String(input.value).replace(/[^0-9]/g, "")) || 0 : limit;
    if (slots < 0 || slots > limit) {
      toast("꽝 구수는 0~" + limit + "구 사이로 넣어 주세요." + (winMark && max >= 2 ? " (🏆 당첨 1구 이상 · 나머지 꽝)" : ""), "warn");
      return;
    }
    var amount = order ? missPointsFor(order, slots) : slots * 1000;
    var who = order ? (order.customer_name || "손님") : "손님";
    if (!/님$/.test(who)) who += "님";
    var defSlots = winMark && max >= 2 ? max - 1 : max;
    var ask = no + "\n\n" + who + "에게 꽝 적립금 " + slots + "구 × " + missUnitText(info) + " = " + won(amount) + "을 지급할까요?\n\n" +
      (slots === defSlots
        ? (winMark && max >= 2 ? "기본값(당첨 1구 이상 · 나머지 꽝 " + defSlots + "구)입니다." : "기본값(전체 " + max + "구)입니다.")
        : "전체 " + max + "구 중 " + slots + "구만 지급합니다.") +
      (winMark ? "\n🏆 당첨 표시는 그대로 두고 나머지 꽝 구수만 적립금으로 지급합니다." : "") +
      "\n지급하면 주문이 [개봉완료]로 바뀌어 라이브 오버레이 대기열에서 빠집니다. 지급한 주문에는 다시 지급할 수 없고, 취소하면 지급한 적립금은 회수됩니다.";
    if (!window.confirm(ask)) return;

    btn.disabled = true;
    /* [당첨]이 이미 붙어 있으면 예전 DB 제약([당첨] 주문 꽝 적립금 지급 금지)을 피해
       잠시 결과를 비우고 지급 → 다시 [당첨]으로 되돌립니다. */
    awardMissKeepingWin(s, no, slots, order ? order.oripa_result : "", false).then(function (res) {
      toast(no + " · 꽝 적립금 " + pts(res.amount) + " 지급 완료 — [개봉완료]로 옮겼습니다" +
        (res.balance ? " (보유 " + pts(res.balance) + ")" : ""), "ok");
      return loadOrders();
    }).catch(function (err) {
      btn.disabled = false;
      toast((err && err.message) || "꽝 적립금을 지급하지 못했습니다.", "warn");
    });
  }

  /* 꽝 적립금 지급 — 주문이 이미 [🏆 당첨]으로 표시돼 있으면
     DB RPC(admin_award_oripa_miss_points)가 [당첨] 주문의 지급을 막으므로(1구 기준 보호 규칙),
     잠시 결과를 비우고 지급한 뒤 [🏆 당첨]으로 되돌립니다.
     2구 이상 주문의 "일부 당첨 + 나머지 꽝"을 위한 처리입니다.
     wantWin=true 면 지급 뒤 [🏆 당첨]으로 표시합니다. */
  function awardMissKeepingWin(s, no, slots, prevResult, wantWin) {
    var wasWin = prevResult === "win";
    var restoreWin = wasWin || !!wantWin;
    var p = wasWin ? s.setOripaResult(no, "") : Promise.resolve(null);
    return p.then(function () {
      return s.awardOripaMissPoints(no, slots);
    }).then(function (res) {
      if (!restoreWin) return res;
      return s.setOripaResult(no, "win").then(function () { return res; });
    }).catch(function (err) {
      if (!wasWin) throw err;
      return s.setOripaResult(no, "win").catch(function () { return null; }).then(function () { throw err; });
    });
  }

  /* 카드결제 표시 + 매출전표 링크 (계좌이체 주문에는 아무 것도 안 보임) */
  function cardBadge(o) {
    if (o.payment_method !== "card") return "";
    var payName = { 1: "신용카드", 15: "카카오페이", 16: "네이버페이", 25: "토스페이" }[Number(o.payapp_pay_type)] || "카드";
    return '<p class="aorder__card">💳 ' + esc(payName) +
      (o.payapp_mul_no ? ' · 요청번호 ' + esc(String(o.payapp_mul_no)) : "") +
      (o.payapp_csturl
        ? ' <a href="' + esc(o.payapp_csturl) + '" target="_blank" rel="noopener noreferrer">매출전표</a>'
        : "") +
      "</p>";
  }

  /* 고른 힛 번호 — 상품명 옆에 민트 배지로 크게 보여 줍니다(#6). 괄호 없이 배지가 괄호 역할을 합니다. */
  function seatTagOf(it) {
    var v = it && (it.seat_numbers || it.seats);
    if (!Array.isArray(v) || !v.length) return "";
    return v.map(function (n) {
      var num = Math.floor(Number(n) || 0);
      return '<span class="seat-num">#' + num + "</span>";
    }).join(", ");
  }

  /* 힛(당첨) 번호 표 — 주문 카드에서 [🏆 당첨]으로 표시한 주문이 고른 번호를 상품별로 모읍니다. */
  function buildHitSeatIndex(list) {
    var idx = {};
    (list || []).forEach(function (o) {
      if (!o || o.oripa_result !== "win") return;
      (o.items || []).forEach(function (it) {
        var seats = it && (it.seat_numbers || it.seats);
        if (!Array.isArray(seats) || !seats.length) return;
        var pid = String((it && it.product_id) || "");
        if (!pid) return;
        var set = idx[pid] || (idx[pid] = {});
        seats.forEach(function (n) {
          var v = Math.floor(Number(n) || 0);
          if (v > 0) set[v] = true;
        });
      });
    });
    return idx;
  }

  /* ── 주문 회원 표시 ──────────────────────────────────────
     적립 줄 앞에 붙는 이름표. 로그인 회원 주문(user_id 있음)에만 씁니다.
     닉네임과 아이디를 함께 — '만재(0512aa)' (닉네임이 앞, 아이디가 괄호).
     · 둘 중 하나가 비었거나 둘이 같으면 있는 것만 한 번만 표시합니다.
     · 둘 다 없으면 이름 → '회원' 순서로.
     비회원 주문(user_id 없음)은 번호·이름이 회원과 같아도 회원으로 잇지 않습니다. */
  function memberLabelOf(o) {
    if (!o.user_id) return "";
    var id = String(o.member_username || "").trim();
    var nick = String(o.member_nickname || "").trim();
    var name = String(o.member_name || "").trim();
    if (nick && id && nick !== id) return nick + "(" + id + ")";
    if (nick) return nick;
    if (id) return id;
    if (name) return name;
    return "회원";
  }

  function orderCard(o) {
    var st = STATUS[o.status] || STATUS.pending_payment;
    var addr = [o.postcode ? "(" + o.postcode + ")" : "", o.address, o.address_detail].filter(Boolean).join(" ");
    var depositLine = o.depositor_name && o.depositor_name !== o.customer_name
      ? '<b class="aorder__dep">입금자 ' + esc(o.depositor_name) + "</b>"
      : "";
    /* 회원 닉네임 — 주문자 실명 옆에 괄호로 (예: 이도경 (피스커)). 비회원·닉네임 없음·실명과 같으면 표시하지 않음. */
    var memberNick = o.user_id ? String(o.member_nickname || "").trim() : "";
    var nameLine = esc(o.customer_name) +
      (memberNick && memberNick !== String(o.customer_name || "").trim()
        ? ' <span class="aorder__nick">(' + esc(memberNick) + ")</span>"
        : "") +
      (depositLine ? " " + depositLine : "");

    return (
      '<article class="aorder" data-status="' + esc(st.cls) + '" data-no="' + esc(o.order_no) + '">' +
      '<header class="aorder__head">' +
      '<div class="aorder__id">' +
      '<span class="aorder__no">' + esc(o.order_no) + "</span>" +
      '<span class="aorder__time">' + esc(stamp(o.created_at)) + "</span>" +
      "</div>" +
      '<span class="aorder__headtags">' +
      statusPill(o.status) +
      (!o.user_id ? '<span class="aorder__guest" title="로그인하지 않고 주문한 건입니다">비회원</span>' : "") +
      (o.admin_hidden === true ? '<span class="aorder__flag" title="사장님 목록에서만 숨겨진 주문">숨김</span>' : "") +
      resultBadge(o) +
      "</span>" +
      "</header>" +

      /* 주문자·연락처·배송지 — 주문번호 헤더 바로 아래에 큰 글씨로 먼저 보여 줌 */
      '<dl class="aorder__info">' +
      "<dt>주문자</dt><dd>" + nameLine + "</dd>" +
      "<dt>연락처</dt><dd><a href=\"tel:" + esc(digits(o.phone)) + "\">" + esc(phoneText(o.phone)) + "</a></dd>" +
      "<dt>배송지</dt><dd>" + esc(addr || "-") + "</dd>" +
      (o.memo ? "<dt>메모</dt><dd>" + esc(o.memo) + "</dd>" : "") +
      "</dl>" +

      '<ul class="aorder__items">' +
      (o.items || []).map(function (it) {
        var tag = seatTagOf(it);
        return "<li><span>" + esc(it.product_name) +
          (tag ? ' <em class="seat-nums seat-nums--hit">' + tag + "</em>" : "") +
          ' <em>×' + it.qty + "</em></span><b>" + won(it.line_total) + "</b></li>";
      }).join("") +
      "</ul>" +

      (Number(o.used_points) > 0
        ? '<div class="aorder__used"><span>적립금 사용</span><b>-' + pts(o.used_points) + "</b></div>"
        : "") +

      '<div class="aorder__total"><span>' + (o.payment_method === "card" ? "결제 금액" : "총 입금액") + "</span><strong>" + won(o.total_amount) + "</strong></div>" +
      cardBadge(o) +
      hitBadge(o) +
      prizeNoteBadge(o) +

      (Number(o.shipping_fee) > 0
        ? '<p class="aorder__ship">상품 <b>' +
          won(Number(o.subtotal_amount) || (Number(o.total_amount) - Number(o.shipping_fee))) +
          "</b> + 배송비 <b>" + won(o.shipping_fee) + "</b>" +
          (o.shipping_refunded ? ' <em class="ship-tag ship-tag--done">합배송 배송비 적립금 환급</em>' : "") + "</p>"
        : "") +

      (Number(o.coupon_discount) > 0
        ? '<p class="aorder__coupon">🎟️ 쿠폰 할인 <b>-' + won(o.coupon_discount) + "</b>" +
          (o.coupon_id ? " · " + esc(o.coupon_id === "first_order_10000" ? "첫주문 9만원 이상 1만원 할인"
            : o.coupon_id === "second_order_5000" ? "다음 주문 5천원 할인"
            : o.coupon_id === "first_order_5000" ? "5,000원 쿠폰"
            : o.coupon_id) : "") +
          "</p>"
        : "") +

      (o.status === "shipped" && (o.shipping_company || o.tracking_no)
        ? '<p class="aorder__track">택배 ' + (o.shipping_company ? esc(o.shipping_company) : "-") +
          " · 송장 <b>" + esc(o.tracking_no || "없음") + "</b></p>"
        : "") +

      missPayoutMarkup(o) +

      '<div class="aorder__actions">' + orderActions(o) + "</div>" +
      "</article>"
    );
  }

  /* ── 기간 검색 (개봉완료 · 배송완료 · 숨긴 주문 전용) ── */
  var DATE_TABS = { opened: 1, shipped: 1, hidden: 1 };
  var dateRange = { preset: "all", from: "", to: "" };

  /* 주문 시각(UTC ISO) → 한국 날짜 YYYY-MM-DD */
  function kstDateKey(v) {
    if (!v) return "";
    var d = v instanceof Date ? v : new Date(v);
    if (isNaN(d.getTime())) return "";
    return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  }
  function kstTodayKey() { return kstDateKey(new Date()); }
  function kstShiftDay(key, days) {
    var d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  function resetDateRange() {
    dateRange = { preset: "all", from: "", to: "" };
  }
  function syncDateBar() {
    var bar = $("dateFilter");
    if (!bar) return;
    bar.hidden = !DATE_TABS[filter];
    if (bar.hidden) return;
    if ($("dateFrom")) $("dateFrom").value = dateRange.from;
    if ($("dateTo")) $("dateTo").value = dateRange.to;
    var qs = bar.querySelectorAll(".adate__quick .chip");
    for (var i = 0; i < qs.length; i++) {
      qs[i].setAttribute("aria-pressed", qs[i].getAttribute("data-range") === dateRange.preset ? "true" : "false");
    }
  }
  function pickDatePreset(preset) {
    var today = kstTodayKey();
    if (preset === "today") dateRange = { preset: preset, from: today, to: today };
    else if (preset === "7d") dateRange = { preset: preset, from: kstShiftDay(today, -6), to: today };
    else if (preset === "30d") dateRange = { preset: preset, from: kstShiftDay(today, -29), to: today };
    else dateRange = { preset: "all", from: "", to: "" };
    renderOrders();
  }
  function inDateRange(o) {
    if (!dateRange.from && !dateRange.to) return true;
    var key = kstDateKey(o.created_at);
    if (!key) return false;
    if (dateRange.from && key < dateRange.from) return false;
    if (dateRange.to && key > dateRange.to) return false;
    return true;
  }

  /* ── 확정 매출: 기간별 조회 창 ─────────────────────────────
     상단 [확정 매출 합계] 카드와 같은 기준입니다 —
     입금완료(paid) · 개봉완료(opened) · 배송준비중(preparing) · 배송완료(shipped)의
     total_amount 합계. 취소·입금대기는 빠지고, 날짜는 한국 시간 주문일(created_at) 기준입니다.
     숨긴 주문도 매출에는 들어갑니다(그래야 [전체] 합계가 상단 카드와 같은 숫자가 됩니다). */
  var REV_STATUSES = ["paid", "opened", "preparing", "shipped"];
  var REV_STATUS_LABEL = { paid: "입금완료", opened: "개봉완료", preparing: "배송준비중", shipped: "배송완료" };
  var REV_WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
  var revRange = { preset: "all", from: "", to: "" };
  var revTab = "day";

  function revIsRevenue(o) { return REV_STATUSES.indexOf(o.status) >= 0; }

  /* 월요일 시작 주 — 이번 주(월~오늘) */
  function kstWeekStartKey(key) {
    var d = new Date(key + "T00:00:00Z");
    return kstShiftDay(key, -((d.getUTCDay() + 6) % 7));
  }
  function kstMonthStartKey(key) { return key.slice(0, 8) + "01"; }
  function kstMonthEndKey(key) {
    var d = new Date(kstMonthStartKey(key) + "T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + 1);
    d.setUTCDate(0);
    return d.toISOString().slice(0, 10);
  }
  function kstAddMonthKey(key, n) {
    var d = new Date(kstMonthStartKey(key) + "T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 10);
  }

  function revRangeFor(preset) {
    var today = kstTodayKey();
    if (preset === "today") return { preset: preset, from: today, to: today };
    if (preset === "week") return { preset: preset, from: kstWeekStartKey(today), to: today };
    if (preset === "7d") return { preset: preset, from: kstShiftDay(today, -6), to: today };
    if (preset === "month") return { preset: preset, from: kstMonthStartKey(today), to: today };
    if (preset === "lastmonth") {
      var lastStart = kstAddMonthKey(today, -1);
      return { preset: preset, from: lastStart, to: kstMonthEndKey(lastStart) };
    }
    return { preset: "all", from: "", to: "" };
  }

  function revInRange(o) {
    if (!revRange.from && !revRange.to) return true;
    var key = kstDateKey(o.created_at);
    if (!key) return false;
    if (revRange.from && key < revRange.from) return false;
    if (revRange.to && key > revRange.to) return false;
    return true;
  }

  /* 주문 하나의 '상품 합계' — 주문 항목 줄 합계(할인·적립금 전 금액) */
  function revItemsSum(o) {
    var items = o.items || [];
    if (!items.length) return Number(o.subtotal_amount) || 0;
    var s = 0;
    items.forEach(function (it) { s += Number(it.line_total) || 0; });
    return s;
  }

  function revDayText(key) {
    var d = new Date(key + "T00:00:00Z");
    if (isNaN(d.getTime())) return key;
    return key.slice(5) + " (" + REV_WEEKDAY[d.getUTCDay()] + ")";
  }

  /* ── 기간별 매출 [회원별] 탭 라벨 ─────────────────────────
     실명(닉네임) — 예: 강지훈(므파), 김재환(스타짱), 한재성(후추핑), 조수호(Cho-chef).
     카카오 가입처럼 아이디가 비어 있어도 닉네임으로 통일해 보여 줍니다(아이디는 쓰지 않음).
     전역 memberLabelOf(o)와 달리 [회원별] 탭에서만 씁니다. */
  function revMemberLabelOf(o) {
    var name = String(o.member_name || o.customer_name || "").trim();
    var nick = String(o.member_nickname || "").trim();
    var id = String(o.member_username || "").trim();
    if (name && nick && name !== nick) return name + "(" + nick + ")";
    if (name) return name;
    if (nick) return nick;
    if (id) return id;
    return "회원";
  }

  function paintRevModal() {
    if (!$("revModal") || $("revModal").hidden) return;

    var list = orders.filter(function (o) { return revIsRevenue(o) && revInRange(o); });
    var n = list.length;
    var total = 0, subtotal = 0, ship = 0, coupon = 0, points = 0;
    var hiddenN = 0, hiddenSum = 0;
    var byDay = {}, byStatus = {}, byMember = {};

    list.forEach(function (o) {
      var amt = Number(o.total_amount) || 0;
      total += amt;
      subtotal += revItemsSum(o);
      ship += Number(o.shipping_fee) || 0;
      coupon += Number(o.coupon_discount) || 0;
      points += Number(o.used_points) || 0;
      if (o.admin_hidden === true) { hiddenN++; hiddenSum += amt; }

      var dk = kstDateKey(o.created_at) || "0000-00-00";
      var day = byDay[dk] || (byDay[dk] = { n: 0, sum: 0 });
      day.n++;
      day.sum += amt;

      var st = byStatus[o.status] || (byStatus[o.status] = { n: 0, sum: 0 });
      st.n++;
      st.sum += amt;

      /* 회원별 — 로그인 회원(user_id 있음)만 회원으로 묶습니다.
         비회원 주문은 전화번호·이름이 회원과 같아도 회원에 합산하지 않고 따로 셉니다. */
      var mkey = o.user_id ? ("u:" + o.user_id)
        : ("guest:" + String(o.phone || "") + "|" + String(o.customer_name || ""));
      var me = byMember[mkey] || (byMember[mkey] = {
        label: o.user_id
          ? revMemberLabelOf(o)
          : "(비회원) " + (String(o.customer_name || "").trim() || "손님"),
        orders: 0, subtotal: 0, total: 0
      });
      me.orders++;
      me.subtotal += revItemsSum(o);
      me.total += amt;
    });

    if ($("revTotal")) $("revTotal").textContent = won(total);
    if ($("revMeta")) {
      $("revMeta").textContent = n
        ? n + "건 · 평균 " + won(Math.round(total / n))
        : "0건";
    }

    /* 금액 구성 — 상품 합계에서 배송비를 더하고 쿠폰·적립금을 빼면 실입금액이 됩니다. */
    var rows = [];
    rows.push('<div class="revmodal__row"><dt>상품 합계</dt><dd>' + won(subtotal) + "</dd></div>");
    if (ship > 0) rows.push('<div class="revmodal__row"><dt>배송비</dt><dd>+' + won(ship) + "</dd></div>");
    if (coupon > 0) rows.push('<div class="revmodal__row revmodal__row--minus"><dt>쿠폰 할인</dt><dd>-' + won(coupon) + "</dd></div>");
    if (points > 0) rows.push('<div class="revmodal__row revmodal__row--minus"><dt>적립금 사용</dt><dd>-' + won(points) + "</dd></div>");
    rows.push('<div class="revmodal__row revmodal__row--total"><dt>실입금액</dt><dd>' + won(total) + "</dd></div>");
    if ($("revBreak")) $("revBreak").innerHTML = rows.join("");

    /* 상태별 한 줄 */
    var statusBits = REV_STATUSES.map(function (k) {
      var v = byStatus[k] || { n: 0, sum: 0 };
      return REV_STATUS_LABEL[k] + " <b>" + v.n + "</b>건";
    });
    var statusLine = statusBits.join(" · ");
    if (hiddenN > 0) statusLine += "<br />그중 숨긴 주문 <b>" + hiddenN + "</b>건 " + won(hiddenSum) + " 포함 (상단 카드와 같은 기준)";
    if ($("revStatusLine")) $("revStatusLine").innerHTML = statusLine;

    /* 기간 문구 */
    if ($("revRangeText")) {
      $("revRangeText").textContent = (revRange.from || revRange.to)
        ? (revRange.from && revRange.from === revRange.to
          ? "기간 " + revRange.from + " 하루 · 한국 시간 주문일 기준"
          : "기간 " + (revRange.from || "처음") + " ~ " + (revRange.to || "오늘") + " · 한국 시간 주문일 기준")
        : "전체 기간 · 한국 시간 주문일 기준";
    }
    /* 날짜칸은 [직접 설정]을 골랐을 때만 보입니다(나머지는 버튼으로 정해지므로). */
    if ($("revDates")) $("revDates").hidden = revRange.preset !== "custom";

    /* 빠른 기간 버튼 상태 + 날짜칸 값 */
    var qs = document.querySelectorAll("#revQuick .chip");
    for (var i = 0; i < qs.length; i++) {
      qs[i].setAttribute("aria-pressed", qs[i].getAttribute("data-rev-range") === revRange.preset ? "true" : "false");
    }
    if ($("revFrom") && document.activeElement !== $("revFrom")) $("revFrom").value = revRange.from;
    if ($("revTo") && document.activeElement !== $("revTo")) $("revTo").value = revRange.to;

    /* 탭 상태 */
    var tabs = document.querySelectorAll("#revTabs [data-rev-tab]");
    for (var t = 0; t < tabs.length; t++) {
      var on = tabs[t].getAttribute("data-rev-tab") === revTab;
      tabs[t].classList.toggle("is-on", on);
      tabs[t].setAttribute("aria-selected", on ? "true" : "false");
    }

    /* 세부 목록 */
    var box = $("revList");
    if (box) {
      if (!n) {
        box.innerHTML = '<li class="revmodal__empty">이 기간에 확정 매출로 잡히는 주문이 없습니다.</li>';
      } else if (revTab === "member") {
        var mems = Object.keys(byMember).map(function (k) { return byMember[k]; });
        /* 실입금액 내림차순 — 같은 금액이면 상품 합계가 큰 회원을 먼저 */
        mems.sort(function (a, b) { return (b.total - a.total) || (b.subtotal - a.subtotal); });
        box.innerHTML = mems.map(function (m) {
          return '<li class="revmodal__li revmodal__li--mem">' +
            '<div class="revmem__top"><b class="revmem__name">' + esc(m.label) +
            "</b><em>" + m.orders + "건</em></div>" +
            '<b class="revmem__amt">' + won(m.total) + "</b></li>";
        }).join("");
      } else {
        var days = Object.keys(byDay).sort().reverse();
        box.innerHTML = days.map(function (k) {
          var v = byDay[k];
          return '<li class="revmodal__li"><span>' + esc(revDayText(k)) +
            "<em>" + v.n + "건</em></span>" +
            "<b>" + won(v.sum) + "</b></li>";
        }).join("");
      }
    }
  }

  function openRevModal() {
    var modal = $("revModal");
    if (!modal) return;
    revRange = revRangeFor("all");
    revTab = "day";
    if ($("revList")) $("revList").scrollTop = 0;
    modal.hidden = false;
    document.body.classList.add("modal-open");
    paintRevModal();
  }

  function closeRevModal() {
    var modal = $("revModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  function pickRevPreset(preset) {
    if (preset === "custom") {
      /* 직접 설정 — 지금 보이는 구간을 그대로 두고 날짜칸부터 고칠 수 있게 합니다. */
      if (!revRange.from && !revRange.to) {
        var today = kstTodayKey();
        revRange = { preset: "custom", from: kstShiftDay(today, -29), to: today };
      } else {
        revRange = { preset: "custom", from: revRange.from, to: revRange.to };
      }
    } else {
      revRange = revRangeFor(preset);
    }
    paintRevModal();
    if (preset === "custom" && $("revFrom")) {
      setTimeout(function () { try { $("revFrom").focus(); } catch (err) { /* 무시 */ } }, 30);
    }
  }

  function onRevManualDate() {
    var from = $("revFrom") ? $("revFrom").value || "" : "";
    var to = $("revTo") ? $("revTo").value || "" : "";
    if (from && to && from > to) { var tmp = from; from = to; to = tmp; }
    revRange = { preset: "custom", from: from, to: to };
    paintRevModal();
  }

  /* 상단 요약 카드를 눌렀을 때 — 상태 카드는 아래 주문 목록을 그 상태로 걸러 주고,
     새로고침 버튼과 똑같이 최신 주문을 다시 받아 옵니다. */
  function applyOrderFilter(next, opts) {
    filter = next;
    /* 카드에 찍힌 건수는 기간을 가리지 않은 숫자라, 카드를 눌렀을 때는
       주문 목록의 기간 검색도 [전체]로 돌려 숫자와 목록이 어긋나지 않게 합니다. */
    if (opts && opts.resetDates) resetDateRange();
    renderOrders();
    /* 새로고침(refresh)은 방금 받아 온 목록이어도 한 번 더 받아 옵니다.
       받아 온 뒤 renderOrders()가 지금 고른 filter를 그대로 읽으므로
       새로고침이 끝나도 선택한 필터가 유지됩니다. */
    if ((opts && opts.refresh) || Date.now() - orderLoadedAt > 250) loadOrders();
    if (opts && opts.scroll) {
      var panel = $("ordersPanel");
      if (panel && panel.scrollIntoView) {
        var top = panel.getBoundingClientRect().top + (window.pageYOffset || 0) - 68;
        try { window.scrollTo({ top: top, behavior: "smooth" }); }
        catch (err) { window.scrollTo(0, top); }
      }
    }
  }

  /* 상단 요약 칸 하나를 칠합니다 — 건수만. */
  function paintStat(countId, n) {
    if ($(countId)) $(countId).textContent = n;
  }

  function renderOrders() {
    /* 카드에는 건수만 찍고(금액은 [확정 매출 합계] 카드에만), 숨긴 주문은 건수에서 뺍니다. */
    var counts = { pending_payment: 0, paid: 0, opened: 0, preparing: 0, shipped: 0, cancelled: 0 };
    var hiddenCounts = { pending_payment: 0, paid: 0, opened: 0, preparing: 0, shipped: 0, cancelled: 0 };
    var revenue = 0;
    orders.forEach(function (o) {
      if (counts[o.status] != null) {
        if (o.admin_hidden === true) hiddenCounts[o.status]++;
        else counts[o.status]++;
      }
      if (["paid", "opened", "preparing", "shipped"].indexOf(o.status) >= 0) revenue += Number(o.total_amount) || 0;
    });
    var hiddenTotal = 0;
    Object.keys(hiddenCounts).forEach(function (k) { hiddenTotal += hiddenCounts[k]; });

    /* 상단 네 칸 — 입금완료 · 배송준비중 · 개봉완료는 건수만, 확정 매출 합계만 금액 (2026-12-15) */
    paintStat("statPaid", counts.paid);
    paintStat("statPreparing", counts.preparing);
    paintStat("statOpened", counts.opened);
    if ($("statRevenue")) $("statRevenue").textContent = won(revenue);
    $("cntAll").textContent = counts.pending_payment + counts.paid + counts.opened + counts.preparing + counts.shipped + counts.cancelled;
    $("cntPending").textContent = counts.pending_payment;
    $("cntPaid").textContent = counts.paid;
    if ($("cntOpened")) $("cntOpened").textContent = counts.opened;
    if ($("cntPreparing")) $("cntPreparing").textContent = counts.preparing;
    $("cntShipped").textContent = counts.shipped;
    $("cntCancelled").textContent = counts.cancelled;
    if ($("cntHidden")) $("cntHidden").textContent = hiddenTotal;

    var chips = document.querySelectorAll("#orderFilter .chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute("aria-pressed", chips[i].getAttribute("data-status") === filter ? "true" : "false");
    }
    /* 상단 상태 카드도 지금 고른 필터와 같은 칸을 켜 둡니다. */
    var statBtns = document.querySelectorAll(".admin-stats [data-stat-filter]");
    for (var sb = 0; sb < statBtns.length; sb++) {
      statBtns[sb].setAttribute("aria-pressed", statBtns[sb].getAttribute("data-stat-filter") === filter ? "true" : "false");
    }
    /* 기간별 매출 창이 열려 있으면 주문이 새로 들어올 때마다 숫자를 다시 그립니다. */
    paintRevModal();

    var list = orders.filter(function (o) {
      if (filter === "hidden") return o.admin_hidden === true;
      if (o.admin_hidden === true) return false;
      return filter === "all" ? true : o.status === filter;
    });
    var dated = DATE_TABS[filter] && (dateRange.from || dateRange.to);
    if (dated) list = list.filter(inDateRange);

    syncDateBar();
    if (DATE_TABS[filter]) {
      var cntEl = filter === "opened" ? $("cntOpened") : filter === "shipped" ? $("cntShipped") : $("cntHidden");
      if (cntEl) cntEl.textContent = list.length;
      var sumEl = $("dateFilterCount");
      if (sumEl) {
        sumEl.textContent = dated
          ? "기간 내 " + list.length + "건 · " + (dateRange.from || "처음") + " ~ " + (dateRange.to || "오늘") + " (주문일 기준, 한국 시간)"
          : "전체 기간 " + list.length + "건";
      }
    }

    $("orderList").innerHTML = list.map(orderCard).join("");
    $("orderEmpty").hidden = list.length !== 0;
    if (!list.length && orders.length) {
      $("orderEmpty").querySelector("p").textContent = dated
        ? "선택한 기간에 해당 주문이 없습니다."
        : filter === "hidden"
          ? "숨긴 주문이 없습니다."
          : "이 상태의 주문이 없습니다.";
    } else if (!list.length) {
      $("orderEmpty").querySelector("p").textContent = "아직 주문이 없습니다.";
    }
    var emptyDesc = $("orderEmptyDesc");
    if (emptyDesc) emptyDesc.hidden = !!dated;
  }

  /* ── 주문 상태 변경 · 숨김 처리 ──────────────────────── */
  /* 취소 주문은 삭제, 취소·배송완료 주문은 목록에서만 숨김 */
  function askDeleteOrder(orderNo) {
    var s = window.APOStore;
    if (!s || !s.deleteOrder) {
      toast("주문 정리를 사용할 수 없습니다.", "warn");
      return;
    }
    var ask = "취소된 주문을 완전히 삭제할까요?\n삭제하면 되돌릴 수 없고, 주문 안의 상품 기록도 사라지며 손님의 주문 내역에서도 지워집니다.";
    if (!window.confirm(orderNo + "\n\n" + ask)) return;

    s.deleteOrder(orderNo).then(function (res) {
      var action = (res && res.action) || "deleted";
      toast(orderNo + " · " + (action === "hidden" ? "주문 목록에서 숨겼습니다." : "주문을 삭제했습니다."), "ok");
      return loadOrders();
    }).catch(function (err) {
      toast((err && err.message) || "주문을 정리하지 못했습니다.", "warn");
    });
  }

  /* ── 카드결제 취소 (페이앱 paycancel) ────────────────── */
  function askCardCancel(orderNo) {
    var s = window.APOStore;
    if (!s || !s.payappCancel) {
      toast("카드결제 취소를 사용할 수 없습니다.", "warn");
      return;
    }
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    var paid = target && ["paid", "opened", "preparing"].indexOf(target.status) >= 0;
    var ask = paid
      ? "카드 결제를 취소하고 환불할까요?\n승인 취소 후 카드사 기준 3~5영업일 안에 취소가 반영됩니다. 주문은 취소로 바뀌고 재고·적립금은 자동으로 되돌아갑니다."
      : "아직 결제되지 않은 카드 요청을 취소할까요?\n주문이 취소되고 재고가 복구됩니다.";
    if (!window.confirm(orderNo + "\n\n" + ask)) return;

    toast(orderNo + " · 카드결제를 취소하는 중…");
    s.payappCancel(orderNo, paid ? "관리자 카드결제 취소" : "미결제 요청 취소")
      .then(function () {
        toast(orderNo + " · 페이앱 취소를 접수했습니다. 잠시 후 상태가 바뀝니다.", "ok");
        /* 접수 직후 한 번, 웹훅으로 상태가 바뀔 때를 기다려 한 번 더 새로고침합니다. */
        loadOrders();
        setTimeout(function () { loadOrders(); }, 2500);
      })
      .catch(function (err) {
        toast((err && err.message) || "카드결제 취소에 실패했습니다.", "warn");
      });
  }

  function toggleOrderHidden(orderNo, hidden) {
    var s = window.APOStore;
    if (!s || !s.setOrderHidden) {
      toast("주문 숨기기를 사용할 수 없습니다.", "warn");
      return;
    }
    var ask = hidden
      ? "사장님 주문 목록에서만 숨길까요?\n(손님의 주문 내역에는 그대로 남습니다.)"
      : "숨김을 해제해 다시 보이게 할까요?";
    if (!window.confirm(orderNo + "\n\n" + ask)) return;

    s.setOrderHidden(orderNo, hidden).then(function () {
      toast(orderNo + " · " + (hidden ? "주문 목록에서 숨겼습니다." : "다시 보이게 했습니다."), "ok");
      return loadOrders();
    }).catch(function (err) {
      toast((err && err.message) || "주문을 처리하지 못했습니다.", "warn");
    });
  }

  /* ── 배송완료: 택배사 · 송장번호 입력 창 ────────────── */
  var shipNo = "";
  var shipBusy = false;

  function openShipModal(orderNo) {
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    if (!target) return;

    shipNo = orderNo;
    var sel = $("shipCompanyInput");
    var custom = $("shipCompanyCustom");
    var wrap = $("shipCompanyCustomWrap");
    var tr = $("shipTrackingInput");
    var known = ["CJ대한통운", "우체국택배", "한진택배", "롯데택배", "로젠택배",
      "CU편의점택배", "GS25편의점택배", "경동택배", "대신택배", "합동택배"];
    var company = String(target.shipping_company || "").trim();
    if (sel) {
      if (company && known.indexOf(company) < 0) { sel.value = "__custom"; if (custom) custom.value = company; }
      else sel.value = company;
    }
    if (wrap) wrap.hidden = !(sel && sel.value === "__custom");
    if (tr) tr.value = String(target.tracking_no || "");

    var desc = $("shipModalDesc");
    if (desc) {
      desc.innerHTML = "<b>" + esc(orderNo) + "</b> · " + esc(target.customer_name || "손님") + " 님";
    }

    shipBusy = false;
    var btn = $("shipSubmitBtn");
    setBusy(btn, false);
    var modal = $("shipModal");
    if (modal) modal.hidden = false;
    document.body.classList.add("modal-open");
    /* 배송준비중 주문은 바로 송장번호를 남길 수 있게 입력란으로 커서를 옴깁니다. */
    if (target.status === "preparing" && tr) {
      setTimeout(function () { try { tr.focus(); } catch (e) { /* 무시 */ } }, 80);
    }
  }

  function closeShipModal() {
    var modal = $("shipModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("modal-open");
    shipNo = "";
    shipBusy = false;
  }

  function submitShip() {
    var s = window.APOStore;
    if (!s || !shipNo || shipBusy) return;

    var sel = $("shipCompanyInput");
    var custom = $("shipCompanyCustom");
    var tr = $("shipTrackingInput");
    var company = sel ? String(sel.value || "") : "";
    if (company === "__custom") company = custom ? String(custom.value || "").trim() : "";
    var tracking = tr ? String(tr.value || "").trim() : "";

    if (!company && tracking) {
      toast("택배사를 먼저 골라 주세요. 송장번호만 있으면 배송 조회가 열리지 않습니다.", "warn");
      if (sel) sel.focus();
      return;
    }
    if (company && !tracking) {
      toast("송장번호를 넣어 주세요. (송장번호 없이 배송완료만 하려면 택배사를 [선택 안 함]으로 두세요)", "warn");
      if (tr) tr.focus();
      return;
    }
    if (tracking && !/^[0-9A-Za-z-]{4,24}$/.test(tracking)) {
      toast("송장번호는 숫자·영문·- 로 4~24자리까지 입력할 수 있습니다.", "warn");
      if (tr) tr.focus();
      return;
    }

    var no = shipNo;
    shipBusy = true;
    var btn = $("shipSubmitBtn");
    setBusy(btn, true, "처리 중…");

    s.setOrderStatus(no, "shipped", { company: company, tracking: tracking })
      .then(function () {
        shipBusy = false;
        setBusy(btn, false);
        closeShipModal();
        toast(no + " · 배송완료 처리했습니다." + (tracking ? " (" + company + " " + tracking + ")" : ""), "ok");
        return loadOrders();
      })
      .catch(function (err) {
        shipBusy = false;
        setBusy(btn, false);
        var raw = (err && (err.message || "")) + " " + (err && err.code ? err.code : "");
        var msg = (err && err.code === "PGRST202") || /could not find the function|schema cache/i.test(raw)
          ? "택배사·송장번호를 저장하려면 SQL 패치(supabase-patch-shipping-2.sql)가 필요합니다. 지금은 택배사·송장번호를 비우고 [배송완료]만 할 수 있습니다."
          : ((err && err.message) || "배송완료로 바꾸지 못했습니다.");
        toast(msg, "warn");
      });
  }

  /* ── 배송준비중: 이번 주문에서 나온 힛 번호 선택 ──────────
     [배송준비중]을 누르면 바로 바꾸지 않고, 이번 주문이 번호판에서 고른 번호를
     눌러 힛 번호를 고르게 한 뒤 상태(preparing)와 hit_count·hit_seats·
     oripa_tickets.is_hit 를 함께 저장합니다.
     방송 화면의 '남은 힛' = 14 − (배송준비중·배송완료 오리파 주문의 hit_count 합) */
  var HIT_TOTAL = 14;
  var hitNo = "";
  var hitBusy = false;
  var hitSeats = [];      /* 선택한 힛 번호 [{product_id, seat_no}] */
  var hitSeatMode = false; /* 번호 버튼이 있으면 true, 없으면(예전 주문) 숫자 입력 */

  /* 지금 남은 힛(고른 주문 제외) — 서버 계산과 같은 기준(배송준비중·배송완료 + 오리파) */
  function oripaRemainingHits(skipNo) {
    var left = HIT_TOTAL;
    orders.forEach(function (o) {
      if (skipNo && o.order_no === skipNo) return;
      if (o.status !== "preparing" && o.status !== "shipped") return;
      if ((Number(o.oripa_qty) || 0) <= 0) return;
      left -= Number(o.hit_count) || 0;
    });
    return Math.max(0, left);
  }

  /* 이 주문이 번호판에서 고른 번호들 — 상품별로 묶어 돌려줍니다. */
  function hitSeatItemsOf(o) {
    var out = [];
    ((o && o.items) || []).forEach(function (it) {
      if (!it) return;
      var raw = it.seat_numbers || it.seats;
      if (!Array.isArray(raw) || !raw.length) return;
      var seats = [];
      raw.forEach(function (n) {
        var v = Math.floor(Number(n) || 0);
        if (v > 0 && seats.indexOf(v) < 0) seats.push(v);
      });
      if (!seats.length) return;
      out.push({
        product_id: String(it.product_id || ""),
        product_name: String(it.product_name || ""),
        seats: seats,
      });
    });
    return out;
  }

  function hitSeatOn(pid, seat) {
    var p = String(pid || "");
    var n = Math.floor(Number(seat) || 0);
    for (var i = 0; i < hitSeats.length; i++) {
      if (String(hitSeats[i].product_id || "") === p && Number(hitSeats[i].seat_no) === n) return true;
    }
    return false;
  }

  function hitSeatNumsText() {
    var nums = hitSeats.map(function (x) { return Math.floor(Number(x.seat_no) || 0); })
      .filter(function (n) { return n > 0; })
      .sort(function (a, b) { return a - b; });
    return nums.map(function (n) { return "#" + n; }).join(" ");
  }

  function pickedHitValue() {
    if (hitSeatMode) return hitSeats.length;
    var input = $("hitFallbackInput");
    var raw = input ? String(input.value).replace(/[^0-9]/g, "") : "";
    if (!raw) return null;
    return Math.floor(Number(raw));
  }

  function paintHitPreview() {
    var box = $("hitPreview");
    if (!box) return;
    var v = pickedHitValue();
    var left = oripaRemainingHits(hitNo);
    if (v == null) {
      box.innerHTML = "지금 방송 화면 남은 힛 <b>" + left + "개</b>";
      return;
    }
    box.innerHTML = "지금 방송 화면 남은 힛 <b>" + left + "개</b> → 이 주문을 넘기면 <b>" +
      Math.max(0, left - v) + "개</b>" +
      (hitSeatMode && hitSeats.length
        ? ' <span class="hitpreview__nums">' + esc(hitSeatNumsText()) + "</span>"
        : "");
  }

  /* 주문 번호 버튼 그리드 — 아무것도 안 누르면 0개(꽝), 누른 번호만 힛 */
  function paintHitSeatPick() {
    var host = $("hitSeatPick");
    var fb = $("hitFallbackWrap");
    var target = null;
    orders.forEach(function (o) { if (o.order_no === hitNo) target = o; });
    var items = hitSeatItemsOf(target);
    if (!host) return;
    if (!items.length) {
      hitSeatMode = false;
      host.hidden = true;
      host.innerHTML = "";
      if (fb) fb.hidden = false;
      return;
    }
    hitSeatMode = true;
    if (fb) fb.hidden = true;
    var multi = items.length > 1;
    var html = "";
    items.forEach(function (it) {
      html += '<div class="hitseats__group">' +
        (multi ? '<span class="hitseats__name">' + esc(it.product_name || "오리파") + "</span>" : "") +
        '<div class="hitseats__grid">';
      it.seats.slice().sort(function (a, b) { return a - b; }).forEach(function (n) {
        var on = hitSeatOn(it.product_id, n);
        html += '<button class="hitseat' + (on ? " is-on" : "") + '" type="button"' +
          ' data-hit-pid="' + esc(it.product_id) + '" data-hit-seat="' + n + '"' +
          ' aria-pressed="' + (on ? "true" : "false") + '"' +
          ' aria-label="' + n + "번" + (on ? " 힛" : "") + '">' +
          '<span class="hitseat__num">' + n + "</span>" +
          '<span class="hitseat__crown" aria-hidden="true">👑</span>' +
          "</button>";
      });
      html += "</div></div>";
    });
    host.innerHTML = html;
    host.hidden = false;
  }

  function toggleHitSeat(btn) {
    var pid = String(btn.getAttribute("data-hit-pid") || "");
    var seat = Math.floor(Number(btn.getAttribute("data-hit-seat")) || 0);
    if (seat <= 0) return;
    var idx = -1;
    for (var i = 0; i < hitSeats.length; i++) {
      if (String(hitSeats[i].product_id || "") === pid && Number(hitSeats[i].seat_no) === seat) { idx = i; break; }
    }
    if (idx >= 0) hitSeats.splice(idx, 1);
    else hitSeats.push({ product_id: pid, seat_no: seat });
    var on = idx < 0;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", seat + "번" + (on ? " 힛" : ""));
    paintHitPreview();
    paintHitCombo();
  }

  /* ── 오리파 2구 이상 "한 번에 처리" (꽝 적립금 + 🏆 당첨 + 배송준비중) ──
     [배송준비중] 모달에서 꽝 적립금 지급 · 당첨 표시를 함께 처리할 주문인지 봅니다.
     · 오리파 2구 이상 · 꽝 적립금(points_1000) · 회원 주문 · 아직 미지급 */
  function comboEligibleOf(o) {
    if (!o) return false;
    if ((Number(o.oripa_qty) || 0) < 2) return false;
    if (missKindOf(o) !== "points_1000") return false;
    if (!o.user_id) return false;
    if (o.miss_points_awarded) return false;
    return missInfoOf(o).qty >= 2;
  }

  /* 꽝 구수 = 총 구수 − 선택한 힛 개수 (자동 계산) */
  function hitComboAutoSlots(target) {
    var info = missInfoOf(target);
    var hits = pickedHitValue();
    if (hits == null) return null;
    return Math.max(0, info.qty - hits);
  }

  function paintHitCombo() {
    var chk = $("hitComboMissChk");
    var row = $("hitComboMissRow");
    var box = $("hitCombo");
    var target = null;
    orders.forEach(function (o) { if (o.order_no === hitNo) target = o; });
    if (!target) return;
    var combo = comboEligibleOf(target);
    var info = missInfoOf(target);
    var slots = hitComboAutoSlots(target);
    /* 오리파 2구 이상 한 번에 처리 대상이 아니거나, 고른 번호가 모두 힛(꽝 0구)이면 숨김 */
    if (box) box.hidden = !(combo && slots != null && slots > 0);
    var slotsIn = $("hitComboSlots");
    if (slotsIn) {
      slotsIn.min = "1";
      slotsIn.max = String(Math.max(1, info.qty));
      slotsIn.value = slots == null ? "1" : String(slots);
    }
    var on = !!(chk && chk.checked) && box && !box.hidden;
    if (row) row.hidden = !on;
    var pv = $("hitComboPreview");
    if (!pv) return;
    if (!on) { pv.textContent = ""; return; }
    pv.textContent = "= " + (slots == null ? "0P" : pts(missPointsFor(target, slots)));
  }

  function openHitModal(orderNo) {
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    if (!target) return;

    hitNo = orderNo;
    hitBusy = false;
    var qty = Number(target.oripa_qty) || 0;
    var combo = comboEligibleOf(target);
    var meta = $("hitMeta");
    if (meta) {
      meta.innerHTML = "<b>" + esc(orderNo) + "</b> · " + esc(target.customer_name || "손님") + " 님" +
        (qty ? " · 오리파 " + qty + "구" : "");
    }

    /* 주문할 때 고른 번호들 — 없으면(예전 주문) 숫자 입력칸으로 대체 */
    var seatItems = hitSeatItemsOf(target);
    hitSeats = [];
    hitSeatMode = seatItems.length > 0;
    if (hitSeatMode) {
      var stored = Array.isArray(target.hit_seats) ? target.hit_seats : [];
      stored.forEach(function (x) {
        var pid = x && typeof x === "object" ? String(x.product_id || "") : "";
        var sn = Math.floor(Number(x && typeof x === "object" ? x.seat_no : x) || 0);
        if (sn <= 0) return;
        for (var i = 0; i < seatItems.length; i++) {
          var it = seatItems[i];
          if (it.seats.indexOf(sn) < 0) continue;
          if (pid && it.product_id !== pid) continue;
          if (!hitSeatOn(it.product_id, sn)) hitSeats.push({ product_id: it.product_id, seat_no: sn });
          break;
        }
      });
    }
    if ($("hitFallbackInput")) $("hitFallbackInput").value = hitSeatMode ? "" : "1";
    /* 이미 적어 둔 당첨 상품 메모가 있으면 그대로 보여 줍니다(고쳐서 저장 가능). */
    if ($("hitNoteInput")) $("hitNoteInput").value = prizeNoteText(target);
    paintHitSeatPick();

    /* 오리파 2구 이상 · 꽝 적립금(회원 · 미지급) → "🏆 당첨 표시 + 꽝 적립금 같이 지급" 칸 */
    if (combo) {
      var info = missInfoOf(target);
      var chk = $("hitComboMissChk");
      if (chk) chk.checked = true;
      var unit = $("hitComboUnit");
      if (unit) unit.textContent = "구 × " + missUnitText(info);
    }
    /* 2구 이상 오리파인데 한 번에 처리 대상이 아닐 때(이미 지급 완료 · 비회원 등) 안내 */
    var note = $("hitComboNote");
    if (note) {
      var noteMsg = "";
      if (qty >= 2 && !combo && target.oripa_result !== "win") {
        if (target.miss_points_awarded) {
          noteMsg = "꽝 적립금 " + pts(Number(target.miss_points) || 0) + " 지급완료 · 확인하면 🏆 당첨 표시까지 함께 처리합니다.";
        } else if (!target.user_id) {
          noteMsg = "비회원 주문 · 확인하면 🏆 당첨 표시까지 함께 처리합니다.";
        } else if (missKindOf(target) !== "points_1000") {
          noteMsg = "꽝 적립금 없는 주문 · 확인하면 🏆 당첨 표시까지 함께 처리합니다.";
        }
      }
      note.textContent = noteMsg;
      note.hidden = !noteMsg;
    }
    var sub = $("hitSubmitBtn");
    if (sub) {
      sub.textContent = combo ? "한 번에 처리" : "배송준비중으로";
      delete sub.dataset.label;
    }

    paintHitCombo();
    paintHitPreview();
    setBusy($("hitSubmitBtn"), false);
    var modal = $("hitModal");
    if (modal) modal.hidden = false;
    document.body.classList.add("modal-open");
  }

  function closeHitModal() {
    var modal = $("hitModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("modal-open");
    hitNo = "";
    hitBusy = false;
    hitSeats = [];
    hitSeatMode = false;
  }

  function submitHit() {
    var s = window.APOStore;
    if (!s || !hitNo || hitBusy) return;
    var n = pickedHitValue();
    if (n == null || isNaN(n) || n < 0 || n > 200) {
      toast("힛 개수를 0~200 사이로 골라 주세요.", "warn");
      return;
    }

    var no = hitNo;
    var note = $("hitNoteInput") ? String($("hitNoteInput").value || "").trim() : "";
    var target = null;
    orders.forEach(function (o) { if (o.order_no === no) target = o; });

    /* 2구 이상 한 번에 처리: 꽝 구수는 (총 구수 − 선택한 힛 개수) 로 자동 */
    var comboOn = false;
    var comboSlots = 0;
    if (comboEligibleOf(target)) {
      var chk = $("hitComboMissChk");
      var autoSlots = hitComboAutoSlots(target);
      if (chk && chk.checked && autoSlots != null && autoSlots >= 1) {
        comboSlots = autoSlots;
        comboOn = true;
      }
    }

    /* 당첨 표시 — 아직 표시 안 된 주문은 힛 개수가 1개 이상일 때 [🏆 당첨]으로 표시합니다.
       2구 이상 주문은 배송준비중으로 넘기면서 [🏆 당첨]으로 표시합니다(일부 당첨).
       힛 0개일 때는 아무 결과도 표시하지 않습니다.
       (예전 DB에 oripa_result = 'miss'로 남은 주문은 결과 없음으로 봅니다.) */
    var autoResult = "";
    if (!comboOn && target && target.oripa_result !== "win" && n > 0) autoResult = "win";

    /* 번호 버튼 모드에서만 힛 번호를 함께 보냅니다(예전 주문은 개수만 저장). */
    var payloadSeats = null;
    if (hitSeatMode) {
      payloadSeats = hitSeats.map(function (x) {
        return { product_id: x.product_id, seat_no: x.seat_no };
      });
    }

    hitBusy = true;
    var btn = $("hitSubmitBtn");
    setBusy(btn, true, "처리 중…");

    var awarded = null;
    var steps = Promise.resolve();
    /* 1) 꽝 적립금 지급 (필요하면 [당첨] 표시까지) → 2) [배송준비중] + 힛 번호·메모 저장 */
    if (comboOn) {
      var wantWin = n > 0;
      steps = steps.then(function () {
        return awardMissKeepingWin(s, no, comboSlots, target ? target.oripa_result : "", wantWin);
      }).then(function (res) { awarded = res; });
    }

    steps.then(function () {
      return s.setOrderStatus(no, "preparing", null, n, note, payloadSeats);
    }).then(function () {
      hitBusy = false;
      setBusy(btn, false);
      var hitNums = hitSeatMode && n > 0 ? " (" + hitSeatNumsText() + ")" : "";
      closeHitModal();
      filter = "preparing";
      var auto = autoResult && s.setOripaResult
        ? s.setOripaResult(no, autoResult).catch(function () { return null; })
        : Promise.resolve(null);
      return auto.then(function () {
        var msg;
        if (comboOn) {
          var amt = awarded && awarded.amount != null ? awarded.amount : missPointsFor(target, comboSlots);
          msg = no + " · " + (n > 0 ? "🏆 당첨 + " : "") + "꽝 적립금 " + pts(amt) +
            " + 힛 " + n + "개" + hitNums + " [배송준비중] 한 번에 처리했습니다." + (note ? " 🏷️ " + note : "");
        } else {
          msg = no + " · 힛 " + n + "개" + hitNums + "로 [배송준비중] 처리했습니다." +
            (note ? " 🏷️ " + note : "") +
            (autoResult ? " (🏆 당첨으로 표시)" : "");
        }
        toast(msg, "ok");
        return loadOrders();
      });
    }).catch(function (err) {
      hitBusy = false;
      setBusy(btn, false);
      var raw = (err && (err.message || "")) + " " + (err && err.code ? err.code : "");
      var msg = (err && err.code === "PGRST202") || /could not find the function|schema cache/i.test(raw)
        ? "힛 번호를 저장하려면 SQL 패치(supabase-patch-oripa-hit-seats-20261228.sql)가 필요합니다."
        : ((err && err.message) || "배송준비중으로 바꾸지 못했습니다.");
      toast(msg, "warn");
      /* 한 번에 처리 중 적립금 지급까지 끝난 뒤 실패했을 수 있어 목록을 맞춥니다. */
      loadOrders();
    });
  }

  /* ── 당첨 상품 / 배송 메모만 고치기 (주문 카드 [수정]) ──── */
  var noteNo = "";
  var noteBusy = false;

  function openPrizeNoteModal(orderNo) {
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    if (!target) return;

    noteNo = orderNo;
    noteBusy = false;
    var qty = Number(target.oripa_qty) || 0;
    var desc = $("prizeNoteDesc");
    if (desc) {
      desc.innerHTML = "<b>" + esc(orderNo) + "</b> · " + esc(target.customer_name || "손님") + " 님" +
        (qty ? " · 오리파 <b>" + qty + "구</b>" : "");
    }
    if ($("prizeNoteInput")) $("prizeNoteInput").value = prizeNoteText(target);
    setBusy($("prizeNoteSubmitBtn"), false);
    var modal = $("prizeNoteModal");
    if (modal) modal.hidden = false;
    document.body.classList.add("modal-open");
    setTimeout(function () { try { if ($("prizeNoteInput")) $("prizeNoteInput").focus(); } catch (err) { /* 무시 */ } }, 40);
  }

  function closePrizeNoteModal() {
    var modal = $("prizeNoteModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("modal-open");
    noteNo = "";
    noteBusy = false;
  }

  function submitPrizeNote() {
    var s = window.APOStore;
    if (!s || !noteNo || noteBusy) return;
    if (!s.setOrderPrizeNote) {
      toast("당첨 상품 메모를 저장하려면 SQL 패치(supabase-patch-order-prize-note.sql)가 필요합니다.", "warn");
      return;
    }

    var no = noteNo;
    var note = $("prizeNoteInput") ? String($("prizeNoteInput").value || "").trim() : "";
    noteBusy = true;
    var btn = $("prizeNoteSubmitBtn");
    setBusy(btn, true, "저장 중…");

    s.setOrderPrizeNote(no, note).then(function () {
      noteBusy = false;
      setBusy(btn, false);
      closePrizeNoteModal();
      toast(no + (note ? " · 🏷️ " + note + " 로 적었습니다." : " · 당첨 상품 메모를 지웠습니다."), "ok");
      return loadOrders();
    }).catch(function (err) {
      noteBusy = false;
      setBusy(btn, false);
      toast((err && err.message) || "메모를 저장하지 못했습니다.", "warn");
    });
  }

  /* ── 실수 복구: 배송준비중 → 개봉완료 (힛 0개로 초기화) ─────
     잘못 누른 [배송준비중]을 되돌려 오버레이의 남은 힛을 다시 채웁니다.
     적립금(꽝 보상)은 이 함수에서 건드리지 않으므로 중복 지급될 일이 없습니다. */
  function askReopen(orderNo) {
    var s = window.APOStore;
    if (!s) return;
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    var hit = target ? Number(target.hit_count) || 0 : 0;
    var back = oripaRemainingHits(orderNo);
    var msg = "실수로 [배송준비중]으로 넘겼나요?\n\n" + orderNo + " 주문을 [개봉완료]로 되돌립니다.\n" +
      (hit ? "기록된 힛 " + hit + "개가 0개로 초기화되고, " : "힛 개수가 0개로 초기화되고, ") +
      "방송 화면의 남은 힛이 " + back + "개로 돌아갑니다.\n\n" +
      "(적립금·꽝 보상은 그대로 두고 상태만 되돌립니다. 송장번호를 이미 넣었다면 그대로 남습니다.)";
    if (!window.confirm(msg)) return;

    s.setOrderStatus(orderNo, "opened", null, 0, null, []).then(function () {
      toast(orderNo + " · [개봉완료]로 되돌렸습니다 — 힛 0개, 방송 화면 남은 힛 " + back + "개", "ok");
      return loadOrders();
    }).catch(function (err) {
      toast((err && err.message) || "개봉완료로 되돌리지 못했습니다.", "warn");
    });
  }

  /* ── 실수 복구: 배송완료 → 배송준비중 ───────────────────
     송장을 잘못 넣었거나 실수로 [배송완료]를 눌렀을 때 되돌립니다.
     hit_count 는 넘기지 않아(null) 이미 차감된 힛 개수를 그대로 보존하고,
     적립금 지급/회수 함수는 부르지 않습니다(중복 지급·회수 방지). */
  function askBackPreparing(orderNo) {
    var s = window.APOStore;
    if (!s) return;
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    var hit = target ? Number(target.hit_count) || 0 : 0;
    var track = target && (target.shipping_company || target.tracking_no)
      ? "\n송장(" + [target.shipping_company, target.tracking_no].filter(Boolean).join(" ") + ")은 그대로 남습니다."
      : "";
    var msg = "이 주문을 배송준비중 상태로 되돌리시겠어요?\n\n" + orderNo + " 주문을 [배송완료] → [배송준비중]으로 되돌립니다.\n" +
      "차감된 힛 " + hit + "개는 그대로 보존되고, 적립금도 건드리지 않습니다." + track;
    if (!window.confirm(msg)) return;

    s.setOrderStatus(orderNo, "preparing").then(function () {
      filter = "preparing";
      toast(orderNo + " · [배송준비중]으로 되돌렸습니다 — 힛 " + hit + "개 그대로", "ok");
      return loadOrders();
    }).catch(function (err) {
      toast((err && err.message) || "배송준비중으로 되돌리지 못했습니다.", "warn");
    });
  }

  function changeStatus(orderNo, status) {
    var s = window.APOStore;
    if (!s) return;
    var target = null;
    orders.forEach(function (o) { if (o.order_no === orderNo) target = o; });

    /* 배송완료는 택배사·송장번호를 넣는 창을 거칩니다(빈칸 완료 가능). */
    if (status === "shipped") { openShipModal(orderNo); return; }

    /* 배송준비중은 이번 주문에서 나온 힛 개수를 먼저 고릅니다. */
    if (status === "preparing") { openHitModal(orderNo); return; }

    var ask = {
      paid: "입금이 확인되었습니까? 상태를 [입금완료]로 바꿉니다.",
      opened: "이 주문을 [개봉완료]로 바꿀까요?\n\n꽝 적립금은 지급하지 않고 상태만 개봉완료로 넘깁니다. (상품에 꽝 적립금이 꺼져 있어 적립금이 들어가지 않습니다)",
      cancelled: "주문을 취소할까요?\n차감된 재고가 자동으로 복구되고, 0이었던 상품은 다시 판매 상태가 됩니다.",
    }[status];
    if (ask && !window.confirm(ask)) return;

    s.setOrderStatus(orderNo, status).then(function () {
      var label = (STATUS[status] || {}).label || status;
      toast((target ? target.order_no + " · " : "") + label + " 처리했습니다.", "ok");
      return loadOrders();
    }).catch(function (err) {
      toast((err && err.message) || "처리하지 못했습니다.", "warn");
    });
  }

  /* ── 상품 관리 ────────────────────────────────────────── */
  function thumbMarkup(p) {
    if (p.image) {
      return '<img src="' + esc(p.image) + '" alt="" loading="lazy" />';
    }
    return '<span aria-hidden="true">' + esc(p.glyph || "📦") + "</span>";
  }

  function rowMeta(p) {
    var s = window.APOStore;
    return [
      TYPE[p.type] || (p.type === "single" ? "기타" : p.type),
      GAME[p.game] || p.game,
      p.edition ? (EDITION[p.edition] || p.edition) : null,
      won(p.price) + " / " + (s ? s.unitOf(p) : "개"),
      "재고 " + p.stock,
    ].filter(Boolean).join(" · ");
  }

  function earnBadgeMarkup(p) {
    if (!p || p.earnPoints === false) return "";
    var t = shopRateText();
    if (Number(t) <= 0) return "";
    return '<span class="prow__earn" title="입금 확인 시 적립">적립 ' + esc(t) + "%</span>";
  }

  function productRow(p, isFirst, isLast) {
    var fid = "photo-" + p.id;
    return (
      '<article class="prow" data-id="' + esc(p.id) + '"' + (p.hidden === true ? ' data-hidden="true"' : "") + ">" +
      '<div class="prow__top">' +
      '<div class="prow__thumb" data-id="' + esc(p.id) + '">' + thumbMarkup(p) + "</div>" +
      '<div class="prow__meta" role="button" tabindex="0" aria-label="' + esc(p.name) + ' 손님 화면 미리보기">' +
      /* 제목 줄 — 상품명만 (상태 배지는 제거, 품절은 대표 사진의 솔드아웃 표시로 구분) */
      '<div class="prow__titleline">' +
      '<b class="prow__title" data-title>' + esc(p.name) + "</b>" +
      "</div>" +
      '<span class="prow__sub" data-sub>' + esc(rowMeta(p)) + "</span>" +
      /* 배지 줄 — [이번 회차 결제] 알약 바로 오른쪽에 [적립 N%] 나란히 */
      '<div class="prow__badges">' +
      roundPillMarkup(p) +
      earnBadgeMarkup(p) +
      "</div>" +
      "</div>" +
      '<div class="prow__topbtns">' +
      /* 상품 순서 — 폰에서도 누르기 편한 큰 ▲ / ▼ 버튼 (누르면 바로 저장) */
      '<span class="prow__move" role="group" aria-label="상품 순서">' +
      '<button class="prow__movebtn" type="button" data-move="up" aria-label="위로 이동" title="위로 이동"' + (isFirst ? " disabled" : "") + '>▲</button>' +
      '<button class="prow__movebtn" type="button" data-move="down" aria-label="아래로 이동" title="아래로 이동"' + (isLast ? " disabled" : "") + '>▼</button>' +
      "</span>" +
      '<button class="btn btn--ghost btn--xs" type="button" data-edit-toggle>수정</button>' +
      (p.hidden === true
        ? '<button class="btn btn--gold btn--xs" type="button" data-quick-unhide>숨김 해제</button>' +
          '<button class="btn btn--danger btn--xs" type="button" data-quick-delete>삭제</button>'
        : '<button class="btn btn--ghost btn--xs" type="button" data-quick-hide>숨김</button>') +
      "</div>" +
      "</div>" +
      /* 카드 아래 — [👁 손님 화면 보기] 만 (판매 상태 배지는 제목 옆으로 옮김) */
      '<div class="prow__foot">' +
      '<button class="prow__peek" type="button" data-pv-open="' + esc(p.id) + '" aria-label="' + esc(p.name) + ' 손님이 보는 화면 보기">👁 손님 화면 보기</button>' +
      "</div>" +

      '<div class="prow__edit" hidden>' +
      '<div class="prow__editbar">' +
      '<span>상품 수정</span>' +
      '<button class="btn btn--gold btn--xs" type="button" data-product-save>저장</button>' +
      "</div>" +
      '<div class="prow__grid">' +
      '<label class="pf pf--wide"><span>상품명</span>' +
      '<input type="text" data-field="name" maxlength="60" value="' + esc(p.name) + '" /></label>' +
      '<div class="pf pf--wide"><span>대표 사진</span>' +
      '<div class="pf__photo">' +
      '<input type="file" accept="image/*" id="' + esc(fid) + '" data-photo-input="' + esc(p.id) + '" hidden />' +
      '<label class="btn btn--ghost btn--xs" for="' + esc(fid) + '">사진 선택</label>' +
      '<input type="text" data-field="image_url" value="' + esc(p.imageUrl || "") + '" placeholder="사진 주소 (사진을 고르면 자동 입력)" />' +
      '<span class="pf__busy" hidden>올리는 중…</span>' +
      '</div>' +
      '<span class="pf__preview" data-preview' + (p.image ? "" : " hidden") + ">" +
      photoPreviewMarkup(p.id, p.name, p.image) +
      "</span>" +
      "</div>" +
      '<label class="pf"><span>종목</span>' +
      '<select data-field="game">' + options(GAME, p.game) + "</select></label>" +
      '<label class="pf"><span>유형</span>' +
      '<select data-field="type">' + options(TYPE, p.type === "single" ? "etc" : p.type) + "</select></label>" +
      '<label class="pf"><span>판본</span>' +
      '<select data-field="edition">' + options(EDITION, p.edition || "") + "</select></label>" +
      '<label class="pf"><span>가격(원)</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" data-comma data-field="price" value="' + esc(commaNum(p.price)) + '" /></label>' +
      '<label class="pf"><span>재고</span>' +
      '<input type="number" inputmode="numeric" min="0" max="99999" data-field="stock" value="' + p.stock + '" /></label>' +
      startNoFieldMarkup(false, p.startNo, p.type === "oripa") +
      earnFieldMarkup('data-earn-toggle data-field="earn_points"', p.earnPoints !== false) +
      '<label class="pf pf--wide"><span>한줄 설명</span>' +
      '<input type="text" data-field="subtitle" maxlength="80" value="' + esc(p.subtitle || "") + '" placeholder="예: SV8a / 슈링크 O" /></label>' +
      descEditorMarkup(p.description || "") +
      oripaBoxMarkup(p) +
      "</div>" +

      '<div class="prow__actions">' +
      '<button class="btn btn--gold btn--sm" type="button" data-product-save>저장</button>' +
      '<button class="btn btn--danger btn--sm" type="button" data-product-delete>삭제</button>' +
      '<button class="btn btn--text btn--xs" type="button" data-edit-toggle>닫기</button>' +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  /* ── 상품 미리보기 ─────────────────────────────────────────
     상품 사진·이름을 누르면 손님이 보는 화면을 그대로 띄웁니다.
     · 손님 화면: index.html?preview=<상품id> — 숨김(비공개) 상품도 열립니다.
     · 오리파: 위 [손님 화면] ↔ [오버레이 화면] 으로 방송에 내보내는 오버레이까지 확인.
     · 미리보기 안에서는 주문 버튼이 눌리지 않습니다(실수로 주문이 만들어지지 않게). */
  var PREVIEW_OVERLAY = {
    "db-d115e5adf7": "overlay-ev.html",    /* 2.5만원 100구 이브이 오리파 */
    "db-b921a371c2": "overlay-4man.html",  /* 4만원 100구 오리파 */
    "db-7a297a82ad": "overlay-8gu.html",   /* 메가드림 뮤츠 6구 오리파 */
    "db-f0c424bbfa": "overlay-crown151.html" /* 숨겨진 진짜 왕관을 찾아라! (151 이상해꽃) */
  };
  var pv = { id: "", tab: "shop", opener: null };
  /* 뒤로가기 처리용 — 창을 열 때 히스토리에 한 칸을 쌓고(pushed),
     창을 직접 닫으면(닫기·×·ESC·배경) 그 칸을 되돌립니다. */
  var pvHist = { pushed: false, ignore: 0 };

  /* 오버레이 파일은 저마다 PRODUCT_ID(또는 LEFT_ID·RIGHT_ID)로 상품을 가리킵니다.
     그래서 새 오버레이를 올리면 그 상품 미리보기에 [오버레이 화면] 탭이 저절로 생깁니다.
     (위 표는 바로 뜨게 하는 빠른 길이고, 표에 없으면 오버레이 파일들을 한 번 읽어 찾습니다.) */
  var PREVIEW_OVERLAY_FILES = ["overlay-ev.html", "overlay-4man.html", "overlay-8gu.html", "overlay-crown151.html", "overlay.html", "overlay-event.html"];
  var overlayIndex = null;
  var overlayScan = null;

  function scanOverlays() {
    if (overlayIndex) return Promise.resolve(overlayIndex);
    if (overlayScan) return overlayScan;
    if (!window.fetch) return Promise.resolve({});
    overlayScan = Promise.all(PREVIEW_OVERLAY_FILES.map(function (file) {
      return fetch(file, { cache: "no-store" })
        .then(function (res) { return res.ok ? res.text() : ""; })
        .then(function (txt) { return { file: file, txt: txt || "" }; })
        .catch(function () { return { file: file, txt: "" }; });
    })).then(function (rows) {
      var idx = {};
      rows.forEach(function (row) {
        var ids = [];
        var one = row.txt.match(/PRODUCT_ID\s*=\s*"([^"]+)"/);
        var left = row.txt.match(/LEFT_ID\s*=\s*"([^"]+)"/);
        var right = row.txt.match(/RIGHT_ID\s*=\s*"([^"]+)"/);
        if (one) ids.push(one[1]);
        if (left) ids.push(left[1]);
        if (right) ids.push(right[1]);
        ids.forEach(function (id) {
          if (id && !idx[id]) idx[id] = row.file;   /* 단독 오버레이가 먼저 잡히게 순서대로 */
        });
      });
      overlayIndex = idx;
      return idx;
    });
    return overlayScan;
  }

  function previewOverlay(p) {
    if (!p || p.type !== "oripa") return "";
    return PREVIEW_OVERLAY[p.id] || (overlayIndex && overlayIndex[p.id]) || "";
  }

  function previewProduct(id) {
    var s = window.APOStore;
    if (!s) return null;
    var all = s.allProducts ? s.allProducts() : s.products(true);
    for (var i = 0; i < (all || []).length; i++) {
      if (all[i] && all[i].id === id) return all[i];
    }
    return null;
  }

  function previewMeta(p) {
    var s = window.APOStore;
    return [
      TYPE[p.type] || (p.type === "single" ? "기타" : p.type),
      GAME[p.game] || p.game,
      won(p.price) + " / " + (s ? s.unitOf(p) : "개"),
      "재고 " + p.stock,
    ].filter(Boolean).join(" · ");
  }

  /* 그 탭에서 띄울 주소 — 손님 상세 화면 / 실제 방송 오버레이 */
  function previewUrl(p, tab) {
    if (tab === "overlay") {
      var overlay = previewOverlay(p);
      /* 오버레이도 ?preview=1 이면 투명 대신 확인용 배경이 깔립니다. */
      if (overlay) return overlay + "?preview=1";
    }
    return "index.html?preview=" + encodeURIComponent(p.id);
  }

  function paintPreviewTabs(p) {
    var tabs = $("pvTabs");
    if (!tabs) return;
    var overlay = previewOverlay(p);
    tabs.hidden = !overlay;
    /* 오리파인데 연결된 오버레이가 아직 없으면 그 사실을 알려 줍니다. */
    var shopTip = $("pvShopTip");
    if (shopTip) {
      shopTip.textContent = (p && p.type === "oripa" && !overlay)
        ? "손님에게 보이는 그대로입니다. 이 상품에 연결된 오버레이 화면은 아직 없습니다."
        : "손님에게 보이는 그대로입니다. 미리보기에서는 주문 버튼이 눌리지 않습니다.";
    }
    var btns = tabs.querySelectorAll("[data-pv-tab]");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-pv-tab") === pv.tab;
      btns[i].classList.toggle("is-on", on);
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  function loadPreviewFrame() {
    var p = previewProduct(pv.id);
    if (!p) return;
    var frame = $("pvFrame");
    var loading = $("pvLoading");
    var open = $("pvOpenTab");
    var stage = $("pvStage");
    var tip = $("pvOverlayTip");
    var shopTip = $("pvShopTip");
    var url = previewUrl(p, pv.tab);
    /* 오버레이 화면은 방송에 뜨는 비율(PRISM 5:4) 그대로 보여 줍니다 — 늘어나 보이지 않게. */
    if (stage) stage.classList.toggle("is-overlay", pv.tab === "overlay");
    if (tip) tip.hidden = pv.tab !== "overlay";
    if (shopTip) shopTip.hidden = pv.tab !== "shop";
    if (loading) loading.hidden = false;
    if (frame) frame.src = url;
    if (open) open.href = url;
  }

  function openPreview(id, opener) {
    var p = previewProduct(id);
    if (!p) {
      toast("상품을 찾지 못했습니다. [새로고침]을 누른 뒤 다시 눌러 주세요.", "warn");
      return;
    }
    var modal = $("pvModal");
    if (!modal) return;
    pv.id = id;
    pv.tab = "shop";
    pv.opener = opener || null;

    var title = $("pvTitle");
    if (title) title.textContent = p.name;
    var meta = $("pvMeta");
    if (meta) meta.textContent = previewMeta(p);
    var hiddenNote = $("pvHiddenNote");
    if (hiddenNote) hiddenNote.hidden = p.hidden !== true;

    paintPreviewTabs(p);
    /* 열 때마다 프레임을 새 요소로 시작합니다 — 예전 문서가 남아 있으면
       주소를 넣는 순간 히스토리 한 칸이 생겨 다음 뒤로가기를 가로채기 때문입니다. */
    resetPreviewFrame();
    loadPreviewFrame();
    /* 오리파인데 표에 없으면 오버레이 파일들을 한 번 읽어 그 상품 오버레이를 찾습니다. */
    if (p.type === "oripa" && !previewOverlay(p)) {
      scanOverlays().then(function () {
        if (pv.id !== id) return;
        paintPreviewTabs(p);
      });
    }

    modal.hidden = false;
    document.body.classList.add("modal-open");
    pushPreviewHistory();
    var closeBtn = modal.querySelector(".pvmodal__close");
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* 무시 */ } }
  }

  /* 미리보기 가림막 — 손님 상세가 그려졌는지(또는 오버레이가 로드됐는지) 보고 걷습니다. */
  function hidePreviewLoading() {
    var frame = $("pvFrame");
    var loading = $("pvLoading");
    if (!frame || !loading) return;
    var tries = 0;
    (function tick() {
      tries++;
      var ready = pv.tab === "overlay";   /* 오버레이는 load 만으로 충분 */
      if (!ready) {
        try {
          var doc = frame.contentDocument;
          var modal = doc ? doc.getElementById("detailModal") : null;
          ready = !!(modal && !modal.hidden);
        } catch (e) { ready = false; }
      }
      if (ready || tries > 25) { loading.hidden = true; return; }
      setTimeout(tick, 120);
    })();
  }

  function closePreview(opts) {
    var modal = $("pvModal");
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    /* 뒤로가기 칸 정리·프레임 비우기 순서가 중요합니다.
       프레임 주소를 about:blank 로 바꾸면 그것도 히스토리 한 칸이 되어
       다음 뒤로가기를 가로채기 때문에, 프레임은 “새 칸을 만들지 않는” 방법(노드 교체)으로 비웁니다. */
    if (opts && opts.fromPopstate) pvHist.pushed = false;
    else dropPreviewHistory();
    resetPreviewFrame();
    var loading = $("pvLoading");
    if (loading) loading.hidden = true;
    document.body.classList.remove("modal-open");
    var back = pv.opener;
    pv.id = "";
    pv.tab = "shop";
    pv.opener = null;
    if (back && back.focus) { try { back.focus({ preventScroll: true }); } catch (e) { /* 무시 */ } }
  }

  /* 프레임을 새 요소로 갈아 끼웁니다 — 오버레이의 실시간 연결은 끊기고,
     about:blank 로 이동할 때 생기는 히스토리 칸은 남지 않습니다. */
  function resetPreviewFrame() {
    var frame = $("pvFrame");
    if (!frame || !frame.parentNode) return;
    var fresh = frame.cloneNode(false);
    fresh.removeAttribute("src");
    frame.parentNode.replaceChild(fresh, frame);
    fresh.addEventListener("load", onPreviewFrameLoad);
  }

  /* 미리보기 프레임이 (다시) 열릴 때 — 가림막을 걷고, 안쪽 ESC·문구 숨김을 준비합니다.
     프레임은 닫을 때 새 요소로 갈아 끼우므로(resetPreviewFrame) 열 때마다 다시 붙습니다. */
  function onPreviewFrameLoad() {
    /* 손님 화면은 상품 상세가 실제로 그려진 뒤에 가림막을 걷습니다(빈 목록이 잠깐 비치지 않게). */
    hidePreviewLoading();

    try {
      var doc = $("pvFrame").contentDocument;
      if (doc) {
        /* 손님이 보는 화면을 보고 있을 때(포커스가 그 안에 있을 때) ESC 를 눌러도 닫히게 */
        if (!doc.__apoEscBound) {
          doc.__apoEscBound = true;
          doc.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape") { ev.preventDefault(); closePreview(); }
          });
        }
        /* 미리보기 안에서는 [목록으로]·[×] 로 상품 화면을 벗어나지 않게 감춥니다.
           (닫기는 관리자 미리보기 창의 [닫기] 하나로. 실제 손님 사이트는 건드리지 않습니다.) */
        if (!doc.getElementById("apoPvChrome")) {
          var st = doc.createElement("style");
          st.id = "apoPvChrome";
          st.textContent = ".pagehead__back,.pagehead__close{display:none !important;}";
          (doc.head || doc.documentElement).appendChild(st);
        }
      }
    } catch (err) { /* 다른 출처면 그냥 둡니다 */ }
  }

  /* ── 뒤로가기: 미리보기 창만 닫기 ─────────────────────────
     창을 열 때 현재 화면 위에 상태를 한 칸 쌓아(pushState) 두고,
     브라우저·폰 뒤로가기(popstate)가 오면 admin.html 을 벗어나지 않고 이 창만 닫습니다.
     탭 전환처럼 이미 열려 있는 상태에서는 다시 쌓지 않습니다(중복 push 방지). */
  function pushPreviewHistory() {
    if (pvHist.pushed) return;
    if (!window.history || !history.pushState) return;
    /* 이미 이 창 몫으로 쌓여 있으면(state 에 표시가 있으면) 중복으로 쌓지 않습니다. */
    if (history.state && history.state.adminPreviewModal) { pvHist.pushed = true; return; }
    try {
      history.pushState({ adminPreviewModal: true }, "");
      pvHist.pushed = true;
    } catch (e) { /* 주소를 못 바꾸는 환경이면 뒤로가기 보호 없이 그대로 동작 */ }
  }

  /* 창을 직접 닫았을 때 쌓아 둔 칸을 정리합니다.
     이 정리용 back 으로 오는 popstate 는 이미 닫힌 창의 것이라 무시합니다. */
  function dropPreviewHistory() {
    var stale = pvHist.pushed;
    pvHist.pushed = false;
    if (!window.history || !history.pushState) return;
    /* 상태 표시나 우리가 쌓은 칸 중 하나라도 있으면 한 칸 되돌립니다.
       (페이지 복원 등으로 내부 플래그가 엇갈렸을 때도 그대로 정리) */
    if (!stale && !(history.state && history.state.adminPreviewModal)) return;
    pvHist.ignore += 1;
    /* back 이 실제로 일어나지 않는 환경에서 이 플래그가 남지 않게 잠시 뒤 풀어 둡니다. */
    setTimeout(function () { pvHist.ignore = 0; }, 1200);
    try { history.back(); } catch (e) { pvHist.ignore = Math.max(0, pvHist.ignore - 1); }
  }

  function switchPreviewTab(tab) {
    var p = previewProduct(pv.id);
    if (!p || !tab || tab === pv.tab) return;
    if (tab === "overlay" && !previewOverlay(p)) return;
    pv.tab = tab;
    paintPreviewTabs(p);
    loadPreviewFrame();
  }

  /* ── 상품 관리 필터 (유형 한 줄 — 박스·팩 · 오리파 · 숨긴 상품) ──
     손님 쇼핑몰과 같은 기준입니다. 종목·기타 칩은 두지 않습니다.
     (상품의 game·type 값 자체와 추가/수정 폼은 그대로 두어 저장·조회는 전과 같습니다.) */
  var productTypeFilter = "all";

  function typeKeyOf(p) {
    return p.type === "single" ? "etc" : (p.type || "box");
  }

  /* ── 상품 순서 ([▲]/[▼]) ─────────────────────────────────
     · 화면에서는 누른 즉시 카드가 자리를 바꾸고,
     · 0.4초 뒤에 DB(products.sort_order)에 저장합니다(연속으로 눌러도 마지막 순서만 저장).
     · 저장하는 순서는 “필터와 상관없는 전체 상품 순서”입니다. 그래서 카테고리/숨김 필터에서
       올리고 내려도 다른 상품의 순서가 엉키지 않습니다. */
  var productOrderDraft = null;   /* 아직 저장하지 않은 순서 (상품 id 배열) */
  var productOrderTimer = null;
  var productOrderSaving = false;
  var productOrderDirty = false;

  /* 저장 전(draft) 순서까지 반영한 전체 상품 목록 */
  function orderedProducts(s) {
    var all = (s.allProducts ? s.allProducts() : s.products()).slice();
    if (!productOrderDraft) return all;
    var pos = {};
    productOrderDraft.forEach(function (id, i) { pos[id] = i; });
    all.sort(function (a, b) {
      var x = pos[a.id] == null ? Number.MAX_SAFE_INTEGER : pos[a.id];
      var y = pos[b.id] == null ? Number.MAX_SAFE_INTEGER : pos[b.id];
      return x - y;
    });
    return all;
  }

  /* 지금 고른 필터에 보이는 상품만 (renderProducts 와 순서 이동이 같은 기준을 씁니다) */
  function productFilterList(all) {
    return all.filter(function (p) {
      if (productTypeFilter === "hidden") {
        if (p.hidden !== true) return false;
      } else {
        if (p.hidden === true) return false;
        if (productTypeFilter !== "all" && typeKeyOf(p) !== productTypeFilter) return false;
      }
      return true;
    });
  }

  function productRowEl(id) {
    var host = $("stockList");
    if (!host) return null;
    var rows = host.querySelectorAll(".prow[data-id]");
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute("data-id") === id) return rows[i];
    }
    return null;
  }

  /* 두 카드의 자리를 화면에서 바로 바꿉니다 (이웃한 카드 기준). */
  function swapRowEls(idA, idB) {
    var a = productRowEl(idA);
    var b = productRowEl(idB);
    if (!a || !b) return;
    var parent = a.parentNode;
    if (!parent || b.parentNode !== parent) return;
    var mark = document.createElement("span");
    parent.insertBefore(mark, b);
    parent.insertBefore(b, a);
    parent.insertBefore(a, mark);
    parent.removeChild(mark);
  }

  /* 맨 위 카드의 ▲, 맨 아래 카드의 ▼ 는 누를 수 없게 */
  function paintMoveButtons() {
    var s = window.APOStore;
    var host = $("stockList");
    if (!s || !host) return;
    var list = productFilterList(orderedProducts(s));
    var firstId = list.length ? list[0].id : "";
    var lastId = list.length ? list[list.length - 1].id : "";
    var rows = host.querySelectorAll(".prow[data-id]");
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].getAttribute("data-id");
      var up = rows[i].querySelector('[data-move="up"]');
      var down = rows[i].querySelector('[data-move="down"]');
      if (up) up.disabled = (id === firstId);
      if (down) down.disabled = (id === lastId);
    }
  }

  function setOrderState(text) {
    var el = $("productOrderState");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function moveProduct(id, dir) {
    var s = window.APOStore;
    if (!s) return;
    var all = orderedProducts(s);
    var ids = all.map(function (p) { return p.id; });
    var list = productFilterList(all).map(function (p) { return p.id; });
    var i = list.indexOf(id);
    if (i < 0) return;
    var other = list[i + (dir === "up" ? -1 : 1)];
    if (!other) return;
    var a = ids.indexOf(id);
    var b = ids.indexOf(other);
    if (a < 0 || b < 0) return;
    ids[a] = other;
    ids[b] = id;

    productOrderDraft = ids;
    swapRowEls(id, other);
    paintMoveButtons();
    scheduleProductOrderSave();
  }

  function scheduleProductOrderSave() {
    if (productOrderTimer) clearTimeout(productOrderTimer);
    productOrderTimer = null;
    if (productOrderSaving) {
      /* 저장 중에 또 눌렀으면, 끝난 뒤에 마지막 순서를 다시 저장합니다. */
      productOrderDirty = true;
      return;
    }
    productOrderTimer = setTimeout(function () {
      productOrderTimer = null;
      saveProductOrder();
    }, 400);
  }

  function saveProductOrder() {
    var s = window.APOStore;
    if (!s || !productOrderDraft) return;
    var ids = productOrderDraft.slice();
    productOrderSaving = true;
    productOrderDirty = false;
    setOrderState("순서 저장 중…");

    s.reorderProducts(ids).then(function (res) {
      productOrderSaving = false;
      if (productOrderDraft && productOrderDraft.join("|") === ids.join("|")) productOrderDraft = null;
      if (productOrderDirty) {
        scheduleProductOrderSave();
        return;
      }
      if (res && res.demo) {
        setOrderState("테스트 모드에서는 순서가 저장되지 않습니다.");
      } else {
        setOrderState("상품 순서를 저장했습니다. 손님 사이트에도 이 순서로 보입니다.");
      }
      setTimeout(function () {
        if (!productOrderDraft && !productOrderSaving) setOrderState("");
      }, 2600);
    }, function (err) {
      productOrderSaving = false;
      productOrderDirty = false;
      productOrderDraft = null;   /* 실패하면 서버에 저장된 순서로 되돌립니다. */
      setOrderState("");
      toast((err && err.message) || "상품 순서를 저장하지 못했습니다.", "warn");
      renderProducts();
    });
  }

  function renderProducts() {
    var s = window.APOStore;
    if (!s) return;
    var host = $("stockList");
    if (!host) return;
    var all = s.allProducts ? s.allProducts() : s.products();
    all = orderedProducts(s);

    /* 건수: 유형 칩은 공개 상품 기준, 숨긴 상품 칩은 숨김 상품 기준
       (유형 칩이 없는 값 — 기타/예전 single — 도 '전체'에는 들어갑니다.) */
    var tCounts = { box: 0, oripa: 0 };
    var hiddenN = 0;
    var visibleN = 0;
    all.forEach(function (p) {
      if (p.hidden === true) { hiddenN++; return; }
      visibleN++;
      var key = typeKeyOf(p);
      if (tCounts[key] != null) tCounts[key]++;
    });

    var setN = function (id, n) { var el = $(id); if (el) el.textContent = n; };
    setN("ptAll", visibleN);
    setN("ptBox", tCounts.box);
    setN("ptOripa", tCounts.oripa);
    setN("ptHidden", hiddenN);

    var markChips = function (sel, attr, val) {
      var chips = document.querySelectorAll(sel + " .chip");
      for (var i = 0; i < chips.length; i++) {
        chips[i].setAttribute("aria-pressed", chips[i].getAttribute(attr) === val ? "true" : "false");
      }
    };
    markChips("#productTypeFilter", "data-ptype", productTypeFilter);

    var list = productFilterList(all);

    host.innerHTML = list.length
      ? list.map(function (p, i) { return productRow(p, i === 0, i === list.length - 1); }).join("")
      : '<p class="admin-empty__desc">이 필터에 맞는 상품이 없습니다.</p>';

    /* 오리파 카드의 '이번 회차 결제금액' — 있던 값을 먼저 칠하고, 오래됐으면 서버에서 새로 읽습니다. */
    paintRoundStats();
    loadRoundStats();
    /* 이벤트 접기/펼치기 — 꺼진 이벤트는 기본 숨김, 꺼진 게 있으면 [이벤트 설정 펼치기 (N개) ▼] */
    syncEventGroup(host);
  }

  /* ── 새 상품 추가 ─────────────────────────────────────── */
  function newProductMarkup() {
    return (
      '<div class="np">' +
      '<div class="np__head">' +
      "<b>새 상품 추가</b>" +
      "<p>저장하면 손님 사이트 상품 목록에 바로 나타납니다.</p>" +
      "</div>" +
      '<div class="np__grid">' +
      '<label class="pf pf--wide"><span>상품명 <em>*</em></span>' +
      '<input type="text" id="npName" maxlength="60" placeholder="예: 테라스탈 페스티벌 ex 박스" /></label>' +
      '<div class="pf pf--wide"><span>대표 사진</span>' +
      '<div class="pf__photo">' +
      '<input type="file" accept="image/*" id="npPhoto" data-photo-input="new" hidden />' +
      '<label class="btn btn--ghost btn--xs" for="npPhoto">사진 선택</label>' +
      '<input type="text" id="npImageUrl" placeholder="사진 주소 (사진을 고르면 자동 입력)" />' +
      '<span class="pf__busy" id="npBusy" hidden>올리는 중…</span>' +
      '</div>' +
      '<span class="pf__preview" id="npPreview" hidden><img alt="" /></span>' +
      "</div>" +
      '<label class="pf"><span>종목</span>' +
      '<select id="npGame">' + options(GAME, "pokemon") + "</select></label>" +
      '<label class="pf"><span>유형</span>' +
      '<select id="npType">' + options(TYPE, "box") + "</select></label>" +
      '<label class="pf"><span>판본</span>' +
      '<select id="npEdition">' + options(EDITION, "") + "</select></label>" +
      '<label class="pf"><span>가격(원) <em>*</em></span>' +
      '<input type="text" id="npPrice" inputmode="numeric" autocomplete="off" data-comma value="" placeholder="금액" /></label>' +
      '<label class="pf"><span>재고 <em>*</em></span>' +
      '<input type="number" id="npStock" inputmode="numeric" min="0" max="99999" value="1" /></label>' +
      startNoFieldMarkup(true, 1, false) +
      earnFieldMarkup('id="npEarn" data-earn-toggle', true) +
      '<label class="pf pf--wide"><span>한줄 설명</span>' +
      '<input type="text" id="npSubtitle" maxlength="80" placeholder="예: SV8a / 슈링크 O" /></label>' +
      descEditorMarkup("") +
      oripaBoxMarkup({ type: "box", totalSlots: 0, lineup: [] }) +
      "</div>" +
      '<div class="np__actions">' +
      '<button class="btn btn--gold btn--sm" type="button" id="npSave">이 상품 추가</button>' +
      '<button class="btn btn--ghost btn--sm" type="button" id="npCancel">취소</button>' +
      "</div>" +
      "</div>"
    );
  }

  function openNewProduct() {
    var host = $("newProductForm");
    if (!host) return;
    host.innerHTML = newProductMarkup();
    host.hidden = false;
    $("newProductBtn").hidden = true;
    var name = $("npName");
    if (name) name.focus();
    paintWinSlotsNote(host);
    syncEventGroup(host);
    host.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeNewProduct() {
    var host = $("newProductForm");
    if (host) {
      host.hidden = true;
      host.innerHTML = "";
    }
    var btn = $("newProductBtn");
    if (btn) btn.hidden = false;
  }

  /* 새 상품 폼의 번호판 범위 안내 — 재고·시작 번호를 그대로 따라갑니다. */
  function paintNewProductSeatTotal() {
    var host = $("newProductForm");
    if (!host || host.hidden) return;
    var totalEl = host.querySelector("[data-seat-total]");
    if (!totalEl) return;
    var typeSel = $("npType");
    var stockEl = $("npStock");
    var startEl = $("npStartNo");
    var n = Math.floor(Number(String(stockEl ? stockEl.value : "").replace(/[^0-9]/g, "")) || 0);
    var startNo = Math.max(1, Math.floor(Number(String(startEl ? startEl.value : "").replace(/[^0-9]/g, "")) || 1));
    var isOripa = !typeSel || typeSel.value === "oripa";
    n = Math.min(n, 500);
    totalEl.textContent = (isOripa && n > 0)
      ? seatRangeText(n, startNo)
      : "새 상품은 재고 수만큼 시작 번호부터 만들어집니다";
  }

  /* 상품 수정 폼의 번호판 범위 안내 — 총 구수는 입력칸(없으면 저장된 값), 시작 번호도 입력칸을 따라갑니다. */
  function paintRowSeatTotal(row) {
    if (!row) return;
    var totalEl = row.querySelector("[data-seat-total]");
    if (!totalEl) return;
    var s = window.APOStore;
    var id = row.getAttribute("data-id");
    var total = 0;
    var totalInput = row.querySelector('[data-field="total_slots"]');
    if (totalInput) {
      total = Math.max(0, Math.floor(Number(String(totalInput.value).replace(/[^0-9]/g, "")) || 0));
    } else {
      (s && s.allProducts ? s.allProducts() : (s ? s.products() : [])).forEach(function (p) {
        if (p && p.id === id) total = Math.max(0, Math.floor(Number(p.totalSlots) || 0));
      });
    }
    var startEl = row.querySelector('[data-field="oripa_start_no"]');
    var startNo = Math.max(1, Math.floor(Number(String(startEl ? startEl.value : "").replace(/[^0-9]/g, "")) || 1));
    if (total > 0) {
      totalEl.textContent = seatRangeText(total, startNo);
    } else {
      totalEl.textContent = "새 상품은 재고 수만큼 시작 번호부터 만들어집니다";
    }
  }

  function saveNewProduct() {
    var s = window.APOStore;
    if (!s) return;
    var host = $("newProductForm");
    var type = $("npType").value;
    var data = {
      name: ($("npName").value || "").trim(),
      type: type,
      game: $("npGame").value,
      edition: $("npEdition").value || null,
      price: commaValue($("npPrice").value),
      stock: Number($("npStock").value) || 0,
      subtitle: ($("npSubtitle").value || "").trim(),
      image_url: ($("npImageUrl").value || "").trim(),
      earn_points: $("npEarn") ? !!$("npEarn").checked : true,
      /* 상품별 적립률은 쓰지 않습니다 — 상점 기본 적립률만 따릅니다. */
      point_rate: null,
      /* 새 상품은 항상 공개로 만듭니다. 숨기려면 저장 뒤에 카드의 [숨김] 버튼을 누릅니다. */
      is_hidden: false,
    };

    if (!data.name) {
      toast("상품명을 입력해 주세요.", "warn");
      $("npName").focus();
      return;
    }
    if (!data.price || data.price < 0) {
      toast("가격을 입력해 주세요.", "warn");
      $("npPrice").focus();
      return;
    }

    var isOripa = type === "oripa";
    /* 오리파는 재고(stock)가 번호판 총 구수가 되고, [시작 번호]부터 번호가 만들어집니다. */
    var slots = isOripa ? Math.floor(Number(data.stock) || 0) : 0;
    if (isOripa && (slots < 1 || slots > 500)) {
      toast("오리파는 재고를 1 ~ 500 사이로 입력해 주세요. (재고 = 번호판 총 구수)", "warn");
      if ($("npStock")) $("npStock").focus();
      return;
    }
    var startNo = 1;
    if (isOripa) {
      var startEl = $("npStartNo");
      startNo = Math.max(1, Math.floor(Number(String(startEl ? startEl.value : "1").replace(/[^0-9]/g, "")) || 1));
      if (startNo > 99999) {
        toast("시작 번호는 1 ~ 99,999 사이로 입력해 주세요.", "warn");
        if (startEl) startEl.focus();
        return;
      }
      data.oripa_start_no = startNo;
    }
    if (isOripa) {
      var missBox = host ? host.querySelector('[data-field="oripa_miss_reward_enabled"]') : null;
      var missInput = host ? host.querySelector('[data-field="oripa_miss_reward_amount"]') : null;
      var missOnVal = missBox ? !!missBox.checked : true;
      var missAmtVal = missInput
        ? Math.max(0, Math.min(1000000, Math.floor(Number(String(missInput.value).replace(/[^0-9]/g, "")) || 0)))
        : MISS_DEFAULT_AMOUNT;
      if (missOnVal && missAmtVal < 1) {
        toast("구당 꽝 적립금은 1P 이상 넣어 주세요. (끄려면 체크를 해제)", "warn");
        return;
      }
      data.oripa_miss_reward_enabled = missOnVal;
      data.oripa_miss_reward_amount = missAmtVal;
    }
    if (isOripa) {
      var winEl = $("npWinSlots");
      var winVal = Math.max(0, Math.min(500, Math.floor(Number(String(winEl ? winEl.value : "1").replace(/[^0-9]/g, "")) || 0)));
      if (winVal > slots) {
        toast("당첨 구수(" + winVal + "구)는 총 구수(" + slots + "구)보다 클 수 없습니다.", "warn");
        if (winEl) winEl.focus();
        return;
      }
      data.oripa_win_slots = winVal;
    }
    data.description = serializeDescBlocks(host);

    setBusy($("npSave"), true, "저장 중…");
    s.saveProduct(data)
      .then(function (p) {
        /* 오리파: 새 상품 생성 후에도 시작 번호~번호판을 반드시 동기화합니다. */
        if (isOripa && slots > 0 && p && p.id) {
          return s.syncOripaSeats(p.id, slots, startNo).then(function () { return p; });
        }
        return p;
      })
      .then(function (p) {
        setBusy($("npSave"), false);
        closeNewProduct();
        renderProducts();
        toast(
          (p ? p.name : "상품") + "을(를) 추가했습니다. " +
            (isOripa && slots > 0 ? "번호판 " + startNo + "~" + (startNo + slots - 1) + "번이 준비되었습니다. " : "") +
            (isOripa && data.oripa_win_slots != null
              ? "당첨 " + data.oripa_win_slots + "구 / 꽝 " + Math.max(0, slots - data.oripa_win_slots) + "구. "
              : "") +
            (data.is_hidden ? "숨김 상태라 손님 화면에는 보이지 않습니다." : "손님 사이트에 바로 보입니다."),
          "ok"
        );
      })
      .catch(function (err) {
        setBusy($("npSave"), false);
        renderProducts();
        toast((err && err.message) || "상품을 추가하지 못했습니다.", "warn");
      });
  }

  function setBusy(el, on, label) {
    if (!el) return;
    el.disabled = !!on;
    if (on) {
      el.dataset.label = el.textContent;
      el.textContent = label || "처리 중…";
    } else if (el.dataset.label) {
      el.textContent = el.dataset.label;
    }
  }

  /* ── 기존 상품 저장·삭제 ────────────────────────────── */
  function rowValues(row) {
    function v(name) {
      var el = row.querySelector('[data-field="' + name + '"]');
      return el ? el.value : "";
    }
    return {
      name: String(v("name") || "").trim(),
      type: String(v("type") || ""),
      game: String(v("game") || ""),
      edition: String(v("edition") || ""),
      price: commaValue(v("price")),
      stock: Number(v("stock")) || 0,
      subtitle: String(v("subtitle") || "").trim(),
      image_url: String(v("image_url") || "").trim(),
      earn_points: (function () {
        var box = row.querySelector('[data-field="earn_points"]');
        return box ? !!box.checked : true;
      })(),
      point_rate: null,
      /* 숨김 항목은 편집 폼에서 빠졌습니다 — 저장할 때는 DB 의 기존 값을 그대로 둡니다.
         (숨김/해제는 상품 카드의 [숨김]·[숨김 해제] 버튼으로만 바꿉니다) */
      oripa_miss_reward_enabled: (function () {
        var box = row.querySelector('[data-field="oripa_miss_reward_enabled"]');
        return box ? !!box.checked : true;
      })(),
      oripa_miss_reward_amount: (function () {
        var input = row.querySelector('[data-field="oripa_miss_reward_amount"]');
        if (!input) return MISS_DEFAULT_AMOUNT;
        var n = Math.floor(Number(String(input.value).replace(/[^0-9]/g, "")) || 0);
        return Math.max(0, Math.min(1000000, n));
      })(),
      oripa_start_no: (function () {
        var input = row.querySelector('[data-field="oripa_start_no"]');
        if (!input) return 1;
        var n = Math.floor(Number(String(input.value).replace(/[^0-9]/g, "")) || 1);
        return Math.max(1, Math.min(99999, n));
      })(),
      oripa_win_slots: (function () {
        var input = row.querySelector('[data-field="oripa_win_slots"]');
        if (!input) return null;
        var n = Math.floor(Number(String(input.value).replace(/[^0-9]/g, "")) || 0);
        return Math.max(0, Math.min(500, n));
      })(),
      total_slots: (function () {
        var input = row.querySelector('[data-field="total_slots"]');
        if (!input) return 0;
        var n = Math.floor(Number(String(input.value).replace(/[^0-9]/g, "")) || 0);
        return n > 0 ? Math.min(500, n) : 0;
      })(),
    };
  }

  function saveProductRow(row) {
    var s = window.APOStore;
    if (!s) return;
    var id = row.getAttribute("data-id");
    var values = rowValues(row);
    if (!values.name) {
      toast("상품명을 비울 수 없습니다.", "warn");
      return;
    }

    /* 오리파: 번호판 총 구수는 [총 구수(번호판)] 입력칸을 따릅니다.
       (칸이 없거나 비어 있으면 저장된 total_slots 를 그대로 유지 — 기존 100구 상품 보호) */
    var isOripa = values.type === "oripa";
    var slots = 0;
    if (isOripa) {
      var src = null;
      (s.allProducts ? s.allProducts() : s.products()).forEach(function (p) {
        if (p && p.id === id) src = p;
      });
      var savedSlots = Math.max(0, Math.floor(Number(src && src.totalSlots) || 0));
      slots = values.total_slots > 0 ? values.total_slots : savedSlots;
      if (slots < 1 || slots > 500) {
        toast("오리파 총 구수는 1 ~ 500 사이로 입력해 주세요.", "warn");
        return;
      }
      if (values.oripa_win_slots != null && values.oripa_win_slots > slots) {
        toast("당첨 구수(" + values.oripa_win_slots + "구)는 총 구수(" + slots + "구)보다 클 수 없습니다.", "warn");
        return;
      }
    }
    if (isOripa && values.oripa_miss_reward_enabled && values.oripa_miss_reward_amount < 1) {
      toast("구당 꽝 적립금은 1P 이상 넣어 주세요. (끄려면 체크를 해제)", "warn");
      return;
    }
    /* 선착순 적립금 — 켰는데 구당 포인트가 없거나, 현재 설정을 아직 못 읽었으면 저장하지 않습니다. */
    var bonusV = isOripa ? bonusBoxValues(row) : null;
    if (bonusV && bonusV.active && !bonusV.ready) {
      toast("선착순 적립금 현재 설정을 불러오는 중입니다. 잠시 뒤 다시 [저장]해 주세요.", "warn");
      return;
    }
    if (bonusV && bonusV.active && bonusV.points < 1) {
      toast("구당 지급 포인트는 1P 이상 넣어 주세요. (끄려면 체크를 해제)", "warn");
      return;
    }
    var payload = {
      id: id,
      name: values.name,
      type: values.type || undefined,
      game: values.game || undefined,
      edition: values.edition || null,
      price: values.price,
      stock: values.stock,
      subtitle: values.subtitle,
      image_url: values.image_url,
      earn_points: values.earn_points,
      point_rate: values.point_rate,
    };
    if (isOripa) {
      payload.oripa_miss_reward_enabled = values.oripa_miss_reward_enabled;
      payload.oripa_miss_reward_amount = values.oripa_miss_reward_amount;
      payload.oripa_start_no = values.oripa_start_no;
      if (values.oripa_win_slots != null) payload.oripa_win_slots = values.oripa_win_slots;
    }
    var desc = serializeDescBlocks(row);
    if (desc !== undefined) payload.description = desc;
    /* 대표 사진 편집 창에서 만든 도장 메타(깨끗한 원본 + 도장 배열) — [적용 후 저장]·[사진만 바꾸기] 뒤 [저장] 때 함께 저장 */
    if (row._photoEdit) payload.photo_edit = row._photoEdit;

    var btn = row.querySelector("[data-product-save]");
    setBusy(btn, true, "저장 중…");

    /* 오리파: 번호판(시작~끝 번호)을 먼저 바꿔 보고, 팔린·입금대기 번호 때문에 못 바꾸면 상품 저장도 하지 않습니다.
       재고(stock)는 화면 [재고] 칸 값이 아니라 번호판의 '남은 좌석 수'가 정답입니다.
       (관리자 창을 열어 둔 사이 손님이 주문하면 [재고] 칸은 낡은 숫자가 되어, 그대로 저장하면 111 vs 110 처럼 어긋납니다) */
    var saving;
    if (isOripa && slots > 0 && id) {
      saving = s.syncOripaSeats(id, slots, values.oripa_start_no).then(function (res) {
        var avail = res && res.available != null ? Math.floor(Number(res.available)) : NaN;
        if (isFinite(avail) && avail >= 0) payload.stock = avail;
        return s.saveProduct(payload);
      });
    } else {
      saving = s.saveProduct(payload);
    }

    saving
      .then(function (p) {
        /* 상품 저장이 끝나면 선착순 적립금·힛 적립금 배너 설정도 함께 저장합니다(오리파만). */
        if (!isOripa) return { p: p, bonus: null };
        return Promise.all([
          saveBonusProgram(row, id).catch(function (err) { return { _err: err }; }),
          saveHitRewardProgram(row, id).catch(function (err) { return { _err: err }; }),
          saveTopHitsProgram(row, id).catch(function (err) { return { _err: err }; }),
        ]).then(function (resArr) {
          var b = resArr[0];
          var h = resArr[1];
          var t = resArr[2];
          var res = { p: p, bonus: null, hit: null, top: null };
          if (b && b._err) res.bonusError = b._err;
          else res.bonus = b;
          if (h && h._err) res.hitError = h._err;
          else res.hit = h;
          if (t && t._err) res.topError = t._err;
          else res.top = t;
          return res;
        });
      })
      .then(function (out) {
        var p = out.p;
        var bonus = out.bonus;
        var hit = out.hit;
        var top = out.top;
        setBusy(btn, false);
        renderProducts();
        toast(
          (p ? p.name : "상품") + " 저장했습니다. " +
            (isOripa && slots > 0
              ? "번호판 " + values.oripa_start_no + "~" + (values.oripa_start_no + slots - 1) + "번으로 저장했습니다. "
              : "") +
            (isOripa && values.oripa_win_slots != null
              ? "당첨 " + values.oripa_win_slots + "구 / 꽝 " + Math.max(0, slots - values.oripa_win_slots) + "구. "
              : "") +
            (isOripa && p && p.stock != null ? "남은 " + p.stock + "구. " : "") +
            (bonus && bonus.is_active
              ? "선착순 " + bonus.total_slots + "구 · 구당 " + pts(bonus.points_per_slot) + " (남은 " +
                Math.max(0, (Number(bonus.total_slots) || 0) - (Number(bonus.awarded_slots) || 0)) + "구 / 총 " + bonus.total_slots + "구)" +
                (bonus.restarted ? " — 방금 켠 시각부터 0구로 다시 셉니다. " : " ")
              : (bonus ? "선착순 적립금 꺼짐. " : "")) +
            (out.bonusError ? "선착순 적립금은 저장하지 못했습니다: " + ((out.bonusError && out.bonusError.message) || "") + " " : "") +
            (out.hitError
              ? "힛 적립금 배너는 저장하지 못했습니다: " + ((out.hitError && out.hitError.message) || "") + " "
              : (hit ? (hit.enabled === true
                  ? "힛 적립금 " + hitItemsText(hit) + " 켜짐. "
                  : "힛 적립금 배너 꺼짐. ") : "")) +
            (out.topError
              ? "상위 힛 3은 저장하지 못했습니다: " + ((out.topError && out.topError.message) || "") + " "
              : (top && Array.isArray(top.items)
                  ? (top.items.filter(function (x) { return x && (x.name || x.username); }).length
                      ? "상위 힛 3(" + top.items.filter(function (x) { return x && (x.name || x.username); }).length + "개). "
                      : "상위 힛 3 꺼짐. ")
                  : "")) +
            (p && p.hidden ? "(숨김 — 손님 화면에는 보이지 않습니다)" : ""),
          (out.bonusError || out.hitError || out.topError) ? "warn" : "ok"
        );
      })
      .catch(function (err) {
        setBusy(btn, false);
        renderProducts();
        toast((err && err.message) || "저장하지 못했습니다.", "warn");
      });
  }

  /* ── 오리파 새 회차 초기화 · 팔린 번호 복구 ─────────────── */
  /* 복구/초기화 뒤에 카드의 재고·번호판 표시를 화면에서 바로 맞춥니다.
     상품 목록이 다시 그려지면서 수정 폼이 닫히므로, 보던 자리를 다시 열어 줍니다. */
  function reopenRowEdit(id) {
    var row = productRowEl(id);
    if (!row) return;
    var box = row.querySelector(".prow__edit");
    if (!box || !box.hidden) return;
    box.hidden = false;
    var typeSel = box.querySelector('[data-field="type"]');
    toggleOripaBox(box, !!typeSel && typeSel.value === "oripa");
    paintRowSeatTotal(row);
    syncEventGroup(box);
    if (!typeSel || typeSel.value === "oripa") loadSeatMap(box, id);
    if (row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
  }

  function refreshRowAfterSeatChange(row, id, opts) {
    var s = window.APOStore;
    if (!row) return;
    /* keepInputs: 초기화·복구 버튼을 누른 직후에는 입력칸(아직 저장 안 한 값)을 그대로 두고
       카드의 표시(요약·판매상태·번호판·선착순 진행률)만 새로 읽어 옵니다. */
    var keepInputs = !!(opts && opts.keepInputs);
    var p = s && s.getProduct ? s.getProduct(id) : null;
    if (p) {
      var sub = row.querySelector("[data-sub]");
      if (sub) sub.textContent = rowMeta(p);
      var stockInput = row.querySelector('[data-field="stock"]');
      if (!keepInputs && stockInput && document.activeElement !== stockInput) stockInput.value = p.stock;
    }
    var scope = row.querySelector(".prow__edit");
    if (scope && !scope.hidden) {
      paintRowSeatTotal(row);
      loadSeatMap(scope, id, opts);
    }
    /* 새 회차 초기화·복구는 번호판·재고 그리고 이번 회차 금액까지 바꿉니다 — 이 카드만 서버에서 새로 읽습니다. */
    loadRoundStats(id, true);
  }

  /* 카드 안의 초기화·복구 작업을 목록 재그림 없이 돌립니다.
     작업하는 동안에는 'products' 이벤트로 목록을 다시 그리지 않고(productsRenderLock),
     끝나면 이 카드의 표시만 제자리에서 새로 읽습니다. → 다른 칸에 치던 값이 남습니다. */
  function withCardInPlace(id, row, run) {
    productsRenderLock++;
    var done = false;
    var unlock = function () {
      if (done) return;
      done = true;
      productsRenderLock = Math.max(0, productsRenderLock - 1);
    };
    /* 서버가 응답하지 않아도 목록이 영원히 잠기지 않게 20초 뒤에는 풀어 둡니다. */
    setTimeout(unlock, 20000);
    var job;
    try {
      /* 잠금을 건 뒤에 서버 요청을 보내야 합니다. (미리 보내면 'products' 이벤트가 잠금 전에 도착) */
      job = typeof run === "function" ? run() : run;
    } catch (err) {
      unlock();
      return Promise.reject(err);
    }
    return Promise.resolve(job).then(function (res) {
      refreshRowAfterSeatChange(row, id, { keepInputs: true });
      unlock();
      return res;
    }, function (err) {
      unlock();
      throw err;
    });
  }

  /* 팔린(sold) 번호 하나를 다시 판매 가능으로 — 주문·매출 기록은 그대로 */
  function askRestoreSeat(id, seatNo, row) {
    var s = window.APOStore;
    if (!s || typeof s.restoreOripaSeat !== "function") {
      toast("팔린 번호 복구는 DB 패치(supabase-patch-oripa-round-reset.sql)가 필요합니다.", "warn");
      return;
    }
    var ok = window.confirm(
      "#" + seatNo + "번을 다시 판매 가능 상태로 복구할까요?\n" +
      "(기존 주문/매출 기록은 유지되고, 번호판과 재고만 다시 열립니다.)"
    );
    if (!ok) return;
    withCardInPlace(id, row, function () { return s.restoreOripaSeat(id, seatNo); })
      .then(function () {
        toast("#" + seatNo + "번을 다시 판매 가능으로 열었습니다.", "ok");
      })
      .catch(function (err) {
        toast((err && err.message) || "번호를 복구하지 못했습니다.", "warn");
      });
  }

  /* 새 회차 초기화 — 번호판과 재고만 1번부터, 주문·매출 기록은 보존 */
  function askResetRound(id, row) {
    var s = window.APOStore;
    if (!s || typeof s.resetOripaRound !== "function") {
      toast("새 회차 초기화는 DB 패치(supabase-patch-oripa-round-reset.sql)가 필요합니다.", "warn");
      return;
    }
    var name = id;
    (s.allProducts ? s.allProducts() : s.products()).forEach(function (p) {
      if (p && p.id === id) name = p.name || id;
    });
    var ok = window.confirm(
      "[" + name + "] 새 회차로 초기화할까요?\n\n" +
      "기존 주문·매출 기록은 그대로 두고, 번호판과 재고만 1번부터 새로 시작합니다.\n" +
      "선착순 적립금 이벤트를 켜 두셨다면 남은 구수도 함께 0구부터 다시 셉니다."
    );
    if (!ok) return;
    var btn = row ? row.querySelector("[data-round-reset]") : null;
    if (btn) btn.disabled = true;
    withCardInPlace(id, row, function () { return s.resetOripaRound(id); })
      .then(function (res) {
        var total = res && Number(res.total_slots) > 0 ? Number(res.total_slots) : null;
        var rb = res && res.bonus;
        toast(
          "새 회차로 초기화했습니다." +
            (total ? " 번호판 " + (Number(res.start_no) || 1) + "~" + ((Number(res.start_no) || 1) + total - 1) + "번 · 재고 " + (res.stock != null ? res.stock : total) + "구" : "") +
            (rb ? " · 선착순 " + rb.total_slots + "구 중 " + Math.max(0, (Number(rb.total_slots) || 0) - (Number(rb.awarded_slots) || 0)) + "구 남음" : ""),
          "ok"
        );
      })
      .catch(function (err) {
        toast((err && err.message) || "새 회차로 초기화하지 못했습니다.", "warn");
      })
      .then(function () {
        if (btn) btn.disabled = false;
      });
  }

  /* ── 선착순 적립금 이벤트 — 저장 · 새 라운드 시작 ────────────
     · 카드의 지금 값을 그대로 읽습니다. 아직 DB 값을 못 읽었으면(ready 0) 아무것도 바꾸지 않습니다.
       (모두 나간 10/10 상품을 열었을 때 기본값으로 덮어써 버리는 일을 막는 장치)
     · reset=false: 총 구수·구당 P·ON/OFF만 저장 — 이미 지급한 구수는 그대로.
     · reset=true : 새 라운드 시작 — 지급 구수를 0으로 되돌립니다(지급한 적립금은 회수하지 않음). */
  function bonusBoxValues(row) {
    var box = row ? row.querySelector("[data-bonus-box]") : null;
    if (!box) return null;
    var chip = box.querySelector('[data-field="bonus_active"]');
    var totalIn = box.querySelector('[data-field="bonus_total_slots"]');
    var perIn = box.querySelector('[data-field="bonus_points"]');
    return {
      box: box,
      ready: box.getAttribute("data-bonus-ready") === "1",
      exists: box.getAttribute("data-bonus-exists") === "1",
      active: chip ? !!chip.checked : false,
      total: Math.max(1, Math.min(1000, Math.floor(Number(totalIn ? totalIn.value : 10) || 10))),
      points: Math.max(0, Math.min(999999, commaValue(perIn ? perIn.value : ""))),
      resetBtn: box.querySelector("[data-bonus-reset]"),
    };
  }

  /* 상품 [저장]에 함께 넣는 선착순 적립금 저장 */
  function saveBonusProgram(row, id) {
    var s = window.APOStore;
    var v = bonusBoxValues(row);
    if (!s || typeof s.saveOripaBonus !== "function" || !v || !v.ready) return Promise.resolve(null);
    /* 설정이 아예 없고 꺼져 있으면 건드리지 않습니다. */
    if (!v.exists && !v.active) return Promise.resolve(null);
    var btn = v.resetBtn;
    if (btn) btn.disabled = true;
    return s.saveOripaBonus(id, {
      totalSlots: v.total,
      pointsPerSlot: v.points,
      isActive: v.active,
      reset: false,
    }).then(function (res) {
      if (btn) btn.disabled = false;
      return res;
    }, function (err) {
      if (btn) btn.disabled = false;
      throw err;
    });
  }

  function saveHitRewardProgram(row, id) {
    var s = window.APOStore;
    var box = row ? row.querySelector("[data-hit-reward-box]") : null;
    if (!s || typeof s.saveOripaHitReward !== "function" || !box || !id) return Promise.resolve(null);
    var toggle = box.querySelector('[data-field="oripa_hit_reward_enabled"]');
    var txtEl = box.querySelector('[data-field="oripa_hit_reward_text"]');
    var items = collectHitRewardItems(box);
    var first = items[0] || { nth: 3, amount: 10000 };
    return s.saveOripaHitReward(id, {
      enabled: toggle ? !!toggle.checked : false,
      nth: first.nth,
      amount: first.amount,
      items: items,
      text: txtEl ? String(txtEl.value || "").trim() : "",
    });
  }

  /* [새 라운드 시작(0구부터)] — 지급 구수만 0으로, 지급한 적립금은 그대로 */
  function askBonusReset(id, row) {
    var s = window.APOStore;
    if (!s || typeof s.saveOripaBonus !== "function") {
      toast("선착순 적립금 설정은 DB 패치(supabase-patch-admin-oripa-bonus.sql)가 필요합니다.", "warn");
      return;
    }
    var v = bonusBoxValues(row);
    if (!v) return;
    if (!v.ready) {
      toast("아직 현재 설정을 불러오는 중입니다. 잠시 뒤 다시 눌러 주세요.", "warn");
      return;
    }
    if (!v.active) {
      toast("먼저 [선착순 적립금 이벤트]를 켜 주세요.", "warn");
      return;
    }
    if (v.points < 1) {
      toast("구당 지급 포인트를 1P 이상 넣어 주세요.", "warn");
      return;
    }
    var ok = window.confirm(
      "선착순 적립금을 0구부터 새로 시작할까요?\n\n" +
      "선착순 " + v.total + "구 · 구당 " + pts(v.points) + "로 시작합니다.\n" +
      "이미 지급한 적립금은 회수하지 않습니다(주문 기록도 그대로)."
    );
    if (!ok) return;
    if (v.resetBtn) v.resetBtn.disabled = true;
    /* 선착순 구수·포인트 입력칸은 건드리지 않고, 카드의 진행률 안내문만 0구부터로 다시 씁니다.
       (다른 칸에 치던 값이 날아가지 않게 목록은 다시 그리지 않습니다) */
    withCardInPlace(id, row, function () {
      return s.saveOripaBonus(id, {
        totalSlots: v.total,
        pointsPerSlot: v.points,
        isActive: true,
        reset: true,
      });
    })
      .then(function (res) {
        if (v.resetBtn) v.resetBtn.disabled = false;
        var statusEl = row ? row.querySelector("[data-bonus-status]") : null;
        if (statusEl) {
          var total = res && res.total_slots ? res.total_slots : v.total;
          statusEl.hidden = false;
          statusEl.textContent = "남은 " + total + "/" + total + "구 · 0구 지급";
        }
        toast(
          "선착순 적립금 새 라운드를 열었습니다. " +
          "선착순 " + (res && res.total_slots ? res.total_slots : v.total) + "구 · 구당 " + pts(res && res.points_per_slot != null ? res.points_per_slot : v.points) + " · 지금부터 0구",
          "ok"
        );
      })
      .catch(function (err) {
        if (v.resetBtn) v.resetBtn.disabled = false;
        toast((err && err.message) || "새 라운드를 열지 못했습니다.", "warn");
      });
  }

  /* [숨김]·[숨김 해제] — 폼 검사(상품명 등)를 타지 않고 이 상품의 공개 여부만 바로 바꿉니다.
     상품명·가격·재고는 지금 값을 그대로 다시 보내야 DB 가 저장을 거부하지 않습니다. */
  function quickToggleHide(row, willHide) {
    var s = window.APOStore;
    if (!s) return;
    var id = row.getAttribute("data-id");
    var titleEl = row.querySelector("[data-title]");
    var name = titleEl ? titleEl.textContent : id;

    var btn = row.querySelector(willHide ? "[data-quick-hide]" : "[data-quick-unhide]");
    if (btn) btn.disabled = true;

    var job;
    if (typeof s.setProductHidden === "function") {
      job = s.setProductHidden(id, willHide);
    } else {
      var p = s.getProduct ? s.getProduct(id) : null;
      job = s.saveProduct({
        id: id,
        name: (p && p.name) || "",
        price: (p && p.price) || 0,
        stock: (p && p.stock) || 0,
        is_hidden: willHide,
      });
    }

    job
      .then(function () {
        renderProducts();
        toast(name + " 상품을 " + (willHide ? "숨김 처리했습니다." : "숨김 해제(공개)했습니다."), "ok");
      })
      .catch(function (err) {
        if (btn) btn.disabled = false;
        toast((err && err.message) || "상태를 변경하지 못했습니다.", "warn");
      });
  }

  function deleteProductRow(row) {
    var s = window.APOStore;
    if (!s) return;
    var id = row.getAttribute("data-id");
    var name = row.getAttribute("data-name") || id;
    var titleEl = row.querySelector("[data-title]");
    if (titleEl) name = titleEl.textContent;

    if (!window.confirm("[" + name + "] 상품을 목록에서 완전히 삭제할까요?\n기존 주문 내역과 영수증 기록(상품명·금액·수량)은 그대로 남습니다.")) return;

    s.deleteProduct(id)
      .then(function () {
        renderProducts();
        toast("상품을 삭제했습니다. 기존 주문 내역은 그대로 남습니다.", "ok");
      })
      .catch(function (err) {
        toast((err && err.message) || "삭제하지 못했습니다.", "warn");
      });
  }

  /* ── 사진 고르기 → 업로드 → 미리보기 ──────────────── */
  function handlePhoto(input) {
    var s = window.APOStore;
    if (!s || !input || !input.files || !input.files[0]) return;
    var file = input.files[0];
    var isNew = input.getAttribute("data-photo-input") === "new";
    var idHint = isNew ? "new" : input.getAttribute("data-photo-input");

    var wrap = isNew
      ? $("newProductForm")
      : input.closest(".prow");
    if (!wrap) return;

    var busy = isNew ? $("npBusy") : wrap.querySelector(".pf__busy");
    var urlInput = isNew ? $("npImageUrl") : wrap.querySelector('[data-field="image_url"]');
    var preview = isNew ? $("npPreview") : wrap.querySelector("[data-preview]");

    if (busy) busy.hidden = false;

    s.uploadProductImage(file, idHint)
      .then(function (res) {
        if (busy) busy.hidden = true;
        if (urlInput) urlInput.value = res.url;
        /* 밖에서 새 사진으로 바꿨으니, 전에 편집 창에서 만들어 둔 도장 메타는 더 이상 이 사진과 맞지 않습니다. */
        if (!isNew) wrap._photoEdit = null;
        if (preview) {
          var nmIn = isNew ? $("npName") : wrap.querySelector('[data-field="name"]');
          preview.innerHTML = photoPreviewMarkup(isNew ? "" : idHint, nmIn ? nmIn.value : "", res.url);
          preview.hidden = false;
        }
        if (res.warning) toast(res.warning, "warn");
        else toast("사진을 올렸습니다. [저장]을 누르면 상품에 적용됩니다.", "ok");
      })
      .catch(function (err) {
        if (busy) busy.hidden = true;
        toast((err && err.message) || "사진을 올리지 못했습니다.", "warn");
      });
  }

  /* 수정 폼의 대표 사진 미리보기 — 사진을 누르면 X · SOLD OUT 편집 창이 열립니다.
     (새 상품 추가 폼처럼 id 가 없으면 그냥 사진만 보여 줍니다.) */
  function photoPreviewMarkup(id, name, url) {
    if (!url) return "";
    if (!id) return '<img src="' + esc(url) + '" alt="" />';
    return (
      '<button class="pf__thumb" type="button" data-photo-edit="' + esc(id) + '" aria-label="' +
      esc(name || "상품") + ' 대표 사진 X · SOLD OUT 편집">' +
      '<img src="' + esc(url) + '" alt="" />' +
      '<span class="pf__thumbhint">✏️ 눌러서 X · SOLD OUT</span>' +
      "</button>"
    );
  }

  /* ════════════════════════════════════════════════════════
     대표 사진 X · SOLD OUT 편집기
     ────────────────────────────────────────────────────────
     · 상품 수정 폼의 대표 사진 썸네일([data-photo-edit])을 누르면 열립니다.
     · 사진을 누른 자리에 X 표시 / SOLD OUT 도장을 찍고, 크기(소·중·대)와 색을 고릅니다.
     · [적용 후 저장]은 캔버스를 JPEG 로 만들어 Storage 에 새 이름(시각)으로 올린 뒤
       image_url 입력칸·썸네일을 새 주소로 바꾸고 상품 저장까지 합니다.
     · canvas 가 오염(TaintedCanvas)되지 않도록 fetch → Blob → objectURL 로 먼저 읽고,
       안 되면 crossOrigin="anonymous" 로 한 번 더 시도합니다.
     ════════════════════════════════════════════════════════ */
  var PHOTO_ED_SIZE = { s: 0.055, m: 0.095, l: 0.16 };   /* 사진 짧은 변 대비 도장 크기(소·중·대) */
  var PHOTO_ED_MIN_K = 0.028;                             /* 변 손잡이로 줄일 수 있는 가장 작은 가로/세로 */
  var PHOTO_ED_MAX_K = 0.62;                              /* 변 손잡이로 늘릴 수 있는 가장 큰 가로/세로 */
  var PHOTO_ED_SO_W = 1.86;                               /* SOLD OUT 배지의 자연 비율 — 가로 */
  var PHOTO_ED_SO_H = 0.70;                               /* SOLD OUT 배지의 자연 비율 — 세로 */
  var PHOTO_ED_MAX = 2000;                                /* 편집 캔버스 최대 변(저장할 때는 1920px 로) */
  var PHOTO_ED_GRAB = 26;                                 /* 오른쪽 아래 ○ 손잡이 터치 판정 반경(CSS px) */
  var PHOTO_ED_TAP = 10;                                  /* 이보다 적게 움직이면 '톡 누르기' */
  var PHOTO_ED_ZMIN = 1;                                  /* 사진 확대 최소 = 전체 보기 */
  var PHOTO_ED_ZMAX = 4;                                  /* 사진 확대 최대 */
  var PHOTO_ED_ZBTN = 2.4;                                /* [🔍 확대] 버튼 한 번에 키우는 배율 */
  var PHOTO_ED_TWIST_NEAR = 70;                           /* 두 손가락이 '선택 도장 위/근처'에서 시작했는지 보는 여유 반경(CSS px) */
  var PHOTO_ED_TWIST_SNAP = 3 * Math.PI / 180;            /* 0·90·180·270도 ±3도 안이면 딱 맞춤 */
  var photoEd = {
    id: "", name: "", src: "", base: null,
    /* clean — 지금 캔버스의 깨끗한 원본 사진 주소(저장해 둔 photo_edit.base 를 다시 열었을 때).
       새 사진을 처음 불러왔으면 "" → [적용 후 저장] 때 원본을 Storage 에 함께 올립니다.
       restored — 저장해 둔 도장 배열을 다시 불러왔는지 */
    clean: "", restored: false,
    tool: "x", size: "m", color: "#ef2b2b",
    ops: [], history: [], sel: null, busy: false, open: false,
    zoom: 1, panX: 0, panY: 0,
    mode: "", ptrs: {}, drag: null, pinch: null, twist: null, pan: null, down: null, editPushed: false, raf: 0,
    justAdded: false
  };

  /* 직전에 쓰던 사진 주소를 상품별로 기억해 둡니다 — 도장을 잘못 찍고 저장한 뒤에도
     한 번 되돌릴 수 있게(localStorage, 이 브라우저만). */
  var PHOTO_ED_PREV_KEY = "apo.photoed.prev.v1";

  function photoEdPrevUrl(id) {
    if (!id) return "";
    try {
      var map = JSON.parse(localStorage.getItem(PHOTO_ED_PREV_KEY) || "{}") || {};
      return String(map[id] || "");
    } catch (e) {
      return "";
    }
  }

  function photoEdRememberPrev(id, url) {
    if (!id || !url || /^data:/i.test(url)) return;
    try {
      var map = JSON.parse(localStorage.getItem(PHOTO_ED_PREV_KEY) || "{}") || {};
      if (map[id] === url) return;
      map[id] = url;
      localStorage.setItem(PHOTO_ED_PREV_KEY, JSON.stringify(map));
    } catch (e) { /* 저장이 막힌 브라우저는 무시 */ }
  }

  function photoEdUpdatePrev() {
    var btn = $("photoEdPrev");
    if (!btn) return;
    var url = photoEdPrevUrl(photoEd.id);
    btn.hidden = !url;
    btn.disabled = !url || !photoEd.base || photoEd.busy || url === photoEd.src;
  }

  function photoEdHint(text, warn) {
    var el = $("photoEdHint");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("is-warn", !!warn);
  }

  function photoEdCanUse() { return !!photoEd.base && !photoEd.busy; }

  function photoEdButtons() {
    var can = photoEdCanUse();
    var undo = $("photoEdUndo");
    if (undo) undo.disabled = !can || !photoEd.history.length;
    var reset = $("photoEdReset");
    if (reset) reset.disabled = !can || (!photoEd.ops.length && !photoEd.history.length);
    var add = $("photoEdAdd");
    if (add) add.disabled = !can;
    var only = $("photoEdApplyOnly");
    var save = $("photoEdApplySave");
    if (only) { only.disabled = !can; only.textContent = photoEd.busy ? "올리는 중…" : "사진만 바꾸기"; }
    if (save) { save.disabled = !can; save.textContent = photoEd.busy ? "올리는 중…" : "적용 후 저장"; }
    photoEdUpdatePrev();
  }

  function photoEdMarkGroup(box, attr, value) {
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll("[" + attr + "]"), function (el) {
      var on = el.getAttribute(attr) === value;
      el.classList.toggle("is-on", on);
      if (el.hasAttribute("aria-pressed")) el.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  /* 도장의 가로·세로(짧은 변 대비 비율) → 가장 가까운 소·중·대 버튼 */
  function photoEdKeyOfSize(w, h) {
    var v = ((Number(w) || 0) + (Number(h) || 0)) / 2;
    var best = "m", bd = Infinity;
    ["s", "m", "l"].forEach(function (key) {
      var d = Math.abs((PHOTO_ED_SIZE[key] || 0) - v);
      if (d < bd) { bd = d; best = key; }
    });
    return best;
  }

  /* 가로·세로 한 변(사진 짧은 변 대비 비율)을 손잡이로 잡을 수 있는 범위로 */
  function photoEdClampSide(v) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return PHOTO_ED_SIZE.m;
    return Math.min(PHOTO_ED_MAX_K, Math.max(PHOTO_ED_MIN_K, n));
  }

  /* 도장 객체의 가로·세로 비율 — 예전 정사각형 도장(k)도 그대로 되살립니다. */
  function photoEdDims(op) {
    if (!op) return { w: PHOTO_ED_SIZE.m, h: PHOTO_ED_SIZE.m };
    var bw = Number(op.w), bh = Number(op.h);
    if (isFinite(bw) && bw > 0 && isFinite(bh) && bh > 0) {
      return { w: photoEdClampSide(bw), h: photoEdClampSide(bh) };
    }
    var k = photoEdClampSide(op.k);
    return { w: k, h: k };
  }

  /* 색이 밝은지(흰색 등) — 밝은 도장에는 어두운 테두리·글자를 씁니다. */
  function photoEdIsLight(color) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(color || ""));
    if (!m) return false;
    var n = parseInt(m[1], 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150;
  }

  function photoEdRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, Math.max(0, r)); return; }
    var rr = Math.min(Math.max(0, r), w / 2, h / 2);
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function photoEdFontPx(px) {
    return "800 " + Math.max(6, px).toFixed(1) +
      "px 'Pretendard Variable', Pretendard, -apple-system, 'Segoe UI', Roboto, sans-serif";
  }

  /* "SOLD OUT" 글자 폭 ÷ 글자 크기 — 배지 안에 들어가는 가장 큰 글자를 구할 때 씁니다. */
  var photoEdRatio = 0;
  function photoEdTextRatio() {
    if (photoEdRatio) return photoEdRatio;
    if (!photoEdMeasure) photoEdMeasure = document.createElement("canvas").getContext("2d");
    var r = 3.4;
    if (photoEdMeasure) {
      photoEdMeasure.font = photoEdFontPx(100);
      var tw = photoEdMeasure.measureText("SOLD OUT").width;
      if (tw > 0) r = tw / 100;
    }
    photoEdRatio = r;
    return r;
  }

  /* X 표시 — 주어진 가로·세로 박스의 대각선 두 줄. 선 굵기는 짧은 변을 기준으로 해서
     세로로 길게 잡아도 선이 너무 두꺼워지지 않습니다. 어떤 배경에서도 보이도록
     흰(또는 검) 테두리를 깔고 그 위에 색을 긋습니다. */
  function photoEdStampX(ctx, cx, cy, w, h, color) {
    var bw = Math.max(6, w), bh = Math.max(6, h);
    var thin = Math.min(bw, bh);
    var haloW = Math.max(3, thin * 0.26);
    var coreW = Math.max(2, thin * 0.16);
    var inset = haloW / 2;                 /* 둥근 끝단이 박스 밖으로 삐지지 않게 */
    var hx = Math.max(1, bw / 2 - inset);
    var hy = Math.max(1, bh / 2 - inset);
    var halo = photoEdIsLight(color) ? "rgba(0,0,0,0.55)" : "rgba(255,255,255,0.95)";
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    function stroke(width, col) {
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(cx - hx, cy - hy);
      ctx.lineTo(cx + hx, cy + hy);
      ctx.moveTo(cx + hx, cy - hy);
      ctx.lineTo(cx - hx, cy + hy);
      ctx.stroke();
    }
    stroke(haloW, halo);
    stroke(coreW, color);
    ctx.restore();
  }

  /* SOLD OUT 도장 — 가로·세로 박스를 꽉 채우는 둥근 배지.
     글자는 찌그러뜨리지 않고 배지 안에 들어가는 가장 큰 크기로 가운데 놓습니다.
     (박스를 가로로 넓히면 리본처럼, 세로로 늘리면 큰 배지처럼 됩니다.) */
  function photoEdStampSoldOut(ctx, cx, cy, w, h, color) {
    var bw = Math.max(8, w), bh = Math.max(8, h);
    var pad = Math.min(bw, bh) * 0.12;
    var availW = Math.max(6, bw - pad * 2);
    var availH = Math.max(6, bh - pad * 2);
    var font = Math.min(availW / photoEdTextRatio(), availH);
    font = Math.max(7, font);
    var lw = Math.max(2, font * 0.09);
    var light = photoEdIsLight(color);
    var r = Math.min(bh / 2, Math.min(bh * 0.34, font * 0.55));
    photoEdRoundRect(ctx, cx - bw / 2 + lw / 2, cy - bh / 2 + lw / 2, bw - lw, bh - lw, r);
    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.94;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = lw;
    ctx.strokeStyle = light ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.92)";
    ctx.stroke();
    ctx.font = photoEdFontPx(font);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = light ? "#111111" : "#ffffff";
    ctx.fillText("SOLD OUT", cx, cy + font * 0.04);
    ctx.restore();
  }

  /* 캔버스 짧은 변 — 도장 크기의 기준 */
  function photoEdUnit() {
    var canvas = $("photoEdCanvas");
    if (!canvas) return 1;
    return Math.max(1, Math.min(canvas.width, canvas.height));
  }

  function photoEdCanvasW() { var c = $("photoEdCanvas"); return c ? c.width : 0; }
  function photoEdCanvasH() { var c = $("photoEdCanvas"); return c ? c.height : 0; }

  /* 도장이 차지하는 영역(선택 테두리·손잡이 자리·터치 판정에 같이 씀) */
  var photoEdMeasure = null;
  function photoEdBounds(op, unit) {
    var d = photoEdDims(op);
    return {
      x: op ? op.x : 0,
      y: op ? op.y : 0,
      w: Math.max(6, d.w * unit),
      h: Math.max(6, d.h * unit)
    };
  }

  /* 원본 사진 위에 찍은 도장을 차례로 다시 그립니다.
     선택 테두리·손잡이·복사/삭제 버튼은 캔버스가 아니라 위에 겹친 HTML 이라
     저장하는 JPEG 에는 도장만 남습니다. */
  function photoEdRender() {
    var canvas = $("photoEdCanvas");
    if (!canvas || !photoEd.base) return;
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(photoEd.base, 0, 0);
    var unit = Math.min(canvas.width, canvas.height);
    photoEd.ops.forEach(function (op) {
      var b = photoEdBounds(op, unit);
      var rot = op.rot || 0;
      ctx.save();
      ctx.translate(op.x, op.y);
      if (rot) ctx.rotate(rot);         /* 도장 제자리에서 돌리기 — 저장 JPEG 에도 그대로 */
      if (op.tool === "soldout") photoEdStampSoldOut(ctx, 0, 0, b.w, b.h, op.color);
      else photoEdStampX(ctx, 0, 0, b.w, b.h, op.color);
      ctx.restore();
    });
    photoEdSync();
  }

  /* 드래그 중에는 한 프레임에 한 번만 다시 그립니다(폰에서 부드럽게). */
  function photoEdDrawSoon() {
    if (photoEd.raf) return;
    if (!window.requestAnimationFrame) { photoEdRender(); return; }
    photoEd.raf = window.requestAnimationFrame(function () {
      photoEd.raf = 0;
      photoEdRender();
    });
  }

  /* 캔버스 위에 겹친 선택 테두리·손잡이·플로팅 바를 캔버스의 화면 위치에 맞춥니다.
     사진을 확대(transform)해도 캔버스의 화면 사각형을 그대로 따라가므로, 확대 배율을
     따로 곱하지 않아도 테두리·손잡이가 도장과 어긋나지 않습니다. */
  function photoEdSync() {
    var canvas = $("photoEdCanvas");
    var ovl = $("photoEdOverlay");
    if (!canvas || !ovl) return;
    var selEl = $("photoEdSel");
    var bar = $("photoEdActbar");
    var cr = canvas.getBoundingClientRect();
    if (!cr.width || !cr.height || !photoEd.base) {
      if (selEl) selEl.hidden = true;
      if (bar) bar.hidden = true;
      return;
    }
    /* 겹친 층은 사진 칸(stage) 바깥에 있어, 확대해도 선택 테두리·○ 손잡이가 잘리지 않습니다.
       붙어 있는 부모(offsetParent) 기준으로 위치를 잡습니다. */
    var parent = ovl.offsetParent || document.body;
    var pr = parent.getBoundingClientRect();
    var pcs = window.getComputedStyle ? window.getComputedStyle(parent) : null;
    var pbl = pcs ? (parseFloat(pcs.borderLeftWidth) || 0) : 0;
    var pbt = pcs ? (parseFloat(pcs.borderTopWidth) || 0) : 0;
    ovl.style.left = (cr.left - pr.left - pbl) + "px";
    ovl.style.top = (cr.top - pr.top - pbt) + "px";
    ovl.style.width = cr.width + "px";
    ovl.style.height = cr.height + "px";

    /* 사진 칸 밖으로는 선택 테두리·바가 넘어가지 않게 잘라 냅니다(툴바 위로 그려지지 않게).
       칸 안에 들어와 있으면 잘림 없음. */
    var stageEl = $("photoEdStage");
    var vis = null;
    if (stageEl) {
      var sr = stageEl.getBoundingClientRect();
      var scs = window.getComputedStyle ? window.getComputedStyle(stageEl) : null;
      var sbl = scs ? (parseFloat(scs.borderLeftWidth) || 0) : 0;
      var sbt = scs ? (parseFloat(scs.borderTopWidth) || 0) : 0;
      var sbr = scs ? (parseFloat(scs.borderRightWidth) || 0) : 0;
      var sbb = scs ? (parseFloat(scs.borderBottomWidth) || 0) : 0;
      vis = {
        left: sr.left + sbl - cr.left,
        top: sr.top + sbt - cr.top,
        right: sr.right - sbr - cr.left,
        bottom: sr.bottom - sbb - cr.top
      };
      var it = Math.max(0, vis.top), il = Math.max(0, vis.left);
      var ir = Math.max(0, cr.width - vis.right), ib = Math.max(0, cr.height - vis.bottom);
      ovl.style.clipPath = (it || il || ir || ib)
        ? "inset(" + it + "px " + ir + "px " + ib + "px " + il + "px)"
        : "";
    }

    var sel = photoEd.sel;
    if (!sel || photoEd.ops.indexOf(sel) < 0) {
      if (selEl) selEl.hidden = true;
      if (bar) bar.hidden = true;
      return;
    }
    var scale = cr.width / (canvas.width || 1);
    var b = photoEdBounds(sel, Math.min(canvas.width, canvas.height));
    var bx = (b.x - b.w / 2) * scale;
    var by = (b.y - b.h / 2) * scale;
    var bw = Math.max(8, b.w * scale);
    var bh = Math.max(8, b.h * scale);
    if (selEl) {
      selEl.hidden = false;
      selEl.style.left = bx + "px";
      selEl.style.top = by + "px";
      selEl.style.width = bw + "px";
      selEl.style.height = bh + "px";
      /* 도장을 돌리면 테두리와 오른쪽 아래 ○ 손잡이도 도장 중심으로 같이 돕니다. */
      var rot = sel.rot || 0;
      selEl.style.transform = rot ? "rotate(" + rot + "rad)" : "";
      /* 사진을 가리지 않게 점은 작게. 손가락으로 잡는 판정 반경은
         photoEdHandleHit 이 테두리 밖까지 넉넉하게 잡습니다. */
      var dot = Math.round(Math.min(16, Math.max(11, Math.min(bw, bh) * 0.46)));
      var hSE = $("photoEdHandleSE");
      if (hSE) { hSE.style.width = dot + "px"; hSE.style.height = dot + "px"; }
    }
    if (bar) {
      bar.hidden = false;
      var barW = bar.offsetWidth || 150;
      var barH = bar.offsetHeight || 34;
      var cx = bx + bw / 2;
      var minT = vis ? vis.top + 2 : 2, maxT = vis ? vis.bottom - barH - 2 : cr.height - barH - 2;
      var minL = vis ? vis.left + 2 : 2, maxL = vis ? vis.right - barW - 2 : cr.width - barW - 2;
      if (maxT < minT) { maxT = minT; }
      if (maxL < minL) { maxL = minL; }
      var top = by - barH - 10;                            /* 도장 바로 위 */
      if (top < minT) top = by + bh + 14;                  /* 위가 좁으면 도장 아래로 */
      top = Math.max(minT, Math.min(top, maxT));
      var left = cx - barW / 2;
      left = Math.max(minL, Math.min(left, maxL));
      bar.style.left = Math.round(left) + "px";
      bar.style.top = Math.round(top) + "px";
    }
  }

  /* ── 저장용 도장 배열(photo_edit.marks) ──────────────────────────────
     캔버스 픽셀 좌표를 사진 크기와 무관한 비율로 바꿔 저장합니다.
       · x·y : 사진 가로·세로 대비 0~1
       · w·h : 사진 짧은 변 대비 비율(도장 크기 — 크기 버튼 소·중·대와 같은 단위)
       · t   : "x" | "so" (SOLD OUT), c : "#rrggbb", r : 라디안 회전 */
  function photoEdSerializeMarks() {
    var canvas = $("photoEdCanvas");
    if (!canvas || !canvas.width || !canvas.height) return [];
    var cw = canvas.width, ch = canvas.height;
    return photoEd.ops.map(function (o) {
      var d = photoEdDims(o);
      return {
        t: o.tool === "soldout" ? "so" : "x",
        x: Math.round(Math.min(1, Math.max(0, o.x / cw)) * 100000) / 100000,
        y: Math.round(Math.min(1, Math.max(0, o.y / ch)) * 100000) / 100000,
        w: Math.round(d.w * 100000) / 100000,
        h: Math.round(d.h * 100000) / 100000,
        c: /^#[0-9a-f]{6}$/i.test(String(o.color || "")) ? String(o.color) : "#ef2b2b",
        r: Math.round((o.rot || 0) * 10000) / 10000
      };
    });
  }

  /* 저장해 둔 도장 배열을 지금 캔버스 픽셀로 되살립니다 — 다시 불러온 도장도 똑같이
     선택·이동·크기·색·도구 변경·복사·삭제할 수 있습니다. */
  function photoEdRestoreMarks(marks, cw, ch) {
    if (!marks || Object.prototype.toString.call(marks) !== "[object Array]") return [];
    var out = [];
    marks.slice(0, 200).forEach(function (m) {
      if (!m || typeof m !== "object") return;
      var x = Number(m.x), y = Number(m.y);
      if (!isFinite(x) || !isFinite(y)) return;
      var tool = (m.t === "so" || m.t === "soldout") ? "soldout" : "x";
      var w = Number(m.w), h = Number(m.h);
      if (!isFinite(w) || w <= 0) w = isFinite(Number(m.k)) ? Number(m.k) : PHOTO_ED_SIZE.m;
      if (!isFinite(h) || h <= 0) h = isFinite(Number(m.k)) ? Number(m.k) : PHOTO_ED_SIZE.m;
      var rot = Number(m.r);
      out.push({
        tool: tool,
        x: Math.min(cw, Math.max(0, x * cw)),
        y: Math.min(ch, Math.max(0, y * ch)),
        w: photoEdClampSide(w),
        h: photoEdClampSide(h),
        color: /^#[0-9a-f]{6}$/i.test(String(m.c || "")) ? String(m.c) : "#ef2b2b",
        rot: isFinite(rot) ? rot : 0
      });
    });
    return out;
  }

  /* ── 되돌리기: 도장 목록 전체를 단계별로 기억합니다(삭제·크기 변경도 되돌아감) ── */
  function photoEdPushHistory() {
    try {
      photoEd.history.push(JSON.stringify(photoEd.ops.map(function (o) {
        return { tool: o.tool, x: o.x, y: o.y, w: o.w, h: o.h, k: o.k, color: o.color, rot: o.rot || 0 };
      })));
      if (photoEd.history.length > 60) photoEd.history.shift();
    } catch (e) { /* 무시 */ }
  }

  /* 드래그·리사이즈는 실제로 움직이기 시작할 때 한 번만 기록합니다. */
  function photoEdBeginEdit() {
    if (photoEd.editPushed) return;
    photoEdPushHistory();
    photoEd.editPushed = true;
  }

  function photoEdSelect(op) {
    if (op && photoEd.ops.indexOf(op) < 0) op = null;
    photoEd.sel = op || null;
    photoEd.justAdded = false;      /* 직접 고른 도장이면, 빈 곳 탭은 먼저 '선택 해제'가 됩니다 */
    if (op) {
      var selDims = photoEdDims(op);
      var selSizeKey = photoEdKeyOfSize(selDims.w, selDims.h);
      /* 고른 도장의 크기·색·도구를 도구줄과 새로 찍는 기본값에도 맞춥니다(보이는 버튼과 새 도장이 어긋나지 않게). */
      photoEd.size = selSizeKey;
      photoEd.color = op.color;
      photoEd.tool = op.tool;
      photoEdMarkGroup($("photoEdSize"), "data-size", selSizeKey);
      photoEdMarkGroup($("photoEdColor"), "data-color", op.color);
      photoEdMarkGroup($("photoEdTool"), "data-tool", op.tool);
    } else {
      photoEdMarkGroup($("photoEdSize"), "data-size", photoEd.size);
      photoEdMarkGroup($("photoEdColor"), "data-color", photoEd.color);
      photoEdMarkGroup($("photoEdTool"), "data-tool", photoEd.tool);
    }
    photoEdButtons();
    photoEdSync();
  }

  function photoEdAddStamp(x, y, quiet) {
    var canvas = $("photoEdCanvas");
    if (!canvas || !photoEd.base) return null;
    var base = PHOTO_ED_SIZE[photoEd.size] || PHOTO_ED_SIZE.m;
    var soldout = photoEd.tool === "soldout";
    var op = {
      tool: photoEd.tool,
      x: Math.min(canvas.width, Math.max(0, x)),
      y: Math.min(canvas.height, Math.max(0, y)),
      w: photoEdClampSide(soldout ? base * PHOTO_ED_SO_W : base),
      h: photoEdClampSide(soldout ? base * PHOTO_ED_SO_H : base),
      color: photoEd.color
    };
    if (!quiet) photoEdPushHistory();
    photoEd.ops.push(op);
    photoEdSelect(op);
    photoEd.justAdded = true;       /* 방금 찍은 도장 — 빈 곳을 다시 누르면 계속 찍을 수 있게 */
    photoEdRender();
    photoEdHint(
      (op.tool === "soldout" ? "SOLD OUT 도장" : "X 표시") + " " + photoEd.ops.length +
      "개 — 빈 곳을 누를 때마다 계속 찍힙니다. 끌어서 옮기고, 오른쪽 아래 ○로 가로·세로를, 두 손가락으로 돌리면 회전합니다.",
      false
    );
    return op;
  }

  /* 터치/클릭 지점을 캔버스 좌표로 */
  function photoEdPointOf(clientX, clientY) {
    var canvas = $("photoEdCanvas");
    if (!canvas) return null;
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var sc = (canvas.width || 1) / rect.width;
    return {
      x: (clientX - rect.left) * sc,
      y: (clientY - rect.top) * sc,
      scale: rect.width / (canvas.width || 1),
      cx: clientX,
      cy: clientY
    };
  }

  /* 찍힌 도장 중 누른 곳에 있는 것(맨 위에 그려진 것부터).
     도장이 돌아가 있어도 그 각도만큼 되돌려 놓고(로컬 좌표) 판정합니다. */
  function photoEdHit(p) {
    if (!p) return null;
    var unit = photoEdUnit();
    var pad = 10 / (p.scale || 1);
    var near = null;
    for (var i = photoEd.ops.length - 1; i >= 0; i--) {
      var op = photoEd.ops[i];
      var b = photoEdBounds(op, unit);
      var rot = op.rot || 0;
      var dx = p.x - b.x, dy = p.y - b.y;
      var lx = dx, ly = dy;
      if (rot) {
        var cs = Math.cos(rot), sn = Math.sin(rot);
        lx = dx * cs + dy * sn;
        ly = -dx * sn + dy * cs;
      }
      var inside = Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2;
      if (inside) return op;
      if (!near && Math.abs(lx) <= b.w / 2 + pad && Math.abs(ly) <= b.h / 2 + pad) near = op;
    }
    return near;
  }

  /* 선택한 도장의 오른쪽 아래 모서리 원형 손잡이(○)를 눌렀는지 — "se" 또는 ""(손잡이 아님).
     도장이 돌아가 있으면 누른 곳을 그 각도만큼 되돌려(로컬 좌표) 판정합니다.
     · 손잡이는 모서리에 걸쳐 그려지므로 모서리에서 grab 안이면 손잡이로 봅니다.
     · 도장 한가운데를 끌면 '이동'이 되게, 모서리 가깝게 잡은 것만 손잡이로 봅니다.
     · 그림은 작지만 잡는 반경(grab)을 넉넉히 줘서 폰에서도 잘 잡힙니다. */
  function photoEdHandleHit(p) {
    var sel = photoEd.sel;
    if (!sel || !p) return "";
    var b = photoEdBounds(sel, photoEdUnit());
    var boxW = Math.max(8, b.w * p.scale), boxH = Math.max(8, b.h * p.scale);
    /* 도장 중심(화면 좌표) — 누른 점과 도장 중심의 차이를 돌려 놓습니다. */
    var cx = p.cx - (p.x - b.x) * p.scale;
    var cy = p.cy - (p.y - b.y) * p.scale;
    var rot = sel.rot || 0, cs = Math.cos(rot), sn = Math.sin(rot);
    var dx = p.cx - cx, dy = p.cy - cy;
    var lx = dx * cs + dy * sn;
    var ly = -dx * sn + dy * cs;
    var grab = Math.max(16, Math.min(PHOTO_ED_GRAB + 2, Math.min(boxW, boxH) * 0.34));
    var ddx = lx - boxW / 2, ddy = ly - boxH / 2;
    if (Math.sqrt(ddx * ddx + ddy * ddy) > grab) return "";
    /* 아주 작은 도장은 한가운데를 잡으면 옮기기가 되게 */
    var innerX = Math.min(12, boxW * 0.30), innerY = Math.min(12, boxH * 0.30);
    if (Math.abs(lx) < boxW / 2 - innerX && Math.abs(ly) < boxH / 2 - innerY) return "";
    return "se";
  }

  /* 두 손가락이 '선택한 도장 위/근처'에서 시작했는지 — 그렇다면 핀치 대신 도장 돌리기입니다.
     중점이 도장 박스 + 여유 반경 안에 있거나, 두 손가락이 모두 그 안에 닿으면 도장 돌리기로 봅니다. */
  function photoEdTwistStart(a, b) {
    var sel = photoEd.sel;
    var canvas = $("photoEdCanvas");
    if (!sel || !canvas || photoEd.ops.indexOf(sel) < 0) return null;
    var cr = canvas.getBoundingClientRect();
    if (!cr.width || !cr.height) return null;
    var sc = cr.width / (canvas.width || 1);
    var bd = photoEdBounds(sel, photoEdUnit());
    var ccx = cr.left + bd.x * sc, ccy = cr.top + bd.y * sc;
    var boxW = Math.max(8, bd.w * sc), boxH = Math.max(8, bd.h * sc);
    var rot = sel.rot || 0, cs = Math.cos(rot), sn = Math.sin(rot);
    function near(x, y) {
      var dx = x - ccx, dy = y - ccy;
      var lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
      return Math.abs(lx) <= boxW / 2 + PHOTO_ED_TWIST_NEAR && Math.abs(ly) <= boxH / 2 + PHOTO_ED_TWIST_NEAR;
    }
    var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (!near(mx, my) && !(near(a.x, a.y) && near(b.x, b.y))) return null;
    return {
      op: sel,
      rot0: sel.rot || 0,
      a0: Math.atan2(b.y - a.y, b.x - a.x),
      last: Math.atan2(b.y - a.y, b.x - a.x),
      acc: 0
    };
  }

  /* 빈 곳을 톡 눌렀을 때.
     · 방금 찍은(복사한) 도장이 골라져 있으면 → 그 자리에 다음 도장을 계속 찍습니다
       (X 를 여러 개 연달아 칠 때 한 번씩 더 누를 필요가 없게).
     · 직접 골라 둔 도장이 있으면 → 먼저 선택만 풀고, 그다음 누를 때 찍힙니다. */
  function photoEdEmptyTap(p) {
    if (photoEd.sel && !photoEd.justAdded) {
      photoEdSelect(null);
      photoEdHint("선택을 풀었습니다. 한 번 더 누르면 그 자리에 새 도장이 찍힙니다.", false);
      return;
    }
    photoEdAddStamp(p.x, p.y);
  }

  function photoEdCopySel() {
    var sel = photoEd.sel;
    var canvas = $("photoEdCanvas");
    if (!sel || !canvas) return;
    var unit = Math.min(canvas.width, canvas.height);
    var sd = photoEdDims(sel);
    var off = unit * Math.max(0.05, Math.max(sd.w, sd.h) * 0.85);
    photoEdPushHistory();
    var op = {
      tool: sel.tool,
      x: Math.min(canvas.width, Math.max(0, sel.x + off)),
      y: Math.min(canvas.height, Math.max(0, sel.y + off)),
      w: sd.w,
      h: sd.h,
      color: sel.color,
      rot: sel.rot || 0
    };
    photoEd.ops.push(op);
    photoEdSelect(op);
    photoEd.justAdded = true;
    photoEdRender();
    photoEdHint("같은 크기·각도·색 도장을 복사했습니다. 끌어서 원하는 자리로 옮기세요.", false);
  }

  function photoEdDeleteSel() {
    var sel = photoEd.sel;
    if (!sel) return;
    var i = photoEd.ops.indexOf(sel);
    if (i < 0) return;
    photoEdPushHistory();
    photoEd.ops.splice(i, 1);
    photoEd.sel = null;
    photoEdSelect(null);
    photoEdRender();
    photoEdHint(
      "선택한 도장을 지웠습니다. " + photoEd.ops.length + "개 남음 — 잘못 지웠으면 [↶ 되돌리기].",
      false
    );
  }

  function photoEdLoadImg(url, isBlob) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      if (!isBlob) img.crossOrigin = "anonymous";
      img.onload = function () {
        if (isBlob) { try { URL.revokeObjectURL(url); } catch (e) { /* 무시 */ } }
        resolve(img);
      };
      img.onerror = function () {
        if (isBlob) { try { URL.revokeObjectURL(url); } catch (e) { /* 무시 */ } }
        reject(new Error("사진을 읽지 못했습니다."));
      };
      img.src = url;
    });
  }

  /* 사진 읽기 — ① fetch→Blob→objectURL(캔버스가 오염되지 않음) ② 안 되면 crossOrigin 시도 */
  function loadEditablePhoto(src) {
    var clean = String(src || "").trim();
    if (!clean) return Promise.reject(new Error("사진 주소가 없습니다."));
    if (/^data:/i.test(clean) || !window.fetch) {
      return photoEdLoadImg(clean, false).then(function (img) { return img; });
    }
    return fetch(clean, { mode: "cors", credentials: "omit", cache: "force-cache" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.blob();
      })
      .then(function (blob) {
        if (!blob || !/^image\//i.test(blob.type || "")) throw new Error("사진 형식이 아닙니다.");
        return photoEdLoadImg(URL.createObjectURL(blob), true);
      })
      .catch(function () {
        return photoEdLoadImg(clean, false);
      });
  }

  /* 사진을 편집 캔버스에 올립니다(열 때·직전 사진으로 돌아갈 때 같이 씀). 성공하면 true.
     restoreMeta — 저장해 둔 photo_edit({base, out, marks})이 있으면 깨끗한 원본(base)을 올리고
     도장 배열을 하나씩 다시 불러옵니다. 이때 photoEd.src 는 실제 상품 사진(out 합성본)을 가리킵니다. */
  function photoEdLoadInto(src, restoreMeta) {
    var canvas = $("photoEdCanvas");
    var stage = $("photoEdStage");
    var loading = $("photoEdLoading");
    if (!canvas) return Promise.resolve(false);
    photoEd.base = null;
    photoEd.clean = "";
    photoEd.restored = false;
    photoEd.ops = [];
    photoEd.history = [];
    photoEd.sel = null;
    photoEd.zoom = 1;
    photoEd.panX = 0;
    photoEd.panY = 0;
    canvas.style.transform = "";
    photoEdZoomLabel();
    photoEdButtons();
    photoEdSync();
    if (stage) stage.classList.add("is-loading");
    if (loading) { loading.hidden = false; loading.textContent = "사진을 불러오는 중…"; }

    return loadEditablePhoto(src)
      .then(function (img) {
        if (!photoEd.open) return false;
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        if (!w || !h) throw new Error("사진 크기를 읽지 못했습니다.");
        var scale = Math.min(1, PHOTO_ED_MAX / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var base = document.createElement("canvas");
        base.width = cw;
        base.height = ch;
        var bctx = base.getContext("2d");
        bctx.fillStyle = "#ffffff";                 /* 투명 PNG 도 JPEG 저장 시 흰 바탕이 되도록 */
        bctx.fillRect(0, 0, cw, ch);
        bctx.drawImage(img, 0, 0, cw, ch);
        canvas.width = cw;
        canvas.height = ch;
        photoEd.base = base;
        photoEd.src = (restoreMeta && restoreMeta.out) ? String(restoreMeta.out) : String(src || "");
        if (restoreMeta && restoreMeta.base && String(src || "") === String(restoreMeta.base)) {
          photoEd.ops = photoEdRestoreMarks(restoreMeta.marks, cw, ch);
          photoEd.clean = String(restoreMeta.base);
          photoEd.restored = true;
        }
        if (stage) stage.classList.remove("is-loading");
        if (loading) loading.hidden = true;
        photoEdRender();
        photoEdButtons();
        if (photoEd.restored) {
          photoEdHint(
            photoEd.ops.length
              ? "저장해 둔 도장 " + photoEd.ops.length + "개를 불러왔습니다. 도장을 눌러 고르면 끌어서 옮기기·복사·삭제·크기·색·도구 변경이 됩니다."
              : "저장해 둔 원본 사진을 불러왔습니다. 사진을 톡 누르면 도장이 찍힙니다.",
            false
          );
        }
        return true;
      })
      .catch(function (err) {
        if (!photoEd.open) return false;
        if (stage) stage.classList.remove("is-loading");
        if (loading) {
          loading.hidden = false;
          loading.textContent = "사진을 불러오지 못했습니다.\n" + ((err && err.message) || "");
        }
        photoEdHint("이 사진은 편집할 수 없습니다. [사진 선택]으로 사진을 다시 올린 뒤 편집해 주세요.", true);
        photoEdButtons();
        return false;
      });
  }

  /* 이 상품에 저장해 둔 대표 사진 편집 메타 — 지금 상품 사진(image_url)이 그 메타의 합성 사진(out)과
     같을 때만 씁니다. 사진을 밖에서 바꿨거나 예전 합성 사진만 있는 상품이면 null
     (합쳐진 사진을 그대로 편집 — 기존 상품은 예전처럼 안전하게 보이고 깨지지 않습니다). */
  function photoEdMetaFor(row, id, src) {
    var m = row && row._photoEdit ? row._photoEdit : null;
    if (!m && id) {
      try {
        var p = window.APOStore && window.APOStore.getProduct ? window.APOStore.getProduct(id) : null;
        m = p && p.photoEdit ? p.photoEdit : null;
      } catch (e) { m = null; }
    }
    if (!m || typeof m !== "object" || !m.base || !m.out) return null;
    if (String(m.out).trim() !== String(src || "").trim()) return null;
    return m;
  }

  function openPhotoEditor(row) {
    var modal = $("photoEdModal");
    var canvas = $("photoEdCanvas");
    if (!modal || !canvas || !row) return;
    var urlInput = row.querySelector('[data-field="image_url"]');
    var src = urlInput ? String(urlInput.value || "").trim() : "";
    if (!src) {
      /* 입력칸이 비어 있어도 썸네일이 있으면 그 사진을 편집합니다(테스트 모드·기존 상품). */
      var pvImg = row.querySelector("[data-preview] img");
      if (pvImg) src = String(pvImg.getAttribute("src") || "").trim();
    }
    if (!src) {
      toast("먼저 [사진 선택]으로 대표 사진을 올려 주세요.", "warn");
      return;
    }
    var nameInput = row.querySelector('[data-field="name"]');
    photoEd.id = row.getAttribute("data-id") || "";
    photoEd.name = nameInput ? String(nameInput.value || "") : "";
    photoEd.busy = false;
    photoEd.open = true;
    photoEd.mode = "";
    photoEd.ptrs = {};
    photoEd.down = null;
    photoEd.drag = null;
    photoEd.pinch = null;
    photoEd.twist = null;
    photoEd.pan = null;

    var meta = $("photoEdMeta");
    if (meta) meta.textContent = photoEd.name ? photoEd.name + " · 대표 사진" : "대표 사진";
    photoEdHint("사진을 톡 누르면 그 자리에 도장이 찍힙니다. 끌어서 옮기고, 오른쪽 아래 ○로 가로·세로 조절, 두 손가락으로 돌리면 회전합니다.", false);
    photoEdUpdatePrev();
    photoEdMarkGroup($("photoEdTool"), "data-tool", photoEd.tool);
    photoEdMarkGroup($("photoEdSize"), "data-size", photoEd.size);
    photoEdMarkGroup($("photoEdColor"), "data-color", photoEd.color);

    modal.hidden = false;
    document.body.classList.add("modal-open");
    photoEdSetZoom(false);   /* 열 때마다 기본은 전체 보기 */

    /* 저장해 둔 깨끗한 원본 + 도장 배열이 있으면 그것을 복원해 도장을 다시 선택·수정할 수 있게 합니다. */
    var restoreMeta = photoEdMetaFor(row, photoEd.id, src);
    photoEdLoadInto(restoreMeta ? restoreMeta.base : src, restoreMeta);
  }

  /* ── 사진 확대·축소(핀치 줌) ──────────────────────────────────────────
     캔버스는 화면에 놓인 크기 그대로 두고 transform: translate() scale() 로만
     키우고 줄입니다. 그래서 확대 중에도 getBoundingClientRect 하나로
     "사진 좌표 ↔ 화면 좌표"가 정확히 맞아떨어져, 도장 이동·크기조절·선택 테두리가
     확대 배율을 따로 곱하지 않아도 어긋나지 않습니다. */
  function photoEdViewMetrics() {
    var stage = $("photoEdStage"), canvas = $("photoEdCanvas");
    if (!stage || !canvas) return null;
    var cs = window.getComputedStyle ? window.getComputedStyle(stage) : null;
    var pl = cs ? (parseFloat(cs.paddingLeft) || 0) : 0;
    var pr = cs ? (parseFloat(cs.paddingRight) || 0) : 0;
    var pt = cs ? (parseFloat(cs.paddingTop) || 0) : 0;
    var pb = cs ? (parseFloat(cs.paddingBottom) || 0) : 0;
    return {
      lw: canvas.offsetWidth || 1,                                 /* 사진이 차지하는 화면 크기(확대 전) */
      lh: canvas.offsetHeight || 1,
      cw: Math.max(1, (stage.clientWidth || 0) - pl - pr),          /* 보이는 칸 크기 */
      ch: Math.max(1, (stage.clientHeight || 0) - pt - pb)
    };
  }

  /* 한 축의 이동량을 "사진이 칸 밖으로 사라지지 않는" 범위로 맞춥니다.
     사진이 칸보다 작을 때는 칸 안에서만 움직이고(가운데에서 시작),
     칸보다 클 때는 빈 곳이 생기지 않게 가장자리에 붙는 데까지만 허용합니다.
     가운데에 두는 강제 대신 이 범위만 지켜, 두 손가락 중점이 손가락을 그대로 따라옵니다. */
  function photoEdClampAxis(v, len, box, z) {
    var a = (len - box) / 2;                 /* 사진을 칸 안에 두는 한쪽 끝 */
    var b = (box + len - 2 * len * z) / 2;   /* 반대쪽 끝 */
    var mn = Math.min(a, b), mx = Math.max(a, b);
    return Math.round(Math.min(mx, Math.max(mn, v)));
  }

  function photoEdClampView() {
    var m = photoEdViewMetrics();
    if (!m) return;
    var z = photoEd.zoom || 1;
    photoEd.panX = photoEdClampAxis(photoEd.panX, m.lw, m.cw, z);
    photoEd.panY = photoEdClampAxis(photoEd.panY, m.lh, m.ch, z);
  }

  /* 지금 배율·이동값을 캔버스에 반영하고, 겹친 테두리도 따라 움직입니다. */
  function photoEdApplyView() {
    var canvas = $("photoEdCanvas");
    if (!canvas) return;
    var z = photoEd.zoom || 1;
    if (!(z > 1.001)) { z = 1; }
    photoEd.zoom = Math.min(PHOTO_ED_ZMAX, Math.max(PHOTO_ED_ZMIN, z));
    if (photoEd.zoom === 1) {
      photoEd.panX = 0;
      photoEd.panY = 0;
    } else {
      photoEdClampView();
    }
    canvas.style.transformOrigin = "0 0";
    canvas.style.transform = photoEd.zoom === 1
      ? ""
      : "translate(" + photoEd.panX + "px, " + photoEd.panY + "px) scale(" + photoEd.zoom + ")";
    var stage = $("photoEdStage");
    if (stage) stage.classList.toggle("is-zoom", photoEd.zoom > 1.001);
    photoEdZoomLabel();
    photoEdSync();
  }

  function photoEdZoomLabel() {
    var btn = $("photoEdZoom");
    if (!btn) return;
    var on = (photoEd.zoom || 1) > 1.05;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "🔍 " + (Math.round((photoEd.zoom || 1) * 10) / 10).toFixed(1) + "×" : "🔍 확대";
  }

  /* 화면의 한 점(손가락 중점·마우스 커서) 아래에 있던 사진 지점을 그 자리에 둔 채
     배율만 바꿉니다 — 두 손가락을 함께 움직이면 사진도 같이 따라 움직입니다. */
  function photoEdZoomAt(clientX, clientY, nextZoom) {
    var canvas = $("photoEdCanvas");
    if (!canvas || !photoEd.base) return;
    var cr = canvas.getBoundingClientRect();
    if (!cr.width || !cr.height) return;
    var z0 = photoEd.zoom || 1;
    var fx = (clientX - cr.left) / cr.width;          /* 손가락 아래 사진 지점(0~1) */
    var fy = (clientY - cr.top) / cr.height;
    var lw = cr.width / z0, lh = cr.height / z0;      /* 확대 전 화면 크기 */
    var baseLeft = cr.left - photoEd.panX, baseTop = cr.top - photoEd.panY;
    photoEd.zoom = Math.min(PHOTO_ED_ZMAX, Math.max(PHOTO_ED_ZMIN, nextZoom));
    if (photoEd.zoom <= 1.001) {
      photoEd.zoom = 1;
      photoEd.panX = 0;
      photoEd.panY = 0;
    } else {
      photoEd.panX = clientX - fx * lw * photoEd.zoom - baseLeft;
      photoEd.panY = clientY - fy * lh * photoEd.zoom - baseTop;
    }
    photoEdApplyView();
  }

  /* 🔍 버튼 — 전체 보기면 2.4배로(고른 도장이 있으면 그 도장을 가운데로),
     이미 확대 중이면(핀치로 키운 상태 포함) 1배 전체 보기로 되돌립니다. */
  function photoEdSetZoom(on) {
    var stage = $("photoEdStage");
    var canvas = $("photoEdCanvas");
    if (!stage || !canvas) return;
    photoEd.mode = "";
    photoEd.down = null;
    photoEd.drag = null;
    photoEd.pinch = null;
    photoEd.twist = null;
    photoEd.pan = null;
    photoEd.editPushed = false;
    if (!on) {
      photoEd.zoom = 1;
      photoEd.panX = 0;
      photoEd.panY = 0;
      photoEdApplyView();
      photoEdHint("전체 보기입니다. 도장을 톡 눌러 고르면 끌어서 옮기고, 오른쪽 아래 ○로 가로·세로, 두 손가락으로 회전을 맞춥니다.", false);
      return;
    }
    var ax, ay;
    var sr = stage.getBoundingClientRect();
    var cr = canvas.getBoundingClientRect();
    if (photoEd.sel && cr.width) {
      var b = photoEdBounds(photoEd.sel, photoEdUnit());
      var sc = cr.width / (canvas.width || 1);
      ax = cr.left + b.x * sc;
      ay = cr.top + b.y * sc;
    } else {
      ax = sr.left + sr.width / 2;
      ay = sr.top + sr.height / 2;
    }
    photoEdZoomAt(ax, ay, PHOTO_ED_ZBTN);
    photoEdHint("사진을 " + PHOTO_ED_ZBTN + "배로 키웠습니다. 도장 바깥에서 두 손가락으로 더 키우거나 줄이고, 한 손가락으로 끌어 옮기세요.", false);
  }

  /* PC 마우스 휠 — 커서 아래 지점을 기준으로 확대·축소 */
  function photoEdWheel(ev) {
    if (!photoEd.open || !photoEd.base || photoEd.busy) return;
    var dy = ev.deltaY || 0;
    if (!dy) return;
    if (ev.deltaMode === 1) dy *= 16;
    else if (ev.deltaMode === 2) dy *= 100;
    if (ev.cancelable) ev.preventDefault();
    photoEdZoomAt(ev.clientX, ev.clientY, (photoEd.zoom || 1) * Math.exp(-dy * 0.0022));
  }

  /* 두 번째 손가락이 닿는 순간 — 진행 중이던 한 손가락 드래그(도장 이동·크기 조절)를
     되돌리고 두 손가락 모드로 넘어갑니다. 도장이 엉뚱하게 찍히거나 커지지 않게. */
  function photoEdCancelDrag() {
    var d = photoEd.drag;
    if (d && d.op) {
      if (typeof d.x0 === "number") d.op.x = d.x0;
      if (typeof d.y0 === "number") d.op.y = d.y0;
      if (typeof d.w0 === "number") d.op.w = d.w0;
      if (typeof d.h0 === "number") d.op.h = d.h0;
      if (typeof d.rot0 === "number") d.op.rot = d.rot0;
    }
    if (photoEd.editPushed && photoEd.history.length) photoEd.history.pop();
    photoEd.editPushed = false;
    photoEd.drag = null;
    photoEdButtons();
    photoEdRender();
  }

  function photoEdStartPinch() {
    var ids = Object.keys(photoEd.ptrs);
    if (ids.length < 2) return;
    var a = photoEd.ptrs[ids[0]], b = photoEd.ptrs[ids[1]];
    /* 이미 두 손가락 모드면(셋째 손가락이 닿은 경우) 하던 일을 그대로 이어 갑니다. */
    if (photoEd.mode === "pinch" || photoEd.mode === "twist") return;
    /* 두 번째 손가락이 닿는 즉시 진행 중이던 한 손가락 드래그·탭은 취소해
       도장이 엉뚱하게 찍히거나 커지지 않게 합니다. */
    if (photoEd.mode === "stamp" || photoEd.mode === "tap" || photoEd.mode.indexOf("handle-") === 0) {
      photoEdCancelDrag();
    }
    photoEd.down = null;
    photoEd.drag = null;
    photoEd.pan = null;

    /* 도장이 선택돼 있고 두 손가락이 그 도장 위/근처에서 시작했으면 — 도장 돌리기 */
    var twist = photoEdTwistStart(a, b);
    if (twist) {
      photoEd.mode = "twist";
      photoEd.pinch = null;
      photoEd.twist = twist;
      photoEd.editPushed = false;
      photoEdHint("두 손가락으로 돌리면 선택한 도장이 회전합니다. 0·90·180·270도 가까이 오면 자동으로 맞춰집니다.", false);
      return;
    }

    photoEd.mode = "pinch";
    photoEd.twist = null;
    /* 두 손가락이 처음 닿은 순간의 사진 지점(ax·ay)을 기억해 두고, 그 지점이 지금 중점
       아래에 오도록 배율·위치를 함께 맞춥니다 — 확대와 두 손가락 이동(패닝)이 한 번에 됩니다. */
    var canvas = $("photoEdCanvas");
    var cr = canvas ? canvas.getBoundingClientRect() : null;
    var z0 = photoEd.zoom || 1;
    var mx0 = (a.x + b.x) / 2, my0 = (a.y + b.y) / 2;
    photoEd.pinch = {
      z0: z0,
      d0: Math.max(1, Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2))),
      lw: cr && cr.width ? cr.width / z0 : 1,
      lh: cr && cr.height ? cr.height / z0 : 1,
      L0: cr ? cr.left - photoEd.panX : 0,
      T0: cr ? cr.top - photoEd.panY : 0,
      ax: cr && cr.width ? (mx0 - cr.left) / cr.width : 0.5,
      ay: cr && cr.height ? (my0 - cr.top) / cr.height : 0.5
    };
    photoEdHint("두 손가락으로 벌리면 사진이 커지고, 오므리면 작아집니다. 도장을 골라 둔 채 그 위에서 돌리면 도장이 회전합니다.", false);
  }

  function photoEdPointerDown(ev) {
    if (ev.button && ev.button !== 0) return;
    var canvas = $("photoEdCanvas");
    if (!canvas || !photoEd.base || photoEd.busy) return;
    if (ev.cancelable) ev.preventDefault();
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* 무시 */ }
    photoEd.ptrs[ev.pointerId] = { x: ev.clientX, y: ev.clientY };

    if (Object.keys(photoEd.ptrs).length >= 2) { photoEdStartPinch(); return; }

    var p = photoEdPointOf(ev.clientX, ev.clientY);
    if (!p) return;

    /* ① 선택한 도장의 오른쪽 아래 모서리 손잡이(○) — 가로·세로를 따로 자유롭게 */
    if (photoEd.sel && photoEdHandleHit(p) === "se") {
      var hd = photoEdDims(photoEd.sel);
      photoEd.drag = {
        op: photoEd.sel,
        x0: photoEd.sel.x, y0: photoEd.sel.y,
        w0: hd.w, h0: hd.h,
        rot0: photoEd.sel.rot || 0,
        px: p.x, py: p.y
      };
      photoEd.down = null;
      photoEd.mode = "handle-se";
      photoEdHint("오른쪽 아래 ○를 끌면 가로·세로가 따로 바뀝니다(왼쪽 위는 그대로).", false);
      return;
    }

    /* ② 찍힌 도장 — 선택하고 바로 끌 수 있게 */
    var hit = photoEdHit(p);
    if (hit) {
      var already = photoEd.sel === hit;
      if (!already) {
        photoEdSelect(hit);
        photoEdHint("도장을 골랐습니다. 끌어서 옮기고, 오른쪽 아래 ○로 크기를, 두 손가락으로 돌리면 회전합니다.", false);
      }
      photoEd.mode = "stamp";
      photoEd.drag = { op: hit, x0: hit.x, y0: hit.y, px: p.x, py: p.y, wasSel: already };
      photoEd.down = { cx: p.cx, cy: p.cy, x: p.x, y: p.y, scale: p.scale, moved: false };
      return;
    }

    /* ③ 빈 곳 — 확대 중이면 끌어서 사진 옮기기, 아니면 톡 눌러 찍기 */
    photoEd.down = { cx: p.cx, cy: p.cy, x: p.x, y: p.y, scale: p.scale, moved: false };
    if ((photoEd.zoom || 1) > 1.02) {
      photoEd.mode = "pan";
      photoEd.pan = { x: ev.clientX, y: ev.clientY, px: photoEd.panX, py: photoEd.panY };
    } else {
      photoEd.mode = "tap";
    }
  }

  function photoEdPointerMove(ev) {
    if (!photoEd.ptrs[ev.pointerId]) return;
    photoEd.ptrs[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    var mode = photoEd.mode;

    /* 두 손가락 — 사진 확대·축소(+ 함께 움직이면 패닝) */
    if (mode === "pinch" && photoEd.pinch) {
      var ids = Object.keys(photoEd.ptrs);
      if (ids.length < 2) return;
      var a = photoEd.ptrs[ids[0]], bpt = photoEd.ptrs[ids[1]];
      var pin = photoEd.pinch;
      var d = Math.max(1, Math.sqrt(Math.pow(a.x - bpt.x, 2) + Math.pow(a.y - bpt.y, 2)));
      var mx = (a.x + bpt.x) / 2, my = (a.y + bpt.y) / 2;
      var z = Math.min(PHOTO_ED_ZMAX, Math.max(PHOTO_ED_ZMIN, pin.z0 * (d / pin.d0)));
      photoEd.zoom = z <= 1.001 ? 1 : z;
      if (photoEd.zoom === 1) {
        photoEd.panX = 0;
        photoEd.panY = 0;
      } else {
        photoEd.panX = mx - pin.ax * pin.lw * photoEd.zoom - pin.L0;
        photoEd.panY = my - pin.ay * pin.lh * photoEd.zoom - pin.T0;
      }
      photoEdApplyView();
      return;
    }

    /* 두 손가락 — 선택한 도장 돌리기(중점이 도장 위/근처에서 시작한 경우) */
    if (mode === "twist" && photoEd.twist) {
      var tids = Object.keys(photoEd.ptrs);
      if (tids.length < 2) return;
      var ta = photoEd.ptrs[tids[0]], tb = photoEd.ptrs[tids[1]];
      var tw = photoEd.twist;
      if (!tw.op || photoEd.ops.indexOf(tw.op) < 0) return;
      photoEdBeginEdit();                       /* 되돌리기에는 한 단계로만 */
      var tang = Math.atan2(tb.y - ta.y, tb.x - ta.x);
      /* 두 손가락 각도는 ±180도에서 값이 튀므로, 바로 전 각도와의 차이만 누적합니다. */
      var tstep = tang - tw.last;
      while (tstep > Math.PI) tstep -= Math.PI * 2;
      while (tstep < -Math.PI) tstep += Math.PI * 2;
      tw.last = tang;
      tw.acc += tstep;
      var trot = tw.rot0 + tw.acc;
      var tq = Math.PI / 2;                     /* 90도 단위로 살짝 붙여 주기 */
      var tnear = Math.round(trot / tq) * tq;
      if (Math.abs(trot - tnear) < PHOTO_ED_TWIST_SNAP) trot = tnear;
      tw.op.rot = trot;
      photoEdDrawSoon();
      return;
    }

    if (mode.indexOf("handle-") === 0 && photoEd.drag) {
      var hp = photoEdPointOf(ev.clientX, ev.clientY);
      if (!hp) return;
      photoEdBeginEdit();
      var hdr = photoEd.drag, hop = hdr.op, unit = photoEdUnit();
      var hrot = hdr.rot0 || 0, cs = Math.cos(hrot), sn = Math.sin(hrot);
      /* 손가락 이동량을 도장의 로컬 축(회전 각도 반영)으로 풀어 놓습니다. */
      var ddx = (hp.x - hdr.px) / unit, ddy = (hp.y - hdr.py) / unit;
      var du = ddx * cs + ddy * sn;                     /* 도장의 가로 축 */
      var dv = -ddx * sn + ddy * cs;                    /* 도장의 세로 축 */
      /* 가로·세로를 각각 독립으로 — 오른쪽/왼쪽으로 움직인 만큼 w, 아래/위로 움직인 만큼 h */
      var nw = photoEdClampSide(hdr.w0 + du);
      var nh = photoEdClampSide(hdr.h0 + dv);
      hop.w = nw;
      hop.h = nh;
      /* 왼쪽 위 모서리를 고정 — 도장 중심을 로컬 축 방향으로 (가로·세로 변화)/2 만큼 옮깁니다. */
      hop.x = hdr.x0 + (cs * (nw - hdr.w0) * unit - sn * (nh - hdr.h0) * unit) / 2;
      hop.y = hdr.y0 + (sn * (nw - hdr.w0) * unit + cs * (nh - hdr.h0) * unit) / 2;
      hop.x = Math.min(photoEdCanvasW(), Math.max(0, hop.x));
      hop.y = Math.min(photoEdCanvasH(), Math.max(0, hop.y));
      var hdm = photoEdDims(hop);
      photoEdMarkGroup($("photoEdSize"), "data-size", photoEdKeyOfSize(hdm.w, hdm.h));
      photoEdDrawSoon();
      return;
    }

    if (mode === "stamp" && photoEd.drag) {
      var ps = photoEdPointOf(ev.clientX, ev.clientY);
      if (!ps || !photoEd.drag.op) return;
      var canvas = $("photoEdCanvas");
      if (photoEd.down && Math.sqrt(Math.pow(ev.clientX - photoEd.down.cx, 2) + Math.pow(ev.clientY - photoEd.down.cy, 2)) > PHOTO_ED_TAP) {
        photoEd.down.moved = true;
      }
      photoEdBeginEdit();
      photoEd.drag.op.x = Math.min(canvas.width, Math.max(0, photoEd.drag.x0 + (ps.x - photoEd.drag.px)));
      photoEd.drag.op.y = Math.min(canvas.height, Math.max(0, photoEd.drag.y0 + (ps.y - photoEd.drag.py)));
      photoEdDrawSoon();
      return;
    }

    if (mode === "pan" && photoEd.pan) {
      if (photoEd.down && Math.sqrt(Math.pow(ev.clientX - photoEd.down.cx, 2) + Math.pow(ev.clientY - photoEd.down.cy, 2)) > PHOTO_ED_TAP) {
        photoEd.down.moved = true;
      }
      photoEd.panX = photoEd.pan.px + (ev.clientX - photoEd.pan.x);
      photoEd.panY = photoEd.pan.py + (ev.clientY - photoEd.pan.y);
      photoEdApplyView();
      return;
    }

    if (mode === "tap" && photoEd.down) {
      if (Math.sqrt(Math.pow(ev.clientX - photoEd.down.cx, 2) + Math.pow(ev.clientY - photoEd.down.cy, 2)) > PHOTO_ED_TAP) {
        photoEd.down.moved = true;
      }
    }
  }

  function photoEdPointerUp(ev) {
    var mode = photoEd.mode;
    var down = photoEd.down;
    var drag = photoEd.drag;
    try { var c = $("photoEdCanvas"); if (c) c.releasePointerCapture(ev.pointerId); } catch (e) { /* 무시 */ }
    delete photoEd.ptrs[ev.pointerId];

    /* 도장 돌리기가 끝나면 — 돌린 각도를 알려 주고, 손가락 하나가 남았을 때는
       (확대 중일 때만) 그 손가락으로 사진을 옮깁니다. */
    if (mode === "twist") {
      var tw = photoEd.twist;
      var deg = (tw && tw.op) ? Math.round((tw.op.rot || 0) * 180 / Math.PI) : 0;
      photoEd.twist = null;
      photoEd.down = null;
      photoEd.drag = null;
      photoEd.editPushed = false;
      var left2 = Object.keys(photoEd.ptrs);
      if (left2.length === 1 && (photoEd.zoom || 1) > 1.02) {
        var pt2 = photoEd.ptrs[left2[0]];
        photoEd.mode = "pan";
        photoEd.pan = { x: pt2.x, y: pt2.y, px: photoEd.panX, py: photoEd.panY };
        photoEd.down = { cx: pt2.x, cy: pt2.y, x: 0, y: 0, scale: 1, moved: true };
      } else {
        photoEd.mode = "";
      }
      photoEdHint("도장을 " + deg + "도 돌렸습니다. 두 손가락으로 더 돌리거나, 빈 곳을 눌러 마칠 수 있습니다.", false);
      photoEdSync();
      return;
    }

    /* 핀치가 끝나면 — 손가락 하나가 남았을 때는 그 손가락으로 이어서 사진만 옮깁니다.
       (도장이 새로 찍히지 않도록 톡 누르기로는 보지 않습니다.) */
    if (mode === "pinch") {
      photoEd.pinch = null;
      photoEd.down = null;
      photoEd.drag = null;
      photoEd.editPushed = false;
      var left = Object.keys(photoEd.ptrs);
      if (left.length === 1 && (photoEd.zoom || 1) > 1.02) {
        var pt = photoEd.ptrs[left[0]];
        photoEd.mode = "pan";
        photoEd.pan = { x: pt.x, y: pt.y, px: photoEd.panX, py: photoEd.panY };
        photoEd.down = { cx: pt.x, cy: pt.y, x: 0, y: 0, scale: 1, moved: true };
      } else {
        photoEd.mode = "";
      }
      photoEdHint(
        (photoEd.zoom || 1) > 1.02
          ? "사진 " + (Math.round((photoEd.zoom || 1) * 10) / 10) + "배 — 한 손가락으로 끌어 옮기고, 🔍 버튼으로 전체 보기로 돌아갑니다."
          : "전체 보기입니다. 두 손가락으로 벌리면 사진이 확대됩니다.",
        false
      );
      photoEdSync();
      return;
    }

    if ((mode === "tap" || mode === "pan") && down && !down.moved) {
      photoEdEmptyTap({ x: down.x, y: down.y, scale: down.scale });
    } else if (mode === "stamp" && down && !down.moved && drag && drag.wasSel && photoEd.sel === drag.op) {
      /* 이미 골라져 있던 도장을 그냥 톡 누르면 선택을 풉니다(끌지 않고 톡). */
      photoEdSelect(null);
      photoEdHint("선택을 풀었습니다. 빈 곳을 누르면 새 도장이 찍힙니다.", false);
    } else if (mode === "handle-se") {
      photoEdHint("가로·세로 크기를 맞췄습니다. 두 손가락으로 돌리면 회전합니다.", false);
    } else if (mode === "stamp" && down && down.moved) {
      photoEdHint("도장을 옮겼습니다. 오른쪽 아래 ○로 크기, 두 손가락으로 돌려 회전, 위 버튼으로 복사·삭제.", false);
    }

    photoEd.mode = "";
    photoEd.down = null;
    photoEd.drag = null;
    photoEd.pinch = null;
    photoEd.twist = null;
    photoEd.pan = null;
    photoEd.editPushed = false;
    photoEdSync();
  }

  function closePhotoEditor() {
    var modal = $("photoEdModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("modal-open");
    photoEd.open = false;
    photoEd.busy = false;
    photoEd.base = null;
    photoEd.clean = "";
    photoEd.restored = false;
    photoEd.ops = [];
    photoEd.history = [];
    photoEd.sel = null;
    photoEd.id = "";
    photoEd.name = "";
    photoEd.src = "";
    photoEd.mode = "";
    photoEd.ptrs = {};
    photoEd.down = null;
    photoEd.drag = null;
    photoEd.pinch = null;
    photoEd.twist = null;
    photoEd.pan = null;
    photoEd.editPushed = false;
    if (photoEd.raf && window.cancelAnimationFrame) { window.cancelAnimationFrame(photoEd.raf); photoEd.raf = 0; }
    var prevBtn = $("photoEdPrev");
    if (prevBtn) prevBtn.hidden = true;
    /* 다음에 열 때 앞의 사진이 남아 있지 않게 캔버스를 비워 둡니다. */
    var canvas = $("photoEdCanvas");
    if (canvas) {
      canvas.width = 8;
      canvas.height = 8;
      canvas.style.width = "";
      canvas.style.height = "";
      canvas.style.transform = "";
    }
    var stage = $("photoEdStage");
    if (stage) {
      stage.classList.remove("is-zoom");
      stage.classList.remove("is-loading");
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
    photoEd.zoom = 1;
    photoEd.panX = 0;
    photoEd.panY = 0;
    var zoomBtn = $("photoEdZoom");
    if (zoomBtn) {
      zoomBtn.classList.remove("is-on");
      zoomBtn.setAttribute("aria-pressed", "false");
      zoomBtn.textContent = "🔍 확대";
    }
    photoEdSync();
  }

  /* 캔버스 → JPEG Blob (다른 사이트 사진이라 캔버스가 오염됐으면 SecurityError 로 걸립니다) */
  function photoEdCanvasBlob(canvas, errMsg) {
    return new Promise(function (resolve, reject) {
      if (!canvas) { reject(new Error(errMsg || "편집 화면을 찾지 못했습니다.")); return; }
      if (canvas.toBlob) {
        try {
          canvas.toBlob(function (blob) {
            if (blob) resolve(blob);
            else reject(new Error(errMsg || "사진을 파일로 만들지 못했습니다."));
          }, "image/jpeg", 0.92);
        } catch (err) {
          reject(err);
        }
        return;
      }
      try {
        var data = canvas.toDataURL("image/jpeg", 0.92);
        var m = /^data:([^;]+);base64,([\s\S]*)$/.exec(data);
        if (!m) throw new Error("사진을 만들지 못했습니다.");
        var bin = atob(m[2]);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        resolve(new Blob([arr], { type: m[1] }));
      } catch (err2) {
        reject(err2);
      }
    });
  }

  /* 도장을 구운 최종 사진(지금 캔버스) */
  function photoEdExport() {
    var canvas = $("photoEdCanvas");
    if (!canvas) return Promise.reject(new Error("편집 화면을 찾지 못했습니다."));
    return photoEdCanvasBlob(canvas, "사진을 파일로 만들지 못했습니다.");
  }

  /* 도장이 없는 깨끗한 원본 사진(photoEd.base) — 재편집용으로 함께 올립니다. */
  function photoEdExportBase() {
    if (!photoEd.base) return Promise.reject(new Error("원본 사진을 찾지 못했습니다."));
    return photoEdCanvasBlob(photoEd.base, "원본 사진을 파일로 만들지 못했습니다.");
  }

  function photoEdApply(mode) {
    var s = window.APOStore;
    if (!s || !photoEd.base || photoEd.busy) return;
    if (!photoEd.id) {
      toast("상품을 찾지 못했습니다. 창을 닫고 다시 열어 주세요.", "warn");
      return;
    }
    var id = photoEd.id;
    var name = photoEd.name;
    /* 도장 배열은 closePhotoEditor 가 비우기 전에 지금 잡아 둡니다(비율 좌표).
       clean 이 있으면(저장해 둔 원본을 다시 연 것) 그 원본을 그대로 쓰고, 없으면 깨끗한 원본을 함께 올립니다. */
    var marks = photoEdSerializeMarks();
    var cleanUrl = photoEd.clean || "";
    photoEd.busy = true;
    photoEd.sel = null;          /* 선택 테두리·손잡이는 저장 전에 지웁니다(어차피 캔버스 밖) */
    photoEdSync();
    photoEdButtons();
    photoEdHint("편집한 사진을 올리는 중…", false);

    function fail(err) {
      photoEd.busy = false;
      photoEdButtons();
      var tainted = err && (err.name === "SecurityError" || /insecure|tainted|origin/i.test(String(err.message || "")));
      photoEdHint(
        tainted
          ? "다른 사이트에서 온 사진이라 편집본을 저장할 수 없습니다. [사진 선택]으로 사진을 다시 올린 뒤 편집해 주세요."
          : "편집한 사진을 저장하지 못했습니다. " + ((err && err.message) || ""),
        true
      );
      toast((err && err.message) || "편집한 사진을 저장하지 못했습니다.", "warn");
    }

    photoEdExport()
      .then(function (blob) {
        /* 방송 오버레이에 그대로 나가는 사진이라 원본에 가깝게(최대 1920px · q0.9) 올립니다. */
        var compP = s.uploadProductImage(blob, id, { maxSide: 1920, quality: 0.9 });
        /* 재편집용 깨끗한 원본도 함께 올립니다(이미 저장해 둔 원본을 다시 연 것이면 그것을 재사용). */
        var baseP = cleanUrl
          ? Promise.resolve({ url: cleanUrl, warning: "" })
          : photoEdExportBase().then(function (baseBlob) {
              return s.uploadProductImage(baseBlob, id, { maxSide: 1920, quality: 0.9, suffix: "base" });
            });
        return Promise.all([compP, baseP]);
      })
      .then(function (list) {
        var res = (list && list[0]) || {};
        var baseRes = (list && list[1]) || {};
        var url = res && res.url ? String(res.url) : "";
        var baseUrl = baseRes && baseRes.url ? String(baseRes.url) : "";
        var row = id ? document.querySelector('.prow[data-id="' + id.replace(/["\\]/g, "") + '"]') : null;
        if (!url || !baseUrl || !row) throw new Error("바뀐 사진 주소를 상품에 넣지 못했습니다.");
        /* 저장할 때 products.photo_edit 으로 함께 저장할 메타 — 깨끗한 원본 + 도장 배열.
           다음에 편집 창을 열면 이 원본 위에 도장을 하나씩 다시 불러와 선택·수정할 수 있습니다. */
        var meta = {
          v: 1,
          base: baseUrl,
          out: url,
          marks: marks,
          at: new Date().toISOString()
        };
        row._photoEdit = meta;
        photoEd.busy = false;
        /* 방금 쓰던 사진을 '직전 사진'으로 남깁니다 — 잘못 찍은 채 저장했어도 한 번 되돌릴 수 있게. */
        photoEdRememberPrev(id, photoEd.src);
        var input = row.querySelector('[data-field="image_url"]');
        if (input) input.value = url;
        var prev = row.querySelector("[data-preview]");
        if (prev) {
          var nmEl = row.querySelector('[data-field="name"]');
          prev.innerHTML = photoPreviewMarkup(id, nmEl ? nmEl.value : name, url);
          prev.hidden = false;
        }
        var warnMsg = res.warning || baseRes.warning || "";
        closePhotoEditor();
        if (warnMsg) toast(warnMsg, "warn");
        else if (mode !== "save") toast("편집한 사진과 도장 정보를 준비했습니다. [저장]을 누르면 상품에 반영됩니다.", "ok");
        if (mode === "save") saveProductRow(row);
      })
      .catch(fail);
  }

  function wirePhotoEditor() {
    var modal = $("photoEdModal");
    if (!modal) return;
    Array.prototype.forEach.call(modal.querySelectorAll("[data-close-photoed]"), function (el) {
      el.addEventListener("click", closePhotoEditor);
    });

    var toolBox = $("photoEdTool");
    if (toolBox) {
      toolBox.addEventListener("click", function (e) {
        var b = e.target.closest("[data-tool]");
        if (!b) return;
        photoEd.tool = b.getAttribute("data-tool");
        photoEdMarkGroup(toolBox, "data-tool", photoEd.tool);
        /* 고른 도장이 있으면 그 도장의 도구를 X 표시 ↔ SOLD OUT 으로 바꿉니다.
           (도장 비율 소·중·대에 맞춰 X 는 정사각, SOLD OUT 은 배지 비율로 바꿉니다) */
        if (photoEd.sel) {
          if (photoEd.sel.tool !== photoEd.tool) {
            photoEdPushHistory();
            var tsd = photoEdDims(photoEd.sel);
            var tk = photoEd.sel.tool === "soldout" ? (tsd.w / PHOTO_ED_SO_W) : ((tsd.w + tsd.h) / 2);
            tk = photoEdClampSide(tk);
            photoEd.sel.tool = photoEd.tool;
            if (photoEd.tool === "soldout") {
              photoEd.sel.w = photoEdClampSide(tk * PHOTO_ED_SO_W);
              photoEd.sel.h = photoEdClampSide(tk * PHOTO_ED_SO_H);
            } else {
              photoEd.sel.w = tk;
              photoEd.sel.h = tk;
            }
            photoEdRender();
            photoEdButtons();
          }
          photoEdHint(
            "고른 도장을 '" + (photoEd.tool === "soldout" ? "SOLD OUT 도장" : "X 표시") +
            "'로 바꿨습니다. 새로 찍는 도장도 같은 도구입니다.",
            false
          );
          return;
        }
        photoEdHint(
          (photoEd.tool === "soldout" ? "SOLD OUT" : "X 표시") +
          " 도장을 찍을 준비 — 사진의 빈 곳을 톡 누르면 그 자리에 찍히고 바로 선택됩니다.",
          false
        );
      });
    }
    var sizeBox = $("photoEdSize");
    if (sizeBox) {
      sizeBox.addEventListener("click", function (e) {
        var b = e.target.closest("[data-size]");
        if (!b) return;
        var key = b.getAttribute("data-size");
        var k = PHOTO_ED_SIZE[key] || PHOTO_ED_SIZE.m;
        photoEd.size = key;
        photoEdMarkGroup(sizeBox, "data-size", key);
        if (photoEd.sel) {
          photoEdPushHistory();
          var kd = photoEdDims(photoEd.sel);
          var so = photoEd.sel.tool === "soldout";
          photoEd.sel.w = photoEdClampSide(so ? k * PHOTO_ED_SO_W : k);
          photoEd.sel.h = photoEdClampSide(so ? k * PHOTO_ED_SO_H : k);
          photoEdRender();
          photoEdButtons();
          photoEdHint("고른 도장 크기를 '" + b.textContent + "'로 바꿨습니다. 새로 찍는 도장도 같은 크기입니다.", false);
        } else {
          photoEdHint("새로 찍을 도장 크기: " + b.textContent + ". 사진을 누르면 이 크기로 찍힙니다.", false);
        }
      });
    }
    var colorBox = $("photoEdColor");
    if (colorBox) {
      colorBox.addEventListener("click", function (e) {
        var b = e.target.closest("[data-color]");
        if (!b) return;
        var col = b.getAttribute("data-color");
        photoEd.color = col;
        photoEdMarkGroup(colorBox, "data-color", col);
        if (photoEd.sel) {
          photoEdPushHistory();
          photoEd.sel.color = col;
          photoEdRender();
          photoEdButtons();
          photoEdHint("고른 도장 색을 '" + (b.getAttribute("aria-label") || "") + "'로 바꿨습니다.", false);
        }
      });
    }
    var addBtn = $("photoEdAdd");
    if (addBtn) {
      addBtn.addEventListener("click", function () {
        var canvas = $("photoEdCanvas");
        if (!canvas || !photoEd.base || photoEd.busy) return;
        var unit = Math.min(canvas.width, canvas.height);
        var n = photoEd.ops.length % 5;
        photoEdAddStamp(canvas.width / 2 + (n - 2) * unit * 0.06, canvas.height / 2 + (n - 2) * unit * 0.06);
      });
    }

    /* 폰 터치·PC 마우스 모두 PointerEvent 로 받습니다.
       톡 누르기 / 끌기 / 손잡이 / 두 손가락 집기를 한 곳에서 판단합니다. */
    var canvas = $("photoEdCanvas");
    if (canvas) {
      var hasPointer = !!window.PointerEvent;
      canvas.addEventListener(hasPointer ? "pointerdown" : "mousedown", photoEdPointerDown);
      canvas.addEventListener(hasPointer ? "pointermove" : "mousemove", photoEdPointerMove);
      canvas.addEventListener(hasPointer ? "pointerup" : "mouseup", photoEdPointerUp);
      canvas.addEventListener("pointercancel", function (ev) {
        delete photoEd.ptrs[ev.pointerId];
        photoEd.mode = "";
        photoEd.down = null;
        photoEd.drag = null;
        photoEd.pinch = null;
        photoEd.twist = null;
        photoEd.pan = null;
        photoEd.editPushed = false;
        photoEdSync();
      });
      canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });
      /* 사진 밖으로 나가 있는 손잡이(오른쪽 아래 ○)도 같은 처리기로 받습니다. */
      Array.prototype.forEach.call(
        ["photoEdHandleSE"],
        function (id) {
          var h = $(id);
          if (!h) return;
          h.addEventListener(hasPointer ? "pointerdown" : "mousedown", photoEdPointerDown);
        }
      );
    }
    var stage = $("photoEdStage");
    if (stage) {
      stage.addEventListener("scroll", photoEdSync, { passive: true });
      /* PC 마우스 휠 — 커서 자리를 기준으로 확대·축소 (칸이 넘치지 않게 overflow 는 숨김) */
      stage.addEventListener("wheel", photoEdWheel, { passive: false });
    }
    /* 창 크기·회전(가로/세로)이 바뀌면 사진 칸 크기도 바뀌므로 확대 위치를 다시 맞춥니다. */
    window.addEventListener("resize", function () { if (photoEd.open) photoEdApplyView(); else photoEdSync(); });
    window.addEventListener("orientationchange", function () { if (photoEd.open) photoEdApplyView(); else photoEdSync(); });

    var copyBtn = $("photoEdCopy");
    if (copyBtn) copyBtn.addEventListener("click", photoEdCopySel);
    var delBtn = $("photoEdDel");
    if (delBtn) delBtn.addEventListener("click", photoEdDeleteSel);

    var zoomBtn = $("photoEdZoom");
    if (zoomBtn) zoomBtn.addEventListener("click", function () {
      if ((photoEd.zoom || 1) > 1.05) photoEdSetZoom(false);
      else photoEdSetZoom(true);
    });

    var undo = $("photoEdUndo");
    if (undo) {
      undo.addEventListener("click", function () {
        if (!photoEd.history.length) return;
        var snap = photoEd.history.pop();
        try { photoEd.ops = JSON.parse(snap) || []; } catch (e) { photoEd.ops = []; }
        photoEd.sel = null;
        photoEdSelect(null);
        photoEdRender();
        photoEdHint(
          photoEd.ops.length
            ? "한 단계 되돌렸습니다. 도장 " + photoEd.ops.length + "개 — 도장을 누르면 고를 수 있습니다."
            : "원본 사진 그대로입니다.",
          false
        );
      });
    }
    var reset = $("photoEdReset");
    if (reset) {
      reset.addEventListener("click", function () {
        if (!photoEd.ops.length) return;
        photoEdPushHistory();
        photoEd.ops = [];
        photoEd.sel = null;
        photoEdSelect(null);
        photoEdRender();
        photoEdHint("사진을 열었을 때 모습으로 되돌렸습니다.", false);
      });
    }
    /* 직전에 쓰던 사진(저장 전 버전)으로 돌아가기 */
    var prevBtn = $("photoEdPrev");
    if (prevBtn) {
      prevBtn.addEventListener("click", function () {
        var prevUrl = photoEdPrevUrl(photoEd.id);
        if (!prevUrl || photoEd.busy) return;
        photoEdLoadInto(prevUrl).then(function (ok) {
          if (!ok) return;
          photoEdHint("직전에 쓰던 사진을 불러왔습니다. [적용 후 저장]을 누르면 이 사진으로 돌아갑니다.", false);
        });
      });
    }
    var only = $("photoEdApplyOnly");
    if (only) only.addEventListener("click", function () { photoEdApply("only"); });
    var save = $("photoEdApplySave");
    if (save) save.addEventListener("click", function () { photoEdApply("save"); });

    document.addEventListener("keydown", function (e) {
      if (!photoEd.open) return;
      if (e.key === "Escape") closePhotoEditor();
      else if ((e.key === "Delete" || e.key === "Backspace") && photoEd.sel && !/input|textarea/i.test((e.target && e.target.tagName) || "")) {
        e.preventDefault();
        photoEdDeleteSel();
      }
    });
  }

  /* ── 주문 설정: 비로그인 주문 허용 ──────────────────── */
  function renderSettings() {
    var s = window.APOStore;
    if (!s) return;
    var sw = $("requireLoginSwitch");
    var title = $("requireLoginTitle");
    var desc = $("requireLoginDesc");
    var state = $("requireLoginState");
    var hint = $("requireLoginHint");
    if (!sw) return;

    /* 스위치 방향: ON = 비로그인(게스트) 주문 허용. DB에는 require_login_to_order 의 반대값으로 저장됩니다. */
    var guestAllowed = !s.requireLogin();
    var ready = s.settingsReady();
    var demo = s.isDemo();

    sw.setAttribute("aria-checked", guestAllowed ? "true" : "false");
    sw.disabled = demo || !ready;
    if (state) state.textContent = guestAllowed ? "ON · 누구나" : "OFF · 회원만";

    if (title) title.textContent = "비로그인(게스트) 주문";
    if (desc) {
      desc.textContent = guestAllowed
        ? "지금은 누구나 로그인 없이 주문할 수 있습니다. 스위치를 끄면 회원만 주문할 수 있습니다."
        : "지금은 로그인한 회원만 주문할 수 있습니다. 스위치를 켜면 비회원도 주문할 수 있습니다.";
    }

    var msg = "";
    if (demo) msg = "DB 연동 전 테스트 모드에서는 이 설정을 바꿀 수 없습니다.";
    else if (!ready) msg = "설정 표가 아직 없습니다. Supabase SQL Editor 에서 supabase-upgrade-v3.sql 을 한 번 실행해 주세요.";
    if (hint) {
      hint.textContent = msg;
      hint.hidden = !msg;
    }

    /* 기본 적립률(%) */
    var rateInput = $("pointRateInput");
    var rateSave = $("pointRateSave");
    var rateHint = $("pointRateHint");
    if (rateInput) {
      var rate = s.pointRate ? s.pointRate() : 0;
      if (document.activeElement !== rateInput) rateInput.value = String(rate);
      rateInput.disabled = demo || !ready;
      if (rateSave) rateSave.disabled = demo || !ready;
      var rmsg = "";
      if (demo) rmsg = "DB 연동 전 테스트 모드에서는 적립률을 바꿀 수 없습니다.";
      else if (!ready) rmsg = "적립률 설정은 supabase-upgrade-v3.sql 을 실행한 뒤에 쓸 수 있습니다.";
      else rmsg = "지금 설정: " + rate + "% · 49,900원 계좌입금 주문 시 " +
        (s.calcEarnPoints ? pts(s.calcEarnPoints(49900, rate)) : "-") + " 적립";
      if (rateHint) { rateHint.textContent = rmsg; rateHint.hidden = !rmsg; }
    }

    /* 카드결제 기본 적립률(%) */
    var cardInput = $("cardPointRateInput");
    var cardSave = $("cardPointRateSave");
    var cardHint = $("cardPointRateHint");
    var cardReady = !!(s.cardRateReady && s.cardRateReady());
    if (cardInput) {
      var cRate = s.cardPointRate ? s.cardPointRate() : 1;
      if (document.activeElement !== cardInput) cardInput.value = String(cRate);
      cardInput.disabled = demo || !ready || !cardReady;
      if (cardSave) cardSave.disabled = demo || !ready || !cardReady;
      var cmsg = "";
      if (demo) cmsg = "DB 연동 전 테스트 모드에서는 적립률을 바꿀 수 없습니다.";
      else if (!ready) cmsg = "적립률 설정은 supabase-upgrade-v3.sql 을 실행한 뒤에 쓸 수 있습니다.";
      else if (!cardReady) cmsg = "카드결제 적립률은 SQL 패치(supabase-patch-card-point-rate.sql)를 실행한 뒤에 저장할 수 있습니다. 지금은 기본 1%로 계산됩니다.";
      else cmsg = "지금 설정: " + cRate + "% · 49,900원 카드결제 시 " +
        (s.calcEarnPoints ? pts(s.calcEarnPoints(49900, cRate)) : "-") + " 적립";
      if (cardHint) { cardHint.textContent = cmsg; cardHint.hidden = !cmsg; }
    }

    /* 배송비 — 기본 택배비 · 무료배송 기준 금액 */
    var feeInput = $("shipFeeInput");
    var thInput = $("freeShipInput");
    var shipSave = $("shipSaveBtn");
    var shipHint = $("shipHint");
    var shipReady = !!(s.shippingReady && s.shippingReady());
    var feeNow = shipReady && s.shippingFee ? s.shippingFee() : 4000;
    var thNow = shipReady && s.freeShipping ? s.freeShipping() : 100000;
    if (feeInput) {
      if (document.activeElement !== feeInput) feeInput.value = commaNum(feeNow);
      feeInput.disabled = demo || !ready || !shipReady;
    }
    if (thInput) {
      if (document.activeElement !== thInput) thInput.value = commaNum(thNow);
      thInput.disabled = demo || !ready || !shipReady;
    }
    if (shipSave) shipSave.disabled = demo || !ready || !shipReady;
    var smsg = "";
    if (demo) smsg = "DB 연동 전 테스트 모드에서는 배송비를 바꿀 수 없습니다.";
    else if (!ready) smsg = "설정 표가 아직 없습니다. Supabase SQL Editor 에서 supabase-upgrade-v3.sql 을 한 번 실행해 주세요.";
    else if (!shipReady) smsg = "배송비 설정은 SQL 패치(supabase-patch-shipping-1~4.sql)를 실행한 뒤에 저장할 수 있습니다. 지금은 예전처럼 배송비 없이(무료) 계산됩니다.";
    else smsg = "지금 설정: 기본 택배비 " + won(feeNow) + " · 일반 상품 " + won(thNow) + " 이상 무료배송 (오리파 상품만 담으면 금액과 상관없이 무료)";
    if (shipHint) { shipHint.textContent = smsg; shipHint.hidden = !smsg; }

    /* 카드결제 등급별 기본 적립률(%) + 자동등업 기준금액 — 5단계 한 번에 저장 */
    var gradeBox = $("cardGradeBox");
    var gradeSave = $("cardGradeSave");
    var gradeHint = $("cardGradeHint");
    var baseRow = $("cardBaseRow");
    var gradeReady = !!(s.gradeReady && s.gradeReady());
    var thReady = !!(s.thresholdsReady && s.thresholdsReady());
    var gradeRates = s.cardGradeRates ? s.cardGradeRates() : null;
    var thValues = s.gradeThresholds ? s.gradeThresholds() : null;
    if (gradeBox) gradeBox.hidden = !gradeReady;
    /* 패치 전에는 예전 '카드결제 기본 적립률' 한 칸을 그대로 쓸 수 있게 남깁니다. */
    if (baseRow) baseRow.hidden = gradeReady;
    var gradeInputs = document.querySelectorAll("[data-grade-input]");
    for (var gi = 0; gi < gradeInputs.length; gi++) {
      var gKey = gradeInputs[gi].getAttribute("data-grade-input");
      if (gradeRates && gradeRates[gKey] != null && document.activeElement !== gradeInputs[gi]) {
        gradeInputs[gi].value = rateText(gradeRates[gKey]);
      }
      gradeInputs[gi].disabled = demo || !ready || !gradeReady;
    }
    var thInputs = document.querySelectorAll("[data-grade-threshold]");
    for (var ti = 0; ti < thInputs.length; ti++) {
      var thKey = thInputs[ti].getAttribute("data-grade-threshold");
      if (thValues && document.activeElement !== thInputs[ti]) {
        thInputs[ti].value = commaNum(thValues[thKey] || 0);
      }
      thInputs[ti].disabled = demo || !ready || !gradeReady || !thReady;
    }
    if (gradeSave) gradeSave.disabled = demo || !ready || !gradeReady;
    var gmsg = "";
    if (demo) gmsg = "DB 연동 전 테스트 모드에서는 등급별 적립률을 바꿀 수 없습니다.";
    else if (!ready) gmsg = "적립률 설정은 supabase-upgrade-v3.sql 을 실행한 뒤에 쓸 수 있습니다.";
    else if (!gradeReady) {
      gmsg = "회원등급별 카드결제 적립률은 SQL 패치(supabase-patch-member-grades.sql)를 실행한 뒤에 저장할 수 있습니다. " +
        " 지금은 카드결제 기본 적립률(" + (s.cardPointRate ? s.cardPointRate() : 1) + "%)이 적용됩니다.";
    } else if (gradeRates) {
      gmsg = "지금 설정: " + GRADES.map(function (g) {
        return g.label + " " + rateText(gradeRates[g.key]) + "%";
      }).join(" · ");
      if (!thReady) {
        gmsg += " / 자동등업: SQL 패치(supabase-patch-auto-grade.sql)를 실행한 뒤에 설정할 수 있습니다";
      } else if (thValues) {
        var pairs = GRADES.filter(function (g) { return g.key !== "bronze" && Number(thValues[g.key]) > 0; })
          .map(function (g) { return g.label + " " + won(thValues[g.key]) + " 이상"; });
        gmsg += " / 자동등업: " + (pairs.length ? pairs.join(" · ") : "설정 안 함 (기준 금액 0원)");
      }
    }
    if (gradeHint) { gradeHint.textContent = gmsg; gradeHint.hidden = !gmsg; }
  }

  function savePointRate() {
    var s = window.APOStore;
    if (!s || !s.setPointRate) return;
    var input = $("pointRateInput");
    var v = Number(input ? input.value : NaN);
    if (!isFinite(v) || v < 0 || v > 50) {
      toast("적립률은 0 ~ 50 사이로 입력해 주세요.", "warn");
      if (input) input.focus();
      return;
    }
    var btn = $("pointRateSave");
    setBusy(btn, true, "저장 중…");
    s.setPointRate(v)
      .then(function (rate) {
        setBusy(btn, false);
        renderSettings();
        toast("기본 적립률을 " + rate + "% 로 저장했습니다.", "ok");
      })
      .catch(function (err) {
        setBusy(btn, false);
        toast((err && err.message) || "적립률을 저장하지 못했습니다.", "warn");
      });
  }

  function saveCardPointRate() {
    var s = window.APOStore;
    if (!s || !s.setCardPointRate) return;
    var input = $("cardPointRateInput");
    var v = Number(input ? input.value : NaN);
    if (!isFinite(v) || v < 0 || v > 50) {
      toast("적립률은 0 ~ 50 사이로 입력해 주세요.", "warn");
      if (input) input.focus();
      return;
    }
    var btn = $("cardPointRateSave");
    setBusy(btn, true, "저장 중…");
    s.setCardPointRate(v)
      .then(function (rate) {
        setBusy(btn, false);
        renderSettings();
        toast("카드결제 기본 적립률을 " + rate + "% 로 저장했습니다.", "ok");
      })
      .catch(function (err) {
        setBusy(btn, false);
        renderSettings();
        toast((err && err.message) || "카드결제 적립률을 저장하지 못했습니다.", "warn");
      });
  }

  function saveCardGradeRates() {
    var s = window.APOStore;
    if (!s || !s.setCardGradeRates) return;
    var rates = {};
    var inputs = document.querySelectorAll("[data-grade-input]");
    for (var i = 0; i < inputs.length; i++) {
      var key = inputs[i].getAttribute("data-grade-input");
      var raw = String(inputs[i].value == null ? "" : inputs[i].value).trim();
      var v = Number(raw);
      if (raw === "" || !isFinite(v) || v < 0 || v > 50) {
        toast(gradeText(key) + " 적립률을 0 ~ 50 사이로 입력해 주세요.", "warn");
        inputs[i].focus();
        return;
      }
      rates[key] = v;
    }

    var thReady = !!(s.thresholdsReady && s.thresholdsReady());
    var thresholds = {};
    var thInputs = document.querySelectorAll("[data-grade-threshold]");
    for (var j = 0; j < thInputs.length; j++) {
      var tKey = thInputs[j].getAttribute("data-grade-threshold");
      var tRaw = String(thInputs[j].value == null ? "" : thInputs[j].value).replace(/[^0-9]/g, "");
      var t = tRaw === "" ? 0 : Number(tRaw);
      if (!isFinite(t) || t < 0 || t > 1000000000) {
        toast(gradeText(tKey) + " 자동등업 기준 금액을 확인해 주세요.", "warn");
        thInputs[j].focus();
        return;
      }
      thresholds[tKey] = t;
    }

    var btn = $("cardGradeSave");
    setBusy(btn, true, "저장 중…");
    var task = (s.setGradeSettings && thReady)
      ? s.setGradeSettings(rates, thresholds)
      : s.setCardGradeRates(rates);
    task
      .then(function (out) {
        setBusy(btn, false);
        renderSettings();
        refreshManageAll();
        var line = GRADES.map(function (g) { return g.label + " " + rates[g.key] + "%"; }).join(" · ");
        var extra = "";
        if (out && out.thresholds) {
          var pairs = GRADES.filter(function (g) { return g.key !== "bronze" && Number(out.thresholds[g.key]) > 0; })
            .map(function (g) { return g.label + " " + won(out.thresholds[g.key]) + " 이상"; });
          extra = " / 자동등업 " + (pairs.length ? pairs.join(" · ") : "설정 안 함");
        }
        toast("등급별 적립률을 저장했습니다. (" + line + ")" + extra, "ok");
      })
      .catch(function (err) {
        setBusy(btn, false);
        renderSettings();
        toast((err && err.message) || "등급별 적립률을 저장하지 못했습니다.", "warn");
      });
  }

  function saveShippingSettings() {
    var s = window.APOStore;
    if (!s || !s.setShippingSettings) return;
    var feeInput = $("shipFeeInput");
    var thInput = $("freeShipInput");
    var feeRaw = String(feeInput ? feeInput.value : "").replace(/[^0-9]/g, "");
    var thRaw = String(thInput ? thInput.value : "").replace(/[^0-9]/g, "");
    var fee = feeRaw === "" ? NaN : Number(feeRaw);
    var th = thRaw === "" ? NaN : Number(thRaw);
    if (!isFinite(fee) || fee < 0 || fee > 1000000) {
      toast("기본 택배비는 0 ~ 1,000,000원 사이로 입력해 주세요.", "warn");
      if (feeInput) feeInput.focus();
      return;
    }
    if (!isFinite(th) || th < 0 || th > 100000000) {
      toast("무료배송 기준 금액을 다시 확인해 주세요.", "warn");
      if (thInput) thInput.focus();
      return;
    }
    if (th > 0 && th <= fee) {
      if (!window.confirm("무료배송 기준(" + won(th) + ")이 기본 택배비(" + won(fee) + ")보다 크지 않습니다.\n그대로 저장할까요?")) return;
    }

    var btn = $("shipSaveBtn");
    setBusy(btn, true, "저장 중…");
    s.setShippingSettings(fee, th)
      .then(function (out) {
        setBusy(btn, false);
        renderSettings();
        toast("배송비 설정을 저장했습니다. (기본 " + won(out.fee) + " · " + won(out.threshold) + " 이상 무료)", "ok");
      })
      .catch(function (err) {
        setBusy(btn, false);
        renderSettings();
        var msg = (err && err.code === "NEED_UPGRADE")
          ? "배송비 설정은 SQL 패치(supabase-patch-shipping-1~4.sql)를 실행한 뒤에 저장할 수 있습니다."
          : ((err && err.message) || "배송비 설정을 저장하지 못했습니다.");
        toast(msg, "warn");
      });
  }

  function toggleRequireLogin() {
    var s = window.APOStore;
    if (!s) return;
    /* 스위치 ON = 비로그인(게스트) 주문 허용 → DB require_login_to_order = false */
    var guestAllowed = !s.requireLogin();
    var nextGuestAllowed = !guestAllowed;
    var ask = nextGuestAllowed
      ? "비로그인(게스트) 주문을 켤까요?\n로그인 없이도 주문이 접수됩니다."
      : "비로그인(게스트) 주문을 끌까요?\n앞으로 로그인한 회원만 주문할 수 있습니다.";
    if (!window.confirm(ask)) return;

    var sw = $("requireLoginSwitch");
    if (sw) sw.disabled = true;
    s.setRequireLogin(!nextGuestAllowed)
      .then(function (val) {
        renderSettings();
        toast(val === false
          ? "비로그인(게스트) 주문을 켰습니다."
          : "비로그인(게스트) 주문을 껐습니다. (회원만 주문 가능)", "ok");
      })
      .catch(function (err) {
        renderSettings();
        toast((err && err.message) || "설정을 바꾸지 못했습니다.", "warn");
      });
  }

  var memberBusy = false;

  /* ── 회원별 적립금 내역 (적립 · 사용 · 환불 · 관리자 조정) ── */
  var POINT_KIND = {
    earn: { label: "적립", cls: "earn" },
    use: { label: "사용", cls: "use" },
    refund: { label: "환불", cls: "refund" },
    admin: { label: "관리자 조정", cls: "admin" },
    shipping_refund: { label: "배송비 환급", cls: "refund" },
    oripa_miss: { label: "오리파 꽝 보상", cls: "earn" },
    oripa_bonus: { label: "오리파 선착순 보너스", cls: "earn" },
    signup: { label: "가입 축하", cls: "earn" },
  };

  function pointHistoryRow(t) {
    var k = POINT_KIND[t.kind] || { label: t.kind || "기타", cls: "" };
    var amt = Number(t.amount) || 0;
    var meta = [t.order_no ? esc(t.order_no) : "", t.note ? esc(t.note) : ""]
      .filter(Boolean).join(" · ");
    return (
      '<li class="phist__row">' +
      '<span class="phist__when">' + esc(t.created_at ? stamp(t.created_at) : "-") + "</span>" +
      '<span class="phist__kind phist__kind--' + esc(k.cls) + '">' + esc(k.label) + "</span>" +
      '<b class="phist__amt' + (amt > 0 ? " is-plus" : (amt !== 0 ? " is-minus" : "")) + '">' +
      (amt > 0 ? "+" : "") + esc(pts(amt)) + "</b>" +
      '<span class="phist__meta">' + (meta || "-") + "</span>" +
      "</li>"
    );
  }

  function loadMemberHistory(row) {
    var s = window.APOStore;
    var box = row.querySelector("[data-pt-hist]");
    if (!box) return;
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    /* 주문내역이 열려 있으면 접어 둡니다 (한 번에 하나만) */
    var ordBox = row.querySelector("[data-order-hist-box]");
    if (ordBox && !ordBox.hidden) {
      ordBox.hidden = true;
      var ordBtn = row.querySelector("[data-order-hist]");
      if (ordBtn) ordBtn.setAttribute("aria-expanded", "false");
    }
    if (!s || !s.getMemberPointHistory) {
      box.innerHTML = '<p class="phist__note">DB 패치 필요 — supabase-patch-point-history.sql 을 실행한 뒤 다시 눌러 주세요.</p>';
      return;
    }
    if (s.isDemo && s.isDemo()) {
      box.innerHTML = '<p class="phist__note">DB 연동 후에 볼 수 있습니다.</p>';
      return;
    }
    box.innerHTML = '<p class="phist__note">내역을 불러오는 중…</p>';
    s.getMemberPointHistory(row.getAttribute("data-user"))
      .then(function (list) {
        if (!list || !list.length) {
          box.innerHTML = '<p class="phist__note">아직 적립금 내역이 없습니다.</p>';
          return;
        }
        box.innerHTML = '<ul class="phist">' + list.map(pointHistoryRow).join("") + "</ul>";
      })
      .catch(function (err) {
        box.innerHTML = '<p class="phist__note">' +
          (err && err.code === "NEED_UPGRADE"
            ? "DB 패치 필요 — supabase-patch-point-history.sql 을 실행한 뒤 다시 눌러 주세요."
            : esc((err && err.message) || "내역을 불러오지 못했습니다.")) + "</p>";
      });
  }

  /* ── 회원별 주문내역 (회원 카드 '총 결제' 클릭) ─────────────────
     · 로그인 주문만 — 비회원 주문은 전화번호가 같아도 섞지 않습니다. (2026-12-15 지시)
     · 맨 위 합계는 '총 결제'와 같은 기준(입금완료·개봉완료·배송준비중·배송완료)이고,
       그 아래로 전체 주문을 최신순으로 보여 줍니다. (취소·입금대기는 흐리게) */
  var MEMBER_PAID_STATUS = { paid: 1, opened: 1, preparing: 1, shipped: 1 };

  function memberOrderShip(o) {
    return o && (o.status === "preparing" || o.status === "shipped");
  }

  function memberOrderRow(o) {
    var st = STATUS[o.status] || STATUS.pending_payment;
    var items = (o.items || []).map(function (it) {
      return '<span class="morders__item">' + esc(it.product_name) + seatTagOf(it) +
        ' <em>×' + (Number(it.qty) || 0) + "</em></span>";
    }).join("");
    var used = Number(o.used_points) || 0;
    /* 당첨 상품 메모(주문관리 [배송준비중]에서 적은 것) · 택배사/송장 — 포장할 때 바로 보이게 */
    var note = String(o.prize_note == null ? "" : o.prize_note).trim();
    var isWin = o.oripa_result === "win";
    var track = [String(o.shipping_company || "").trim(), String(o.tracking_no || "").trim()]
      .filter(Boolean).join(" · ");
    var earned = Number(o.earned_points) || 0;
    var bonus = Number(o.bonus_points) || 0;
    return (
      '<li class="morders__row" data-status="' + esc(st.cls) + '"' +
      (memberOrderShip(o) ? ' data-ship="1"' : "") + ">" +
      '<div class="morders__head">' +
      '<span class="morders__no">' + esc(o.order_no) + "</span>" +
      statusPill(o.status) +
      (isWin ? '<span class="morders__win" title="오리파 당첨 주문">🏆 당첨</span>' : "") +
      (o.admin_hidden === true ? '<span class="aorder__flag" title="사장님 목록에서 숨긴 주문">숨김</span>' : "") +
      '<span class="morders__time">' + esc(stamp(o.created_at)) + "</span>" +
      "</div>" +
      '<div class="morders__items">' +
      (items || '<span class="morders__item">상품 정보 없음</span>') + "</div>" +
      (note
        ? '<p class="morders__prize"><span class="morders__prize-key">🏷️ 당첨 상품</span>' +
          '<b class="morders__prize-val">' + esc(note) + "</b></p>"
        : "") +
      (track ? '<p class="morders__track">🚚 ' + esc(track) + "</p>" : "") +
      '<div class="morders__foot">' +
      '<span class="morders__amt">' + (o.payment_method === "card" ? "카드결제" : "입금") +
      " <b>" + won(o.total_amount) + "</b></span>" +
      (used > 0 ? '<span>적립금 사용 <b>-' + pts(used) + "</b></span>" : "") +
      (earned > 0
        ? "<span>" + (o.points_awarded ? "적립 완료" : "적립 예정") + " <b>+" + pts(earned) + "</b></span>"
        : "") +
      (bonus > 0 ? '<span>선착순 보너스 <b>+' + pts(bonus) + "</b></span>" : "") +
      "</div>" +
      "</li>"
    );
  }

  function memberOrdersHtml(list) {
    if (!list || !list.length) {
      return '<p class="phist__note">로그인 주문 내역이 없어요.</p>';
    }
    var paidSum = 0;
    var paidN = 0;
    var shipN = 0;
    list.forEach(function (o) {
      if (MEMBER_PAID_STATUS[o.status]) { paidSum += Number(o.total_amount) || 0; paidN++; }
      if (memberOrderShip(o)) shipN++;
    });
    return (
      '<div class="morders__sum">' +
      '<span>주문 <b>' + list.length + "건</b></span>" +
      '<span>총 결제 <b>' + won(paidSum) + "</b></span>" +
      (list.length > paidN
        ? '<span class="morders__sum-mute">취소·입금대기 ' + (list.length - paidN) + "건 제외</span>"
        : "") +
      "</div>" +
      /* 주문내역 안 보기 전환 — 서버 다시 조회 없이 이 카드 목록만 바꿉니다 */
      '<div class="morders__tabs" role="group" aria-label="주문내역 보기">' +
      '<button class="morders__tab is-on" type="button" data-morders-tab="all" aria-pressed="true">전체 <b>' +
      list.length + "</b></button>" +
      '<button class="morders__tab" type="button" data-morders-tab="ship" aria-pressed="false">📦 배송목록 <b>' +
      shipN + "</b></button>" +
      "</div>" +
      '<ul class="morders">' + list.map(memberOrderRow).join("") + "</ul>" +
      '<p class="morders__shipempty" data-morders-empty hidden>배송준비중·배송완료 주문이 없어요.</p>' +
      '<p class="morders__hint">로그인 주문만 표시</p>'
    );
  }

  /* [전체] ↔ [📦 배송목록(배송준비중·배송완료)] — 그 회원 카드 안에서만 즉시 전환 */
  function switchMemberOrders(row, btn) {
    var box = row && row.querySelector("[data-order-hist-box]");
    if (!box || !btn) return;
    var mode = btn.getAttribute("data-morders-tab") === "ship" ? "ship" : "all";
    Array.prototype.forEach.call(box.querySelectorAll("[data-morders-tab]"), function (t) {
      var on = t === btn;
      t.classList.toggle("is-on", on);
      t.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var shown = 0;
    Array.prototype.forEach.call(box.querySelectorAll(".morders__row"), function (li) {
      var hide = mode === "ship" && li.getAttribute("data-ship") !== "1";
      li.hidden = hide;
      if (!hide) shown++;
    });
    var empty = box.querySelector("[data-morders-empty]");
    if (empty) empty.hidden = !(mode === "ship" && shown === 0);
    box.setAttribute("data-morders-view", mode);
  }

  /* 이미 받아 둔 주문 목록에서 이 회원 것만 (RPC 패치 전·DB 지연 대비) */
  function memberOrdersFromLoaded(userId) {
    return orders.filter(function (o) { return o.user_id === userId; })
      .sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
  }

  function loadMemberOrders(row) {
    var s = window.APOStore;
    var box = row.querySelector("[data-order-hist-box]");
    var btn = row.querySelector("[data-order-hist]");
    if (!box) return;
    var userId = row.getAttribute("data-user");

    /* 다시 누르면 접기 */
    if (!box.hidden) {
      box.hidden = true;
      if (btn) btn.setAttribute("aria-expanded", "false");
      return;
    }
    box.hidden = false;
    if (btn) btn.setAttribute("aria-expanded", "true");

    /* 같은 카드에서 적립금 내역·적립금 조정이 열려 있으면 접어 둡니다 */
    var pt = row.querySelector("[data-pt-hist]");
    if (pt && !pt.hidden) pt.hidden = true;
    var pedit = row.querySelector(".memprow__ptedit");
    if (pedit && !pedit.hidden) pedit.hidden = true;

    if (!s || (s.isDemo && s.isDemo())) {
      box.innerHTML = '<p class="phist__note">DB 연동 후에 볼 수 있습니다.</p>';
      return;
    }
    box.innerHTML = '<p class="phist__note">주문내역을 불러오는 중…</p>';

    var shown = false;
    var done = function (list) {
      shown = true;
      var host = box.isConnected ? box
        : document.querySelector('#manageList .memprow[data-user="' + userId + '"] [data-order-hist-box]');
      if (host) host.innerHTML = memberOrdersHtml(list || []);
    };
    var useLoaded = function () {
      if (orderLoadedAt) return Promise.resolve(memberOrdersFromLoaded(userId));
      return loadOrders().then(function () { return memberOrdersFromLoaded(userId); });
    };
    var failed = function (err) {
      if (shown) return;
      box.innerHTML = '<p class="phist__note">' +
        esc((err && err.message) || "주문내역을 불러오지 못했습니다.") + "</p>";
    };

    if (!s.listMemberOrders) {
      useLoaded().then(done, failed);
      return;
    }
    s.listMemberOrders(userId)
      .then(done)
      .catch(function (err) {
        /* DB 패치 전(함수 없음)이면 이미 받아 둔 주문 목록으로 대신 */
        if (err && err.code === "NEED_UPGRADE") { useLoaded().then(done, failed); return; }
        failed(err);
      });
  }

  function applyMemberPoints(row) {
    var s = window.APOStore;
    if (!s || !s.adjustPoints || memberBusy) return;
    var userId = row.getAttribute("data-user");
    var name = row.getAttribute("data-name") || "회원";
    var amountEl = row.querySelector("[data-pt-amount]");
    var memoEl = row.querySelector("[data-pt-memo]");
    var amount = Math.trunc(Number(String(amountEl ? amountEl.value : "").replace(/[^0-9-]/g, "")) || 0);
    if (!amount) {
      toast("지급(+) 또는 차감(-)할 적립금을 입력해 주세요.", "warn");
      if (amountEl) amountEl.focus();
      return;
    }

    var label = amount > 0 ? pts(amount) + " 지급" : pts(-amount) + " 차감";
    if (!window.confirm("[" + name + "] 님에게 " + label + "할까요?")) return;

    var btn = row.querySelector("[data-pt-apply]");
    memberBusy = true;
    setBusy(btn, true, "적용 중…");
    s.adjustPoints(userId, amount, memoEl ? memoEl.value : "")
      .then(function (res) {
        memberBusy = false;
        setBusy(btn, false);
        var bal = row.querySelector("[data-balance]");
        if (bal) bal.textContent = pts(res.balance);
        if (amountEl) amountEl.value = "";
        if (memoEl) memoEl.value = "";
        /* 다음에 열 때도 새 잔액으로 바로 보이도록 캐시도 맞춰 둡니다. */
        var patchBal = function (arr) {
          for (var i = 0; i < (arr || []).length; i++) {
            if (arr[i].user_id === userId) arr[i].balance = res.balance;
          }
        };
        patchBal(manageMembers);
        patchBal(manageAllMembers);
        writeManageCache();
        toast(name + " 님 " + label + " 완료 · 보유 " + pts(res.balance), "ok");
      })
      .catch(function (err) {
        memberBusy = false;
        setBusy(btn, false);
        toast((err && err.message) || "적립금을 적용하지 못했습니다.", "warn");
      });
  }

  /* ── 회원 관리 (차단 번호 · 차단 카카오 · 번호 변경 · 계정 삭제) ── */
  var manageQuery = "";
  var manageBusy = false;
  var manageMembers = [];
  /* 검색어 없이 받아 둔 전체 목록 — 실시간 검색에서 글자를 칠 때 즉시 걸러 보여 주는 바탕 */
  var manageAllMembers = [];
  /* manageMembers 가 어느 검색어의 서버 응답인지 (null = 아직 없음) */
  var manageServerQuery = null;
  var blockedPhones = [];
  var blockedKakao = [];
  var MANAGE_SEARCH_DEBOUNCE = 120;
  var manageSearchTimer = 0;
  var manageSearchSeq = 0;
  var manageSearchComposing = false;

  function isBlockedPhone(d) {
    var n = digits(d);
    if (!n) return false;
    for (var i = 0; i < blockedPhones.length; i++) {
      if (digits(blockedPhones[i].phone_digits) === n) return true;
    }
    return false;
  }

  function blockRowHtml(phone, reason, when) {
    return (
      '<li class="blockrow" data-phone="' + esc(digits(phone)) + '">' +
      '<div class="blockrow__main">' +
      '<b>' + esc(phoneText(phone)) + "</b>" +
      (reason ? "<span>" + esc(reason) + "</span>" : "") +
      "</div>" +
      (when ? '<span class="blockrow__when">' + esc(stamp(when)) + "</span>" : "") +
      '<button class="btn btn--ghost btn--xs" type="button" data-unblock-phone>차단 해제</button>' +
      "</li>"
    );
  }

  function kakaoRowHtml(k) {
    var sub = [k.label ? esc(k.label) : "", k.reason ? esc(k.reason) : ""]
      .filter(Boolean).join(" · ");
    return (
      '<li class="blockrow" data-kakao="' + esc(k.kakao_id) + '">' +
      '<div class="blockrow__main">' +
      '<b>카카오 계정</b>' +
      (sub ? "<span>" + sub + "</span>" : "") +
      '<span class="blockrow__id">ID ' + esc(k.kakao_id) + "</span>" +
      "</div>" +
      (k.created_at ? '<span class="blockrow__when">' + esc(stamp(k.created_at)) + "</span>" : "") +
      '<button class="btn btn--ghost btn--xs" type="button" data-unblock-kakao>차단 해제</button>' +
      "</li>"
    );
  }

  function renderBlockedPhones() {
    var host = $("blockList");
    var empty = $("blockEmpty");
    if (!host) return;
    if (!blockedPhones.length) {
      host.innerHTML = "";
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    host.innerHTML = blockedPhones.map(function (b) {
      return blockRowHtml(b.phone_digits, b.reason, b.created_at);
    }).join("");
  }

  function renderBlockedKakao() {
    var host = $("kakaoList");
    var empty = $("kakaoEmpty");
    if (!host) return;
    if (!blockedKakao.length) {
      host.innerHTML = "";
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    host.innerHTML = blockedKakao.map(kakaoRowHtml).join("");
  }

  function blockHint(msg) {
    var el = $("blockHint");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function loadBlockedPhones() {
    var s = window.APOStore;
    if (!s || !s.listBlockedPhones) return Promise.resolve(blockedPhones);
    if (s.isDemo()) {
      blockedPhones = [];
      renderBlockedPhones();
      return Promise.resolve(blockedPhones);
    }
    return s.listBlockedPhones()
      .then(function (list) {
        blockedPhones = list || [];
        blockHint("");
        renderBlockedPhones();
        return blockedPhones;
      })
      .catch(function (err) {
        blockedPhones = [];
        renderBlockedPhones();
        blockHint(err && err.code === "NEED_UPGRADE"
          ? "차단 기능은 DB 패치(supabase-patch-block-member.sql · -2.sql)를 실행한 뒤에 쓸 수 있습니다."
          : ((err && err.message) || "차단 목록을 불러오지 못했습니다."));
        return blockedPhones;
      });
  }

  function loadBlockedKakao() {
    var s = window.APOStore;
    if (!s || !s.listBlockedKakao) return Promise.resolve(blockedKakao);
    if (s.isDemo()) {
      blockedKakao = [];
      renderBlockedKakao();
      return Promise.resolve(blockedKakao);
    }
    return s.listBlockedKakao()
      .then(function (list) {
        blockedKakao = list || [];
        renderBlockedKakao();
        return blockedKakao;
      })
      .catch(function () {
        blockedKakao = [];
        renderBlockedKakao();
        return blockedKakao;
      });
  }

  function manageRow(m) {
    var s = window.APOStore || {};
    var d = digits(m.phone);
    var blocked = isBlockedPhone(d);
    var grade = String(m.member_grade || "");
    var gradeReady = !!(s.gradeReady && s.gradeReady());
    var indiv = m.card_point_rate != null && isFinite(Number(m.card_point_rate));
    var fallbackRate = s.memberCardRate ? s.memberCardRate({ card_point_rate: null, member_grade: grade }) : 1;
    /* 카드 정보줄 — 1줄: 닉네임 · 아이디(라벨 없이 값만), 2줄: 번호, 3줄: 가입시간.
       좁은 화면에서 '가입'만 다음 줄로 어색하게 떨어지지 않도록 번호와 가입시간을 각각 다른 줄로 나눕니다. */
    var ids = [
      m.nickname ? m.nickname : "",
      m.username ? memberIdLabel(m) : "",
    ].filter(Boolean).join(" · ");
    var subLines = [
      d ? phoneText(d) : "번호 없음",
      m.joined_at ? stamp(m.joined_at) + " 가입" : "",
    ].filter(Boolean);

    return (
      '<article class="memprow" data-user="' + esc(m.user_id) + '" data-name="' +
      esc(m.name || m.username || "회원") + '" data-name-real="' + esc(m.name || "") +
      '" data-nickname="' + esc(m.nickname || "") + '" data-username="' + esc(m.username || "") +
      '" data-phone="' + esc(d) + '" data-grade="' +
      esc(grade) + '" data-card-rate="' + esc(indiv ? String(m.card_point_rate) : "") + '">' +
      '<div class="memprow__top">' +
      '<div class="memprow__who"><b>' + esc(m.name || m.username || "회원") + "</b>" +
      (ids ? '<span class="memprow__ids">' + esc(ids) + "</span>" : "") +
      subLines.map(function (line) { return '<span class="memprow__sub">' + esc(line) + "</span>"; }).join("") + "</div>" +
      '<button class="memprow__spent" type="button" data-order-hist aria-expanded="false"' +
      ' title="누르면 이 회원의 주문내역을 봅니다">' +
      '<span>총 결제</span><b data-spent>' + won(m.total_spent) + "</b>" +
      '<i class="memprow__spent-arrow" aria-hidden="true">▾</i></button>' +
      (gradeReady && grade ? gradeBadge(grade) : "") +
      (blocked ? '<span class="tag tag--danger">차단된 번호</span>' : "") +
      "</div>" +
      /* ── 보유 적립금 (회원등급 바로 위) ── */
      '<div class="memprow__points">' +
      '<div class="memprow__pick"><span class="memprow__label">보유 적립금</span>' +
      '<b class="memprow__points-val" data-balance>' + pts(m.balance) + "</b></div>" +
      '<div class="memprow__points-actions">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-point-toggle>적립금 조정</button>' +
      '<button class="btn btn--ghost btn--xs" type="button" data-point-history>내역 보기</button>' +
      "</div>" +
      "</div>" +
      '<div class="memprow__ptedit" hidden>' +
      '<div class="memprow__fields">' +
      '<label class="pf"><span>지급(+) / 차감(-) P</span>' +
      '<input type="text" inputmode="numeric" autocomplete="off" data-comma data-pt-amount placeholder="예: 1,000 / -500" /></label>' +
      '<label class="pf pf--wide"><span>사유</span>' +
      '<input type="text" maxlength="60" data-pt-memo placeholder="예: 이벤트 적립" /></label>' +
      "</div>" +
      '<div class="memprow__actions">' +
      '<button class="btn btn--gold btn--sm" type="button" data-pt-apply>적용</button>' +
      '<button class="btn btn--text btn--xs" type="button" data-point-toggle>닫기</button>' +
      "</div>" +
      "</div>" +
      '<div class="memprow__hist" data-pt-hist hidden></div>' +
      '<div class="memprow__hist memprow__orders" data-order-hist-box hidden></div>' +
      '<div class="memprow__grade">' +
      '<div class="memprow__pick"><span class="memprow__label">회원등급</span>' +
      '<select data-grade-select aria-label="회원등급"' + (gradeReady ? "" : " disabled") + ">" +
      gradeOptions(gradeReady ? grade : "bronze") + "</select></div>" +
      '<button class="btn btn--ghost btn--sm" type="button" data-grade-save' +
      (gradeReady ? "" : " disabled") + ">변경</button>" +
      "</div>" +
      '<div class="memprow__cardrate">' +
      '<div class="memprow__pick"><span class="memprow__label">카드결제 개별 적립률(%)' +
      (indiv ? ' <em class="memprow__tag">개별 적용</em>' : "") + "</span>" +
      '<span class="rate-edit">' +
      '<input type="number" inputmode="decimal" min="0" max="50" step="0.1" data-card-rate value="' +
      (indiv ? esc(String(m.card_point_rate)) : "") + '" placeholder="자동" aria-label="카드결제 개별 적립률(%)"' +
      (gradeReady ? "" : " disabled") + " />" +
      '<span class="rate-edit__unit">%</span>' +
      '<button class="btn btn--gold btn--sm" type="button" data-card-rate-save' +
      (gradeReady ? "" : " disabled") + ">저장</button>" +
      "</span></div>" +
      '<span class="memprow__rate-hint">' +
      (gradeReady ? "비우면 " + fallbackRate + "% 적용" : "SQL 패치 후 쓸 수 있습니다") +
      "</span>" +
      "</div>" +
      '<div class="memprow__manage">' +
      '<button class="btn btn--ghost btn--xs" type="button" data-member-edit>회원 수정</button>' +
      '<button class="btn btn--ghost btn--xs" type="button" data-phone-block>' +
      (blocked ? "차단됨 · 해제" : "번호 차단") + "</button>" +
      '<button class="btn btn--danger btn--xs" type="button" data-member-delete>계정 삭제</button>' +
      "</div>" +
      '<div class="memprow__edit" hidden>' +
      '<div class="memprow__fields">' +
      '<label class="pf"><span>이름</span>' +
      '<input type="text" data-edit-name maxlength="30" autocomplete="off" value="' +
      esc(m.name || "") + '" placeholder="이름" /></label>' +
      '<label class="pf"><span>닉네임</span>' +
      '<input type="text" data-edit-nickname maxlength="12" autocomplete="off" value="' +
      esc(m.nickname || "") + '" placeholder="닉네임" /></label>' +
      '<label class="pf"><span>아이디</span>' +
      '<input type="text" data-edit-username maxlength="20" autocomplete="off" autocapitalize="off" spellcheck="false" value="' +
      esc(m.username || "") + '" placeholder="아이디" /></label>' +
      '<label class="pf"><span>휴대폰 번호</span>' +
      '<input type="tel" inputmode="numeric" maxlength="13" data-edit-phone value="' +
      esc(phoneText(d)) + '" placeholder="010-0000-0000" /></label>' +
      '<label class="pf"><span>회원등급</span>' +
      '<select data-edit-grade' + (gradeReady ? "" : " disabled") + ">" +
      gradeOptions(gradeReady ? grade : "bronze") + "</select></label>" +
      "</div>" +
      '<p class="memprow__edit-hint" data-edit-hint>' +
      MEMBER_EDIT_HINT +
      "</p>" +
      '<div class="memprow__actions">' +
      '<button class="btn btn--gold btn--sm" type="button" data-member-save>저장</button>' +
      '<button class="btn btn--text btn--xs" type="button" data-member-edit>닫기</button>' +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  /* ── 회원 관리 목록 ──────────────────────────────────────
     · 회원 목록 · 차단 번호 · 차단 카카오를 한꺼번에(병렬) 부릅니다.
       (예전에는 차단 목록 두 개를 다 받은 뒤에야 회원 목록을 불렀습니다.)
     · sessionStorage 에 마지막 목록을 남겨, 다시 열면 기다림 없이 먼저 그립니다. */
  var MANAGE_CACHE_KEY = "apo.admin.manage.v2";
  var manageLoadedAt = 0;
  var managePrefetching = false;

  function readManageCache() {
    try {
      var raw = window.sessionStorage.getItem(MANAGE_CACHE_KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (!v || !Array.isArray(v.members)) return null;
      return v;
    } catch (e) { return null; }
  }

  function writeManageCache() {
    if (manageQuery) return;
    try {
      window.sessionStorage.setItem(MANAGE_CACHE_KEY, JSON.stringify({
        members: manageMembers,
        phones: blockedPhones,
        kakao: blockedKakao,
        at: Date.now(),
      }));
    } catch (e) { /* 저장 공간이 없으면 캐시 없이 진행 */ }
  }

  function clearManageCache() {
    try { window.sessionStorage.removeItem(MANAGE_CACHE_KEY); } catch (e) { /* 무시 */ }
  }

  function renderManage(list) {
    var host = $("manageList");
    var empty = $("manageEmpty");
    if (!host) return;
    if (!list || !list.length) {
      host.innerHTML = "";
      if (empty) {
        empty.textContent = manageQuery
          ? "‘" + manageQuery + "’ 와 맞는 회원이 없습니다."
          : "아직 가입한 회원이 없습니다.";
        empty.hidden = false;
      }
      return;
    }
    if (empty) empty.hidden = true;
    host.innerHTML = list.map(manageRow).join("");
  }

  /* ── 회원 관리 실시간 검색 ──────────────────────────────────
     · 글자를 치는 즉시 이미 받아 둔 회원 목록(manageAllMembers)에서 걸러 보여 줍니다.
     · 입력이 120ms 멈추면 서버(admin_list_member_points)에 같은 검색어로 다시 물어
       이메일 일치·200명 밖 회원까지 정확히 맞춥니다.
     · 늦게 도착한 옛 응답은 순번(manageSearchSeq)으로 버리고,
       목록(#manageList)만 다시 그려 검색 입력창의 포커스·커서·모바일 키보드를 유지합니다. */

  function manageSearchValue() {
    var el = $("manageSearch");
    return el ? String(el.value || "").trim() : "";
  }

  /* 서버(admin_list_member_points)와 같은 규칙으로 한 회원이 검색어 q 에 맞는지 */
  function manageMemberMatches(m, q) {
    var t = String(q || "").trim().toLowerCase();
    if (!t) return true;
    var name = String((m && m.name) || "").trim();
    var nick = String((m && m.nickname) || "").trim();
    var user = String((m && m.username) || "").trim();
    var phone = digits((m && m.phone) || "");
    var dq = digits(t);
    var hit = name.toLowerCase().indexOf(t) >= 0 ||
      nick.toLowerCase().indexOf(t) >= 0 ||
      user.toLowerCase().indexOf(t) >= 0 ||
      (dq.length >= 3 && phone.indexOf(dq) >= 0);
    if (!hit) return false;
    /* 검색어가 있으면 이름·닉네임·아이디·번호가 모두 빈 계정은 서버와 같이 숨깁니다. */
    return !!(name || nick || user || phone);
  }

  function filterManageList(list, q) {
    var out = [];
    (list || []).forEach(function (m) {
      if (manageMemberMatches(m, q)) out.push(m);
    });
    return out;
  }

  /* 즉시 필터의 바탕 — 전체 목록 + 지금 서버가 돌려준 목록(중복 제거) */
  function manageFilterPool() {
    if (!manageAllMembers.length) {
      var cached = readManageCache();
      if (cached && cached.members && cached.members.length) manageAllMembers = cached.members;
    }
    var seen = {};
    var out = [];
    var add = function (arr) {
      (arr || []).forEach(function (m) {
        if (!m || !m.user_id || seen[m.user_id]) return;
        seen[m.user_id] = 1;
        out.push(m);
      });
    };
    add(manageAllMembers);
    add(manageMembers);
    return out;
  }

  /* 서버 목록을 받으면 전체 목록(manageAllMembers)의 같은 회원 값을 최신으로 맞춥니다. */
  function mergeManageAll(list) {
    if (!manageAllMembers.length || !list || !list.length) return;
    var byId = {};
    list.forEach(function (m) { if (m && m.user_id) byId[m.user_id] = m; });
    manageAllMembers.forEach(function (m, i) {
      if (m && byId[m.user_id]) manageAllMembers[i] = byId[m.user_id];
    });
  }

  /* 지금 검색어(q)에 맞는 목록을 화면에 그립니다.
     검색은 펼쳐 둔 결제내역·적립금 조정·내역 보기 패널을 닫고 새로 그립니다(목록을 다시 그리면 펼침은 닫힘). */
  function paintManageSearch(q) {
    if (q === manageServerQuery) { renderManage(manageMembers); return; }
    if (!q && manageAllMembers.length) { renderManage(filterManageList(manageAllMembers, "")); return; }
    renderManage(filterManageList(manageFilterPool(), q));
  }

  /* 서버에 q 로 회원 검색 — 응답이 오면 목록을 갱신합니다. */
  function searchManageRemote(q) {
    var s = window.APOStore;
    if (manageSearchTimer) { clearTimeout(manageSearchTimer); manageSearchTimer = 0; }
    var seq = ++manageSearchSeq;
    if (!s || !s.listMemberPoints) return Promise.resolve([]);
    if (s.isDemo()) return Promise.resolve(manageMembers || []);
    return s.listMemberPoints(q).then(function (list) {
      list = list || [];
      if (seq !== manageSearchSeq) return list;           /* 더 새로운 검색이 이미 나감 */
      if (manageSearchValue() !== q) return list;         /* 그 사이 입력이 바뀜 */
      manageMembers = list;
      manageServerQuery = q;
      if (!q) {
        manageAllMembers = list;
        manageLoadedAt = Date.now();
        writeManageCache();
      } else {
        mergeManageAll(list);
      }
      setManageLoading(false);
      renderManage(manageMembers);
      return list;
    }).catch(function () {
      if (seq !== manageSearchSeq) return [];
      setManageLoading(false);
      /* 실시간 검색의 일시 오류 — 이미 걸러 둔 목록을 그대로 둡니다. */
      return [];
    });
  }

  /* 입력이 120ms 멈추면 서버 검색 — 이미 같은 검색어의 서버 결과가 있으면 다시 묻지 않습니다. */
  function queueManageSearchRemote(q) {
    if (manageSearchTimer) { clearTimeout(manageSearchTimer); manageSearchTimer = 0; }
    if (q === manageServerQuery) return;
    manageSearchTimer = setTimeout(function () {
      manageSearchTimer = 0;
      if (manageSearchValue() !== q || manageQuery !== q) return;
      searchManageRemote(q);
    }, MANAGE_SEARCH_DEBOUNCE);
  }

  /* 글자 입력·지우기(x) — 즉시 거르고, 잠깐 멈추면 서버에서 정확히 다시 맞춥니다. */
  function onManageSearchInput(e) {
    var q = manageSearchValue();
    manageQuery = q;
    paintManageSearch(q);
    if (manageSearchTimer) { clearTimeout(manageSearchTimer); manageSearchTimer = 0; }
    /* 한글 조합 중에는 즉시 필터만 — 조합이 끝나면 compositionend 가 다시 불러 서버 검색을 겁니다. */
    if (manageSearchComposing || (e && e.isComposing)) return;
    queueManageSearchRemote(q);
  }

  /* [검색] 버튼·엔터 — 기다리지 않고 바로 서버에 묻습니다. */
  function commitManageSearch() {
    var q = manageSearchValue();
    manageQuery = q;
    if (manageSearchTimer) { clearTimeout(manageSearchTimer); manageSearchTimer = 0; }
    if (q === manageServerQuery) renderManage(manageMembers);
    else renderManage(filterManageList(q ? manageFilterPool() : manageAllMembers, q));
    if (q === manageServerQuery) { setManageLoading(false); return; }
    searchManageRemote(q);
  }

  /* 카드를 다시 그리지 않고 숫자만 바꿉니다 (편집 중일 때) */
  function updateManageNumbers(list) {
    var host = $("manageList");
    if (!host) return;
    (list || []).forEach(function (m) {
      var row = host.querySelector('[data-user="' + m.user_id + '"]');
      if (!row) return;
      var bal = row.querySelector("[data-balance]");
      if (bal) bal.textContent = pts(m.balance);
      var spent = row.querySelector("[data-spent]");
      if (spent) spent.textContent = won(m.total_spent);
    });
  }

  /* 회원 카드를 편집 중인가 — 배경 새로고침 때 다시 그리면 입력 중인 값이 날아갑니다.
     (검색은 이와 관계없이 펼쳐 둔 패널을 닫고 다시 그립니다.) */
  function manageRowBusy() {
    var host = $("manageList");
    if (!host) return false;
    return !!host.querySelector(
      ".memprow__edit:not([hidden]), .memprow__ptedit:not([hidden]), .memprow__hist:not([hidden])"
    );
  }

  /* 목록을 기다리는 동안 자리만 잡아 두는 회색 카드 */
  function manageSkeleton() {
    var one = '<article class="memprow memprow--skel" aria-hidden="true">' +
      '<div class="memprow__top"><div class="memprow__who">' +
      '<b class="skel skel--name"></b><span class="skel skel--sub"></span></div></div>' +
      '<div class="memprow__points"><div class="memprow__pick">' +
      '<span class="skel skel--label"></span><b class="skel skel--val"></b></div></div>' +
      '<div class="memprow__grade"><div class="memprow__pick">' +
      '<span class="skel skel--label"></span><span class="skel skel--input"></span></div>' +
      '<span class="skel skel--btn"></span></div>' +
      "</article>";
    return one + one + one;
  }

  function setManageLoading(on) {
    var host = $("manageList");
    var note = $("manageLoading");
    var empty = $("manageEmpty");
    if (on) {
      if (host && !host.querySelector(".memprow")) host.innerHTML = manageSkeleton();
      if (note) note.hidden = false;
      if (empty) empty.hidden = true;
      return;
    }
    if (note) note.hidden = true;
  }

  /* 마지막으로 받아 둔 목록을 먼저 그립니다 (0초 표시) */
  function paintManageCache() {
    if (manageQuery) return false;
    var cached = readManageCache();
    if (!cached) return false;
    blockedPhones = Array.isArray(cached.phones) ? cached.phones : [];
    blockedKakao = Array.isArray(cached.kakao) ? cached.kakao : [];
    manageMembers = cached.members;
    manageAllMembers = cached.members;
    manageServerQuery = "";
    renderBlockedPhones();
    renderBlockedKakao();
    renderManage(manageMembers);
    return true;
  }

  function loadManage(opts) {
    opts = opts || {};
    var s = window.APOStore;
    if (!s || !s.listMemberPoints) return Promise.resolve();
    if (s.isDemo()) {
      manageMembers = [];
      manageAllMembers = [];
      manageServerQuery = "";
      renderManage([]);
      loadBlockedPhones();
      loadBlockedKakao();
      return Promise.resolve();
    }

    var painted = opts.force ? false : paintManageCache();
    if (!painted) setManageLoading(true);

    var q = manageQuery;
    var reqSeq = ++manageSearchSeq;   /* 진행 중이던 실시간 검색 응답은 이걸로 버립니다 */

    /* 세 요청을 동시에 — 회원 목록이 차단 목록을 기다리지 않습니다. */
    var pMembers = s.listMemberPoints(q).then(function (list) {
      if (reqSeq !== manageSearchSeq) return manageMembers;
      manageMembers = list || [];
      manageServerQuery = q;
      if (!q) manageAllMembers = manageMembers;
      else mergeManageAll(manageMembers);
      if (!manageRowBusy()) renderManage(manageMembers);
      else updateManageNumbers(manageMembers);
      return manageMembers;
    });

    return Promise.all([pMembers, loadBlockedPhones(), loadBlockedKakao()])
      .then(function (out) {
        setManageLoading(false);
        if (reqSeq === manageSearchSeq) {
          if (!manageRowBusy()) renderManage(manageMembers);
          writeManageCache();
          manageLoadedAt = Date.now();
        }
        return out[0] || [];
      })
      .catch(function (err) {
        setManageLoading(false);
        clearManageCache();
        manageMembers = [];
        manageServerQuery = null;
        renderManage([]);
        var empty = $("manageEmpty");
        if (empty) {
          empty.textContent = (err && err.code === "NEED_UPGRADE")
            ? "회원 관리는 supabase-upgrade-v3.sql 을 실행한 뒤에 쓸 수 있습니다."
            : ((err && err.message) || "회원 목록을 불러오지 못했습니다.");
          empty.hidden = false;
        }
        return [];
      });
  }

  /* 회원 관리를 보는 중이 아니면 뒤에서 미리 받아 둡니다 — 탭을 누르면 바로 뜨도록 */
  function prefetchManage() {
    if (managePrefetching) return;
    if (manageMembers.length && Date.now() - manageLoadedAt < 60000) return;
    if (!window.APOStore || !window.APOStore.listMemberPoints || window.APOStore.isDemo()) return;
    managePrefetching = true;
    loadManage().then(function () { managePrefetching = false; }, function () { managePrefetching = false; });
  }

  function refreshManageAll() {
    return loadManage({ force: true });
  }

  function blockPhoneFromPanel() {
    var s = window.APOStore;
    if (!s || !s.blockPhone || manageBusy) return;
    var phone = digits(($("blockPhoneInput") || {}).value || "");
    var reason = (($("blockReasonInput") || {}).value || "").trim();
    if (!phone) {
      toast("차단할 휴대폰 번호를 입력해 주세요.", "warn");
      var el = $("blockPhoneInput");
      if (el) el.focus();
      return;
    }
    if (phone.length < 9 || phone.length > 11) {
      toast("휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)", "warn");
      return;
    }
    if (isBlockedPhone(phone)) {
      toast("이미 차단된 번호입니다.", "info");
      return;
    }

    var btn = $("blockPhoneBtn");
    manageBusy = true;
    setBusy(btn, true, "차단 중…");
    s.blockPhone(phone, reason)
      .then(function () {
        manageBusy = false;
        setBusy(btn, false);
        if ($("blockPhoneInput")) $("blockPhoneInput").value = "";
        if ($("blockReasonInput")) $("blockReasonInput").value = "";
        toast(phoneText(phone) + " 번호를 차단했습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        setBusy(btn, false);
        toast((err && err.message) || "번호를 차단하지 못했습니다.", "warn");
      });
  }

  function unblockPhone(phone) {
    var s = window.APOStore;
    if (!s || !s.unblockPhone || manageBusy) return;
    if (!phone) return;
    if (!window.confirm(phoneText(phone) + " 번호의 차단을 해제할까요?\n해제하면 이 번호로 다시 가입·주문할 수 있습니다.")) return;
    manageBusy = true;
    s.unblockPhone(phone)
      .then(function () {
        manageBusy = false;
        toast(phoneText(phone) + " 번호 차단을 해제했습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        toast((err && err.message) || "차단을 해제하지 못했습니다.", "warn");
      });
  }

  function unblockKakao(kakaoId) {
    var s = window.APOStore;
    if (!s || !s.unblockKakao || manageBusy) return;
    if (!kakaoId) return;
    if (!window.confirm("이 카카오 계정의 차단을 해제할까요?\n해제하면 이 카카오 계정으로 다시 로그인할 수 있습니다.")) return;
    manageBusy = true;
    s.unblockKakao(kakaoId)
      .then(function () {
        manageBusy = false;
        toast("카카오 계정 차단을 해제했습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        toast((err && err.message) || "차단을 해제하지 못했습니다.", "warn");
      });
  }

  function togglePhoneBlock(row) {
    var s = window.APOStore;
    if (!s || manageBusy) return;
    var d = digits(row.getAttribute("data-phone"));
    var name = row.getAttribute("data-name") || "회원";
    if (!d) {
      toast("이 회원은 등록된 휴대폰 번호가 없습니다.", "warn");
      return;
    }
    if (isBlockedPhone(d)) {
      unblockPhone(d);
      return;
    }
    if (!s.blockPhone) return;
    if (!window.confirm("[" + name + "] 회원의 휴대폰 번호(" + phoneText(d) + ")를 차단할까요?\n차단하면 이 번호로 주문·회원가입이 모두 막힙니다.")) return;
    manageBusy = true;
    s.blockPhone(d, "회원 관리에서 차단")
      .then(function () {
        manageBusy = false;
        toast(name + " 회원의 번호를 차단했습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        toast((err && err.message) || "번호를 차단하지 못했습니다.", "warn");
      });
  }

  /* [회원 수정] — 이름·닉네임·아이디·휴대폰 번호·회원등급을 한 번에 저장 */
  function memberEditInputs(row) {
    return {
      name: row.querySelector("[data-edit-name]"),
      nickname: row.querySelector("[data-edit-nickname]"),
      username: row.querySelector("[data-edit-username]"),
      phone: row.querySelector("[data-edit-phone]"),
      grade: row.querySelector("[data-edit-grade]"),
    };
  }

  function openMemberEdit(row) {
    var box = row.querySelector(".memprow__edit");
    if (!box) return;
    var open = box.hidden;
    box.hidden = !open;
    if (!open) return;

    var f = memberEditInputs(row);
    if (f.name) f.name.focus();

    /* 패치 후에는 서버에서 최신 값과 로그인 방식을 다시 받아 옵니다. */
    var s = window.APOStore;
    if (!s || !s.getMemberEditInfo || manageBusy) return;
    var userId = row.getAttribute("data-user");
    if (!userId) return;
    s.getMemberEditInfo(userId)
      .then(function (info) {
        if (!info || box.hidden) return;
        var fill = function (el, cur, next) {
          if (!el || next == null) return;
          var now = String(el.value == null ? "" : el.value).trim();
          if (now !== String(cur == null ? "" : cur).trim()) return;
          el.value = next;
        };
        fill(f.name, row.getAttribute("data-name-real") || "", info.name);
        fill(f.nickname, row.getAttribute("data-nickname") || "", info.nickname);
        fill(f.username, row.getAttribute("data-username") || "", info.username);
        fill(f.phone, digits(row.getAttribute("data-phone")), info.phone ? phoneText(info.phone) : "");
        if (f.grade && info.member_grade && String(f.grade.value) === String(row.getAttribute("data-grade") || "bronze")) {
          f.grade.value = info.member_grade;
        }
        var hint = box.querySelector("[data-edit-hint]");
        if (hint && info.login_type === "email") {
          hint.textContent = MEMBER_EDIT_HINT_EMAIL;
          if (f.username) {
            f.username.disabled = true;
            f.username.title = "카카오·이메일 계정은 아이디를 바꿀 수 없습니다.";
          }
        }
      })
      .catch(function () { /* 패치 전이거나 조회 실패 — 카드에 있는 값으로 그대로 쓴다 */ });
  }

  function saveMemberEdit(row) {
    var s = window.APOStore;
    if (!s || manageBusy) return;
    var userId = row.getAttribute("data-user");
    var name = row.getAttribute("data-name") || "회원";
    var f = memberEditInputs(row);

    var cur = {
      name: String(row.getAttribute("data-name-real") || "").trim(),
      nickname: String(row.getAttribute("data-nickname") || "").trim(),
      username: String(row.getAttribute("data-username") || "").trim().toLowerCase(),
      phone: digits(row.getAttribute("data-phone")),
      grade: String(row.getAttribute("data-grade") || "bronze"),
    };
    var next = {
      name: String(f.name && f.name.value ? f.name.value : "").trim(),
      nickname: String(f.nickname && f.nickname.value ? f.nickname.value : "").trim(),
      username: String(f.username && f.username.value ? f.username.value : "").trim().toLowerCase(),
      phone: digits(f.phone ? f.phone.value : ""),
      grade: String(f.grade && f.grade.value ? f.grade.value : cur.grade),
    };
    /* 카카오·이메일 계정은 아이디 칸이 잠겨 있다 — 안의 표시값(카카오 계정 이메일 등)을 저장·검사하지 않는다 */
    var usernameLocked = !!(f.username && f.username.disabled);
    if (usernameLocked) next.username = cur.username;

    if (next.name && next.name.length > 30) {
      toast("이름은 30자까지 입력할 수 있습니다.", "warn");
      if (f.name) f.name.focus();
      return;
    }
    if (next.nickname) {
      var nickBad = s.nicknameProblem ? s.nicknameProblem(next.nickname) : "";
      if (nickBad) {
        toast(nickBad, "warn");
        if (f.nickname) f.nickname.focus();
        return;
      }
    }
    if (!usernameLocked && next.username && !/^[a-z0-9_-]{4,20}$/.test(next.username)) {
      toast("아이디는 영문 소문자·숫자·_·- 4~20자로 입력해 주세요.", "warn");
      if (f.username) f.username.focus();
      return;
    }
    if (next.phone && !/^01[016789][0-9]{7,8}$/.test(next.phone)) {
      toast("휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)", "warn");
      if (f.phone) f.phone.focus();
      return;
    }

    var patch = { };
    var labels = [];
    if (next.name && next.name !== cur.name) {
      patch.name = next.name;
      labels.push("이름 " + next.name);
    }
    if (next.nickname !== cur.nickname) {
      patch.nickname = next.nickname;
      labels.push(next.nickname ? "닉네임 " + next.nickname : "닉네임 지움");
    }
    if (next.username && next.username !== cur.username) {
      patch.username = next.username;
      labels.push("아이디 " + next.username + "(새 아이디로 로그인)");
    }
    if (next.phone && next.phone !== cur.phone) {
      patch.phone = next.phone;
      labels.push("번호 " + (cur.phone ? phoneText(cur.phone) : "(없음)") + " → " + phoneText(next.phone));
    }
    if (next.grade && next.grade !== cur.grade) {
      patch.grade = next.grade;
      labels.push("등급 " + gradeText(cur.grade) + " → " + gradeText(next.grade));
    }

    if (!labels.length) {
      toast("바뀐 내용이 없습니다.", "info");
      return;
    }
    if (!window.confirm("[" + name + "] 회원 정보를 이렇게 바꿀까요?\n\n· " + labels.join("\n· "))) return;

    var btn = row.querySelector("[data-member-save]");
    manageBusy = true;
    setBusy(btn, true, "저장 중…");
    var task = s.updateMemberProfile
      ? s.updateMemberProfile(userId, patch)
      : Promise.reject(new Error("회원 정보를 저장할 수 없습니다."));
    task
      .then(function (res) {
        manageBusy = false;
        setBusy(btn, false);
        toast(name + " 회원 정보를 저장했습니다. (" + labels.join(" · ") + ")", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        setBusy(btn, false);
        toast((err && err.message) || "회원 정보를 바꾸지 못했습니다.", "warn");
      });
  }

  /* 회원등급 변경 */
  function saveMemberGrade(row) {
    var s = window.APOStore;
    if (!s || !s.setMemberGrade || manageBusy) return;
    var sel = row.querySelector("[data-grade-select]");
    var next = sel ? String(sel.value || "") : "";
    var cur = row.getAttribute("data-grade") || "";
    var name = row.getAttribute("data-name") || "회원";
    if (!GRADE_LABEL[next]) return;
    if (next === cur) {
      toast("지금 등급과 같습니다.", "info");
      return;
    }

    var btn = row.querySelector("[data-grade-save]");
    manageBusy = true;
    setBusy(btn, true, "변경 중…");
    s.setMemberGrade(row.getAttribute("data-user"), next)
      .then(function (res) {
        manageBusy = false;
        setBusy(btn, false);
        toast(name + " 회원 등급을 " + gradeText((res && res.member_grade) || next) + "(으)로 바꿨습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        setBusy(btn, false);
        toast((err && err.message) || "회원 등급을 바꾸지 못했습니다.", "warn");
      });
  }

  /* 회원별 카드결제 적립률 저장 (비우면 등급 기본률로 되돌림) */
  function saveMemberCardRate(row) {
    var s = window.APOStore;
    if (!s || !s.setMemberCardRate || manageBusy) return;
    var input = row.querySelector("[data-card-rate]");
    var name = row.getAttribute("data-name") || "회원";
    var raw = String(input && input.value != null ? input.value : "").trim();
    var next = null;
    if (raw !== "") {
      var n = Number(raw);
      if (!isFinite(n) || n < 0 || n > 50) {
        toast("적립률은 0 ~ 50 사이로 입력해 주세요.", "warn");
        if (input) input.focus();
        return;
      }
      next = Math.round(n * 100) / 100;
    }
    var curRaw = row.getAttribute("data-card-rate") || "";
    var cur = curRaw === "" ? null : Number(curRaw);
    if ((next === null && cur === null) || (next !== null && cur !== null && next === cur)) {
      toast("지금 설정과 같습니다.", "info");
      return;
    }

    var btn = row.querySelector("[data-card-rate-save]");
    manageBusy = true;
    setBusy(btn, true, "저장 중…");
    s.setMemberCardRate(row.getAttribute("data-user"), next)
      .then(function (res) {
        manageBusy = false;
        setBusy(btn, false);
        var saved = res ? res.card_point_rate : next;
        toast(saved == null
          ? name + " 회원은 개별 적립률을 해제하고 등급 기본률을 적용합니다."
          : name + " 회원의 카드결제 적립률을 " + saved + "% 로 저장했습니다.", "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        setBusy(btn, false);
        toast((err && err.message) || "적립률을 저장하지 못했습니다.", "warn");
      });
  }

  /* 계정 삭제 — 기본 confirm 대신 [취소] / [삭제하기] / [차단+삭제] 3버튼 모달 */
  var delMemberTarget = null;

  function closeDelMember() {
    var m = $("delMemberModal");
    if (m) m.hidden = true;
    document.body.classList.remove("modal-open");
    delMemberTarget = null;
  }

  function openDelMember(row) {
    var userId = row.getAttribute("data-user");
    var name = row.getAttribute("data-name") || "회원";
    var d = digits(row.getAttribute("data-phone"));
    delMemberTarget = { userId: userId, name: name, phone: d };
    var desc = $("delMemberDesc");
    if (desc) {
      desc.innerHTML = "";
      var line1 = document.createElement("p");
      line1.className = "delmodal__line";
      line1.textContent = "[" + name + "] 회원 계정을 삭제합니다. 주문 기록은 그대로 남습니다.";
      var line2 = document.createElement("p");
      line2.className = "delmodal__line";
      line2.textContent = d
        ? "등록된 휴대폰 번호: " + phoneText(d)
        : "등록된 휴대폰 번호가 없습니다.";
      var line3 = document.createElement("p");
      line3.className = "delmodal__line delmodal__line--warn";
      line3.textContent = "삭제를 되돌릴 수 없습니다.";
      desc.appendChild(line1);
      desc.appendChild(line2);
      desc.appendChild(line3);
    }
    var m = $("delMemberModal");
    if (m) m.hidden = false;
    document.body.classList.add("modal-open");
  }

  function runDelMember(alsoBlock) {
    var t = delMemberTarget;
    var s = window.APOStore;
    if (!t || !s || !s.deleteMember || manageBusy) return;
    manageBusy = true;
    closeDelMember();
    s.deleteMember(t.userId, !!alsoBlock,
      alsoBlock ? "회원 관리에서 계정 삭제 + 번호·카카오 차단" : "회원 관리에서 계정 삭제(차단 없음)")
      .then(function (res) {
        manageBusy = false;
        var extra = [];
        if (res && res.phone_digits) extra.push("번호 " + phoneText(res.phone_digits) + " 차단");
        if (res && res.kakao_blocked) extra.push("카카오 계정 차단");
        toast(t.name + " 계정을 삭제했습니다." + (extra.length ? " (" + extra.join(" · ") + ")" : " (차단 없음 · 재가입 가능)"), "ok");
        return refreshManageAll();
      })
      .catch(function (err) {
        manageBusy = false;
        toast((err && err.message) || "계정을 삭제하지 못했습니다.", "warn");
      });
  }

  function wireDelMemberModal() {
    var m = $("delMemberModal");
    if (!m) return;
    Array.prototype.forEach.call(m.querySelectorAll("[data-close-del]"), function (el) {
      el.addEventListener("click", closeDelMember);
    });
    var only = $("delMemberOnlyBtn");
    if (only) only.addEventListener("click", function () { runDelMember(false); });
    var block = $("delMemberBlockBtn");
    if (block) block.addEventListener("click", function () { runDelMember(true); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !m.hidden) closeDelMember();
    });
  }

  function deleteMember(row) {
    if (!window.APOStore || !window.APOStore.deleteMember || manageBusy) return;
    openDelMember(row);
  }

  /* ── 자동 입금 확인 로그 ──────────────────────────────── */
  var EVENT = {
    matched: { label: "자동 입금확인", cls: "matched" },
    ambiguous: { label: "확인 필요", cls: "ambiguous" },
    unmatched: { label: "매칭 없음", cls: "unmatched" },
    error: { label: "오류", cls: "unmatched" },
  };

  var REASON = {
    no_candidate: "입금액·입금자명이 맞는 입금대기 주문 없음",
    multiple_candidates: "같은 금액·입금자명 주문이 2건 이상",
    already_processed: "이미 처리된 주문",
    no_amount: "알림에서 금액을 찾지 못함",
    empty_text: "알림 내용 없음",
    auto: "자동 매칭",
  };

  function renderEvents(list) {
    var host = $("eventList");
    var hint = $("eventHint");
    var s = window.APOStore;
    if (!host || !hint) return;

    if (s && s.isDemo()) {
      host.innerHTML = "";
      hint.textContent = "DB 연동 전 테스트 모드에서는 자동 입금 확인 로그가 없습니다. Supabase 연동 후 은행 알림과 함께 사용할 수 있습니다.";
      hint.hidden = false;
      return;
    }

    if (!list || !list.length) {
      host.innerHTML = "";
      hint.textContent = "아직 자동 입금 확인 기록이 없습니다.";
      hint.hidden = false;
      return;
    }

    hint.hidden = true;
    host.innerHTML = list.map(function (e) {
      var meta = EVENT[e.status] || EVENT.unmatched;
      var candidates = Array.isArray(e.candidates) ? e.candidates : [];
      return (
        '<div class="event-row" data-status="' + esc(meta.cls) + '">' +
        '<div class="event-row__head">' +
        '<span class="event-pill" data-status="' + esc(meta.cls) + '">' + esc(meta.label) + "</span>" +
        (e.amount ? '<strong class="event-row__amount">' + won(e.amount) + "</strong>" : "") +
        '<span class="event-row__time">' + esc(stamp(e.created_at)) + "</span>" +
        "</div>" +
        '<p class="event-row__text">' + esc(e.raw_text) + "</p>" +
        '<p class="event-row__meta">' +
        (e.order_no
          ? "주문 " + esc(e.order_no) + " · "
          : "") +
        esc(REASON[e.reason] || e.reason || "") +
        (candidates.length ? " · 후보 " + esc(candidates.join(", ")) : "") +
        "</p>" +
        "</div>"
      );
    }).join("");
  }

  function loadEvents() {
    var s = window.APOStore;
    if (!s) return Promise.resolve([]);
    return s.listDepositEvents(30)
      .then(function (list) {
        renderEvents(list);
        return list;
      })
      .catch(function () {
        renderEvents([]);
        return [];
      });
  }

  /* ═══════════════════════════════════════════════════════════════
     창파나이트 출몰 이벤트 ([이벤트] 탭)
     · 설정은 DB 한 줄(screen_event_config)에 저장하고, 방송 오버레이가 그 줄을 읽는다.
     · [지금 바로 테스트 등장] 은 test_trigger_at 을 새 시각으로 찍는다 →
       오버레이가 3초 안에 그 값을 보고 확률과 상관없이 👑 왕관 창파나이트를 한 번 띄운다.
     ═══════════════════════════════════════════════════════════════ */
  var SE_OVERLAY_URL = "https://allpoone.github.io/cards/overlay-sirfetchd.html";
  var seCfg = null;
  /* 예전 공통 안내 문구 — 오버레이는 이 값이면 종류별 차등 문구(1000P/3000P/10000P)를 보여 준다.
     관리자 입력칸에는 '비어 있음'으로 보여 준다. */
  var SE_LEGACY_NOTICE = "캡쳐 후 문의톡 보내면 포인트 지급!";
  var seBusy = false;

  function seHint(text) {
    var el = $("seHint");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    if (!text) return;
    clearTimeout(seHint._t);
    seHint._t = setTimeout(function () { el.hidden = true; }, 5200);
  }

  function seState(cls, text) {
    var box = $("seState");
    var t = $("seStateText");
    if (box) box.className = "se-state" + (cls ? " " + cls : "");
    if (t) t.textContent = text;
  }

  function seTimeText(v) {
    if (!v) return "";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "";
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }

  /* 등장 간격(초). 새 DB 는 interval_seconds, 아직 패치 전 행은 interval_minutes×60 으로 읽는다. */
  function seIntervalSeconds(c) {
    if (c && c.interval_seconds != null && isFinite(Number(c.interval_seconds))) return Math.round(Number(c.interval_seconds));
    if (c && c.interval_minutes != null && isFinite(Number(c.interval_minutes))) return Math.round(Number(c.interval_minutes) * 60);
    return 60;
  }

  /* 왕관 포인트 — DB 값이 없으면 기본값 3000 */
  var SE_POINT_DEF = { crown: 3000 };

  function sePtNum(id, def) {
    var n = parseInt(String(($(id) || {}).value || "").replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n)) n = def;
    return Math.min(100000000, Math.max(0, n));
  }

  function sePtComma(n) {
    return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  /* 안내 문구 설명·placeholder 와 하단 왕관 카드의 포인트 표시를 입력칸 값에 맞춰 바로 바꾼다 */
  function seSyncPointLabels() {
    var crown = sePtNum("sePCrown", SE_POINT_DEF.crown);
    var t = sePtComma(crown) + "P";
    var nodes = document.querySelectorAll("[data-se-pt='crown']");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t;
    var nt = $("seNotice");
    if (nt) nt.placeholder = "비워 두면 자동 (" + crown + "P)";
    if ($("seKindCrownPt")) $("seKindCrownPt").textContent = t;
    /* 🦆 창파나이트 적립금 지급 — 왕관 금액 칩 라벨도 위 입력칸 값과 같이 바뀝니다 */
    if ($("sgSirfChipCrown")) $("sgSirfChipCrown").textContent = t;
    /* 지급 금액 칸: 사용자가 다른 금액을 직접 입력 중이 아니면 왕관 포인트를 자동으로 채워 둡니다 */
    if (sirfGrantCtl) sirfGrantCtl.syncAmountDefault();
    if (sirfGrantCtl) sirfGrantCtl.markChips();
  }

  function renderScreenEvent() {
    var c = seCfg || {};
    var iSec = seIntervalSeconds(c);
    var dur = Number(c.duration_seconds) || 10;
    if ($("seSwitch")) {
      $("seSwitch").setAttribute("aria-checked", c.enabled === true ? "true" : "false");
      $("seSwitchState").textContent = c.enabled === true ? "ON" : "OFF";
    }
    if ($("seInterval") && (c.interval_seconds != null || c.interval_minutes != null)) $("seInterval").value = String(iSec);
    if ($("seDuration") && c.duration_seconds != null) $("seDuration").value = String(c.duration_seconds);
    if ($("seNotice") && c.notice_text != null) {
      var nt = String(c.notice_text).trim();
      $("seNotice").value = nt === SE_LEGACY_NOTICE ? "" : nt;
    }
    if ($("seWCrown")) $("seWCrown").value = String(c.w_crown != null ? c.w_crown : 5);
    if ($("sePCrown")) $("sePCrown").value = String(c.p_crown != null ? c.p_crown : SE_POINT_DEF.crown);
    seOddsSum();
    var wc = seCrownPct();
    if ($("seToggleDesc")) {
      $("seToggleDesc").textContent = c.enabled === true
        ? "지금 켜져 있습니다 — " + iSec + "초마다 " + wc + "% 확률로 " + dur + "초 동안 방송 화면에 나타납니다."
        : "켜 두면 설정한 간격마다 설정한 확률로 방송 화면에 나타납니다. 끄면 바로 사라집니다.";
    }
    if (c.enabled === true) {
      seState("is-on", "켜짐 · " + iSec + "초마다 " + wc + "% · " + dur + "초" +
              (c.updated_at ? " · " + seTimeText(c.updated_at) : ""));
    } else {
      seState("is-off", "꺼짐" +
              (c.updated_at ? " · " + seTimeText(c.updated_at) : ""));
    }
  }

  function loadScreenEvent() {
    var st = store();
    if (!st || !st.screenEventConfig) {
      seState("is-err", "이벤트 기능을 쓸 수 없습니다 — store.js 를 새로 배포해 주세요.");
      return Promise.resolve(null);
    }
    if (!dbMode()) {
      seState("is-err", "DB 연동 후에 쓸 수 있습니다(지금은 테스트 모드).");
      return Promise.resolve(null);
    }
    seState("", "설정을 불러오는 중…");
    return st.screenEventConfig()
      .then(function (row) {
        seCfg = row || {};
        renderScreenEvent();
        return row;
      })
      .catch(function (err) {
        seState("is-err", "설정을 불러오지 못했습니다 — DB 패치(supabase-patch-screen-event.sql)가 적용됐는지 확인해 주세요.");
        if (window.console && err) console.warn("[screen-event]", err.message || err);
        return null;
      });
  }

  /* 입력칸의 왕관 출몰 확률(%)을 0~100 으로 읽는다 */
  function seCrownPct() {
    var n = parseInt(String(($("seWCrown") || {}).value || "0").replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n)) n = 0;
    return Math.min(100, Math.max(0, n));
  }

  function seOddsSum() {
    var el = $("seOddsSum");
    var c = seCrownPct();
    if (el) {
      el.textContent = "지금 " + c + "%";
      el.className = "se-odds__sum";
    }
    /* 아래 '나타나는 창파나이트' 카드의 확률 표시도 입력칸 값에 맞춰 바로 바꾼다 */
    if ($("seKindCrownPct")) $("seKindCrownPct").textContent = c + "%";
    seSyncPointLabels();
  }

  function collectScreenEvent() {
    var interval = parseInt(String($("seInterval").value || "").replace(/[^0-9]/g, ""), 10);
    var duration = parseInt(String($("seDuration").value || "").replace(/[^0-9]/g, ""), 10);
    if (!isFinite(interval)) interval = 60;
    if (!isFinite(duration)) duration = 10;
    interval = Math.min(3600, Math.max(5, interval));
    duration = Math.min(120, Math.max(3, duration));
    $("seInterval").value = String(interval);
    $("seDuration").value = String(duration);
    function pct(id, def) {
      var n = parseInt(String(($(id) || {}).value || "").replace(/[^0-9]/g, ""), 10);
      if (!isFinite(n)) n = def;
      n = Math.min(100, Math.max(0, n));
      if ($(id)) $(id).value = String(n);
      return n;
    }
    var wc = pct("seWCrown", 5);
    function pt(id, def) {
      var n = sePtNum(id, def);
      if ($(id)) $(id).value = String(n);
      return n;
    }
    var pc = pt("sePCrown", SE_POINT_DEF.crown);
    return {
      enabled: $("seSwitch").getAttribute("aria-checked") === "true",
      interval_seconds: interval,
      duration_seconds: duration,
      notice_text: String($("seNotice").value || "").trim(),
      w_crown: wc,
      p_crown: pc
    };
  }

  function saveScreenEvent() {
    var st = store();
    if (!st || !st.saveScreenEventConfig || !dbMode() || seBusy) return;
    seBusy = true;
    $("seSaveBtn").disabled = true;
    var body = collectScreenEvent();
    st.saveScreenEventConfig(body)
      .then(function (row) {
        seCfg = row || body;
        renderScreenEvent();
        toast("창파나이트 이벤트 설정을 저장했습니다.", "ok");
      })
      .catch(function (err) {
        seHint("저장하지 못했습니다: " + (err && err.message ? err.message : "알 수 없는 오류"));
        toast("이벤트 설정 저장 실패", "warn");
      })
      .then(function () {
        seBusy = false;
        $("seSaveBtn").disabled = false;
      });
  }

  function triggerScreenEvent() {
    var st = store();
    if (!st || !st.triggerScreenEvent || !dbMode() || seBusy) return;
    seBusy = true;
    $("seTestBtn").disabled = true;
    st.triggerScreenEvent()
      .then(function (row) {
        if (row) seCfg = row;
        renderScreenEvent();
        seHint("테스트 등장을 보냈습니다 — 방송 화면(PRISM)에 3초 안에 한 번 나타납니다. 확률과 상관없이 👑 왕관 창파나이트가 나옵니다.");
        toast("방송 화면에 창파나이트를 띄웠습니다.", "ok");
      })
      .catch(function (err) {
        seHint("테스트 등장 실패: " + (err && err.message ? err.message : "알 수 없는 오류"));
        toast("테스트 등장 실패", "warn");
      })
      .then(function () {
        seBusy = false;
        $("seTestBtn").disabled = false;
      });
  }

  function copyOverlayUrl() {
    var done = function () {
      seHint("PRISM 주소를 복사했습니다: " + SE_OVERLAY_URL);
      toast("오버레이 주소를 복사했습니다.", "ok");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(SE_OVERLAY_URL).then(done).catch(function () { fallbackCopy(); });
      return;
    }
    fallbackCopy();
    function fallbackCopy() {
      var ta = document.createElement("textarea");
      ta.value = SE_OVERLAY_URL;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); done(); }
      catch (e) { seHint("복사가 막혔습니다 — 주소를 직접 복사해 주세요: " + SE_OVERLAY_URL); }
      document.body.removeChild(ta);
    }
  }

  /* ═══════════════════════════════════════════════════════════════
     적립금 바로 지급 공통 컨트롤러 — 같은 검색·선택 로직을 두 곳에서 씁니다.
     · 🔔 구독 인증 적립금 지급 (#seGrant — 이벤트 탭 적립금 구역, 구독 인증 전용)
       → 계정당 1회, DB RPC admin_grant_subscription_points
     · 🦆 창파나이트 적립금 지급 (#sgSirf* — 창파 패널 상단)
       → 왕관 금액 칩 + 자유 금액/메모, s.adjustPoints(user_id, amount, memo)
     · 회원 검색은 [회원 관리] 탭과 같은 목록(manageFilterPool())을 실시간으로 거르고,
       입력이 잠깐 멈추면 서버(admin_list_member_points)에 한 번 더 묻습니다.
       (한글 조합 '데이' 검색 버그 수정본 그대로 공유)
     ═══════════════════════════════════════════════════════════════ */
  var SE_GRANT_MEMO_DEF = "창파나이트 출몰 이벤트";
  var SE_GRANT_RECENT_KEY = "apo.admin.sirfGrant.recent";
  var SE_GRANT_RECENT_LEGACY_KEY = "apo.admin.seGrant.recent";
  var SE_GRANT_LIMIT = 8;

  function seGrantTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
  }

  /* 잔액을 [회원 관리] 캐시·목록에도 맞춰 둡니다. */
  function seGrantPatchBal(userId, bal) {
    var patchBal = function (arr) {
      for (var i = 0; i < (arr || []).length; i++) {
        if (arr[i] && arr[i].user_id === userId) arr[i].balance = bal;
      }
    };
    patchBal(manageMembers);
    patchBal(manageAllMembers);
    writeManageCache();
    var row = document.querySelector('#manageList .memprow[data-user="' + userId + '"] [data-balance]');
    if (row) row.textContent = pts(bal);
  }

  function makeGrantCtl(prefix, opts) {
    opts = opts || {};
    var ctl = {
      prefix: prefix,
      kind: opts.kind === "sub" ? "sub" : "sirf",
      user: null,
      found: [],
      remote: { q: null, list: [] },
      busy: false,
      searchSeq: 0,
      searchTimer: 0,
      composing: false,
      /* 서버 검색을 예약한 검색어 / 지금 서버에 묻고 있는 검색어
         — 응답 전에 ‘없습니다’를 먼저 띄우는 깜박임 방지 + 같은 검색어 중복 요청 방지 */
      pendingQ: "",
      inFlightQ: "",
      autoAmount: null,
      recent: []
    };

    ctl.el = function (suffix) { return $(prefix + suffix); };
    ctl.searchValue = function () {
      var el = ctl.el("Search");
      return el ? String(el.value || "").trim() : "";
    };
    ctl.hint = function (text, cls) {
      var el = ctl.el("Hint");
      if (!el) return;
      el.textContent = text || "";
      el.hidden = !text;
      el.className = "se-grant__hint" + (cls ? " " + cls : "");
    };

    /* 검색 결과 회원 한 줄 */
    ctl.resultRow = function (m) {
      var parts = [
        m.nickname ? "닉네임 " + m.nickname : "",
        m.username ? "아이디 " + memberIdLabel(m) : "",
        m.phone ? phoneText(m.phone) : "",
      ];
      if (ctl.kind === "sub" && seSubIsGranted(m.user_id)) parts.push("🔔 구독 인증 완료");
      var sub = parts.filter(Boolean).join(" · ");
      return (
        '<button class="se-grant__result" type="button" role="option" data-grant-pick="' + esc(m.user_id) + '">' +
        '<span class="se-grant__result-who"><b>' + esc(m.name || m.username || "회원") + "</b>" +
        (sub ? "<span>" + esc(sub) + "</span>" : "") + "</span>" +
        '<span class="se-grant__result-bal"><span>보유</span><b>' + pts(m.balance) + "</b></span>" +
        "</button>"
      );
    };

    /* 로컬 목록(회원 관리와 공유) + 방금 받은 서버 검색 결과를 합칩니다 */
    ctl.filtered = function (q) {
      var local = filterManageList(manageFilterPool(), q);
      var seen = {};
      var out = [];
      var add = function (arr) {
        (arr || []).forEach(function (m) {
          if (!m || !m.user_id || seen[m.user_id]) return;
          if (q && !manageMemberMatches(m, q)) return;
          seen[m.user_id] = 1;
          out.push(m);
        });
      };
      /* 방금 받아 둔 서버 결과는 검색어가 더 길어져도(예: ‘데’ → ‘데이’) 같은 규칙으로
         다시 걸러 쓸 수 있으므로 q 가 정확히 같지 않아도 포함합니다. */
      if (q && ctl.remote.list.length) add(ctl.remote.list);
      add(local);
      return out;
    };

    ctl.paintResultList = function (q) {
      var host = ctl.el("Results");
      if (!host) return;
      var list = ctl.found;
      if (!list.length) {
        host.hidden = true;
        host.innerHTML = "";
        /* 서버 결과가 아직 오지 않았으면(예약·요청 중) ‘없습니다’를 먼저 띄우지 않습니다 */
        if (ctl.pendingQ === q || ctl.inFlightQ === q) {
          ctl.hint("‘" + q + "’ 로 회원을 찾는 중…");
          return;
        }
        ctl.hint("‘" + q + "’ 와 맞는 회원이 없습니다.", "is-bad");
        return;
      }
      var shown = list.slice(0, SE_GRANT_LIMIT);
      host.hidden = false;
      host.innerHTML = shown.map(ctl.resultRow).join("");
      ctl.hint(list.length > shown.length
        ? "검색 결과 " + list.length + "명 중 " + shown.length + "명만 보여 줍니다 — 검색어를 더 좁혀 보세요."
        : "회원을 눌러 선택해 주세요.");
    };

    ctl.paintResults = function () {
      var q = ctl.searchValue();
      var clearBtn = ctl.el("SearchClear");
      if (clearBtn) clearBtn.hidden = !q;
      if (!q) {
        ctl.found = [];
        var host = ctl.el("Results");
        if (host) { host.hidden = true; host.innerHTML = ""; }
        ctl.hint("");
        return;
      }
      ctl.found = ctl.filtered(q);
      ctl.paintResultList(q);
    };

    /* 입력이 150ms 멈추면 서버(admin_list_member_points)에 같은 검색어로 한 번 더 묻습니다
       · 안드로이드 한글 조합 중(밑줄 상태, e.isComposing)에도 멈추지 않고 검색합니다 —
         입력칸 value 는 읽기만 하므로 조합이 깨지지 않습니다.
       · 같은 검색어로 이미 요청 중이거나 그 검색어의 서버 결과를 받아 뒀으면 다시 묻지 않습니다
         (조합 중 input 뒤 곧바로 따라오는 compositionend 의 중복 호출 방지). */
    ctl.remoteSearch = function (q) {
      var s = window.APOStore;
      ctl.pendingQ = "";
      if (!s || !s.listMemberPoints || s.isDemo()) {
        ctl.inFlightQ = "";
        if (ctl.searchValue() === q) { ctl.found = ctl.filtered(q); ctl.paintResultList(q); }
        return;
      }
      var seq = ++ctl.searchSeq;
      ctl.inFlightQ = q;
      s.listMemberPoints(q).then(function (list) {
        if (seq !== ctl.searchSeq) return;
        if (ctl.searchValue() !== q) return;
        ctl.inFlightQ = "";
        ctl.remote = { q: q, list: list || [] };
        ctl.found = ctl.filtered(q);
        ctl.paintResultList(q);
      }).catch(function () {
        /* 실시간 검색의 일시 오류 — 이미 걸러 둔 목록을 그대로 둡니다. */
        if (seq !== ctl.searchSeq) return;
        if (ctl.inFlightQ === q) ctl.inFlightQ = "";
        ctl.pendingQ = "";
        if (ctl.searchValue() !== q) return;
        ctl.found = ctl.filtered(q);
        ctl.paintResultList(q);
      });
    };

    ctl.onSearchInput = function () {
      var q = ctl.searchValue();
      if (ctl.searchTimer) { clearTimeout(ctl.searchTimer); ctl.searchTimer = 0; }
      if (!q) {
        ctl.searchSeq++;
        ctl.pendingQ = "";
        ctl.inFlightQ = "";
        ctl.remote = { q: null, list: [] };
        ctl.paintResults();
        return;
      }
      /* 1) 이미 받아 둔 목록·이전 서버 결과(이 검색어에 맞는 것만)로 즉시 걸러 보여 줍니다 */
      ctl.found = ctl.filtered(q);
      var clearBtn = ctl.el("SearchClear");
      if (clearBtn) clearBtn.hidden = false;
      /* 2) 같은 검색어로 이미 서버 검색 중이거나 그 검색어의 결과를 받아 뒀으면 다시 묻지 않습니다 */
      if (ctl.inFlightQ === q || ctl.remote.q === q) {
        ctl.pendingQ = "";
        ctl.paintResultList(q);
        return;
      }
      ctl.pendingQ = q;
      ctl.paintResultList(q);   /* 결과가 없으면 ‘찾는 중…’ 안내 — ‘없습니다’ 깜박임 방지 */
      ctl.searchTimer = setTimeout(function () {
        ctl.searchTimer = 0;
        if (ctl.searchValue() !== q) return;
        ctl.remoteSearch(q);
      }, 150);
    };

    /* 회원 관리 목록에 최신 값이 있으면 그걸로 바꿔 선택한 회원의 보유 적립금을 맞춥니다 */
    ctl.fresh = function (m) {
      if (!m || !m.user_id) return m;
      var pool = manageFilterPool();
      for (var i = 0; i < pool.length; i++) {
        if (pool[i] && pool[i].user_id === m.user_id) return pool[i];
      }
      return m;
    };

    ctl.renderPicked = function () {
      var m = ctl.fresh(ctl.user);
      ctl.user = m;
      var picked = ctl.el("Picked"), noPick = ctl.el("NoPick"), form = ctl.el("Form");
      if (!m) {
        if (picked) picked.hidden = true;
        if (form) form.hidden = true;
        if (noPick) noPick.hidden = false;
        return;
      }
      var sub = [
        m.nickname ? "닉네임 " + m.nickname : "",
        m.username ? "아이디 " + memberIdLabel(m) : "",
        m.phone ? phoneText(m.phone) : "",
      ].filter(Boolean).join(" · ");
      if (ctl.el("PickedName")) ctl.el("PickedName").textContent = m.name || m.username || "회원";
      if (ctl.el("PickedSub")) ctl.el("PickedSub").textContent = sub || ("회원 ID " + m.user_id);
      if (ctl.el("PickedBal")) ctl.el("PickedBal").textContent = pts(m.balance);
      if (picked) picked.hidden = false;
      if (noPick) noPick.hidden = true;
      if (form) form.hidden = false;
      ctl.syncAmountDefault();
      ctl.markChips();
    };

    ctl.select = function (userId) {
      var m = null;
      for (var i = 0; i < ctl.found.length; i++) {
        if (ctl.found[i] && ctl.found[i].user_id === userId) { m = ctl.found[i]; break; }
      }
      if (!m) return;
      ctl.user = ctl.fresh(m);
      var host = ctl.el("Results");
      if (host) { host.hidden = true; host.innerHTML = ""; }
      ctl.hint("");
      ctl.renderPicked();
      /* 검색 결과에서 회원을 눌렀을 때 금액 입력칸으로 포커스를 옮기지 않습니다 —
         화면이 튀고 모바일 키보드가 저절로 올라오는 문제. 검색창에 포커스가 남아 있으면
         그것만 내려 키보드를 닫습니다. */
      try {
        var src = ctl.el("Search");
        if (src && document.activeElement === src) src.blur();
      } catch (e) { /* 무시 */ }
    };

    ctl.clearPick = function () {
      ctl.user = null;
      var amt = ctl.el("Amount");
      if (amt) {
        if (ctl.kind === "sirf") ctl.syncAmountDefault(true);
        else amt.value = "";
      }
      var memoEl = ctl.el("Memo");
      if (memoEl) memoEl.value = SE_GRANT_MEMO_DEF;
      ctl.renderPicked();
      ctl.markChips();
      var q = ctl.searchValue();
      if (q) {
        ctl.found = ctl.filtered(q);
        ctl.paintResultList(q);
      }
    };

    ctl.chipVal = function (kind) {
      if (kind === "sub") return seSubDefault;
      return sePtNum("sePCrown", SE_POINT_DEF.crown);
    };

    /* 🦆 창파 지급 금액 자동 입력 — 하단 '뚫린 왕관' 포인트 설정값을 기본값으로 채웁니다.
       · 칸이 비어 있거나, 지금 값이 자동으로 채워 둔 값 그대로일 때만 새 기본값으로 바꿉니다
       · 사용자가 다른 금액을 직접 입력했거나 입력 중이면 건드리지 않습니다 (force=true 는 강제) */
    ctl.syncAmountDefault = function (force) {
      if (ctl.kind !== "sirf") return;
      var amtEl = ctl.el("Amount");
      if (!amtEl) return;
      var def = ctl.chipVal("crown");
      if (!force) {
        var cur = commaValue(amtEl.value);
        /* 입력 중 빈 칸이거나, 사용자가 다른 금액을 직접 넣었으면 건드리지 않습니다 */
        if (document.activeElement === amtEl && cur === 0) return;
        if (cur > 0 && (ctl.autoAmount == null || cur !== ctl.autoAmount)) return;
      }
      ctl.autoAmount = def;
      var next = def > 0 ? sePtComma(def) : "";
      if (amtEl.value !== next) amtEl.value = next;
      ctl.markChips();
    };

    /* 입력한 금액이 금액 칩과 같으면 그 칩을 골드로 강조
       · 🔔 구독 인증은 회원을 선택했고 아직 안 받은 회원이면 켜진다 (이미 받았으면 꺼짐) */
    ctl.markChips = function () {
      if (ctl.kind === "sub") {
        var chip = document.querySelector('[data-se-grant-chip="sub"]');
        var granted = !!(ctl.user && seSubIsGranted(ctl.user.user_id));
        var on = !!ctl.user && !granted;
        if (chip) {
          chip.classList.toggle("is-on", on);
          chip.setAttribute("aria-pressed", on ? "true" : "false");
        }
        seGrantSyncSubState();
        return;
      }
      var amtEl = ctl.el("Amount");
      if (!amtEl) return;
      var amount = commaValue(amtEl.value);
      var chips = document.querySelectorAll("[data-sg-sirf-chip]");
      for (var i = 0; i < chips.length; i++) {
        var kind = chips[i].getAttribute("data-sg-sirf-chip");
        var val = ctl.chipVal(kind);
        var on = amount > 0 && amount === val;
        chips[i].classList.toggle("is-on", on);
        chips[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    };

    ctl.pickChip = function (kind) {
      if (!ctl.user) {
        toast("먼저 위 검색칸에서 회원을 찾아 선택해 주세요.", "warn");
        return;
      }
      if (ctl.kind === "sub") {
        /* 🔔 구독 인증 — 계정당 1회. 이미 받은 회원은 선택 불가 */
        if (seSubIsGranted(ctl.user.user_id)) {
          toast("이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회)", "warn");
        }
        ctl.markChips();
        return;
      }
      var amt = ctl.el("Amount");
      if (!amt) return;
      var v = ctl.chipVal(kind);
      if (v <= 0) {
        toast("이 종류의 지급 포인트가 0P 로 설정되어 있습니다 — 금액을 직접 입력해 주세요.", "warn");
        return;
      }
      amt.value = sePtComma(v);
      ctl.autoAmount = v;
      ctl.markChips();
    };

    /* 🦆 창파나이트 최근 지급 내역 — 이 기기의 localStorage 에만 보관(창파 건만) */
    ctl.recentSave = function () {
      try {
        window.localStorage.setItem(SE_GRANT_RECENT_KEY, JSON.stringify(ctl.recent.slice(0, 10)));
      } catch (e) { /* 저장 공간이 없으면 이번 화면에서만 보관 */ }
    };

    ctl.renderRecent = function () {
      var box = ctl.el("Recent"), list = ctl.el("RecentList");
      if (!box || !list) return;
      if (!ctl.recent.length) { box.hidden = true; list.innerHTML = ""; return; }
      box.hidden = false;
      list.innerHTML = ctl.recent.map(function (r) {
        return (
          '<li class="se-grant__recent-row">' +
          '<span class="se-grant__recent-who"><b>' + esc(r.name || "회원") + "</b>" +
          (r.username ? " <em>" + esc(r.username) + "</em>" : "") + "</span>" +
          '<span class="se-grant__recent-amt">' + pts(r.amount) + "</span>" +
          '<span class="se-grant__recent-meta">' + esc(seGrantTime(r.at)) +
          (r.memo ? " · " + esc(r.memo) : "") + " · 보유 " + pts(r.balance) + "</span>" +
          "</li>"
        );
      }).join("");
    };

    ctl.pushRecent = function (row) {
      ctl.recent.unshift(row);
      if (ctl.recent.length > 10) ctl.recent = ctl.recent.slice(0, 10);
      ctl.recentSave();
      ctl.renderRecent();
    };

    ctl.loadRecent = function () {
      if (ctl.kind !== "sirf") { ctl.recent = []; return; }
      var isSirfRow = function (r) { return !!r && String(r.memo || "").trim() !== SE_SUB_MEMO; };
      var arr = null;
      try {
        var raw = window.localStorage.getItem(SE_GRANT_RECENT_KEY);
        if (raw) arr = JSON.parse(raw);
      } catch (e) { arr = null; }
      if (!Array.isArray(arr)) {
        /* 예전 적립금 바로 지급 패널의 세션 기록 중 창파 건만 옮겨 옵니다 */
        try {
          var old = window.sessionStorage.getItem(SE_GRANT_RECENT_LEGACY_KEY);
          var oldArr = old ? JSON.parse(old) : [];
          if (Array.isArray(oldArr)) arr = oldArr.filter(isSirfRow);
        } catch (e2) { arr = []; }
      }
      ctl.recent = Array.isArray(arr) ? arr.filter(isSirfRow).slice(0, 10) : [];
      ctl.renderRecent();
    };

    ctl.apply = function () {
      var s = window.APOStore;
      if (!s || ctl.busy) return;
      var user = ctl.user;
      if (!user) {
        toast("먼저 위 검색칸에서 회원을 찾아 선택해 주세요.", "warn");
        var src = ctl.el("Search");
        if (src) src.focus();
        return;
      }
      var name = user.name || user.username || "회원";
      var isSub = ctl.kind === "sub";
      var amount, memo = "", task;
      if (isSub) {
        if (!s.grantSubscriptionPoints) return;
        /* 🔔 구독 인증은 계정당 1회 — 프론트에서 먼저 막고, DB 도 한 번 더 막는다 */
        if (seSubIsGranted(user.user_id)) {
          toast("이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회)", "warn");
          ctl.markChips();
          return;
        }
        amount = Math.trunc(Number(seSubDefault) || 0);
        if (!(amount >= 1)) {
          toast("구독 인증 기본 포인트를 1P 이상으로 먼저 저장해 주세요.", "warn");
          return;
        }
        if (!window.confirm("[" + name + "] 님에게 " + pts(amount) + "를 '유튜브 구독 인증'으로 지급할까요?\n계정당 1회만 지급됩니다.")) return;
      } else {
        if (!s.adjustPoints) return;
        var amountEl = ctl.el("Amount");
        var memoEl = ctl.el("Memo");
        amount = Math.trunc(commaValue(amountEl ? amountEl.value : ""));
        if (!amount || amount <= 0) {
          toast("지급할 적립금을 1P 이상 입력해 주세요.", "warn");
          if (amountEl) amountEl.focus();
          return;
        }
        memo = memoEl ? String(memoEl.value || "").trim() : "";
        if (!window.confirm("[" + name + "] 님에게 " + pts(amount) + "를 지급할까요?" + (memo ? "\n메모: " + memo : ""))) return;
      }

      var btn = ctl.el("Apply");
      ctl.busy = true;
      setBusy(btn, true, "지급 중…");
      task = isSub
        ? s.grantSubscriptionPoints(user.user_id, amount)
        : s.adjustPoints(user.user_id, amount, memo);
      task
        .then(function (res) {
          ctl.busy = false;
          setBusy(btn, false);
          var bal = (res && res.balance != null) ? Number(res.balance) : ((Number(user.balance) || 0) + amount);
          user.balance = bal;
          if (ctl.user && ctl.user.user_id === user.user_id && ctl.el("PickedBal")) {
            ctl.el("PickedBal").textContent = pts(bal);
          }
          /* 회원 관리 캐시·목록의 잔액도 맞춰 둡니다. */
          seGrantPatchBal(user.user_id, bal);
          var patchBal = function (arr) {
            for (var i = 0; i < (arr || []).length; i++) {
              if (arr[i] && arr[i].user_id === user.user_id) arr[i].balance = bal;
            }
          };
          patchBal(ctl.remote.list);
          patchBal(ctl.found);
          var amtEl = ctl.el("Amount");
          if (amtEl) {
            if (isSub) amtEl.value = "";
            else ctl.syncAmountDefault(true);   /* 창파: 지급 후에도 비우지 않고 기본 금액으로 복귀 */
          }
          if (isSub) {
            seSubNoteGranted({
              user_id: user.user_id,
              name: name,
              username: user.username || "",
              nickname: user.nickname || "",
              amount: amount,
              created_at: (res && res.granted_at) || new Date().toISOString(),
            });
          } else {
            ctl.pushRecent({
              at: new Date().toISOString(),
              user_id: user.user_id,
              name: name,
              username: user.username || "",
              amount: amount,
              memo: memo,
              balance: bal,
            });
          }
          ctl.markChips();
          toast(name + " 님 " + pts(amount) + (isSub ? " 🔔 구독 인증 지급 완료" : " 🦆 창파나이트 적립금 지급 완료") + " · 보유 " + pts(bal), "ok");
          if (isSub) seSubLoadGrants();
        })
        .catch(function (err) {
          ctl.busy = false;
          setBusy(btn, false);
          if (isSub && seSubErrDuplicate(err)) {
            toast("이미 유튜브 구독 인증 적립금을 받은 회원입니다. (계정당 1회)", "warn");
            seSubLoadGrants();
            ctl.markChips();
            return;
          }
          toast((err && err.message) || "적립금을 지급하지 못했습니다.", "warn");
        });
    };

    return ctl;
  }

  var subGrantCtl = makeGrantCtl("seGrant", { kind: "sub" });
  var sirfGrantCtl = makeGrantCtl("sgSirf", { kind: "sirf" });

  /* 한 컨트롤러의 검색칸·결과·선택 해제·칩·입력칸·지급 버튼을 연결합니다 */
  function wireGrantCtl(ctl, chipSel, chipAttr) {
    var searchEl = ctl.el("Search");
    if (searchEl) {
      searchEl.addEventListener("input", function () { ctl.onSearchInput(); });
      searchEl.addEventListener("search", function () { ctl.onSearchInput(); });
      searchEl.addEventListener("compositionstart", function () { ctl.composing = true; });
      searchEl.addEventListener("compositionend", function () {
        ctl.composing = false;
        ctl.onSearchInput();
      });
    }
    var clearBtn = ctl.el("SearchClear");
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        if (searchEl) searchEl.value = "";
        if (ctl.searchTimer) { clearTimeout(ctl.searchTimer); ctl.searchTimer = 0; }
        ctl.remote = { q: null, list: [] };
        ctl.pendingQ = "";
        ctl.inFlightQ = "";
        ctl.searchSeq++;
        ctl.paintResults();
        if (searchEl) { try { searchEl.focus(); } catch (e) { /* 무시 */ } }
      });
    }
    var resultsEl = ctl.el("Results");
    if (resultsEl) {
      resultsEl.addEventListener("click", function (e) {
        var b = e.target.closest("[data-grant-pick]");
        if (b) ctl.select(b.getAttribute("data-grant-pick"));
      });
    }
    var clearPickBtn = ctl.el("ClearPick");
    if (clearPickBtn) clearPickBtn.addEventListener("click", function () { ctl.clearPick(); });
    if (chipSel) {
      var chips = document.querySelectorAll(chipSel);
      for (var i = 0; i < chips.length; i++) {
        (function (btn) {
          btn.addEventListener("click", function () { ctl.pickChip(btn.getAttribute(chipAttr)); });
        })(chips[i]);
      }
    }
    var amountEl = ctl.el("Amount");
    if (amountEl) {
      amountEl.addEventListener("input", function () { ctl.markChips(); });
      amountEl.addEventListener("blur", function () { ctl.markChips(); });
      amountEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); ctl.apply(); }
      });
    }
    var memoEl = ctl.el("Memo");
    if (memoEl) {
      memoEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); ctl.apply(); }
      });
    }
    var applyBtn = ctl.el("Apply");
    if (applyBtn) applyBtn.addEventListener("click", function () { ctl.apply(); });
    ctl.loadRecent();
    ctl.syncAmountDefault();
    ctl.markChips();
  }

  /* ═══════════════════════════════════════════════════════════════
     🔔 구독 인증 포인트 지급 (계정당 1회) — [이벤트] 탭 🔔 구독 인증 적립금 지급
     · 메모 '유튜브 구독 인증'으로 구분합니다.
     · 이미 받은 회원은 DB(admin_list_subscription_grants)에서 읽어 어느 기기에서
       지급했든 [지급완료]로 표시하고 중복 지급을 막습니다.
     · 실제 지급은 admin_grant_subscription_points RPC — DB 부분 UNIQUE 인덱스가
       같은 계정의 두 번째 지급을 원천 차단(에러 23505)합니다.
     · 기본 포인트는 DB 한 줄(sub_grant_config, 기본 3000)에 저장해 기기를 바꿔도 유지.
       DB 설정을 못 읽으면 이 기기의 localStorage 값(기본 3000)을 씁니다.
     ═══════════════════════════════════════════════════════════════ */
  var SE_SUB_MEMO = "유튜브 구독 인증";
  var SE_SUB_DEFAULT = 3000;
  var SE_SUB_DEFAULT_MAX = 1000000;
  var SE_SUB_DEFAULT_KEY = "apo.admin.seGrant.subDefault";
  var seSubGranted = {};
  var seSubList = [];
  var seSubDefault = SE_SUB_DEFAULT;
  var seSubDefaultBusy = false;
  var seSubListLoading = false;

  function seSubIsGranted(userId) {
    return !!(userId && seSubGranted[userId]);
  }

  function seSubNote(text, cls) {
    var el = $("seGrantSubDefaultHint");
    if (!el) return;
    el.textContent = text || "";
    el.className = "se-grant__subcfg-hint" + (cls ? " " + cls : "");
  }

  function seSubPaintDefault() {
    var n = Math.max(1, Math.min(SE_SUB_DEFAULT_MAX, Math.trunc(Number(seSubDefault) || SE_SUB_DEFAULT)));
    seSubDefault = n;
    if ($("seGrantChipSub")) $("seGrantChipSub").textContent = sePtComma(n) + "P";
    var inp = $("seGrantSubDefault");
    if (inp && document.activeElement !== inp) inp.value = String(n);
  }

  function seSubLoadDefault() {
    /* 이 기기에 저장된 값부터 바로 보여 주고, DB 설정을 읽으면 그 값으로 맞춥니다. */
    try {
      var raw = window.localStorage.getItem(SE_SUB_DEFAULT_KEY);
      var local = raw == null ? NaN : parseInt(String(raw).replace(/[^0-9]/g, ""), 10);
      if (isFinite(local) && local >= 1 && local <= SE_SUB_DEFAULT_MAX) seSubDefault = local;
    } catch (e) { /* 저장 공간이 없으면 기본값 */ }
    seSubPaintDefault();
    var s = window.APOStore;
    if (!s || !s.subscriptionGrantPoints || s.isDemo()) return;
    s.subscriptionGrantPoints().then(function (res) {
      var n = res && res.points ? Math.trunc(Number(res.points)) : 0;
      if (!(n >= 1)) return;
      seSubDefault = Math.min(SE_SUB_DEFAULT_MAX, n);
      try { window.localStorage.setItem(SE_SUB_DEFAULT_KEY, String(seSubDefault)); } catch (e) { /* 무시 */ }
      seSubPaintDefault();
      subGrantCtl.markChips();
    }).catch(function () { /* DB 설정을 못 읽으면 이 기기 값 유지 */ });
  }

  function seSubSaveDefault() {
    if (seSubDefaultBusy) return;
    var inp = $("seGrantSubDefault");
    var n = parseInt(String((inp && inp.value) || "").replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n) || n < 1 || n > SE_SUB_DEFAULT_MAX) {
      seSubNote("1 ~ 1,000,000 사이의 정수로 입력해 주세요.", "is-bad");
      if (inp) inp.focus();
      return;
    }
    seSubDefault = n;
    try { window.localStorage.setItem(SE_SUB_DEFAULT_KEY, String(n)); } catch (e) { /* 무시 */ }
    seSubPaintDefault();
    var s = window.APOStore;
    if (!s || !s.saveSubscriptionGrantPoints || s.isDemo()) {
      seSubNote("이 기기에 저장했습니다 · " + sePtComma(n) + "P", "is-ok");
      subGrantCtl.markChips();
      return;
    }
    var btn = $("seGrantSubDefaultSave");
    seSubDefaultBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = "저장 중…"; }
    s.saveSubscriptionGrantPoints(n).then(function (res) {
      seSubDefaultBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "저장"; }
      if (res && res.points >= 1) {
        seSubDefault = Math.min(SE_SUB_DEFAULT_MAX, Math.trunc(Number(res.points)));
        seSubPaintDefault();
      }
      seSubNote("저장했습니다 · 모든 기기에 적용 (" + sePtComma(seSubDefault) + "P)", "is-ok");
      subGrantCtl.markChips();
    }).catch(function (err) {
      seSubDefaultBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "저장"; }
      seSubNote(((err && err.message) || "저장하지 못했습니다.") + " · 이 기기에는 저장됨", "is-bad");
    });
  }

  function seSubErrDuplicate(err) {
    var code = String((err && err.code) || "");
    var msg = String((err && err.message) || "");
    return code === "23505" || /이미 유튜브 구독 인증|구독 인증.*받은/.test(msg);
  }

  function seSubDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }

  function seSubPaintHistory() {
    var box = $("seGrantSubHist"), list = $("seGrantSubHistList"), cnt = $("seGrantSubHistCount");
    if (!box || !list) return;
    if (!seSubList.length) {
      box.hidden = true;
      list.innerHTML = "";
      if (cnt) cnt.textContent = "";
      return;
    }
    box.hidden = false;
    if (cnt) cnt.textContent = "(" + seSubList.length + "명)";
    list.innerHTML = seSubList.map(function (r) {
      var who = r.name || r.nickname || r.username || "회원";
      var sub = [];
      if (r.nickname && r.nickname !== who) sub.push("닉네임 " + r.nickname);
      if (r.username) sub.push("아이디 " + r.username);
      return (
        '<li class="se-grant__recent-row">' +
        '<span class="se-grant__recent-who"><b>' + esc(who) + "</b>" +
        (sub.length ? " <em>" + esc(sub.join(" · ")) + "</em>" : "") + "</span>" +
        '<span class="se-grant__recent-amt">' + pts(r.amount) + "</span>" +
        '<span class="se-grant__recent-meta">' + esc(seSubDateTime(r.created_at)) + " · 유튜브 구독 인증</span>" +
        "</li>"
      );
    }).join("");
  }

  function seSubLoadGrants() {
    var s = window.APOStore;
    if (!s || !s.listSubscriptionGrants || s.isDemo()) return;
    if (seSubListLoading) return;
    seSubListLoading = true;
    s.listSubscriptionGrants().then(function (list) {
      seSubListLoading = false;
      var map = {};
      seSubList = (list || []).filter(function (g) { return g && g.user_id; });
      for (var i = 0; i < seSubList.length; i++) {
        var g = seSubList[i];
        if (!map[g.user_id]) map[g.user_id] = { amount: Number(g.amount) || 0, created_at: g.created_at };
      }
      seSubGranted = map;
      seSubPaintHistory();
      subGrantCtl.markChips();
      /* 검색 결과가 지금 보이고 있을 때만 다시 그립니다 — 회원을 선택해 결과가 닫힌 뒤에는
         결과창을 다시 열지 않습니다. */
      var q = subGrantCtl.searchValue();
      var host = $("seGrantResults");
      if (q && host && !host.hidden) {
        subGrantCtl.found = subGrantCtl.filtered(q);
        subGrantCtl.paintResultList(q);
      }
    }).catch(function () {
      seSubListLoading = false;
      /* 목록을 못 읽어도 기존 화면은 그대로 둡니다. */
    });
  }

  /* 지급 성공 직후 화면에 바로 반영 */
  function seSubNoteGranted(row) {
    if (!row || !row.user_id) return;
    seSubGranted[row.user_id] = { amount: Number(row.amount) || 0, created_at: row.created_at || new Date().toISOString() };
    for (var i = 0; i < seSubList.length; i++) {
      if (seSubList[i] && seSubList[i].user_id === row.user_id) { seSubList.splice(i, 1); break; }
    }
    seSubList.unshift(row);
    if (seSubList.length > 200) seSubList = seSubList.slice(0, 200);
    seSubPaintHistory();
  }

  /* 선택한 회원 기준으로 🔔 구독 인증 칩 상태(지급완료 배지·안내)를 맞춥니다. */
  function seGrantSyncSubState() {
    var chip = document.querySelector('[data-se-grant-chip="sub"]');
    var done = $("seGrantSubDone");
    var note = $("seGrantSubNote");
    var granted = !!(subGrantCtl && subGrantCtl.user && seSubIsGranted(subGrantCtl.user.user_id));
    if (chip) {
      chip.classList.toggle("is-done", granted);
      chip.setAttribute("aria-disabled", granted ? "true" : "false");
      if (granted) {
        chip.classList.remove("is-on");
        chip.setAttribute("aria-pressed", "false");
      }
    }
    if (done) done.hidden = !granted;
    if (note) {
      note.hidden = !granted;
      note.textContent = granted ? "🔔 이 회원은 이미 구독 인증 적립금을 받았습니다 · 계정당 1회" : "";
    }
    var applyBtn = $("seGrantApply");
    if (applyBtn && !(subGrantCtl && subGrantCtl.busy)) {
      applyBtn.disabled = granted;
      applyBtn.textContent = granted ? "🔔 구독 인증 지급 완료" : "🔔 구독 인증 지급";
    }
  }

  /* ═══════════════════════════════════════════════════════════════
     📌 상단 배너 두께 조절 (overlay-topbar.html)
     · 설정은 DB 한 줄(topbar_config.topbar_height, 기본 94 · 50~260px).
     · 저장하면 오버레이가 5초마다 그 값을 읽어 방송 화면에 새로고침 없이 반영한다.
     ═══════════════════════════════════════════════════════════════ */
  var TB_DEF = 94, TB_MIN = 50, TB_MAX = 260;
  var tbCfg = null, tbBusy = false;

  function tbClamp(v) {
    var n = parseInt(String(v == null ? "" : v).replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n)) n = TB_DEF;
    return Math.min(TB_MAX, Math.max(TB_MIN, n));
  }

  function tbHint(text) {
    var el = $("tbHint");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    if (!text) return;
    clearTimeout(tbHint._t);
    tbHint._t = setTimeout(function () { el.hidden = true; }, 5200);
  }

  function tbState(cls, text) {
    var box = $("tbState");
    var t = $("tbStateText");
    if (box) box.className = "se-state" + (cls ? " " + cls : "");
    if (t) t.textContent = text;
  }

  /* 실제 방송 비율(1080px 기준)로 줄여 그리는 미리보기 — 두께·글자 크기를 같은 식으로 계산 */
  function tbPaintPreview(h) {
    var box = $("tbPreview"), stage = $("tbPreviewStage"), bar = $("tbPreviewBar");
    if (!box || !stage || !bar) return;
    var w = box.clientWidth || 320;
    var k = w / 1080;
    bar.style.height = h + "px";
    var t = bar.querySelector("b");
    if (t) {
      var max = Math.max(2.9 * 19.2, h * 0.45), min = 0.9 * 19.2;
      /* 실제 overlay-topbar.html 과 같게: stage 좌우 4px + bar 좌우 2px + 여유 6px */
      var avail = 1080 - 8 - 4 - 6;
      t.style.fontSize = max + "px";
      if (t.offsetWidth > avail) {
        var lo = min, hi = max, mid, i;
        for (i = 0; i < 12; i++) {
          mid = (lo + hi) / 2;
          t.style.fontSize = mid + "px";
          if (t.offsetWidth <= avail) lo = mid; else hi = mid;
        }
        t.style.fontSize = lo + "px";
      }
    }
    stage.style.transform = "scale(" + k.toFixed(5) + ")";
    box.style.height = Math.max(24, Math.round(h * k)) + "px";
  }

  function tbQuickMark(h) {
    var qs = document.querySelectorAll("[data-tb-quick]");
    for (var i = 0; i < qs.length; i++) {
      var on = parseInt(qs[i].getAttribute("data-tb-quick"), 10) === h;
      qs[i].classList.toggle("is-on", on);
      qs[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  /* 저장된 두께를 화면에 채운다 (draft 를 주면 '고르는 중' 값으로 표시만 바꾼다) */
  function renderTopbarHeight(draft) {
    var c = tbCfg || {};
    var saved = tbClamp(c.topbar_height != null ? c.topbar_height : TB_DEF);
    var h = draft != null ? tbClamp(draft) : saved;
    if ($("tbRange")) $("tbRange").value = String(h);
    if ($("tbNum")) $("tbNum").value = String(h);
    if ($("tbValueLabel")) $("tbValueLabel").textContent = h + "px";
    tbQuickMark(h);
    tbPaintPreview(h);
    if (draft == null) {
      tbState("is-on", "저장됨 " + h + "px" +
              (c.updated_at ? " · " + seTimeText(c.updated_at) : ""));
    } else {
      tbState("is-off", "미저장 · " + h + "px");
    }
  }

  function tbSetDraft(v) {
    var h = tbClamp(v);
    if ($("tbRange")) $("tbRange").value = String(h);
    if ($("tbNum")) $("tbNum").value = String(h);
    if ($("tbValueLabel")) $("tbValueLabel").textContent = h + "px";
    tbQuickMark(h);
    tbPaintPreview(h);
    var saved = tbClamp((tbCfg || {}).topbar_height != null ? tbCfg.topbar_height : TB_DEF);
    tbState("is-off", "미저장 · " + h + "px" + (h === saved ? " · 저장됨" : ""));
  }

  function loadTopbarHeight() {
    var st = store();
    if (!st || !st.topbarHeight) {
      tbState("is-err", "상단 배너 두께 기능을 쓸 수 없습니다 — store.js 를 새로 배포해 주세요.");
      return Promise.resolve(null);
    }
    if (!dbMode()) {
      tbState("is-err", "DB 연동 후에 쓸 수 있습니다(지금은 테스트 모드).");
      return Promise.resolve(null);
    }
    tbState("", "설정을 불러오는 중…");
    return st.topbarHeight()
      .then(function (row) {
        tbCfg = row || {};
        renderTopbarHeight();
        return row;
      })
      .catch(function (err) {
        tbState("is-err", "설정을 불러오지 못했습니다 — DB 패치(supabase-patch-topbar-height.sql)가 적용됐는지 확인해 주세요.");
        if (window.console && err) console.warn("[topbar-height]", err.message || err);
        return null;
      });
  }

  function saveTopbarHeight() {
    var st = store();
    if (!st || !st.saveTopbarHeight || !dbMode() || tbBusy) return;
    var h = tbClamp(($("tbNum") || {}).value || ($("tbRange") || {}).value);
    tbSetDraft(h);
    tbBusy = true;
    $("tbSaveBtn").disabled = true;
    st.saveTopbarHeight(h)
      .then(function (row) {
        tbCfg = row || { topbar_height: h, updated_at: new Date().toISOString() };
        renderTopbarHeight();
        tbHint("저장했습니다 — 방송 화면 상단 배너에 5초 안에 반영됩니다.");
        toast("상단 배너 두께를 " + tbClamp(tbCfg.topbar_height) + "px 로 저장했습니다.", "ok");
      })
      .catch(function (err) {
        tbHint("저장하지 못했습니다: " + (err && err.message ? err.message : "알 수 없는 오류"));
        toast("상단 배너 두께 저장 실패", "warn");
        renderTopbarHeight();
      })
      .then(function () {
        tbBusy = false;
        $("tbSaveBtn").disabled = false;
      });
  }

  /* ═════════════════════════════════════════════════════════════════
     🎁 채팅 이벤트 높이 조절 (overlay-event.html)
     · 설정은 DB 한 줄(topbar_config.event_height, 기본 430 · 240~800px).
     · 저장하면 오버레이가 5초마다 그 값을 읽어 방송 화면에 새로고침 없이 반영한다.
     ═══════════════════════════════════════════════════════════════ */
  var EVH_DEF = 533, EVH_MIN = 240, EVH_MAX = 800;   /* v21(12-22): 1080×533 게이지 시안 — 기본 533px */
  var evhCfg = null, evhBusy = false;

  function evhClamp(v) {
    var n = parseInt(String(v == null ? "" : v).replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n)) n = EVH_DEF;
    return Math.min(EVH_MAX, Math.max(EVH_MIN, n));
  }

  function evhHint(text) {
    var el = $("evhHint");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    if (!text) return;
    clearTimeout(evhHint._t);
    evhHint._t = setTimeout(function () { el.hidden = true; }, 5200);
  }

  function evhState(cls, text) {
    var box = $("evhState");
    var t = $("evhStateText");
    if (box) box.className = "se-state" + (cls ? " " + cls : "");
    if (t) t.textContent = text;
  }

  /* 실제 방송 비율(1080px 기준)로 줄여 그리는 미리보기 — 높이에 맞춰 박스 높이를 바꿔 보여준다 */
  function evhPaintPreview(h) {
    var box = $("evhPreview"), stage = $("evhPreviewStage"), bx = $("evhPreviewBox");
    if (!box || !stage || !bx) return;
    var w = box.clientWidth || 320;
    var k = w / 1080;
    bx.style.height = h + "px";
    if ($("evhPreviewH")) $("evhPreviewH").textContent = h + "px";
    stage.style.transform = "scale(" + k.toFixed(5) + ")";
    box.style.height = Math.max(24, Math.round(h * k)) + "px";
  }

  function evhQuickMark(h) {
    var qs = document.querySelectorAll("[data-evh-quick]");
    for (var i = 0; i < qs.length; i++) {
      var on = parseInt(qs[i].getAttribute("data-evh-quick"), 10) === h;
      qs[i].classList.toggle("is-on", on);
      qs[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  /* 저장된 높이를 화면에 채운다 (draft 를 주면 '고르는 중' 값으로 표시만 바꾼다) */
  function renderEventOverlayHeight(draft) {
    var c = evhCfg || {};
    var saved = evhClamp(c.event_height != null ? c.event_height : EVH_DEF);
    var h = draft != null ? evhClamp(draft) : saved;
    if ($("evhRange")) $("evhRange").value = String(h);
    if ($("evhNum")) $("evhNum").value = String(h);
    if ($("evhValueLabel")) $("evhValueLabel").textContent = h + "px";
    evhQuickMark(h);
    evhPaintPreview(h);
    if (draft == null) {
      evhState("is-on", "저장됨 " + h + "px" +
              (c.updated_at ? " · " + seTimeText(c.updated_at) : ""));
    } else {
      evhState("is-off", "미저장 · " + h + "px");
    }
  }

  function evhSetDraft(v) {
    var h = evhClamp(v);
    if ($("evhRange")) $("evhRange").value = String(h);
    if ($("evhNum")) $("evhNum").value = String(h);
    if ($("evhValueLabel")) $("evhValueLabel").textContent = h + "px";
    evhQuickMark(h);
    evhPaintPreview(h);
    var saved = evhClamp((evhCfg || {}).event_height != null ? evhCfg.event_height : EVH_DEF);
    evhState("is-off", "미저장 · " + h + "px" + (h === saved ? " · 저장됨" : ""));
  }

  function loadEventOverlayHeight() {
    var st = store();
    if (!st || !st.eventOverlayHeight) {
      evhState("is-err", "채팅 이벤트 높이 기능을 쓸 수 없습니다 — store.js 를 새로 배포해 주세요.");
      return Promise.resolve(null);
    }
    if (!dbMode()) {
      evhState("is-err", "DB 연동 후에 쓸 수 있습니다(지금은 테스트 모드).");
      return Promise.resolve(null);
    }
    evhState("", "설정을 불러오는 중…");
    return st.eventOverlayHeight()
      .then(function (row) {
        evhCfg = row || {};
        renderEventOverlayHeight();
        return row;
      })
      .catch(function (err) {
        evhState("is-err", "설정을 불러오지 못했습니다 — DB 패치(supabase-patch-event-overlay-height.sql)가 적용됐는지 확인해 주세요.");
        if (window.console && err) console.warn("[event-height]", err.message || err);
        return null;
      });
  }

  function saveEventOverlayHeight() {
    var st = store();
    if (!st || !st.saveEventOverlayHeight || !dbMode() || evhBusy) return;
    var h = evhClamp(($("evhNum") || {}).value || ($("evhRange") || {}).value);
    evhSetDraft(h);
    evhBusy = true;
    $("evhSaveBtn").disabled = true;
    st.saveEventOverlayHeight(h)
      .then(function (row) {
        evhCfg = row || { event_height: h, updated_at: new Date().toISOString() };
        renderEventOverlayHeight();
        evhHint("저장했습니다 — 방송 화면 채팅 이벤트 박스에 5초 안에 반영됩니다.");
        toast("채팅 이벤트 높이를 " + evhClamp(evhCfg.event_height) + "px 로 저장했습니다.", "ok");
      })
      .catch(function (err) {
        evhHint("저장하지 못했습니다: " + (err && err.message ? err.message : "알 수 없는 오류"));
        toast("채팅 이벤트 높이 저장 실패", "warn");
        renderEventOverlayHeight();
      })
      .then(function () {
        evhBusy = false;
        $("evhSaveBtn").disabled = false;
      });
  }

  /* ═══════════════════════════════════════════════════════
     🎯 채팅 게이지 보너스 룰렛 (overlay-event.html · 2026-12-22)
     · DB chat_event_config.gauge_* · chat_event_gauge(현재 점수·판 번호)
     · admin_chat_event_state() 의 gauge 로 현황을 읽고,
       admin_chat_event_set_gauge 로 목표·포인트·키워드·배수·멘트를 저장한다.
     · [게이지 수동 리셋] = admin_chat_event_gauge_reset (룰렛 발동 없이 0으로)
     ═══════════════════════════════════════════════════════ */
  var CG_GOAL_DEF = 50, CG_POINTS_DEF = 3000, CG_MULT_DEF = 2, CG_KW_DEF = "올포원 온!";
  var cgState = { gauge: null, busy: false, loadedAt: 0 };

  function cgNum(v, def, lo, hi) {
    var n = parseInt(String(v == null ? "" : v).replace(/[^0-9]/g, ""), 10);
    if (!isFinite(n)) n = def;
    return Math.min(hi, Math.max(lo, n));
  }
  function cgFmt(n) { return (Number(n) || 0).toLocaleString("ko-KR"); }
  function cgHint(text) {
    var el = $("cgHint");
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    if (!text) return;
    clearTimeout(cgHint._t);
    cgHint._t = setTimeout(function () { el.hidden = true; }, 5200);
  }
  function cgSetState(cls, text) {
    var box = $("cgState"), t = $("cgStateText");
    if (box) box.className = "se-state" + (cls ? " " + cls : "");
    if (t) t.textContent = text;
  }
  function cgGoalValue() { return cgNum(($("cgGoal") || {}).value, CG_GOAL_DEF, 1, 10000); }
  function cgPointsValue() { return cgNum(($("cgPoints") || {}).value, CG_POINTS_DEF, 100, 100000); }
  function cgMultValue() { return cgNum(($("cgMult") || {}).value, CG_MULT_DEF, 1, 10); }
  function cgKeywordValue() { return String(($("cgKeyword") || {}).value || "").trim().slice(0, 30); }
  function cgMissionValue() { return String(($("cgMission") || {}).value || "").trim().slice(0, 80); }

  /* 지금 판 게이지 막대 — 서버 값 */
  function cgPaintNow(g) {
    g = g || {};
    var goal = cgNum(g.goal, CG_GOAL_DEF, 1, 10000);
    var score = Math.max(0, Math.min(goal, Number(g.score) || 0));
    var pct = Math.max(0, Math.min(100, Math.round(Number(g.percent != null ? g.percent : (score * 100 / goal)))));
    if ($("cgNowFill")) $("cgNowFill").style.width = pct + "%";
    if ($("cgNowScore")) $("cgNowScore").textContent = String(score);
    if ($("cgNowGoal")) $("cgNowGoal").textContent = String(goal);
    if ($("cgNowPct")) $("cgNowPct").textContent = pct + "%";
    if ($("cgNowCycle")) $("cgNowCycle").textContent = String(Number(g.cycle_no) || 1);
    if ($("cgNowPoints")) $("cgNowPoints").textContent = cgFmt(g.bonus_points != null ? g.bonus_points : CG_POINTS_DEF) + "P";
  }

  /* 미리보기 — 입력 중인 목표·포인트·키워드·배수·멘트를 바로 반영 */
  function cgPaintPreview() {
    var goal = cgGoalValue();
    var kw = cgKeywordValue();
    var mult = cgMultValue();
    var tpl = cgMissionValue();
    var cur = cgState.gauge || {};
    var score = Math.max(0, Math.min(goal, Number(cur.score) || 0));
    var pct = Math.round(score * 100 / goal);
    if ($("cgPvScore")) $("cgPvScore").textContent = String(score);
    if ($("cgPvGoal")) $("cgPvGoal").textContent = String(goal);
    if ($("cgPvLeft")) $("cgPvLeft").textContent = Math.max(0, goal - score) + "개 남음!";
    if ($("cgPvPct")) $("cgPvPct").textContent = pct + "%";
    if ($("cgPvFill")) $("cgPvFill").style.width = pct + "%";
    if ($("cgPvBar")) $("cgPvBar").classList.toggle("is-zero", pct <= 0);

    var mission = $("cgPvMission"), inner = $("cgPvMissionInner");
    if (!mission || !inner) return;
    var text = tpl ? tpl.replace(/\{키워드\}/g, kw).replace(/\{배수\}/g, String(mult)) : (kw ? "지금 '" + kw + "' 치면 게이지 " + mult + "배!" : "");
    text = String(text || "").trim();
    if (!text) { mission.hidden = true; inner.textContent = ""; return; }
    mission.hidden = false;
    inner.textContent = "";
    var token = "";
    if (kw) {
      if (text.indexOf("'" + kw + "'") >= 0) token = "'" + kw + "'";
      else if (text.indexOf("「" + kw + "」") >= 0) token = "「" + kw + "」";
      else if (text.indexOf(kw) >= 0) token = kw;
    }
    function addPlain(part) {
      if (!part) return;
      var re = /게이지\s*\d+\s*배!?/g, last = 0, m;
      while ((m = re.exec(part)) !== null) {
        if (m.index > last) inner.appendChild(document.createTextNode(part.slice(last, m.index)));
        var b = document.createElement("b"); b.className = "cg-preview__gold"; b.textContent = m[0];
        inner.appendChild(b);
        last = m.index + m[0].length;
        if (!m[0].length) re.lastIndex++;
      }
      if (last < part.length) inner.appendChild(document.createTextNode(part.slice(last)));
    }
    var at = token ? text.indexOf(token) : -1;
    if (at >= 0) {
      addPlain(text.slice(0, at));
      var k = document.createElement("b"); k.className = "cg-preview__kw"; k.textContent = token;
      inner.appendChild(k);
      addPlain(text.slice(at + token.length));
    } else addPlain(text);
  }

  function cgQuickMark() {
    var g = cgGoalValue(), p = cgPointsValue();
    var qs = document.querySelectorAll("[data-cg-goal]");
    for (var i = 0; i < qs.length; i++) qs[i].classList.toggle("is-on", Number(qs[i].getAttribute("data-cg-goal")) === g);
    qs = document.querySelectorAll("[data-cg-points]");
    for (var j = 0; j < qs.length; j++) qs[j].classList.toggle("is-on", Number(qs[j].getAttribute("data-cg-points")) === p);
  }

  function cgFillInputs(g) {
    g = g || {};
    if ($("cgGoal") && document.activeElement !== $("cgGoal")) $("cgGoal").value = String(cgNum(g.goal, CG_GOAL_DEF, 1, 10000));
    if ($("cgPoints") && document.activeElement !== $("cgPoints")) $("cgPoints").value = String(cgNum(g.bonus_points != null ? g.bonus_points : g.gauge_reward_points, CG_POINTS_DEF, 100, 100000));
    if ($("cgKeyword") && document.activeElement !== $("cgKeyword")) $("cgKeyword").value = String(g.keyword == null ? CG_KW_DEF : g.keyword);
    if ($("cgMult") && document.activeElement !== $("cgMult")) $("cgMult").value = String(cgNum(g.multiplier, CG_MULT_DEF, 1, 10));
    if ($("cgMission") && document.activeElement !== $("cgMission")) $("cgMission").value = String(g.mission_text == null ? "" : g.mission_text);
    cgQuickMark();
    cgPaintPreview();
  }

  function cgStatusText(g) {
    g = g || {};
    return "게이지 " + (Number(g.score) || 0) + " / " + cgNum(g.goal, CG_GOAL_DEF, 1, 10000) +
      " · " + (Number(g.cycle_no) || 1) + "번째 판" +
      (g.last_fired_at ? " · 마지막 발동 " + seTimeText(g.last_fired_at) : "");
  }

  function cgRender(g) {
    cgState.gauge = g && typeof g === "object" ? g : {};
    cgPaintNow(cgState.gauge);
    cgFillInputs(cgState.gauge);
    cgSetState("is-on", cgStatusText(cgState.gauge));
  }

  function loadChatEventGauge() {
    var st = store();
    if (!st || !st.chatEventAdminState) {
      cgSetState("is-err", "게이지 기능을 쓸 수 없습니다 — store.js 를 새로 배포해 주세요.");
      return Promise.resolve(null);
    }
    if (!dbMode()) {
      cgSetState("is-err", "DB 연동 후에 쓸 수 있습니다(지금은 테스트 모드).");
      return Promise.resolve(null);
    }
    cgSetState("", "설정을 불러오는 중…");
    return st.chatEventAdminState()
      .then(function (data) {
        var g = data && data.gauge ? data.gauge : null;
        if (!g) { cgSetState("is-err", "게이지 설정을 불러오지 못했습니다 — DB 패치(supabase-patch-chat-event-gauge-20261222.sql)가 적용됐는지 확인해 주세요."); return null; }
        cgState.loadedAt = Date.now();
        cgRender(g);
        return g;
      })
      .catch(function (err) {
        cgSetState("is-err", "게이지 설정을 불러오지 못했습니다: " + ((err && err.message) || "오류"));
        return null;
      });
  }

  function saveChatEventGauge() {
    var st = store();
    if (!st || !st.setChatEventGauge) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    if (cgState.busy) return;
    var goal = cgGoalValue(), pts = cgPointsValue(), mult = cgMultValue();
    var kw = cgKeywordValue(), mission = cgMissionValue();
    if ($("cgGoal")) $("cgGoal").value = String(goal);
    if ($("cgPoints")) $("cgPoints").value = String(pts);
    if ($("cgMult")) $("cgMult").value = String(mult);
    if ($("cgKeyword")) $("cgKeyword").value = kw;
    if ($("cgMission")) $("cgMission").value = mission;
    var msg = "게이지 설정을 저장할까요?\n\n"
      + "· 목표 채팅 수: " + cgFmt(goal) + " 채팅\n"
      + "· 보너스 룰렛 당첨 포인트: " + cgFmt(pts) + "P\n"
      + (kw ? "· 2배 키워드: '" + kw + "' — 키워드 채팅은 게이지 +" + mult + "배\n" : "· 2배 키워드: 없음 (키워드 미션 미표시)\n")
      + "· 미션 멘트: " + (mission ? mission : "기본 문구 (⚡ 지금 '" + (kw || "키워드") + "' 치면 게이지 " + mult + "배!)") + "\n"
      + "· 지금 게이지 점수는 그대로 두고, 다음 채팅부터 새 설정으로 셉니다.";
    if (!window.confirm(msg)) return;
    cgState.busy = true;
    if ($("cgSaveBtn")) { $("cgSaveBtn").disabled = true; $("cgSaveBtn").textContent = "저장 중"; }
    st.setChatEventGauge({ goal: goal, points: pts, keyword: kw, multiplier: mult, mission_text: mission })
      .then(function () {
        cgState.busy = false;
        if ($("cgSaveBtn")) { $("cgSaveBtn").disabled = false; $("cgSaveBtn").textContent = "저장"; }
        cgHint("저장했습니다 — 오버레이 게이지·미션에 3초 안에 반영됩니다.");
        toast("게이지 설정 저장 · 목표 " + cgFmt(goal) + " · 보너스 " + cgFmt(pts) + "P", "ok");
        return loadChatEventGauge();
      })
      .catch(function (err) {
        cgState.busy = false;
        if ($("cgSaveBtn")) { $("cgSaveBtn").disabled = false; $("cgSaveBtn").textContent = "저장"; }
        cgHint("저장하지 못했습니다: " + ((err && err.message) || "알 수 없는 오류"));
        toast("게이지 설정 저장 실패", "err");
      });
  }

  function resetChatEventGauge() {
    var st = store();
    if (!st || !st.resetChatEventGauge) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    if (cgState.busy) return;
    var cur = cgState.gauge || {};
    if (!window.confirm("지금 게이지를 0으로 수동 리셋할까요?\n\n· 지금 " + (Number(cur.score) || 0) + " / " + (Number(cur.goal) || CG_GOAL_DEF) + " 채팅\n· 룰렛은 돌리지 않고 게이지와 이번 판 참여 점수만 0으로 지웁니다.\n· 다음 채팅부터 새 판으로 셉니다.")) return;
    cgState.busy = true;
    if ($("cgResetBtn")) { $("cgResetBtn").disabled = true; $("cgResetBtn").textContent = "리셋 중"; }
    st.resetChatEventGauge()
      .then(function (res) {
        cgState.busy = false;
        if ($("cgResetBtn")) { $("cgResetBtn").disabled = false; $("cgResetBtn").textContent = "게이지 수동 리셋"; }
        cgHint("게이지를 0으로 리셋했습니다 — " + (res && res.cycle_no ? res.cycle_no + "번째 판" : "새 판") + "부터 다시 셉니다.");
        toast("게이지 수동 리셋 완료", "ok");
        return loadChatEventGauge();
      })
      .catch(function (err) {
        cgState.busy = false;
        if ($("cgResetBtn")) { $("cgResetBtn").disabled = false; $("cgResetBtn").textContent = "게이지 수동 리셋"; }
        cgHint("리셋하지 못했습니다: " + ((err && err.message) || "알 수 없는 오류"));
        toast("게이지 리셋 실패", "err");
      });
  }

  function wireChatEventGauge() {
    if (!$("chatGaugePanel")) return;
    document.addEventListener("click", function (e) {
      var q = e.target.closest("[data-cg-goal]");
      if (q) { if ($("cgGoal")) $("cgGoal").value = q.getAttribute("data-cg-goal"); cgQuickMark(); cgPaintPreview(); return; }
      q = e.target.closest("[data-cg-points]");
      if (q) { if ($("cgPoints")) $("cgPoints").value = q.getAttribute("data-cg-points"); cgQuickMark(); cgPaintPreview(); return; }
      if (e.target.closest("#cgSaveBtn")) { saveChatEventGauge(); return; }
      if (e.target.closest("#cgResetBtn")) { resetChatEventGauge(); return; }
      if (e.target.closest("#cgReloadBtn")) { loadChatEventGauge(); loadChatEvent(); return; }
    });
    ["cgGoal", "cgPoints", "cgKeyword", "cgMult", "cgMission"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener("input", function () { cgQuickMark(); cgPaintPreview(); });
      el.addEventListener("blur", function () {
        if (id === "cgGoal") el.value = String(cgGoalValue());
        if (id === "cgPoints") el.value = String(cgPointsValue());
        if (id === "cgMult") el.value = String(cgMultValue());
        cgQuickMark(); cgPaintPreview();
      });
    });
    setInterval(function () {
      if (loggedIn() && dbMode() && adminTab === "event" && !document.hidden && !cgState.busy) {
        var st = store();
        if (st && st.chatEventAdminState) {
          st.chatEventAdminState().then(function (data) {
            var g = data && data.gauge;
            if (!g || cgState.busy) return;
            cgState.gauge = g;
            cgPaintNow(g);
            cgSetState("is-on", cgStatusText(g));
          }).catch(function () {});
        }
      }
    }, 10000);
  }

  /* ── 이벤트 ───────────────────────────────────────────── */
  /* ── 이벤트 탭 맨 위 — 이벤트별 필터 (전체 · 적립금 · 게이지 · 채팅 · 창파 · 배너) ──
     누른 칩에 해당하는 섹션만 남기고 나머지 섹션·구분 헤드(.admin-sec-head)는 hidden 으로 숨깁니다.
     DOM 을 자우거나 다시 그리지 않기 때문에 폴링·저장·지급·타이머는 그대로 돌아갑니다. */
  var EV_FILTER_MAP = {
    all: null, /* 전체 — 모든 섹션과 구분 헤드 표시 */
    grant: ["seGrant"],
    gauge: ["chatGaugePanel"],
    chat: ["chatEventPanel", "eventHeightPanel"],
    sirf: ["screenEventPanel"],
    banner: ["topbarPanel"],
  };

  function applyEventFilter(key) {
    var pane = document.querySelector('[data-admin-pane="event"]');
    if (!pane) return;
    var k = Object.prototype.hasOwnProperty.call(EV_FILTER_MAP, key) ? key : "all";
    var show = EV_FILTER_MAP[k];
    var secs = pane.querySelectorAll("section.panel[id]");
    for (var i = 0; i < secs.length; i++) {
      secs[i].hidden = !!show && show.indexOf(secs[i].id) === -1;
    }
    var heads = pane.querySelectorAll(".admin-sec-head");
    for (var j = 0; j < heads.length; j++) heads[j].hidden = !!show;
    var chips = pane.querySelectorAll("[data-ev-filter]");
    for (var c = 0; c < chips.length; c++) {
      var on = chips[c].getAttribute("data-ev-filter") === k;
      chips[c].setAttribute("aria-pressed", on ? "true" : "false");
      if (on) chips[c].classList.add("is-on");
      else chips[c].classList.remove("is-on");
    }
  }

  function wire() {
    /* ── 탭 (주문 관리 · 상품 관리 · 회원 관리 · 이벤트 · 입금 로그) ── */
    document.addEventListener("click", function (e) {
      var tab = e.target.closest("[data-admin-tab]");
      if (!tab) return;
      e.preventDefault();
      setAdminTab(tab.getAttribute("data-admin-tab"));
    });

    /* ── 이벤트 탭 이벤트별 필터 (전체 · 적립금 · 게이지 · 채팅 · 창파 · 배너) ── */
    var evFilterPane = document.querySelector('[data-admin-pane="event"]');
    if (evFilterPane) {
      evFilterPane.addEventListener("click", function (e) {
        var chip = e.target.closest("[data-ev-filter]");
        if (!chip) return;
        e.preventDefault();
        applyEventFilter(chip.getAttribute("data-ev-filter"));
      });
      applyEventFilter("all");
    }

    /* 주소의 해시가 바뀌면(뒤로가기·주소 직접 입력) 그 탭으로 이동합니다. */
    window.addEventListener("hashchange", function () {
      var key = tabFromHash();
      if (key && key !== adminTab) setAdminTab(key);
    });

    /* ── 이메일 + 비밀번호 로그인 ── */
    $("loginForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var email = ($("adminEmail").value || "").trim();
      var pw = $("adminPassword").value || "";
      if (!email) {
        setLockMessage("관리자 이메일을 입력해 주세요.");
        $("adminEmail").focus();
        return;
      }
      if (!pw) {
        setLockMessage("비밀번호를 입력해 주세요.");
        $("adminPassword").focus();
        return;
      }
      doLogin(email, pw);
    });

    /* ── 창파나이트 출몰 이벤트 ([이벤트] 탭) ── */
    if ($("seSwitch")) {
      $("seSwitch").addEventListener("click", function () {
        var on = $("seSwitch").getAttribute("aria-checked") === "true";
        $("seSwitch").setAttribute("aria-checked", on ? "false" : "true");
        $("seSwitchState").textContent = on ? "OFF" : "ON";
      });
    }
    if ($("seSaveBtn")) $("seSaveBtn").addEventListener("click", saveScreenEvent);
    if ($("seTestBtn")) $("seTestBtn").addEventListener("click", triggerScreenEvent);
    if ($("seCopyBtn")) $("seCopyBtn").addEventListener("click", copyOverlayUrl);
    if ($("seReloadBtn")) $("seReloadBtn").addEventListener("click", function () { loadScreenEvent(); });
    if ($("seWCrown")) {
      $("seWCrown").addEventListener("input", seOddsSum);
      $("seWCrown").addEventListener("blur", function () {
        $("seWCrown").value = String(seCrownPct());
        seOddsSum();
      });
    }
    if ($("sePCrown")) {
      $("sePCrown").addEventListener("input", seOddsSum);
      $("sePCrown").addEventListener("blur", function () {
        $("sePCrown").value = String(sePtNum("sePCrown", SE_POINT_DEF.crown));
        seOddsSum();
      });
    }
    /* 간격·유지 시간은 5~3600초 / 3~120초 밖으로 나가면 저장할 때 정리한다 */
    ["seInterval", "seDuration"].forEach(function (id) {
      var elx = $(id);
      if (!elx) return;
      elx.addEventListener("blur", function () {
        var n = parseInt(String(elx.value || "").replace(/[^0-9]/g, ""), 10);
        if (!isFinite(n)) n = id === "seInterval" ? 60 : 10;
        if (id === "seInterval") n = Math.min(3600, Math.max(5, n));
        else n = Math.min(120, Math.max(3, n));
        elx.value = String(n);
      });
    });

    /* ── 🔔 구독 인증 적립금 지급 (#seGrant) · 🦆 창파나이트 적립금 지급 (#sgSirf*) ── */
    wireGrantCtl(subGrantCtl, '[data-se-grant-chip="sub"]', "data-se-grant-chip");
    wireGrantCtl(sirfGrantCtl, "[data-sg-sirf-chip]", "data-sg-sirf-chip");
    if ($("seGrantSubDefaultSave")) $("seGrantSubDefaultSave").addEventListener("click", seSubSaveDefault);
    if ($("seGrantSubDefault")) {
      $("seGrantSubDefault").addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); seSubSaveDefault(); }
      });
    }

    /* ── 📌 상단 배너 두께 조절 ── */
    if ($("tbRange")) {
      $("tbRange").addEventListener("input", function () { tbSetDraft($("tbRange").value); });
    }
    if ($("tbNum")) {
      $("tbNum").addEventListener("input", function () {
        var raw = String($("tbNum").value || "").replace(/[^0-9]/g, "");
        if (!raw) return;   /* 입력 중(빈 칸)에는 건드리지 않는다 */
        var n = parseInt(raw, 10);
        if (n < TB_MIN || n > TB_MAX) return;   /* 범위 밖은 입력 중 그대로 두고 blur 에서 보정 */
        tbSetDraft(n);
      });
      $("tbNum").addEventListener("blur", function () { tbSetDraft($("tbNum").value); });
    }
    document.addEventListener("click", function (e) {
      var q = e.target.closest("[data-tb-quick]");
      if (q) { tbSetDraft(q.getAttribute("data-tb-quick")); return; }
      if (e.target.closest("#tbSaveBtn")) saveTopbarHeight();
      else if (e.target.closest("#tbReloadBtn")) loadTopbarHeight();
    });
    window.addEventListener("resize", function () {
      var r = $("tbRange");
      if (r && tbCfg) tbPaintPreview(tbClamp(r.value));
    });

    /* ── 🎁 채팅 이벤트 높이 조절 ── */
    if ($("evhRange")) {
      $("evhRange").addEventListener("input", function () { evhSetDraft($("evhRange").value); });
    }
    if ($("evhNum")) {
      $("evhNum").addEventListener("input", function () {
        var raw = String($("evhNum").value || "").replace(/[^0-9]/g, "");
        if (!raw) return;   /* 입력 중(빈 칸)에는 건드리지 않는다 */
        var n = parseInt(raw, 10);
        if (n < EVH_MIN || n > EVH_MAX) return;   /* 범위 밖은 입력 중 그대로 두고 blur 에서 보정 */
        evhSetDraft(n);
      });
      $("evhNum").addEventListener("blur", function () { evhSetDraft($("evhNum").value); });
    }
    document.addEventListener("click", function (e) {
      var q = e.target.closest("[data-evh-quick]");
      if (q) { evhSetDraft(q.getAttribute("data-evh-quick")); return; }
      if (e.target.closest("#evhSaveBtn")) saveEventOverlayHeight();
      else if (e.target.closest("#evhReloadBtn")) loadEventOverlayHeight();
    });
    window.addEventListener("resize", function () {
      var r = $("evhRange");
      if (r && evhCfg) evhPaintPreview(evhClamp(r.value));
    });

    /* ── 🎯 채팅 게이지 보너스 룰렛 ── */
    wireChatEventGauge();

    /* ── 로그아웃 / (테스트 모드) 잠금 ── */
    $("logoutBtn").addEventListener("click", doLogout);
    $("logoutInline").addEventListener("click", doLogout);

    /* ── 테스트 모드 전용: 로그인 없이 열기 ── */
    $("demoOpenBtn").addEventListener("click", function () {
      var s = store();
      if (s && s.unlock()) showApp(null);
    });

    $("orderFilter").addEventListener("click", function (e) {
      var chip = e.target.closest(".chip");
      if (!chip) return;
      /* 탭은 바로 바뀌어 보이게 그리고, 뒤에서 최신 주문을 다시 불러옵니다.
         방금 받아 온 목록이면 그대로 쓰고(깜빡임 방지), 다시 누르면 새로 받습니다. */
      applyOrderFilter(chip.getAttribute("data-status"));
    });

    /* ── 상단 요약 카드 점수 (2026-12-15) ──
       입금완료 · 배송준비중 · 개봉완료 카드를 누르면 아래 주문 목록이 그 상태로 걸러지고
       새로고침 버튼과 같이 최신 주문을 다시 받아 옵니다.
       확정 매출 합계 카드를 누르면 기간별 매출 창이 열립니다. */
    var stats = document.querySelector(".admin-stats");
    if (stats) stats.addEventListener("click", function (e) {
      var card = e.target.closest("[data-stat-filter]");
      if (!card) return;
      applyOrderFilter(card.getAttribute("data-stat-filter"), { scroll: true, resetDates: true, refresh: true });
    });
    if ($("statRevenueCard")) $("statRevenueCard").addEventListener("click", openRevModal);
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-close-rev]")) closeRevModal();
    });
    document.addEventListener("keydown", function (e) {
      var modal = $("revModal");
      if (e.key === "Escape" && modal && !modal.hidden) closeRevModal();
    });
    if ($("revQuick")) $("revQuick").addEventListener("click", function (e) {
      var chip = e.target.closest("[data-rev-range]");
      if (!chip) return;
      pickRevPreset(chip.getAttribute("data-rev-range"));
    });
    if ($("revFrom")) $("revFrom").addEventListener("change", onRevManualDate);
    if ($("revTo")) $("revTo").addEventListener("change", onRevManualDate);
    if ($("revTabs")) $("revTabs").addEventListener("click", function (e) {
      var tab = e.target.closest("[data-rev-tab]");
      if (!tab) return;
      revTab = tab.getAttribute("data-rev-tab");
      if ($("revList")) $("revList").scrollTop = 0;
      paintRevModal();
    });

    /* ── 기간 검색 (개봉완료 · 배송완료 · 숨긴 주문) ── */
    $("dateFilter").addEventListener("click", function (e) {
      var chip = e.target.closest(".adate__quick .chip");
      if (!chip) return;
      pickDatePreset(chip.getAttribute("data-range"));
    });
    $("dateReset").addEventListener("click", function () { pickDatePreset("all"); });
    function onManualDate() {
      var from = $("dateFrom").value || "";
      var to = $("dateTo").value || "";
      if (from && to && from > to) { var tmp = from; from = to; to = tmp; }
      dateRange = { preset: "custom", from: from, to: to };
      renderOrders();
    }
    $("dateFrom").addEventListener("change", onManualDate);
    $("dateTo").addEventListener("change", onManualDate);

    $("refreshBtn").addEventListener("click", function () {
      loadOrders();
      renderProducts();
      renderSettings();
      loadEvents();
      toast("새로고침했습니다.", "ok");
    });

    $("eventReloadBtn").addEventListener("click", function () {
      loadEvents();
      toast("자동 입금 로그를 다시 불러왔습니다.", "ok");
    });

    $("stockReloadBtn").addEventListener("click", function () {
      window.APOStore.reload().then(function () { renderProducts(); renderSettings(); loadOrders(); });
      toast("상품을 다시 불러왔습니다.", "ok");
    });

    /* ── 기본 적립률 저장 ── */
    $("pointRateSave").addEventListener("click", savePointRate);
    $("pointRateInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); savePointRate(); }
    });
    if ($("cardPointRateSave")) {
      $("cardPointRateSave").addEventListener("click", saveCardPointRate);
      $("cardPointRateInput").addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); saveCardPointRate(); }
      });
    }
    if ($("cardGradeSave")) {
      $("cardGradeSave").addEventListener("click", saveCardGradeRates);
    }

    /* ── 회원 관리 (적립금 · 차단 번호 · 차단 카카오 · 번호 변경 · 계정 삭제) ── */
    $("blockPhoneBtn").addEventListener("click", blockPhoneFromPanel);
    $("blockPhoneInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); blockPhoneFromPanel(); }
    });
    $("blockReloadBtn").addEventListener("click", function () {
      refreshManageAll().then(function () { toast("차단 목록과 회원 목록을 다시 불러왔습니다.", "ok"); });
    });
    $("kakaoReloadBtn").addEventListener("click", function () {
      loadBlockedKakao().then(function () { toast("차단된 카카오 계정을 다시 불러왔습니다.", "ok"); });
    });
    $("manageReloadBtn").addEventListener("click", function () {
      refreshManageAll().then(function () { toast("회원 목록을 다시 불러왔습니다.", "ok"); });
    });
    $("manageSearchBtn").addEventListener("click", function () {
      commitManageSearch();
    });
    $("manageSearch").addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      commitManageSearch();
    });
    /* 회원 관리 실시간 검색 — [검색] 버튼·엔터 없이 글자를 치거나 지우면(x) 바로바로 거릅니다. */
    $("manageSearch").addEventListener("input", onManageSearchInput);
    $("manageSearch").addEventListener("search", onManageSearchInput);
    $("manageSearch").addEventListener("compositionstart", function () { manageSearchComposing = true; });
    $("manageSearch").addEventListener("compositionend", function () {
      manageSearchComposing = false;
      onManageSearchInput();
    });
    $("blockList").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-unblock-phone]");
      if (!btn) return;
      var row = btn.closest(".blockrow");
      if (row) unblockPhone(row.getAttribute("data-phone"));
    });
    $("kakaoList").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-unblock-kakao]");
      if (!btn) return;
      var row = btn.closest(".blockrow");
      if (row) unblockKakao(row.getAttribute("data-kakao"));
    });
    $("manageList").addEventListener("click", function (e) {
      var row = e.target.closest(".memprow");
      if (!row) return;
      if (e.target.closest("[data-point-toggle]")) {
        var box = row.querySelector(".memprow__ptedit");
        if (!box) return;
        var open = box.hidden;
        box.hidden = !open;
        if (open) {
          var amt = box.querySelector("[data-pt-amount]");
          if (amt) amt.focus();
        }
        return;
      }
      if (e.target.closest("[data-pt-apply]")) { applyMemberPoints(row); return; }
      if (e.target.closest("[data-point-history]")) { loadMemberHistory(row); return; }
      if (e.target.closest("[data-order-hist]")) { loadMemberOrders(row); return; }
      if (e.target.closest("[data-morders-tab]")) { switchMemberOrders(row, e.target.closest("[data-morders-tab]")); return; }
      if (e.target.closest("[data-member-edit]")) { openMemberEdit(row); return; }
      if (e.target.closest("[data-member-save]")) { saveMemberEdit(row); return; }
      if (e.target.closest("[data-phone-block]")) { togglePhoneBlock(row); return; }
      if (e.target.closest("[data-grade-save]")) { saveMemberGrade(row); return; }
      if (e.target.closest("[data-card-rate-save]")) { saveMemberCardRate(row); return; }
      if (e.target.closest("[data-member-delete]")) { deleteMember(row); return; }
    });
    $("manageList").addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      var pt = e.target.closest("[data-pt-amount], [data-pt-memo]");
      if (pt) {
        e.preventDefault();
        var prow = pt.closest(".memprow");
        if (prow) applyMemberPoints(prow);
        return;
      }
      var input = e.target.closest("[data-edit-name], [data-edit-nickname], [data-edit-username], [data-edit-phone], [data-card-rate]");
      if (!input) return;
      e.preventDefault();
      var row = input.closest(".memprow");
      if (!row) return;
      if (input.hasAttribute("data-card-rate")) saveMemberCardRate(row);
      else saveMemberEdit(row);
    });

    /* ── 주문 설정 토글 ── */
    $("requireLoginSwitch").addEventListener("click", toggleRequireLogin);

    /* ── 배송비 설정 저장 ── */
    if ($("shipSaveBtn")) $("shipSaveBtn").addEventListener("click", saveShippingSettings);
    if ($("freeShipInput")) $("freeShipInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); saveShippingSettings(); }
    });

    /* 금액 입력칸([data-comma])은 치는 즉시 천 단위 쉼표 — 단, 친 숫자는 건드리지 않습니다 */
    document.addEventListener("input", function (e) {
      var el = e.target;
      if (!el || !el.matches || !el.matches("[data-comma]")) return;
      if (e.isComposing) return; /* 한글 조합 중에는 값을 다시 쓰지 않음 */
      formatCommaInput(el);
    });
    document.addEventListener("blur", function (e) {
      var el = e.target;
      if (el && el.matches && el.matches("[data-comma]")) formatCommaInput(el, { normalize: true });
    }, true);

    /* ── 배송완료: 택배사 · 송장번호 창 ── */
    if ($("shipForm")) $("shipForm").addEventListener("submit", function (e) {
      e.preventDefault();
      submitShip();
    });
    if ($("shipCompanyInput")) $("shipCompanyInput").addEventListener("change", function () {
      var customMode = this.value === "__custom";
      var wrap = $("shipCompanyCustomWrap");
      if (wrap) wrap.hidden = !customMode;
      if (customMode && $("shipCompanyCustom")) $("shipCompanyCustom").focus();
    });
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-close-ship]")) closeShipModal();
    });
    document.addEventListener("keydown", function (e) {
      var modal = $("shipModal");
      if (e.key === "Escape" && modal && !modal.hidden) closeShipModal();
    });

    /* ── 배송준비중: 힛 개수 선택 창 ── */
    if ($("hitForm")) $("hitForm").addEventListener("submit", function (e) {
      e.preventDefault();
      submitHit();
    });
    if ($("hitSeatPick")) $("hitSeatPick").addEventListener("click", function (e) {
      var b = e.target.closest("[data-hit-seat]");
      if (!b) return;
      toggleHitSeat(b);
    });
    if ($("hitFallbackInput")) $("hitFallbackInput").addEventListener("input", function () {
      paintHitPreview();
      paintHitCombo();
    });
    /* 오리파 2구 이상 한 번에 처리: 체크 변경 → 예상 지급 포인트 미리보기 (꽝 구수는 자동) */
    if ($("hitComboMissChk")) $("hitComboMissChk").addEventListener("change", paintHitCombo);
    /* 당첨 상품 칸에서 Enter 는 줄바꿈·전송이 아니라 키보드만 닫습니다(실수 제출 방지). */
    if ($("hitNoteInput")) $("hitNoteInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); this.blur(); }
    });
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-close-hit]")) closeHitModal();
    });
    document.addEventListener("keydown", function (e) {
      var modal = $("hitModal");
      if (e.key === "Escape" && modal && !modal.hidden) closeHitModal();
    });

    /* ── 당첨 상품 / 배송 메모 창 ── */
    if ($("prizeNoteForm")) $("prizeNoteForm").addEventListener("submit", function (e) {
      e.preventDefault();
      submitPrizeNote();
    });
    if ($("prizeNoteInput")) $("prizeNoteInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); this.blur(); }
    });
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-close-prize]")) closePrizeNoteModal();
    });
    document.addEventListener("keydown", function (e) {
      var modal = $("prizeNoteModal");
      if (e.key === "Escape" && modal && !modal.hidden) closePrizeNoteModal();
    });

    /* ── 상품 미리보기 창: 탭 전환 · 닫기 ── */
    if ($("pvModal")) {
      $("pvModal").addEventListener("click", function (e) {
        if (e.target.closest("[data-close-pv]")) { closePreview(); return; }
        var tab = e.target.closest("[data-pv-tab]");
        if (tab) switchPreviewTab(tab.getAttribute("data-pv-tab"));
      });
    }
    if ($("pvFrame")) {
      $("pvFrame").addEventListener("load", onPreviewFrameLoad);
    }
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closePreview();
    });

    /* 브라우저·폰 뒤로가기 — 미리보기 창이 열려 있으면 창만 닫습니다. */
    window.addEventListener("popstate", function () {
      if (pvHist.ignore > 0) { pvHist.ignore -= 1; return; }
      var modal = $("pvModal");
      if (modal && !modal.hidden) closePreview({ fromPopstate: true });
    });

    /* ── 새 상품 추가 ── */
    $("newProductBtn").addEventListener("click", openNewProduct);
    $("newProductForm").addEventListener("click", function (e) {
      if (e.target.closest("[data-ev-more]")) { toggleEventGroup(e.target.closest("[data-ev-more]")); return; }
      if (e.target.closest("[data-top-hits-fold]")) { toggleTopHitsFold(e.target.closest("[data-top-hits-box]")); return; }
      var npThHead = e.target.closest("[data-top-hits-head]");
      if (npThHead && !e.target.closest('input[type="checkbox"]')) { toggleTopHitsFold(e.target.closest("[data-top-hits-box]")); return; }
      if (e.target.closest("#npCancel")) { closeNewProduct(); return; }
      if (e.target.closest("#npSave")) { saveNewProduct(); return; }
    });
    /* 새 오리파: 재고·시작 번호·당첨 구수를 입력하면 번호판 범위와 꽝 구수·확률이 따라갑니다. */
    $("newProductForm").addEventListener("input", function (e) {
      if (!e.target || (e.target.id !== "npStock" && e.target.id !== "npStartNo" && e.target.id !== "npWinSlots")) return;
      paintNewProductSeatTotal();
      paintWinSlotsNote($("newProductForm"));
    });

    /* ── 상품 행: 수정 열기 · 저장 · 삭제 ── */
    $("stockList").addEventListener("click", function (e) {
      var row = e.target.closest(".prow");
      if (!row) return;

      /* 이벤트 설정 접기/펼치기 · 상위 힛 3 본문 펼치기 */
      if (e.target.closest("[data-ev-more]")) {
        toggleEventGroup(e.target.closest("[data-ev-more]"));
        return;
      }
      if (e.target.closest("[data-top-hits-fold]")) {
        toggleTopHitsFold(e.target.closest("[data-top-hits-box]"));
        return;
      }
      var thHead = e.target.closest("[data-top-hits-head]");
      if (thHead && !e.target.closest('input[type="checkbox"]')) {
        toggleTopHitsFold(e.target.closest("[data-top-hits-box]"));
        return;
      }

      if (e.target.closest("[data-top-hit-move]")) {
        topHitMove(e.target.closest("[data-top-hit-move]"));
        return;
      }
      if (e.target.closest("[data-top-hit-clear]")) {
        topHitSetPick(e.target.closest("[data-top-hit]"), "");
        return;
      }
      if (e.target.closest("[data-top-hit-pick]")) {
        topHitPick(e.target.closest("[data-top-hit-pick]"));
        return;
      }
      if (e.target.closest("[data-hit-reward-add]")) {
        var hrBox = e.target.closest("[data-hit-reward-box]");
        var hrList = hrBox ? hrBox.querySelector("[data-hit-reward-list]") : null;
        if (hrBox && hrList) {
          var curItems = collectHitRewardItems(hrBox);
          var lastIt = curItems[curItems.length - 1] || { nth: 1, amount: 10000 };
          hrList.insertAdjacentHTML("beforeend", hitRewardRowMarkup({ nth: lastIt.nth + 2, amount: lastIt.amount }, true));
          refreshHitRewardDelButtons(hrBox);
          syncHitRewardAutoText(hrBox);
        }
        return;
      }
      if (e.target.closest("[data-hit-reward-del]")) {
        var hrBox2 = e.target.closest("[data-hit-reward-box]");
        var hrRow = e.target.closest("[data-hit-reward-row]");
        if (hrBox2 && hrRow && hrBox2.querySelectorAll("[data-hit-reward-row]").length > 1) {
          hrRow.remove();
          refreshHitRewardDelButtons(hrBox2);
          syncHitRewardAutoText(hrBox2);
        }
        return;
      }
      if (e.target.closest("[data-move]")) {
        var mv = e.target.closest("[data-move]");
        moveProduct(row.getAttribute("data-id"), mv.getAttribute("data-move"));
        return;
      }
      if (e.target.closest("[data-round-reset]")) {
        askResetRound(row.getAttribute("data-id"), row);
        return;
      }
      if (e.target.closest("[data-bonus-reset]")) {
        askBonusReset(row.getAttribute("data-id"), row);
        return;
      }
      if (e.target.closest("[data-edit-toggle]")) {
        var box = row.querySelector(".prow__edit");
        var open = box.hidden;
        box.hidden = !open;
        if (open) {
          /* 상품명 칸에 자동 포커스를 넣지 않습니다.
             (폰에서 [수정]만 눌러도 키보드가 올라와 폼이 가려지던 문제, 2026-12-15)
             대신 폼이 화면 밖에서 열려 '아무 일도 안 일어난 것처럼' 보이지 않도록,
             폼이 잘 안 보일 때만 위쪽으로 부드럽게 스크롤해 줍니다 — 포커스는 주지 않습니다. */
          try {
            var fTop = box.getBoundingClientRect().top;
            var vh = window.innerHeight || 0;
            if (fTop > vh - 160) window.scrollBy({ top: fTop - 96, behavior: "smooth" });
          } catch (err) { /* 무시 */ }
          /* 오리파만: 번호판 현황 불러오기 */
          var typeSel = box.querySelector('[data-field="type"]');
          toggleOripaBox(box, !!typeSel && typeSel.value === "oripa");
          paintRowSeatTotal(row);
          paintWinSlotsNote(row);
          syncEventGroup(box);
          if (!typeSel || typeSel.value === "oripa") {
            if (typeSel) typeSel.value = typeSel.value || "oripa";
            loadSeatMap(box, row.getAttribute("data-id"));
          }
        }
        return;
      }
      if (e.target.closest("[data-quick-unhide]")) { quickToggleHide(row, false); return; }
      if (e.target.closest("[data-quick-hide]")) { quickToggleHide(row, true); return; }
      if (e.target.closest("[data-quick-delete]")) { deleteProductRow(row); return; }
      if (e.target.closest("[data-product-save]")) { saveProductRow(row); return; }
      if (e.target.closest("[data-product-delete]")) { deleteProductRow(row); return; }

      /* 대표 사진 썸네일·[✏️ 편집] → X · SOLD OUT 편집 창 */
      var edBtn = e.target.closest("[data-photo-edit]");
      if (edBtn) { openPhotoEditor(row); return; }

      /* 상품 사진·이름·[👁 손님 화면 보기] 를 누르면 손님이 보는 화면을 그대로 띄웁니다.
         ([▲][▼][수정][숨김] 같은 버튼은 위에서 먼저 잡아 원래 동작 그대로입니다.) */
      var peekBtn = e.target.closest("[data-pv-open]");
      if (peekBtn) { openPreview(peekBtn.getAttribute("data-pv-open"), peekBtn); return; }
      if (e.target.closest(".prow__topbtns .btn")) return;
      if (e.target.closest(".prow__thumb, .prow__meta, .prow__title, .prow__foot")) {
        openPreview(row.getAttribute("data-id"), e.target.closest(".prow__thumb, .prow__meta"));
        return;
      }
    });

    /* 상품 수정 폼: 재고·시작 번호를 고치면 번호판 범위 안내가 바로 바뀝니다.
       오리파는 [재고]와 [총 구수(번호판)]를 서로 같은 값으로 맞춰 줍니다
       — 하나만 치면 다른 칸도 따라 바뀝니다(화면에 바로 보이고, 저장할 때도 같이 저장). */
    $("stockList").addEventListener("input", function (e) {
      var row = e.target.closest(".prow");
      if (!row) return;
      var f = e.target.getAttribute && e.target.getAttribute("data-field");
      if (f !== "stock" && f !== "oripa_start_no" && f !== "total_slots" && f !== "oripa_win_slots") return;
      if (f === "stock" || f === "total_slots") {
        var typeSel = row.querySelector('[data-field="type"]');
        if (typeSel && typeSel.value === "oripa") {
          var stockIn = row.querySelector('[data-field="stock"]');
          var slotsIn = row.querySelector('[data-field="total_slots"]');
          var other = f === "stock" ? slotsIn : stockIn;
          /* 값을 직접 넣으면 input 이벤트가 다시 나지 않으므로 서로를 부르는 무한 반복은 없습니다. */
          if (other && other.value !== e.target.value) other.value = e.target.value;
        }
      }
      paintRowSeatTotal(row);
      paintWinSlotsNote(row);
    });

    /* 꽝 구수 입력 → 지급 예정 적립금 미리보기 */
    document.addEventListener("input", function (e) {
      var input = e.target.closest("[data-miss-slots]");
      if (!input) return;
      var card = input.closest(".aorder");
      var preview = card ? card.querySelector("[data-miss-preview]") : null;
      if (!preview || !card) return;
      var order = null;
      orders.forEach(function (o) { if (o.order_no === card.getAttribute("data-no")) order = o; });
      var slots = Number(String(input.value).replace(/[^0-9]/g, "")) || 0;
      preview.textContent = " = " + pts(order ? missPointsFor(order, slots) : slots * 1000);
    });

    /* 사진 선택(input type=file) — 목록이 다시 그려저도 듣도록 문서에 위임 */
    document.addEventListener("change", function (e) {
      var input = e.target.closest("[data-photo-input]");
      if (!input) return;
      handlePhoto(input);
    });


    /* 상위 힛 3 — 당첨자 회원 실시간 검색
       한글 조합 중(e.isComposing)에도 input 이벤트마다 바로 검색합니다.
       compositionend 는 조합이 끝난 최종 글자를 한 번 더 확인하는 용도이고,
       같은 검색어로 이미 예약·진행·완료됐으면 onTopHitSearchInput 안에서 중복 요청을 거릅니다. */
    $("stockList").addEventListener("input", function (e) {
      if (e.target && e.target.closest && e.target.closest("[data-top-hit-search]")) {
        onTopHitSearchInput(e.target);
      }
    });
    $("stockList").addEventListener("compositionend", function (e) {
      if (e.target && e.target.closest && e.target.closest("[data-top-hit-search]")) {
        onTopHitSearchInput(e.target);
      }
    });

    /* 선착순 적립금·힛 적립금: 포인트·판매가·번째를 고치면 안내가 바로 바뀝니다. */
    $("stockList").addEventListener("input", function (e) {
      var f = e.target.getAttribute && e.target.getAttribute("data-field");
      var scope = e.target.closest(".prow__edit");
      if (!scope) return;
      if (f === "bonus_points" || f === "price") {
        paintBonusPct(scope);
      } else if (f === "oripa_hit_reward_nth" || f === "oripa_hit_reward_amount") {
        syncHitRewardAutoText(scope);
      }
    });

    /* 유형을 바꾸면 오리파 번호판 설정칸을 보이고 감춥니다. */
    document.addEventListener("change", function (e) {
      var missToggle = e.target.closest("[data-miss-toggle]");
      if (missToggle) { syncMissToggle(missToggle); syncEventGroup(missToggle.closest("[data-ev-group]")); return; }
      var hitRewardToggle = e.target.closest("[data-hit-reward-toggle]");
      if (hitRewardToggle) { syncHitRewardToggle(hitRewardToggle); syncEventGroup(hitRewardToggle.closest("[data-ev-group]")); return; }
      var bonusToggle = e.target.closest("[data-bonus-toggle]");
      if (bonusToggle) { syncBonusToggle(bonusToggle); paintBonusPct(bonusToggle.closest(".prow__edit")); syncEventGroup(bonusToggle.closest("[data-ev-group]")); return; }
      var topHitsToggle = e.target.closest("[data-top-hits-toggle]");
      if (topHitsToggle) { syncEventGroup(topHitsToggle.closest("[data-ev-group]")); return; }
      var sel = e.target.closest('[data-field="type"], #npType');
      if (!sel) return;
      var scope = sel.closest(".prow__edit") || e.target.closest("#newProductForm") || document;
      toggleOripaBox(scope, sel.value === "oripa");
      if (sel.id === "npType") paintNewProductSeatTotal();
      paintWinSlotsNote(scope.querySelector("#npWinSlots") ? $("newProductForm") : (sel.closest(".prow") || scope));
      if (sel.value === "oripa" && scope !== document) {
        var id = scope.getAttribute ? scope.getAttribute("data-id") : "";
        if (id) loadSeatMap(scope, id);
      }
    });

    $("orderList").addEventListener("click", function (e) {
      var delBtn = e.target.closest("[data-del-order]");
      if (delBtn) {
        askDeleteOrder(delBtn.getAttribute("data-del-order"));
        return;
      }
      var missBtn = e.target.closest("[data-miss-award]");
      if (missBtn) {
        askMissAward(missBtn);
        return;
      }
      var resultBtn = e.target.closest("[data-oripa-result]");
      if (resultBtn) {
        askSetResult(resultBtn);
        return;
      }
      var prizeBtn = e.target.closest("[data-prize-edit]");
      if (prizeBtn) {
        openPrizeNoteModal(prizeBtn.getAttribute("data-prize-edit"));
        return;
      }
      var cardBtn = e.target.closest("[data-card-cancel]");
      if (cardBtn) {
        askCardCancel(cardBtn.getAttribute("data-card-cancel"));
        return;
      }
      var btn = e.target.closest("[data-act]");
      if (!btn) return;
      var act = btn.getAttribute("data-act");
      var no = btn.getAttribute("data-no");
      if (act === "hide") { toggleOrderHidden(no, true); return; }
      if (act === "unhide") { toggleOrderHidden(no, false); return; }
      if (act === "reopen") { askReopen(no); return; }
      if (act === "backprep") { askBackPreparing(no); return; }
      changeStatus(no, act);
    });

    /* ── 상품 필터 칩 (종목 · 유형) ── */
    $("productTypeFilter").addEventListener("click", function (e) {
      var chip = e.target.closest("[data-ptype]");
      if (!chip) return;
      productTypeFilter = chip.getAttribute("data-ptype") || "all";
      renderProducts();
    });

    /* ── 상세 설명 블록 에디터 (추가 · 이동 · 삭제 · 사진) ── */
    document.addEventListener("click", function (e) {
      var add = e.target.closest("[data-desc-add]");
      if (add) {
        addDescBlock(add.closest("[data-desc-editor]"), add.getAttribute("data-desc-add"));
        return;
      }
      var editor = e.target.closest("[data-desc-editor]");
      if (!editor) return;
      var pick = e.target.closest("[data-block-pick]");
      if (pick) {
        var blk = pick.closest("[data-block]");
        var fileIn = blk ? blk.querySelector("[data-block-file]") : null;
        if (fileIn) fileIn.click();
        return;
      }
      var move = e.target.closest("[data-desc-move]");
      if (move) {
        moveDescBlock(editor, move.closest("[data-block]"), Number(move.getAttribute("data-desc-move")) || 0);
        return;
      }
      if (e.target.closest("[data-desc-del]")) {
        var delBlock = e.target.closest("[data-block]");
        if (delBlock && delBlock.parentNode) {
          delBlock.parentNode.removeChild(delBlock);
          refreshDescEmpty(editor);
        }
      }
    });
    document.addEventListener("change", function (e) {
      var fileIn = e.target.closest("[data-block-file]");
      if (fileIn) { uploadDescPhoto(fileIn); return; }
      var urlIn = e.target.closest("[data-block-url]");
      if (urlIn) renderDescPhotoPreview(urlIn.closest("[data-block]"));
    });

    $("stockList").addEventListener("keydown", function (e) {
      /* 상품 이름 칸에서 Enter·스페이스 → 손님 화면 미리보기 */
      var metaBtn = e.target.closest(".prow__meta[role='button']");
      if (metaBtn && (e.key === "Enter" || e.key === " " || e.key === "Spacebar")) {
        e.preventDefault();
        var metaRow = metaBtn.closest(".prow");
        if (metaRow) openPreview(metaRow.getAttribute("data-id"), metaBtn);
        return;
      }
      if (e.key !== "Enter") return;
      var input = e.target.closest("[data-field]");
      if (!input) return;
      e.preventDefault();
      var row = input.closest(".prow");
      if (row) saveProductRow(row);
    });

    /* 상품 목록은 'products' 이벤트로 통째로 다시 그립니다.
       단, 카드 안의 초기화·복구 버튼이 도는 동안(productsRenderLock)에는 그리지 않습니다. */
    window.addEventListener("apo:products", function () {
      if (productsRenderLock > 0) return;
      renderProducts();
    });
    window.addEventListener("apo:settings", renderSettings);
    window.addEventListener("apo:points", function () {
      /* 적립금이 바뀌면 회원 관리 화면의 보유 적립금을 최신으로 맞춥니다. */
      if (adminTab === "manage" || manageMembers.length) loadManage();
    });

    /* 다른 탭(손님 화면)에서 주문이 들어오면 자동 반영 */
    window.addEventListener("storage", function (e) {
      if (!e.key || e.key.indexOf("apo.") !== 0) return;
      if (!loggedIn()) return;
      loadOrders();
      loadEvents();
    });

    /* 30분 채팅 이벤트 패널 */
    wireChatEvent();
    wireDelMemberModal();
    wirePhotoEditor();
  }

  /* ============================================================
     30분 게릴라 채팅 이벤트 (일반 채팅 자동응모) — 응모 현황 · 회차 시작 · 추첨
     · 유튜브 일반 채팅을 읽어 표(ticket)로 셉니다. 제외 없이 모든 채팅 인정 — 1글자·ㅋㅋ·같은 말 연속까지 세고 빈 메시지만 뺍니다.
     ============================================================ */
  var chatEvent = { data: null, at: 0, loading: false, busy: false, error: "", result: null, resultKind: "", hint: false };

  /* 회차 시간(분) — 관리자가 직접 정한다(1~180, 기본 30).
     · touched: 입력창을 사장님이 직접 만졌는지 — 폴링이 입력값을 덮어쓰지 않게.
     · saved: DB(chat_event_config)에 저장된 기본값(다음 회차부터 적용). */
  var ceMin = { touched: false, saved: 30, saving: false };

  var CE_MIN_MIN = 1;
  var CE_MIN_MAX = 180;
  var CE_MIN_DEF = 30;

  /* 당첨 포인트(P) — 회차 시간과 같은 규칙으로 사장님이 직접 정한다(100~100,000, 기본 5,000).
     · touched: 입력창을 직접 만졌는지 — 폴링이 입력값을 덮어쓰지 않게.
     · saved: DB(chat_event_config.reward_points)에 저장된 기본값(다음 회차부터 적용). */
  var cePrize = { touched: false, saved: 5000, saving: false };

  var CE_PRIZE_MIN = 100;
  var CE_PRIZE_MAX = 100000;
  var CE_PRIZE_DEF = 5000;

  /* 최소 인원(명) — 회차 시간·금액과 달리 '규칙'이라 저장하면 지금 회차부터 바로 적용된다(1~50, 기본 1).
     · 이 인원이 모이기 전에는 추첨하지 않고 응모자를 유지한 채 타이머를 다시 시작한다.
     · 참여자(추첨 가능) 1명 이상이면 꽝 없이 그중 1명이 당첨된다(2명이면 2칸 룰렛). */
  var cePpl = { touched: false, saved: 1, saving: false };

  var CE_PPL_MIN = 1;
  var CE_PPL_MAX = 50;
  var CE_PPL_DEF = 1;

  /* 당첨 적립금 기본값 — 저장된 설정이 없을 때만 쓰인다. */
  var CE_PRIZE_POINTS = CE_PRIZE_DEF;

  function cePts(n) { return (Number(n) || 0).toLocaleString("ko-KR"); }

  /* 당첨자 ↔ 회원 연결 UI 상태 (키: 유튜브 user_key) */
  var ceLink = { rev: 0, winSigs: {}, histSigs: {}, listKeys: {}, q: {}, res: {}, pick: {}, busy: {}, edit: {}, rows: {}, seq: {} };
  /* 회원 연결 검색 — 이미 받아 둔 회원 목록에서 바로 거르고,
     입력이 이만큼(ms) 멈추면 서버에 정확히 물어 봅니다. */
  var CE_LINK_SEARCH_DEBOUNCE = 120;

  /* 카드 1개 = 당첨 1건. 그래서 키도 당첨 건 id 우선 — 같은 사람이 2회 당첨되면 카드가 2개다. */
  function ceKey(w) { return String((w && (w.id || w.user_key)) || ""); }

  function ceFmtPhone(p) {
    var d = String(p || "").replace(/\D/g, "");
    if (d.length === 11) return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
    if (d.length === 10) return d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
    return d;
  }

  function ceMemberName(m) {
    return (m && (m.name || m.nickname || m.username)) || "회원";
  }

  /* 당첨자 카드에 보이는 회원 표기 — '이름 (닉네임)'.
     전화번호 대신 닉네임을 쓴다. 닉네임이 없거나 이름과 같으면 이름만. */
  function ceMemberLabel(name, nick) {
    var nm = String(name || "").trim();
    var nk = String(nick || "").trim();
    if (nk && nk !== nm) return nm ? nm + " (" + nk + ")" : nk;
    return nm;
  }

  function ceTwo(n) { return (n < 10 ? "0" : "") + n; }

  /* ── 회차 시간(분) 도우미 ──────────────────────────────────
     지금 회차가 있으면 그 회차의 시간, 없으면 저장된 기본값. 둘 다 없으면 30. */
  function ceRoundMinutes() {
    var d = chatEvent.data;
    var m = d && d.round ? Number(d.round.duration_minutes) : 0;
    if (m > 0) return Math.round(m);
    return ceMin.saved || CE_MIN_DEF;
  }

  /* 입력창에 지금 적힌 시간(1~180으로 다듬음) */
  function ceMinutesValue() {
    var box = $("ceMinutes");
    var n = Math.round(Number(box && box.value));
    if (!(n >= CE_MIN_MIN)) n = CE_MIN_MIN;
    if (n > CE_MIN_MAX) n = CE_MIN_MAX;
    return n;
  }

  /* ── 당첨 포인트(P) 도우미 ──────────────────────────────────
     지금 회차가 있으면 그 회차의 당첨금, 없으면 저장된 기본값. 둘 다 없으면 5,000P. */
  function ceRoundPrize() {
    var d = chatEvent.data;
    var p = d && d.round ? Number(d.round.reward_points) : 0;
    if (p > 0) return Math.round(p);
    p = d ? Number(d.reward_points) : 0;
    if (p > 0) return Math.round(p);
    return cePrize.saved || CE_PRIZE_DEF;
  }

  /* 입력창에 지금 적힌 금액(100~100,000으로 다듬음) */
  function cePrizeValue() {
    var box = $("cePrizeInput");
    var raw = String(box && box.value != null ? box.value : "").replace(/[^0-9]/g, "");
    var n = Math.round(Number(raw));
    if (!(n >= CE_PRIZE_MIN)) n = CE_PRIZE_MIN;
    if (n > CE_PRIZE_MAX) n = CE_PRIZE_MAX;
    return n;
  }

  function ceSyncPrizeUi() {
    var box = $("cePrizeInput");
    if (box && !cePrize.touched) box.value = String(cePrize.saved || CE_PRIZE_DEF);
    var cur = cePrizeValue();
    var chips = $("cePrizeChips");
    if (chips) {
      var btns = chips.querySelectorAll("[data-ce-prize]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("is-on", Number(btns[i].getAttribute("data-ce-prize")) === cur);
      }
    }
    var hint = $("cePrizeHint");
    if (hint) {
      hint.textContent = cePrize.touched && cur !== cePrize.saved
        ? "저장하지 않은 금액입니다 — [금액 저장]을 누르면 다음 회차부터 " + cePts(cur) + "P로 적용됩니다. (지금 바로 바꾸려면 [▶ N분 시작])"
        : "저장한 금액은 다음 회차부터 적용됩니다. 지금 바로 바꾸려면 [▶ N분 시작]을 누르세요.";
    }
    var stat = $("cePrize");
    if (stat) stat.textContent = cePts(ceRoundPrize()) + "P";
    ceSyncStartLabel();
  }

  /* [▶ N분 · 5,000P 시작] — 시작 버튼에는 지금 회차 시간과 저장된 당첨 포인트를 함께 */
  function ceSyncStartLabel() {
    var start = $("ceStartBtn");
    if (!start) return;
    var d = chatEvent.data || {};
    var mins = ceMinutesValue();
    var pts = cePts(cePrize.saved || CE_PRIZE_DEF) + "P";
    start.textContent = d.round && (Number(d.entry_count) || 0) === 1
      ? "▶ 1명 유지 · " + mins + "분 · " + pts
      : "▶ " + mins + "분 · " + pts + " 시작";
  }

  function ceSyncMinUi() {
    var box = $("ceMinutes");
    if (!box) return;
    if (!ceMin.touched) box.value = String(ceMin.saved || CE_MIN_DEF);
    var cur = ceMinutesValue();
    var chips = $("ceMinChips");
    if (chips) {
      var btns = chips.querySelectorAll("[data-ce-min]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("is-on", Number(btns[i].getAttribute("data-ce-min")) === cur);
      }
    }
    ceSyncStartLabel();
  }

  /* [금액 저장] — 다음 회차부터 적용. 진행 중인 회차는 건드리지 않는다.
     quiet=true 면 확인창 없이 조용히 저장한다([▶ 시작]이 먼저 저장할 때).
     돌려주는 값: {ok:boolean, reward_points, cancelled?} */
  function ceSavePrize(quiet) {
    var s = store();
    if (!s || !s.setChatEventPrize) {
      toast("DB 연동 후에 쓸 수 있습니다.", "err");
      return Promise.resolve({ ok: false });
    }
    if (cePrize.saving) return Promise.resolve({ ok: false });
    var n = cePrizeValue();
    var box = $("cePrizeInput");
    if (box) box.value = String(n);
    if (n === cePrize.saved) {
      cePrize.touched = false;
      ceSyncPrizeUi();
      if (!quiet) ceSetResult("당첨 포인트는 이미 " + cePts(n) + "P로 저장되어 있습니다. [▶ N분 시작]을 누르면 바로 적용됩니다.", "");
      return Promise.resolve({ ok: true, reward_points: n });
    }
    if (!quiet) {
      var d = chatEvent.data || {};
      var round = d.round || null;
      var curP = round ? cePts(Number(round.reward_points) || cePrize.saved) + "P" : "";
      var msg = "당첨 포인트를 " + cePts(n) + "P로 저장할까요?\n\n"
        + (round
          ? "· 진행 중인 " + round.round_no + "회차(" + curP + ")는 그대로 두고,\n  다음 회차부터 " + cePts(n) + "P로 바뀝니다."
          : "· 다음 회차부터 " + cePts(n) + "P로 바뀝니다.")
        + "\n· 지금 바로 바꾸려면 저장한 뒤 [▶ " + ceMinutesValue() + "분 · " + cePts(n) + "P 시작]을 누르세요."
        + "\n· 오버레이 [③ 당첨]과 오늘 당첨자·룰렛 내역에도 이 금액이 표시됩니다.";
      if (!window.confirm(msg)) return Promise.resolve({ ok: false, cancelled: true });
    }
    cePrize.saving = true;
    var btn = $("ceSavePrizeBtn");
    if (btn) { btn.disabled = true; btn.textContent = "저장 중"; }
    return s.setChatEventPrize(n)
      .then(function (res) {
        cePrize.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "금액 저장"; }
        var saved = Number(res && res.reward_points) || n;
        cePrize.saved = saved;
        cePrize.touched = false;
        var active = res && res.active_round_reward_points ? Number(res.active_round_reward_points) : 0;
        if (!quiet) {
          ceSetResult("🎁 당첨 포인트를 " + cePts(saved) + "P로 저장했습니다."
            + (active ? " 진행 중인 " + (res.active_round_no || "") + "회차는 " + cePts(active) + "P 그대로이고, 다음 회차부터 " + cePts(saved) + "P입니다." : " 다음 회차부터 " + cePts(saved) + "P입니다."),
            "ok");
          toast("당첨 포인트 " + cePts(saved) + "P 저장", "ok");
        }
        ceSyncPrizeUi();
        return loadChatEvent().then(function () { return { ok: true, reward_points: saved }; });
      })
      .catch(function (err) {
        cePrize.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "금액 저장"; }
        if (!quiet) {
          ceSetResult((err && err.message) || "당첨 포인트를 저장하지 못했습니다.", "err");
          toast("당첨 포인트를 저장하지 못했습니다.", "err");
        }
        return { ok: false, error: (err && err.message) || "저장 실패" };
      });
  }

  /* [시간 저장] — 다음 회차부터 적용. 진행 중인 회차는 건드리지 않는다. */
  function ceSaveMinutes() {
    var s = store();
    if (!s || !s.setChatEventDuration) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    if (ceMin.saving) return;
    var n = ceMinutesValue();
    var box = $("ceMinutes");
    if (box) box.value = String(n);
    if (n === ceMin.saved) {
      ceMin.touched = false;
      ceSyncMinUi();
      ceSetResult("회차 시간은 이미 " + n + "분으로 저장되어 있습니다. [▶ " + n + "분 시작]을 누르면 바로 적용됩니다.", "");
      return;
    }
    var d = chatEvent.data || {};
    var round = d.round || null;
    var msg = "회차 시간을 " + n + "분으로 저장할까요?\n\n"
      + (round
        ? "· 진행 중인 " + round.round_no + "회차(" + (Number(round.duration_minutes) || ceMin.saved) + "분)는 그대로 두고,\n  다음 회차부터 " + n + "분으로 시작합니다."
        : "· 다음 회차부터 " + n + "분으로 시작합니다.")
      + "\n· 오버레이 제목·안내문·타이머도 " + n + "분으로 바뀝니다.";
    if (!window.confirm(msg)) return;
    ceMin.saving = true;
    var btn = $("ceSaveMinBtn");
    if (btn) { btn.disabled = true; btn.textContent = "저장 중"; }
    s.setChatEventDuration(n)
      .then(function (res) {
        ceMin.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "시간 저장"; }
        var saved = Number(res && res.duration_minutes) || n;
        ceMin.saved = saved;
        ceMin.touched = false;
        var active = res && res.active_round_minutes ? Number(res.active_round_minutes) : 0;
        ceSetResult("⏱️ 회차 시간을 " + saved + "분으로 저장했습니다."
          + (active ? " 진행 중인 " + (res.active_round_no || "") + "회차는 " + active + "분 그대로이고, 다음 회차부터 " + saved + "분으로 시작합니다." : " 다음 회차부터 " + saved + "분으로 시작합니다."),
          "ok");
        toast("회차 시간 " + saved + "분 저장", "ok");
        return loadChatEvent();
      })
      .catch(function (err) {
        ceMin.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "시간 저장"; }
        ceSetResult((err && err.message) || "회차 시간을 저장하지 못했습니다.", "err");
        toast("회차 시간을 저장하지 못했습니다.", "err");
      });
  }

  /* ── 최소 인원(명) 도우미 ─────────────────────────────────
     지금 회차에 적용 중인 최소 인원(서버 값), 없으면 저장된 기본값. 둘 다 없으면 1명. */
  function ceRoundMinPpl() {
    var d = chatEvent.data;
    var n = d ? Number(d.min_participants) : 0;
    if (n > 0) return Math.round(n);
    return cePpl.saved || CE_PPL_DEF;
  }

  /* 입력값에 지금 적힌 인원(1~50으로 다듬음) */
  function cePplValue() {
    var box = $("cePplInput");
    var n = Math.round(Number(box && box.value));
    if (!(n >= CE_PPL_MIN)) n = CE_PPL_MIN;
    if (n > CE_PPL_MAX) n = CE_PPL_MAX;
    return n;
  }

  function ceSyncPplUi() {
    var box = $("cePplInput");
    if (box && !cePpl.touched) box.value = String(cePpl.saved || CE_PPL_DEF);
    var cur = cePplValue();
    var chips = $("cePplChips");
    if (chips) {
      var btns = chips.querySelectorAll("[data-ce-ppl]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("is-on", Number(btns[i].getAttribute("data-ce-ppl")) === cur);
      }
    }
    var hint = $("cePplHint");
    if (hint) {
      hint.textContent = cePpl.touched && cur !== cePpl.saved
        ? "저장하지 않은 인원입니다 — [인원 저장]을 누르면 지금 회차부터 " + cur + "명 기준으로 바뀌고, 이 인원이 모이기 전에는 추첨하지 않고 타이머를 다시 시작합니다."
        : (cur <= 1
          ? "저장하면 지금 회차부터 바로 적용됩니다. 참여자 1명 이상이면 인원수와 상관없이 꽝 없이 그중 1명이 당첨되고, 이 인원이 모이기 전에는 추첨하지 않고 타이머를 다시 시작합니다."
          : "저장하면 지금 회차부터 바로 적용됩니다. " + cur + "명이 모이기 전에는 추첨하지 않고 그 응모자를 유지한 채 타이머를 다시 시작합니다.");
    }
    var stat = $("ceMinPpl");
    if (stat) stat.textContent = ceRoundMinPpl() + "명";
  }

  /* [인원 저장] — 규칙이라 저장 즉시 지금 회차부터 적용되고, 진행 중 회차는 마감하지 않는다. */
  function ceSavePpl() {
    var s = store();
    if (!s || !s.setChatEventMinParticipants) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    if (cePpl.saving) return;
    var n = cePplValue();
    var box = $("cePplInput");
    if (box) box.value = String(n);
    if (n === cePpl.saved) {
      cePpl.touched = false;
      ceSyncPplUi();
      ceSetResult("최소 인원 " + n + "명", "");
      return;
    }
    var d = chatEvent.data || {};
    var round = d.round || null;
    var nEnt = Number(d.entry_count) || 0;
    var msg = "최소 인원을 " + n + "명으로 저장할까요?\n\n"
      + "· 회차 시간·당첨 포인트와 달리 지금 회차부터 바로 적용됩니다.\n"
      + (n <= 1
        ? "· 1명: 응모자가 1명이면 꽝 없이 그 1명이 바로 당첨됩니다(100%).\n· 2명 이상도 꽝 없이 참여자 중 1명이 당첨됩니다(2명이면 2칸 룰렛)."
        : "· " + n + "명 미만이면 추첨하지 않고 그 응모자를 유지한 채 타이머를 다시 시작합니다.")
      + (round ? "\n· 지금 " + round.round_no + "회차 응모 " + nEnt + "명." : "");
    if (!window.confirm(msg)) return;
    cePpl.saving = true;
    var btn = $("ceSavePplBtn");
    if (btn) { btn.disabled = true; btn.textContent = "저장 중"; }
    s.setChatEventMinParticipants(n)
      .then(function (res) {
        cePpl.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "인원 저장"; }
        var saved = Number(res && res.min_participants) || n;
        cePpl.saved = saved;
        cePpl.touched = false;
        ceSetResult("👥 최소 인원을 " + saved + "명으로 저장했습니다. "
          + (saved <= 1
            ? "지금 회차부터 응모자 1명 이상이면 꽝 없이 참여자 중 1명이 당첨됩니다."
            : "지금 회차부터 " + saved + "명 이상 모여야 추첨합니다(그 전에는 응모자를 유지한 채 타이머만 다시 시작)."),
          "ok");
        toast("최소 인원 " + saved + "명 저장", "ok");
        ceSyncPplUi();
        return loadChatEvent();
      })
      .catch(function (err) {
        cePpl.saving = false;
        if (btn) { btn.disabled = false; btn.textContent = "인원 저장"; }
        ceSetResult((err && err.message) || "최소 인원을 저장하지 못했습니다.", "err");
        toast("최소 인원을 저장하지 못했습니다.", "err");
      });
  }

  function ceClockText() {
    if (!chatEvent.data || !chatEvent.data.round) return "00:00";
    var left = Number(chatEvent.data.round.seconds_left) || 0;
    left -= Math.round((Date.now() - chatEvent.at) / 1000);
    if (left < 0) left = 0;
    return ceTwo(Math.floor(left / 60)) + ":" + ceTwo(left % 60);
  }

  function ceSecondsLeft() {
    if (!chatEvent.data || !chatEvent.data.round) return 0;
    var left = Number(chatEvent.data.round.seconds_left) || 0;
    left -= Math.round((Date.now() - chatEvent.at) / 1000);
    return left > 0 ? left : 0;
  }

  function ceStateText() {
    var d = chatEvent.data;
    if (!d) return "불러오는 중…";
    var round = d.round || null;
    var last = d.last_round || null;
    var n = Number(d.entry_count) || 0;
    var cand = Math.max(0, Number(d.candidates) || 0);
    var running = round && ceSecondsLeft() > 0;
    var dm = ceRoundMinutes();

    if (round && cand >= 1) {
      var mp = ceRoundMinPpl();
      if (cand < mp) {
        return (running ? "🟢 " : "⏰ ") + round.round_no + "회차(" + dm + "분) · 최소 " + mp + "명 필요 · 추첨 가능 " + cand + "명(응모 " + n + "명)";
      }
      return (running ? "🟢 " : "⏰ ") + round.round_no + "회차(" + dm + "분) " + (running ? "진행 중" : "시간 종료") +
        " · 응모 " + n + "명 · 추첨 가능 " + cand + "명";
    }
    if (round) {
      if (n === 0) {
        return (running ? "🟢 " : "⏰ ") + round.round_no + "회차 " + (running ? "진행 중" : "시간 종료") + " · 응모 0명";
      }
      return (running ? "🟢 " : "⏰ ") + round.round_no + "회차 " + (running ? "진행 중" : "시간 종료") +
        " · 응모 " + n + "명 · 오늘 정시 이미 당첨 → 추첨 가능 0명";
    }
    if (last && last.status === "drawn") {
      var lastMiss = !!last.is_miss || String(last.winner_name || "") === "꽝";
      return "⏸️ 대기 · " + last.round_no + "회차 결과 " +
        (lastMiss ? "😅 꽝" : (last.winner_name ? last.winner_name + " 님 당첨" : "완료"));
    }
    return "⏸️ 대기 중";
  }

  function ceSetResult(text, kind) {
    chatEvent.result = text || "";
    chatEvent.resultKind = kind || "";
    var box = $("ceResult");
    if (!box) return;
    box.textContent = chatEvent.result;
    box.hidden = !chatEvent.result;
    box.classList.toggle("err", chatEvent.resultKind === "err");
  }

  function loadChatEvent() {
    var s = store();
    if (!s || !dbMode() || !loggedIn()) return Promise.resolve();
    if (chatEvent.loading) return Promise.resolve();
    chatEvent.loading = true;
    var my = chatEvent.req = (chatEvent.req || 0) + 1;
    return s.chatEventAdminState()
      .then(function (data) {
        /* 저장 직후 뒤늦게 도착한 옛 응답은 버린다 — 입력한 금액·시간이 잠시 되돌아가 보이지 않게 */
        if (my !== chatEvent.req) return;
        chatEvent.data = data && typeof data === "object" ? data : null;
        chatEvent.at = Date.now();
        chatEvent.error = "";
      })
      .catch(function (err) {
        chatEvent.error = (err && err.message) || "이벤트 정보를 불러오지 못했습니다.";
      })
      .then(function () {
        chatEvent.loading = false;
        renderChatEvent();
      });
  }

  /* ── 오늘 당첨자 목록 + 회원 연결 ───────────────────────── */
  function ceWinnersSignature(winners) {
    return winners.map(function (w) {
      return ceKey(w) + "|" + (w.round_no || "") + "|" + (w.kind || w.round_kind || "time") + "|" + (w.time || "") + "|" + (w.points_granted ? 1 : 0)
        + "|" + (w.wins_time != null ? w.wins_time : "") + "|" + (w.wins_gauge != null ? w.wins_gauge : "")
        + "|" + (w.member_user_id || "") + "|" + (w.member_name || "") + "|" + (w.member_nickname || "");
    }).join("~");
  }

  /* 룰렛 종류(정시/게이지) 판별 — RPC 는 각 당첨 건·회차에 kind(= chat_event_rounds.round_kind)를 내려준다.
     'gauge' 면 게이지 보너스 룰렛, 그 밖(값 없음 포함)은 정시(채팅) 룰렛. */
  function ceIsGauge(x) {
    return String((x && (x.kind || x.round_kind)) || "time") === "gauge";
  }

  /* 당첨자 목록 두 곳 — 정시(채팅)는 #ceWinners, 게이지는 #cgWinners 에 따로 그린다. */
  var CE_WIN_TARGETS = {
    time: { list: "ceWinners", empty: "ceWinnersEmpty" },
    gauge: { list: "cgWinners", empty: "cgWinnersEmpty" }
  };

  function ceRenderWinners(which, winners) {
    var tgt = CE_WIN_TARGETS[which] || CE_WIN_TARGETS.time;
    var wl = $(tgt.list);
    if (!wl) return;
    var empty = $(tgt.empty);
    var sig = ceLink.rev + "#" + ceWinnersSignature(winners);
    if (empty) empty.hidden = winners.length > 0;
    /* 폴링으로 다시 그릴 때 검색 중인 입력을 지우지 않도록, 목록이 그대로면 건드리지 않는다. */
    if (sig === ceLink.winSigs[which] && wl.childElementCount === winners.length) return;
    /* 회원 검색창에 커서가 있으면 다시 그린 뒤에도 같은 카드의 검색창으로 포커스를 돌려놓는다. */
    var act = document.activeElement;
    var focusKey = "";
    var focusSel = null;
    if (act && act.classList && act.classList.contains("ce-link__q") && wl.contains(act)) {
      var actLi = act.closest ? act.closest("[data-ce-key]") : null;
      if (actLi) {
        focusKey = actLi.getAttribute("data-ce-key") || "";
        try { focusSel = [act.selectionStart, act.selectionEnd]; } catch (e) { focusSel = null; }
      }
    }
    ceLink.winSigs[which] = sig;
    /* 이 목록에 있던 카드의 행 참조만 지운다 — 반대쪽 목록(정시 ↔ 게이지)의 행 참조는 그대로 둔다. */
    var prevKeys = ceLink.listKeys[which] || [];
    for (var pi = 0; pi < prevKeys.length; pi++) delete ceLink.rows[prevKeys[pi]];
    ceLink.listKeys[which] = winners.map(ceKey);
    wl.textContent = "";
    winners.forEach(function (w) { wl.appendChild(ceWinnerRow(w)); });
    if (focusKey && ceLink.rows[focusKey] && ceLink.rows[focusKey].input) {
      var newInput = ceLink.rows[focusKey].input;
      newInput.focus();
      try {
        if (focusSel && focusSel[0] != null) newInput.setSelectionRange(focusSel[0], focusSel[1]);
      } catch (e2) { /* selectionRange 가 안 되는 입력이면 포커스만 */ }
    }
  }

  /* [지급] — 회원 미연결·자동 지급 전 당첨 건을 사장님이 오픈톡에서 확인한 뒤 누르면 그때 적립금이 들어간다.
     (회원 연결된 신규 당첨은 서버가 당첨 즉시 자동 지급한다) */
  function cePayWinner(w, payId, btn) {
    var s = store();
    var key = ceKey(w);
    if (!s || !s.grantChatEventWinner || ceLink.busy[key]) return;
    var who = ceMemberLabel(w.member_name, w.member_nickname) || "회원";
    /* 이 버튼은 '이 카드의 당첨 1건'만 지급한다. (같은 사람이 2회 당첨되면 카드가 2개) */
    var amt = Number(w.points != null ? w.points : w.reward_points) || 0;
    if (!amt) amt = ceRoundPrize();
    var roundTxt = (w.round_no ? "#" + w.round_no + "회차" : "이 당첨 건") + (w.time ? " " + w.time : "");
    var others = Math.max(0, (Number(w.unpaid_count) || 0) - 1);
    var msg = "[" + (w.name || w.user_name || "당첨자") + "] " + who + " 님에게 채팅 이벤트 적립금 "
      + amt.toLocaleString("ko-KR") + "P를 지급할까요?\n\n"
      + "· " + roundTxt + " 당첨 1건만 지급합니다."
      + (others > 0 ? "\n· 이 회원은 오늘 미지급 당첨이 " + others + "건 더 있습니다 — 카드마다 [지급]을 눌러 주세요." : "")
      + "\n· 오픈톡에서 당첨자 본인 확인이 끝난 뒤 눌러 주세요.\n"
      + "· 지급한 적립금은 당일 미사용 시 오늘 자정(24:00)에 소멸합니다.\n"
      + "· 지급하면 그대로 적립되고, 같은 당첨 건에는 다시 지급되지 않습니다.";
    if (!window.confirm(msg)) return;
    ceLink.busy[key] = true;
    btn.disabled = true;
    btn.textContent = "지급 중";
    s.grantChatEventWinner(payId)
      .then(function (res) {
        ceLink.busy[key] = false;
        if (res && res.already) {
          ceSetResult("이미 지급된 당첨 건입니다. 적립금이 다시 들어가지 않았습니다.", "");
          toast("이미 지급된 당첨 건입니다.", "");
        } else {
          var amount = Number(res && res.amount != null ? res.amount : amt) || amt;
          ceSetResult("✅ " + who + " 님께 " + amount.toLocaleString("ko-KR") + "P 지급 완료"
            + (res && res.balance != null ? " (잔액 " + Number(res.balance).toLocaleString("ko-KR") + "P)" : ""), "ok");
          toast(amount.toLocaleString("ko-KR") + "P 지급 완료", "ok");
        }
        ceLink.rev++;
        return loadChatEvent();
      })
      .catch(function (err) {
        ceLink.busy[key] = false;
        btn.disabled = false;
        btn.textContent = "지급";
        ceSetResult((err && err.message) || "적립금을 지급하지 못했습니다.", "err");
        toast("적립금을 지급하지 못했습니다.", "err");
      });
  }

  function ceWinnerRow(w) {
    var key = ceKey(w);
    var granted = !!w.points_granted;
    var li = document.createElement("li");
    li.className = "ce-item ce-win";
    li.setAttribute("data-ce-key", key);

    var head = document.createElement("div");
    head.className = "ce-win__head";
    /* B안 — 맨 윗줄 왼쪽: 닉네임 + 배지 묶음(좁은 화면에서는 배지만 다음 줄로 줄바꿈) */
    var idBox = document.createElement("div");
    idBox.className = "ce-win__id";
    var nm = document.createElement("span");
    nm.className = "ce-name";
    nm.textContent = String(w.name || w.user_name || "당첨자");
    /* v21 — 정시 룰렛 / 게이지 보너스 룰렛 구분 배지 */
    var kind = String(w.kind || w.round_kind || "time");
    var kindTag = document.createElement("span");
    kindTag.className = "ce-tag ce-tag--kind" + (kind === "gauge" ? " is-gauge" : "");
    kindTag.textContent = kind === "gauge" ? "🎁 게이지" : "⏱ 정시";
    kindTag.title = kind === "gauge" ? "게이지 보너스 룰렛 당첨" : "정시(시간) 룰렛 당첨";
    /* 누적 당첨 — 오늘 N회 배지 바로 앞에 '총 M회'(전체 기간) */
    var tot = document.createElement("span");
    tot.className = "ce-tag ce-tag--total";
    tot.textContent = "총 " + (Number(w.total_wins) || 0) + "회";
    tot.title = "지금까지 이 유튜브 닉네임으로 누적 당첨한 횟수입니다.";
    var cnt = document.createElement("span");
    cnt.className = "ce-tag";
    var wt = Number(w.wins_time != null ? w.wins_time : 0) || 0;
    var wg = Number(w.wins_gauge) || 0;
    cnt.textContent = (w.wins_time != null || w.wins_gauge != null)
      ? ("오늘 정시 " + wt + " · 게이지 " + wg)
      : ("오늘 " + (Number(w.wins) || 1) + "회");
    cnt.title = "오늘 당첨 — 정시 룰렛 " + wt + "회 · 게이지 보너스 룰렛 " + wg + "회 (각각 1회까지)";
    var tm = document.createElement("span");
    tm.className = "ce-tm";
    /* 회차 번호를 붙여 같은 사람의 당첨 카드 2개를 구분한다. */
    tm.textContent = (w.round_no ? "#" + w.round_no + " · " : "") + String(w.time || "");
    if (w.round_no) tm.title = "#" + w.round_no + "회차 당첨";
    var pt = document.createElement("span");
    pt.className = "ce-pt";
    pt.textContent = (Number(w.points || w.reward_points) || ceRoundPrize()).toLocaleString("ko-KR") + "P";
    idBox.appendChild(nm);
    idBox.appendChild(kindTag);
    idBox.appendChild(tot);
    idBox.appendChild(cnt);
    head.appendChild(idBox);

    /* 이 당첨 기록 삭제 — 당일 당첨 횟수에서 빠져 다시 응모할 수 있다. */
    var del = document.createElement("button");
    del.type = "button";
    del.className = "ce-del";
    del.textContent = "삭제";
    del.addEventListener("click", function () {
      var s = store();
      if (!s || !s.deleteChatEventWinner || ceLink.busy[key]) return;
      var msg = "[" + (w.name || w.user_name || "당첨자") + "] 당첨 기록을 삭제할까요?\n\n"
        + "· 오늘 당첨 횟수에서 빠지므로 이 유튜브 계정은 다시 채팅으로 응모할 수 있습니다."
        + (granted ? "\n· 이미 지급된 적립금은 회수되지 않습니다." : "\n· 아직 지급하지 않은 적립금은 지급되지 않습니다.")
        + (w.member_user_id ? "\n· 회원 연결은 그대로 남습니다." : "");
      if (!window.confirm(msg)) return;
      ceLink.busy[key] = true;
      del.disabled = true;
      del.textContent = "삭제 중";
      s.deleteChatEventWinner(w.id)
        .then(function (res) {
          ceLink.busy[key] = false;
          var left = res && res.wins_today_left != null ? Number(res.wins_today_left) : 0;
          ceSetResult("🗑 " + (w.name || "당첨자") + " 당첨 기록을 삭제했습니다. 오늘 남은 당첨 " + left + "회 · 다시 응모할 수 있습니다.", "ok");
          toast("당첨 기록을 삭제했습니다.", "ok");
          ceLink.rev++;
          return loadChatEvent();
        })
        .catch(function (err) {
          ceLink.busy[key] = false;
          del.disabled = false;
          del.textContent = "삭제";
          ceSetResult((err && err.message) || "당첨 기록을 삭제하지 못했습니다.", "err");
          toast("당첨 기록을 삭제하지 못했습니다.", "err");
        });
    });
    head.appendChild(del);
    li.appendChild(head);

    /* B안 — 중간 줄: #회차 · 시간(좌) / 당첨 포인트(우). [삭제](위)와 [지급](아래) 사이 완충 */
    var meta = document.createElement("div");
    meta.className = "ce-win__meta";
    meta.appendChild(tm);
    meta.appendChild(pt);
    li.appendChild(meta);

    /* 상태 배지 + [지급] 버튼 — 회원 연결된 신규 당첨은 서버가 자동 지급하고, 미연결 건만 사장님이 눌러 지급한다. */
    var statusRow = document.createElement("div");
    statusRow.className = "ce-payrow";

    var badge = document.createElement("span");
    var memberLabel = ceMemberLabel(w.member_name, w.member_nickname);
    if (granted) {
      badge.className = "ce-grant ok";
      badge.textContent = "✅ 지급 완료" + (memberLabel ? " · " + memberLabel : "");
    } else if (w.member_user_id) {
      badge.className = "ce-grant wait";
      badge.textContent = "🔗 " + (memberLabel || "회원") + " 연결됨 · 지급 대기";
    } else {
      badge.className = "ce-grant none";
      badge.textContent = "⏳ 회원 미연결 · 오픈톡 확인 후 연결";
    }
    statusRow.appendChild(badge);

    /* 당첨 건 id 그대로 — 건별로 따로 지급한다(같은 사람 2회 당첨이면 [지급]도 2번). */
    var payId = granted ? null : (w.id || w.pay_winner_id);
    var payBtn = document.createElement("button");
    payBtn.type = "button";
    payBtn.className = "ce-pay" + (granted ? " done" : "");
    payBtn.textContent = granted ? "지급 완료" : "지급";
    payBtn.disabled = granted || !w.member_user_id || !payId;
    if (!granted && !w.member_user_id) payBtn.title = "회원을 먼저 연결하면 지급할 수 있습니다.";
    payBtn.addEventListener("click", function () { if (payId) cePayWinner(w, payId, payBtn); });
    statusRow.appendChild(payBtn);
    li.appendChild(statusRow);

    var box = document.createElement("div");
    box.className = "ce-link";
    box.hidden = granted && !ceLink.edit[key];

    var input = document.createElement("input");
    input.className = "ce-link__q";
    input.type = "search";   /* 오른쪽 x 지우기 버튼(모바일 키보드 포함) */
    input.autocomplete = "off";
    input.enterKeyHint = "search";
    input.placeholder = "아이디·이름·닉네임·번호 검색";
    input.setAttribute("aria-label", "회원 검색");
    input.value = ceLink.q[key] || "";

    var list = document.createElement("div");
    list.className = "ce-link__list";

    var go = document.createElement("button");
    go.type = "button";
    go.className = "btn btn--sm btn--gold ce-link__go";
    go.disabled = !ceLink.pick[key];
    go.textContent = granted ? "연결 변경" : "회원 연결";

    var timer = null;
    var composing = false;
    /* 이미 받아 둔 회원 목록에서 즉시 거릅니다 (0ms) — 입력창(list 밖)은 그대로 두어 포커스·커서 유지 */
    var ceLinkLocal = function () {
      var q = String(input.value || "").trim();
      ceLink.q[key] = input.value;
      ceLink.pick[key] = null;
      go.disabled = true;
      ceLink.res[key] = q ? filterManageList(manageFilterPool(), q).slice(0, 8) : [];
      cePaintMatches(key);
      return q;
    };
    var ceLinkQueue = function () {
      if (timer) { clearTimeout(timer); timer = null; }
      var q = String(ceLink.q[key] || "").trim();
      if (!q) { ceLink.seq[key] = (ceLink.seq[key] || 0) + 1; return; }
      timer = setTimeout(function () { timer = null; ceSearchMembers(key); }, CE_LINK_SEARCH_DEBOUNCE);
    };
    var ceLinkInput = function (e) {
      var q = ceLinkLocal();
      if (timer) { clearTimeout(timer); timer = null; }
      /* 한글 조합 중에는 즉시 필터만 — 조합이 끝나면 compositionend 가 다시 불러 서버 검색을 겁니다. */
      if (composing || (e && e.isComposing)) return;
      /* x 로 다 지웠을 때 — 아직 나간 검색 응답이 와도 무시하도록 순번을 올린다 */
      if (!q) { ceLink.seq[key] = (ceLink.seq[key] || 0) + 1; return; }
      ceLinkQueue();
    };
    input.addEventListener("input", ceLinkInput);
    input.addEventListener("search", ceLinkInput);
    input.addEventListener("compositionstart", function () { composing = true; });
    input.addEventListener("compositionend", function () {
      composing = false;
      ceLinkInput();
    });
    input.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (timer) { clearTimeout(timer); timer = null; }
      ceLinkLocal();
      ceSearchMembers(key);
    });

    go.addEventListener("click", function () {
      var pick = ceLink.pick[key];
      if (!pick || ceLink.busy[key]) return;
      ceLink.busy[key] = true;
      go.disabled = true;
      go.textContent = "처리 중…";
      var s = store();
      s.linkChatEventMember(w.id, pick.user_id, null, false)
        .then(function (res) {
          ceLink.busy[key] = false;
          var who = ceMemberLabel(res && res.member_name, res && res.member_nickname) || ceMemberName(pick);
          var linkedWins = Number(res && res.linked_wins) || 0;
          ceSetResult("🔗 " + who + " 님과 연결했습니다."
            + (linkedWins > 1 ? " (이 유튜브 계정의 당첨 " + linkedWins + "건을 모두 연결)" : "")
            + " 오픈톡에서 본인 확인이 되면 [지급] 버튼을 눌러 주세요. (이 계정이 앞으로 새로 당첨되면 자동 지급됩니다)", "ok");
          toast("회원을 연결했습니다.", "ok");
          ceLink.q[key] = "";
          ceLink.res[key] = [];
          ceLink.pick[key] = null;
          ceLink.edit[key] = false;
          ceLink.seq[key] = (ceLink.seq[key] || 0) + 1;
          ceLink.rev++;
          return loadChatEvent();
        })
        .catch(function (err) {
          ceLink.busy[key] = false;
          go.disabled = !ceLink.pick[key];
          go.textContent = granted ? "연결 변경" : "회원 연결";
          ceSetResult((err && err.message) || "연결하지 못했습니다.", "err");
          toast("연결하지 못했습니다.", "err");
        });
    });

    box.appendChild(input);
    box.appendChild(list);
    box.appendChild(go);
    li.appendChild(box);

    if (granted) {
      var edit = document.createElement("button");
      edit.type = "button";
      edit.className = "ce-link__toggle";
      edit.textContent = ceLink.edit[key] ? "닫기" : "회원 변경";
      edit.addEventListener("click", function () {
        ceLink.edit[key] = !ceLink.edit[key];
        ceLink.rev++;
        renderChatEvent();
      });
      li.appendChild(edit);
    }

    ceLink.rows[key] = { li: li, input: input, list: list, go: go };
    if (ceLink.res[key] && ceLink.res[key].length) cePaintMatches(key);
    return li;
  }

  function ceSearchMembers(key) {
    var row = ceLink.rows[key];
    var s = store();
    if (!row || !s || !s.listMemberPoints) return;
    var q = String(ceLink.q[key] || "").trim();
    if (!q) {
      ceLink.res[key] = [];
      cePaintMatches(key);
      return;
    }
    var seq = (ceLink.seq[key] = (ceLink.seq[key] || 0) + 1);
    /* 이미 걸러 보여 주는 결과가 있으면 '검색 중…' 으로 덮지 않고 조용히 서버 결과로 맞춥니다. */
    if (!(ceLink.res[key] && ceLink.res[key].length)) row.list.textContent = "검색 중…";
    s.listMemberPoints(q)
      .then(function (list) {
        if (seq !== ceLink.seq[key]) return;               /* 더 새로운 입력이 있음 */
        if (String(ceLink.q[key] || "").trim() !== q) return;
        ceLink.res[key] = (list || []).slice(0, 8);
        cePaintMatches(key);                               /* 카드가 다시 그려졌으면 새 카드에 그립니다 */
      })
      .catch(function (err) {
        if (seq !== ceLink.seq[key]) return;
        if (!ceLink.rows[key]) return;
        if (ceLink.res[key] && ceLink.res[key].length) return;   /* 이미 보여 준 결과는 유지 */
        ceLink.rows[key].list.textContent = (err && err.message) || "회원을 찾지 못했습니다.";
      });
  }

  function cePaintMatches(key) {
    var row = ceLink.rows[key];
    if (!row) return;
    row.list.textContent = "";
    var list = ceLink.res[key] || [];
    var pick = ceLink.pick[key] || null;
    row.go.disabled = !pick;
    if (!list.length) {
      if (String(ceLink.q[key] || "").trim()) {
        row.list.textContent = "검색 결과가 없습니다. 아이디·이름·닉네임·전화번호로 다시 찾아보세요.";
      }
      return;
    }
    list.forEach(function (m) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ce-link__item" + (pick && pick.user_id === m.user_id ? " on" : "");
      /* 왼쪽: 이름(굵게) + 아이디·닉네임 — 이름이 같아도 아이디로 구분할 수 있게 */
      var who = document.createElement("b");
      who.style.cssText = "display:flex;flex-direction:column;gap:1px;min-width:0;flex:1 1 auto;font-weight:700";
      var bnm = document.createElement("span");
      bnm.textContent = ceMemberName(m);
      bnm.style.cssText = "color:var(--text);font-size:0.8rem;font-weight:700;overflow:hidden;text-overflow:ellipsis";
      var ids = document.createElement("span");
      ids.textContent = (m.username ? "아이디 " + memberIdLabel(m) : "아이디 없음")
        + (m.nickname ? " · " + m.nickname : "");
      ids.style.cssText = "color:var(--text-faint);font-size:0.7rem;font-weight:400;overflow:hidden;text-overflow:ellipsis";
      who.appendChild(bnm);
      who.appendChild(ids);
      var meta = document.createElement("span");
      meta.style.flex = "0 0 auto";
      meta.textContent = (ceFmtPhone(m.phone) || "번호없음")
        + " · " + Number(m.balance || 0).toLocaleString("ko-KR") + "P";
      b.appendChild(who);
      b.appendChild(meta);
      b.addEventListener("click", function () {
        ceLink.pick[key] = m;
        cePaintMatches(key);
      });
      row.list.appendChild(b);
    });
  }

  /* ── 오늘 룰렛 내역 (당첨 + 꽝 전부, 최신 회차부터) ───────── */
  function ceHistorySignature(rounds) {
    return rounds.map(function (r) {
      return (r.round_no != null ? r.round_no : "") + "|" + (r.kind || r.round_kind || "time") + "|" + (r.is_miss ? 1 : 0) + "|"
        + (r.winner_youtube_name || r.winner_name || "") + "|" + (Number(r.entry_count) || 0) + "|"
        + (Number(r.prize_points) || 0) + "|"
        /* 지급 여부가 바뀌면( [지급] 직후 ) 내역도 다시 그린다 */
        + (r.paid === true ? "P" : r.paid === false ? "U" : "-") + "|"
        + ceEntryNames(r).join(",");
    }).join("~");
  }

  /* 회차별 지급 여부 — DB(today_rounds[].paid) 기준.
     · true  : 그 회차 당첨 건을 이미 지급(✅)
     · false : 아직 지급 전(⏳)
     · null  : 당첨 기록이 삭제돼 지급 여부를 알 수 없음
     꽝·응모 없음 마감 회차는 배지를 달지 않는다. */
  function ceRoundPay(r) {
    var name = String((r && (r.winner_youtube_name || r.winner_name)) || "");
    if (!r || r.is_miss || !name) return null;
    if (r.paid === true) {
      return { cls: "ok", text: "✅ 지급완료", title: "이 회차 당첨 건의 채팅 이벤트 적립금을 지급했습니다." };
    }
    if (r.paid === false) {
      return { cls: "wait", text: "⏳ 미지급", title: "아직 지급 전입니다. 회원 연결된 신규 당첨은 자동 지급됩니다 — 위 [오늘 정시 당첨자] / [오늘 게이지 당첨자]에서 회원을 연결하고 [지급]을 누르세요." };
    }
    return { cls: "none", text: "기록 없음", title: "당첨 기록이 삭제되어 지급 여부를 알 수 없습니다." };
  }

  /* 회차별 실제 응모자 닉네임 — RPC today_rounds[].entries (응모 순서)
     v20 — entries_detail([{name, tickets}])이 있으면 @닉네임 ×N 으로 보여 준다. */
  function ceEntryNames(r) {
    var list = r && Array.isArray(r.entries) ? r.entries : [];
    return list.map(function (x) {
      return String(x == null ? "" : x).trim();
    }).filter(function (s) { return s !== ""; }).map(function (s) {
      return s.charAt(0) === "@" ? s : "@" + s;
    });
  }

  function ceEntryNamesText(r) {
    var det = r && Array.isArray(r.entries_detail) ? r.entries_detail : null;
    if (det && det.length) {
      var head0 = det.slice(0, 20).map(function (x) {
        var nm0 = String((x && x.name) || "").trim();
        if (!nm0) return "";
        var tk0 = Math.round(Number(x && x.tickets) || 0);
        return (nm0.charAt(0) === "@" ? nm0 : "@" + nm0) + (tk0 > 0 ? " ×" + tk0 : "");
      }).filter(function (s) { return s !== ""; });
      var rest0 = det.length - 20;
      if (!head0.length) return "";
      return "(" + head0.join(", ") + (rest0 > 0 ? " 외 " + rest0 + "명" : "") + ")";
    }
    var names = ceEntryNames(r);
    if (!names.length) return "";
    var head = names.slice(0, 20);
    var rest = names.length - head.length;
    return "(" + head.join(", ") + (rest > 0 ? " 외 " + rest + "명" : "") + ")";
  }

  function ceRoundResultText(r) {
    var miss = !!r.is_miss;
    var name = String(r.winner_youtube_name || r.winner_name || "");
    if (miss) return "💥 꽝";
    if (!name) return "⏹ 마감";
    return name.charAt(0) === "@" ? "🎉 " + name : "🎉 @" + name;
  }

  function ceHistoryRow(r) {
    var miss = !!r.is_miss;
    var name = String(r.winner_youtube_name || r.winner_name || "");
    var pay = ceRoundPay(r);
    var li = document.createElement("li");
    li.className = "ce-item ce-round" + (miss ? " is-miss" : (name ? " is-win" : " is-done"))
      + (pay && pay.cls === "wait" ? " is-unpaid" : "");

    var no = document.createElement("span");
    no.className = "ce-round__no";
    no.textContent = "#" + (r.round_no != null ? r.round_no : "-") + "회차";

    /* v21 — 정시 룰렛 / 게이지 보너스 룰렛 구분 배지 */
    var kind = String(r.kind || r.round_kind || "time");
    var kindEl = document.createElement("span");
    kindEl.className = "ce-tag ce-tag--kind" + (kind === "gauge" ? " is-gauge" : "");
    kindEl.textContent = kind === "gauge" ? "🎁 게이지" : "⏱ 정시";
    kindEl.title = kind === "gauge" ? "게이지 보너스 룰렛 회차" : "정시(시간) 룰렛 회차";

    var tm = document.createElement("span");
    tm.className = "ce-tm";
    tm.textContent = String(r.time || "");

    var res = document.createElement("span");
    res.className = "ce-round__res";
    res.textContent = ceRoundResultText(r);

    var cnt = Number(r.entry_count) || 0;
    var tail = document.createElement("span");
    tail.className = "ce-round__tail";
    if (miss) tail.textContent = cnt ? "응모 " + cnt + "명" : "응모 없음";
    else if (name) tail.textContent = (Number(r.prize_points) || ceRoundPrize()).toLocaleString("ko-KR") + "P · 응모 " + cnt + "명";
    else tail.textContent = cnt ? "응모 " + cnt + "명" : "응모 없음";

    li.appendChild(no);
    li.appendChild(kindEl);
    li.appendChild(tm);
    li.appendChild(res);

    /* ✅ 지급완료 / ⏳ 미지급 — 회차마다 지급 여부가 바로 보이게 */
    if (pay) {
      var payEl = document.createElement("span");
      payEl.className = "ce-round__pay " + pay.cls;
      payEl.textContent = pay.text;
      payEl.title = pay.title;
      li.appendChild(payEl);
    }
    li.appendChild(tail);

    /* 누가 응모했는데 꽝이 됐는지 — 실제 응모자 닉네임을 한 줄로 */
    var namesTxt = ceEntryNamesText(r);
    if (namesTxt) {
      var names = document.createElement("span");
      names.className = "ce-round__names";
      names.textContent = namesTxt;
      li.appendChild(names);
    }
    return li;
  }

  /* 응모자가 1명 이상 있었던 회차인지 — 내역에는 이런 회차만 보여준다 */
  function ceHasEntries(r) {
    if (!r) return false;
    var list = Array.isArray(r.entries) ? r.entries : [];
    var hasName = list.some(function (x) {
      return String(x == null ? "" : x).trim() !== "";
    });
    return hasName || (Number(r.entry_count) || 0) > 0;
  }

  /* 룰렛 내역 두 곳 — 정시(채팅) 회차는 #ceHistory, 게이지 회차는 #cgHistory 에 따로 그린다. */
  var CE_HIST_TARGETS = {
    time: { list: "ceHistory", count: "ceHistoryCount", empty: "ceHistoryEmpty" },
    gauge: { list: "cgHistory", count: "cgHistoryCount", empty: "cgHistoryEmpty" }
  };

  function ceRenderHistory(which, rounds) {
    var tgt = CE_HIST_TARGETS[which] || CE_HIST_TARGETS.time;
    var ul = $(tgt.list);
    if (!ul) return;
    var all = Array.isArray(rounds) ? rounds : [];
    /* 응모자 0명(응모 없음) 회차는 내역에서 숨긴다 — 당첨이든 꽝이든 응모자가 있었던 회차만 */
    var list = all.filter(ceHasEntries);
    var cnt = $(tgt.count);
    if (cnt) cnt.textContent = String(list.length);
    var empty = $(tgt.empty);
    if (empty) empty.hidden = list.length > 0;
    /* 폴링마다 다시 그려 스크롤이 튀지 않도록, 내용이 그대로면 건드리지 않는다. */
    var sig = ceLink.rev + "#" + ceHistorySignature(list);
    if (sig === ceLink.histSigs[which] && ul.childElementCount === list.length) return;
    ceLink.histSigs[which] = sig;
    ul.textContent = "";
    list.forEach(function (r) { ul.appendChild(ceHistoryRow(r)); });
  }

  function renderChatEvent() {
    var panel = $("chatEventPanel");
    if (!panel) return;
    var d = chatEvent.data;
    var round = d && d.round ? d.round : null;

    $("ceRound").textContent = round ? (round.round_no + "회차") : "없음";
    $("ceClock").textContent = ceClockText();
    var st = $("ceState");
    if (st) st.textContent = ceStateText();
    $("ceCount").textContent = d ? String(d.entry_count || 0) : "0";
    $("ceCount2").textContent = d ? String(d.entry_count || 0) : "0";
    $("ceDraws").textContent = d ? String(d.draws_today || 0) : "0";

    /* 회차 시간(분) — 저장된 기본값으로 입력창을 맞추고, 지금 회차 시간을 한눈에 */
    try {
      if (d && d.default_minutes != null) {
        var defMin = Number(d.default_minutes);
        if (defMin > 0) ceMin.saved = Math.round(defMin);
      }
      var durEl = $("ceDur");
      if (durEl) durEl.textContent = ceRoundMinutes() + "분";
    } catch (e) { /* 시간 표시가 실패해도 응모·추첨 패널은 그대로 돈다 */ }

    /* 당첨 포인트(P) — 저장된 기본값 + 지금 회차의 실제 당첨금 */
    try {
      if (d && d.default_reward_points != null) {
        var defPt = Number(d.default_reward_points);
        if (defPt >= CE_PRIZE_MIN) cePrize.saved = Math.round(defPt);
      }
    } catch (e2) { /* 금액 표시가 실패해도 패널은 그대로 돈다 */ }
    try { ceSyncMinUi(); } catch (e3) {}
    try { ceSyncPrizeUi(); } catch (e4) {}

    /* 최소 인원(명) — 저장된 기본값 + 지금 회차에 적용 중인 값 */
    try {
      if (d && d.default_min_participants != null) {
        var defPpl = Number(d.default_min_participants);
        if (defPpl >= CE_PPL_MIN) cePpl.saved = Math.round(defPpl);
      }
    } catch (e5) { /* 인원 표시가 실패해도 패널은 그대로 돈다 */ }
    try { ceSyncPplUi(); } catch (e6) {}

    var entries = d && Array.isArray(d.entries) ? d.entries : [];
    var list = $("ceEntries");
    list.textContent = "";
    entries.forEach(function (e) {
      var li = document.createElement("li");
      li.className = "ce-item";
      var no = document.createElement("span");
      no.className = "ce-no";
      no.textContent = String(e.no != null ? e.no : "");
      var nm = document.createElement("span");
      nm.className = "ce-name";
      nm.textContent = String(e.name || "시청자");
      li.appendChild(no);
      li.appendChild(nm);
      /* v20 — 이번 회차 인정된 채팅 수(표) */
      var tks = Math.round(Number(e.tickets) || 0);
      if (tks > 0) {
        var tkb = document.createElement("span");
        tkb.className = "ce-tk";
        tkb.textContent = "×" + tks;
        tkb.title = "이번 회차에 인정된 채팅 수(표) — 많을수록 당첨확률이 높습니다.";
        li.appendChild(tkb);
      }
      var winsT = Number(e.wins_time_today != null ? e.wins_time_today : e.wins_today) || 0;
      var winsG = Number(e.wins_gauge_today) || 0;
      if (winsT > 0 || winsG > 0) {
        var tag = document.createElement("span");
        tag.className = "ce-tag" + (winsT >= 1 && winsG >= 1 ? " warn" : "");
        tag.textContent = "오늘 정시 " + winsT + " · 게이지 " + winsG;
        tag.title = "오늘 정시 룰렛 " + winsT + "회 · 게이지 보너스 룰렛 " + winsG + "회 당첨 (각 1회까지)";
        li.appendChild(tag);
      }
      list.appendChild(li);
    });
    $("ceEntriesEmpty").hidden = entries.length > 0;

    /* v20 — 유튜브 일반 채팅 수집 상태(마지막 폴링이 언제였는지) */
    var live = d && d.live ? d.live : null;
    var liveEl = $("ceLive");
    if (liveEl) {
      if (!live) {
        liveEl.hidden = true;
      } else {
        var okAt = live.last_ok_at ? Date.parse(live.last_ok_at) : 0;
        var ago = okAt ? Math.max(0, Math.round((Date.now() - okAt) / 1000)) : null;
        liveEl.hidden = false;
        liveEl.style.color = live.last_error ? "#ffc07a" : "#9fe7b4";
        liveEl.textContent = live.last_error
          ? "⚠️ 채팅 수집 오류: " + String(live.last_error).slice(0, 60)
          : (ago == null
            ? "💬 유튜브 채팅 수집 대기 중…"
            : "💬 유튜브 채팅 수집 중 — " + (ago < 60 ? ago + "초 전" : Math.round(ago / 60) + "분 전") + " 확인 · 마지막 " + (Number(live.last_count) || 0) + "개 읽음");
      }
    }

    /* 오늘 당첨자 — 게이지 보너스 룰렛 당첨은 게이지 패널(#cgWinners), 정시(채팅) 당첨은 채팅 이벤트 패널(#ceWinners)에 따로 */
    var winners = d && Array.isArray(d.winners_today) ? d.winners_today : [];
    ceRenderWinners("gauge", winners.filter(ceIsGauge));
    ceRenderWinners("time", winners.filter(function (w) { return !ceIsGauge(w); }));

    /* 오늘 룰렛 내역 — 당첨자만이 아니라 꽝까지 포함한 오늘 회차 전체 · 게이지 회차 / 정시 회차 따로 */
    var todayRounds = d && Array.isArray(d.today_rounds) ? d.today_rounds : [];
    ceRenderHistory("gauge", todayRounds.filter(ceIsGauge));
    ceRenderHistory("time", todayRounds.filter(function (r) { return !ceIsGauge(r); }));

    if (chatEvent.error) ceSetResult(chatEvent.error, "err");
    else if (chatEvent.result) ceSetResult(chatEvent.result, chatEvent.resultKind);

    var cand = Math.max(0, Number(d && d.candidates) || 0);
    /* 인원(0명 포함)·남은 시간과 무관하게 항상 활성 — 서버도 0명이면 [꽝, 꽝, 꽝]으로 회차만 마감 */
    $("ceDrawBtn").disabled = !!chatEvent.busy;
    $("ceDrawBtn").classList.toggle("is-ready", !chatEvent.busy);

    ceSyncStartLabel();
    if (round) {
      var n = Number(d.entry_count) || 0;
      if (cand < 1 && !chatEvent.busy && chatEvent.resultKind !== "err") {
        ceSetResult(n > 0
          ? "응모 " + n + "명 · 오늘 정시 당첨 → 추첨 가능 0명"
          : "응모 0명", "");
        chatEvent.hint = true;
      } else if (chatEvent.hint) {
        /* 응모자가 들어오면 “응모 0명” 안내를 지운다 */
        chatEvent.hint = false;
        ceSetResult("", "");
      }
    }
  }

  function ceBusy(on) {
    chatEvent.busy = !!on;
    $("ceStartBtn").disabled = !!on;
    $("ceDrawBtn").disabled = !!on;
    $("ceReloadBtn").disabled = !!on;
    var saveBtn = $("ceSaveMinBtn");
    if (saveBtn && !ceMin.saving) saveBtn.disabled = !!on;
    var savePrizeBtn = $("ceSavePrizeBtn");
    if (savePrizeBtn && !cePrize.saving) savePrizeBtn.disabled = !!on;
    var savePplBtn = $("ceSavePplBtn");
    if (savePplBtn && !cePpl.saving) savePplBtn.disabled = !!on;
  }

  function startChatEventRound(force) {
    var s = store();
    if (!s || !dbMode()) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    var mins = ceMinutesValue();
    /* 입력창에 저장 안 된 금액이 남아 있으면 먼저 저장하고 시작 — 안내문 그대로 [▶ N분 시작]으로 바로 적용 */
    if (cePrize.touched && cePrizeValue() !== cePrize.saved) {
      var typed = cePrizeValue();
      if (!window.confirm("당첨 포인트를 " + cePts(typed) + "P로 저장하고 " + mins + "분 회차를 시작할까요?\n\n· 저장하면 다음 회차부터도 계속 " + cePts(typed) + "P로 시작합니다.")) return;
      ceSavePrize(true).then(function (r) {
        if (r && r.ok) startChatEventRound(force);
        else ceSetResult((r && r.error) || "당첨 포인트를 저장하지 못해 회차를 시작하지 않았습니다.", "err");
      });
      return;
    }
    var prize = cePrize.saved || CE_PRIZE_DEF;
    ceBusy(true);
    s.startChatEventRound(mins, prize, !!force)
      .then(function (res) {
        ceBusy(false);
        var no = res && res.round_no ? res.round_no : "";
        var applied = Number(res && res.duration_minutes) || mins;
        var pts = Number(res && res.reward_points) || prize;
        if (res && res.extended) {
          var kept = Number(res.kept_entries) || 0;
          ceSetResult("▶ " + no + "회차 " + applied + "분 연장 — 응모자 " + kept + "명 그대로 이어서 다음 " + applied + "분이 시작되었습니다."
            + " (이 회차 당첨 " + cePts(pts) + "P)", "ok");
          toast("▶ " + no + "회차 " + applied + "분 연장(응모자 유지)", "ok");
        } else {
          ceSetResult("▶ " + no + "회차 " + applied + "분 · 당첨 " + cePts(pts) + "P 타이머를 시작했습니다. 시청자가 채팅을 치면 자동으로 응모됩니다(모든 채팅 인정).", "ok");
          toast("▶ " + no + "회차 " + applied + "분 · " + cePts(pts) + "P 시작!", "ok");
        }
        return loadChatEvent();
      })
      .catch(function (err) {
        ceBusy(false);
        var msg = (err && err.message) || "회차를 시작하지 못했습니다.";
        if (!force && msg.indexOf("아직 추첨하지 않은") === 0) {
          if (window.confirm(msg + "\n\n그래도 닫고 새 " + mins + "분 회차를 시작할까요?")) {
            startChatEventRound(true);
            return;
          }
          ceSetResult("새 회차 시작을 취소했습니다. [🎲 추첨 돌리기]로 먼저 추첨해 주세요.", "");
          return;
        }
        ceSetResult(msg, "err");
        toast("회차를 시작하지 못했습니다.", "err");
      });
  }

  /* 회차가 있을 때: 확인 → 추첨 실행 */
  function ceConfirmAndDraw(s) {
    var d = chatEvent.data || {};
    if (!d.round) {
      ceSetResult("추첨할 회차가 없습니다.", "err");
      return;
    }
    var n = Number(d.entry_count) || 0;
    var cand = 0;
    var entries = Array.isArray(d.entries) ? d.entries : [];
    entries.forEach(function (e) { if ((Number(e.wins_time_today != null ? e.wins_time_today : e.wins_today) || 0) < 1) cand++; });
    if (!entries.length) cand = Math.max(0, Number(d.candidates) || 0);
    var mp = ceRoundMinPpl();
    var oddsLine;
    if (cand < 1) {
      oddsLine = "\n응모자가 없어 [꽝, 꽝, 꽝] — 당첨자·적립금 없이 회차만 마감합니다.";
    } else if (cand < mp) {
      oddsLine = "\n지금 추첨 가능 " + cand + "명 — 최소 " + mp + "명보다 적어 추첨하지 않고 그 응모자를 유지한 채 타이머를 다시 시작합니다.";
    } else if (cand === 1) {
      oddsLine = "\n응모 1명 — 꽝 없이 그 1명이 바로 당첨됩니다(100%).";
    } else if (cand === 2) {
      oddsLine = "\n응모 2명 — 꽝 없이 [참여자 2칸] 룰렛을 돌려 1명이 당첨됩니다.";
    } else {
      oddsLine = "\n" + cand + "명 — 꽝 없이 응모자 중 1명을 뽑습니다.";
    }
    /* 최소 인원 미만이면 서버가 보류한다 → 확인창 없이 바로 호출해 안내만 받는다 */
    if (!(cand >= 1 && cand < mp)) {
      if (!window.confirm("지금 바로 추첨합니다. (남은 시간과 상관없이 즉시 추첨)\n응모자 " + n + "명 중 1명을 추첨합니다.\n(오늘 정시 룰렛에 이미 당첨된 사람은 후보에서 빠집니다 — 게이지 보너스 룰렛은 따로 셉니다)" + oddsLine + "\n회원 연결된 당첨자는 당첨 즉시 적립금이 자동 지급됩니다.\n회원 미연결 당첨자는 오픈톡 확인 후 회원을 연결해 [지급] 버튼으로 직접 지급합니다.")) return;
    }
    ceBusy(true);
    s.drawChatEventWinner()
      .then(function (res) {
        ceBusy(false);
        /* 최소 인원 미만 → 서버가 추첨하지 않고 응모자를 유지한 채 타이머만 다시 시작했다 */
        if (res && res.held) {
          var heldMin = Number(res.min_participants) || ceRoundMinPpl();
          var heldCand = Number(res.candidates) || 0;
          var heldDur = Number(res.duration_minutes) || ceRoundMinutes();
          ceSetResult("⏸️ 최소 " + heldMin + "명이 모이지 않아 추첨하지 않았습니다 — 추첨 가능 " + heldCand + "명(응모 유지) 그대로 "
            + (res.round_no != null ? res.round_no + "회차 " : "") + heldDur + "분 타이머를 다시 시작했습니다. [👥 최소 인원]을 낮추면 바로 추첨할 수 있습니다.", "");
          toast("최소 인원 미만 — 추첨 보류", "");
          return loadChatEvent();
        }
        var isMiss = !!(res && (res.miss || res.is_miss));
        var nextMin = Number(res && res.next_duration_minutes) || ceMin.saved || CE_MIN_DEF;
        if (isMiss) {
          var zeroLine = Number(res && res.candidates) < 1;
          ceSetResult(zeroLine
            ? "🎲 응모자 0명 — [꽝, 꽝, 꽝] 꽝으로 " + (res.round_no != null ? res.round_no + "회차" : "이번 회차") + "를 마감했습니다. (당첨자 없음 · 적립금 0원) 다음 " + nextMin + "분 회차가 자동으로 시작되었습니다."
            : "😅 아쉽지만 꽝이 나왔습니다! (" + (res.round_no != null ? res.round_no + "회차" : "이번 회차") + " 추첨 · 당첨자 없음 · 적립금 0원) 다음 " + nextMin + "분 회차가 자동으로 시작되었습니다.", "");
          toast(zeroLine ? "🎲 응모 0명 — 꽝으로 회차를 마감했습니다." : "😅 아쉽지만 꽝이 나왔습니다!", "");
          return loadChatEvent();
        }
        var name = res && res.name ? res.name : "당첨자";
        var pts = res && res.points ? Number(res.points) : ceRoundPrize();
        var wins = res && res.wins_today ? Number(res.wins_today) : 1;
        var solo = Number(res && res.candidates) === 1;
        var autoGranted = !!(res && res.auto_granted && res.points_granted);
        if (autoGranted) {
          var autoLine = " " + (res.linked_member ? res.linked_member + " 님(회원 연결됨)" : "회원 연결된 분")
            + " — " + pts.toLocaleString("ko-KR") + "P 자동 지급 완료"
            + (res.balance != null ? " (잔액 " + Number(res.balance).toLocaleString("ko-KR") + "P)" : "") + " · 오늘 미사용 시 자정 24:00 소멸.";
          ceSetResult("🎉 추첨 완료! @" + name + " 님 당첨 — " + pts.toLocaleString("ko-KR") + "P (오늘 " + wins + "회째)" + (solo ? " · 응모 1명이라 꽝 없이 바로 당첨" : "") + "." + autoLine + " 다음 " + nextMin + "분 회차가 자동으로 시작되었습니다.", "ok");
        } else {
          var payLine = (res && res.linked_member)
            ? " " + res.linked_member + " 님과 연결돼 있지만 자동 지급되지 않았습니다 — [오늘 정시 당첨자]에서 [지급]을 눌러 주세요."
            : " [오늘 정시 당첨자]에서 회원을 검색해 연결하면 [지급] 버튼이 열립니다.";
          ceSetResult("🎉 추첨 완료! @" + name + " 님 당첨 — " + pts.toLocaleString("ko-KR") + "P (오늘 " + wins + "회째)" + (solo ? " · 응모 1명이라 꽝 없이 바로 당첨" : "") + " — 아직 지급 전입니다." + payLine + " 다음 " + nextMin + "분 회차가 자동으로 시작되었습니다.", "ok");
        }
        toast("@" + name + " 님 당첨!", "ok");
        if (window.APOStore && window.APOStore.emit) { /* 오버레이는 자체 폴링으로 즉시 반영 */ }
        return loadChatEvent();
      })
      .catch(function (err) {
        ceBusy(false);
        ceSetResult((err && err.message) || "추첨하지 못했습니다.", "err");
        toast("추첨하지 못했습니다.", "err");
      });
  }

  /* [🎲 추첨 돌리기] — 응모 인원·남은 시간과 무관하게 언제든 추첨.
     진행 중인 회차가 없으면(대기·추첨 완료) 입력한 시간의 회차를 새로 열고 바로 추첨한다. */
  function drawChatEventWinner() {
    var s = store();
    if (!s || !dbMode()) { toast("DB 연동 후에 쓸 수 있습니다.", "err"); return; }
    if (chatEvent.busy) return;
    var d = chatEvent.data;
    if (d && d.round) { ceConfirmAndDraw(s); return; }
    var mins = ceMinutesValue();
    if (!window.confirm("진행 중인 " + mins + "분 회차가 없습니다.\n새 " + mins + "분 회차를 시작한 뒤 바로 추첨할까요?\n(응모자가 없으면 [꽝, 꽝, 꽝] 꽝으로 회차만 마감합니다)")) return;
    ceBusy(true);
    s.startChatEventRound(mins, cePrize.saved || CE_PRIZE_DEF, true)
      .then(function () { return loadChatEvent(); })
      .then(function () {
        ceBusy(false);
        if (chatEvent.data && chatEvent.data.round) ceConfirmAndDraw(s);
        else ceSetResult("회차를 시작하지 못했습니다.", "err");
      })
      .catch(function (err) {
        ceBusy(false);
        ceSetResult((err && err.message) || "회차를 시작하지 못했습니다.", "err");
        toast("회차를 시작하지 못했습니다.", "err");
      });
  }


  function wireChatEvent() {
    if (!$("chatEventPanel")) return;
    $("ceReloadBtn").addEventListener("click", function () { loadChatEvent(); });
    $("ceStartBtn").addEventListener("click", function () { startChatEventRound(false); });
    $("ceDrawBtn").addEventListener("click", drawChatEventWinner);

    /* 회차 시간(분) — 빠른 선택 칩 · 직접 입력 · 저장 */
    var chips = $("ceMinChips");
    if (chips) {
      chips.addEventListener("click", function (e) {
        var chip = e.target.closest("[data-ce-min]");
        if (!chip) return;
        var n = Number(chip.getAttribute("data-ce-min")) || CE_MIN_DEF;
        var box = $("ceMinutes");
        if (box) box.value = String(n);
        ceMin.touched = true;
        ceSyncMinUi();
      });
    }
    var minBox = $("ceMinutes");
    if (minBox) {
      minBox.addEventListener("input", function () {
        ceMin.touched = true;
        ceSyncMinUi();
      });
      /* 칸을 벗어나면 1~180 밖의 값은 다듬어 보여준다 */
      minBox.addEventListener("blur", function () {
        var n = ceMinutesValue();
        minBox.value = String(n);
        ceSyncMinUi();
      });
      minBox.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); ceSaveMinutes(); }
      });
    }
    var saveMin = $("ceSaveMinBtn");
    if (saveMin) saveMin.addEventListener("click", ceSaveMinutes);

    /* 당첨 포인트 — 빠른 선택 칩 · 직접 입력 · 저장 */
    var prizeChips = $("cePrizeChips");
    if (prizeChips) {
      prizeChips.addEventListener("click", function (e) {
        var chip = e.target.closest("[data-ce-prize]");
        if (!chip) return;
        var n = Number(chip.getAttribute("data-ce-prize")) || CE_PRIZE_DEF;
        var box = $("cePrizeInput");
        if (box) box.value = String(n);
        cePrize.touched = true;
        ceSyncPrizeUi();
      });
    }
    var prizeBox = $("cePrizeInput");
    if (prizeBox) {
      prizeBox.addEventListener("input", function () {
        cePrize.touched = true;
        ceSyncPrizeUi();
      });
      /* 칸을 벗어나면 100~100,000 밖의 값은 다듬어 보여준다 */
      prizeBox.addEventListener("blur", function () {
        var n = cePrizeValue();
        prizeBox.value = String(n);
        ceSyncPrizeUi();
      });
      prizeBox.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); ceSavePrize(false); }
      });
    }
    var savePrize = $("ceSavePrizeBtn");
    if (savePrize) savePrize.addEventListener("click", function () { ceSavePrize(false); });

    /* 최소 인원 — 빠른 선택 칩 · 직접 입력 · 저장 */
    var pplChips = $("cePplChips");
    if (pplChips) {
      pplChips.addEventListener("click", function (e) {
        var chip = e.target.closest("[data-ce-ppl]");
        if (!chip) return;
        var n = Number(chip.getAttribute("data-ce-ppl")) || CE_PPL_DEF;
        var box = $("cePplInput");
        if (box) box.value = String(n);
        cePpl.touched = true;
        ceSyncPplUi();
      });
    }
    var pplBox = $("cePplInput");
    if (pplBox) {
      pplBox.addEventListener("input", function () {
        cePpl.touched = true;
        ceSyncPplUi();
      });
      /* 칸을 벗어나면 1~50 밖의 값은 다듬어 보여준다 */
      pplBox.addEventListener("blur", function () {
        var n = cePplValue();
        pplBox.value = String(n);
        ceSyncPplUi();
      });
      pplBox.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); ceSavePpl(); }
      });
    }
    var savePpl = $("ceSavePplBtn");
    if (savePpl) savePpl.addEventListener("click", ceSavePpl);

    setInterval(function () {
      if (loggedIn() && dbMode() && adminTab === "event" && !document.hidden) loadChatEvent();
    }, 15000);
    /* 🔔 구독 인증 지급 완료 목록 — 다른 기기에서 지급한 내역도 따라 오도록 가볍게 새로 읽습니다. */
    setInterval(function () {
      if (loggedIn() && dbMode() && adminTab === "event" && !document.hidden && !subGrantCtl.busy && !subGrantCtl.searchValue()) seSubLoadGrants();
    }, 30000);
    /* [상품 관리]를 열어 둔 동안에는 이번 회차 결제금액을 30초마다 새로 읽습니다(방송 중 주문이 들어오면 숫자가 따라 오름). */
    setInterval(function () {
      if (loggedIn() && dbMode() && adminTab === "manage" && !document.hidden) loadRoundStats(null, true);
    }, 30000);
    setInterval(function () {
      var c = $("ceClock");
      if (c && chatEvent.data && chatEvent.data.round) c.textContent = ceClockText();
    }, 1000);
  }

  /* ── 시작 ─────────────────────────────────────────────── */
  function loadAll() {
    /* 새로고침·재접속해도 보던 탭을 그대로 엽니다(주소 해시 → 마지막 탭 → 주문 관리). */
    adminTab = initialAdminTab();
    rememberTab(adminTab);
    syncTabHash(adminTab);
    renderTabs();
    /* 보던 탭 데이터만 바로 부르고, 나머지는 잠깐 뒤에 미리 받아 둡니다. */
    loadTabData(adminTab);
    if (adminTab !== "manage") {
      setTimeout(prefetchManage, 900);
    }
  }

  function boot() {
    var s = window.APOStore;
    if (!s) {
      var loading = $("adminLoading");
      if (loading) loading.hidden = true;
      var lock = $("adminLock");
      if (lock) lock.hidden = false;
      return;
    }
    s.init().then(function () {
      renderModeBanner();
      wire();
      applyLockMode();

      if (s.isDemo()) {
        if (s.isUnlocked()) showApp(null);
        else showLock("");
        return;
      }

      /* 이미 로그인된 세션이 있으면 자동으로 이어서 열기 */
      s.loadSession().then(function (session) {
        var user = (session && session.user) || null;
        if (!user) { showLock(""); return; }
        if (!s.isAdminUser(user)) { showNoAdmin(user); return; }
        showApp(user);
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
