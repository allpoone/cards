/* ============================================================
   ALL PO ONE — app.js
   cards.js 의 SITE_CONFIG / PRODUCTS 를 읽어 화면을 그립니다.
   이 파일은 수정하지 않아도 됩니다.
   ============================================================ */

(function () {
  "use strict";

  /* ── 상태 ─────────────────────────────────────────────── */
  var state = { game: "all", type: "all", edition: "all", q: "" };

  /* ── 사장님 미리보기 (?preview=<상품id>) ────────────────────
     관리자 [상품 관리]에서 상품을 누르면 이 주소로 손님 화면을 띄웁니다.
     · 숨김(비공개) 상품도 그대로 열립니다 — 손님 목록에는 안 나오는 상품 확인용.
     · 미리보기에서는 주문·장바구니·번호 선택이 눌리지 않습니다(실수로 주문이 만들어지지 않게). */
  var PREVIEW_ID = (function () {
    var m = String(location.search || "").match(/[?&]preview=([^&]+)/);
    if (!m) return "";
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  })();

  var STATUS = {
    available: { label: "판매중", order: 0 },
    low: { label: "마감임박", order: 1 },
    soldout: { label: "완판", order: 2 },
  };

  var TYPE = {
    box: { label: "박스·팩", short: "박스" },
    oripa: { label: "오리파", short: "오리파" },
    etc: { label: "기타", short: "기타" },
    single: { label: "기타", short: "기타" },   // 예전 분류 호환
  };

  var LANG = { JP: "일판", KR: "한판", EN: "영판" };
  var GAME_LABEL = { pokemon: "POKÉMON", onepiece: "ONE PIECE", other: "기타" };

  var SHRINK = { O: "슈링크 O", X: "슈링크 X", CARTON: "카톤" };

  /* ── 당첨 등급: 라스트원 · 힛 ─────────────────────────────
     당첨 카드는 [라스트원](1구)과 [힛] 두 가지로만 표시합니다.
     예전 5등급(다이아·골드·실버·브론즈) 라벨은 모두 [힛]으로 합칩니다. */
  var TIERS = [
    { key: "last", label: "라스트원", cls: "prize--last" },
    { key: "hit", label: "힛", cls: "prize--hit" },
  ];
  var TIER_BY_KEY = {};
  var TIER_ORDER = {};
  TIERS.forEach(function (t, i) { TIER_BY_KEY[t.key] = t; TIER_ORDER[t.key] = i; });

  /* 예전 라벨(다이아 / 골드 / 실버 / 브론즈 / 메인 / 어타리)은 모두 힛으로 옮겨 줍니다. */
  function tierKeyOf(item) {
    if (item && item.tier === "last") return "last";
    var s = String((item && item.label) || "");
    if (/라스트/.test(s)) return "last";
    return "hit";
  }

  /* 상품의 라인업을 등급 순서(라스트원 → 힛)로 정리 */
  function lineupOf(p) {
    var raw = (p && p.lineup && p.lineup.length ? p.lineup : (p && p.prizes)) || [];
    var rows = [];
    raw.forEach(function (x) {
      if (!x || !x.name) return;
      var key = tierKeyOf(x);
      rows.push({
        key: key,
        label: (TIER_BY_KEY[key] || {}).label || "",
        name: String(x.name),
        qty: (x.qty == null || x.qty === "") ? null : Number(x.qty) || 0,
      });
    });
    rows.sort(function (a, b) { return (TIER_ORDER[a.key] || 0) - (TIER_ORDER[b.key] || 0); });
    return rows;
  }

  function lineupMarkup(rows, note) {
    if (!rows || !rows.length) return "";
    return (
      '<div class="lineup">' +
      '<h3 class="lineup__title">당첨 라인업</h3>' +
      '<ul class="lineup__list">' +
      rows.map(function (x) {
        var cls = (TIER_BY_KEY[x.key] || {}).cls || "prize--gold";
        return '<li class="prize ' + cls + '">' +
          '<span class="prize__rank">' + esc(x.label) + "</span>" +
          '<span class="prize__name">' + esc(x.name) + "</span>" +
          (x.qty === null ? "" : '<span class="prize__qty">' + x.qty + "</span>") +
          "</li>";
      }).join("") +
      "</ul>" +
      (note ? '<p class="lineup__note">' + esc(note) + "</p>" : "") +
      "</div>"
    );
  }

  /* ── 오리파 구성 · 당첨 확률 ──────────────────────────
     상품 상세·주문서의 [구성 및 당첨 확률] 표에 쓰는 값입니다.
     개별 당첨 카드 이름은 표시하지 않습니다.
     DB의 실제 총 구수(total_slots)와 사장님이 설정한 당첨 구수(oripa_win_slots)로
     당첨·꽝 구수와 확률을 계산합니다. (확률 = 구수 ÷ 전체 구수 × 100) */
  function oddsTableOf(p) {
    var total = Math.max(0, Math.floor(Number((p && (p.totalUnits || p.totalSlots)) || 0)));
    if (!total) return null;
    var win = (p && p.winSlots != null) ? Math.floor(Number(p.winSlots)) : 1;
    if (!isFinite(win) || win < 0) win = 0;
    if (win > total) win = total;
    var rest = total - win;
    var pctOf = function (n) { return Math.round((n / total) * 10000) / 100; };
    return {
      total: total,
      win: win,
      rest: rest,
      winPct: pctOf(win),
      restPct: pctOf(rest),
    };
  }

  /* 오리파 현재 잔여 수량 */
  function oripaRemainOf(p) {
    var n = Number(p && p.remainingUnits);
    if (!isFinite(n) || n < 0) n = 0;
    return Math.floor(n);
  }

  /* 미당첨 보상 적립금 '문구' 표시 스위치
     2026-12-18: 지급 기능(DB oripa_miss_reward_*)은 그대로 두고 화면 안내 문구만 숨깁니다.
     다시 보여 주려면 true로 바꿉니다. */
  var SHOW_MISS_REWARD_TEXT = false;

  /* 미당첨 보상 적립금 표시 (꺼져 있거나 0이면 빈 문자열) */
  function missRewardText(p) {
    if (!SHOW_MISS_REWARD_TEXT) return "";
    if (!p || p.missRewardEnabled === false) return "";
    var amt = Math.floor(Number(p.missRewardAmount) || 0);
    if (!(amt > 0)) return "";
    return amt.toLocaleString("ko-KR") + "P";
  }

  /* 최저 구성 상품(일반(비당첨) 구)의 내용과 가치 — PG 심사용 공개 항목 */
  function lowestLineMarkup(p) {
    var miss = missRewardText(p);
    return (
      '<p class="odds__min">' +
      '<b>최저 구성 상품</b> · 일반(비당첨) 구에도 일판 정품 AR 카드 1장이 포함되어 배송됩니다.' +
      (miss ? " 미당첨 시 구당 <b>" + miss + "</b>가 추가 지급됩니다." : "") +
      "</p>"
    );
  }

  /* 배송 기한 · 미배송 처리 기준 */
  function shipLineMarkup() {
    return (
      '<p class="odds__ship"><b>배송</b> · 결제 확인 후 <b>영업일 기준 1~3일 이내</b> 순차 배송(국내 택배). ' +
      "재고 부족·배송 지연 등으로 미배송 시 개별 안내 후 전액 환불합니다.</p>"
    );
  }

  function oddsMarkup(p) {
    if (!p || p.type !== "oripa") return "";
    var t = oddsTableOf(p);
    var total = t ? t.total : Math.max(0, Math.floor(Number(p.totalUnits) || 0));
    var remain = oripaRemainOf(p);
    var miss = missRewardText(p);
    var head =
      '<div class="odds__head">' +
      '<h3 class="odds__title">구성 및 당첨 확률</h3>' +
      (t
        ? '<p class="odds__sum">총 <b>' + t.total + '구</b> · 당첨 <b>' + t.win + '구</b> (' + t.winPct +
          '%) · 꽝 ' + t.rest + '구</p>'
        : (total ? '<p class="odds__sum">총 <b>' + total + '구</b></p>' : "")) +
      "</div>" +
      (total
        ? '<p class="odds__stock">현재 잔여 <b data-odds-remain>' + remain + '구</b> / 전체 ' + total + '구</p>'
        : "");
    var body;
    if (!t) {
      body = '<p class="odds__note">당첨 구수와 확률은 판매 개시 전에 이 표에 표시합니다.</p>';
    } else {
      var rowsHtml = "";
      if (t.win > 0) {
        rowsHtml +=
          '<li class="odds__row prize--hit">' +
          '<span class="odds__rank">당첨</span>' +
          '<span class="odds__cards">당첨 구</span>' +
          '<span class="odds__qty">' + t.win + '구</span>' +
          '<span class="odds__pct">' + t.winPct + '%</span>' +
          '</li>';
      }
      if (t.rest > 0) {
        rowsHtml +=
          '<li class="odds__row odds__row--rest">' +
          '<span class="odds__rank">꽝</span>' +
          '<span class="odds__cards">일반(비당첨) 구 · 일판 정품 AR 카드 1장' + (miss ? " · 미당첨 보상 " + esc(miss) : "") + '</span>' +
          '<span class="odds__qty">' + t.rest + '구</span>' +
          '<span class="odds__pct">' + t.restPct + '%</span>' +
          '</li>';
      }
      body =
        (rowsHtml ? '<ul class="odds__list">' + rowsHtml + '</ul>' : "") +
        '<p class="odds__note">당첨 확률은 (당첨 구수 ÷ 전체 구수) × 100 기준입니다.</p>';
    }
    return (
      '<section class="odds" aria-label="구성 및 당첨 확률 안내">' +
      head +
      body +
      lowestLineMarkup(p) +
      shipLineMarkup() +
      refundLineMarkup() +
      "</section>"
    );
  }

  /* 확률 고지 표 아래 — 청약철회 · 환불 안내 한 줄 */
  function refundLineMarkup() {
    return (
      '<p class="odds__refund">미개봉 상태로 수령한 날부터 <b>7일 이내</b> 청약철회가 가능하며, ' +
      "개봉하거나 포장·실링을 훼손한 뒤에는 환불이 제한됩니다. " +
      '<a href="terms.html" target="_blank" rel="noopener">이용약관 제9·10조</a></p>'
    );
  }

  /* 상세 설명 (글 · 사진 블록 — 사장님이 순서대로 저장한 값) */
  function parseDescBlocks(raw) {
    var TAG = "APO_BLOCKS_V1::";
    var s = String(raw == null ? "" : raw);
    if (s.indexOf(TAG) !== 0) {
      return s.trim() ? [{ type: "text", text: s }] : [];
    }
    try {
      var arr = JSON.parse(s.slice(TAG.length));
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

  function descBlocksMarkup(raw) {
    var blocks = parseDescBlocks(raw);
    if (!blocks.length) return "";
    var html = "";
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].type === "photo") {
        if (blocks[i].url) html += '<img class="detail__desc-img" src="' + esc(blocks[i].url) + '" alt="" loading="lazy" />';
      } else {
        html += '<p class="detail__desc-p">' + esc(blocks[i].text) + "</p>";
      }
    }
    return html ? '<div class="detail__desc">' + html + "</div>" : "";
  }

  /* 판본(edition) 줄은 [미개봉 박스]를 골랐을 때만 보입니다. */
  var filterDefs = {
    game: [
      { key: "all", label: "전체" },
      { key: "pokemon", label: "포켓몬" },
      { key: "onepiece", label: "원피스" },
      { key: "other", label: "기타" },
    ],
    type: [
      { key: "all", label: "전체" },
      { key: "box", label: "박스·팩" },
      { key: "oripa", label: "오리파" },
    ],
    edition: [
      { key: "all", label: "전체" },
      { key: "KR", label: "한판(KR)" },
      { key: "JP", label: "일판(JP)" },
      { key: "EN", label: "영판(EN)" },
    ],
  };

  /* ── DOM ──────────────────────────────────────────────── */
  var $ = function (id) { return document.getElementById(id); };
  var grid, emptyState, searchInput, searchClear, resultCount, lastFocused = null;

  /* ============================================================
     화면 히스토리 — 휴대폰 뒤로가기 지원
     상품 상세(#product=ID) · 마이페이지(#mypage)는 전체 화면 페이지,
     장바구니 · 주문서 · 로그인 · 주문완료 · 주문조회는 창입니다.
     뒤로가기를 누르면 사이트 밖으로 나가지 않고 지금 열린 화면만 닫힙니다.
     shop.js 도 window.APONav 를 함께 사용합니다.
     ============================================================ */
  var Nav = (function () {
    var baseUrl = location.pathname + location.search;
    var regs = {};

    function ours(st) { return !!(st && st.apo === 1 && st.view); }
    function current() { return ours(history.state) ? history.state : null; }

    function hashFor(view, id) {
      if (view === "product") return "#product=" + encodeURIComponent(id || "");
      return "#" + view;
    }

    function save(mode, view, id, extra) {
      var st = { apo: 1, view: view };
      var k;
      if (id) st.id = id;
      if (extra) {
        for (k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) st[k] = extra[k];
        }
      }
      try {
        if (mode === "replace") history.replaceState(st, "", hashFor(view, id));
        else history.pushState(st, "", hashFor(view, id));
      } catch (e) { /* 히스토리를 쓸 수 없는 환경 — 화면만 동작합니다. */ }
    }

    function reset() {
      try { history.replaceState(null, "", baseUrl); } catch (e) { /* 무시 */ }
    }

    function register(view, handlers) {
      if (view && handlers) regs[view] = handlers;
    }

    function isOpen(view) {
      return !!(regs[view] && regs[view].isOpen && regs[view].isOpen());
    }

    function hide(view) {
      if (regs[view] && regs[view].hide) regs[view].hide();
    }

    /* 전체 화면 페이지(상품 상세 · 마이페이지)는 폰에서 일반 문서 흐름으로 열립니다.
       — 그때는 body 스크롤을 잠그지 않아 삼성 인터넷 주소창·하단 탭 바가 그대로 남고,
       — 목록 스크롤 위치를 기억했다가 페이지를 닫으면 그 자리로 되돌립니다. */
    var pageFlowMq = window.matchMedia ? window.matchMedia("(max-width: 720px)") : null;
    var pageScrollY = 0;
    var pageOpenBefore = false;

    function pageFlow() { return pageFlowMq ? pageFlowMq.matches : true; }

    /* scroll-behavior: smooth 를 잠시 꺼서 즉시 이동 (페이지를 열고 닫을 때 튀지 않게) */
    function jumpScroll(y) {
      var de = document.documentElement;
      var prev = de.style.scrollBehavior;
      de.style.scrollBehavior = "auto";
      try { window.scrollTo(0, y); } catch (e) { /* 무시 */ }
      de.style.scrollBehavior = prev;
    }

    function currentScrollY() {
      return window.pageYOffset ||
        (document.scrollingElement || document.documentElement).scrollTop || 0;
    }

    function refreshLock() {
      var any = false, page = false, popup = false, v;
      for (v in regs) {
        if (!Object.prototype.hasOwnProperty.call(regs, v) || !isOpen(v)) continue;
        any = true;
        if (v === "product" || v === "mypage") page = true;
        else popup = true;
      }
      var b = document.body;
      var openingPage = page && !pageOpenBefore;
      /* 배경 목록을 숨기기 전에 스크롤 위치를 먼저 기억해야 합니다 (숨긴 뒤에는 브라우저가 위치를 보정해 버립니다). */
      if (openingPage && pageFlow()) pageScrollY = currentScrollY();
      if (b && b.classList) {
        b.classList.toggle("modal-open", any);
        b.classList.toggle("page-open", page);
        /* 페이지 위에 주문서·로그인 같은 작은 창이 떠 있을 때만 스크롤을 잠급니다. */
        b.classList.toggle("page-popup", page && popup);
      }
      if (pageFlow()) {
        var de = document.documentElement;
        if (openingPage) {
          /* 배경 목록이 숨고 드러날 때 브라우저가 스크롤을 멋대로 맞추지 않게 합니다. */
          de.style.overflowAnchor = "none";
          jumpScroll(0);
        } else if (!page && pageOpenBefore) {
          var backY = pageScrollY;
          window.requestAnimationFrame(function () {
            jumpScroll(backY);
            window.setTimeout(function () {
              window.requestAnimationFrame(function () { de.style.overflowAnchor = ""; });
            }, 260);
          });
        }
      }
      pageOpenBefore = page;
    }

    /* 화면 열기
       mode: "push"(기본 — 한 칸 추가) · "replace"(지금 칸을 갈아끼움)
             · "fresh"(처음으로 되돌리고 새 칸 — 주문 완료처럼 흐름이 끝난 화면) */
    function show(view, id, mode) {
      if (!view) return;
      if (mode === "fresh") { reset(); save("push", view, id); return; }
      if (mode === "replace") { save("replace", view, id); return; }
      var st = current();
      if (!st) { save("push", view, id); return; }
      if (st.view === view && String(st.id || "") === String(id || "")) {
        save("replace", view, id, st.base ? { base: true } : null);
        return;
      }
      /* 지금 칸의 창이 이미 닫혀 있으면 다음 화면으로 갈아끼우는 중입니다. */
      if (st.view !== view && !isOpen(st.view)) { save("replace", view, id); return; }
      save("push", view, id);
    }

    /* 지금 칸의 이름표만 바꿉니다 (마이페이지 탭 전환 등) — 히스토리는 늘지 않습니다. */
    function relabel(view, extra) {
      var st = current();
      if (!st || st.view !== view) return;
      var next = { apo: 1, view: view }, k;
      if (st.id) next.id = st.id;
      if (st.base) next.base = true;
      if (extra) {
        for (k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) next[k] = extra[k];
        }
      }
      try { history.replaceState(next, "", location.hash || hashFor(view, st.id)); } catch (e) { /* 무시 */ }
    }

    /* 사용자가 화면을 닫을 때 — 화면을 먼저 숨기고 지금 칸을 깨끗한 메인으로 되돌립니다.
       (history.back 을 쓰지 않아 뒤이어 열리는 다른 화면과 겹치지 않습니다.
        폰 뒤로가기는 popstate → apply 로 처리됩니다.) */
    function close(view) {
      var st = current();
      hide(view);
      if (st && st.view === view) {
        /* 바로구매 주문서를 닫아도 뒤에 열려 있는 상품 상세는 그 자리에 남깁니다. */
        if (view === "checkout" && isOpen("product")) {
          save("replace", "product", (regs.product && regs.product.id) ? regs.product.id() : "");
        } else {
          reset();
        }
      }
    }

    /* 공유 링크(#product=…, #mypage)로 바로 들어왔을 때의 첫 칸 */
    function seed(view, id) {
      try {
        history.replaceState({ apo: 1, view: view, id: id || "", base: true }, "", hashFor(view, id));
      } catch (e) { /* 무시 */ }
    }

    /* 지금 히스토리에 맞춰 모든 화면을 다시 맞춥니다 */
    function apply(st) {
      var view = (st && st.view) || "", v;
      for (v in regs) {
        if (!Object.prototype.hasOwnProperty.call(regs, v)) continue;
        if (v === view) {
          if (!isOpen(v)) regs[v].show((st && st.id) || "", st || {});
        } else if (isOpen(v)) {
          regs[v].hide();
        }
      }
      refreshLock();
    }

    window.addEventListener("popstate", function () { apply(current()); });

    return {
      register: register,
      show: show,
      close: close,
      relabel: relabel,
      seed: seed,
      apply: apply,
      hide: hide,
      isOpen: isOpen,
      refreshLock: refreshLock,
      current: current,
    };
  })();
  window.APONav = Nav;

  /* ── 유틸 ─────────────────────────────────────────────── */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function won(n) {
    return "₩" + (Number(n) || 0).toLocaleString("ko-KR");
  }

  /* ── 적립금 배지 ─────────────────────────────────────── */
  function pointRate() {
    var s = window.APOStore;
    return s && s.pointRate ? s.pointRate() : 0;
  }

  /* DB 에 적립금 설정이 준비된 뒤에만 배지를 보입니다. */
  function pointsReady() {
    var s = window.APOStore;
    return !!(s && s.pointsReady && s.pointsReady());
  }

  /* 이 상품에 적용되는 적립률(%) — 상품 설정이 없으면 상점 기본 적립률 */
  function earnRateOf(p) {
    var s = window.APOStore;
    if (!p || p.earnPoints === false) return 0;
    if (s && s.productRate) return s.productRate(p);
    return pointRate();
  }

  /* 이 상품을 1개(1구) 살 때 적립 예정 포인트. 적립 제외 상품은 0 */
  function earnPointsOf(p) {
    var s = window.APOStore;
    if (!p || p.earnPoints === false || !s || !s.calcEarnPoints) return 0;
    return s.calcEarnPoints(p.price, earnRateOf(p));
  }

  /* 상품 목록 카드에는 적립 배지를 표시하지 않습니다 (2026-12-21 지시).
     적립 계산·안내는 상세 모달과 주문서/결제창에서 그대로 보여 줍니다. */

  function kakaoUrl() {
    return (SITE_CONFIG.openKakaoUrl || "").trim();
  }

  function typeOf(p) {
    return TYPE[p.type] || TYPE.box;
  }

  /* 판본: DB edition 우선, 없으면 cards.js language */
  function editionOf(p) {
    return p.edition || p.language || "";
  }

  function langOf(p) {
    var e = editionOf(p);
    return e ? (LANG[e] || e) : "";
  }

  /* 실시간 재고가 반영된 상품 목록 (store.js 가 없으면 cards.js 값 그대로) */
  function productList() {
    return window.APOStore ? APOStore.products() : PRODUCTS;
  }

  /* 상품명 끝에 적힌 수량 단위 (예: "… 1박스" → 박스, "… 1팩" → 팩)
     가운데의 '기념팩'·'낱팩' 같은 글자가 아니라, 숫자 바로 뒤에 붙은 단위만 읽습니다. */
  function nameUnitWord(p) {
    var m = String((p && p.name) || "").match(/(\d+)\s*(카톤|박스|팩)\s*$/);
    return m ? m[2] : "";
  }

  /* 수량/가격 단위
     · [미개봉 박스] 분류(type='box')는 그대로 두고, 화면 단위만 상품명을 따라갑니다.
       그래야 박스 상품은 계속 '박스', 1팩 단위 상품(북미 30주년 기념팩 1팩 등)은 '팩'으로 보입니다.
     · 이름에 단위가 없으면 지금처럼 박스(카톤 상품은 카톤)입니다. */
  function unitWord(p) {
    if (p.unit) return String(p.unit);
    if (p.type === "oripa") return "구";
    if (p.type === "etc" || p.type === "single") return nameUnitWord(p) === "팩" ? "팩" : "개";
    if (p.shrink === "CARTON") return "카톤";
    return nameUnitWord(p) === "팩" ? "팩" : "박스";
  }

  function stockText(p) {
    if (p.type === "oripa") {
      var left = Number(p.remainingUnits) || 0;
      var total = Math.max(Number(p.totalUnits) || 0, left);
      return "총 " + total + "구 · " + left + "구 남음";
    }
    var n = Number(p.remaining) || 0;
    var w = unitWord(p);
    return n > 0 ? "잔여 " + n + w : "잔여 0" + w;
  }

  /* 카드 설명 줄 — 판본(일판/영판)은 따로 감싸 보관하고, 모바일 리스트 카드에서는 숨깁니다.
     · 오리파: 아래 큰 가격(1구 ₩…)과 겹치므로 앞 가격은 빼고 '총 N구 · M구 남음'만 보여 줍니다.
     · 박스·팩: '슈링크 O/X' 문구는 빼고 '잔여 N박스'만 보여 줍니다. (포장 상태는 상세 모달에 그대로) */
  function specText(p) {
    return stockText(p);
  }

  function mainPrize(p) {
    var rows = lineupOf(p);
    return rows.length ? rows[0] : null;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return fallbackCopy(text); }
      );
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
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

  function productInfoText(p) {
    var lines = [];
    var isOripa = p.type === "oripa";
    lines.push("[" + SITE_CONFIG.shopName + (isOripa ? " 오리파 참여 문의]" : " 구매 문의]"));
    lines.push("상품: " + p.name);
    lines.push("구분: " + typeOf(p).label);
    var setLine = p.series || "";
    if (p.setCode) setLine += " (" + p.setCode + ")";
    if (setLine) lines.push("시리즈: " + setLine);
    if (langOf(p)) lines.push("판본: " + langOf(p));
    if (isOripa) {
      lines.push("가격: " + won(p.price) + " / 1구");
      lines.push("구성: " + stockText(p));
      if (mainPrize(p)) lines.push(mainPrize(p).label + ": " + mainPrize(p).name);
    } else {
      if (p.shrink) lines.push("상태: " + (SHRINK[p.shrink] || ""));
      lines.push("가격: " + won(p.price) + " / " + unitWord(p));
      lines.push("수량: " + stockText(p));
      if (p.unitNote) lines.push("비고: " + p.unitNote);
    }
    lines.push("판매 상태: " + (STATUS[p.status] || STATUS.available).label);
    return lines.join("\n");
  }

  /* ── 토스트 ───────────────────────────────────────────── */
  function toast(message, kind) {
    var stack = $("toastStack");
    if (!stack) return;
    var el = document.createElement("div");
    el.className = "toast toast--" + (kind || "info");
    el.setAttribute("role", kind === "warn" ? "alert" : "status");
    var icon = kind === "ok" ? "✅" : kind === "warn" ? "⚠️" : "💬";
    el.innerHTML =
      '<span class="toast__icon" aria-hidden="true">' + icon + "</span>" +
      '<span class="toast__msg">' + esc(message) + "</span>";
    stack.appendChild(el);
    setTimeout(function () {
      el.classList.add("toast--out");
      setTimeout(function () { el.remove(); }, 260);
    }, kind === "warn" ? 4600 : 3000);
  }

  /* ── 아트 마크업 ──────────────────────────────────────── */
  /* 카드용 작은 사진(WebP) — 목록에서는 상품 사진의 1/5 크기 파일을 써서
     내려받는 양(1.2MB → 0.3MB)을 크게 줄입니다.
     · 상세 화면과 [크게 보기]는 원본 사진을 그대로 씁니다(화질 유지).
     · 여기에 없는 사진(새로 올린 상품)은 원본 주소를 그대로 써서 화면이 깨지지 않습니다. */
  var CARD_THUMBS = {
    "db-7a297a82ad-1796715803336.jpg": "./img/cards/db-7a297a82ad-1796715803336-crown-v2.webp",
    "db-b921a371c2-1798470184233.jpg": "img/cards/db-b921a371c2-1798470184233.webp",
    "db-f87914fdaf-1795872334102.jpg": "img/cards/db-f87914fdaf-1795872334102.webp?v=20261210",
    "db-512450abb1-1795872431184.jpg": "img/cards/db-512450abb1-1795872431184.webp?v=20261210",
    "db-0fdc6cfb21-1795872408883.jpg": "img/cards/db-0fdc6cfb21-1795872408883.webp?v=20261210",
    "db-90468485c0-1795872456942.jpg": "img/cards/db-90468485c0-1795872456942.webp?v=20261210",
    "db-3a5ff8d375-1795872386618.jpg": "img/cards/db-3a5ff8d375-1795872386618.webp?v=20261210",
    "db-d115e5adf7-1796653740596.jpg": "img/cards/db-d115e5adf7-1796653740596.webp",
    "db-612543793f-1796853295235.jpg": "img/cards/db-612543793f-1796853295235.webp",
    "db-f0c424bbfa-crown151.jpg": "./img/cards/db-f0c424bbfa-crown151.webp",
    "db-f0c424bbfa-crown-bg.jpg": "./img/cards/db-f0c424bbfa-crown151.webp",
  };
  function cardPhotoSrc(url) {
    var u = String(url || "").split("?")[0];
    var base = u.substring(u.lastIndexOf("/") + 1);
    return CARD_THUMBS[base] || url;
  }

  function artMarkup(p) {
    var style =
      "--c1:" + (p.c1 || "#1b2233") + ";--c2:" + (p.c2 || "#3b4a63") +
      ";--accent:" + (p.accent || "#ffffff") + ";";
    var img = p.image
      ? '<img class="art__img" src="' + esc(cardPhotoSrc(p.image)) + '" alt="' + esc(p.name) + ' 사진" loading="lazy" decoding="async" />'
      : "";
    return (
      '<div class="art' + (p.image ? " art--photo" : "") + '" style="' + style + '">' +
      img +
      '<span class="art__noise"></span>' +
      '<span class="art__holo"></span>' +
      '<span class="art__sheen"></span>' +
      '<span class="art__frame"></span>' +
      /* 사진이 없는 카드에만 이름을 아트 안에 크게 — 사진 카드는 사진 위에 이름을 겹치지 않습니다 */
      (p.image ? "" : '<span class="art__label">' + esc(p.name) + "</span>") +
      '<span class="art__tags">' +
      '<span class="art__game" data-game="' + esc(p.game) + '">' + esc(GAME_LABEL[p.game] || "") + "</span>" +
      (p.sample ? '<span class="art__sample">SAMPLE</span>' : "") +
      "</span>" +
      "</div>"
    );
  }

  /* ── 필터 칩 ──────────────────────────────────────────── */
  function countFor(kind, key) {
    var list = productList();
    /* 판본은 미개봉 박스 안에서만 세어 줍니다. */
    if (kind === "edition") list = list.filter(function (p) { return p.type === "box"; });
    return list.filter(function (p) {
      if (key === "all") return true;
      if (kind === "edition") return editionOf(p) === key;
      return p[kind] === key;
    }).length;
  }

  function buildChips() {
    Object.keys(filterDefs).forEach(function (kind) {
      var host = document.querySelector('[data-filter="' + kind + '"]');
      if (!host) return;
      host.innerHTML = filterDefs[kind]
        .map(function (f) {
          var pressed = state[kind] === f.key ? "true" : "false";
          return (
            '<button class="chip" type="button" aria-pressed="' + pressed +
            '" data-key="' + esc(f.key) + '">' + esc(f.label) +
            '<span class="chip__n">' + countFor(kind, f.key) + "</span></button>"
          );
        })
        .join("");
    });
  }

  /* ── 필터링 ───────────────────────────────────────────── */
  function normalize(s) {
    return String(s || "").toLowerCase().replace(/\s+/g, "");
  }

  function matches(p) {
    if (state.game !== "all" && p.game !== state.game) return false;
    if (state.type !== "all" && p.type !== state.type) return false;
    if (state.type === "box" && state.edition !== "all" && editionOf(p) !== state.edition) return false;
    if (state.q) {
      var prizeNames = (p.prizes || []).map(function (x) { return x.name + " " + x.label; }).join(" ");
      var pool = normalize(
        [p.name, p.nameEn, p.series, p.setCode, langOf(p), typeOf(p).label, GAME_LABEL[p.game], prizeNames].join(" ")
      );
      var terms = normalize(state.q).split(",").filter(Boolean);
      for (var i = 0; i < terms.length; i++) {
        if (pool.indexOf(terms[i]) === -1) return false;
      }
    }
    return true;
  }

  /* ── 카드 렌더 ────────────────────────────────────────── */
  function cardMarkup(p, index) {
    /* DB 에서는 완판 상품 상태가 sold(또는 soldout)로 들어옵니다. */
    var sold = p.status === "soldout" || p.status === "sold";
    var statusKey = sold ? "soldout" : p.status;
    var st = STATUS[statusKey] || STATUS.available;
    var mp = mainPrize(p);

    /* 카드 하단은 [장바구니 담기] + [구매하기] 두 개만 — 나머지는 카드/제목을 누르면 상세 모달에서 */
    var cartBtn = sold
      ? '<button class="btn btn--ghost btn--cart" type="button" disabled>담기 불가</button>'
      : '<button class="btn btn--ghost btn--cart" type="button" data-action="cart">장바구니 담기</button>';

    var buyBtn = sold
      ? '<button class="btn btn--gold btn--buy" type="button" disabled>품절</button>'
      : '<button class="btn btn--gold btn--buy" type="button" data-action="buy">구매하기</button>';

    var actions = cartBtn + buyBtn;

    return (
      '<article class="card" data-status="' + esc(statusKey) + '" data-sold="' + (sold ? "true" : "false") +
      '" data-type="' + esc(p.type) +
      '" data-id="' + esc(p.id) + '" style="animation-delay:' + Math.min(index * 45, 360) + 'ms">' +
      '<div class="card__media">' +
      artMarkup(p) +
      '<span class="type-badge" data-type="' + esc(p.type) + '">' + esc(typeOf(p).label) + "</span>" +
      (sold ? '<div class="card__sold" aria-hidden="true"><b>SOLD OUT</b></div>' : "") +
      "</div>" +
      '<div class="card__body">' +
      '<div class="card__head">' +
      '<h3 class="card__name">' + esc(p.name) + "</h3>" +
      "</div>" +
      /* 손님 상품 카드의 상태(판매중/품절)·유형 배지는 2026-12-21 사장님 지시로 모두 땠습니다.
         품절은 사진 위 SOLD OUT 도장으로 표시합니다 (PC 사진 위 유형 배지만 기존 유지). */
      '<p class="card__set">' + esc(p.series || "") + (p.setCode ? " · " + esc(p.setCode) : "") + "</p>" +
      '<p class="card__spec">' +
      (langOf(p) ? '<span class="card__spec-lang">' + esc(langOf(p)) + " · </span>" : "") +
      esc(specText(p)) + "</p>" +
      /* 한줄 설명(subtitle) — 사장님이 입력한 값이 있을 때만 목록 카드에 표시 */
      (p.subtitle ? '<p class="card__note">' + esc(p.subtitle) + "</p>" : "") +
      (p.type === "oripa" && mp
        ? '<p class="card__prize">🏆 <b>' + esc(mp.label) + "</b> " + esc(mp.name) + "</p>"
        : "") +
      /* 가격은 단위를 앞에: 1구 ₩30,000 · 1박스 ₩… · 1팩 ₩… */
      '<div class="card__price-row">' +
      '<span class="card__unit">1' + esc(unitWord(p)) + "</span>" +
      '<span class="card__price">' + won(p.price) + "</span>" +
      "</div>" +
      '<div class="card__actions">' + actions + "</div>" +
      "</div>" +
      "</article>"
    );
  }

  /* 판본 줄은 [미개봉 박스]를 골랐을 때만 보입니다. */
  function syncFilterRows() {
    var rows = document.querySelectorAll("[data-filter-row]");
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute("data-filter-row") === "edition") {
        rows[i].hidden = state.type !== "box";
      }
    }
  }

  function render() {
    syncFilterRows();
    var list = productList().filter(matches);
    list.sort(function (a, b) {
      return (STATUS[a.status] || STATUS.available).order - (STATUS[b.status] || STATUS.available).order;
    });

    grid.innerHTML = list.map(cardMarkup).join("");
    grid.hidden = list.length === 0;
    /* 뼈대 카드를 실제 상품 카드로 다 갈아 끼웠으니 로딩 표시를 내립니다. */
    grid.classList.remove("card-grid--loading");
    grid.setAttribute("aria-busy", "false");
    emptyState.hidden = list.length !== 0;
    resultCount.innerHTML = '<b>' + list.length + "</b> / " + productList().length + "개";
    searchClear.hidden = !state.q;
  }

  function updateStats() {
    var total = $("statTotal");
    var avail = $("statAvailable");
    var oripa = $("statOripa");
    /* 히어로 통계 박스가 없는 화면에서는 아무것도 하지 않습니다. */
    if (!total || !avail || !oripa) return;
    var list = productList();
    total.textContent = list.length;
    avail.textContent = list.filter(function (p) {
      return p.status === "available" || p.status === "low";
    }).length;
    oripa.textContent = list.filter(function (p) { return p.type === "oripa"; }).length;
  }

  /* ── 상세 모달 ────────────────────────────────────────── */
  function detailMarkup(p) {
    var st = STATUS[p.status] || STATUS.available;
    var isOripa = p.type === "oripa";
    var rows = [];

    rows.push(["종목", p.game === "onepiece" ? "원피스 카드 게임" : "포켓몬 카드"]);
    rows.push(["구분", typeOf(p).label]);
    /* 시리즈는 실제 시리즈명이 있을 때만 표시 (한줄 설명을 시리즈에 섞지 않습니다) */
    if (p.series) rows.push(["시리즈", p.series + (p.setCode ? " (" + p.setCode + ")" : "")]);
    if (editionOf(p)) rows.push(["판본", langOf(p)]);

    if (isOripa) {
      rows.push(["1구 가격", won(p.price)]);
      rows.push(["구성", stockText(p)]);
    } else {
      if (p.shrink) rows.push(["포장 상태", SHRINK[p.shrink] || "-"]);
      rows.push(["수량", stockText(p)]);
      if (p.unitNote) rows.push(["단위", p.unitNote]);
      rows.push([unitWord(p) + "당 가격", won(p.price)]);
    }
    rows.push(["상태", '<span class="status-badge" data-status="' + esc(p.status) +
      '" style="position:static;display:inline-flex">' + esc(st.label) + "</span>"]);

    /* 적립금 */
    if (pointsReady() && p.earnPoints === false) {
      rows.push(["적립금", '<span class="detail__earn is-off">적립 제외 상품</span>']);
    } else if (pointsReady() && earnRateOf(p) > 0) {
      var pnt = earnPointsOf(p);
      rows.push(["적립금", '<span class="detail__earn">' + esc(unitWord(p)) + "당 " +
        (pnt > 0 ? pnt.toLocaleString("ko-KR") + "P" : "-") +
        " <em>(" + earnRateOf(p) + "% · 입금 확인 시)" + "</em></span>"]);
    }

    var lineup = "";

    return (
      '<div class="detail">' +
      /* 사진이 있으면 상세 박스를 사진 비율에 맞추고(여백 없이 꽉 차게),
         누르면 전체 화면 크게 보기(라이트박스)가 열립니다. */
      '<div class="detail__art-wrap"><div class="detail__art' +
      (p.image ? " detail__art--photo" : "") + '" style="--c1:' +
      esc(p.c1 || "#1b2233") + ";--c2:" + esc(p.c2 || "#3b4a63") + ";--accent:" + esc(p.accent || "#fff") + '"' +
      (p.image
        ? ' role="button" tabindex="0" data-photo="' + esc(p.image) + '" data-photo-alt="' + esc(p.name + " 사진") + '" aria-label="' + esc(p.name) + ' 사진 크게 보기">'
        : ">") +
      (p.image
        ? '<img class="art__img" src="' + esc(p.image) + '" alt="' + esc(p.name) + ' 사진" />' +
          '<span class="detail__zoom-hint" aria-hidden="true">🔍 크게 보기</span>'
        : '<span class="art__noise"></span><span class="art__holo" style="opacity:.7"></span><span class="art__frame"></span>') +
      "</div></div>" +
      '<div class="detail__info">' +
      '<div class="detail__kind">' +
      '<span class="badge badge--' + (p.game === "onepiece" ? "one" : "poke") + '">' +
      esc(GAME_LABEL[p.game] || "") + "</span>" +
      '<span class="type-badge" data-type="' + esc(p.type) + '" style="position:static">' + esc(typeOf(p).label) + "</span>" +
      (p.sample ? '<span class="art__sample" style="position:static">SAMPLE</span>' : "") +
      "</div>" +
      '<h2 class="detail__name" id="modalTitle">' + esc(p.name) + "</h2>" +
      (p.nameEn ? '<p class="detail__name-en">' + esc(p.nameEn) + "</p>" : "") +
      '<div class="detail__price"><strong>' + won(p.price) + "</strong><span>/ " + esc(unitWord(p)) + " · KRW</span></div>" +
      "<dl>" + rows.map(function (r) { return "<dt>" + esc(r[0]) + "</dt><dd>" + r[1] + "</dd>"; }).join("") + "</dl>" +
      (isOripa ? bonusBandMarkup() : "") +
      descBlocksMarkup(p.description) +
      /* 오리파는 전체 구수·등급별 당첨 수량과 확률, 환불 규정을 상세에 투명하게 공개합니다. */
      (isOripa ? oddsMarkup(p) : "") +
      (isOripa ? seatSectionMarkup(p) : "") +
    /* 한줄 설명(사장님 입력)은 이 자리에 그대로 표시합니다 — 샘플 note 는 더 이상 쓰지 않습니다 */
    (p.subtitle ? '<p class="detail__note">' + esc(p.subtitle) + "</p>" : "") +
      (p.soldOut
        ? '<p class="detail__sold">품절된 상품입니다. 재입고는 오픈톡으로 문의해 주세요.</p>'
        : buyMarkup(p, isOripa)) +
      "</div></div>"
    );
  }

  /* ── 오리파 선착순 첫 9구 보너스 띠 ─────────────────────
     DB(oripa_bonus_programs)의 남은 구간을 그대로 보여 주고, 모든 구간이 나가면 지웁니다.
     보너스는 회원 적립금으로만 들어가므로 비회원에게는 그 문구를 함께 알려 줍니다. */
  function bonusBandMarkup() {
    return '<div class="bonus-band" data-bonus-band hidden></div>';
  }

  /* 보너스 원자료(상품 행 또는 번호판 응답)를 화면용으로 정리 — 없거나 끝났으면 null */
  function normalizeBonus(b) {
    if (!b) return null;
    var total = Math.max(0, Math.floor(Number(b.total_slots != null ? b.total_slots : b.total) || 0));
    var per = Math.max(0, Math.floor(Number(b.points_per_slot != null ? b.points_per_slot : b.pointsPerSlot) || 0));
    var remaining = b.remaining != null
      ? Math.max(0, Math.floor(Number(b.remaining) || 0))
      : Math.max(0, total - Math.floor(Number(b.awarded_slots != null ? b.awarded_slots : b.awarded) || 0));
    if (b.active === false || total <= 0 || per <= 0 || remaining <= 0) return null;
    return { total: total, per: per, remaining: remaining };
  }

  function paintBonusBand(raw) {
    var host = document.querySelector("#modalBody [data-bonus-band]");
    if (!host) return;
    var bonus = normalizeBonus(raw);
    seat.bonus = bonus;
    if (!bonus) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    var member = !!(window.APOStore && APOStore.user && APOStore.user());
    host.hidden = false;
    host.innerHTML =
      '<span class="bonus-band__tag">🔥 선착순</span>' +
      '<span class="bonus-band__text">첫 <b>' + bonus.total + '구</b> 구매 시 구당 <b>' +
      bonus.per.toLocaleString("ko-KR") + 'P</b> 보너스</span>' +
      '<span class="bonus-band__left">남은 <b>' + bonus.remaining + '</b>구 / ' + bonus.total + '구</span>' +
      (member ? "" : '<span class="bonus-band__note">로그인 회원에게 적립</span>');
  }

  /* 수량 스테퍼 (일반 상품 · 번호판이 없는 오리파) */
  function stepperMarkup(p, hidden) {
    return (
      '<div class="qty" role="group" aria-label="수량"' + (hidden ? " hidden" : "") + ">" +
      '<button class="qty__btn" type="button" data-detail-step="-1" aria-label="수량 줄이기">−</button>' +
      '<input class="qty__input" id="detailQty" type="number" inputmode="numeric" min="1" max="' +
      p.stock + '" value="1" aria-label="수량" />' +
      '<button class="qty__btn" type="button" data-detail-step="1" aria-label="수량 늘리기">+</button>' +
      "</div>"
    );
  }

  /* ── 선택 수량 기준 금액 (상품 금액 · 배송비 · 예상 결제 금액) ── */
  function detailBuyLine(p, qty) {
    var n = Math.max(1, Number(qty) || 1);
    return { product: p, qty: n, lineTotal: (Number(p.price) || 0) * n };
  }

  /* 배송비 줄 — 배지가 먼저, 금액이 오른쪽 끝 (주문서·장바구니와 같은 규칙)
     무료일 때는 금액 대신 사유 배지만 둘다 */
  function shipFeeRowHtml(quote) {
    if (!quote || !quote.ready) {
      return '<span class="ship-cell"><span class="buy-sum__tbd">주문서에서 확인</span></span>';
    }
    var fee = Number(quote.fee) || 0;
    var label = quote.label ? String(quote.label) : "";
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

  function buySummaryFields(p, qty) {
    var s = window.APOStore;
    var n = Math.max(1, Number(qty) || 1);
    var line = detailBuyLine(p, n);
    var subtotal = line.lineTotal;
    var quote = s && s.shippingQuote ? s.shippingQuote([line]) : null;
    var fee = quote && quote.ready ? Number(quote.fee) || 0 : 0;
    var total = subtotal + fee;
    var earn = s && s.calcEarnForLines ? Number(s.calcEarnForLines([line], total, 0)) || 0 : 0;
    var out = "";

    out += '<div class="buy-sum__row"><span>상품 금액 <span class="unit-price">(' + won(p.price) + " × " + n + ")</span></span><b>" + won(subtotal) + "</b></div>";
    out += '<div class="buy-sum__row buy-sum__row--ship"><span>배송비</span>' + shipFeeRowHtml(quote) + "</div>";

    if (quote && quote.ready) {
      if (quote.pending) {
        out += '<p class="buy-sum__note">주문서에서 꽝 보상을 고르면 배송비가 정해집니다 — AR 카드 4,000원(10만원 이상 무료) 또는 적립금 0원.</p>';
      } else if (quote.bundle) {
        out += '<p class="buy-sum__note">아직 보내지 않은 주문과 함께 보내드려 배송비가 무료입니다.</p>';
      } else if (quote.reason === "charged" && quote.threshold >= 1 && quote.regular >= 1) {
        out += '<p class="buy-sum__note">' + won(Math.max(0, quote.threshold - quote.regular)) +
          " 더 담으면 무료배송이에요.</p>";
      }
    }

    out += '<div class="buy-sum__row buy-sum__row--total"><span>' + (quote && quote.pending ? "예상 결제 금액 (배송비 제외)" : "예상 결제 금액") + '</span><strong>' + won(total) + "</strong></div>";
    if (earn > 0) {
      out += '<p class="buy-sum__earn">입금 확인 시 <b>' + earn.toLocaleString("ko-KR") + "P</b> 적립</p>";
    }
    return out;
  }

  function buySummaryMarkup(p, qty) {
    return '<div class="buy-sum" id="detailBuySum" data-qty="' + (Number(qty) || 1) + '">' + buySummaryFields(p, qty) + "</div>";
  }

  /* 수량이 바뀌면 금액만 다시 계산 (입력 중 커서가 튀지 않게 이 칸만 교체) */
  function updateBuySummary(p) {
    var host = $("detailBuySum");
    if (!host) return;
    var input = $("detailQty");
    var n = input ? Math.max(1, Math.min(Number(input.max) || 999, Number(input.value) || 1)) : 1;
    host.setAttribute("data-qty", String(n));
    host.innerHTML = buySummaryFields(p, n);
  }

  function detailMissMarkup(p, isOripa) {
    if (!SHOW_MISS_REWARD_TEXT) return "";
    if (!isOripa || !p || p.missRewardEnabled === false) return "";
    var per = Math.max(0, Math.floor(Number(p.missRewardAmount) || 0));
    if (per <= 0) return "";
    return (
      '<div class="co-miss co-miss--detail" role="note" aria-label="오리파 꽝 보상 안내">' +
      '<div class="co-miss__head">' +
      '<p class="co-miss__main">🎁 미당첨 시 구당 <b>' + per.toLocaleString("ko-KR") + "P</b> 지급</p>" +
      '<span class="co-miss__badge">적립금 지급</span>' +
      "</div>" +
      '<p class="co-miss__sub">입금 확인 후 미당첨 구수만큼 적립해 드립니다.</p>' +
      "</div>"
    );
  }

  function buyMarkup(p, isOripa) {
    /* 오리파는 번호판을 불러온 뒤에야 누를 수 있게 두고, 번호판이 채워지면 풀립니다.
       (불러오기 전에 차례 되면 번호 없는 바로구매가 만들어지지 않게) */
    var wait = isOripa ? " disabled" : "";
    return (
      detailMissMarkup(p, isOripa) +
      '<div class="detail__buy' + (isOripa ? "" : " detail__buy--qty") + '">' +
      stepperMarkup(p, isOripa) +
      '<div class="detail__buy-actions">' +
      '<button class="btn btn--ghost btn--buy" type="button" data-cart-add="' + esc(p.id) + '"' + wait + '>장바구니 담기</button>' +
      '<button class="btn btn--gold btn--buy' + (isOripa ? " seat__buy" : "") + '" type="button" data-buy-now="' + esc(p.id) + '"' + wait + '>바로구매' +
      (isOripa ? "<span data-seat-buy-label>번호를 선택해 주세요</span>" : "") +
      "</button>" +
      "</div>" +
      '<span class="detail__stock">남은 수량 ' + p.stock + esc(unitWord(p)) + "</span>" +
      (isOripa ? "" : buySummaryMarkup(p, 1)) +
      (isOripa
        ? '<p class="seat__note" data-seat-buy-note hidden>선택한 번호는 주문 후 10분간 잠기고, 입금이 확인되지 않으면 다시 열립니다.</p>'
        : "") +
      "</div>"
    );
  }

  /* 번호 선택판 (오리파) — 실제 번호 상태는 불러온 뒤 채웁니다. */
  function seatSectionMarkup(p) {
    return (
      '<section class="seat" data-seat="' + esc(p.id) + '">' +
      '<div class="seat__head">' +
      '<h3 class="seat__title">번호 선택</h3>' +
      '<p class="seat__meta" data-seat-meta>불러오는 중…</p>' +
      "</div>" +
      '<p class="seat__loading" data-seat-loading>번호를 불러오는 중…</p>' +
      '<div class="seat__grid" data-seat-grid hidden></div>' +
      /* 번호판 바로 아래 — 50개씩 넘겨 보기(51구 이상일 때만) + 전체 선택 · 전체 해제 */
      '<div class="seat__pager" data-seat-pager hidden></div>' +
      '<div class="seat__tools">' +
      '<button class="seat__all" type="button" data-seat-all hidden disabled>전체 선택</button>' +
      '<button class="seat__rand" type="button" data-seat-rand-toggle hidden disabled aria-expanded="false" aria-controls="seatRandPanel">🎲 랜덤 선택</button>' +
      "</div>" +
      /* 랜덤 선택 바 — [🎲 랜덤 선택] 을 누르면 버튼 바로 아래에 열림 */
      '<div class="seat__randpanel" id="seatRandPanel" data-seat-rand-panel hidden>' +
      '<div class="seat__rand-head">' +
      '<span class="seat__rand-title">무작위로 몇 구를 뽑을까요?</span>' +
      '<span class="seat__rand-left" data-seat-rand-left></span>' +
      "</div>" +
      '<div class="seat__rand-quick">' +
      '<button class="seat__rand-chip" type="button" data-seat-rand="1">1구</button>' +
      '<button class="seat__rand-chip" type="button" data-seat-rand="3">3구</button>' +
      '<button class="seat__rand-chip" type="button" data-seat-rand="5">5구</button>' +
      '<button class="seat__rand-chip" type="button" data-seat-rand="10">10구</button>' +
      "</div>" +
      '<div class="seat__rand-custom">' +
      '<input class="seat__rand-input" type="number" inputmode="numeric" min="1" step="1" placeholder="직접 입력" aria-label="랜덤으로 뽑을 구수" data-seat-rand-input />' +
      '<button class="seat__rand-go" type="button" data-seat-rand-go>뽑기</button>' +
      "</div>" +
      "</div>" +
      '<ul class="seat__legend" data-seat-legend hidden>' +
      '<li><span class="seat__dot seat__dot--on"></span>선택 가능</li>' +
      '<li><span class="seat__dot seat__dot--picked"></span>내가 선택</li>' +
      '<li><span class="seat__dot seat__dot--off"></span>판매완료</li>' +
      '<li><span class="seat__dot seat__dot--off seat__dot--lock"></span>입금대기</li>' +
      '<li><span class="seat__dot seat__dot--hit"></span>👑 힛</li>' +
      "</ul>" +
      '<div class="seat__sum" data-seat-sum hidden></div>' +
      "</section>"
    );
  }

  /* ── 번호 선택 상태 ───────────────────────────────────── */
  var SEAT_PAGE_SIZE = 50;   /* 한 페이지에 보여줄 번호 개수 */
  var seat = { id: "", total: 0, start: 1, end: 0, price: 0, status: {}, hits: {}, picked: [], page: 0, open: false, inCart: {}, sync: false, randOpen: false };
  var modalId = "";

  function resetSeat() {
    seat = { id: "", total: 0, start: 1, end: 0, price: 0, status: {}, hits: {}, picked: [], page: 0, open: false, inCart: {}, sync: false, bonus: null, randOpen: false };
  }

  /* 장바구니에 담아둔 이 상품의 번호 (서버 상태와 별개로 이 브라우저의 장바구니 기준) */
  function cartSeatMap(pid) {
    var map = {};
    if (!window.APOStore || !pid) return map;
    var read = APOStore.getCart || APOStore.cart;
    var lines = read ? read() : null;
    for (var i = 0; i < (lines || []).length; i++) {
      var line = lines[i];
      if (!line || line.id !== pid || !line.seats || !line.seats.length) continue;
      for (var j = 0; j < line.seats.length; j++) {
        var n = Math.floor(Number(line.seats[j]) || 0);
        if (n > 0) map[n] = true;
      }
    }
    return map;
  }

  /* 번호 맵에 담긴 번호가 하나라도 있는지 */
  function hasCartSeats(map) {
    for (var k in map) if (map[k]) return true;
    return false;
  }

  /* 장바구니가 바뀌면(추가·삭제·주문 완료 자동 정리) 열려 있는 번호판에 즉시 반영 */
  function refreshCartSeats() {
    if (!seat.open || !seat.id) return;
    seat.inCart = cartSeatMap(seat.id);
    /* 장바구니에 이 상품 번호가 담긴 순간부터는 번호판 클릭이 장바구니에 바로 반영됩니다. */
    if (hasCartSeats(seat.inCart)) seat.sync = true;
    paintSeatGrid();
    paintSeatSum();
  }

  /* ── 실시간 자동 동기화 ────────────────────────────────
     autoSync(seat.sync)가 켜져 있으면 번호를 고르고 푸는 즉시 장바구니를 그 상태로 맞춥니다.
     (장바구니에 이 상품을 한 번이라도 담은 상세 화면에서만 켜지고, 이 화면을 닫기 전까지
      0개가 되어도 꺼지지 않습니다. 그래야 마지막 번호까지 뺐다가 다시 누르면 또 담깁니다.) */
  function seatSyncCart(before) {
    if (!seat.sync || !seat.id) return true;
    if (!window.APOStore || !APOStore.setOripaCartSeats) return false;
    var res = APOStore.setOripaCartSeats(seat.id, seat.picked.slice());
    seat.inCart = cartSeatMap(seat.id);
    if (!res.ok && res.reason !== "empty") {
      /* 재고·판매 상태가 바뀌어 장바구니에 못 넣었으면 화면도 원래대로 되돌립니다. */
      if (before) seat.picked = before.slice();
      toast(res.message, "warn");
      return false;
    }
    return true;
  }

  function seatCounts() {
    var avail = 0, held = 0, sold = 0;
    for (var n = seat.start; n <= seat.end; n++) {
      var s = seat.status[n] || "available";
      if (s === "held") held++;
      else if (s === "sold") sold++;
      else avail++;
    }
    return { avail: avail, held: held, sold: sold };
  }

  /* 50개씩 페이지 나누기 */
  function seatPageCount() {
    return Math.max(1, Math.ceil((seat.total || 0) / SEAT_PAGE_SIZE));
  }

  function seatPageRange(idx) {
    var from = (seat.start || 1) + idx * SEAT_PAGE_SIZE;
    var to = Math.min(seat.end || 0, from + SEAT_PAGE_SIZE - 1);
    return { from: from, to: Math.max(from, to) };
  }

  /* 그 페이지에서 아직 고를 수 있는 구수 (내가 고른 번호는 제외) */
  function seatPageRemain(idx) {
    var r = seatPageRange(idx);
    var mine = {};
    seat.picked.forEach(function (n) { mine[n] = true; });
    var n = 0;
    for (var i = r.from; i <= r.to; i++) {
      if ((seat.status[i] || "available") === "available" && mine[i] !== true) n++;
    }
    return n;
  }

  function seatPageHasPick(idx) {
    var r = seatPageRange(idx);
    for (var i = 0; i < seat.picked.length; i++) {
      if (seat.picked[i] >= r.from && seat.picked[i] <= r.to) return true;
    }
    return false;
  }

  /* 그 페이지에 장바구니에 담아둔 번호가 있는지 */
  function seatPageHasCart(idx) {
    var r = seatPageRange(idx);
    for (var k in seat.inCart) {
      if (!seat.inCart[k]) continue;
      var n = Number(k);
      if (n >= r.from && n <= r.to) return true;
    }
    return false;
  }

  /* 전체 선택 대상: 지금 고를 수 있는 모든 번호 (장바구니 번호 포함) */
  function seatAllTargets() {
    var out = [];
    for (var n = seat.start; n <= seat.end; n++) {
      if ((seat.status[n] || "available") !== "available") continue;
      out.push(n);
    }
    return out;
  }

  /* 랜덤 선택 후보: 전체 페이지(1~끝 번호)에서 아직 고를 수 있는(available) 번호 중
     내가 이미 고른 번호를 뺀 나머지. */
  function seatRandomCandidates() {
    var picked = {};
    seat.picked.forEach(function (n) { picked[n] = true; });
    var out = [];
    for (var n = seat.start; n <= seat.end; n++) {
      if ((seat.status[n] || "available") !== "available") continue;
      if (picked[n] === true) continue;
      out.push(n);
    }
    return out;
  }

  /* 빠른 버튼(1·3·5·10구)의 누적 클릭 피드백 표시를 모두 끕니다. */
  function clearSeatRandChipActive() {
    var panel = document.querySelector("[data-seat-rand-panel]");
    if (!panel) return;
    var chips = panel.querySelectorAll("[data-seat-rand].is-active");
    for (var i = 0; i < chips.length; i++) chips[i].classList.remove("is-active");
  }

  /* [🎲 랜덤 선택] 버튼·패널 상태 갱신 (남은 수에 따라 빠른 버튼·입력칸 비활성) */
  function paintSeatRandom() {
    var btn = document.querySelector("[data-seat-rand-toggle]");
    var panel = document.querySelector("[data-seat-rand-panel]");
    if (!btn) return;
    if (!seat.total) {
      btn.hidden = true;
      btn.disabled = true;
      btn.classList.remove("is-open");
      btn.setAttribute("aria-expanded", "false");
      if (panel) panel.hidden = true;
      return;
    }
    var remain = seatRandomCandidates().length;
    if (remain === 0 && seat.randOpen) seat.randOpen = false;
    btn.hidden = false;
    btn.disabled = remain === 0;
    btn.classList.toggle("is-open", !!seat.randOpen);
    btn.setAttribute("aria-expanded", seat.randOpen ? "true" : "false");
    if (!panel) return;
    panel.hidden = !seat.randOpen;
    var left = panel.querySelector("[data-seat-rand-left]");
    if (left) left.textContent = "뽑을 수 있는 번호 " + remain + "구";
    var chips = panel.querySelectorAll("[data-seat-rand]");
    for (var i = 0; i < chips.length; i++) {
      var need = Number(chips[i].getAttribute("data-seat-rand")) || 0;
      chips[i].disabled = remain < need;
    }
    var input = panel.querySelector("[data-seat-rand-input]");
    if (input) {
      input.max = String(remain);
      input.disabled = remain === 0;
      if (remain === 0) {
        if (input.value) input.value = "";
        clearSeatRandChipActive();
      } else if (Number(input.value) > remain) {
        input.value = String(remain);
      }
    }
    var go = panel.querySelector("[data-seat-rand-go]");
    if (go) go.disabled = remain === 0;
  }

  /* 랜덤 뽑기 — 후보를 Fisher-Yates 로 섞어 N개를 seat.picked 에 '추가'하고 오름차순 정렬 */
  function seatRandomPick(count) {
    var want = Math.floor(Number(count) || 0);
    var pool = seatRandomCandidates();
    if (!pool.length) {
      toast("남은 미선택 번호가 없습니다.", "warn");
      return false;
    }
    if (!isFinite(want) || want < 1) {
      toast("뽑을 구수를 1구 이상 입력해 주세요.", "warn");
      return false;
    }
    if (want > pool.length) {
      toast("남은 " + pool.length + "구까지만 뽑을 수 있습니다.", "warn");
      return false;
    }
    for (var i = pool.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    var chosen = pool.slice(0, want).sort(function (a, b) { return a - b; });
    var before = seat.picked.slice();
    seat.picked = seat.picked.concat(chosen).sort(function (a, b) { return a - b; });
    var ok = true;
    if (seat.sync) ok = seatSyncCart(before);
    if (ok) {
      var msg = "랜덤으로 " + chosen.length + "구를 추가 선택했습니다.";
      if (chosen.length <= 5) msg += " (" + chosen.join(", ") + ")";
      toast(msg, "ok");
    }
    paintSeatGrid();
    paintSeatSum();
    paintSeatAll();
    paintSeatRandom();
    return ok;
  }

  /* 번호판을 열 때 처음부터 선택해 둘 번호 = 장바구니에 담아둔 이 상품의 번호 중
     지금도 고를 수 있는(available) 번호. 팔렸거나 입금대기 중이면 뺍니다. */
  function seatInitialPicks() {
    var out = [];
    for (var k in seat.inCart) {
      if (!seat.inCart[k]) continue;
      var n = Math.floor(Number(k) || 0);
      if (n <= 0 || n < seat.start || n > seat.end) continue;
      if ((seat.status[n] || "available") !== "available") continue;
      out.push(n);
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function seatAllIsOn(targets) {
    if (!targets.length) return false;
    var picked = {};
    seat.picked.forEach(function (n) { picked[n] = true; });
    for (var i = 0; i < targets.length; i++) if (picked[targets[i]] !== true) return false;
    return true;
  }

  /* 버튼 문구: 다 골랐으면 '전체 해제', 아니면 '전체 선택' */
  function paintSeatAll() {
    var btn = document.querySelector("[data-seat-all]");
    if (!btn) return;
    if (!seat.total) {
      btn.hidden = true;
      btn.disabled = true;
      paintSeatRandom();
      return;
    }
    var targets = seatAllTargets();
    var on = seatAllIsOn(targets);
    btn.hidden = false;
    btn.disabled = targets.length === 0;
    btn.textContent = on ? "전체 해제" : "전체 선택";
    btn.classList.toggle("is-all-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    paintSeatRandom();
  }

  /* 페이지 바 (51구 이상일 때만) */
  function paintSeatPager() {
    var box = document.querySelector("[data-seat-pager]");
    if (!box) return;
    var pages = seatPageCount();
    if (pages <= 1) {
      box.innerHTML = "";
      box.hidden = true;
      return;
    }
    var html =
      '<button class="seat__pgbtn" type="button" data-seat-page="' + (seat.page - 1) + '"' +
      ' aria-label="이전 50개"' + (seat.page <= 0 ? " disabled" : "") + ">◀</button>" +
      '<div class="seat__pgrange">';
    for (var i = 0; i < pages; i++) {
      var r = seatPageRange(i);
      var on = i === seat.page;
      html +=
        '<button class="seat__pgchip' + (on ? " is-on" : "") +
        (seatPageHasPick(i) ? " is-pick" : "") +
        (seatPageHasCart(i) ? " is-cart" : "") + '" type="button" data-seat-page="' + i + '"' +
        ' aria-pressed="' + (on ? "true" : "false") + '">' +
        r.from + "~" + r.to +
        '<span class="seat__pgchip-left">(' + seatPageRemain(i) + ")</span></button>";
    }
    html += "</div>" +
      '<button class="seat__pgbtn" type="button" data-seat-page="' + (seat.page + 1) + '"' +
      ' aria-label="다음 50개"' + (seat.page >= pages - 1 ? " disabled" : "") + ">▶</button>";
    box.innerHTML = html;
    box.hidden = false;
  }

  function paintSeatGrid() {
    var host = document.querySelector("[data-seat-grid]");
    if (!host) return;
    var pages = seatPageCount();
    if (seat.page > pages - 1) seat.page = pages - 1;
    if (seat.page < 0) seat.page = 0;
    var picked = {};
    seat.picked.forEach(function (n) { picked[n] = true; });
    var range = seatPageRange(seat.page);
    var html = "";
    for (var n = range.from; n <= range.to; n++) {
      var st = seat.status[n] || "available";
      if (st === "available") {
        var on = picked[n] === true;
        var inCart = !on && seat.inCart[n] === true;
        html +=
          '<button class="seat__btn' + (on ? " is-picked" : "") + (inCart ? " is-in-cart" : "") +
          '" type="button" data-seat-num="' + n + '"' +
          ' aria-pressed="' + (on ? "true" : "false") + '" aria-label="' + n + "번" +
          (on ? " 선택됨" : inCart ? " 장바구니에 담김" : "") + '">' + n + "</button>";
      } else {
        var lock = st === "held";
        var hit = !lock && seat.hits[n] === true;
        html +=
          '<button class="seat__btn is-off' + (lock ? " is-lock" : "") + (hit ? " is-hit" : "") + '" type="button" data-seat-num="' + n +
          '" disabled aria-label="' + n + "번 " + (lock ? "입금대기" : hit ? "판매완료 힛" : "판매완료") + '">' + n + "</button>";
      }
    }
    host.innerHTML = html;
    host.hidden = false;
    paintSeatPager();
    paintSeatAll();
    var legend = document.querySelector("[data-seat-legend]");
    if (legend) legend.hidden = false;
  }

  function seatWon(n) {
    return "₩" + (Number(n) || 0).toLocaleString("ko-KR");
  }

  function paintSeatSum() {
    var box = document.querySelector("[data-seat-sum]");
    if (!box) return;
    var picked = seat.picked.slice().sort(function (a, b) { return a - b; });
    var nums = picked.length
      ? picked.slice(0, 12).map(function (n) { return "<b>#" + n + "</b>"; }).join("") +
        (picked.length > 12 ? '<span class="seat__sum-more">외 ' + (picked.length - 12) + "구</span>" : "")
      : '<span class="seat__sum-none">번호를 선택해 주세요</span>';
    box.innerHTML =
      '<div class="seat__sum-head">' +
        '<span class="seat__sum-label">선택 번호</span>' +
        '<button class="seat__sum-clear" type="button" data-seat-clear' +
          (picked.length ? "" : " hidden") + '>선택 취소</button>' +
      "</div>" +
      '<span class="seat__sum-nums">' + nums + "</span>" +
      '<span class="seat__sum-total">' + (picked.length
        ? '<span class="unit-price">' + seatWon(seat.price) + " × " + picked.length + "</span> · " + seatWon(picked.length * seat.price)
        : "0구 · " + seatWon(0)) + "</span>" +
      (function () {
        /* 선착순 첫 9구 보너스 — 남은 구간까지만 계산해 보여 줍니다. */
        var b = seat.bonus;
        if (!b || !picked.length) return "";
        var qty = Math.min(picked.length, b.remaining);
        if (qty <= 0) return "";
        return '<span class="seat__sum-bonus">🔥 선착순 보너스 <b>+' +
          (qty * b.per).toLocaleString("ko-KR") + "P</b>" +
          (qty < picked.length ? ' <em>(' + qty + "구 기준 · 남은 선착순 " + b.remaining + "구)</em>" : "") +
          "</span>";
      })();
    box.hidden = false;

    /* 장바구니에 이 상품이 담겨 있는지 — 담겨 있으면 0구여도 빼기로 눌러 줄 수 있게 둡니다. */
    var inCart = hasCartSeats(seat.inCart);

    var counts = seatCounts();
    var meta = document.querySelector("[data-seat-meta]");
    if (meta) {
      meta.innerHTML = "총 <b>" + seat.total + "구</b>" +
        (seat.start > 1 ? " <span class=\"seat__meta-range\">(" + seat.start + "~" + seat.end + "번)</span>" : "") +
        " · 잔여 <b class=\"seat__meta-left\">" +
        Math.max(0, counts.avail - picked.length) + "구</b>";
    }

    var label = document.querySelector("[data-seat-buy-label]");
    if (label) {
      label.textContent = picked.length
        ? seatWon(seat.price) + " × " + picked.length + " · " + seatWon(picked.length * seat.price)
        : "번호를 선택해 주세요";
    }
    var buyBtn = document.querySelector("#modalBody [data-buy-now]");
    var cartBtn = document.querySelector("#modalBody [data-cart-add]");
    if (buyBtn) buyBtn.disabled = picked.length === 0;
    if (cartBtn) {
      cartBtn.disabled = picked.length === 0 && !inCart;
      cartBtn.textContent = picked.length === 0 && inCart ? "장바구니에서 빼기" : "장바구니 담기";
    }
    /* 번호를 고르거나 풀 때마다 랜덤 버튼의 남은 수·비활성 상태도 맞춥니다. */
    paintSeatRandom();
  }

  /* 번호판 데이터를 화면에 적용 (없으면 기존 수량 스테퍼로 대체) */
  function applyBoard(p, board) {
    resetSeat();
    /* 번호판을 다시 불린 뒤 기준으로 선착순 보너스 띠도 최신 잔여 구간으로 다시 그립니다. */
    paintBonusBand((board && board.bonus) || p.bonus || null);
    var loading = document.querySelector("[data-seat-loading]");
    var total = Number(board && board.total_slots) || 0;
    var start = Math.max(1, Math.floor(Number(board && board.start_no) || 1));
    /* 서버 번호판의 첫 번호가 시작 번호와 다르면(예전 데이터) 실제 번호를 기준으로 */
    if (board && Array.isArray(board.seats) && board.seats.length) {
      var firstNo = Math.floor(Number(board.seats[0] && board.seats[0].n) || 0);
      if (firstNo > 0) start = firstNo;
    }
    var stepper = document.querySelector("#modalBody .detail__buy .qty");
    var buyBtn = document.querySelector("#modalBody [data-buy-now]");

    if (!total) {
      var sec = document.querySelector("[data-seat]");
      if (sec) sec.hidden = true;
      if (stepper) stepper.hidden = false;
      if (buyBtn) {
        buyBtn.classList.remove("seat__buy");
        buyBtn.disabled = false;
        var sub = buyBtn.querySelector("[data-seat-buy-label]");
        if (sub) sub.parentNode.removeChild(sub);
      }
      var cartNoSeat = document.querySelector("#modalBody [data-cart-add]");
      if (cartNoSeat) {
        cartNoSeat.disabled = false;
        cartNoSeat.textContent = "장바구니 담기";
      }
      return;
    }

    seat = {
      id: p.id,
      total: total,
      start: start,
      end: total > 0 ? start + total - 1 : 0,
      price: Number(p.price) || 0,
      status: {},
      hits: {},
      picked: [],
      page: 0,
      open: true,
      inCart: cartSeatMap(p.id),
      sync: false,
      bonus: seat.bonus || null,
      randOpen: false,
    };
    (board.seats || []).forEach(function (x) {
      if (x && x.n) {
        seat.status[x.n] = x.s || "available";
        seat.hits[x.n] = x.h === true;
      }
    });
    /* 장바구니에 담아둔 번호는 열자마자 선택된 상태로 — 상세를 다시 열어도 금액이 바로 뜨게. */
    seat.picked = seatInitialPicks();
    /* 장바구니에 이 상품 번호가 1개 이상 들어 있으면 이 화면은 실시간 동기화 모드로 시작합니다. */
    seat.sync = hasCartSeats(seat.inCart);
    if (loading) loading.hidden = true;
    if (stepper) stepper.hidden = true;
    var note = document.querySelector("[data-seat-buy-note]");
    if (note) note.hidden = false;
    paintSeatGrid();
    paintSeatSum();
  }

  function pickedSeats(pid) {
    if (!seat.open || seat.id !== pid || seat.total <= 0) return null;
    return seat.picked.slice().sort(function (a, b) { return a - b; });
  }

  /* ── 상품 사진 크게 보기 (라이트박스) ──────────────────────
     상품 상세의 사진을 누르면 전체 화면으로 원본을 크게 띄웁니다.
     · 사진 누르기 → 확대 ↔ 원래 크기
     · 바깥(배경)·× → 닫기 */
  var Photo = (function () {
    var box = null, stage = null, img = null, hint = null, zoomed = false, opener = null;

    function ensure() {
      if (!box) {
        box = $("photoViewer");
        stage = $("photoStage");
        img = $("photoImg");
        hint = $("photoHint");
      }
      return !!box;
    }

    function paintHint() {
      if (hint) hint.textContent = zoomed
        ? "사진을 누르면 원래 크기 · 바깥을 누르면 닫힘"
        : "사진을 누르면 확대 · 바깥을 누르면 닫힘";
    }

    function fit() {
      zoomed = false;
      if (!ensure()) return;
      box.classList.remove("is-zoomed");
      img.style.width = "";
      img.style.height = "";
      if (stage) { stage.scrollTop = 0; stage.scrollLeft = 0; }
      paintHint();
    }

    function toggleZoom() {
      if (!ensure() || box.hidden) return;
      if (zoomed) { fit(); return; }
      var base = img.clientWidth || 0;
      var wide = Math.max(stage.clientWidth - 20, 260);
      if (!base) base = wide;
      var next = Math.max(Math.round(base * 2.4), wide * 2);
      zoomed = true;
      box.classList.add("is-zoomed");
      img.style.width = next + "px";
      img.style.height = "auto";
      /* 확대한 사진의 가운데가 화면 가운데로 오도록 */
      var sl = Math.max(0, Math.round((stage.scrollWidth - stage.clientWidth) / 2));
      var stp = Math.max(0, Math.round((stage.scrollHeight - stage.clientHeight) / 2));
      stage.scrollLeft = sl;
      stage.scrollTop = stp;
      paintHint();
    }

    function open(src, alt, from) {
      if (!src || !ensure()) return;
      fit();
      img.alt = alt || "상품 사진";
      opener = from || document.activeElement;
      img.src = src;
      box.hidden = false;
      var closeBtn = box.querySelector(".photoview__close");
      if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { try { closeBtn.focus(); } catch (e2) { /* 무시 */ } } }
    }

    function close() {
      if (!ensure() || box.hidden) return;
      if (zoomed) fit();
      box.hidden = true;
      img.removeAttribute("src");
      img.alt = "";
      if (opener && opener.focus) {
        try { opener.focus({ preventScroll: true }); } catch (e) { try { opener.focus(); } catch (e2) { /* 무시 */ } }
      }
      opener = null;
    }

    function isOpen() { return !!ensure() && !box.hidden; }

    return { open: open, close: close, isOpen: isOpen, toggleZoom: toggleZoom, fit: fit };
  })();

  function openModal(p, silent) {
    var modal = $("detailModal");
    if (!modal) return;
    resetSeat();
    modalId = p.id;
    var body = $("modalBody");
    body.innerHTML = detailMarkup(p);
    /* 상품 행에 실린 선착순 보너스로 먼저 띠를 그리고, 번호판 응답이 오면 그 값으로 새로 고칩니다. */
    if (p.type === "oripa") paintBonusBand(p.bonus || null);
    var wasHidden = modal.hidden;
    modal.hidden = false;
    body.scrollTop = 0;
    if (wasHidden) lastFocused = document.activeElement;
    var headTitle = $("detailPageTitle");
    if (headTitle) headTitle.textContent = p.name;
    document.title = p.name + " · " + ((SITE_CONFIG && SITE_CONFIG.shopName) || "ALL PO ONE");
    Nav.refreshLock();
    if (wasHidden) {
      var backBtn = modal.querySelector(".pagehead__back") || modal.querySelector(".modal__close");
      if (backBtn) { try { backBtn.focus({ preventScroll: true }); } catch (e) { try { backBtn.focus(); } catch (e2) {} } }
    }
    if (!silent) Nav.show("product", p.id);

    /* 오리파: 시작~끝 번호 상태를 불러와 번호 선택판을 채웁니다. */
    if (p.type === "oripa" && window.APOStore && APOStore.getOripaBoard) {
      APOStore.getOripaBoard(p.id).then(function (board) {
        if (modalId !== p.id || modal.hidden) return;
        var live = findProduct(p.id) || p;
        applyBoard(live, board || {});
      });
    }
  }

  /* ── 사장님 미리보기 화면 ─────────────────────────────────
     숨김 상품도 그대로 그려 주고, 주문 버튼은 투명하게 잠깁니다.
     (버튼 모양은 손님 화면 그대로 — 누르기만 안 됩니다.) */
  function previewProduct(id) {
    var p = window.APOStore && APOStore.getProduct ? APOStore.getProduct(id) : null;
    if (p) return p;
    for (var i = 0; i < PRODUCTS.length; i++) if (PRODUCTS[i].id === id) return PRODUCTS[i];
    return null;
  }

  function enterPreview(p) {
    if (!p) return false;
    document.documentElement.classList.add("apo-preview");
    if (!$("apoPreviewStyle")) {
      var st = document.createElement("style");
      st.id = "apoPreviewStyle";
      st.textContent =
        ".apo-preview .qty,.apo-preview .detail__buy-actions,.apo-preview .seat__grid," +
        ".apo-preview .seat__pager,.apo-preview .seat__tools,.apo-preview .seat__randpanel{pointer-events:none;}" +
        ".apo-preview .detail__buy-actions .btn{opacity:.5;}";
      document.head.appendChild(st);
    }
    openModal(p, true);
    return true;
  }

  /* 화면만 숨기기 (히스토리는 손대지 않음 — 다음 화면으로 갈아끼울 때) */
  function hideDetail() {
    var modal = $("detailModal");
    if (!modal || modal.hidden) return;
    Photo.close();
    modal.hidden = true;
    $("modalBody").innerHTML = "";
    resetSeat();
    modalId = "";
    var c = SITE_CONFIG || {};
    document.title = c.pageTitle || ((c.shopName || "ALL PO ONE") + (c.tagline ? " — " + c.tagline : ""));
    Nav.refreshLock();
    if (lastFocused && lastFocused.focus) {
      try { lastFocused.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
    }
    lastFocused = null;
  }

  /* 사용자가 닫기 — 뒤로가기 한 칸으로 정리 */
  function closeModal() {
    var modal = $("detailModal");
    if (!modal || modal.hidden) return;
    Nav.close("product");
  }

  function findProduct(id) {
    if (window.APOStore) {
      var live = APOStore.getProduct(id);
      /* 숨김(비공개) 상품은 손님 화면에서 열지 않습니다(사장님 미리보기에서만 예외). */
      if (live) return (live.hidden && !PREVIEW_ID) ? null : live;
    }
    for (var i = 0; i < PRODUCTS.length; i++) if (PRODUCTS[i].id === id) return PRODUCTS[i];
    return null;
  }

  /* ── 문의 동작 ────────────────────────────────────────── */
  function inquire(p) {
    var url = kakaoUrl();
    if (!url) {
      toast(
        "오픈톡 링크가 아직 연결되지 않았습니다. 판매자에게 문의 링크 연결을 요청해 주세요.",
        "warn"
      );
      return;
    }
    if (p) {
      copyText(productInfoText(p));
      toast("상품 정보를 복사했습니다. 오픈톡에 붙여넣어 주세요.", "ok");
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  /* ── 이벤트 연결 ──────────────────────────────────────── */
  function wire() {
    ["game", "type", "edition"].forEach(function (kind) {
      var host = document.querySelector('[data-filter="' + kind + '"]');
      if (!host) return;
      host.addEventListener("click", function (e) {
        var chip = e.target.closest(".chip");
        if (!chip) return;
        state[kind] = chip.getAttribute("data-key");
        /* 박스가 아니면 판본 필터는 의미가 없습니다 → 전체로 초기화 */
        if (kind === "type" && state.type !== "box") state.edition = "all";
        buildChips();
        render();
      });
    });

    /* 헤더 종목 버튼은 상단 필터 바와 겹쳐서 없앴습니다 (필터는 아래 칩으로만) */

    var t = null;
    searchInput.addEventListener("input", function () {
      var v = searchInput.value;
      clearTimeout(t);
      t = setTimeout(function () {
        state.q = v.trim();
        render();
      }, 90);
    });
    searchClear.addEventListener("click", function () {
      searchInput.value = "";
      state.q = "";
      render();
      searchInput.focus();
    });

    function reset() {
      state = { game: "all", type: "all", edition: "all", q: "" };
      searchInput.value = "";
      buildChips();
      render();
    }
    $("resetFilters").addEventListener("click", reset);
    $("emptyReset").addEventListener("click", reset);

    grid.addEventListener("click", function (e) {
      var cardEl = e.target.closest(".card");
      if (!cardEl) return;
      var p = findProduct(cardEl.getAttribute("data-id"));
      if (!p) return;
      var btn = e.target.closest("[data-action]");
      if (btn) {
        var action = btn.getAttribute("data-action");
        /* 오리파는 번호를 골라야 하므로 상세(번호판)로 안내 */
        if ((action === "cart" || action === "buy") && p.type === "oripa") {
          e.stopPropagation();
          openModal(p);
          return;
        }
        if (action === "detail") { openModal(p); return; }
        if (action === "cart") {
          e.stopPropagation();
          var res = window.APOStore
            ? APOStore.addToCart(p.id, 1)
            : { ok: false, message: "장바구니를 사용할 수 없습니다." };
          toast(res.message, res.ok && !res.clamped ? "ok" : "warn");
          if (!res.ok && (res.reason === "stock" || res.reason === "soldout")) render();
          return;
        }
        if (action === "inquire") { e.stopPropagation(); inquire(p); return; }
        if (action === "buy") {
          e.stopPropagation();
          /* 수량을 고르고 금액을 확인할 수 있도록 상품 상세(구매 창)로 먼저 들어갑니다. */
          openModal(p);
          return;
        }
      }
      if (!e.target.closest("button")) openModal(p);
    });

    grid.addEventListener("pointermove", function (e) {
      var art = e.target.closest(".art");
      if (!art) return;
      var r = art.getBoundingClientRect();
      art.style.setProperty("--mx", ((e.clientX - r.left) / r.width) * 100 + "%");
      art.style.setProperty("--my", ((e.clientY - r.top) / r.height) * 100 + "%");
    });

    /* 수량을 직접 입력해도 금액이 바로 따라갑니다 */
    $("modalBody").addEventListener("input", function (e) {
      if (!e.target || e.target.id !== "detailQty") return;
      var p = findProduct(modalId);
      if (p) updateBuySummary(p);
    });

    /* 랜덤 직접 입력칸을 직접 고치면 빠른 버튼 피드백 표시 해제 */
    $("modalBody").addEventListener("input", function (e) {
      if (!e.target || !e.target.matches || !e.target.matches("[data-seat-rand-input]")) return;
      clearSeatRandChipActive();
    });

    /* 랜덤 직접 입력칸에서 Enter → [뽑기] */
    $("modalBody").addEventListener("keydown", function (e) {
      if (!e.target || !e.target.matches || !e.target.matches("[data-seat-rand-input]")) return;
      if (e.key !== "Enter") return;
      e.preventDefault();
      var goBtn = document.querySelector("[data-seat-rand-go]");
      if (goBtn && !goBtn.disabled) goBtn.click();
    });

    $("modalBody").addEventListener("click", function (e) {
      /* ── 상품 사진 누르기 → 크게 보기 ── */
      var photoEl = e.target.closest("[data-photo]");
      if (photoEl) {
        e.preventDefault();
        Photo.open(photoEl.getAttribute("data-photo"), photoEl.getAttribute("data-photo-alt"), photoEl);
        return;
      }

      /* 상세 설명 속 사진도 누르면 크게 보기 */
      var descPic = e.target.closest("img.detail__desc-img");
      if (descPic && descPic.getAttribute("src")) {
        e.preventDefault();
        var dp = findProduct(modalId);
        var pname = dp ? dp.name : (($("detailPageTitle") || {}).textContent || "상품");
        Photo.open(descPic.getAttribute("src"), pname + " 상세 사진", descPic);
        return;
      }

      /* ── 랜덤 선택 바 열기·닫기 ── */
      var randToggle = e.target.closest("[data-seat-rand-toggle]");
      if (randToggle) {
        if (randToggle.disabled) return;
        seat.randOpen = !seat.randOpen;
        paintSeatRandom();
        return;
      }

      /* ── 랜덤 빠른 버튼 (1·3·5·10구) — 뽑지 않고 직접 입력칸에 누적해서 채웁니다 ── */
      var randChip = e.target.closest("[data-seat-rand]");
      if (randChip) {
        if (randChip.disabled) return;
        var addN = Math.floor(Number(randChip.getAttribute("data-seat-rand")) || 0);
        if (addN < 1) return;
        var chipInput = document.querySelector("[data-seat-rand-input]");
        if (!chipInput || chipInput.disabled) return;
        var chipRemain = seatRandomCandidates().length;
        var curN = Math.floor(Number(String(chipInput.value || "").replace(/[^0-9]/g, "")) || 0);
        var nextN = curN + addN;
        var capped = false;
        if (chipRemain > 0 && nextN > chipRemain) { nextN = chipRemain; capped = true; }
        chipInput.value = String(nextN);
        var chipPanel = randChip.closest("[data-seat-rand-panel]");
        if (chipPanel) {
          var allChips = chipPanel.querySelectorAll("[data-seat-rand]");
          for (var cc = 0; cc < allChips.length; cc++) allChips[cc].classList.toggle("is-active", allChips[cc] === randChip);
        }
        if (capped) toast("남은 " + chipRemain + "구까지만 뽑을 수 있습니다.", "warn");
        /* 칩은 직접 입력칸에 포커스를 주지 않습니다(모바일 숫자 키패드가 자동으로 올라오지 않게).
           이미 입력칸에 포커스가 있던 상태라면 키패드만 내려 둡니다. */
        try {
          if (document.activeElement === chipInput) chipInput.blur();
        } catch (errChip) { /* 무시 */ }
        return;
      }

      /* ── 랜덤 직접 입력 뽑기 ── */
      var randGo = e.target.closest("[data-seat-rand-go]");
      if (randGo) {
        if (randGo.disabled) return;
        var randInput = document.querySelector("[data-seat-rand-input]");
        var raw = randInput ? String(randInput.value || "").trim() : "";
        var want = Math.floor(Number(raw));
        if (!randInput || !raw || !isFinite(want) || want < 1) {
          toast("뽑을 구수를 입력해 주세요.", "warn");
          if (randInput) { try { randInput.focus(); } catch (err) { /* 무시 */ } }
          return;
        }
        if (seatRandomPick(want) && randInput) {
          randInput.value = "";
          clearSeatRandChipActive();
        }
        return;
      }

      /* ── 선택 번호 요약 박스의 [선택 취소] — 고른 번호를 한 번에 모두 비웁니다 ── */
      var clearPick = e.target.closest("[data-seat-clear]");
      if (clearPick) {
        if (clearPick.disabled || clearPick.hidden) return;
        if (!seat.picked.length) return;
        var clearBefore = seat.picked.slice();
        seat.picked = [];
        var clearOk = true;
        if (seat.sync) clearOk = seatSyncCart(clearBefore);
        if (clearOk) toast("선택을 모두 취소했습니다.", "ok");
        paintSeatGrid();
        paintSeatSum();
        paintSeatAll();
        paintSeatRandom();
        return;
      }

      /* ── 번호판 전체 선택 · 전체 해제 ── */
      var allBtn = e.target.closest("[data-seat-all]");
      if (allBtn) {
        if (allBtn.disabled) return;
        var targets = seatAllTargets();
        if (!targets.length) return;
        var allBefore = seat.picked.slice();
        var allToast = "";
        if (seatAllIsOn(targets)) {
          seat.picked = [];
          allToast = "선택을 모두 해제했습니다.";
        } else {
          seat.picked = targets.slice();
          allToast = targets.length + "구를 모두 선택했습니다.";
        }
        /* 장바구니에 담아둔 오리파면 전체 선택·전체 해제도 장바구니에 바로 반영 (토스트는 한 번만) */
        if (seat.sync) {
          if (seatSyncCart(allBefore)) toast(allToast, "ok");
        } else {
          toast(allToast, "ok");
        }
        paintSeatGrid();
        paintSeatSum();
        return;
      }

      /* ── 번호 선택판 ── */
      var seatBtn = e.target.closest("[data-seat-num]");
      if (seatBtn) {
        if (seatBtn.disabled) return;
        var num = Number(seatBtn.getAttribute("data-seat-num"));
        var at = seat.picked.indexOf(num);
        var pickBefore = seat.sync ? seat.picked.slice() : null;
        if (at >= 0) {
          seat.picked.splice(at, 1);
        } else {
          var counts = seatCounts();
          if (seat.picked.length >= counts.avail) {
            toast("남은 " + counts.avail + "구까지만 선택할 수 있습니다.", "warn");
            return;
          }
          seat.picked.push(num);
        }
        /* 장바구니에 담아둔 오리파 — 클릭 즉시 장바구니·헤더 뱃지까지 조용히 반영하고,
           해제한 번호는 청록(장바구니) 잔상 없이 바로 '선택 가능'으로 돌아갑니다. */
        if (seat.sync) {
          seatSyncCart(pickBefore);
          paintSeatGrid();
          paintSeatSum();
          return;
        }
        var on = seat.picked.indexOf(num) >= 0;
        seatBtn.classList.toggle("is-picked", on);
        /* 장바구니에 있는 번호를 잠깐 해제한 상태는 청록(🛒) 표시로 남겨 둡니다. */
        seatBtn.classList.toggle("is-in-cart", !on && seat.inCart[num] === true);
        seatBtn.setAttribute("aria-pressed", on ? "true" : "false");
        seatBtn.setAttribute("aria-label", num + "번" + (on ? " 선택됨" : seat.inCart[num] ? " 장바구니에 담김" : ""));
        paintSeatSum();
        paintSeatPager();
        return;
      }

      /* ── 50개씩 페이지 이동 ── */
      var pageBtn = e.target.closest("[data-seat-page]");
      if (pageBtn) {
        if (pageBtn.disabled) return;
        var want = Number(pageBtn.getAttribute("data-seat-page"));
        var last = seatPageCount() - 1;
        if (!isFinite(want)) return;
        want = Math.min(last, Math.max(0, want));
        if (want === seat.page) return;
        seat.page = want;
        paintSeatGrid();
        var host = document.querySelector("[data-seat-grid]");
        if (host) {
          try { host.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (err) { /* 무시 */ }
        }
        return;
      }

      var stepBtn = e.target.closest("[data-detail-step]");
      if (stepBtn) {
        var input = $("detailQty");
        if (input) {
          var max = Number(input.max) || 1;
          var v = (Number(input.value) || 1) + Number(stepBtn.getAttribute("data-detail-step"));
          input.value = Math.min(max, Math.max(1, v));
          var sp = findProduct(modalId);
          if (sp) updateBuySummary(sp);
        }
        return;
      }

      var addBtn = e.target.closest("[data-cart-add]");
      if (addBtn) {
        var pid = addBtn.getAttribute("data-cart-add");
        var qtyEl = $("detailQty");
        var q = qtyEl ? Math.max(1, Number(qtyEl.value) || 1) : 1;
        var picks = pickedSeats(pid);
        /* 오리파 — 장바구니의 이 상품 번호를 지금 고른 번호 그대로 맞춥니다.
           (고른 걸 더하지 않고 덮어쓰기 · 다 해제했으면 장바구니에서 빼기) */
        if (picks) {
          var sync = window.APOStore && APOStore.setOripaCartSeats
            ? APOStore.setOripaCartSeats(pid, picks)
            : { ok: false, message: "장바구니를 사용할 수 없습니다." };
          toast(sync.message, sync.ok ? "ok" : "warn");
          if (!sync.ok) return;
          /* 이 상세 화면에서는 이제부터 번호 클릭이 장바구니에 바로 반영됩니다. */
          seat.sync = true;
          closeModal();
          if (window.APOShop) APOShop.openCart();
          return;
        }
        var res = window.APOStore
          ? APOStore.addToCart(pid, q)
          : { ok: false, message: "장바구니를 사용할 수 없습니다." };
        toast(res.message, res.ok && !res.clamped ? "ok" : "warn");
        if (res.ok) {
          closeModal();
          if (window.APOShop) APOShop.openCart();
        } else if (res.reason === "stock" || res.reason === "soldout") {
          render();
        }
        return;
      }

      var buyBtn = e.target.closest("[data-buy-now]");
      if (buyBtn) {
        var buyId = buyBtn.getAttribute("data-buy-now");
        var qEl = $("detailQty");
        var buyQty = qEl ? Math.max(1, Number(qEl.value) || 1) : 1;
        var buyPicks = pickedSeats(buyId);
        if (buyPicks && !buyPicks.length) {
          toast("번호를 먼저 선택해 주세요.", "warn");
          return;
        }
        var buyRes = window.APOStore && APOStore.startDirectBuy
          ? (buyPicks ? APOStore.startDirectBuy(buyId, buyPicks.length, buyPicks) : APOStore.startDirectBuy(buyId, buyQty))
          : { ok: false, message: "장바구니를 사용할 수 없습니다." };
        if (!buyRes.ok) {
          toast(buyRes.message, "warn");
          if (buyRes.reason === "stock" || buyRes.reason === "soldout") render();
          return;
        }
        /* 상품 상세는 그대로 두고 주문서만 그 위에 엽니다 — 주문서를 닫으면 이 화면으로 돌아옵니다. */
        if (window.APOShop && APOShop.openCheckout) APOShop.openCheckout("direct");
        else closeModal();
        return;
      }

      var copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        var c = findProduct(copyBtn.getAttribute("data-copy"));
        if (!c) return;
        copyText(productInfoText(c)).then(function (ok) {
          toast(ok ? "상품 정보를 복사했습니다." : "복사에 실패했습니다. 길게 눌러 직접 복사해 주세요.", ok ? "ok" : "warn");
        });
        return;
      }
      var inqBtn = e.target.closest("[data-inquire]");
      if (inqBtn) {
        var attr = inqBtn.getAttribute("data-inquire");
        inquire(attr ? findProduct(attr) : null);
      }
    });

    document.addEventListener("click", function (e) {
      var b = e.target.closest("[data-inquire]");
      if (!b) return;
      if (b.closest("#modalBody")) return;
      var id = b.getAttribute("data-inquire");
      inquire(id ? findProduct(id) : null);
    });

    $("detailModal").addEventListener("click", function (e) {
      if (e.target.closest("[data-close]") || e.target.classList.contains("modal__backdrop")) {
        closeModal();
      }
    });

    /* 사진 크게 보기 — 키보드(Enter·Space)로도 열립니다. */
    $("modalBody").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var photoEl = e.target.closest("[data-photo]");
      if (!photoEl) return;
      e.preventDefault();
      Photo.open(photoEl.getAttribute("data-photo"), photoEl.getAttribute("data-photo-alt"), photoEl);
    });

    /* 사진 크게 보기 화면 — 사진 누르면 확대/원래 크기, 바깥·× 누르면 닫기 */
    var pv = $("photoViewer");
    if (pv) {
      pv.addEventListener("click", function (e) {
        if (e.target.closest("[data-photo-close]")) { Photo.close(); return; }
        if (e.target.closest(".photoview__img")) { Photo.toggleZoom(); return; }
        Photo.close();
      });
    }

    /* 장바구니가 바뀌면 열려 있는 번호판의 '장바구니' 표시를 바로 맞춥니다. */
    window.addEventListener("apo:cart", refreshCartSeats);
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      /* 사진 크게 보기가 열려 있으면 그것만 먼저 닫힙니다. */
      if (Photo.isOpen()) { Photo.close(); return; }
      /* 주문서가 그 위에 떠 있으면 주문서가 먼저 닫힙니다 (상품 상세는 남김) */
      var co = $("checkoutModal");
      if (co && !co.hidden) return;
      closeModal();
    });

    var controls = document.querySelector(".controls");
    if (controls) {
      var onScroll = function () {
        controls.classList.toggle("is-stuck", window.scrollY > 80);
      };
      window.addEventListener("scroll", onScroll, { passive: true });
      onScroll();
    }
  }

  /* ── 초기 렌더 ────────────────────────────────────────── */
  function applyConfig() {
    var c = SITE_CONFIG;
    document.title = c.pageTitle || (c.shopName + " — " + (c.tagline || ""));
    $("shopName").textContent = c.shopName;
    $("shopNameKo").textContent = c.shopNameKo || "";
    $("intro").textContent = c.intro || "";
    $("guideTitle").textContent = c.guideTitle || "진행 안내";
    $("guideIntro").innerHTML = String(c.guideIntro || "")
      .split(/<br\s*\/?>/i)
      .map(esc)
      .join("<br>");
    $("guideNotice").textContent = c.guideNotice || "";
    $("footerShop").textContent = c.shopName;
    $("footerNote").textContent = c.footerNote || "";

    /* 사업자 정보(전자상거래법 표시사항) */
    var bizEl = $("footerBiz");
    if (bizEl) {
      var biz = c.business;
      if (biz && (biz.name || biz.regNo)) {
        var bizLine1 = [];
        if (biz.name) bizLine1.push("상호 " + biz.name);
        if (biz.ceo) bizLine1.push("대표자 " + biz.ceo);
        if (biz.regNo) bizLine1.push("사업자등록번호 " + biz.regNo);
        if (biz.mailOrderNo) bizLine1.push("통신판매업 신고 " + biz.mailOrderNo);
        var bizLine2 = [];
        if (biz.address) bizLine2.push("사업장 " + biz.address);
        /* 전화번호는 화면에는 그대로 보이되 구글 검색 미리보기(스니펫)에서만 빠지도록 data-nosnippet 으로 감쌉니다. */
        var bizLine3 = [];
        if (biz.tel) bizLine3.push("<span data-nosnippet>" + esc("Tel " + biz.tel) + "</span>");
        if (biz.email) bizLine3.push(esc(biz.email));
        var bizLines = [esc(bizLine1.join(" · "))];
        if (bizLine2.length) bizLines.push(esc(bizLine2.join(" · ")));
        if (bizLine3.length) bizLines.push(bizLine3.join(" · "));
        bizEl.innerHTML = bizLines.join("<br>");
        bizEl.hidden = false;
      } else {
        bizEl.hidden = true;
      }
    }

    $("guideGrid").innerHTML = (c.guideItems || [])
      .map(function (g) {
        return (
          '<div class="guide-card">' +
          '<div class="guide-card__icon" aria-hidden="true">' + esc(g.icon || "•") + "</div>" +
          "<h3>" + esc(g.title) + "</h3>" +
          "<p>" + esc(g.body) + "</p>" +
          "</div>"
        );
      })
      .join("");

    var banner = $("sampleBanner");
    if (c.showSampleBanner && productList().some(function (x) { return x.sample; })) {
      banner.hidden = false;
      $("sampleBannerText").textContent = c.sampleBannerText || "샘플 데이터입니다.";
    } else {
      banner.hidden = true;
    }

    /* 유튜브 라이브 버튼 (링크가 있을 때만) */
    var yt = $("ytLink");
    if (yt) {
      if ((c.youtubeUrl || "").trim()) {
        yt.href = c.youtubeUrl.trim();
        yt.hidden = false;
      } else {
        yt.hidden = true;
      }
    }

    /* 헤더 오픈톡 바로가기 (cards.js 의 openKakaoUrl 을 그대로 사용) */
    var kakao = $("headerKakao");
    if (kakao) {
      var url = (c.openKakaoUrl || "").trim();
      if (url) {
        kakao.href = url;
        kakao.hidden = false;
      } else {
        kakao.hidden = true;
      }
    }
  }

  function boot() {
    grid = $("cardGrid");
    emptyState = $("emptyState");
    searchInput = $("searchInput");
    searchClear = $("searchClear");
    resultCount = $("resultCount");

    applyConfig();

    /* 재고를 먼저 읽은 뒤(테스트 모드: 즉시, DB 연결: 조회 후) 화면을 그립니다. */
    var start = window.APOStore ? APOStore.init() : Promise.resolve();
    start.then(function () {
      updateStats();
      buildChips();
      render();
      wire();

      /* 히스토리 등록 — 상품 상세는 app.js 가 담당 */
      Nav.register("product", {
        isOpen: function () { var m = $("detailModal"); return !!m && !m.hidden; },
        id: function () { return modalId; },
        show: function (id) {
          var p = findProduct(id);
          if (p) openModal(p, true);
        },
        hide: hideDetail,
      });

      /* 공유 링크로 바로 열기 — #product=… (옛 링크 #상품ID 도 지원) */
      var mh = location.hash.match(/^#product=([^&]+)$/);
      var pid = "";
      if (mh) {
        pid = decodeURIComponent(mh[1]);
      } else {
        var legacy = location.hash.replace(/^#/, "");
        if (legacy && !/^(mypage|top|products|guide)$/.test(legacy) && findProduct(legacy)) pid = legacy;
      }
      if (pid) {
        var p0 = findProduct(pid);
        Nav.seed("product", pid);
        if (p0) setTimeout(function () { openModal(p0, true); }, 120);
        else history.replaceState(null, "", location.pathname + location.search);
      }

      /* 사장님 미리보기 — 관리자 상품 관리에서 ?preview=<상품id> 로 엽니다(숨김 상품 포함). */
      if (PREVIEW_ID) {
        var pv = previewProduct(PREVIEW_ID);
        if (pv) {
          Nav.seed("product", PREVIEW_ID);
          enterPreview(pv);
        }
      }
    });

    /* 주문·재고·관리자 수정으로 수치가 바뀌면 다시 그립니다. */
    window.addEventListener("apo:products", function () {
      updateStats();
      buildChips();
      render();
    });

    /* shop.js 등에서 재고 갱신 시 사용 */
    window.APO = {
      render: function () { updateStats(); buildChips(); render(); },
      toast: toast,
      openDetail: function (p) { openModal(p, false); },
      closeDetail: closeModal,
      productList: productList,
      unitWord: unitWord,
      won: won,
      esc: esc,
    };
    /* 주문서(결제 전 화면)에서도 같은 구성·확률·최저 구성·배송·환불 고지를 쓰도록 내보냅니다. */
    window.APOOdds = {
      markup: oddsMarkup,
      tableOf: oddsTableOf,
      remainOf: oripaRemainOf,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
