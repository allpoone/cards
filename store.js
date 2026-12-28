/* ============================================================
   ALL PO ONE — store.js
   ------------------------------------------------------------
   상품 재고 · 장바구니 · 주문 데이터 계층입니다.

   · SITE_CONFIG.supabaseUrl / supabaseAnonKey 가 채워져 있으면
     실제 Supabase DB(place_order / update_order_status RPC)를 씁니다.
   · 비어 있으면 "DB 연동 전 테스트 모드"로 이 브라우저(localStorage)에
     똑같이 주문 생성 · 재고 차감 · 주문 저장을 합니다.

   ── 관리자 인증 ─────────────────────────────────────────
   · DB 모드: 사장님 페이지는 Supabase Auth(이메일 + 비밀번호)로만 열립니다.
     로그인한 계정의 app_metadata.role === 'admin' 만 관리자로 인정합니다.
     (공개 코드에는 어떤 비밀번호·PIN 도 두지 않습니다.)
   · 테스트 모드: 화면 잠금만 하고, 같은 브라우저 안에서만 열립니다.

   ── 상품 ───────────────────────────────────────────────
   · DB 모드: products 테이블이 기준입니다. 이름·가격·재고·상태·설명·사진은 DB 값이
     우선하고, cards.js 는 카드 아트(색·아이콘) 같은 디자인 값만 보탭니다.
     그래서 cards.js 에 없는 "DB에만 있는 상품"도 그대로 카드로 나옵니다.
   · 테스트 모드: cards.js + 이 브라우저(localStorage)에 저장한 수정값.

   ── 손님 회원 ─────────────────────────────────────────
   · Supabase Auth(이메일 + 비밀번호) 회원가입·로그인. 주문에 user_id 가 자동 저장됩니다.
   · 사장님 설정(shop_public_settings)으로 비로그인 주문 허용 / 로그인 필수 전환.
   ============================================================ */

(function () {
  "use strict";

  var LS_CART = "apo.cart.v1";
  var LS_PRODUCTS = "apo.products.v1";
  var LS_ORDERS = "apo.orders.v1";
  var LS_ADMIN = "apo.admin.v1";
  var LS_BOOT = "apo_cache_bootstrap_v1";   // 첫 화면 선렌더 캐시 (상품·공개 설정·선착순 보너스)
  var BOOT_TTL_MS = 24 * 60 * 60 * 1000;     // 캐시는 최근 24시간까지만 사용
  var IS_ADMIN_PAGE = /admin\.html?$/i.test(String((window.location && window.location.pathname) || ""));
  var bootCacheUsed = false;                  // 이번 로드에서 캐시로 먼저 그렸는지
  var freshPromise = null;                    // 캐시 뒤에서 도는 최신화(재검증) 약속

  var LOW_STOCK = 2;                 // 이 수량 이하면 "마감임박"
  var NO_ORDER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 O·0·I·1 제외

  var cfg = typeof SITE_CONFIG !== "undefined" ? SITE_CONFIG : {};
  var BASE = (typeof PRODUCTS !== "undefined" ? PRODUCTS : []).slice();

  var dbUrl = String(cfg.supabaseUrl || "").trim();
  var dbKey = String(cfg.supabaseAnonKey || "").trim();
  var wantDb = !!(dbUrl && dbKey);

  var db = null;          // supabase client
  var mode = "demo";      // "demo" | "db"
  var dbError = "";
  var productState = {};   // id -> { name?, price?, stock, status }  (테스트 모드 로컬 수정값)
  var dbRows = [];         // DB products 행 (DB 모드 기준)
  var dbRowById = {};
  var extraProducts = [];  // 테스트 모드에서 추가한 상품
  var extraById = {};
  var dbColumns = "none";  // "hidden" | "point_rate" | "points" | "full" | "v1" | "min" | "none"
  var settings = { requireLogin: false, pointRate: 2, cardPointRate: 1, cardGradeRates: null, gradeThresholds: null, ready: false, pointsReady: false, cardRateReady: false, gradeRatesReady: false, thresholdsReady: false, shippingFee: 4000, freeThreshold: 100000, shippingReady: false, signupBonus: 5000, couponReady: false, couponEnabled: true, couponDiscount: 10000, couponMinSubtotal: 90000, couponNextDiscount: 5000, couponNextMinSubtotal: 0 };  // 사장님 공개 설정
  var readyPromise = null;
  var pointsCache = null;   // { balance, rate, transactions, at }
  var pointsPromise = null;

  var IMAGE_BUCKET = "product-images";

  /* ── 작은 유틸 ────────────────────────────────────────── */
  function won(n) {
    return "₩" + (Number(n) || 0).toLocaleString("ko-KR");
  }

  function clampInt(v, min, max) {
    var n = Math.floor(Number(v) || 0);
    if (n < min) n = min;
    if (typeof max === "number" && n > max) n = max;
    return n;
  }

  function digits(s) {
    return String(s == null ? "" : s).replace(/[^0-9]/g, "");
  }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function emit(kind) {
    try {
      window.dispatchEvent(new CustomEvent("apo:" + kind));
    } catch (e) {
      /* 구형 브라우저는 무시 */
    }
  }

  function statusFromStock(stock, previous) {
    if (stock <= 0) return "soldout";
    if (previous === "sold" || previous === "soldout") {
      return stock <= LOW_STOCK ? "low" : "available";
    }
    return previous || (stock <= LOW_STOCK ? "low" : "available");
  }

  /* ── 상품 ─────────────────────────────────────────────── */
  function initialStock(p) {
    if (p && typeof p.stock === "number" && isFinite(p.stock)) {
      return Math.max(0, Math.floor(p.stock));
    }
    if (p && p.type === "oripa") return Math.max(0, Number(p.remainingUnits) || 0);
    return Math.max(0, Number(p && p.remaining) || 0);
  }

  function baseSeed() {
    return BASE.map(function (p) { return p.id + "=" + initialStock(p); }).join("|");
  }

  function seedState() {
    var next = {};
    BASE.forEach(function (p) {
      next[p.id] = {
        stock: initialStock(p),
        status: p.status || "available",
      };
    });
    return next;
  }

  function saveProductState() {
    writeJson(LS_PRODUCTS, { seed: baseSeed(), products: productState, extra: extraProducts });
  }

  function loadProductState() {
    var saved = readJson(LS_PRODUCTS, null);
    if (saved && saved.seed === baseSeed() && saved.products) {
      productState = saved.products;
    } else {
      /* cards.js 의 재고를 손봤거나 처음 방문 → 카드 값으로 다시 시작 */
      productState = seedState();
    }
    /* 테스트 모드에서 사장님이 추가한 상품 */
    extraProducts = saved && Array.isArray(saved.extra) ? saved.extra : [];
    extraById = {};
    extraProducts.forEach(function (r) { if (r && r.id) extraById[r.id] = r; });

    /* cards.js 에 새로 추가된 상품 보충 */
    var seeded = false;
    BASE.forEach(function (p) {
      if (!productState[p.id] || typeof productState[p.id].stock !== "number") {
        productState[p.id] = { stock: initialStock(p), status: p.status || "available" };
        seeded = true;
      }
    });
    if (seeded) saveProductState();
  }

  function findBase(id) {
    for (var i = 0; i < BASE.length; i++) if (BASE[i].id === id) return BASE[i];
    return null;
  }

  function copyObj(o) {
    var out = {};
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
    return out;
  }

  /* DB에만 있는 상품의 기본 카드 아트 (종목·유형으로 색을 정합니다) */
  function glyphFor(type) {
    if (type === "oripa") return "🎰";
    if (type === "etc") return "🎁";
    return "📦";
  }

  function defaultArt(type, game) {
    var glyph = glyphFor(type);
    if (game === "onepiece") {
      return { c1: "#2a0b10", c2: "#b3232f", accent: "#ffb3ba", glyph: glyph };
    }
    return { c1: "#150d33", c2: "#7c3aed", accent: "#d5c8ff", glyph: glyph };
  }

  /* DB에 어느 칸까지 있는지 — dbColumns 값에 따라 쓸 수 있는 기능을 정합니다. */
  var DB_FEATURES = {
    merged:      { earn: true,  rate: true,  hidden: true,  slots: true },
    oripa:       { earn: true,  rate: true,  hidden: true,  slots: true },
    oripa_slots: { earn: true,  rate: true,  hidden: true,  slots: true },
    hidden:      { earn: true,  rate: true,  hidden: true,  slots: false },
    point_rate: { earn: true,  rate: true,  hidden: false, slots: false },
    points:     { earn: true,  rate: false, hidden: false, slots: false },
    full:       { earn: false, rate: false, hidden: false, slots: false },
    v1:         { earn: false, rate: false, hidden: false, slots: false },
    min:        { earn: false, rate: false, hidden: false, slots: false },
    none:       { earn: false, rate: false, hidden: false, slots: false },
  };

  function dbHas(feature) {
    var f = DB_FEATURES[dbColumns];
    return !!(f && f[feature]);
  }

  /* 상품별 꽝 적립금(ON/OFF · 구당 금액) 칸이 DB에 있는지.
     패치(supabase-patch-oripa-miss-per-product.sql) 전 DB에서는 false → 지금처럼 1,000P 고정. */
  var missReady = false;
  function missRewardReady() {
    return mode !== "db" ? true : !!missReady;
  }

  /* 상품 한 건의 원본(카드 디자인 + DB 최신값) */
  function descriptor(id) {
    var base = findBase(id);
    var row = mode === "db" ? dbRowById[id] : (dbRowById[id] || extraById[id]);
    if (mode === "db" && !row) return null;   // DB에 없으면 진열하지 않습니다
    if (!base && !row) return null;

    var out = base ? copyObj(base) : {};
    out.id = id;

    if (row) {
      if (row.name) out.name = row.name;
      if (row.type) out.type = row.type;
      if (row.game) out.game = row.game;
      /* DB 판본(edition)이 있으면 카드 값보다 우선 — 필터도 이 값을 씁니다 */
      if (row.edition) { out.edition = row.edition; out.language = row.edition; }
      else if (!out.edition) out.edition = out.language || "";
      if (typeof row.price === "number") out.price = row.price;
      out.dbStock = row.stock;
      out.dbStatus = row.status;
      if (row.subtitle) { out.subtitle = row.subtitle; }   /* 한줄 설명은 시리즈와 섞지 않고 그대로 보여줍니다 */
      if (row.image_url) out.image = row.image_url;
      out.imageUrl = row.image_url || "";
      out.description = row.description || "";
      out.earnPoints = row.earn_points !== false;
      out.totalSlots = row.total_slots || 0;
      out.winSlots = row.oripa_win_slots == null
        ? 1
        : Math.max(0, Math.floor(Number(row.oripa_win_slots) || 0));
      out.startNo = Math.max(1, Math.floor(Number(row.oripa_start_no) || 1));
      out.missRewardEnabled = row.oripa_miss_reward_enabled !== false;
      out.missRewardAmount = row.oripa_miss_reward_amount == null
        ? 1000
        : Math.max(0, Math.floor(Number(row.oripa_miss_reward_amount) || 0));
      out.hitRewardEnabled = row.oripa_hit_reward_enabled === true;
      out.hitRewardNth = Math.max(1, Math.floor(Number(row.oripa_hit_reward_nth) || 3));
      out.hitRewardAmount = row.oripa_hit_reward_amount == null
        ? 10000
        : Math.max(0, Math.floor(Number(row.oripa_hit_reward_amount) || 0));
      out.hitRewardText = typeof row.oripa_hit_reward_text === "string" ? row.oripa_hit_reward_text : "";
      out.hitRewardItems = normalizeHitRewardItems(row.oripa_hit_reward_items, out.hitRewardNth, out.hitRewardAmount);
      out.topHits = normalizeTopHits(row.top_hits);
      /* 오리파 선착순 보너스(첫 9구 구당 3,000P) — 프로그램이 걸린 상품만 값이 있습니다. */
      if (row.bonus) out.bonus = row.bonus;
      if (row.lineup && row.lineup.length) out.lineup = row.lineup;
    }
    out.photoEdit = row && row.photo_edit ? row.photo_edit : null;

    if (!out.type) out.type = "box";
    if (!out.game) out.game = "pokemon";
    if (!out.name) out.name = "(이름 없음)";
    if (typeof out.price !== "number") out.price = Number(out.price) || 0;

    if (!out.edition) out.edition = out.language || "";
    if (!base) {
      var art = defaultArt(out.type, out.game);
      for (var k in art) if (!out[k]) out[k] = art[k];
      out.dbOnly = true;
    }
    return out;
  }

  /* 화면에 보여줄 상품 (원본 + 실시간 재고/상태) */
  function view(d) {
    if (!d) return null;
    var row = mode === "db" ? dbRowById[d.id] : (dbRowById[d.id] || extraById[d.id]);
    var local = productState[d.id] || {};

    var stock;
    if (row) {
      stock = row.stock;
    } else if (typeof local.stock === "number") {
      stock = Math.max(0, Math.floor(local.stock));
    } else {
      stock = typeof d.stock === "number" ? Math.max(0, Math.floor(d.stock)) : initialStock(d);
    }

    var prev = row ? row.status : (local.status || d.status || "available");
    var status = statusFromStock(stock, prev);

    var out = copyObj(d);
    /* 테스트 모드에서 고친 이름·가격은 로컬 값이 우선 (DB 모드에서는 DB 값) */
    if (!row) {
      if (local.name) out.name = local.name;
      if (typeof local.price === "number") out.price = local.price;
      if (local.image_url) { out.imageUrl = local.image_url; out.image = local.image_url; }
    }
    out.stock = stock;
    out.status = status;
    out.soldOut = stock <= 0;
    out.earnPoints = row
      ? row.earn_points !== false
      : (local.earn_points === undefined ? (d.earnPoints !== false) : local.earn_points !== false);
    /* 상품별 꽝 적립금 (오리파 전용) — 테스트 모드에서는 로컬 저장값을 따릅니다. */
    out.missRewardEnabled = row
      ? row.oripa_miss_reward_enabled !== false
      : (local.oripa_miss_reward_enabled === undefined ? (d.missRewardEnabled !== false) : local.oripa_miss_reward_enabled !== false);
    var missAmt = row
      ? row.oripa_miss_reward_amount
      : (local.oripa_miss_reward_amount === undefined ? d.missRewardAmount : local.oripa_miss_reward_amount);
    out.missRewardAmount = missAmt == null ? 1000 : Math.max(0, Math.floor(Number(missAmt) || 0));
    out.hitRewardEnabled = row
      ? row.oripa_hit_reward_enabled === true
      : (local.oripa_hit_reward_enabled === undefined ? d.hitRewardEnabled === true : !!local.oripa_hit_reward_enabled);
    var hitNth = row
      ? row.oripa_hit_reward_nth
      : (local.oripa_hit_reward_nth === undefined ? d.hitRewardNth : local.oripa_hit_reward_nth);
    out.hitRewardNth = Math.max(1, Math.floor(Number(hitNth) || 3));
    var hitAmt = row
      ? row.oripa_hit_reward_amount
      : (local.oripa_hit_reward_amount === undefined ? d.hitRewardAmount : local.oripa_hit_reward_amount);
    out.hitRewardAmount = hitAmt == null ? 10000 : Math.max(0, Math.floor(Number(hitAmt) || 0));
    var hitTxt = row
      ? row.oripa_hit_reward_text
      : (local.oripa_hit_reward_text === undefined ? d.hitRewardText : local.oripa_hit_reward_text);
    out.hitRewardText = typeof hitTxt === "string" ? hitTxt : "";
    var rawHitItems = row
      ? row.oripa_hit_reward_items
      : (local.oripa_hit_reward_items === undefined ? d.hitRewardItems : local.oripa_hit_reward_items);
    out.hitRewardItems = normalizeHitRewardItems(rawHitItems, out.hitRewardNth, out.hitRewardAmount);
    var rawTopHits = row
      ? row.top_hits
      : (local.top_hits === undefined ? d.topHits : local.top_hits);
    out.topHits = normalizeTopHits(rawTopHits);
    /* 상품별 적립률(%) — DB 값이 없으면 null(상점 기본 적립률) */
    var pr = row ? row.point_rate : (local.point_rate === undefined ? d.pointRate : local.point_rate);
    out.pointRate = (pr == null || pr === "" || !isFinite(Number(pr))) ? null : Number(pr);
    /* 숨김(비공개) — 손님 화면에서는 빼고, 사장님 페이지에서는 그대로 보입니다. */
    out.hidden = row
      ? row.is_hidden === true
      : (local.is_hidden === undefined ? d.hidden === true : !!local.is_hidden);
    /* 대표 사진 편집 메타 — 테스트 모드는 로컬 저장값, DB 모드는 products.photo_edit */
    out.photoEdit = row
      ? cleanPhotoEditMeta(row.photo_edit)
      : (local.photo_edit === undefined ? (d.photoEdit || null) : cleanPhotoEditMeta(local.photo_edit));
    /* 기존 화면 함수들이 쓰는 잔여 수량 필드도 같이 맞춰 줍니다. */
    if (out.type === "oripa") {
      out.remainingUnits = stock;
      /* 번호판 총 구수(시작~끝)가 설정된 상품은 그 값을 총 구수로 씁니다.
         (테스트 모드에서 방금 저장한 총 구수는 productState 쪽에 있음) */
      var slots = row
        ? (local.total_slots != null ? local.total_slots : (row.total_slots || 0))
        : Math.max(0, Math.floor(Number(local.total_slots) || 0));
      if (slots > 0) out.totalUnits = slots;
      /* 당첨 구수 — DB(oripa_win_slots) 값, 없으면 1구 */
      var winSlotsRaw = row
        ? row.oripa_win_slots
        : (local.oripa_win_slots === undefined ? d.winSlots : local.oripa_win_slots);
      out.winSlots = winSlotsRaw == null ? 1 : Math.max(0, Math.floor(Number(winSlotsRaw) || 0));
      /* 시작 번호 — 번호판이 시작~시작+총구수-1 번으로 만들어집니다. */
      var startNo = row
        ? (local.start_no != null ? local.start_no : (row.oripa_start_no || 1))
        : Math.max(1, Math.floor(Number(local.start_no) || 1));
      out.startNo = Math.max(1, Math.floor(Number(startNo) || 1));
    } else {
      out.remaining = stock;
    }
    return out;
  }

  /* 카드 순서
     · DB 모드: products 테이블이 전부입니다 (sort_order 순). 사장님이 지운 상품은 안 나옵니다.
     · 테스트 모드: cards.js 순서 → 사장님이 추가한 상품 순 */
  function productIds() {
    if (mode === "db") {
      return dbRows
        .slice()
        .sort(function (a, b) { return (a.sort_order || 0) - (b.sort_order || 0); })
        .map(function (r) { return r.id; });
    }

    var ids = BASE.map(function (p) { return p.id; }).filter(function (id) {
      var st = productState[id];
      return !(st && st.deleted);
    });
    var seen = {};
    ids.forEach(function (id) { seen[id] = true; });

    extraProducts.forEach(function (r) {
      if (!r || !r.id || seen[r.id]) return;
      seen[r.id] = true;
      ids.push(r.id);
    });

    return ids;
  }

  /* 손님에게 보여줄 상품 (숨김 상품은 빠집니다). includeHidden=true 면 사장님용 전체 목록 */
  function products(includeHidden) {
    return productIds()
      .map(function (id) { return view(descriptor(id)); })
      .filter(Boolean)
      .filter(function (p) { return includeHidden ? true : p.hidden !== true; });
  }

  function getProduct(id) {
    var d = descriptor(id);
    return d ? view(d) : null;
  }

  /* 오리파 선착순 보너스(첫 9구 구당 3,000P) — 프로그램이 없으면 null */
  function bonusOf(id) {
    var row = dbRowById[String(id || "")];
    return row && row.bonus ? row.bonus : null;
  }

  /* 상품명 끝에 적힌 수량 단위 (예: "… 1박스" → 박스, "… 1팩" → 팩)
     app.js 의 unitWord 와 같은 규칙입니다 — 두 화면의 단위 표기가 어긋나지 않게 같이 고쳐 주세요. */
  function nameUnitOf(p) {
    var m = String((p && p.name) || "").match(/(\d+)\s*(카톤|박스|팩)\s*$/);
    return m ? m[2] : "";
  }

  /* 수량 단위
     · [미개봉 박스] 분류(type='box')는 그대로 두고, 화면 단위만 상품명을 따라갑니다. */
  function unitOf(p) {
    if (!p) return "개";
    if (p.unit) return String(p.unit);
    if (p.type === "oripa") return "구";
    if (p.type === "etc" || p.type === "single") return nameUnitOf(p) === "팩" ? "팩" : "개";
    if (p.shrink === "CARTON") return "카톤";
    return nameUnitOf(p) === "팩" ? "팩" : "박스";
  }

  /* 이름 끝에 수량이 이미 적혀 있는 상품("… 기념팩 1팩")은 수량을 또 붙이지 않습니다.
     → "포켓몬 북미 30주년 기념팩 1팩 1팩를…" 대신 "포켓몬 북미 30주년 기념팩 1팩을…" */
  function qtySuffix(p, qty) {
    var n = Math.max(0, Math.floor(Number(qty) || 0));
    var tail = n + unitOf(p);
    var name = String((p && p.name) || "").replace(/\s+$/, "");
    return name.slice(-tail.length) === tail ? "" : " " + tail;
  }

  /* 마지막 글자의 받침 유무로 조사를 고릅니다 (박스→를 · 1팩→을). */
  function josa(word, withBatchim, withoutBatchim) {
    var s = String(word || "").replace(/\s+$/, "");
    if (!s) return withoutBatchim;
    var c = s.charCodeAt(s.length - 1);
    if (c < 0xac00 || c > 0xd7a3) return withoutBatchim;
    return (c - 0xac00) % 28 ? withBatchim : withoutBatchim;
  }

  /* ── 장바구니 ─────────────────────────────────────────── */
  function seatList(v) {
    if (!Array.isArray(v)) return null;
    var seen = {};
    var out = [];
    for (var i = 0; i < v.length; i++) {
      var n = Math.floor(Number(v[i]) || 0);
      if (n <= 0 || seen[n]) continue;
      seen[n] = true;
      out.push(n);
    }
    out.sort(function (a, b) { return a - b; });
    return out.length ? out : null;
  }

  function seatText(seats) {
    if (!seats || !seats.length) return "";
    return seats.map(function (n) { return "#" + n; }).join(", ");
  }

  function rawCart() {
    var list = readJson(LS_CART, []);
    if (!Array.isArray(list)) return [];
    return list
      .filter(function (x) { return x && typeof x.id === "string"; })
      .map(function (x) {
        var seats = seatList(x.seats);
        return { id: x.id, qty: clampInt(x.qty, 1, 999), seats: seats };
      });
  }

  function saveCart(list) {
    writeJson(LS_CART, list);
    emit("cart");
  }

  /* 재고가 줄었거나 상품이 사라졌으면 장바구니를 정리합니다. */
  function syncCart() {
    var list = rawCart();
    var next = [];
    var changed = false;
    list.forEach(function (line) {
      var p = getProduct(line.id);
      if (!p || p.hidden) { changed = true; return; }
      /* 번호를 고른 오리파 줄은 번호 개수가 곪 수량입니다. */
      if (line.seats && line.seats.length) {
        if (line.qty !== line.seats.length) changed = true;
        next.push({ id: line.id, qty: line.seats.length, seats: line.seats });
        return;
      }
      var qty = Math.min(line.qty, p.stock);
      if (qty <= 0) { changed = true; return; }
      if (qty !== line.qty) changed = true;
      next.push({ id: line.id, qty: qty, seats: null });
    });
    if (changed) saveCart(next);
    return next;
  }

  function cartLines() {
    return syncCart().map(function (line) {
      var p = getProduct(line.id);
      return {
        product: p,
        id: line.id,
        qty: line.qty,
        seats: line.seats || null,
        unitPrice: Number(p.price) || 0,
        lineTotal: (Number(p.price) || 0) * line.qty,
      };
    }).filter(function (l) { return !!l.product; });
  }

  function cartCount() {
    return cartLines().reduce(function (n, l) { return n + l.qty; }, 0);
  }

  function cartTotal() {
    return cartLines().reduce(function (n, l) { return n + l.lineTotal; }, 0);
  }

  function addToCart(id, qty, seats) {
    var p = getProduct(id);
    if (!p) return { ok: false, reason: "not_found", message: "상품을 찾을 수 없습니다." };
    if (p.hidden) return { ok: false, reason: "hidden", message: "현재 판매 중이지 않은 상품입니다." };
    if (p.soldOut) return { ok: false, reason: "soldout", message: "품절된 상품입니다." };

    var list = syncCart();
    var line = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) line = list[i];

    /* 번호를 고른 오리파 — 고른 번호 개수가 곪 수량 */
    var pick = seatList(seats);
    if (pick) {
      var merged = seatList((line && line.seats ? line.seats : []).concat(pick));
      if (merged.length > p.stock) {
        return {
          ok: false,
          reason: "stock",
          message: "남은 " + p.stock + unitOf(p) + "까지만 선택할 수 있습니다.",
        };
      }
      if (line) {
        line.seats = merged;
        line.qty = merged.length;
      } else {
        list.push({ id: id, qty: merged.length, seats: merged });
      }
      saveCart(list);
      return {
        ok: true,
        qty: merged.length,
        seats: merged,
        message: p.name + " " + merged.length + unitOf(p) + "(" + seatText(merged) + ")를 장바구니에 담았습니다.",
      };
    }

    if (line && line.seats && line.seats.length) {
      return {
        ok: false,
        reason: "seats",
        message: p.name + "은(는) 번호를 고른 상태입니다. 번호판에서 선택을 바꿔 주세요.",
      };
    }

    var add = clampInt(qty, 1, p.stock);
    var already = line ? line.qty : 0;
    if (already >= p.stock) {
      return {
        ok: false,
        reason: "stock",
        message: "남은 재고(" + p.stock + unitOf(p) + ")까지 담겨 있습니다.",
      };
    }
    var nextQty = Math.min(already + add, p.stock);
    var clamped = already + add > p.stock;
    var phrase = p.name + qtySuffix(p, nextQty - already);

    if (line) line.qty = nextQty;
    else list.push({ id: id, qty: nextQty, seats: null });

    saveCart(list);
    return {
      ok: true,
      clamped: clamped,
      qty: nextQty,
      message: clamped
        ? "남은 재고가 " + p.stock + unitOf(p) + "이라 " + p.stock + unitOf(p) + "까지만 담았습니다."
        : phrase + josa(phrase, "을", "를") + " 장바구니에 담았습니다.",
    };
  }

  /* 번호 선택 바꾸기 (오리파) — 바꾼 번호가 곪 수량 */
  function setSeats(id, seats) {
    var p = getProduct(id);
    if (!p) return { ok: false, message: "상품을 찾을 수 없습니다." };
    var list = syncCart();
    var line = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) line = list[i];
    if (!line) return { ok: false, message: "장바구니에 없는 상품입니다." };

    var next = seatList(seats);
    if (!next) {
      removeFromCart(id);
      return { ok: true, qty: 0, removed: true, message: "선택을 비우고 장바구니에서 뻐습니다." };
    }
    if (next.length > p.stock) {
      return { ok: false, message: "남은 " + p.stock + unitOf(p) + "까지만 선택할 수 있습니다." };
    }
    line.seats = next;
    line.qty = next.length;
    saveCart(list);
    return { ok: true, qty: next.length, seats: next };
  }

  /* 번호판에서 [장바구니 담기] — 장바구니의 이 상품 번호를 지금 고른 번호로 '덮어쓰기'.
     · 추가 합산이 아니라 지금 고른 그대로 맞춥니다(해제한 번호는 장바구니에서 빠짐).
     · 하나도 안 골랐으면 장바구니에서 이 상품 줄을 뺍니다. */
  function setOripaCartSeats(id, seats) {
    var p = getProduct(id);
    if (!p) return { ok: false, reason: "not_found", message: "상품을 찾을 수 없습니다." };
    if (p.hidden) return { ok: false, reason: "hidden", message: "현재 판매 중이지 않은 상품입니다." };
    if (p.soldOut) return { ok: false, reason: "soldout", message: "품절된 상품입니다." };

    var list = syncCart();
    var at = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) at = i;

    var next = seatList(seats);
    if (!next) {
      if (at < 0) return { ok: false, reason: "empty", message: "번호를 먼저 선택해 주세요." };
      list.splice(at, 1);
      saveCart(list);
      return { ok: true, qty: 0, removed: true, message: p.name + "을(를) 장바구니에서 뺐습니다." };
    }
    if (next.length > p.stock) {
      return {
        ok: false,
        reason: "stock",
        message: "남은 " + p.stock + unitOf(p) + "까지만 선택할 수 있습니다.",
      };
    }

    var was = at >= 0 && list[at].seats ? list[at].seats : null;
    if (at >= 0) {
      list[at].seats = next;
      list[at].qty = next.length;
    } else {
      list.push({ id: id, qty: next.length, seats: next });
    }
    saveCart(list);

    var same = was && was.length === next.length && was.every(function (n, k) { return n === next[k]; });
    return {
      ok: true,
      qty: next.length,
      seats: next,
      unchanged: !!same,
      message: same
        ? p.name + " " + next.length + unitOf(p) + "는 이미 장바구니에 있습니다."
        : p.name + " " + next.length + unitOf(p) + "(" + seatText(next) + ")를 장바구니에 담았습니다.",
    };
  }

  function setQty(id, qty) {
    var p = getProduct(id);
    if (!p) return { ok: false, message: "상품을 찾을 수 없습니다." };
    var list = syncCart();
    var line = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) line = list[i];
    if (!line) return { ok: false, message: "장바구니에 없는 상품입니다." };
    if (line.seats && line.seats.length) {
      return { ok: false, message: "번호를 고른 오리파는 번호판에서 양을 바꿀 수 있습니다." };
    }

    var want = clampInt(qty, 0, p.stock);
    if (want <= 0) {
      removeFromCart(id);
      return { ok: true, qty: 0, removed: true };
    }
    line.qty = want;
    saveCart(list);
    return { ok: true, qty: want, clamped: want < clampInt(qty, 0, 9999) };
  }

  function removeFromCart(id) {
    var list = syncCart().filter(function (x) { return x.id !== id; });
    saveCart(list);
    return list;
  }

  function clearCart() {
    saveCart([]);
  }

  /* ── 바로구매 (장바구니와 상관없이 고른 1건만 주문) ────────
     · checkoutMode = "direct" 이면 주문서·주문은 directLines 만 봅니다.
     · directLines 는 화면 안에서만 유지됩니다(새로고침하면 사라지고 장바구니는 그대로). */
  var checkoutMode = "cart";       /* "cart" | "direct" */
  var directLines = null;          /* [{ id, qty, seats }] */

  function setCheckoutMode(mode) {
    if (mode === "cart") clearDirect();
    else if (mode === "direct") checkoutMode = "direct";
    return checkoutMode;
  }

  function clearDirect() {
    directLines = null;
    checkoutMode = "cart";
  }

  /* [바로구매] — 장바구니에 담지 않고, 고른 그 상품 1건만 주문서로 넘깁니다. */
  function startDirectBuy(id, qty, seats) {
    var p = getProduct(id);
    if (!p) return { ok: false, reason: "not_found", message: "상품을 찾을 수 없습니다." };
    if (p.hidden) return { ok: false, reason: "hidden", message: "현재 판매 중이지 않은 상품입니다." };
    if (p.soldOut) return { ok: false, reason: "soldout", message: "품절된 상품입니다." };

    var pick = seatList(seats);
    if (pick) {
      if (pick.length > p.stock) {
        return {
          ok: false,
          reason: "stock",
          message: "남은 " + p.stock + unitOf(p) + "까지만 구매할 수 있습니다.",
        };
      }
      directLines = [{ id: id, qty: pick.length, seats: pick }];
      checkoutMode = "direct";
      return { ok: true, qty: pick.length, seats: pick, message: p.name + " " + pick.length + unitOf(p) + " 바로 구매" };
    }

    var q = clampInt(qty, 1, 999);
    if (q > p.stock) {
      return {
        ok: false,
        reason: "stock",
        message: "남은 " + p.stock + unitOf(p) + "까지만 구매할 수 있습니다.",
      };
    }
    directLines = [{ id: id, qty: q, seats: null }];
    checkoutMode = "direct";
    return { ok: true, qty: q, message: p.name + qtySuffix(p, q) + " 바로 구매" };
  }

  /* 바로구매 줄을 장바구니 줄과 같은 모양으로 만듭니다. */
  function directCheckoutLines() {
    if (!directLines || !directLines.length) return [];
    return directLines.map(function (d) {
      var p = getProduct(d.id);
      if (!p || p.hidden) return null;
      var seats = d.seats ? seatList(d.seats) : null;
      var qty = seats ? seats.length : clampInt(d.qty, 1, 999);
      return {
        product: p,
        id: d.id,
        qty: qty,
        seats: seats,
        unitPrice: Number(p.price) || 0,
        lineTotal: (Number(p.price) || 0) * qty,
      };
    }).filter(function (l) { return !!l; });
  }

  /* 주문서가 계산하고 주문할 줄 — 바로구매 중이면 그 1건, 아니면 장바구니. */
  function checkoutLines() {
    if (checkoutMode === "direct") return directCheckoutLines();
    return cartLines();
  }

  function checkoutTotal() {
    return checkoutLines().reduce(function (n, l) { return n + l.lineTotal; }, 0);
  }

  function checkoutIsDirect() {
    return checkoutMode === "direct" && directCheckoutLines().length > 0;
  }

  /* 바로구매로 주문을 마친 뒤 장바구니 정리
     · 일반 상품: 장바구니에 있던 그 상품 줄만 뺍니다 (다른 상품은 그대로).
     · 오리파: 장바구니에 담겨 있던 번호 중 방금 산 번호만 뺍니다 (남은 번호가 없으면 줄 제거). */
  function pruneCartAfterDirect(lines) {
    var bought = {};
    (lines || []).forEach(function (l) { if (l && l.id) bought[l.id] = l; });
    if (!Object.keys(bought).length) return;

    var next = [];
    var changed = false;
    syncCart().forEach(function (line) {
      var hit = bought[line.id];
      if (!hit) { next.push(line); return; }

      var seats = hit.seats && hit.seats.length ? hit.seats : null;
      if (seats && line.seats && line.seats.length) {
        var rest = line.seats.filter(function (n) { return seats.indexOf(n) === -1; });
        if (!rest.length) { changed = true; return; }
        if (rest.length !== line.seats.length) changed = true;
        next.push({ id: line.id, qty: rest.length, seats: rest });
        return;
      }
      /* 일반 상품(또는 번호가 없는 줄): 그 상품 줄만 뺍니다. */
      changed = true;
    });
    if (changed) saveCart(next);
  }

  /* 주문 성공 뒤 장바구니 처리 — 장바구니 주문만 통째로 비웁니다. */
  function finishCheckout(lines) {
    if (checkoutMode !== "direct") {
      clearCart();
      return;
    }
    pruneCartAfterDirect(lines);
    clearDirect();
  }

  /* ── 주문번호 ─────────────────────────────────────────── */
  function ymdSeoul() {
    try {
      var s = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.replace(/-/g, "");
    } catch (e) { /* fallthrough */ }
    var d = new Date();
    return String(d.getFullYear()) +
      ("0" + (d.getMonth() + 1)).slice(-2) +
      ("0" + d.getDate()).slice(-2);
  }

  function randomBlock(n) {
    var out = "";
    var buf = new Uint8Array(n);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(buf);
      for (var i = 0; i < n; i++) out += NO_ORDER_CHARS[buf[i] % NO_ORDER_CHARS.length];
    } else {
      for (var j = 0; j < n; j++) {
        out += NO_ORDER_CHARS[Math.floor(Math.random() * NO_ORDER_CHARS.length)];
      }
    }
    return out;
  }

  function newOrderNo(taken) {
    for (var i = 0; i < 40; i++) {
      var no = "APO-" + ymdSeoul() + "-" + randomBlock(4);
      if (!taken || !taken[no]) return no;
    }
    return "APO-" + ymdSeoul() + "-" + randomBlock(4) + randomBlock(2);
  }

  /* ── 주문 (테스트 모드) ───────────────────────────────── */
  function readOrders() {
    var list = readJson(LS_ORDERS, []);
    return Array.isArray(list) ? list : [];
  }

  function saveOrders(list) {
    writeJson(LS_ORDERS, list);
    emit("orders");
  }

  function localPlaceOrder(form, lines) {
    lines = lines || cartLines();
    if (!lines.length) {
      var err0 = new Error("장바구니가 비어 있습니다.");
      err0.code = "EMPTY_CART";
      throw err0;
    }
    /* 주문 시점 재고를 한 번 더 확인 (원자적 차감) */
    for (var i = 0; i < lines.length; i++) {
      var cur = getProduct(lines[i].id);
      if (lines[i].seats && lines[i].seats.length) {
        var marks = localSeatMarks(lines[i].id).marks;
        var taken = lines[i].seats.filter(function (n) { return marks[n]; });
        if (taken.length) {
          var e0 = new Error("이미 선택된 번호가 있습니다: #" + taken.join(", #"));
          e0.code = "SEAT_TAKEN";
          throw e0;
        }
        continue;
      }
      if (!cur || cur.stock < lines[i].qty) {
        var err = new Error(
          (cur ? cur.name : "상품") + "의 남은 재고가 " +
          (cur ? cur.stock : 0) + unitOf(cur) + "입니다. 수량을 조정해 주세요."
        );
        err.code = "OUT_OF_STOCK";
        throw err;
      }
    }

    var orders = readOrders();
    var taken = {};
    orders.forEach(function (o) { taken[o.order_no] = true; });
    var orderNo = newOrderNo(taken);

    var items = lines.map(function (l) {
      var missOn = l.product && l.product.type === "oripa" && l.product.missRewardEnabled !== false;
      return {
        product_id: l.id,
        product_name: l.product.name,
        product_type: l.product.type,
        unit: unitOf(l.product),
        unit_price: l.unitPrice,
        qty: l.qty,
        seats: l.seats || null,
        seat_numbers: l.seats || null,
        line_total: l.lineTotal,
        oripa_miss_reward_enabled: missOn,
        oripa_miss_reward_amount: missOn ? Math.max(0, Math.floor(Number(l.product.missRewardAmount) || 0)) : 0,
      };
    });
    var total = items.reduce(function (n, x) { return n + x.line_total; }, 0);

    var oriQty = 0, oriAmt = 0, missQty = 0;
    items.forEach(function (it) {
      if (it.product_type !== "oripa") return;
      oriQty += it.qty;
      oriAmt += it.line_total;
      if (it.oripa_miss_reward_amount > 0) missQty += it.qty;
    });
    var rewardPick = String(form.oripaReward || oripaRewardChoice || "");
    if (rewardPick !== "ar_card") rewardPick = "points_1000";

    /* 재고 차감 + 0 이 되면 자동 품절 */
    items.forEach(function (it) {
      var st = productState[it.product_id] || { stock: initialStock(findBase(it.product_id) || {}) };
      var nextStock = Math.max(0, (Number(st.stock) || 0) - it.qty);
      productState[it.product_id] = {
        stock: nextStock,
        status: nextStock <= 0 ? "sold" : statusFromStock(nextStock, st.status),
      };
    });
    saveProductState();

    var now = new Date().toISOString();
    var order = {
      order_no: orderNo,
      status: "pending_payment",
      mode: "demo",
      created_at: now,
      updated_at: now,
      paid_at: null,
      shipped_at: null,
      cancelled_at: null,
      total_amount: total,
      customer_name: form.name,
      depositor_name: form.depositor || form.name,
      user_id: null,
      is_member: false,
      phone: digits(form.phone),
      postcode: form.postcode || "",
      address: form.address || "",
      address_detail: form.address_detail || "",
      memo: form.memo || "",
      items: items,
      oripa_qty: oriQty,
      oripa_amount: oriAmt,
      oripa_miss_reward: missQty > 0 ? rewardPick : "",
      oripa_result: "",
      miss_points: 0,
      miss_points_awarded: false,
      miss_points_awarded_at: null,
    };
    orders.unshift(order);
    saveOrders(orders);

    finishCheckout(lines);
    emit("products");
    return order;
  }

  /* ── Supabase 연결 ────────────────────────────────────── */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = function () { reject(new Error("스크립트를 불러오지 못했습니다: " + src)); };
      document.head.appendChild(s);
    });
  }

  /* 공개 키 형식 확인
     · sb_publishable_... : Supabase 신형 공개 키 (JWT 아님)
     · eyJ...            : 예전 anon 키 (JWT) */
  function isJwtKey(key) {
    return /^ey[A-Za-z0-9_-]+\./.test(String(key || ""));
  }

  /* supabase-js 는 기본적으로 `apikey` 와 `Authorization: Bearer <key>` 를
     같이 보냅니다. 하지만 sb_publishable_ 키는 JWT 가 아니라서
     Authorization 헤더에 넣으면 PostgREST 가 거절할 수 있습니다.
     → Authorization 이 "Bearer <공개키 그대로>" 일 때만 지우고 apikey 만 남깁니다.
       (로그인 세션 토큰 등 다른 Authorization 값은 그대로 둡니다.) */
  function dbFetch(input, init) {
    if (init && init.headers && !isJwtKey(dbKey)) {
      try {
        var h = new Headers(init.headers);
        if (h.get("Authorization") === "Bearer " + dbKey) h.delete("Authorization");
        var next = {};
        for (var k in init) {
          if (Object.prototype.hasOwnProperty.call(init, k)) next[k] = init[k];
        }
        next.headers = h;
        return window.fetch(input, next);
      } catch (e) {
        /* Headers 를 못 다루는 환경이면 그대로 진행 */
      }
    }
    return window.fetch(input, init);
  }

  function makeClient() {
    var client = window.supabase.createClient(dbUrl, dbKey, {
      global: { fetch: dbFetch },
    });
    /* 세션 만료·갱신·로그아웃을 캐시에 반영 (관리자 로그인 상태 유지) */
    try {
      client.auth.onAuthStateChange(function (event, session) {
        if (event === "SIGNED_OUT") rememberSession(null);
        else if (session) rememberSession(session);
        /* 사용자가 바뀌었을 수 있으니 적립금·프로필 캐시는 버립니다. */
        pointsCache = null;
        pointsPromise = null;
        profileCache = null;
        emit("auth");
      });
    } catch (e) {
      /* onAuthStateChange 를 지원하지 않는 버전이면 무시 */
    }
    return client;
  }

  function connectDb() {
    if (db) return Promise.resolve(db);
    if (window.supabase && window.supabase.createClient) {
      db = makeClient();
      return Promise.resolve(db);
    }
    return loadScript("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js")
      .then(function () {
        if (!window.supabase || !window.supabase.createClient) {
          throw new Error("Supabase 클라이언트를 초기화하지 못했습니다.");
        }
        db = makeClient();
        return db;
      });
  }

  function rpc(name, args) {
    return connectDb()
      .then(function (c) { return c.rpc(name, args); })
      .then(function (res) {
        if (res.error) {
          var e = new Error(res.error.message || "요청이 처리되지 않았습니다.");
          e.code = res.error.code;
          e.detail = res.error.details || res.error.hint || "";
          throw e;
        }
        return res.data;
      });
  }

  var PRODUCT_FIELDS = {
    /* 최신 DB — 필요한 칸을 한 번에 다 받습니다(요청 1번).
       · 예전 DB에는 없는 칸이 있어 실패하므로, 실패하면 아래 단계별 목록으로 내려갑니다.
       · 당첨 라인업(oripa_lineup)은 손님 화면에서 쓰지 않고 anon 조회 권한도 없어(401) 뺐습니다. */
    merged:      "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points, point_rate, is_hidden, total_slots, oripa_start_no, oripa_win_slots, oripa_miss_reward_enabled, oripa_miss_reward_amount, oripa_hit_reward_enabled, oripa_hit_reward_nth, oripa_hit_reward_amount, oripa_hit_reward_text, oripa_hit_reward_items, top_hits, description, photo_edit",
    oripa:       "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points, point_rate, is_hidden, total_slots",
    oripa_slots: "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points, point_rate, is_hidden, total_slots",
    hidden:      "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points, point_rate, is_hidden",
    point_rate: "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points, point_rate",
    points: "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order, earn_points",
    full:   "id, name, type, game, edition, price, stock, status, subtitle, image_url, sort_order",
    v1:     "id, name, type, game, price, stock, status",
    min:    "id, name, price, stock, status",
  };

  /* 대표 사진 편집 메타(photo_edit) — 도장을 구운 사진과 함께 깨끗한 원본 주소·도장 배열을
     저장해 두어, 편집 창을 다시 열면 도장 하나하나를 선택·이동·복사·삭제·수정할 수 있게 합니다.
     형식: { v:1, base:"<원본 URL>", out:"<합성 사진 URL = image_url>",
             marks:[{ t:"x"|"so", x:0~1, y:0~1, w:비율, h:비율, c:"#rrggbb", r:라디안 }], at:"ISO" }
     예전 상품(칸 없음·null)은 그대로 null → 합쳐진 사진만 있는 예전 방식으로 보입니다. */
  function cleanPhotoEditMeta(raw) {
    if (!raw || typeof raw !== "object" || Object.prototype.toString.call(raw) === "[object Array]") return null;
    if (Number(raw.v) !== 1) return null;
    var base = typeof raw.base === "string" ? raw.base.trim() : "";
    var out = typeof raw.out === "string" ? raw.out.trim() : "";
    if (!base || !out) return null;
    var marks = [];
    if (Object.prototype.toString.call(raw.marks) === "[object Array]") {
      raw.marks.slice(0, 200).forEach(function (m) {
        if (!m || typeof m !== "object") return;
        var x = Number(m.x), y = Number(m.y), w = Number(m.w), h = Number(m.h);
        if (!isFinite(x) || !isFinite(y)) return;
        if (x < 0) x = 0; else if (x > 1) x = 1;
        if (y < 0) y = 0; else if (y > 1) y = 1;
        if (!isFinite(w) || w <= 0) w = 0.095;
        if (!isFinite(h) || h <= 0) h = 0.095;
        marks.push({
          t: (m.t === "so" || m.t === "soldout") ? "so" : "x",
          x: Math.round(x * 100000) / 100000,
          y: Math.round(y * 100000) / 100000,
          w: Math.round(w * 100000) / 100000,
          h: Math.round(h * 100000) / 100000,
          c: /^#[0-9a-f]{6}$/i.test(String(m.c || "")) ? String(m.c) : "#ef2b2b",
          r: isFinite(Number(m.r)) ? Math.round(Number(m.r) * 10000) / 10000 : 0
        });
      });
    }
    return { v: 1, base: base, out: out, marks: marks, at: typeof raw.at === "string" ? raw.at : "" };
  }

  function normalizeRow(r) {
    return {
      id: String(r.id),
      name: r.name || "",
      /* 예전 'single' 분류는 'etc'(기타)로 보여 줍니다. (업그레이드 SQL이 DB도 바꿉니다) */
      type: (r.type === "single" ? "etc" : r.type) || "box",
      game: r.game || "pokemon",
      edition: r.edition || "",
      price: Number(r.price) || 0,
      stock: Math.max(0, Math.floor(Number(r.stock) || 0)),
      status: r.status || "available",
      subtitle: r.subtitle || "",
      image_url: r.image_url || "",
      sort_order: Number(r.sort_order) || 0,
      /* 적립금 컬럼이 아직 없는 DB에서는 모든 상품 적립 대상으로 봅니다. */
      earn_points: r.earn_points === false ? false : true,
      /* 상품별 적립률(%). NULL 이면 상점 기본 적립률을 씁니다. */
      point_rate: (function () {
        var v = r.point_rate;
        if (v == null) return null;
        var n = Number(v);
        return isFinite(n) ? n : null;
      })(),
      /* 숨김(비공개) — is_hidden 칸이 없는 DB에서는 모두 공개로 봅니다. */
      is_hidden: r.is_hidden === true,
      /* 오리파 총 구수(번호판 시작~끝) — total_slots 칸이 없는 DB에서는 0 */
      total_slots: Math.max(0, Math.floor(Number(r.total_slots) || 0)),
      /* 오리파 당첨 구수 — oripa_win_slots 칸이 없는 DB에서는 1 */
      oripa_win_slots: r.oripa_win_slots == null ? 1 : Math.max(0, Math.floor(Number(r.oripa_win_slots) || 0)),
      /* 오리파 시작 번호 — 칸이 없는 DB에서는 1번부터 */
      oripa_start_no: Math.max(1, Math.floor(Number(r.oripa_start_no) || 1)),
      /* 상품별 꽝 적립금 — 칸이 없는 DB에서는 기존과 같이 ON · 1,000P */
      oripa_miss_reward_enabled: r.oripa_miss_reward_enabled !== false,
      oripa_miss_reward_amount: r.oripa_miss_reward_amount == null
        ? 1000
        : Math.max(0, Math.floor(Number(r.oripa_miss_reward_amount) || 0)),
      oripa_hit_reward_enabled: r.oripa_hit_reward_enabled === true,
      oripa_hit_reward_nth: Math.max(1, Math.floor(Number(r.oripa_hit_reward_nth) || 3)),
      oripa_hit_reward_amount: r.oripa_hit_reward_amount == null
        ? 10000
        : Math.max(0, Math.floor(Number(r.oripa_hit_reward_amount) || 0)),
      oripa_hit_reward_text: typeof r.oripa_hit_reward_text === "string" ? r.oripa_hit_reward_text : "",
      oripa_hit_reward_items: Array.isArray(r.oripa_hit_reward_items) ? r.oripa_hit_reward_items : [],
      /* 오리파 현황판 상위 힛 3 — [{ name, username }] (칸이 없는 DB에서는 빈 배열) */
      top_hits: Array.isArray(r.top_hits) ? r.top_hits : [],
      /* 사장님이 저장한 당첨 라인업 (oripa_lineup 표) */
      lineup: Array.isArray(r.oripa_lineup) ? r.oripa_lineup : [],
      /* 상세 설명(글·사진 블록) — description 칸을 함께 받은 경우 여기서 채웁니다. */
      description: typeof r.description === "string" ? r.description : "",
      /* 대표 사진 편집 메타(X·SOLD OUT 도장 재편집용) — 패치 전 DB·예전 상품은 null */
      photo_edit: cleanPhotoEditMeta(r.photo_edit),
    };
  }

  function applyRows(rows) {
    dbRows = [];
    dbRowById = {};
    (rows || []).forEach(function (r) {
      if (!r || !r.id) return;
      var row = normalizeRow(r);
      dbRows.push(row);
      dbRowById[row.id] = row;
    });
    /* DB에 아직 없는 cards.js 상품은 카드 재고를 그대로 사용 */
    BASE.forEach(function (p) {
      if (!productState[p.id]) {
        productState[p.id] = { stock: initialStock(p), status: p.status || "available" };
      }
    });
  }

  /* 상품 목록 읽기 — 최신 DB면 필요한 칸을 한 번에(merged), 예전 DB면 칸을 줄여 가며 단계적으로 읽습니다. */
  function fetchProductRows(c) {
    var order = ["merged", "oripa", "oripa_slots", "hidden", "point_rate", "points", "full", "v1", "min"];
    function attempt(i) {
      return c.from("products").select(PRODUCT_FIELDS[order[i]]).then(function (res) {
        if (res.error) {
          if (i + 1 < order.length) return attempt(i + 1);
          throw new Error(res.error.message || "상품을 불러오지 못했습니다.");
        }
        dbColumns = order[i];
        applyRows(res.data || []);
        return order[i];
      });
    }
    return attempt(0);
  }

  /* 상품 읽기 — 표(products)와 선착순 보너스(oripa_bonus_programs)는 서로 다른 표라서
     기다리는 시간을 반으로 줄이도록 '동시에' 보냅니다. */
  function fetchDbProducts() {
    return connectDb().then(function (c) {
      var bonusP = c.from("oripa_bonus_programs")
        .select("product_id,total_slots,points_per_slot,awarded_slots,is_active")
        .then(function (res) {
          return (res && !res.error && Array.isArray(res.data)) ? res.data : null;
        })
        .catch(function () { return null; });

      return fetchProductRows(c).then(function (used) {
        return bonusP.then(function (bonusRows) {
          if (used === "merged") {
            /* 설명·꽝 적립금·시작 번호·대표 사진 편집 메타까지 이미 다 받았으니 따로 묻지 않습니다. */
            missReady = true;
            applyBonusPrograms(bonusRows);
            return;
          }
          /* 예전 DB — 없는 칸을 피해 따로 받습니다(서로 독립이라 동시에). */
          return Promise.all([fetchDescriptions(c), fetchMissSettings(c), fetchStartNos(c), fetchPhotoEdits(c)])
            .then(function () { applyBonusPrograms(bonusRows); });
        });
      });
    });
  }

  /* 상품별 꽝 적립금(ON/OFF · 구당 금액) — 패치 전 DB에서는 조용히 건너뜁니다.
     읽지 못하면 모든 상품을 예전처럼 ON · 1,000P 로 봅니다. */
  function fetchMissSettings(c) {
    return c.from("products").select("id, oripa_miss_reward_enabled, oripa_miss_reward_amount")
      .then(function (res) {
        if (res.error || !Array.isArray(res.data)) { missReady = false; return; }
        missReady = true;
        var map = {};
        res.data.forEach(function (r) {
          if (!r || !r.id) return;
          map[String(r.id)] = {
            enabled: r.oripa_miss_reward_enabled !== false,
            amount: r.oripa_miss_reward_amount == null
              ? 1000
              : Math.max(0, Math.floor(Number(r.oripa_miss_reward_amount) || 0))
          };
        });
        dbRows.forEach(function (row) {
          var m = map[row.id];
          row.oripa_miss_reward_enabled = m ? m.enabled : true;
          row.oripa_miss_reward_amount = m ? m.amount : 1000;
        });
      })
      .catch(function () { missReady = false; });
  }

  /* 대표 사진 편집 메타(photo_edit) — merged 조회에 이 칸이 없는 예전 DB용 보충 조회. */
  function fetchPhotoEdits(c) {
    return c.from("products").select("id, photo_edit")
      .then(function (res) {
        if (res.error || !Array.isArray(res.data)) return;
        var map = {};
        res.data.forEach(function (r) {
          if (r && r.id) map[String(r.id)] = cleanPhotoEditMeta(r.photo_edit);
        });
        dbRows.forEach(function (row) { row.photo_edit = map[row.id] || null; });
      })
      .catch(function () { /* 패치 전 DB — 조용히 건너뜁니다 */ });
  }

  /* 오리파 시작 번호(oripa_start_no) — 패치 전 DB에서는 조용히 건너뛰고 모두 1번부터로 봅니다. */
  function fetchStartNos(c) {
    return c.from("products").select("id, oripa_start_no")
      .then(function (res) {
        if (res.error || !Array.isArray(res.data)) return;
        var map = {};
        res.data.forEach(function (r) {
          if (!r || !r.id) return;
          map[String(r.id)] = Math.max(1, Math.floor(Number(r.oripa_start_no) || 1));
        });
        dbRows.forEach(function (row) {
          if (map[row.id] != null) row.oripa_start_no = map[row.id];
        });
      })
      .catch(function () { /* 시작 번호 칸이 없는 DB */ });
  }

  /* 상세 설명(글·사진 블록) 칸 — description 열이 없는 DB에서는 조용히 건너뜁니다. */
  function fetchDescriptions(c) {
    return c.from("products").select("id, description").then(function (res) {
      if (res.error || !Array.isArray(res.data)) return;
      var map = {};
      res.data.forEach(function (r) {
        if (r && r.id) map[r.id] = r.description || "";
      });
      dbRows.forEach(function (row) {
        row.description = map[row.id] || "";
      });
    });
  }

  /* 받아 둔 선착순 보너스 행을 상품 행에 붙입니다. (표가 없으면 아무 일도 하지 않음) */
  function applyBonusPrograms(rows) {
    if (!Array.isArray(rows)) return;
    var map = {};
    rows.forEach(function (r) {
      if (!r || !r.product_id) return;
      map[String(r.product_id)] = {
        total: Math.max(0, Math.floor(Number(r.total_slots) || 0)),
        points_per_slot: Math.max(0, Math.floor(Number(r.points_per_slot) || 0)),
        awarded: Math.max(0, Math.floor(Number(r.awarded_slots) || 0)),
        active: r.is_active !== false
      };
    });
    dbRows.forEach(function (row) {
      var b = map[row.id];
      if (!b || !b.active || b.total <= 0 || b.points_per_slot <= 0) {
        row.bonus = null;
        return;
      }
      var awarded = Math.min(b.awarded, b.total);
      row.bonus = {
        total_slots: b.total,
        points_per_slot: b.points_per_slot,
        awarded_slots: awarded,
        remaining: Math.max(0, b.total - awarded),
        active: true
      };
    });
  }

  /* 오리파 선착순 보너스 프로그램(첫 9구 · 구당 3,000P)
     · 표가 없거나(패치 전 DB) 읽지 못하면 조용히 넘어갑니다 — 보너스 띠만 안 나옵니다.
     · 남은 구수 = 총 구수 - 이미 지급한 구수. 모든 구간이 나가면 프론트에서 자동으로 숨깁니다. */
  function fetchBonusPrograms(c) {
    return c.from("oripa_bonus_programs")
      .select("product_id,total_slots,points_per_slot,awarded_slots,is_active")
      .then(function (res) {
        if (res.error || !Array.isArray(res.data)) return;
        applyBonusPrograms(res.data);
      })
      .catch(function () { /* 선착순 보너스 표가 없으면 그냥 넘어갑니다 */ });
  }

  /* 사장님 공개 설정 (비로그인 주문 허용 여부 · 기본 적립률). 표가 없으면 게스트 주문 허용·2%로 봅니다. */
  /* ── 회원등급 · 카드결제 등급별 적립률 ──────────────────
     · 계좌이체는 기존 기본 적립률(point_rate) 그대로입니다.
     · 카드결제만 회원등급별 기본 적립률(card_grade_rates)을 쓰고,
       회원에게 개별 적립률(card_point_rate)이 있으면 그 값이 먼저 적용됩니다.
     · SQL 패치(supabase-patch-member-grades.sql) 전이면 등급 기능은
       조용히 꺼지고 기존 카드결제 기본 적립률(card_point_rate)로 계산합니다. */
  var GRADE_KEYS = ["bronze", "silver", "gold", "diamond", "red_diamond"];
  var DEFAULT_GRADE_RATES = { bronze: 0.5, silver: 1, gold: 1.5, diamond: 2, red_diamond: 3 };
  /* 자동등업 기준 금액(원) — 0 이면 그 등급은 자동등업에 쓰지 않습니다. 브론즈는 항상 0(기본). */
  var DEFAULT_GRADE_THRESHOLDS = { bronze: 0, silver: 0, gold: 0, diamond: 0, red_diamond: 0 };

  function isGradeKey(g) {
    return GRADE_KEYS.indexOf(String(g || "")) >= 0;
  }

  function normalizeGradeRates(raw) {
    var src = raw;
    if (typeof src === "string") {
      try { src = JSON.parse(src); } catch (e) { src = null; }
    }
    var out = {};
    GRADE_KEYS.forEach(function (k) {
      var v = src && typeof src === "object" ? Number(src[k]) : NaN;
      out[k] = (isFinite(v) && v >= 0 && v <= 50) ? v : DEFAULT_GRADE_RATES[k];
    });
    return out;
  }

  function normalizeGradeThresholds(raw) {
    var src = raw;
    if (typeof src === "string") {
      try { src = JSON.parse(src); } catch (e) { src = null; }
    }
    var out = {};
    GRADE_KEYS.forEach(function (k) {
      var v = src && typeof src === "object" ? Number(src[k]) : NaN;
      out[k] = (isFinite(v) && v >= 0) ? Math.round(v) : DEFAULT_GRADE_THRESHOLDS[k];
    });
    out.bronze = 0;
    return out;
  }

  function fetchSettings() {
    if (mode === "demo" && !wantDb) {
      settings.ready = false;
      settings.requireLogin = false;
      settings.pointRate = 2;
      settings.cardPointRate = 1;
      settings.pointsReady = false;
      settings.cardRateReady = false;
      settings.cardGradeRates = normalizeGradeRates(null);
      settings.gradeThresholds = normalizeGradeThresholds(null);
      settings.gradeRatesReady = false;
      settings.thresholdsReady = false;
      settings.shippingFee = 0;
      settings.shippingReady = false;
      settings.couponReady = false;
      settings.couponEnabled = false;
      return Promise.resolve(false);
    }
    /* 열이 아직 없는 DB(업그레이드 전)에서도 동작하도록 자동등업 기준 → 등급별 적립률 →
       카드결제 → 기존 적립률 → 기본 칸 순서로 단계적으로 줄입니다. */
    var COLUMN_SETS = [
      "*",
      "shipping_fee, free_shipping_threshold, require_login_to_order, point_rate, card_point_rate, card_grade_rates, grade_thresholds, card_pay_enabled",
      "shipping_fee, free_shipping_threshold, require_login_to_order, point_rate, card_point_rate, card_grade_rates, grade_thresholds",
      "require_login_to_order, point_rate, card_point_rate, card_grade_rates, grade_thresholds",
      "require_login_to_order, point_rate, card_point_rate, card_grade_rates",
      "require_login_to_order, point_rate, card_point_rate",
      "require_login_to_order, point_rate",
      "require_login_to_order",
    ];
    return connectDb()
      .then(function (c) {
        function attempt(i) {
          return c.from("shop_public_settings").select(COLUMN_SETS[i]).eq("id", 1)
            .then(function (r) {
              if (!r.error || i + 1 >= COLUMN_SETS.length) return { res: r, level: i };
              return attempt(i + 1);
            });
        }
        return attempt(0);
      })
      .then(function (out) {
        var res = out.res;
        if (res.error) throw new Error(res.error.message || "설정을 불러오지 못했습니다.");
        var row = (res.data || [])[0] || null;
        settings.ready = !!row;
        settings.requireLogin = !!(row && row.require_login_to_order);
        settings.pointRate = row && row.point_rate != null ? Number(row.point_rate) : 2;
        if (!isFinite(settings.pointRate)) settings.pointRate = 2;
        /* 적립금 기능이 DB에 준비됐는지 (point_rate 열이 실제로 있을 때만) */
        settings.pointsReady = !!(row && row.point_rate != null);
        /* 카드결제 적립률은 SQL 패치(card_point_rate 열) 전이면 기본 1%로 조용히 대체 */
        settings.cardPointRate = row && row.card_point_rate != null ? Number(row.card_point_rate) : 1;
        if (!isFinite(settings.cardPointRate)) settings.cardPointRate = 1;
        settings.cardRateReady = !!(row && row.card_point_rate != null);
        /* 회원등급별 카드결제 적립률 — 패치 전이면 기본값만 들고 기능은 꺼 둡니다. */
        settings.cardGradeRates = normalizeGradeRates(row && row.card_grade_rates);
        settings.gradeRatesReady = !!(row && row.card_grade_rates);
        /* 자동등업 기준 금액 — grade_thresholds 열이 있을 때만 켭니다. */
        settings.gradeThresholds = normalizeGradeThresholds(row && row.grade_thresholds);
        settings.thresholdsReady = !!(row && row.grade_thresholds);
        /* 페이앱 카드결제 사용 여부 — DB 스위치(card_pay_enabled)가 켜져 있을 때만 손님에게 노출 */
        settings.cardPayReady = !!(row && row.card_pay_enabled != null);
        settings.cardPayEnabled = !!(row && row.card_pay_enabled === true);
        /* 배송비 — shipping_fee 열이 있을 때만 켭니다. 패치 전 DB는 예전처럼 무료배송 */
        settings.shippingReady = !!(row && row.shipping_fee != null);
        settings.shippingFee = settings.shippingReady ? clampInt(row.shipping_fee, 0, 1000000) : 0;
        settings.freeThreshold = row && row.free_shipping_threshold != null
          ? clampInt(row.free_shipping_threshold, 0, 100000000)
          : 100000;
        /* 가입 즉시 적립금 — DB 설정(signup_bonus)을 그대로 따릅니다(기본 5,000P). */
        settings.signupBonus = row && row.signup_bonus != null
          ? clampInt(row.signup_bonus, 0, 10000000)
          : 5000;
        /* 첫 주문 쿠폰 — coupon_enabled 열이 있을 때만 켭니다. */
        settings.couponReady = !!(row && row.coupon_enabled != null);
        settings.couponEnabled = !!(row && row.coupon_enabled === true);
        settings.couponDiscount = row && row.coupon_discount != null
          ? clampInt(row.coupon_discount, 0, 100000000) : 10000;
        settings.couponMinSubtotal = row && row.coupon_min_subtotal != null
          ? clampInt(row.coupon_min_subtotal, 0, 100000000) : 90000;
        settings.couponNextDiscount = row && row.coupon_next_discount != null
          ? clampInt(row.coupon_next_discount, 0, 100000000) : 5000;
        settings.couponNextMinSubtotal = row && row.coupon_next_min_subtotal != null
          ? clampInt(row.coupon_next_min_subtotal, 0, 100000000) : 0;
        return settings.ready;
      })
      .catch(function (err) {
        settings.ready = false;
        settings.requireLogin = false;
        settings.pointsReady = false;
        settings.cardPointRate = 1;
        settings.cardRateReady = false;
        settings.cardGradeRates = normalizeGradeRates(null);
        settings.gradeThresholds = normalizeGradeThresholds(null);
        settings.gradeRatesReady = false;
        settings.thresholdsReady = false;
        settings.shippingFee = 0;
        settings.shippingReady = false;
        settings.couponReady = false;
        settings.couponEnabled = false;
        if (window.console && console.warn) console.warn("[ALL PO ONE] 설정 조회 실패:", err);
        return false;
      });
  }

  /* ── 배송비 · 합배송 ──────────────────────────────────────
     · 오리파 상품만 담으면 금액과 상관없이 배송비 0원
     · 일반 상품(미개봉 박스·낱팩 등)은 무료배송 기준 금액 이상이면 0원
     · 기준 미만이어도 이미 입금완료(paid)된 미배송 일반상품 주문이 있으면 합배송 0원
     · 그 합계가 나중에 기준을 넘으면 앞서 낸 배송비를 적립금으로 돌려줍니다(서버 처리)
     서버(place_order)와 같은 규칙이고, 화면 표시용으로만 먼저 계산합니다. */
  var shipInfo = { loaded: false, at: 0, hasPaid: false, regularTotal: 0, loading: null };

  /* 오리파 꽝 상품 보상 — 'ar_card'(일본판 AR 카드 1장 실물 배송) | 'points_1000'(1구당 1,000P).
     2026-12-04부터 손님은 고르지 않습니다: 기본값은 꽝 적립금 지급('points_1000')이고,
     사장님이 주문관리에서 [적립금 지급]을 직접 누릅니다.
     배송비는 꽝 적립금 기준(일반 상품 금액만)으로 계산됩니다. */
  var oripaRewardChoice = "points_1000";

  function oripaReward() {
    return oripaRewardChoice;
  }

  function setOripaReward(v) {
    var pick = String(v == null ? "" : v);
    oripaRewardChoice = pick === "ar_card" ? "ar_card" : "points_1000";
    return oripaRewardChoice;
  }

  /* 오리파가 담겼는데 아직 보상을 고르지 않은 상태 */
  function oripaRewardPending(lines) {
    var list = lines || checkoutLines();
    return oripaMissQuote(list).qty > 0 &&
      oripaRewardChoice !== "ar_card" && oripaRewardChoice !== "points_1000";
  }

  /* 꽝 적립금이 켜진 오리파인지 (상품별 ON/OFF · 구당 금액) */
  function missRewardOf(p) {
    return !!p && p.type === "oripa" && p.missRewardEnabled !== false && Number(p.missRewardAmount) > 0;
  }

  /* 장바구니·주문서 줄에서 꽝 보상 대상 구수와 구당 금액 범위 */
  function oripaMissQuote(lines) {
    var list = lines || checkoutLines();
    var qty = 0, min = null, max = 0, totalMax = 0;
    (list || []).forEach(function (l) {
      var p = l && l.product;
      if (!missRewardOf(p)) return;
      var q = Math.max(0, Math.floor(Number(l.qty) || 0));
      var amt = Math.max(0, Math.floor(Number(p.missRewardAmount) || 0));
      qty += q;
      totalMax += q * amt;
      min = (min == null) ? amt : Math.min(min, amt);
      max = Math.max(max, amt);
    });
    return { qty: qty, min: min == null ? 0 : min, max: max, totalMax: totalMax };
  }

  /* 주문 1건의 꽝 적립금 정보 — 주문 줄에 snapshot 된 값을 씁니다.
     (예전 주문처럼 snapshot 이 없으면 지금처럼 1,000P 고정으로 봅니다) */
  function orderMissInfo(order) {
    var o = order || {};
    var lines = [];
    (o.items || []).forEach(function (it) {
      if (!it) return;
      if (it.product_type && it.product_type !== "oripa") return;
      var amt = Number(it.oripa_miss_reward_amount);
      if (!(amt > 0)) return;
      var q = Math.max(0, Math.floor(Number(it.qty) || 0));
      if (q <= 0) return;
      lines.push({ qty: q, amount: Math.floor(amt) });
    });
    if (!lines.length && o.oripa_miss_reward === "points_1000" && (Number(o.oripa_qty) || 0) > 0) {
      lines.push({ qty: Math.floor(Number(o.oripa_qty)) || 0, amount: 1000 });
    }
    var qty = 0, min = null, max = 0, totalMax = 0;
    lines.forEach(function (l) {
      qty += l.qty; totalMax += l.qty * l.amount;
      min = (min == null) ? l.amount : Math.min(min, l.amount);
      max = Math.max(max, l.amount);
    });
    return {
      lines: lines,
      qty: qty,
      min: min == null ? 0 : min,
      max: max,
      totalMax: totalMax,
      uniform: min != null && min === max,
    };
  }

  /* 꽝 보상 금액 계산 — 주문 줄 순서대로 구수를 채워 각 줄 구당 금액으로 계산 (서버와 같은 규칙) */
  function missPointsFor(order, slots) {
    var info = orderMissInfo(order);
    var left = Math.min(Math.max(0, Math.floor(Number(slots) || 0)), info.qty);
    var amount = 0;
    info.lines.forEach(function (l) {
      if (left <= 0) return;
      var take = Math.min(left, l.qty);
      amount += take * l.amount;
      left -= take;
    });
    return amount;
  }

  function shippingReady() {
    return !!settings.shippingReady && mode === "db";
  }

  function shippingFee() {
    if (!shippingReady()) return 0;
    return clampInt(settings.shippingFee, 0, 1000000);
  }

  function freeShipping() {
    return Math.max(0, clampInt(settings.freeThreshold, 0, 100000000));
  }

  /* 100000 → "10만원" 처럼 짧게 */
  function manWon(n) {
    var v = Math.max(0, Math.round(Number(n) || 0));
    if (v >= 10000 && v % 10000 === 0) return (v / 10000) + "만원";
    return won(v);
  }

  function shippingQuote(lines) {
    var list = lines || checkoutLines();
    var subtotal = 0, regular = 0, oripa = 0, hasRegular = false, hasOripa = false;
    (list || []).forEach(function (l) {
      var p = l && l.product;
      if (!p) return;
      var lt = Number(l.lineTotal) || 0;
      subtotal += lt;
      if (p.type === "oripa") { hasOripa = true; oripa += lt; }
      else { hasRegular = true; regular += lt; }
    });

    /* 오리파 꽝 보상에 따라 배송비 기준이 달라집니다.
       · 기본(꽝 적립금 지급) : 오리파는 보낼 물건이 없어 일반 상품 금액만으로 계산
       · AR 카드            : (사장님 내부 처리) AR 카드도 보내야 하므로 오리파 금액까지 합산
       손님이 보상을 고르지 않으므로 미선택(pending) 상태는 생기지 않습니다. */
    var missQty = oripaMissQuote(list).qty;
    var rewardPending = missQty > 0 && oripaRewardChoice !== "ar_card" && oripaRewardChoice !== "points_1000";
    var arCard = missQty > 0 && oripaRewardChoice === "ar_card";
    var shipBase = arCard ? subtotal : regular;
    var shipAble = hasRegular || arCard;

    var fee = shippingFee();
    var threshold = freeShipping();
    var q = {
      ready: shippingReady(),
      subtotal: subtotal,
      regular: regular,
      oripa: oripa,
      hasRegular: hasRegular,
      hasOripa: hasOripa,
      missOripa: missQty > 0,
      arCard: arCard,
      pending: rewardPending,
      shipBase: shipBase,
      threshold: threshold,
      fee: 0,
      total: subtotal,
      label: "",
      reason: "",
      bundle: false,
    };

    if (!q.ready) { q.reason = "off"; q.label = "무료배송"; return q; }
    if (!list || !list.length) { q.reason = "empty"; return q; }
    if (q.pending) { q.reason = "reward"; q.label = "선택 시 자동 계산"; return q; }
    if (!shipAble) { q.reason = "oripa"; q.label = "오리파 무료"; return q; }
    if (threshold >= 1 && shipBase >= threshold) {
      q.reason = "threshold";
      q.label = manWon(threshold) + " 이상 무료";
      return q;
    }
    if (shipInfo.hasPaid) {
      q.bundle = true;
      q.reason = "bundle";
      q.label = "합배송 무료";
      return q;
    }

    q.fee = fee;
    q.total = subtotal + fee;
    q.reason = fee ? "charged" : "free";
    q.label = fee ? "기본 배송비" : "무료배송";
    return q;
  }

  function shippingFresh() {
    return !!shipInfo.loaded && (Date.now() - shipInfo.at) < 30000;
  }

  /* 주문 하나의 일반 상품 금액 (패치 전 주문은 상품 종류로 추정) */
  function orderRegularAmount(o) {
    if (!o) return { has: false, amount: 0 };
    if (o.has_regular === true) {
      return { has: true, amount: Number(o.regular_amount) || 0 };
    }
    var sum = 0, has = false;
    (o.items || []).forEach(function (it) {
      var p = getProduct(it && it.product_id);
      if (p && p.type === "oripa") return;
      has = true;
      sum += Number(it && it.line_total) || 0;
    });
    return { has: has, amount: sum };
  }

  /* 로그인 회원의 합배송 가능 여부 (입금완료·미배송 일반상품 주문 유무) */
  function refreshShippingInfo(force) {
    var user = currentUser();
    if (mode !== "db" || !user || !shippingReady()) {
      shipInfo.loaded = true;
      shipInfo.at = Date.now();
      shipInfo.hasPaid = false;
      shipInfo.regularTotal = 0;
      return Promise.resolve(shipInfo);
    }
    if (!force && shippingFresh()) return Promise.resolve(shipInfo);
    if (shipInfo.loading) return shipInfo.loading;

    shipInfo.loading = rpc("my_shipping_info", {})
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        shipInfo.hasPaid = !!(raw && raw.has_paid_unshipped_regular);
        shipInfo.regularTotal = Number(raw && raw.regular_total) || 0;
      })
      .catch(function () {
        /* 패치 전 DB: 내 주문 목록에서 직접 계산 */
        return myOrders().then(function (list) {
          var has = false, sum = 0;
          (list || []).forEach(function (o) {
            if (!o || o.status !== "paid") return;
            var info = orderRegularAmount(o);
            if (!info.has) return;
            has = true;
            sum += info.amount;
          });
          shipInfo.hasPaid = has;
          shipInfo.regularTotal = sum;
        }).catch(function () {
          shipInfo.hasPaid = false;
          shipInfo.regularTotal = 0;
        });
      })
      .then(function () {
        shipInfo.loaded = true;
        shipInfo.at = Date.now();
        shipInfo.loading = null;
        emit("shipping");
        return shipInfo;
      });

    return shipInfo.loading;
  }

  /* 사장님: 기본 배송비 · 무료배송 기준 금액 저장 */
  function setShippingSettings(fee, threshold) {
    if (mode !== "db") {
      var e0 = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e0.code = "DEMO";
      return Promise.reject(e0);
    }
    var f = clampInt(fee, 0, 1000000);
    var t = clampInt(threshold, 0, 100000000);
    return rpc("admin_set_shipping_settings", { p_fee: f, p_threshold: t, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.shippingFee = raw && raw.shipping_fee != null ? Number(raw.shipping_fee) : f;
        settings.freeThreshold = raw && raw.free_shipping_threshold != null ? Number(raw.free_shipping_threshold) : t;
        settings.shippingReady = true;
        emit("settings");
        return { fee: settings.shippingFee, threshold: settings.freeThreshold };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 힛 번호 — [{product_id, seat_no}] 또는 [27, 89] 를 항상 [{product_id, seat_no}] 로 맞춥니다. */
  function normalizeHitSeats(raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    raw.forEach(function (x) {
      if (x == null) return;
      var pid = "";
      var sn = 0;
      if (typeof x === "object") {
        pid = String(x.product_id || "");
        sn = Math.floor(Number(x.seat_no) || 0);
      } else {
        sn = Math.floor(Number(x) || 0);
      }
      if (sn <= 0) return;
      for (var i = 0; i < out.length; i++) {
        if (out[i].product_id === pid && out[i].seat_no === sn) return;
      }
      out.push({ product_id: pid, seat_no: sn });
    });
    return out;
  }

  function normalizeDbOrder(o) {
    var items = (o.items || o.order_items || []).map(function (it) {
      return {
        product_id: it.product_id,
        product_name: it.product_name,
        unit_price: Number(it.unit_price) || 0,
        qty: Number(it.qty) || 0,
        line_total: Number(it.line_total) || (Number(it.unit_price) || 0) * (Number(it.qty) || 0),
        seat_numbers: Array.isArray(it.seat_numbers) && it.seat_numbers.length ? it.seat_numbers.map(Number) : null,
        product_type: it.product_type ? String(it.product_type) : "",
        oripa_miss_reward_enabled: it.oripa_miss_reward_enabled !== false,
        oripa_miss_reward_amount: it.oripa_miss_reward_amount == null
          ? null
          : Math.max(0, Math.floor(Number(it.oripa_miss_reward_amount) || 0)),
      };
    });
    return {
      order_no: o.order_no,
      status: o.status,
      mode: "db",
      admin_hidden: o.admin_hidden === true,
      user_id: o.user_id || null,
      is_member: o.user_id ? true : !!o.is_member,
      /* 관리자 주문 카드 — 적립 앞에 붙는 회원 아이디(비회원이면 빈 값) */
      member_username: o.member_username ? String(o.member_username) : "",
      member_name: o.member_name ? String(o.member_name) : "",
      member_nickname: o.member_nickname ? String(o.member_nickname) : "",
      created_at: o.created_at,
      updated_at: o.updated_at,
      paid_at: o.paid_at,
      shipped_at: o.shipped_at,
      cancelled_at: o.cancelled_at,
      expires_at: o.expires_at || null,
      total_amount: Number(o.total_amount) || 0,
      subtotal_amount: Number(o.subtotal_amount) || ((Number(o.total_amount) || 0) + (Number(o.used_points) || 0)),
      shipping_fee: Number(o.shipping_fee) || 0,
      shipping_company: o.shipping_company ? String(o.shipping_company) : "",
      tracking_no: o.tracking_no ? String(o.tracking_no) : "",
      shipping_refunded: !!o.shipping_refunded,
      has_regular: !!o.has_regular,
      regular_amount: Number(o.regular_amount) || 0,
      oripa_miss_reward: o.oripa_miss_reward === "points_1000" ? "points_1000"
        : (o.oripa_miss_reward === "ar_card" ? "ar_card" : ""),
      oripa_qty: Number(o.oripa_qty) || 0,
      oripa_amount: Number(o.oripa_amount) || 0,
      oripa_result: o.oripa_result === "win" ? "win" : (o.oripa_result === "miss" ? "miss" : ""),
      hit_count: Number(o.hit_count) || 0,
      /* 이 주문에서 나온 힛 번호 — [{product_id, seat_no}] */
      hit_seats: normalizeHitSeats(o.hit_seats),
      /* 관리자 전용 — 이 주문에서 나온 당첨 상품 / 배송(포장) 메모 */
      prize_note: o.prize_note ? String(o.prize_note) : "",
      miss_points: Number(o.miss_points) || 0,
      miss_points_awarded: !!o.miss_points_awarded,
      miss_points_awarded_at: o.miss_points_awarded_at || null,
      oripa_opened: !!o.oripa_opened,
      oripa_opened_at: o.oripa_opened_at || null,
      used_points: Number(o.used_points) || 0,
      earned_points: Number(o.earned_points) || 0,
      points_awarded: !!o.points_awarded,
      coupon_id: o.coupon_id ? String(o.coupon_id) : "",
      coupon_discount: Number(o.coupon_discount) || 0,
      customer_name: o.customer_name,
      depositor_name: o.depositor_name,
      phone: o.phone,
      postcode: o.postcode,
      address: o.address,
      address_detail: o.address_detail,
      memo: o.memo,
      payment_method: o.payment_method === "card" ? "card" : "bank",
      payapp_mul_no: o.payapp_mul_no == null ? null : Number(o.payapp_mul_no),
      payapp_pay_type: o.payapp_pay_type == null ? null : Number(o.payapp_pay_type),
      payapp_csturl: o.payapp_csturl ? String(o.payapp_csturl) : "",
      card_paid_at: o.card_paid_at || null,
      items: items,
    };
  }

  /* ── 주문 넣기 ────────────────────────────────────────── */
  /* 캐시 선렌더 상태라면 주문 전에 백그라운드 최신화를 한 번 기다려
     가격·재고·설정이 최신인지 확인한 뒤 진행합니다. (이미 끝났으면 바로 넘어갑니다)
     네트워크가 아예 막힌 경우를 대비해 15초까지만 기다립니다. */
  function placeOrder(form) {
    if (mode === "db" && freshPromise) {
      var wait = Promise.race([
        freshPromise.then(function () { return "fresh"; }, function () { return "cache"; }),
        new Promise(function (resolve) { setTimeout(function () { resolve("timeout"); }, 15000); })
      ]);
      return wait.then(function () { return placeOrderCore(form); });
    }
    return placeOrderCore(form);
  }

  function placeOrderCore(form) {
    var lines = checkoutLines();
    if (!lines.length) {
      var e = new Error(checkoutMode === "direct" ? "주문할 상품이 없습니다." : "장바구니가 비어 있습니다.");
      e.code = "EMPTY_CART";
      return Promise.reject(e);
    }

    if (mode !== "db") {
      try {
        return Promise.resolve(localPlaceOrder(form, lines));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    var payload = {
      name: form.name,
      depositor: form.depositor || form.name,
      phone: digits(form.phone),
      postcode: form.postcode || "",
      address: form.address || "",
      address_detail: form.address_detail || "",
      memo: form.memo || "",
    };
    var items = lines.map(function (l) {
      return {
        product_id: l.id,
        qty: l.qty,
        /* 번호판이 없는 일반 상품은 null 대신 빈 배열 [] 을 보냅니다.
           (null 을 보내면 서버가 'null'::jsonb 를 풀다가
            cannot extract elements from a scalar 오류가 납니다) */
        seat_numbers: Array.isArray(l.seats) && l.seats.length ? l.seats : [],
      };
    });
    var usePoints = clampInt(form.usePoints, 0, 100000000);
    var payMethod = form.paymentMethod === "card" && cardPayEnabled() ? "card" : "bank";
    var couponId = form.couponId ? String(form.couponId) : "";

    function done(data) {
      var raw = Array.isArray(data) ? data[0] : data;
      var order = normalizeDbOrder(raw && raw.order ? raw.order : raw);
      finishCheckout(lines);
      pointsPromise = null;
      pointsCache = null;
      return fetchDbProducts().then(function () {
        emit("products");
        emit("orders");
        emit("points");
        return order;
      });
    }

    function call(args) {
      return rpc("place_order", args).then(done);
    }

    /* 꽝 적립금이 켜진 오리파가 담긴 주문은 서버에 꽝 보상을 알려 배송비를 정확히 계산합니다.
       손님은 더 이상 고르지 않으므로 기본값 'points_1000'(꽝 적립금 지급)을 보냅니다. */
    var missQty = oripaMissQuote(lines).qty;

    /* 적립금을 쓰지 않는 주문은 예전 2개 인자 함수만 있는 DB에서도 그대로 됩니다. */
    var args = { p_customer: payload, p_items: items, p_use_points: usePoints, p_payment_method: payMethod };
    if (couponId) args.p_coupon_id = couponId;
    if (missQty > 0) {
      var rewardPick = String(form.oripaReward || oripaRewardChoice || "");
      if (rewardPick !== "ar_card") rewardPick = "points_1000";
      args.p_oripa_reward = rewardPick;
    }
    return call(args)
      .catch(function (err) {
        if (usePoints === 0 && !couponId && rpcMissing(err)) {
          return call({ p_customer: payload, p_items: items });
        }
        throw err;
      });
  }

  /* ── 페이앱 카드결제 ─────────────────────────────────── */
  /* DB 스위치(shop_public_settings.card_pay_enabled)가 켜져 있을 때만 카드결제를 노출합니다. */
  function cardPayEnabled() {
    return mode === "db" && !!settings.cardPayEnabled;
  }

  function functionsUrl(path) {
    var base = String(settings.dbUrl || dbUrl || "").replace(/\/+$/, "");
    return base + "/functions/v1/" + path;
  }

  /* 주문 1건의 페이앱 결제창 주소를 받아옵니다. (금액은 서버가 DB 값으로 정합니다) */
  function payappPay(orderNo, phone) {
    if (mode !== "db") {
      var e0 = new Error("DB 연동 후에 사용할 수 있습니다.");
      e0.code = "DEMO";
      return Promise.reject(e0);
    }
    return window.fetch(functionsUrl("payapp-pay"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order_no: String(orderNo || ""), phone: digits(phone) }),
    }).then(function (r) {
      return r.text().then(function (t) {
        var b = null;
        try { b = JSON.parse(t); } catch (e) { b = null; }
        if (!r.ok || !b || !b.ok || !b.payurl) {
          var e = new Error((b && b.error) || "결제창을 열지 못했습니다. 잠시 후 다시 시도해 주세요.");
          e.code = "PAYAPP";
          throw e;
        }
        return b;
      });
    });
  }

  /* 관리자 카드결제 취소 (페이앱 paycancel → 취소되면 웹훅이 DB를 되돌립니다) */
  function payappCancel(orderNo, memo) {
    return connectDb()
      .then(function (c) { return c.auth.getSession(); })
      .then(function (res) {
        var tok = res && res.data && res.data.session ? res.data.session.access_token : "";
        if (!tok) {
          var e = new Error("사장님 로그인이 필요합니다.");
          e.code = "NOT_LOGGED_IN";
          throw e;
        }
        return window.fetch(functionsUrl("payapp-cancel"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok },
          body: JSON.stringify({ order_no: String(orderNo || ""), memo: String(memo || "") }),
        });
      })
      .then(function (r) {
        return r.text().then(function (t) {
          var b = null;
          try { b = JSON.parse(t); } catch (e) { b = null; }
          if (!r.ok || !b || !b.ok) {
            var e = new Error((b && b.error) || "카드결제 취소에 실패했습니다.");
            e.code = "PAYAPP";
            throw e;
          }
          return b;
        });
      });
  }

  /* 회원에게 지금 적용되는 적립률(%) — 계좌는 기본 적립률, 카드는 등급/개별 적립률 */
  function myEarnRate(method) {
    if (method !== "card") return pointRate();
    var p = profileCache;
    return memberCardRate(p ? { card_point_rate: p.card_point_rate, member_grade: p.member_grade } : null);
  }

  /* 카드 적립률로 줄별 예상 적립금 계산 (서버 place_order/order_core 와 같은 방식) */
  function calcEarnForLinesAt(lines, total, usePoints, rateFn) {
    var t = Math.min(100000000, Math.max(0, Math.round(Number(total) || 0)));
    if (!t) return 0;
    var rate = typeof rateFn === "function" ? rateFn() : Number(rateFn) || 0;
    var raw = 0;
    (lines || []).forEach(function (l) {
      if (!l || !l.product) return;
      if (l.product.earnPoints === false) return;
      raw += (Number(l.lineTotal) || 0) * rate / 100;
    });
    var left = Math.max(0, t - Math.round(Number(usePoints) || 0));
    raw = raw * left / t;
    raw = Math.round(raw * 1e6) / 1e6;
    var step1 = Math.round(raw / 10) * 10;
    var step2 = Math.round(step1 / 100) * 100;
    return Math.max(0, Math.round(step2));
  }

  /* ── 주문 조회 (손님) ─────────────────────────────────── */
  function localLookup(q) {
    var list = readOrders();
    var no = String(q.orderNo || "").trim().toUpperCase();
    var name = String(q.name || "").trim();
    var phone = digits(q.phone);

    return list.filter(function (o) {
      if (no) return String(o.order_no).toUpperCase() === no;
      if (!name || !phone) return false;
      return String(o.customer_name).trim() === name && digits(o.phone) === phone;
    });
  }

  function lookupOrders(q) {
    var no = String(q.orderNo || "").trim();
    var name = String(q.name || "").trim();
    var phone = digits(q.phone);

    if (!no && (!name || phone.length < 9)) {
      var err = new Error("주문번호 또는 주문자명 + 연락처를 입력해 주세요.");
      err.code = "BAD_QUERY";
      return Promise.reject(err);
    }

    if (mode !== "db") return Promise.resolve(localLookup(q));

    return rpc("lookup_orders", {
      p_order_no: no || null,
      p_name: name || null,
      p_phone: phone || null,
    }).then(function (data) {
      var list = Array.isArray(data) ? data : (data ? [data] : []);
      return list.map(normalizeDbOrder);
    });
  }

  /* ── 주문 상태 변경 (관리자) ──────────────────────────── */
  var STATUS_ORDER = ["pending_payment", "paid", "opened", "preparing", "shipped", "cancelled"];

  function localSetStatus(orderNo, status, shipping, hitCount, prizeNote, hitSeats) {
    var orders = readOrders();
    var target = null;
    for (var i = 0; i < orders.length; i++) {
      if (orders[i].order_no === orderNo) target = orders[i];
    }
    if (!target) {
      var e2 = new Error("주문을 찾을 수 없습니다.");
      e2.code = "NOT_FOUND";
      throw e2;
    }
    if (STATUS_ORDER.indexOf(status) === -1) {
      var e3 = new Error("알 수 없는 상태입니다.");
      e3.code = "BAD_STATUS";
      throw e3;
    }

    var wasCancelled = target.status === "cancelled";
    var now = new Date().toISOString();

    if (status === "cancelled" && !wasCancelled) {
      /* 취소 → 차감했던 재고 복구 + 품절 해제 */
      target.items.forEach(function (it) {
        var st = productState[it.product_id] || { stock: 0, status: "soldout" };
        var next = (Number(st.stock) || 0) + (Number(it.qty) || 0);
        productState[it.product_id] = { stock: next, status: statusFromStock(next, "soldout") };
      });
      saveProductState();
      target.cancelled_at = now;
      emit("products");
    }
    if (wasCancelled && status !== "cancelled") {
      var e4 = new Error("취소된 주문은 되돌릴 수 없습니다. 재고를 다시 확인해 주세요.");
      e4.code = "CANCELLED";
      throw e4;
    }

    target.status = status;
    target.updated_at = now;
    if (status === "paid") target.paid_at = target.paid_at || now;
    if (status === "opened" || status === "preparing" || status === "shipped") {
      target.paid_at = target.paid_at || now;
      if (Number(target.oripa_qty) > 0) {
        target.oripa_opened = true;
        target.oripa_opened_at = target.oripa_opened_at || now;
      }
    }
    if (status === "shipped") {
      target.shipped_at = target.shipped_at || now;
      if (shipping) {
        if (shipping.company) target.shipping_company = String(shipping.company);
        if (shipping.tracking) target.tracking_no = String(shipping.tracking);
      }
    }
    /* 힛 개수: 개봉완료·배송준비중·배송완료로 옮길 때만 기록합니다.
       (배송준비중 → 개봉완료 되돌리기는 0으로 초기화) */
    if (hitCount !== null && hitCount !== undefined && hitCount !== "" &&
        (status === "opened" || status === "preparing" || status === "shipped")) {
      target.hit_count = Math.max(0, Math.min(200, Math.floor(Number(hitCount)) || 0));
    }
    /* 당첨 상품 메모: 넘길 때만 저장(넘기지 않으면 그대로), 빈 값은 지움 */
    if (prizeNote !== null && prizeNote !== undefined) {
      var note = String(prizeNote).replace(/\s+/g, " ").trim().slice(0, 200);
      target.prize_note = note;
    }
    /* 힛 번호: [{product_id, seat_no}] — 되돌리기([])면 지워지고, 취소하면 비우기 */
    if (status === "cancelled") {
      target.hit_seats = [];
    } else if (hitSeats !== null && hitSeats !== undefined &&
        (status === "opened" || status === "preparing" || status === "shipped")) {
      target.hit_seats = normalizeHitSeats(hitSeats);
    }
    saveOrders(orders);
    return target;
  }

  /* shipping: {company, tracking} · hitCount: 이번 주문에서 나온 힛 카드 수(개봉완료/배송준비중/배송완료에서만)
     prizeNote: 이 주문에서 나온 당첨 상품 / 배송 메모(null·undefined = 그대로 두기, '' = 지우기)
     hitSeats: 이번 주문에서 나온 힛 번호 [{product_id, seat_no}] (null·undefined = 그대로 두기, [] = 지우기) */
  function setOrderStatus(orderNo, status, shipping, hitCount, prizeNote, hitSeats) {
    var company = shipping && shipping.company ? String(shipping.company).trim() : "";
    var tracking = shipping && shipping.tracking ? String(shipping.tracking).trim() : "";
    var hit = (hitCount === null || hitCount === undefined || hitCount === "")
      ? null
      : Math.max(0, Math.min(200, Math.floor(Number(hitCount)) || 0));
    var note = (prizeNote === null || prizeNote === undefined)
      ? null
      : String(prizeNote).replace(/\s+/g, " ").trim().slice(0, 200);
    var hitList = (hitSeats === null || hitSeats === undefined) ? null : normalizeHitSeats(hitSeats);

    if (mode !== "db") {
      try {
        return Promise.resolve(localSetStatus(orderNo, status, { company: company, tracking: tracking }, hit, note, hitList));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    function done(data) {
      var raw = Array.isArray(data) ? data[0] : data;
      var order = normalizeDbOrder(raw && raw.order ? raw.order : raw);
      return fetchDbProducts().then(function () {
        emit("products");
        emit("orders");
        return order;
      });
    }

    /* p_pin 은 null — 서버가 JWT(app_metadata.role = 'admin')로 관리자를 확인합니다. */
    var args = {
      p_order_no: orderNo,
      p_status: status,
      p_pin: null,
      p_shipping_company: company || null,
      p_tracking_no: tracking || null,
      p_hit_count: hit,
    };
    /* 메모를 넘길 때만 보냅니다 — 예전 DB(메모 칸 없음)에서도 나머지는 그대로 동작하게 */
    if (note !== null) args.p_prize_note = note;
    /* 힛 번호를 넘길 때만 보냅니다 — 예전 DB(힛 번호 칸 없음)에서도 나머지는 그대로 동작하게 */
    if (hitList !== null) args.p_hit_seats = hitList;

    return rpc("update_order_status", args).then(done).catch(function (err) {
      /* 송장번호·힛·메모 패치 전 DB는 예전 3칸 함수로 다시 시킵니다. */
      if (rpcMissing(err) && !company && !tracking && hit === null && note === null && hitList === null) {
        return rpc("update_order_status", { p_order_no: orderNo, p_status: status, p_pin: null }).then(done);
      }
      throw err;
    });
  }

  /* ── 관리자: 당첨 상품 / 배송 메모만 저장 ────────────────
     주문 카드에서 나중에 메모만 고칩니다. 빈 값이면 지웁니다.
     상태·재고·적립금은 건드리지 않습니다. */
  function setOrderPrizeNote(orderNo, note) {
    var val = String(note == null ? "" : note).replace(/\s+/g, " ").trim().slice(0, 200);

    if (mode !== "db") {
      var list = readOrders();
      var target = null;
      list.forEach(function (o) { if (o.order_no === orderNo) target = o; });
      if (!target) return Promise.reject(new Error("주문을 찾을 수 없습니다."));
      target.prize_note = val;
      target.updated_at = new Date().toISOString();
      saveOrders(list);
      return Promise.resolve(target);
    }

    return rpc("set_order_prize_note", {
      p_order_no: orderNo,
      p_prize_note: val,
      p_pin: null,
    }).then(function (data) {
      var raw = Array.isArray(data) ? data[0] : data;
      var order = normalizeDbOrder(raw && raw.order ? raw.order : raw);
      emit("orders");
      return order;
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 관리자: 오리파 주문 [당첨]·[꽝] 표시 ────────────────
     상태·재고·적립금은 건드리지 않고 결과만 저장합니다.
     result: "win"(당첨) | "miss"(꽝) | ""(미지정) */
  function setOripaResult(orderNo, result) {
    var val = result === "win" ? "win" : (result === "miss" ? "miss" : "");

    if (mode !== "db") {
      var list = readOrders();
      var target = null;
      list.forEach(function (o) { if (o.order_no === orderNo) target = o; });
      if (!target) return Promise.reject(new Error("주문을 찾을 수 없습니다."));
      target.oripa_result = val;
      target.updated_at = new Date().toISOString();
      saveOrders(list);
      return Promise.resolve(target);
    }

    return rpc("admin_set_oripa_result", {
      p_order_no: orderNo,
      p_result: val,
      p_pin: null,
    }).then(function (data) {
      var raw = Array.isArray(data) ? data[0] : data;
      var order = normalizeDbOrder(raw && raw.order ? raw.order : raw);
      emit("orders");
      return order;
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 관리자: 주문 목록 ────────────────────────────────── */
  function listOrders() {
    if (mode !== "db") {
      if (!demoUnlocked()) return Promise.reject(needLogin());
      return Promise.resolve(readOrders().slice());
    }
    return rpc("admin_list_orders", { p_pin: null }).then(function (data) {
      var list = Array.isArray(data) ? data : (data ? [data] : []);
      return list.map(normalizeDbOrder);
    });
  }

  /* ── 관리자: 자동 입금 확인 로그 ─────────────────────── */
  function listDepositEvents(limit) {
    if (mode !== "db") {
      if (!demoUnlocked()) return Promise.reject(needLogin());
      return Promise.resolve([]);
    }
    return rpc("admin_deposit_events", {
      p_pin: null,
      p_limit: clampInt(limit || 30, 1, 100),
    }).then(function (data) {
      return Array.isArray(data) ? data : (data ? [data] : []);
    });
  }

  /* ── 관리자: 상품 추가·수정·삭제 ──────────────────────── */
  function newProductId() {
    var id = "";
    var buf = new Uint8Array(5);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(buf);
    for (var i = 0; i < 5; i++) id += "0123456789abcdef"[(buf[i] || Math.floor(Math.random() * 16)) % 16];
    return "db-" + id;
  }

  function localSaveProduct(data) {
    var id = data.id || newProductId();
    var base = findBase(id);
    var prev = extraById[id] || {};
    var name = String(data.name || "").trim();
    var price = clampInt(data.price, 0, 100000000);
    var stock = clampInt(data.stock, 0, 99999);
    var subtitle = String(data.subtitle == null ? (prev.subtitle || "") : data.subtitle).trim();
    var image = String(data.image_url == null ? (prev.image_url || "") : data.image_url).trim();
    var prevPhoto = (prev && prev.photo_edit) || (productState[id] && productState[id].photo_edit) || null;
    var photoEdit = data.photo_edit === undefined ? cleanPhotoEditMeta(prevPhoto) : cleanPhotoEditMeta(data.photo_edit);
    var description = data.description == null ? (prev.description || "") : String(data.description);
    var earnPoints = data.earn_points === undefined ? (prev.earn_points !== false) : !!data.earn_points;
    var prevHidden = prev.is_hidden === undefined
      ? (productState[id] ? productState[id].is_hidden : undefined)
      : prev.is_hidden;
    var hidden = data.is_hidden === undefined ? (prevHidden === true) : !!data.is_hidden;
    var pointRate = data.point_rate === undefined
      ? (prev.point_rate == null ? null : Number(prev.point_rate))
      : (data.point_rate == null || data.point_rate === "" ? null : Number(data.point_rate));
    if (pointRate != null && !isFinite(pointRate)) pointRate = null;
    var missOn = data.oripa_miss_reward_enabled === undefined
      ? (prev.oripa_miss_reward_enabled !== false)
      : !!data.oripa_miss_reward_enabled;
    var missAmt = data.oripa_miss_reward_amount === undefined
      ? (prev.oripa_miss_reward_amount == null ? 1000 : Number(prev.oripa_miss_reward_amount))
      : Number(data.oripa_miss_reward_amount);
    if (!isFinite(missAmt) || missAmt < 0) missAmt = 0;
    missAmt = Math.min(1000000, Math.floor(missAmt));
    var winSlots = data.oripa_win_slots === undefined
      ? (prev.oripa_win_slots == null ? 1 : Math.max(0, Math.floor(Number(prev.oripa_win_slots) || 0)))
      : Math.max(0, Math.min(500, Math.floor(Number(data.oripa_win_slots) || 0)));
    var status = statusFromStock(stock, prev.status || (base && base.status) || "available");

    if (!name) {
      var e1 = new Error("상품명을 입력해 주세요.");
      e1.code = "BAD_INPUT";
      throw e1;
    }

    if (base && !prev.id) {
      /* cards.js 상품: 로컬 수정값만 덮어쓰기 */
      productState[id] = { name: name, price: price, stock: stock, status: status, earn_points: earnPoints, point_rate: pointRate, is_hidden: hidden,
        oripa_miss_reward_enabled: missOn, oripa_miss_reward_amount: missAmt, oripa_win_slots: winSlots, image_url: image, photo_edit: photoEdit };
    } else {
      var row = {
        id: id,
        name: name,
        type: data.type || prev.type || (base && base.type) || "box",
        game: data.game || prev.game || (base && base.game) || "pokemon",
        edition: data.edition === undefined
          ? (prev.edition || (base && base.language) || "")
          : String(data.edition || "").trim(),
        price: price,
        stock: stock,
        status: status,
        subtitle: subtitle,
        image_url: image,
        photo_edit: photoEdit,
        description: description,
        earn_points: earnPoints,
        point_rate: pointRate,
        is_hidden: hidden,
        oripa_miss_reward_enabled: missOn,
        oripa_miss_reward_amount: missAmt,
        oripa_start_no: data.oripa_start_no === undefined
          ? Math.max(1, Math.floor(Number(prev.oripa_start_no) || 1))
          : Math.max(1, Math.floor(Number(data.oripa_start_no) || 1)),
        oripa_win_slots: winSlots,
        total_slots: prev.total_slots || 0,
        sort_order: prev.sort_order || (1000 + extraProducts.length * 10),
      };
      var found = false;
      extraProducts = extraProducts.map(function (r) {
        if (r.id !== id) return r;
        found = true;
        return row;
      });
      if (!found) extraProducts.push(row);
      extraById[id] = row;
      productState[id] = { stock: stock, status: status };
    }

    saveProductState();
    syncCart();
    emit("products");
    return getProduct(id);
  }

  function localDeleteProduct(id) {
    if (findBase(id) && !extraById[id]) {
      /* cards.js 상품은 숨김 처리 (파일은 그대로 둡니다) */
      productState[id] = { stock: 0, status: "soldout", deleted: true };
    } else {
      extraProducts = extraProducts.filter(function (r) { return r.id !== id; });
      delete extraById[id];
      delete productState[id];
    }
    saveProductState();
    syncCart();
    emit("products");
    return true;
  }

  function rpcMissing(err) {
    var msg = String((err && err.message) || "");
    var code = String((err && err.code) || "");
    return code === "PGRST202" || /could not find the function|schema cache/i.test(msg);
  }

  function upgradeNeeded() {
    var e = new Error(
      "새 기능(적립금·상품 추가·사진·회원 주문)은 DB 업그레이드가 필요합니다. " +
      "Supabase SQL Editor 에서 supabase-upgrade-v3.sql 을 한 번 실행해 주세요."
    );
    e.code = "NEED_UPGRADE";
    return e;
  }

  /* 오리파: 재고(products.stock)는 번호판(oripa_tickets)의 남은 좌석 수가 정답입니다.
     상품 저장 RPC 는 넘겨받은 재고를 그대로 쓰기 때문에, 관리자 화면의 낡은 [재고] 값이나
     저장하는 사이 들어온 주문 때문에 번호판과 1구 이상 어긋날 수 있습니다.
     저장이 끝나면 실제 번호판을 읽어 보고, 다를 때만 기존 sync RPC 로 재고를 다시 맞춥니다.
     (저장된 총 구수와 번호판 범위가 같을 때만 부르므로 팔린 번호·입금대기 번호는 건드리지 않습니다) */
  function reconcileOripaStock(pid) {
    var id = String(pid || "");
    if (mode !== "db" || !id) return Promise.resolve(false);
    var prev = dbRowById[id];
    if (!prev || prev.type !== "oripa") return Promise.resolve(false);
    var total = Math.max(0, Math.floor(Number(prev.total_slots) || 0));
    if (total < 1 || total > 500) return Promise.resolve(false);
    var start = Math.max(1, Math.floor(Number(prev.oripa_start_no) || 1));

    return getOripaBoard(id).then(function (board) {
      if (!board || board.ready === false) return false;
      /* 번호판 범위가 저장된 총 구수와 다르면(예전 데이터) 손대지 않습니다. */
      if (Math.floor(Number(board.total_slots) || 0) !== total) return false;
      var avail = Math.max(0, Math.floor(Number(board.available) || 0));
      var p = getProduct(id);
      if (p && Math.floor(Number(p.stock) || 0) === avail) return false;
      return rpc("sync_oripa_tickets", { p_product_id: id, p_total_slots: total, p_start_no: start })
        .then(function () { return fetchDbProducts(); })
        .then(function () {
          emit("products");
          return true;
        });
    }).catch(function (err) {
      if (window.console && console.warn) {
        console.warn("[ALL PO ONE] 오리파 재고를 번호판과 맞추지 못했습니다:", err);
      }
      return false;
    });
  }

  /* 대표 사진 편집 메타 저장 — 관리자 RPC(admin_set_product_photo_edit).
     p_photo_edit 가 null 이면 칸을 비웁니다. */
  function setProductPhotoEdit(pid, meta) {
    var id = String(pid == null ? "" : pid).trim();
    if (!id) return Promise.reject(new Error("상품 ID가 없습니다."));
    var clean = meta == null ? null : cleanPhotoEditMeta(meta);

    if (mode !== "db") {
      var base = findBase(id);
      if (base && !extraById[id]) {
        if (!productState[id]) productState[id] = {};
        productState[id].photo_edit = clean;
      } else {
        var row = extraById[id];
        if (row) row.photo_edit = clean;
      }
      saveProductState();
      emit("products");
      return Promise.resolve({ id: id, photo_edit: clean });
    }

    return rpc("admin_set_product_photo_edit", {
      p_product_id: id,
      p_photo_edit: clean,
      p_pin: null,
    });
  }

  /* 상품 저장: 새 상품(id 없음)도, 기존 상품 수정도 같은 함수로 처리합니다. */
  function saveProduct(data) {
    var id = data.id ? String(data.id) : "";

    if (mode !== "db") {
      try {
        return Promise.resolve(localSaveProduct(data));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    var prev = id ? dbRowById[id] : null;
    var payload = {
      p_id: id || null,
      p_name: String(data.name || "").trim(),
      p_type: data.type || (prev && prev.type) || "box",
      p_game: data.game || (prev && prev.game) || "pokemon",
      p_edition: data.edition === undefined
        ? ((prev && prev.edition) || null)
        : (String(data.edition || "").trim() || null),
      p_price: clampInt(data.price, 0, 100000000),
      p_stock: clampInt(data.stock, 0, 99999),
      p_subtitle: data.subtitle == null ? (prev ? prev.subtitle : null) : String(data.subtitle).trim(),
      p_image_url: data.image_url == null ? (prev ? prev.image_url : null) : String(data.image_url).trim(),
      p_pin: null,
    };

    /* 적립금 칸(earn_points)·적립률 칸(point_rate)·숨김 칸(is_hidden)이 실제로 있는 DB에서만 보냅니다.
       업그레이드 전 DB에서는 예전 그대로 상품 저장이 됩니다. */
    var hasEarn = dbHas("earn");
    var hasRate = dbHas("rate");
    var hasHidden = dbHas("hidden");

    if (hasEarn) {
      payload.p_earn_points = data.earn_points === undefined
        ? (prev ? prev.earn_points !== false : true)
        : !!data.earn_points;
    }

    if (hasRate) {
      var rawRate = data.point_rate === undefined
        ? (prev ? prev.point_rate : null)
        : data.point_rate;
      var rate = (rawRate == null || rawRate === "") ? null : Number(rawRate);
      if (rate != null && (!isFinite(rate) || rate < 0 || rate > 50)) {
        var bad = new Error("상품 적립률은 0 ~ 50 사이로 입력해 주세요.");
        bad.code = "BAD_INPUT";
        return Promise.reject(bad);
      }
      payload.p_point_rate = rate == null ? null : Math.round(rate * 100) / 100;
    }

    if (hasHidden) {
      payload.p_is_hidden = data.is_hidden === undefined
        ? (prev ? prev.is_hidden === true : false)
        : !!data.is_hidden;
    }

    /* 오리파 꽝 적립금 칸이 실제로 있는 DB에서만 보냅니다(패치 전이면 예전처럼 저장). */
    var hasMiss = missRewardReady();
    if (hasMiss && data.oripa_miss_reward_enabled !== undefined) {
      payload.p_oripa_miss_reward_enabled = !!data.oripa_miss_reward_enabled;
    }
    if (hasMiss && data.oripa_miss_reward_amount !== undefined) {
      var missAmt = Math.floor(Number(data.oripa_miss_reward_amount) || 0);
      if (missAmt < 0 || missAmt > 1000000) {
        var badMiss = new Error("구당 꽝 적립금은 0 ~ 1,000,000P 사이로 입력해 주세요.");
        badMiss.code = "BAD_INPUT";
        return Promise.reject(badMiss);
      }
      payload.p_oripa_miss_reward_amount = missAmt;
    }

    /* 오리파 시작 번호 — 시작 번호를 보내면 그 값으로 번호판을 만들라는 뜻입니다.
       (이 칸이 없는 예전 DB에서는 p_oripa_start_no 를 모를 수 있어 보내지 않습니다) */
    if (data.oripa_start_no !== undefined) {
      var startNo = Math.floor(Number(data.oripa_start_no) || 1);
      if (!isFinite(startNo) || startNo < 1 || startNo > 99999) {
        var badStart = new Error("시작 번호는 1 ~ 99,999 사이로 입력해 주세요.");
        badStart.code = "BAD_INPUT";
        return Promise.reject(badStart);
      }
      payload.p_oripa_start_no = startNo;
    }

    /* 오리파 당첨 구수 — 보내면 저장, 비워 보내면 기존 값을 그대로 둡니다. */
    if (data.oripa_win_slots !== undefined) {
      var winSlots = Math.floor(Number(data.oripa_win_slots));
      if (!isFinite(winSlots) || winSlots < 0 || winSlots > 500) {
        var badWin = new Error("당첨 구수는 0 ~ 500 사이로 입력해 주세요.");
        badWin.code = "BAD_INPUT";
        return Promise.reject(badWin);
      }
      payload.p_oripa_win_slots = winSlots;
    }

    function done(res) {
      var row = res || {};
      var pid = row.id || id;
      /* 상세 설명(블록)은 같은 products 표의 description 칸에 별도 RPC로 저장합니다. */
      var descJob = (data.description !== undefined && pid)
        ? setProductDescription(pid, String(data.description || ""))
        : Promise.resolve(null);
      /* 대표 사진 편집 메타(X·SOLD OUT 도장 재편집용)도 별도 RPC로 저장합니다.
         패치 전 DB(RPC 없음)에서는 상품 저장을 막지 않도록 조용히 건너뜁니다. */
      var photoJob = (data.photo_edit !== undefined && pid)
        ? setProductPhotoEdit(pid, data.photo_edit).catch(function (err) {
            if (window.console && console.warn) {
              console.warn("[ALL PO ONE] 대표 사진 편집 메타를 저장하지 못했습니다:", err);
            }
            return null;
          })
        : Promise.resolve(null);
      return Promise.all([descJob, photoJob]).then(function () {
        return fetchDbProducts().then(function () {
          emit("products");
          /* 오리파는 저장된 재고가 번호판 남은 좌석 수와 같은지 확인하고, 다르면 다시 맞춥니다. */
          return reconcileOripaStock(pid).then(function () {
            return getProduct(pid);
          });
        });
      });
    }

    /* 이름·가격·재고만 바뀌었으면 좁은 RPC(admin_update_product)를 씁니다. */
    var onlyBasic = data.description === undefined &&
      prev &&
      payload.p_type === prev.type && payload.p_game === prev.game &&
      (payload.p_edition || "") === (prev.edition || "") &&
      payload.p_subtitle === prev.subtitle && payload.p_image_url === prev.image_url &&
      (!hasEarn || payload.p_earn_points === (prev.earn_points !== false)) &&
      (!hasRate || payload.p_point_rate === (prev.point_rate == null ? null : Number(prev.point_rate))) &&
      (!hasHidden || payload.p_is_hidden === (prev.is_hidden === true)) &&
      (!hasMiss || payload.p_oripa_miss_reward_enabled === undefined || payload.p_oripa_miss_reward_enabled === (prev.oripa_miss_reward_enabled !== false)) &&
      (!hasMiss || payload.p_oripa_miss_reward_amount === undefined || payload.p_oripa_miss_reward_amount === (prev.oripa_miss_reward_amount == null ? 1000 : Number(prev.oripa_miss_reward_amount))) &&
      (payload.p_oripa_start_no === undefined || payload.p_oripa_start_no === (prev.oripa_start_no || 1)) &&
      (payload.p_oripa_win_slots === undefined || payload.p_oripa_win_slots === (prev.oripa_win_slots == null ? 1 : Number(prev.oripa_win_slots)));

    if (onlyBasic) {
      return rpc("admin_update_product", {
        p_product_id: id,
        p_name: payload.p_name,
        p_price: payload.p_price,
        p_stock: payload.p_stock,
        p_pin: null,
      }).then(done).catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
    }

    return rpc("admin_upsert_product", payload)
      .then(done)
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  function deleteProduct(id) {
    if (mode !== "db") {
      return Promise.resolve(localDeleteProduct(id));
    }
    return rpc("admin_delete_product", { p_id: id, p_pin: null })
      .then(function () {
        return fetchDbProducts();
      })
      .then(function () {
        syncCart();
        emit("products");
        return true;
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  function setStock(id, stock) {
    return saveProduct({ id: id, name: (getProduct(id) || {}).name, price: (getProduct(id) || {}).price, stock: stock });
  }

  /* [숨김]·[숨김 해제] 전용 — 폼 입력 없이 이 상품의 공개 여부만 바꿉니다.
     DB의 admin_upsert_product 는 상품명·가격·재고가 비면 저장을 거부하므로,
     지금 값을 모두 그대로 채우고 is_hidden 만 원하는 값으로 바꿔 보냅니다. */
  function setProductHidden(id, hidden) {
    var pid = String(id || "");
    var p = getProduct(pid);
    if (!p) return Promise.reject(new Error("상품을 찾을 수 없습니다."));
    return saveProduct({
      id: pid,
      name: p.name,
      type: p.type,
      game: p.game,
      edition: p.edition || "",
      price: p.price,
      stock: p.stock,
      subtitle: p.subtitle || "",
      image_url: p.imageUrl || "",
      earn_points: p.earnPoints !== false,
      point_rate: p.pointRate == null ? null : p.pointRate,
      oripa_miss_reward_enabled: p.missRewardEnabled !== false,
      oripa_miss_reward_amount: p.missRewardAmount == null ? 1000 : p.missRewardAmount,
      is_hidden: hidden === true,
    });
  }

  /* [▲]·[▼] 상품 순서 저장 — 받은 순서대로 products.sort_order 를 다시 매깁니다.
     · DB 모드: admin_reorder_products RPC (10, 20, 30 …)
     · 테스트 모드: 저장할 DB가 없으므로 아무것도 바꾸지 않고 성공만 돌려줍니다. */
  function reorderProducts(ids) {
    var list = (Array.isArray(ids) ? ids : []).map(function (v) {
      return String(v == null ? "" : v).trim();
    }).filter(function (v) { return v; });

    if (!list.length) return Promise.reject(new Error("순서를 바꿀 상품이 없습니다."));
    if (mode !== "db") return Promise.resolve({ ok: false, demo: true, count: 0 });

    return rpc("admin_reorder_products", { p_ids: list, p_pin: null })
      .then(function () {
        return fetchDbProducts();
      })
      .then(function () {
        emit("products");
        return true;
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* ── 관리자: 주문 삭제 (취소 · 배송완료 주문만) ─────────── */
  function deleteOrder(orderNo) {
    var no = String(orderNo == null ? "" : orderNo).trim();
    if (!no) return Promise.reject(new Error("주문번호가 없습니다."));

    if (mode !== "db") {
      var list = readOrders();
      var kept = list.filter(function (o) { return o.order_no !== no; });
      if (kept.length === list.length) {
        var e0 = new Error("주문을 찾을 수 없습니다.");
        e0.code = "NOT_FOUND";
        return Promise.reject(e0);
      }
      saveOrders(kept);
      return Promise.resolve({ action: "deleted", order_no: no });
    }

    /* p_pin 은 null — 서버가 JWT(app_metadata.role = 'admin')로 관리자를 확인합니다.
       취소 주문은 삭제, 배송완료 주문은 admin_hidden = true 로 목록에서만 숨깁니다. */
    return rpc("admin_delete_order", { p_order_no: no, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        emit("orders");
        return raw || { action: "deleted", order_no: no };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e1 = new Error(
            "주문 정리(삭제·숨기기)는 DB 패치가 필요합니다. " +
            "Supabase SQL Editor 에서 supabase-patch-delete-order.sql 을 한 번 실행해 주세요."
          );
          e1.code = "NEED_UPGRADE";
          throw e1;
        }
        if (err && err.code === "22023") throw err;
        throw err;
      });
  }

  /* ── 관리자: 주문 숨김 / 다시 보이기 (취소 · 배송완료 주문만) ── */
  function setOrderHidden(orderNo, hidden) {
    var no = String(orderNo == null ? "" : orderNo).trim();
    if (!no) return Promise.reject(new Error("주문번호가 없습니다."));

    if (mode !== "db") {
      var list = readOrders();
      var touched = null;
      list.forEach(function (o) {
        if (o.order_no === no) {
          o.admin_hidden = hidden === true;
          touched = o;
        }
      });
      if (!touched) {
        var e0 = new Error("주문을 찾을 수 없습니다.");
        e0.code = "NOT_FOUND";
        return Promise.reject(e0);
      }
      saveOrders(list);
      return Promise.resolve({ order_no: no, admin_hidden: hidden === true });
    }

    /* p_pin 은 null — 서버가 JWT(app_metadata.role = 'admin')로 관리자를 확인합니다. */
    return rpc("admin_set_order_hidden", { p_order_no: no, p_hidden: hidden === true, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        emit("orders");
        return raw || { order_no: no, admin_hidden: hidden === true };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e1 = new Error(
            "주문 숨기기는 DB 패치가 필요합니다. " +
            "Supabase SQL Editor 에서 supabase-patch-hide-orders.sql 을 한 번 실행해 주세요."
          );
          e1.code = "NEED_UPGRADE";
          throw e1;
        }
        throw err;
      });
  }

  /* ── 관리자: 상품 상세 설명(글·사진 블록) 저장 ────────── */
  function setProductDescription(pid, description) {
    var id = String(pid == null ? "" : pid).trim();
    if (!id) return Promise.reject(new Error("상품 ID가 없습니다."));

    if (mode !== "db") {
      var row = extraById[id];
      if (row) {
        row.description = String(description || "");
        saveProductState();
        emit("products");
      }
      return Promise.resolve({ id: id });
    }

    return rpc("admin_set_product_description", {
      p_product_id: id,
      p_description: String(description || ""),
      p_pin: null,
    }).then(function () {
      return { id: id };
    }).catch(function (err) {
      if (rpcMissing(err)) {
        var e1 = new Error(
          "상세 설명(블록) 저장은 DB 패치가 필요합니다. " +
          "Supabase SQL Editor 에서 supabase-patch-hide-orders.sql 을 한 번 실행해 주세요."
        );
        e1.code = "NEED_UPGRADE";
        throw e1;
      }
      throw err;
    });
  }

  /* ── 관리자: 사진 올리기 (Supabase Storage) ──────────── */
  function readAsDataURL(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || "")); };
      reader.onerror = function () { reject(new Error("사진을 읽지 못했습니다.")); };
      reader.readAsDataURL(file);
    });
  }

  function shrinkImage(file, maxSide, quality, wantDataUrl) {
    return Promise.resolve()
      .then(function () {
        return new Promise(function (resolve, reject) {
          var img = new Image();
          var url = URL.createObjectURL(file);
          img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
          img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("사진을 읽지 못했습니다.")); };
          img.src = url;
        });
      })
      .then(function (img) {
        var w = img.naturalWidth || img.width;
        var h = img.naturalHeight || img.height;
        var scale = Math.min(1, maxSide / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));

        var canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);

        if (wantDataUrl) {
          return { dataUrl: canvas.toDataURL("image/jpeg", quality), width: cw, height: ch };
        }
        return new Promise(function (resolve) {
          canvas.toBlob(
            function (blob) {
              resolve({ blob: blob, width: cw, height: ch });
            },
            "image/jpeg",
            quality
          );
        });
      });
  }

  /* 파일 → { url, via: "storage" | "dataurl", warning }
     Storage 버킷이 없거나 업로드가 거부되면 작은 사진(data URL)으로 대신 저장합니다. */
  function uploadProductImage(file, idHint, opts) {
    /* opts.maxSide · opts.quality — 대표 사진 편집본처럼 큰 원본을 살릴 때만 넘깁니다(기본 1200px · 0.82). */
    var maxSide = Math.max(200, Math.min(4000, Math.floor(Number(opts && opts.maxSide) || 1200)));
    var quality = Math.min(0.95, Math.max(0.5, Number(opts && opts.quality) || 0.82));
    if (!file) return Promise.reject(new Error("사진 파일을 선택해 주세요."));
    if (!/^image\//.test(String(file.type || ""))) {
      return Promise.reject(new Error("사진 파일(jpg·png·webp)만 올릴 수 있습니다."));
    }

    function fallback(err) {
      return shrinkImage(file, 640, 0.72, true).then(function (small) {
        return {
          url: small.dataUrl,
          via: "dataurl",
          warning:
            "사진 저장소(Storage)에 올리지 못해 작은 사진으로 저장합니다. " +
            "supabase-upgrade-v2.sql 을 실행하면 원본 화질로 올릴 수 있습니다." +
            " (" + ((err && err.message) || "업로드 실패") + ")",
        };
      });
    }

    if (mode !== "db") {
      return shrinkImage(file, 640, 0.72, true).then(function (small) {
        return {
          url: small.dataUrl,
          via: "dataurl",
          warning: "테스트 모드에서는 사진이 이 브라우저에만 저장됩니다.",
        };
      });
    }

    /* opts.suffix — 대표 사진 편집의 깨끗한 원본(base)처럼 같은 시각에 함께 올릴 때 파일 이름을 가릅니다. */
    var suffix = (opts && opts.suffix) ? "-" + String(opts.suffix).replace(/[^a-z0-9_-]/gi, "") : "";
    var path = "products/" + String(idHint || "new") + suffix + "-" + Date.now() + ".jpg";

    return shrinkImage(file, maxSide, quality, false)
      .then(function (out) {
        if (!out.blob) throw new Error("사진을 변환하지 못했습니다.");
        return connectDb().then(function (c) {
          return c.storage
            .from(IMAGE_BUCKET)
            .upload(path, out.blob, { contentType: "image/jpeg", upsert: true, cacheControl: "31536000" })
            .then(function (res) {
              if (res.error) throw new Error(res.error.message || "사진 업로드에 실패했습니다.");
              var pub = c.storage.from(IMAGE_BUCKET).getPublicUrl(path);
              var url = pub && pub.data ? pub.data.publicUrl : "";
              if (!url) throw new Error("사진 주소를 얻지 못했습니다.");
              return { url: url, via: "storage", warning: "" };
            });
        });
      })
      .catch(fallback);
  }

  /* ============================================================
     오리파 번호판 (시작 번호~끝 번호) — 번호 조회 · 총 구수 동기화 · 라인업
     ------------------------------------------------------------
     · DB 모드: get_oripa_board / sync_oripa_tickets / admin_save_oripa_lineup RPC
     · 테스트 모드: 이 브라우저 주문 기록으로 번호 상태를 만듭니다.
     · 패치 SQL 전 DB: ready=false → 화면은 기존 수량 스테퍼로 대체됩니다.
     ============================================================ */
  function localSeatTotal(id) {
    var p = getProduct(id);
    if (!p) return 0;
    var local = productState[id] || {};
    var t = Math.floor(Number(local.total_slots) || 0);
    if (t > 0) return t;
    return Math.max(0, Math.floor(Number(p.totalUnits) || 0));
  }

  /* 테스트 모드: 주문 기록으로 번호 상태(입금대기=held, 입금완료·배송=sold)와 힛 번호를 만듭니다. */
  function localSeatMarks(id) {
    var marks = {};
    var hits = {};
    var total = localSeatTotal(id);
    var now = Date.now();
    readOrders().forEach(function (o) {
      if (o.status === "cancelled") return;
      if (o.status === "pending_payment" && expiresAtOf(o) <= now) return;
      (o.items || []).forEach(function (it) {
        if (it.product_id !== id) return;
        var seats = seatList(it.seat_numbers || it.seats);
        if (!seats) return;
        var st = o.status === "pending_payment" ? "held" : "sold";
        seats.forEach(function (n) { marks[n] = st; });
      });
      normalizeHitSeats(o.hit_seats).forEach(function (h) {
        if (h.product_id && h.product_id !== id) return;
        if (marks[h.seat_no] === "held") return;
        hits[h.seat_no] = true;
      });
    });
    return { total: total, marks: marks, hits: hits, ready: total > 0 };
  }

  function localLineup(id) {
    var local = productState[id] || {};
    if (Array.isArray(local.lineup) && local.lineup.length) return local.lineup;
    var base = findBase(id) || extraById[id] || null;
    return (base && base.prizes) || [];
  }

  function localSeatStart(id) {
    var p = getProduct(id);
    var local = productState[id] || {};
    if (local.start_no != null) return Math.max(1, Math.floor(Number(local.start_no) || 1));
    if (p && p.startNo) return Math.max(1, Math.floor(Number(p.startNo) || 1));
    return 1;
  }

  function localBoard(id) {
    var info = localSeatMarks(id);
    var start = localSeatStart(id);
    var seats = [];
    for (var i = 0; i < info.total; i++) {
      var n = start + i;
      seats.push({ n: n, s: info.marks[n] || "available", h: info.hits[n] === true });
    }
    return {
      product_id: id,
      total_slots: info.total,
      start_no: start,
      end_no: info.total > 0 ? start + info.total - 1 : 0,
      seats: seats,
      lineup: localLineup(id),
      ready: info.total > 0,
    };
  }

  /* 번호판 상태 (손님·사장님 공용) */
  function getOripaBoard(id) {
    var pid = String(id || "");
    if (!pid) return Promise.resolve({ ready: false, total_slots: 0, seats: [], lineup: [] });
    if (mode !== "db") return Promise.resolve(localBoard(pid));
    return rpc("get_oripa_board", { p_product_id: pid })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        if (!raw) return { product_id: pid, ready: false, total_slots: 0, seats: [], lineup: [] };
        return {
          product_id: pid,
          total_slots: Number(raw.total_slots) || 0,
          start_no: Math.max(1, Math.floor(Number(raw.start_no) || 1)),
          end_no: Math.max(0, Math.floor(Number(raw.end_no) || 0)),
          seats: (raw.seats || []).map(function (x) {
            return { n: Number(x.n), s: String(x.s || "available"), h: x.h === true };
          }),
          lineup: raw.lineup || [],
          available: Number(raw.available) || 0,
          held: Number(raw.held) || 0,
          sold: Number(raw.sold) || 0,
          bonus: raw.bonus || null,
          ready: (Number(raw.total_slots) || 0) > 0,
        };
      })
      .catch(function (err) {
        if (window.console && console.warn) {
          console.warn("[ALL PO ONE] 번호판을 불러오지 못했습니다(패치 전 DB일 수 있습니다):", err);
        }
        return { product_id: pid, ready: false, total_slots: 0, seats: [], lineup: [] };
      });
  }

  function seatPatchNeeded() {
    var e = new Error(
      "오리파 번호판은 DB 패치가 필요합니다. Supabase SQL Editor 에서 " +
      "supabase-patch-oripa-seats.sql 과 supabase-patch-oripa-seats-2.sql 을 한 번 실행해 주세요."
    );
    e.code = "NEED_UPGRADE";
    return e;
  }

  /* 사장님: 총 구수·시작 번호 저장 → 시작~끝 번호 생성·동기화 (이미 팔린·입금대기 번호는 유지) */
  function syncOripaSeats(id, total, startNo) {
    var pid = String(id || "");
    var want = clampInt(total, 0, 500);
    var start = Math.max(1, Math.floor(Number(startNo) || 1));
    var end = want > 0 ? start + want - 1 : 0;

    if (mode !== "db") {
      var info = localSeatMarks(pid);
      var taken = Object.keys(info.marks).length;
      var st = productState[pid] || {};
      var next = { stock: Math.max(0, want - taken), total_slots: want, start_no: start };
      if (st.status) next.status = st.status;
      if (st.deleted) next.deleted = st.deleted;
      productState[pid] = next;
      /* 상품 저장(localSaveProduct)이 줄을 다시 만들 때도 총 구수·시작 번호가 남도록 */
      if (extraById[pid]) {
        extraById[pid].total_slots = want;
        extraById[pid].oripa_start_no = start;
      }
      saveProductState();
      emit("products");
      return Promise.resolve({ total_slots: want, start_no: start, end_no: end, available: next.stock, seats: end });
    }

    function done(data) {
      var raw = Array.isArray(data) ? data[0] : data;
      return fetchDbProducts().then(function () {
        emit("products");
        return raw || { total_slots: want, start_no: start, end_no: end };
      });
    }

    return rpc("sync_oripa_tickets", { p_product_id: pid, p_total_slots: want, p_start_no: start })
      .then(done)
      .catch(function (err) {
        if (rpcMissing(err)) {
          /* 시작 번호 칸이 아직 없는 DB — 예전 2칸 함수로 1번부터 만듭니다. */
          return rpc("sync_oripa_tickets", { p_product_id: pid, p_total_slots: want })
            .then(done)
            .catch(function (err2) {
              if (rpcMissing(err2)) throw seatPatchNeeded();
              throw err2;
            });
        }
        throw err;
      });
  }

  /* 사장님: [새 회차 초기화] — 주문·매출 기록은 그대로 두고 번호판·재고만 1번부터 새로 시작 */
  function resetOripaRound(id) {
    var pid = String(id || "");
    if (!pid) return Promise.reject(new Error("상품을 지정해 주세요."));

    if (mode !== "db") {
      var total0 = localSeatTotal(pid);
      var start0 = localSeatStart(pid);
      var st0 = productState[pid] || {};
      st0.stock = total0;
      st0.total_slots = total0;
      st0.start_no = start0;
      productState[pid] = st0;
      if (extraById[pid]) {
        extraById[pid].total_slots = total0;
        extraById[pid].oripa_start_no = start0;
      }
      saveProductState();
      emit("products");
      return Promise.resolve({ product_id: pid, total_slots: total0, start_no: start0, stock: total0 });
    }

    return rpc("admin_reset_oripa_round", { p_product_id: pid })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return fetchDbProducts().then(function () {
          emit("products");
          return raw || { product_id: pid };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          throw new Error("새 회차 초기화는 DB 패치(supabase-patch-oripa-round-reset.sql)가 필요합니다.");
        }
        throw err;
      });
  }

  /* 사장님: [상품 관리] 오리파 카드의 '이번 회차 결제금액'
     · 이번 회차 = 마지막 [새 회차 초기화](products.oripa_round_reset_at) 이후 만들어진 주문.
     · 세는 상태 = paid(입금완료)·opened(개봉완료)·preparing(배송준비중)·shipped(배송완료).
     · 한 주문에 여러 상품이 섞였으면 line_total 비율로 그 상품 몫만 셉니다(서버 계산).
     · id 를 비우면 오리파 상품 전체를 요청 1번으로 받습니다.
     · 예전 DB(패치 전)면 null — 화면은 금액 줄을 숨깁니다. */
  function oripaRoundStats(id) {
    var pid = id == null || id === "" ? null : String(id);
    if (mode !== "db") return Promise.resolve(null);
    return rpc("admin_oripa_round_stats", { p_product_id: pid })
      .then(function (data) {
        /* 이 함수는 jsonb 배열 하나를 돌려줍니다 — Supabase 가 배열을 한 번 더 감싸 오는 경우도 풀어 줍니다. */
        var raw = data;
        if (Array.isArray(raw) && raw.length === 1 && Array.isArray(raw[0])) raw = raw[0];
        if (raw == null) return [];
        if (Array.isArray(raw)) return raw;
        return [raw];
      })
      .catch(function (err) {
        if (rpcMissing(err)) return null;
        throw err;
      });
  }

  /* 사장님: 팔린 번호 하나 복구 — 번호판에 다시 판매 가능으로 열고 재고를 +1 합니다. */
  function restoreOripaSeat(id, seatNo) {
    var pid = String(id || "");
    var seat = Math.floor(Number(seatNo) || 0);
    if (!pid || seat < 1) return Promise.reject(new Error("복구할 번호를 확인해 주세요."));

    if (mode !== "db") {
      var total0 = localSeatTotal(pid);
      var st0 = productState[pid] || {};
      var stock0 = Math.max(0, Math.floor(Number(st0.stock) || 0));
      st0.stock = Math.min(total0, stock0 + 1);
      st0.total_slots = total0;
      productState[pid] = st0;
      saveProductState();
      emit("products");
      return Promise.resolve({ product_id: pid, seat_no: seat, status: "available", stock: st0.stock });
    }

    return rpc("admin_restore_oripa_seat", { p_product_id: pid, p_seat_no: seat })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return fetchDbProducts().then(function () {
          emit("products");
          return raw || { product_id: pid, seat_no: seat, status: "available" };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          throw new Error("팔린 번호 복구는 DB 패치(supabase-patch-oripa-round-reset.sql)가 필요합니다.");
        }
        throw err;
      });
  }

  /* ── 오리파 선착순 적립금 이벤트 (oripa_bonus_programs) ────────
     · 지금 설정(총 구수·구당 P·지급 구수·ON/OFF)을 그대로 읽어 사장님 화면에 보여 줍니다.
       (손님·오버레이가 쓰는 get_oripa_board().bonus 는 지급 구수를 총 구수까지만 자르므로
        10/10 처럼 꽉 찬 상태도 정확히 보이게 표를 직접 읽습니다. 표는 select 공개입니다.)
     · 표가 없거나(패치 전 DB) 읽지 못하면 null — 화면은 '설정 없음'으로 봅니다. */
  function oripaBonusProgram(id) {
    var pid = String(id || "");
    if (!pid || mode !== "db") return Promise.resolve(null);
    return connectDb()
      .then(function (c) {
        return c.from("oripa_bonus_programs")
          .select("product_id,total_slots,points_per_slot,awarded_slots,is_active,started_at")
          .eq("product_id", pid);
      })
      .then(function (res) {
        if (!res || res.error || !Array.isArray(res.data) || !res.data.length) return null;
        var r = res.data[0];
        return {
          product_id: String(r.product_id),
          total_slots: Math.max(0, Math.floor(Number(r.total_slots) || 0)),
          points_per_slot: Math.max(0, Math.floor(Number(r.points_per_slot) || 0)),
          awarded_slots: Math.max(0, Math.floor(Number(r.awarded_slots) || 0)),
          is_active: r.is_active !== false,
          started_at: r.started_at || null,
        };
      })
      .catch(function () { return null; });
  }

  /* 사장님: 선착순 적립금 이벤트 저장 — 총 구수·구당 P·ON/OFF.
     reset=true 면 지급 구수를 0으로 되돌려 새 라운드를 시작합니다(지급한 적립금 기록은 그대로). */
  function saveOripaBonus(id, opts) {
    var pid = String(id || "");
    var o = opts || {};
    if (!pid) return Promise.reject(new Error("상품을 확인하지 못했습니다."));

    if (mode !== "db") {
      return Promise.resolve({ product_id: pid, total_slots: o.totalSlots, points_per_slot: o.pointsPerSlot, awarded_slots: 0, is_active: !!o.isActive, reset: !!o.reset });
    }

    return rpc("admin_save_oripa_bonus", {
      p_product_id: pid,
      p_total_slots: Math.max(1, Math.floor(Number(o.totalSlots) || 10)),
      p_points_per_slot: Math.max(0, Math.floor(Number(o.pointsPerSlot) || 0)),
      p_is_active: o.isActive !== false,
      p_reset: !!o.reset,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return raw || { product_id: pid };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          throw new Error("선착순 적립금 설정은 DB 패치(supabase-patch-admin-oripa-bonus.sql)가 필요합니다.");
        }
        throw err;
      });
  }

  /* 오리파 현황판 '상위 힛 3' — 최대 3개 [{ name, username }] 로 다듬습니다. */
  function normalizeTopHits(raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    for (var i = 0; i < raw.length && out.length < 3; i++) {
      var x = raw[i];
      if (!x || typeof x !== "object") continue;
      out.push({
        name: String(x.name == null ? "" : x.name).trim().slice(0, 60),
        username: String(x.username == null ? "" : x.username).trim().slice(0, 40),
      });
    }
    return out;
  }

  function normalizeHitRewardItems(raw, fallbackNth, fallbackAmt) {
    var list = [];
    if (Array.isArray(raw)) {
      for (var i = 0; i < raw.length; i++) {
        var x = raw[i];
        if (!x || typeof x !== "object") continue;
        var n = Math.max(1, Math.floor(Number(x.nth) || 1));
        var a = Math.max(0, Math.floor(Number(x.amount) || 0));
        list.push({ nth: n, amount: a });
      }
    }
    if (!list.length) {
      list.push({
        nth: Math.max(1, Math.floor(Number(fallbackNth) || 3)),
        amount: fallbackAmt == null ? 10000 : Math.max(0, Math.floor(Number(fallbackAmt) || 0)),
      });
    }
    return list;
  }

  /* 저장한 N번째 힛 적립금 설정을 메모리 캐시(products)에도 바로 반영합니다.
     · [저장]은 상품(admin_upsert_product) → 힛 적립금(admin_save_oripa_hit_reward) 순서라,
       상품 저장 뒤에 읽어 둔 DB 행에는 아직 '수정 전' 값이 들어 있습니다.
       그대로 두면 이어지는 renderProducts() 가 옛 값으로 다시 그려, 토글이 저장할 때마다
       되돌아가는 것처럼 보입니다. (값은 DB에 정상 저장되지만 화면만 어긋납니다) */
  function applyHitRewardCache(pid, v) {
    var nth = Math.max(1, Math.floor(Number(v && v.nth) || 1));
    var amount = Math.max(0, Math.floor(Number(v && v.amount) || 0));
    var items = normalizeHitRewardItems(v && v.items, nth, amount);
    var text = typeof (v && v.text) === "string" ? v.text : "";
    var enabled = !!(v && v.enabled);
    var touched = false;

    function patch(row) {
      if (!row) return;
      row.oripa_hit_reward_enabled = enabled;
      row.oripa_hit_reward_nth = nth;
      row.oripa_hit_reward_amount = amount;
      row.oripa_hit_reward_text = text;
      row.oripa_hit_reward_items = items;
      touched = true;
    }

    patch(dbRowById[pid]);
    for (var i = 0; i < dbRows.length; i++) {
      if (dbRows[i] && dbRows[i].id === pid) patch(dbRows[i]);
    }
    return touched;
  }

  function saveOripaHitReward(id, opts) {
    var pid = String(id || "");
    var o = opts || {};
    if (!pid) return Promise.reject(new Error("상품을 확인하지 못했습니다."));
    var items = normalizeHitRewardItems(o.items, o.nth, o.amount);
    var first = items[0] || { nth: 3, amount: 10000 };
    var sent = {
      enabled: !!o.enabled,
      nth: first.nth,
      amount: first.amount,
      text: String(o.text || ""),
      items: items,
    };

    if (mode !== "db") {
      /* 테스트 모드: 이 브라우저에 저장해 두고, 화면은 저장값을 그대로 따라가게 합니다. */
      var st = productState[pid] || {};
      st.oripa_hit_reward_enabled = sent.enabled;
      st.oripa_hit_reward_nth = sent.nth;
      st.oripa_hit_reward_amount = sent.amount;
      st.oripa_hit_reward_text = sent.text;
      st.oripa_hit_reward_items = sent.items;
      productState[pid] = st;
      saveProductState();
      emit("products");
      return Promise.resolve({
        ok: true,
        product_id: pid,
        enabled: sent.enabled,
        nth: sent.nth,
        amount: sent.amount,
        text: sent.text,
        items: sent.items,
      });
    }

    return rpc("admin_save_oripa_hit_reward", {
      p_product_id: pid,
      p_enabled: sent.enabled,
      p_nth: sent.nth,
      p_amount: sent.amount,
      p_text: sent.text,
      p_pin: null,
      p_items: sent.items,
    }).then(function (data) {
      var raw = Array.isArray(data) ? data[0] : data;
      var res = raw || {};
      /* DB가 돌려준 값이 있으면 그 값(서버가 다듬은 값)을, 없으면 방금 보낸 값을 캐시에 넣습니다. */
      var saved = {
        enabled: res.enabled != null
          ? res.enabled === true
          : (res.oripa_hit_reward_enabled != null ? res.oripa_hit_reward_enabled === true : sent.enabled),
        nth: res.nth != null ? res.nth : (res.oripa_hit_reward_nth != null ? res.oripa_hit_reward_nth : sent.nth),
        amount: res.amount != null ? res.amount : (res.oripa_hit_reward_amount != null ? res.oripa_hit_reward_amount : sent.amount),
        text: typeof res.text === "string" ? res.text
          : (typeof res.oripa_hit_reward_text === "string" ? res.oripa_hit_reward_text : sent.text),
        items: Array.isArray(res.items) ? res.items
          : (Array.isArray(res.oripa_hit_reward_items) ? res.oripa_hit_reward_items : sent.items),
      };
      applyHitRewardCache(pid, saved);
      return raw || {
        ok: true,
        product_id: pid,
        enabled: saved.enabled,
        nth: saved.nth,
        amount: saved.amount,
        text: saved.text,
        items: saved.items,
      };
    });
  }

  /* ── 오리파 현황판 '상위 힛 3' 저장 (관리자 상품관리) ───────────
     items = [{ name, username }] 최대 3개. username 은 사이트 아이디(username)이고
     비어 있으면 오버레이에서 '미출현 · 도전 가능' 으로 표시됩니다. */
  function applyTopHitsCache(pid, items) {
    var list = normalizeTopHits(items);
    var touched = false;
    function patch(row) {
      if (!row) return;
      row.top_hits = list;
      touched = true;
    }
    patch(dbRowById[pid]);
    for (var i = 0; i < dbRows.length; i++) {
      if (dbRows[i] && dbRows[i].id === pid) patch(dbRows[i]);
    }
    return touched;
  }

  function saveOripaTopHits(id, items) {
    var pid = String(id || "");
    if (!pid) return Promise.reject(new Error("상품을 확인하지 못했습니다."));
    var list = normalizeTopHits(items);

    if (mode !== "db") {
      var st = productState[pid] || {};
      st.top_hits = list;
      productState[pid] = st;
      saveProductState();
      emit("products");
      return Promise.resolve({ ok: true, product_id: pid, items: list });
    }

    return rpc("admin_save_oripa_top_hits", {
      p_product_id: pid,
      p_items: list,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var res = raw || {};
        var saved = normalizeTopHits(Array.isArray(res.items) ? res.items : list);
        applyTopHitsCache(pid, saved);
        return { ok: true, product_id: pid, items: saved };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          throw new Error("상위 힛 3 저장은 DB 패치(supabase-patch-oripa-top-hits-20261222.sql)가 필요합니다.");
        }
        throw err;
      });
  }

  /* 사장님: 당첨 라인업 5등급 저장 */
  function saveOripaLineup(id, items) {
    var pid = String(id || "");
    var rows = (items || []).map(function (x) {
      return {
        tier: String(x.tier || ""),
        name: String(x.name == null ? "" : x.name).trim(),
        qty: Math.max(0, Math.floor(Number(x.qty) || 0)),
      };
    }).filter(function (x) { return x.tier && x.name; });

    if (mode !== "db") {
      var st = productState[pid] || {};
      st.lineup = rows;
      productState[pid] = st;
      saveProductState();
      emit("products");
      return Promise.resolve({ lineup: rows });
    }

    return rpc("admin_save_oripa_lineup", { p_product_id: pid, p_items: rows })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return raw || { lineup: rows };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw seatPatchNeeded();
        throw err;
      });
  }

  /* ============================================================
     관리자 인증 — Supabase Auth (이메일 + 비밀번호)
     ------------------------------------------------------------
     · DB 모드: supabase.auth.signInWithPassword / signOut
       로그인한 계정의 app_metadata.role === 'admin' 만 관리자로 인정합니다.
     · 테스트 모드: 화면 잠금만(같은 브라우저 로컬 데이터). PIN 은 쓰지 않습니다.
     ============================================================ */

  var sessionCache = null;      // 현재 로그인 세션 (없으면 null)
  var sessionPromise = null;    // getSession() 결과 캐시

  function needLogin(msg) {
    var e = new Error(msg || "관리자 계정으로 로그인해 주세요.");
    e.code = "NOT_ADMIN";
    return e;
  }

  function rememberSession(session) {
    sessionCache = session || null;
    sessionPromise = Promise.resolve(sessionCache);
    return sessionCache;
  }

  function sessionUser(session) {
    return (session && session.user) || null;
  }

  /* app_metadata 는 서버(대시보드·SQL)만 바꿀 수 있어 위조할 수 없습니다. */
  function isAdminUser(user) {
    var meta = user && user.app_metadata;
    return !!(meta && meta.role === "admin");
  }

  function loadSession() {
    if (mode !== "db") return Promise.resolve(null);
    if (sessionPromise) return sessionPromise;
    sessionPromise = connectDb()
      .then(function (c) { return c.auth.getSession(); })
      .then(function (res) {
        return rememberSession(res && res.data ? res.data.session : null);
      })
      .catch(function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 세션 확인 실패:", err);
        sessionCache = null;
        sessionPromise = null;      // 다음 호출에서 다시 시도
        return null;
      });
    return sessionPromise;
  }

  function currentUser() {
    return sessionUser(sessionCache);
  }

  function isAdminSession() {
    return isAdminUser(currentUser());
  }

  /* 로그인 오류를 화면에 보여줄 한국어 문장으로 바꿉니다.
     accountWord: 손님은 "아이디", 사장님(admin.html)은 "이메일" */
  function authMessage(err, accountWord) {
    var word = accountWord || "아이디";
    var raw = String((err && (err.message || err.msg || err.error_description)) || "");
    var code = String((err && err.code) || "");
    var status = Number(err && err.status) || 0;
    if (/email not confirmed/i.test(raw)) {
      if (word === "아이디") {
        return "아이디 가입 계정은 이메일 인증이 꺼져 있어야 로그인할 수 있습니다. 사장님께 오픈톡으로 문의해 주세요.";
      }
      return "이메일 인증이 완료되지 않은 계정입니다. 받은 메일의 인증 링크를 먼저 눌러 주세요.";
    }
    if (/invalid login credentials|invalid_credentials|invalid_grant/i.test(raw) ||
        code === "invalid_credentials") {
      return word + " 또는 비밀번호가 맞지 않습니다.";
    }
    if (/too many requests|rate limit|over_email_send_rate_limit/i.test(raw) || status === 429) {
      return "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.";
    }
    if (/user not found/i.test(raw)) {
      return "등록되지 않은 " + word + "입니다.";
    }
    if (/already registered|already been registered|user already exists/i.test(raw)) {
      return word === "이메일"
        ? "이미 가입된 이메일입니다. [로그인] 탭에서 로그인해 주세요."
        : "이미 가입된 아이디입니다. [로그인] 탭에서 로그인해 주세요.";
    }
    if (/password should be at least|weak password|password.*too short/i.test(raw)) {
      return "비밀번호가 너무 짧습니다. 6자 이상으로 입력해 주세요.";
    }
    if (/signups? not allowed|signup is disabled|signups are disabled/i.test(raw)) {
      return "지금은 회원가입이 꺼져 있습니다. 사장님께 오픈톡으로 문의해 주세요.";
    }
    if (/invalid email|email address .* invalid|unable to validate email/i.test(raw)) {
      return "이메일 형식을 확인해 주세요.";
    }
    if (/failed to fetch|network/i.test(raw)) {
      return "서버에 연결하지 못했습니다. 네트워크를 확인해 주세요.";
    }
    return raw || "로그인하지 못했습니다.";
  }

  function signIn(email, password) {
    var mail = String(email == null ? "" : email).trim();
    var pw = String(password == null ? "" : password);
    if (!mail) return Promise.reject(new Error("관리자 이메일을 입력해 주세요."));
    if (!pw) return Promise.reject(new Error("비밀번호를 입력해 주세요."));

    if (mode !== "db") {
      demoUnlock();
      return Promise.resolve({ demo: true, user: null, isAdmin: true });
    }

    return connectDb()
      .then(function (c) {
        return c.auth.signInWithPassword({ email: mail, password: pw });
      })
      .then(function (res) {
        if (res && res.error) {
          var e = new Error(authMessage(res.error, "이메일"));
          e.code = res.error.code || res.error.status || "AUTH";
          throw e;
        }
        var session = (res && res.data && res.data.session) || null;
        var user = (res && res.data && res.data.user) || sessionUser(session);
        rememberSession(session);
        return { session: session, user: user, isAdmin: isAdminUser(user) };
      });
  }

  function signOut() {
    if (mode !== "db") {
      lock();
      return Promise.resolve();
    }
    return connectDb()
      .then(function (c) {
        /* scope: "local" — 이 브라우저의 세션만 해제합니다. (다른 기기 로그인은 유지) */
        return c.auth.signOut({ scope: "local" });
      })
      .catch(function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 로그아웃 실패:", err);
      })
      .then(function () {
        rememberSession(null);
        lock();
      });
  }

  /* ============================================================
     손님 회원 — 회원가입 · 로그인 · 내 주문
     ------------------------------------------------------------
     사장님 로그인(signIn)과 같은 Supabase Auth 를 쓰지만,
     손님은 app_metadata.role 이 없어도 됩니다.
     ============================================================ */

  function demoAuthError() {
    var e = new Error(
      "지금은 DB 연동 전 테스트 모드입니다. 회원가입·로그인은 Supabase 연동 후에 쓸 수 있습니다. " +
      "비회원 주문으로 진행해 주세요."
    );
    e.code = "DEMO";
    return e;
  }

  /* ── 아이디 로그인 규칙 ───────────────────────────────────
     손님은 이메일 없이 아이디만 씁니다. 내부적으로
     <아이디>@member.allpoone.local 을 Supabase Auth 이메일로 씁니다.
     입력값에 @ 가 있으면(사장님 관리자 이메일 등) 변환 없이 그대로 씁니다. */
  var MEMBER_DOMAIN = "member.allpoone.local";

  function loginEmail(raw) {
    var v = String(raw == null ? "" : raw).trim();
    if (!v) return "";
    if (v.indexOf("@") >= 0) return v;
    return v.toLowerCase() + "@" + MEMBER_DOMAIN;
  }

  function isMemberEmail(mail) {
    return new RegExp("@" + MEMBER_DOMAIN.replace(/\./g, "\\.") + "$", "i").test(String(mail || ""));
  }

  /* 화면에 보여줄 아이디 — 내부 이메일(@member.allpoone.local)은 숨깁니다. */
  function displayId(user) {
    var u = user || currentUser();
    if (!u) return "";
    var meta = u.user_metadata || {};
    if (meta.username) return String(meta.username);
    var mail = String(u.email || "");
    if (isMemberEmail(mail)) return mail.split("@")[0];
    return "";
  }

  function signInUser(login, password) {
    var raw = String(login == null ? "" : login).trim();
    var mail = loginEmail(raw);
    var pw = String(password == null ? "" : password);
    if (!raw) return Promise.reject(new Error("아이디를 입력해 주세요."));
    if (!pw) return Promise.reject(new Error("비밀번호를 입력해 주세요."));
    if (mode !== "db") return Promise.reject(demoAuthError());

    return connectDb()
      .then(function (c) { return c.auth.signInWithPassword({ email: mail, password: pw }); })
      .then(function (res) {
        if (res && res.error) throw new Error(authMessage(res.error));
        var session = (res && res.data && res.data.session) || null;
        var user = (res && res.data && res.data.user) || sessionUser(session);
        if (!session) throw new Error("로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
        rememberSession(session);
        pointsCache = null;
        pointsPromise = null;
        profileCache = null;
        emit("auth");
        return { session: session, user: user };
      });
  }

  function signUpUser(login, password, meta) {
    var raw = String(login == null ? "" : login).trim();
    var pw = String(password == null ? "" : password);
    var info = meta || {};
    if (!raw) return Promise.reject(new Error("아이디를 입력해 주세요."));
    if (!pw || pw.length < 6) return Promise.reject(new Error("비밀번호는 6자 이상으로 입력해 주세요."));
    if (mode !== "db") return Promise.reject(demoAuthError());

    /* 아이디(아이디만) 또는 이메일(기존 방식) 둘 다 받습니다. */
    var isEmail = raw.indexOf("@") >= 0;
    var username = isEmail ? "" : raw.toLowerCase();
    if (!isEmail && !/^[a-z0-9_-]{4,20}$/.test(username)) {
      return Promise.reject(new Error("아이디는 영문 소문자·숫자·_·- 4~20자로 입력해 주세요."));
    }
    var mail = loginEmail(raw);

    var data = {};
    if (username) data.username = username;
    if (info.name) data.name = String(info.name).trim();
    if (info.phone) data.phone = digits(info.phone);
    /* 닉네임 — 가입 즉시 profiles 에 들어가도록 apo_nickname 으로 넘깁니다.
       (카카오가 넣는 nickname 메타데이터와 섞이지 않게 다른 키를 씁니다) */
    var nick = String(info.nickname == null ? "" : info.nickname).trim();
    if (nick) {
      var nickBad = nicknameProblem(nick);
      if (nickBad) return Promise.reject(new Error(nickBad));
      data.apo_nickname = nick;
    }
    /* 생년월일(YYYY-MM-DD) — user_metadata.birth_date 에 담으면
       auth.users INSERT 트리거가 profiles.birth_date 로도 옮겨 저장합니다. */
    var birth = String(info.birthDate == null ? "" : info.birthDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(birth)) data.birth_date = birth;

    return connectDb()
      .then(function (c) {
        return c.auth.signUp({ email: mail, password: pw, options: { data: data } });
      })
      .then(function (res) {
        if (res && res.error) throw new Error(authMessage(res.error));
        var payload = (res && res.data) || {};
        var session = payload.session || null;
        var user = payload.user || null;

        /* 이메일 확인이 켜져 있으면 세션이 바로 나오지 않습니다. */
        if (!session) {
          var exists = user && user.identities && user.identities.length === 0;
          return {
            needsConfirm: true,
            alreadyRegistered: !!exists,
            user: user,
            message: exists
              ? "이미 가입된 아이디입니다. [로그인] 탭에서 로그인해 주세요."
              : (isMemberEmail(mail)
                  ? "아이디 회원가입을 사용하려면 관리자 설정(Supabase 이메일 인증 끄기)이 필요합니다. 사장님께 오픈톡으로 알려 주세요."
                  : "가입한 이메일로 인증 링크를 보냈습니다. 메일함에서 인증 링크를 눌러 주세요."),
          };
        }

        rememberSession(session);
        pointsCache = null;
        pointsPromise = null;
        profileCache = null;
        emit("auth");
        return { needsConfirm: false, session: session, user: user || sessionUser(session) };
      });
  }

  /* 가입 전 휴대폰 번호 중복 확인 — 서버 함수 check_phone_available(p_phone).
     함수가 아직 없으면(404/PGRST202) 막지 않고 그냥 통과합니다. */
  function checkPhoneAvailable(phone) {
    var p = digits(phone);
    if (!p) return Promise.resolve({ ok: true, checked: false });
    if (mode !== "db") return Promise.resolve({ ok: true, checked: false });

    return connectDb()
      .then(function (c) { return c.rpc("check_phone_available", { p_phone: p }); })
      .then(function (res) {
        if (res && res.error) throw res.error;
        var v = res ? res.data : null;
        if (Array.isArray(v)) v = v.length ? v[0] : null;
        if (v && typeof v === "object") v = v.check_phone_available;
        return { ok: v !== false, checked: true };
      })
      .catch(function (err) {
        if (window.console && console.warn) {
          console.warn("[ALL PO ONE] 휴대폰 중복 확인을 건너뜁니다:", (err && (err.code || err.message)) || err);
        }
        return { ok: true, checked: false };
      });
  }

  /* 가입 전 닉네임 중복 확인 — 서버 함수 check_nickname_available(p_nickname).
     중복 여부(boolean)만 돌려주므로 개인정보는 노출되지 않습니다.
     함수가 아직 없으면(패치 전) 막지 않고 그냥 통과합니다. */
  function nicknameProblem(nickname) {
    var v = String(nickname == null ? "" : nickname).trim();
    if (!v) return "닉네임을 입력해 주세요.";
    if (/\s/.test(v)) return "닉네임에는 공백을 쓸 수 없습니다.";
    if (v.length < 2 || v.length > 12) return "닉네임은 2~12자로 입력해 주세요.";
    return "";
  }

  function checkNicknameAvailable(nickname) {
    var v = String(nickname == null ? "" : nickname).trim();
    var bad = nicknameProblem(v);
    if (bad) return Promise.resolve({ ok: false, checked: true, reason: "format", message: bad });
    if (mode !== "db") return Promise.resolve({ ok: true, checked: false });

    return connectDb()
      .then(function (c) { return c.rpc("check_nickname_available", { p_nickname: v }); })
      .then(function (res) {
        if (res && res.error) throw res.error;
        var got = res ? res.data : null;
        if (Array.isArray(got)) got = got.length ? got[0] : null;
        if (got && typeof got === "object") got = got.check_nickname_available;
        return { ok: got !== false, checked: true };
      })
      .catch(function (err) {
        if (window.console && console.warn) {
          console.warn("[ALL PO ONE] 닉네임 중복 확인을 건너뜁니다:", (err && (err.code || err.message)) || err);
        }
        return { ok: true, checked: false };
      });
  }

  function signOutUser() {
    pointsCache = null;
    pointsPromise = null;
    profileCache = null;
    if (mode !== "db") {
      rememberSession(null);
      emit("auth");
      return Promise.resolve();
    }
    return connectDb()
      .then(function (c) { return c.auth.signOut({ scope: "local" }); })
      .catch(function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 로그아웃 실패:", err);
      })
      .then(function () {
        rememberSession(null);
        emit("auth");
      });
  }

  function userMeta() {
    var u = currentUser();
    return (u && u.user_metadata) || {};
  }

  /* ── 회원 프로필 (이름·휴대폰) ─────────────────────────────
     DB 패치(supabase-patch-member-profile.sql) 이후부터는 profiles 가 기준값입니다.
     패치 전이거나 오류면 null 을 돌려주고 화면은 예전처럼 메타데이터를 씁니다. */
  var profileCache = null;

  function myProfile(force) {
    if (mode !== "db" || !currentUser()) return Promise.resolve(null);
    if (profileCache && !force) return Promise.resolve(profileCache);
    return rpc("my_profile", {})
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : (data || {});
        profileCache = {
          name: String(raw.name || ""),
          phone: digits(raw.phone),
          /* 닉네임은 패치(supabase-patch-nickname.sql) 전 응답에는 없습니다 → 빈 값 */
          nickname: String(raw.nickname || "").trim(),
          nickname_ready: Object.prototype.hasOwnProperty.call(raw, "nickname"),
          needs_phone: !digits(raw.phone),
          blocked: !!raw.blocked,
          block_reason: String(raw.block_reason || ""),
          member_grade: String(raw.member_grade || "bronze"),
          card_point_rate: raw.card_point_rate == null ? null : Number(raw.card_point_rate),
        };
        return profileCache;
      })
      .catch(function (err) {
        if (rpcMissing(err)) return null;
        throw err;
      });
  }

  function profileReady() {
    return !!profileCache;
  }

  /* 화면에 보여줄 닉네임 — 계정 메타데이터(apo_nickname) 우선, 없으면 프로필 값.
     카카오가 자동으로 넣는 메타데이터 'nickname' 과 섞이지 않도록 apo_nickname 을 씁니다. */
  function nickname(user) {
    var u = user || currentUser();
    if (!u) return "";
    var meta = u.user_metadata || {};
    var m = String(meta.apo_nickname || "").trim();
    if (m) return m;
    if (profileCache && String(profileCache.nickname || "").trim()) return profileCache.nickname.trim();
    return "";
  }

  /* 카카오 로그인 — Supabase Auth 의 kakao 제공자로 넘깁니다. */
  function signInWithKakao() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var back = window.location.origin + window.location.pathname;
    return connectDb()
      .then(function (c) {
        return c.auth.signInWithOAuth({ provider: "kakao", options: { redirectTo: back } });
      })
      .then(function (res) {
        if (res && res.error) throw new Error(authMessage(res.error));
        return { redirecting: true };
      });
  }

  /* 주문 완료 시 최근 배송지를 계정에 저장 → 다음 주문 때 자동 채움 */
  function saveShipping(form) {
    if (mode !== "db" || !currentUser()) return Promise.resolve(false);
    /* 가입할 때 등록한 휴대폰 번호는 덮어쓰지 않습니다. */
    var savedPhone = digits((userMeta() || {}).phone);
    var data = {
      name: String(form.name || "").trim(),
      phone: savedPhone || digits(form.phone),
      shipping: {
        postcode: String(form.postcode || "").trim(),
        address: String(form.address || "").trim(),
        address_detail: String(form.address_detail || "").trim(),
      },
    };
    return connectDb()
      .then(function (c) { return c.auth.updateUser({ data: data }); })
      .then(function (res) {
        if (res && res.error) throw new Error(res.error.message || "저장하지 못했습니다.");
        /* 세션은 onAuthStateChange(USER_UPDATED) 로 갱신됩니다. */
        return true;
      })
      .catch(function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 배송지 저장 실패:", err);
        return false;
      });
  }

  /* 마이페이지: 이름 · 휴대폰 번호 · 비밀번호 변경
     Supabase Auth 의 updateUser 로 실제 계정(user_metadata / 비밀번호)을 바꿉니다. */
  function profileMessage(err) {
    var raw = String((err && (err.message || err.msg || err.error_description)) || "");
    var code = String((err && err.code) || "");
    if (code === "23505" || /duplicate key/i.test(raw)) {
      return "이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.";
    }
    if (/이미 사용 중인 닉네임/.test(raw)) return raw;
    if (/should be different|same as the old/i.test(raw)) {
      return "새 비밀번호가 지금 비밀번호와 같습니다. 다른 비밀번호를 입력해 주세요.";
    }
    if (/at least 6 characters|password.*(short|length)/i.test(raw)) {
      return "비밀번호는 6자 이상으로 입력해 주세요.";
    }
    if (/rate limit|too many/i.test(raw) || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
      return "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.";
    }
    if (/phone|user_metadata|invalid.*data/i.test(raw)) {
      return "저장하지 못했습니다. 입력한 내용을 확인해 주세요.";
    }
    return raw || "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }

  function updateProfile(info) {
    var u = currentUser();
    if (!u) {
      var noUser = new Error("로그인 후 이용해 주세요.");
      noUser.code = "NOT_LOGGED_IN";
      return Promise.reject(noUser);
    }
    if (mode !== "db") return Promise.reject(demoAuthError());

    var input = info || {};
    var data = {};
    if (input.name !== undefined) data.name = String(input.name || "").trim();
    /* 번호는 등록 후에는 바꿀 수 없습니다(서버 update_my_profile 이 막습니다).
       아직 번호가 없는 회원(카카오 첫 로그인 등)이 처음 등록할 때만 전달됩니다. */
    var phoneInput = input.phone !== undefined ? digits(input.phone) : "";
    if (phoneInput) data.phone = phoneInput;
    /* 닉네임 — 비우면 바꾸지 않습니다(기존 값 유지). */
    var nickInput = input.nickname !== undefined ? String(input.nickname || "").trim() : "";
    if (nickInput) {
      var nickBad = nicknameProblem(nickInput);
      if (nickBad) return Promise.reject(new Error(nickBad));
      data.apo_nickname = nickInput;
    }
    var pw = input.password ? String(input.password) : "";

    var payload = { data: data };
    if (pw) payload.password = pw;

    /* 프로필 행 저장 — 닉네임 패치 전(함수가 2개 인자)이면 닉네임만 빼고 다시 시도합니다. */
    var applyDb = function () {
      if (data.name === undefined && !phoneInput && !nickInput && !pw) return Promise.resolve(null);
      var args = {
        p_name: data.name !== undefined ? data.name : null,
        p_phone: phoneInput || null,
      };
      if (nickInput) args.p_nickname = nickInput;
      return rpc("update_my_profile", args).catch(function (err) {
        if (!rpcMissing(err)) throw err;
        if (!nickInput) return null;
        return rpc("update_my_profile", {
          p_name: data.name !== undefined ? data.name : null,
          p_phone: phoneInput || null,
        }).catch(function (err2) {
          if (rpcMissing(err2)) return null;
          throw err2;
        });
      });
    };

    return applyDb()
      .then(function () {
        if (!Object.keys(payload).length) return currentUser();
        return connectDb()
          .then(function (c) { return c.auth.updateUser(payload); })
          .then(function (res) {
            if (res && res.error) throw new Error(profileMessage(res.error));
            var user = res && res.data && res.data.user;
            /* 헤더·주문서가 바로 새 값을 쓰도록 세션 캐시도 갱신합니다. */
            if (user) {
              if (sessionCache) {
                sessionCache.user = user;
                rememberSession(sessionCache);
              } else {
                rememberSession({ user: user });
              }
            }
            return user || currentUser();
          });
      })
      .then(function (user) {
        profileCache = null;
        emit("auth");
        return user || currentUser();
      });
  }

  /* 최초 1회 휴대폰 번호 등록 (카카오 로그인 직후 프로필 완성).
     이름은 항상, 번호는 아직 등록 전일 때만 받습니다. */
  /* 생년월일 저장 (profiles.birth_date) — RPC 가 없으면(패치 전) 오류 없이 건너뜁니다. */
  function saveMyBirthDate(birthDate) {
    var b = String(birthDate == null ? "" : birthDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b)) return Promise.resolve(null);
    if (mode !== "db" || !currentUser()) return Promise.resolve(null);
    return rpc("set_my_birth_date", { p_birth_date: b })
      .then(function (res) { profileCache = null; return res; })
      .catch(function (err) {
        if (rpcMissing(err)) return null;
        throw err;
      });
  }

  function saveMyProfile(name, phone, nicknameInput, birthDate) {
    var u = currentUser();
    if (!u) return Promise.reject(new Error("로그인 후 이용해 주세요."));
    if (mode !== "db") return Promise.reject(demoAuthError());

    var n = String(name || "").trim();
    var p = digits(phone);
    var nick = String(nicknameInput == null ? "" : nicknameInput).trim();
    var birth = String(birthDate == null ? "" : birthDate).trim();
    if (!n) return Promise.reject(new Error("이름을 입력해 주세요."));
    if (!p || !/^01[016789][0-9]{7,8}$/.test(p)) {
      return Promise.reject(new Error("휴대폰 번호를 정확히 입력해 주세요. (예: 010-0000-0000)"));
    }
    if (nick) {
      var nickBad = nicknameProblem(nick);
      if (nickBad) return Promise.reject(new Error(nickBad));
    }
    if (birth && !/^\d{4}-\d{2}-\d{2}$/.test(birth)) {
      return Promise.reject(new Error("생년월일이 올바르지 않습니다."));
    }

    var wasNew = !(digits((userMeta() || {}).phone));

    var args = { p_name: n, p_phone: wasNew ? p : null };
    if (nick) args.p_nickname = nick;

    return rpc("update_my_profile", args)
      .catch(function (err) {
        if (!rpcMissing(err) || !nick) throw err;
        return rpc("update_my_profile", { p_name: n, p_phone: wasNew ? p : null });
      })
      .then(function (res) {
        var raw = Array.isArray(res) ? res[0] : (res || {});
        if (raw.blocked) {
          var be = new Error(raw.block_reason || "이용이 제한된 카카오 계정입니다. 오픈톡으로 문의해 주세요.");
          be.code = "BLOCKED";
          throw be;
        }
        var savedNick = String(raw.nickname || nick || "").trim();
        profileCache = {
          name: String(raw.name || n),
          phone: digits(raw.phone) || p,
          nickname: savedNick,
          nickname_ready: true,
          needs_phone: !digits(raw.phone),
          blocked: false,
          block_reason: "",
        };
        var metaNext = { name: n, phone: digits(raw.phone) || p };
        if (savedNick) metaNext.apo_nickname = savedNick;
        if (birth) metaNext.birth_date = birth;
        /* 생년월일은 서버(RPC)에서도 만 19세 이상·실제 날짜인지 다시 확인합니다.
           RPC 오류(생년월일 거절)는 그대로 올리고, 메타데이터 갱신 실패는 무시합니다. */
        return saveMyBirthDate(birth)
          .then(function () {
            return connectDb()
              .then(function (c) { return c.auth.updateUser({ data: metaNext }); })
              .then(function (r2) {
                if (r2 && r2.error) return null;
                var user = r2 && r2.data && r2.data.user;
                if (user) {
                  if (sessionCache) {
                    sessionCache.user = user;
                    rememberSession(sessionCache);
                  } else {
                    rememberSession({ user: user });
                  }
                }
                return null;
              })
              .catch(function () { return null; });
          })
          .then(function () {
            profileCache = null;
            emit("auth");
            return { name: n, phone: digits(raw.phone) || p };
          });
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          /* DB 패치 전 — 일단 메타데이터에만 저장합니다. */
          return connectDb()
            .then(function (c) {
              var m = { name: n, phone: p };
              if (birth) m.birth_date = birth;
              return c.auth.updateUser({ data: m });
            })
            .then(function (r2) {
              if (r2 && r2.error) throw new Error(profileMessage(r2.error));
              var user = r2 && r2.data && r2.data.user;
              if (user) {
                if (sessionCache) {
                  sessionCache.user = user;
                  rememberSession(sessionCache);
                } else {
                  rememberSession({ user: user });
                }
              }
              profileCache = null;
              emit("auth");
              return { name: n, phone: p };
            });
        }
        throw err;
      });
  }

  function myOrders() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!currentUser()) {
      var e = new Error("로그인 후 이용해 주세요.");
      e.code = "NOT_LOGGED_IN";
      return Promise.reject(e);
    }
    return rpc("my_orders", {})
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(normalizeDbOrder);
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* ── 주문 취소 · 미결제 만료 ───────────────────────────────── */
  /* 계좌이체는 10분, 카드결제는 결제창을 떠난 뒤 빨리 정리하도록 2분입니다. */
  var TTL_MS = 10 * 60 * 1000;
  var TTL_CARD_MS = 2 * 60 * 1000;

  function expiresAtOf(order) {
    if (!order) return 0;
    if (order.expires_at) {
      var t = Date.parse(order.expires_at);
      if (!isNaN(t)) return t;
    }
    var c = Date.parse(order.created_at || "");
    var ttl = String(order.payment_method || "") === "card" ? TTL_CARD_MS : TTL_MS;
    return isNaN(c) ? 0 : c + ttl;
  }

  /* 지난 미입금 주문을 지금 정리합니다. (사이트·주문·조회를 열 때 호출) */
  function expireNow() {
    if (mode !== "db") {
      var t = Date.now();
      var changed = 0;
      readOrders().forEach(function (o) {
        if (o.status !== "pending_payment") return;
        if (expiresAtOf(o) > t) return;
        try {
          localSetStatus(o.order_no, "cancelled");
          changed++;
        } catch (e) { /* 무시 */ }
      });
      if (changed) emit("orders");
      return Promise.resolve({ expired: changed });
    }

    return rpc("expire_unpaid_orders", {})
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var n = Number(raw && raw.expired) || 0;
        if (n > 0) {
          return fetchDbProducts().then(function () {
            emit("products");
            emit("orders");
            return { expired: n };
          });
        }
        return { expired: 0 };
      })
      .catch(function () {
        /* 업그레이드 전이거나 일시 오류 → 화면은 그대로 진행 */
        return { expired: 0 };
      });
  }

  function localCancelOrder(orderNo) {
    var list = readOrders();
    var target = null;
    list.forEach(function (o) { if (o.order_no === orderNo) target = o; });
    if (!target) {
      var e = new Error("주문을 찾을 수 없습니다.");
      e.code = "NOT_FOUND";
      throw e;
    }
    if (target.status === "cancelled") {
      var e2 = new Error("이미 취소된 주문입니다.");
      e2.code = "CANCELLED";
      throw e2;
    }
    if (target.status !== "pending_payment") {
      var e3 = new Error("입금이 확인된 주문은 직접 취소할 수 없습니다.");
      e3.code = "NOT_CANCELLABLE";
      throw e3;
    }
    return localSetStatus(orderNo, "cancelled");
  }

  /* 결제창에서 뒤로 돌아온 미결제 카드 주문을 즉시 취소합니다. (재고·적립금 복구)
     서버가 카드 주문 · 입금대기 · 연락처 일치를 확인한 뒤에만 취소합니다. */
  function cancelPendingCardOrder(orderNo, phone) {
    var no = String(orderNo || "").trim().toUpperCase();
    if (!no) return Promise.reject(new Error("주문번호를 확인해 주세요."));

    if (mode !== "db") {
      try {
        var out = localCancelOrder(no);
        syncCart();
        emit("products");
        emit("orders");
        return Promise.resolve(out);
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return rpc("cancel_pending_card_order", { p_order_no: no, p_phone: digits(phone) })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var res = { status: String((raw && raw.status) || "") };
        if (res.status === "cancelled") {
          return fetchDbProducts().then(function () {
            emit("products");
            emit("orders");
            return res;
          });
        }
        return res;
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 손님 직접 취소 (입금대기만). 비회원은 주문자명 + 연락처로 본인 확인. */
  function cancelMyOrder(orderNo, name, phone) {
    var no = String(orderNo || "").trim();
    if (!no) return Promise.reject(new Error("주문번호를 확인해 주세요."));

    if (mode !== "db") {
      try {
        var out = localCancelOrder(no);
        syncCart();
        emit("products");
        emit("orders");
        return Promise.resolve(out);
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return rpc("cancel_my_order", {
      p_order_no: no,
      p_name: name ? String(name).trim() : null,
      p_phone: phone ? digits(phone) : null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var order = normalizeDbOrder(raw && raw.order ? raw.order : raw);
        return fetchDbProducts().then(function () {
          emit("products");
          emit("orders");
          return order;
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* ── 적립금(포인트) 계산 · 조회 ─────────────────────────
     서버(private.calc_earn_points)와 똑같은 2단계 반올림:
     1의 자리 반올림 → 다시 10의 자리 반올림(100원 단위)
     예) 49,900 × 2% = 998 → 1,000 → 1,000P
         846 → 850 → 900 / 844 → 840 → 800 */
  function calcEarnPoints(amount, rate) {
    var amt = Math.max(0, Math.round(Number(amount) || 0));
    var r = Math.max(0, Number(rate) || 0);
    if (!amt || !r) return 0;
    /* 부동소수점 오차 정리 (예: 846.0000000001) */
    var raw = Math.round((amt * r / 100) * 1e6) / 1e6;
    var step1 = Math.round(raw / 10) * 10;
    var step2 = Math.round(step1 / 100) * 100;
    return Math.max(0, Math.round(step2));
  }

  /* 계좌입금 기본 적립률(%) */
  function pointRate() {
    var r = Number(settings.pointRate);
    return isFinite(r) && r >= 0 ? r : 0;
  }

  /* 카드결제 기본 적립률(%) — card_point_rate 열이 없는 DB에서도 1%로 안전하게 돌려줍니다. */
  function cardPointRate() {
    var r = Number(settings.cardPointRate);
    return isFinite(r) && r >= 0 ? r : 1;
  }

  /* 카드결제 적립률 칸이 DB에 준비됐는지 (SQL 패치 실행 여부) */
  function cardRateReady() {
    return !!settings.cardRateReady;
  }

  /* 상품 하나에 적용되는 적립률(%)
     · 적립 OFF 상품 = 0
     · 그 외에는 상점 기본 적립률만 따릅니다(상품마다 다른 적립률은 쓰지 않음) */
  function productRate(p) {
    if (!p || p.earnPoints === false) return 0;
    return pointRate();
  }

  /* 장바구니 줄들로 계산한 예상 적립금 (서버 place_order 와 같은 방식)
     상품별 (줄 금액 × 적립률) 합 → 적립금 사용 시 실결제 비율 → 2단계 반올림 */
  function calcEarnForLines(lines, total, usePoints) {
    var t = Math.min(100000000, Math.max(0, Math.round(Number(total) || 0)));
    if (!t) return 0;
    var raw = 0;
    (lines || []).forEach(function (l) {
      if (!l || !l.product) return;
      var r = productRate(l.product);
      if (!r) return;
      raw += (Number(l.lineTotal) || 0) * r / 100;
    });
    var left = Math.max(0, t - Math.round(Number(usePoints) || 0));
    raw = raw * left / t;
    raw = Math.round(raw * 1e6) / 1e6;
    var step1 = Math.round(raw / 10) * 10;
    var step2 = Math.round(step1 / 100) * 100;
    return Math.max(0, Math.round(step2));
  }

  /* DB에 적립금 기능(point_rate 열)이 준비됐는지 */
  function pointsReady() {
    return !!settings.pointsReady && mode === "db";
  }

  function normalizePointTx(t) {
    return {
      id: t.id,
      amount: Number(t.amount) || 0,
      kind: t.kind || "admin",
      order_no: t.order_no || "",
      memo: t.memo || "",
      created_at: t.created_at,
    };
  }

  /* 로그인 회원의 보유 적립금 + 최근 내역 (30초 캐시) */
  function myPoints(force) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!currentUser()) {
      var e = new Error("로그인 후 이용해 주세요.");
      e.code = "NOT_LOGGED_IN";
      return Promise.reject(e);
    }
    if (!force && pointsCache && Date.now() - pointsCache.at < 30000) {
      return Promise.resolve(pointsCache);
    }
    if (pointsPromise) return pointsPromise;

    pointsPromise = rpc("my_points", { p_limit: 30 })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var out = {
          balance: Number(raw && raw.balance) || 0,
          rate: raw && raw.rate != null ? Number(raw.rate) : pointRate(),
          transactions: ((raw && raw.transactions) || []).map(normalizePointTx),
          chat_event_points: Number(raw && raw.chat_event_points) || 0,
          chat_event_expires_on: raw && raw.chat_event_expires_on ? String(raw.chat_event_expires_on) : "",
          /* 2026-12-26: 이벤트 적립금(구독 인증 · 창파나이트 · 채팅 이벤트 · 채팅 게이지) 한도는
             '총 구매 수량 1개(1구)당 5,000P' — 주문 한도 = event_unit_cap × 총 수량(2개면 10,000P).
             창파나이트·채팅·게이지는 다음날 00:00 소멸, 구독 인증은 소멸 없음.
             DB(my_points)는 1개당 한도(event_unit_cap)와 수량 1개 기준 사용 가능액을 내려주고,
             수량별 주문 한도·사용 가능액은 주문서(shop.js)가 장바구니 총 수량으로 계산합니다.
             패치 전 DB에서도 동작하도록 옛 chat_event_* 값으로 대신합니다. */
          event_points: Number(raw && (raw.event_points != null ? raw.event_points : raw.chat_event_points)) || 0,
          event_expiring_points: Number(raw && raw.event_expiring_points) || 0,
          event_expiring_on: raw && raw.event_expiring_on ? String(raw.event_expiring_on) : "",
          event_nonexpiring_points: Number(raw && raw.event_nonexpiring_points) || 0,
          event_unit_cap: Number(raw && (raw.event_unit_cap != null ? raw.event_unit_cap : (raw.event_order_cap != null ? raw.event_order_cap : raw.chat_event_order_cap))) || 0,
          event_order_cap: Number(raw && (raw.event_order_cap != null ? raw.event_order_cap : raw.chat_event_order_cap)) || 0,
          event_usable: raw && raw.event_usable != null
            ? Number(raw.event_usable) || 0
            : Number(raw && (raw.event_points != null ? raw.event_points : raw.chat_event_points)) || 0,
          chat_event_order_cap: Number(raw && raw.chat_event_order_cap) || 0,
          chat_event_usable: raw && raw.chat_event_usable != null
            ? Number(raw.chat_event_usable) || 0
            : Number(raw && raw.chat_event_points) || 0,
          max_usable_points: raw && raw.max_usable_points != null
            ? Number(raw.max_usable_points) || 0
            : Number(raw && raw.balance) || 0,
          at: Date.now(),
        };
        pointsCache = out;
        pointsPromise = null;
        return out;
      })
      .catch(function (err) {
        pointsPromise = null;
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
    return pointsPromise;
  }

  /* 마지막으로 받아 둔 적립금 (없으면 null) */
  function cachedPoints() {
    return pointsCache;
  }

  /* ── 쿠폰 ───────────────────────────────────────────────
     가입 즉시 5,000P 적립금 + 첫주문 1만원 쿠폰(기본 상품 합계 10만원 이상) 1장 ·
     첫 주문을 쿠폰 없이 마치면 다음 주문용 5,000원 할인 쿠폰이 발급됩니다.
     목록·상태는 DB(my_coupons)가 정합니다. */
  function myCoupons(subtotal) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!currentUser()) {
      var e = new Error("로그인 후 이용해 주세요.");
      e.code = "NOT_LOGGED_IN";
      return Promise.reject(e);
    }
    var sub = Math.max(0, Math.round(Number(subtotal) || 0));
    return rpc("my_coupons", { p_subtotal: sub })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        var list = (raw && raw.coupons) || [];
        return list.map(function (c) {
          return {
            id: String(c.id || ""),
            kind: String(c.kind || ""),
            title: String(c.title || ""),
            discount: Number(c.discount_amount) || 0,
            min: Number(c.min_subtotal) || 0,
            usable: c.usable === true,
            reason: String(c.reason || ""),
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  function couponReady() {
    return !!settings.couponReady && mode === "db";
  }

  function setPointRate(rate) {
    if (mode !== "db") {
      var e = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_set_point_rate", { p_rate: Number(rate), p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.pointRate = Number(raw && raw.point_rate);
        if (!isFinite(settings.pointRate)) settings.pointRate = Number(rate) || 0;
        pointsCache = null;
        emit("settings");
        return settings.pointRate;
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  function setCardPointRate(rate) {
    if (mode !== "db") {
      var e = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_set_card_point_rate", { p_rate: Number(rate), p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.cardPointRate = Number(raw && raw.card_point_rate);
        if (!isFinite(settings.cardPointRate)) settings.cardPointRate = Number(rate) || 0;
        settings.cardRateReady = true;
        pointsCache = null;
        emit("settings");
        return settings.cardPointRate;
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e = new Error("카드결제 적립률 저장은 Supabase SQL Editor 에서 supabase-patch-card-point-rate.sql 을 한 번 실행한 뒤에 쓸 수 있습니다.");
          e.code = "NEED_UPGRADE";
          throw e;
        }
        throw err;
      });
  }

  /* ── 카드결제 등급별 기본 적립률 (브론즈·실버·골드·다이아·레드다이아) ── */
  function gradeReady() {
    return !!settings.gradeRatesReady;
  }

  /* 자동등업 기준 금액(원)을 저장할 수 있는지 (grade_thresholds 열 존재) */
  function thresholdsReady() {
    return !!settings.thresholdsReady;
  }

  function gradeThresholds() {
    return normalizeGradeThresholds(settings.gradeThresholds);
  }

  function cardGradeRates() {
    return normalizeGradeRates(settings.cardGradeRates);
  }

  function cardGradeRate(grade) {
    var all = cardGradeRates();
    var key = isGradeKey(grade) ? String(grade) : "bronze";
    return all[key];
  }

  /* 회원 한 명에게 지금 적용되는 카드결제 적립률(%)
     · 개별 적립률이 있으면 그 값
     · 없으면 등급 기본률 (패치 전이면 예전 카드결제 기본 적립률) */
  function memberCardRate(member) {
    if (member && member.card_point_rate != null && isFinite(Number(member.card_point_rate))) {
      return Number(member.card_point_rate);
    }
    if (gradeReady()) return cardGradeRate(member && member.member_grade);
    return cardPointRate();
  }

  function setCardGradeRates(rates) {
    if (mode !== "db") {
      var e0 = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e0.code = "DEMO";
      return Promise.reject(e0);
    }
    var src = rates || {};
    var clean = {};
    for (var i = 0; i < GRADE_KEYS.length; i++) {
      var k = GRADE_KEYS[i];
      var n = Number(src[k]);
      if (src[k] === "" || src[k] == null || !isFinite(n) || n < 0 || n > 50) {
        var bad = new Error("등급별 적립률 5개를 0 ~ 50 사이 숫자로 입력해 주세요.");
        bad.code = "BAD_INPUT";
        return Promise.reject(bad);
      }
      clean[k] = Math.round(n * 100) / 100;
    }

    return rpc("admin_set_card_grade_rates", { p_rates: clean, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.cardGradeRates = normalizeGradeRates(raw && raw.card_grade_rates ? raw.card_grade_rates : clean);
        settings.gradeRatesReady = true;
        pointsCache = null;
        emit("settings");
        return settings.cardGradeRates;
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e1 = new Error(
            "등급별 카드결제 적립률은 Supabase SQL Editor 에서 " +
            "supabase-patch-member-grades.sql 을 한 번 실행한 뒤에 저장할 수 있습니다."
          );
          e1.code = "NEED_UPGRADE";
          throw e1;
        }
        throw err;
      });
  }

  function gradePatchNeeded() {
    var e = new Error(
      "회원등급은 DB 패치가 필요합니다. Supabase SQL Editor 에서 " +
      "supabase-patch-member-grades.sql 을 한 번 실행해 주세요."
    );
    e.code = "NEED_UPGRADE";
    return e;
  }

  /* 사장님: 등급별 적립률(%) + 자동등업 기준금액(원)을 한 번에 저장 */
  function setGradeSettings(rates, thresholds) {
    if (mode !== "db") {
      var e0 = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e0.code = "DEMO";
      return Promise.reject(e0);
    }
    var src = rates || {};
    var thSrc = thresholds || {};
    var clean = {};
    var cleanTh = {};
    for (var i = 0; i < GRADE_KEYS.length; i++) {
      var k = GRADE_KEYS[i];
      var n = Number(src[k]);
      if (src[k] === "" || src[k] == null || !isFinite(n) || n < 0 || n > 50) {
        var bad = new Error("등급별 적립률 5개를 0 ~ 50 사이 숫자로 입력해 주세요.");
        bad.code = "BAD_INPUT";
        return Promise.reject(bad);
      }
      clean[k] = Math.round(n * 100) / 100;
      var tRaw = String(thSrc[k] == null ? "" : thSrc[k]).replace(/[^0-9]/g, "");
      var t = tRaw === "" ? 0 : Number(tRaw);
      if (!isFinite(t) || t < 0 || t > 1000000000) {
        var bad2 = new Error("자동등업 기준 금액은 0원 ~ 10억원 사이로 입력해 주세요.");
        bad2.code = "BAD_INPUT";
        return Promise.reject(bad2);
      }
      cleanTh[k] = k === "bronze" ? 0 : Math.round(t);
    }

    return rpc("admin_set_grade_settings", { p_rates: clean, p_thresholds: cleanTh, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.cardGradeRates = normalizeGradeRates(raw && raw.card_grade_rates ? raw.card_grade_rates : clean);
        settings.gradeThresholds = normalizeGradeThresholds(raw && raw.grade_thresholds ? raw.grade_thresholds : cleanTh);
        settings.gradeRatesReady = true;
        settings.thresholdsReady = true;
        pointsCache = null;
        emit("settings");
        return { rates: settings.cardGradeRates, thresholds: settings.gradeThresholds };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e1 = new Error(
            "등급별 적립률·자동등업 설정은 Supabase SQL Editor 에서 " +
            "supabase-patch-auto-grade.sql 을 한 번 실행한 뒤에 저장할 수 있습니다."
          );
          e1.code = "NEED_UPGRADE";
          throw e1;
        }
        throw err;
      });
  }

  /* 사장님: 회원 등급 변경 (브론즈·실버·골드·다이아·레드다이아) */
  function setMemberGrade(userId, grade) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 골라 주세요."));
    var g = String(grade || "");
    if (!isGradeKey(g)) return Promise.reject(new Error("회원등급을 골라 주세요."));

    return rpc("admin_set_member_grade", { p_user_id: userId, p_grade: g, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.gradeRatesReady = true;
        return {
          user_id: userId,
          member_grade: String((raw && raw.member_grade) || g),
          card_point_rate: raw && raw.card_point_rate != null ? Number(raw.card_point_rate) : null,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw gradePatchNeeded();
        throw err;
      });
  }

  /* 사장님: 회원 카드결제 개별 적립률 저장/해제 (null 이면 등급 기본률로 되돌립니다) */
  function setMemberCardRate(userId, rate) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 골라 주세요."));

    var v = null;
    if (rate !== null && rate !== undefined && String(rate).trim() !== "") {
      var n = Number(rate);
      if (!isFinite(n) || n < 0 || n > 50) {
        return Promise.reject(new Error("적립률은 0 ~ 50 사이로 입력해 주세요."));
      }
      v = Math.round(n * 100) / 100;
    }

    return rpc("admin_set_member_card_rate", { p_user_id: userId, p_rate: v, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.gradeRatesReady = true;
        return {
          user_id: userId,
          card_point_rate: raw && raw.card_point_rate != null ? Number(raw.card_point_rate) : null,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw gradePatchNeeded();
        throw err;
      });
  }

  /* 사장님: 회원 목록 + 보유 적립금 */
  function listMemberPoints(query) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_list_member_points", {
      p_query: query ? String(query).trim() : null,
      p_limit: 200,
      p_pin: null,
    })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(function (m) {
          return {
            user_id: m.user_id,
            username: m.username || "",
            name: m.name || "",
            nickname: m.nickname == null ? "" : String(m.nickname),
            /* 가입 방식 — kakao 등 소셜 가입은 username 에 카카오 계정(이메일/식별자)이 들어 온다 */
            provider: m.provider == null ? "" : String(m.provider),
            phone: m.phone || "",
            balance: Number(m.balance) || 0,
            joined_at: m.joined_at,
            /* 등급·개별 적립률 — 패치 전 응답에는 없으므로 빈 값으로 둡니다. */
            member_grade: m.member_grade == null ? "" : String(m.member_grade),
            card_point_rate: (m.card_point_rate == null || !isFinite(Number(m.card_point_rate)))
              ? null
              : Number(m.card_point_rate),
            /* 누적 결제금액 — 입금완료(paid·opened·preparing·shipped) 주문의 실결제 합계 */
            total_spent: Number(m.total_spent) || 0,
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 특정 회원에게 적립금 지급(+)/차감(-) */
  function adjustPoints(userId, amount, memo) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_adjust_points", {
      p_user_id: userId,
      p_amount: Math.trunc(Number(amount) || 0),
      p_memo: memo ? String(memo).trim() : null,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return { balance: Number(raw && raw.balance) || 0, amount: Number(raw && raw.amount) || 0 };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 🔔 구독 인증 적립금 지급 (계정당 1회 · memo '유튜브 구독 인증')
     DB 쪽 부분 UNIQUE 인덱스(point_transactions_sub_grant_once)와 RPC 가
     같은 계정의 두 번째 지급을 막습니다(중복이면 에러 코드 23505). */
  function grantSubscriptionPoints(userId, points) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_grant_subscription_points", {
      p_user_id: userId,
      p_points: Math.trunc(Number(points) || 0),
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          user_id: (raw && raw.user_id) || userId,
          amount: Number(raw && raw.amount) || 0,
          balance: Number(raw && raw.balance) || 0,
          granted_at: (raw && raw.granted_at) || null,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 🔔 구독 인증 지급 완료 회원 목록 (최근 순) */
  function listSubscriptionGrants() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_list_subscription_grants", { p_pin: null })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(function (g) {
          return {
            user_id: g.user_id,
            name: g.name || "",
            username: g.username || "",
            nickname: g.nickname == null ? "" : String(g.nickname),
            phone: g.phone || "",
            amount: Number(g.amount) || 0,
            created_at: g.created_at || null,
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 🔔 구독 인증 기본 포인트 (DB 설정 한 줄 sub_grant_config · 기본 3000) */
  function subscriptionGrantPoints() {
    if (mode !== "db") {
      var e = new Error("구독 인증 포인트 설정은 DB 연동 후에 쓸 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_get_subscription_grant_points", { p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          points: Number(raw && raw.points) || 3000,
          updated_at: (raw && raw.updated_at) || null,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  function saveSubscriptionGrantPoints(points) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_save_subscription_grant_points", {
      p_points: Math.trunc(Number(points) || 0),
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          points: Number(raw && raw.points) || 0,
          updated_at: (raw && raw.updated_at) || null,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 오리파 꽝 보상 적립금 지급 (주문당 한 번 · 상품별 구당 금액)
     DB 모드=서버 RPC, 테스트 모드=이 브라우저의 주문에 같은 규칙으로 계산해 저장 */
  function awardOripaMissPoints(orderNo, slots) {
    var n = slots == null ? null : Math.max(0, Math.trunc(Number(slots) || 0));
    if (mode !== "db") {
      if (!demoUnlocked()) return Promise.reject(demoAuthError());
      var list = readOrders();
      var target = null;
      list.forEach(function (o) { if (o.order_no === orderNo) target = o; });
      if (!target) return Promise.reject(new Error("주문을 찾을 수 없습니다: " + orderNo));
      /* 보상 칸이 비어 저장된 주문도 주문 줄에 꽝 적립금이 켜진 오리파가 있으면 지급합니다. */
      if (target.oripa_miss_reward !== "points_1000" && orderMissInfo(target).qty <= 0) {
        return Promise.reject(new Error("적립금 보상(꽝 적립금)을 고른 주문이 아닙니다."));
      }
      if (["paid", "opened", "preparing", "shipped"].indexOf(target.status) < 0) {
        return Promise.reject(new Error("입금완료된 주문만 꽝 적립금을 지급할 수 있습니다."));
      }
      if (target.miss_points_awarded) {
        return Promise.reject(new Error("이미 꽝 적립금을 지급한 주문입니다."));
      }
      var info = orderMissInfo(target);
      if (info.qty <= 0) {
        return Promise.reject(new Error("이 주문의 오리파 상품은 꽝 적립금이 꺼져 있습니다. [개봉완료]만 처리해 주세요."));
      }
      var max = Number(target.oripa_qty) || 0;
      var use = n == null ? max : n;
      if (use < 0 || use > max) {
        return Promise.reject(new Error("꽝 구수는 0~" + max + "구 사이로 넣어 주세요."));
      }
      var amount = missPointsFor(target, use);
      var now = new Date().toISOString();
      target.oripa_miss_reward = "points_1000";
      target.miss_points = amount;
      target.miss_points_awarded = true;
      target.miss_points_awarded_at = now;
      if (target.status === "paid") target.status = "opened";
      target.oripa_opened = true;
      target.oripa_opened_at = target.oripa_opened_at || now;
      target.updated_at = now;
      saveOrders(list);
      emit("orders");
      return Promise.resolve({
        order_no: target.order_no,
        slots: Math.min(use, info.qty),
        amount: amount,
        balance: 0,
      });
    }
    return rpc("admin_award_oripa_miss_points", {
      p_order_no: String(orderNo || "").trim(),
      p_slots: n,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          order_no: raw && raw.order_no ? String(raw.order_no) : String(orderNo || ""),
          slots: Number(raw && raw.slots) || 0,
          amount: Number(raw && raw.amount) || 0,
          balance: Number(raw && raw.balance) || 0,
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 특정 회원의 적립금 내역(최근 100건) */
  function getMemberPointHistory(userId) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 선택해 주세요."));
    return rpc("admin_member_point_history", { p_user_id: userId, p_pin: null })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(function (t) {
          return {
            id: t.id,
            amount: Number(t.amount) || 0,
            kind: t.kind || "",
            order_no: t.order_no || "",
            note: t.note || "",
            created_at: t.created_at,
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 한 회원의 주문내역 (최신순 · 로그인 주문만)
     회원 카드의 '총 결제'를 누르면 이 목록으로 그 회원 주문만 보여 줍니다.
     비회원 주문(user_id 없음)은 전화번호가 같아도 섞지 않습니다. */
  function listMemberOrders(userId, limit) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 선택해 주세요."));
    return rpc("admin_member_orders", {
      p_user_id: userId,
      p_limit: clampInt(limit || 200, 1, 500),
      p_pin: null,
    })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(normalizeDbOrder);
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 차단된 휴대폰 번호 목록 */
  function listBlockedPhones() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_list_blocked_phones", { p_pin: null })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(function (b) {
          return {
            phone_digits: String(b.phone_digits || ""),
            reason: b.reason || "",
            created_at: b.created_at,
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 휴대폰 번호 차단 */
  function blockPhone(phone, reason) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var p = digits(phone);
    if (!p) return Promise.reject(new Error("차단할 휴대폰 번호를 입력해 주세요."));
    return rpc("admin_block_phone", {
      p_phone: p,
      p_reason: reason ? String(reason).trim() : null,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          phone_digits: String((raw && raw.phone_digits) || p),
          reason: (raw && raw.reason) || "",
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 휴대폰 번호 차단 해제 */
  function unblockPhone(phone) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var p = digits(phone);
    if (!p) return Promise.reject(new Error("해제할 휴대폰 번호를 입력해 주세요."));
    return rpc("admin_unblock_phone", { p_phone: p, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return { phone_digits: String((raw && raw.phone_digits) || p) };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 차단된 카카오 계정 목록 */
  function listBlockedKakao() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_list_blocked_kakao", { p_pin: null })
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data ? [data] : []);
        return list.map(function (b) {
          return {
            kakao_id: String(b.kakao_id || ""),
            label: b.label || "",
            reason: b.reason || "",
            created_at: b.created_at,
          };
        });
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 카카오 계정 차단 해제 */
  function unblockKakao(kakaoId) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var id = String(kakaoId || "").trim();
    if (!id) return Promise.reject(new Error("해제할 카카오 계정을 골라 주세요."));
    return rpc("admin_unblock_kakao", { p_kakao_id: id, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return { kakao_id: String((raw && raw.kakao_id) || id) };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 회원 휴대폰 번호 변경 (오픈톡 문의로 요청한 경우) */
  function updateMemberPhone(userId, phone) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 선택해 주세요."));
    var p = digits(phone);
    if (!p) return Promise.reject(new Error("새 휴대폰 번호를 입력해 주세요."));
    return rpc("admin_update_member_phone", {
      p_user_id: userId,
      p_new_phone: p,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          user_id: userId,
          phone: String((raw && raw.phone) || p),
          old_phone: String((raw && raw.old_phone) || ""),
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님: 회원 정보(이름·닉네임·아이디·번호·등급) 한 번에 수정 */
  function updateMemberProfile(userId, fields) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 선택해 주세요."));
    var f = fields || {};
    var args = {
      p_user_id: userId,
      p_name: f.name == null ? null : String(f.name),
      p_nickname: f.nickname == null ? null : String(f.nickname),
      p_username: f.username == null ? null : String(f.username),
      p_phone: f.phone == null ? null : digits(f.phone),
      p_grade: f.grade == null ? null : String(f.grade),
      p_pin: null,
    };
    return rpc("admin_update_member_profile", args)
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          user_id: userId,
          name: String((raw && raw.name) || ""),
          nickname: String((raw && raw.nickname) || ""),
          username: String((raw && raw.username) || ""),
          phone: String((raw && raw.phone) || ""),
          login_type: String((raw && raw.login_type) || ""),
          member_grade: String((raw && raw.member_grade) || ""),
          id_changed: !!(raw && raw.id_changed),
        };
      })
      .catch(function (err) {
        if (!rpcMissing(err)) throw err;
        /* 패치 전 — 번호·등급만 바뀤 경우는 기존 함수로 처리합니다. */
        if (args.p_name || args.p_nickname !== null || args.p_username) {
          var e = new Error(
            "이름·닉네임·아이디 수정은 Supabase SQL Editor 에서 " +
            "supabase-patch-admin-edit-member.sql (1부·2부) 를 실행한 뒤에 쓸 수 있습니다."
          );
          e.code = "NEED_UPGRADE";
          throw e;
        }
        var out = { user_id: userId, partial: true };
        var chain = Promise.resolve();
        if (args.p_phone) {
          chain = chain.then(function () {
            return updateMemberPhone(userId, args.p_phone).then(function (r) {
              out.phone = String((r && r.phone) || args.p_phone);
            });
          });
        }
        if (args.p_grade) {
          chain = chain.then(function () {
            return setMemberGrade(userId, args.p_grade).then(function (r) {
              out.member_grade = String((r && r.member_grade) || args.p_grade);
            });
          });
        }
        return chain.then(function () { return out; });
      });
  }

  /* 사장님: 회원 수정 폼을 열 때 현재 값(이름·닉네임·아이디·번호·등급·로그인 방식) */
  function getMemberEditInfo(userId) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("회원을 선택해 주세요."));
    return rpc("admin_member_edit_info", { p_user_id: userId, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        if (!raw) throw new Error("회원 정보를 불러오지 못했습니다.");
        return {
          user_id: userId,
          name: String(raw.name || ""),
          nickname: String(raw.nickname || ""),
          username: String(raw.username || ""),
          phone: String(raw.phone || ""),
          member_grade: String(raw.member_grade || "bronze"),
          login_type: String(raw.login_type || ""),
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) {
          var e = new Error("NEED_UPGRADE");
          e.code = "NEED_UPGRADE";
          throw e;
        }
        throw err;
      });
  }

  /* 사장님: 회원 계정 삭제 (기본: 휴대폰 번호·카카오 계정 자동 차단) */
  function deleteMember(userId, alsoBlockPhone, reason) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    if (!userId) return Promise.reject(new Error("삭제할 회원을 골라 주세요."));
    return rpc("admin_delete_member", {
      p_user_id: userId,
      p_also_block_phone: alsoBlockPhone !== false,
      p_reason: reason ? String(reason).trim() : null,
      p_pin: null,
    })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        return {
          user_id: userId,
          name: String((raw && raw.name) || ""),
          phone_digits: String((raw && raw.phone_digits) || ""),
          blocked: !!(raw && raw.blocked),
          kakao_blocked: Number((raw && raw.kakao_blocked) || 0),
        };
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }

  /* 사장님 설정: 비로그인 주문 허용 여부 */
  function requireLogin() {
    return !!settings.requireLogin;
  }

  function settingsReady() {
    return !!settings.ready;
  }

  function setRequireLogin(flag) {
    if (mode !== "db") {
      var e = new Error("이 설정은 DB 연동 후에 바꿀 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_set_require_login", { p_require: !!flag, p_pin: null })
      .then(function (data) {
        var raw = Array.isArray(data) ? data[0] : data;
        settings.requireLogin = !!(raw && raw.require_login_to_order);
        settings.ready = true;
        emit("settings");
        return settings.requireLogin;
      })
      .catch(function (err) {
        if (rpcMissing(err)) throw upgradeNeeded();
        throw err;
      });
  }


  /* ── 30분 게릴라 채팅 이벤트 (!손) ───────────────────── */
  function chatEventState() {
    return rpc("get_chat_event_state", {});
  }

  function chatEventAdminState() {
    if (mode !== "db") {
      var e = new Error("이벤트는 DB 연동 후에 쓸 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_chat_event_state", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 창파나이트 출몰 이벤트 (화면 오버레이) ─────────────────
     방송 화면에 창파나이트가 N초마다 M초 동안 랜덤 위치에 나타나는 이벤트.
     설정은 DB 한 줄(screen_event_config)에 있고, 오버레이가 공개 키로 그 줄을 읽는다. */
  function screenEventConfig() {
    if (mode !== "db") {
      var e = new Error("이벤트는 DB 연동 후에 쓸 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_get_screen_event_config", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function saveScreenEventConfig(cfg) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var c = cfg || {};
    function pct(v, def) {
      var n = Math.round(Number(v));
      if (!isFinite(n)) n = def;
      return Math.min(100, Math.max(0, n));
    }
    function pts(v, def) {
      var n = Math.round(Number(v));
      if (!isFinite(n)) n = def;
      return Math.min(100000000, Math.max(0, n));
    }
    return rpc("admin_save_screen_event_config", {
      p_enabled: !!c.enabled,
      p_interval_seconds: Math.min(3600, Math.max(5, Math.round(Number(c.interval_seconds != null ? c.interval_seconds : (Number(c.interval_minutes) || 1) * 60)) || 60)),
      p_duration_seconds: Math.round(Number(c.duration_seconds) || 10),
      p_notice_text: String(c.notice_text == null ? "" : c.notice_text),
      /* 2026-12-27 — 왕관 단독 출몰: 왕관 확률(0~100%)·왕관 포인트만 보낸다 */
      p_w_crown: pct(c.w_crown, 5),
      p_crown: pts(c.p_crown, 3000)
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function triggerScreenEvent() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_trigger_screen_event", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 상단 배너 두께 (overlay-topbar.html) ───────────────────
     설정은 DB 한 줄(topbar_config)에 있고, 오버레이가 공개 키로 그 줄을 5초마다 읽는다.
     기본 94px · 50~260px. */
  function topbarHeight() {
    if (mode !== "db") {
      var e = new Error("상단 배너 두께는 DB 연동 후에 쓸 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_get_topbar_height", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function saveTopbarHeight(h) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var n = Math.round(Number(h));
    if (!isFinite(n)) n = 94;
    n = Math.min(260, Math.max(50, n));
    return rpc("admin_save_topbar_height", { p_height: n }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 채팅 이벤트 높이 (overlay-event.html) ───────────────────
     설정은 DB 한 줄(topbar_config.event_height)에 있고, 오버레이가 공개 키로 그 줄을 5초마다 읽는다.
     기본 533px (1080×533 게이지 시안) · 240~800px. */
  function eventOverlayHeight() {
    if (mode !== "db") {
      var e = new Error("채팅 이벤트 높이는 DB 연동 후에 쓸 수 있습니다.");
      e.code = "DEMO";
      return Promise.reject(e);
    }
    return rpc("admin_get_event_height", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function saveEventOverlayHeight(h) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var n = Math.round(Number(h));
    if (!isFinite(n)) n = 533;
    n = Math.min(800, Math.max(240, n));
    return rpc("admin_save_event_height", { p_height: n }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function startChatEventRound(durationMinutes, rewardPoints, force) {
    return rpc("admin_start_chat_event_round", {
      p_duration_minutes: Number(durationMinutes) || 30,
      p_reward_points: Number(rewardPoints) || 5000,
      p_force: !!force
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 회차 시간(분) 저장 — 진행 중인 회차는 건드리지 않고 다음 회차부터 적용 (1~180) */
  function setChatEventDuration(minutes) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_chat_event_set_duration", {
      p_minutes: Math.round(Number(minutes) || 30)
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 당첨 포인트(P) 저장 — 진행 중인 회차는 건드리지 않고 다음 회차부터 적용 (100~100,000) */
  function setChatEventPrize(points) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_chat_event_set_prize", {
      p_points: Math.round(Number(points) || 5000)
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* ── 채팅 게이지 보너스 룰렛 설정 (2026-12-22) ─────────────────
     목표 채팅 수 · 보너스 당첨 포인트 · 2배 키워드 · 배수 · 미션 멘트.
     게이지가 목표에 도달하면 시간과 무관하게 보너스 룰렛이 1회 즉시 돌고 0으로 리셋된다. */
  function setChatEventGauge(cfg) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    var c = cfg || {};
    function num(v, def, lo, hi) {
      var n = Math.round(Number(v));
      if (!isFinite(n)) n = def;
      return Math.min(hi, Math.max(lo, n));
    }
    return rpc("admin_chat_event_set_gauge", {
      p_goal: num(c.goal, 50, 1, 10000),
      p_points: num(c.points, 3000, 100, 100000),
      p_keyword: String(c.keyword == null ? "" : c.keyword).trim().slice(0, 30),
      p_multiplier: num(c.multiplier, 2, 1, 10),
      p_mission_text: String(c.mission_text == null ? "" : c.mission_text).trim().slice(0, 80)
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 게이지 수동 리셋 — 룰렛 발동 없이 점수·이번 판 참여 기록을 0으로 (다음 판 번호로) */
  function resetChatEventGauge() {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_chat_event_gauge_reset", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 최소 인원(명) 저장 — 규칙이라 저장 즉시 지금 회차부터 적용 (1~50) */
  function setChatEventMinParticipants(count) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_chat_event_set_min_participants", {
      p_min: Math.round(Number(count) || 1)
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 채팅 이벤트 당첨 기록 삭제 (당일 당첨 횟수에서 빠짐) */
  function deleteChatEventWinner(winnerId) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_delete_chat_event_winner", {
      p_winner_id: winnerId
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 채팅 이벤트 당첨자 ↔ 회원 연결 (지급은 하지 않는다 — [지급] 버튼으로 따로) */
  function linkChatEventMember(winnerId, userId, phone, grantNow) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_link_chat_event_member", {
      p_winner_id: winnerId,
      p_user_id: userId || null,
      p_phone: phone ? String(phone) : null,
      p_grant_now: grantNow === true
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* [지급] 버튼 — 오픈톡 확인 후 사장님이 직접 당첨 적립금을 지급한다(중복 방지) */
  function grantChatEventWinner(winnerId) {
    if (mode !== "db") return Promise.reject(demoAuthError());
    return rpc("admin_grant_chat_event_winner", {
      p_winner_id: winnerId
    }).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  function drawChatEventWinner() {
    return rpc("admin_draw_chat_event_winner", {}).catch(function (err) {
      if (rpcMissing(err)) throw upgradeNeeded();
      throw err;
    });
  }

  /* 테스트 모드 화면 잠금 (비밀번호 없음 — 같은 브라우저 로컬 데이터 전용) */
  function demoUnlocked() {
    try { return sessionStorage.getItem(LS_ADMIN) === "1"; } catch (e) { return false; }
  }

  function demoUnlock() {
    try { sessionStorage.setItem(LS_ADMIN, "1"); } catch (e) { /* 무시 */ }
    return true;
  }

  function lock() {
    try { sessionStorage.removeItem(LS_ADMIN); } catch (e) { /* 무시 */ }
  }

  /* ── 첫 화면 선렌더 캐시 (stale-while-revalidate) ──────────
     · Supabase REST 응답이 느릴 때(7~30초) 손님이 빈 뼈대 카드만 보지 않도록,
       직전에 받아 둔 상품(products) · 공개 설정(shop_public_settings) ·
       선착순 보너스(oripa_bonus_programs)를 localStorage 에 저장해 두고
       다음 방문 때는 응답을 기다리지 않고 즉시 그 값으로 먼저 그립니다.
     · 뒤에서 최신 값을 다시 받아 오면 조용히 다시 그립니다(재검증).
     · 캐시는 24시간까지만 씁니다. 파싱 실패·용량 초과(QuotaExceededError)는 조용히 무시합니다.
     · 사장님 페이지(admin.html)는 편집 중 오래된 값으로 덮어쓰지 않도록 캐시를 읽지 않습니다. */
  function snapshotSettings() {
    return {
      ready: !!settings.ready,
      requireLogin: !!settings.requireLogin,
      pointRate: Number(settings.pointRate),
      pointsReady: !!settings.pointsReady,
      cardPointRate: Number(settings.cardPointRate),
      cardRateReady: !!settings.cardRateReady,
      cardGradeRates: normalizeGradeRates(settings.cardGradeRates),
      gradeThresholds: normalizeGradeThresholds(settings.gradeThresholds),
      gradeRatesReady: !!settings.gradeRatesReady,
      thresholdsReady: !!settings.thresholdsReady,
      cardPayReady: !!settings.cardPayReady,
      cardPayEnabled: !!settings.cardPayEnabled,
      shippingReady: !!settings.shippingReady,
      shippingFee: Number(settings.shippingFee) || 0,
      freeThreshold: Number(settings.freeThreshold) || 0,
      signupBonus: Number(settings.signupBonus) || 0,
      couponReady: !!settings.couponReady,
      couponEnabled: !!settings.couponEnabled,
      couponDiscount: Number(settings.couponDiscount) || 0,
      couponMinSubtotal: Number(settings.couponMinSubtotal) || 0,
      couponNextDiscount: Number(settings.couponNextDiscount) || 0,
      couponNextMinSubtotal: Number(settings.couponNextMinSubtotal) || 0
    };
  }

  function restoreSettingsSnapshot(s) {
    if (!s || typeof s !== "object") return false;
    settings.ready = !!s.ready;
    settings.requireLogin = !!s.requireLogin;
    settings.pointRate = isFinite(Number(s.pointRate)) ? Number(s.pointRate) : 2;
    settings.pointsReady = !!s.pointsReady;
    settings.cardPointRate = isFinite(Number(s.cardPointRate)) ? Number(s.cardPointRate) : 1;
    settings.cardRateReady = !!s.cardRateReady;
    settings.cardGradeRates = normalizeGradeRates(s.cardGradeRates);
    settings.gradeThresholds = normalizeGradeThresholds(s.gradeThresholds);
    settings.gradeRatesReady = !!s.gradeRatesReady;
    settings.thresholdsReady = !!s.thresholdsReady;
    settings.cardPayReady = !!s.cardPayReady;
    settings.cardPayEnabled = !!s.cardPayEnabled;
    settings.shippingReady = !!s.shippingReady;
    settings.shippingFee = s.shippingReady ? clampInt(s.shippingFee, 0, 1000000) : 0;
    settings.freeThreshold = s.freeThreshold != null ? clampInt(s.freeThreshold, 0, 100000000) : 100000;
    settings.signupBonus = s.signupBonus != null ? clampInt(s.signupBonus, 0, 10000000) : 5000;
    settings.couponReady = !!s.couponReady;
    settings.couponEnabled = !!s.couponEnabled;
    settings.couponDiscount = s.couponDiscount != null ? clampInt(s.couponDiscount, 0, 100000000) : 10000;
    settings.couponMinSubtotal = s.couponMinSubtotal != null ? clampInt(s.couponMinSubtotal, 0, 100000000) : 90000;
    settings.couponNextDiscount = s.couponNextDiscount != null ? clampInt(s.couponNextDiscount, 0, 100000000) : 5000;
    settings.couponNextMinSubtotal = s.couponNextMinSubtotal != null ? clampInt(s.couponNextMinSubtotal, 0, 100000000) : 0;
    return settings.ready;
  }

  /* 상품 행에 붙어 있는 선착순 보너스(oripa_bonus_programs)를 다시 표 형태로 뽑습니다. */
  function bonusRowsFromDb() {
    var rows = [];
    dbRows.forEach(function (r) {
      if (r && r.bonus && r.bonus.active) {
        rows.push({
          product_id: r.id,
          total_slots: r.bonus.total_slots,
          points_per_slot: r.bonus.points_per_slot,
          awarded_slots: r.bonus.awarded_slots,
          is_active: true
        });
      }
    });
    return rows;
  }

  function saveBootCache() {
    if (mode !== "db") return false;
    try {
      return writeJson(LS_BOOT, {
        v: 1,
        ts: Date.now(),
        products: dbRows,
        settings: snapshotSettings(),
        bonus: bonusRowsFromDb(),
        dbColumns: dbColumns,
        missReady: !!missReady
      });
    } catch (e) {
      return false;   /* 용량 초과(QuotaExceededError) 등은 조용히 무시 */
    }
  }

  function restoreBootCache() {
    if (IS_ADMIN_PAGE) return false;
    var cache;
    try { cache = readJson(LS_BOOT, null); } catch (e) { return false; }
    if (!cache || typeof cache !== "object" || cache.v !== 1) return false;
    var ts = Number(cache.ts);
    if (!isFinite(ts) || ts <= 0) return false;
    var age = Date.now() - ts;
    if (age < 0 || age > BOOT_TTL_MS) return false;
    if (!Array.isArray(cache.products) || !cache.products.length) return false;
    if (!cache.settings || typeof cache.settings !== "object") return false;
    try {
      var rows = [];
      var byId = {};
      cache.products.forEach(function (r) {
        if (!r || !r.id) return;
        rows.push(r);
        byId[String(r.id)] = r;
      });
      if (!rows.length) return false;
      dbRows = rows;
      dbRowById = byId;
      dbColumns = typeof cache.dbColumns === "string" ? cache.dbColumns : "merged";
      missReady = !!cache.missReady;
      restoreSettingsSnapshot(cache.settings);
      if (Array.isArray(cache.bonus)) applyBonusPrograms(cache.bonus);
      mode = "db";
      return true;
    } catch (e) {
      /* 캐시가 깨졌으면 비우고 처음부터 다시 받습니다. */
      dbRows = [];
      dbRowById = {};
      mode = "demo";
      try { localStorage.removeItem(LS_BOOT); } catch (e2) { /* 무시 */ }
      return false;
    }
  }

  /* 캐시로 먼저 그린 뒤, 뒤에서 최신 상품·설정을 다시 받아 오면 조용히 다시 그립니다.
     실패하면 캐시 화면을 그대로 유지합니다(테스트 모드로 떨어지지 않음). */
  function revalidateFromDb() {
    var prevSettings = snapshotSettings();
    return Promise.all([
      fetchDbProducts().then(function () { return true; }, function (err) {
        if (window.console && console.warn) console.warn("[ALL PO ONE] 백그라운드 상품 최신화 실패:", err);
        return false;
      }),
      fetchSettings().then(function (ok) { return !!ok; }, function () { return false; })
    ]).then(function (res) {
      var productsOk = res[0];
      var settingsOk = res[1];
      if (!productsOk) {
        restoreSettingsSnapshot(prevSettings);
        return "cache";
      }
      if (!settingsOk) restoreSettingsSnapshot(prevSettings);
      mode = "db";
      dbError = "";
      syncCart();
      saveBootCache();
      emit("products");
      emit("settings");
      setTimeout(function () { expireNow(); }, 1500);
      return "db";
    }).catch(function (err) {
      restoreSettingsSnapshot(prevSettings);
      if (window.console && console.warn) console.warn("[ALL PO ONE] 백그라운드 최신화 실패:", err);
      return "cache";
    });
  }

  /* 백그라운드 최신화가 아직 안 끝났으면 끝날 때까지 기다리는 약속 (주문 등 실데이터가 중요한 동작 전에 사용) */
  function whenFresh() {
    if (freshPromise) return freshPromise;
    return Promise.resolve(mode);
  }

  /* ── 초기화 ───────────────────────────────────────────── */
  function init() {
    if (readyPromise) return readyPromise;
    loadProductState();

    if (!wantDb) {
      mode = "demo";
      syncCart();
      readyPromise = Promise.resolve("demo");
      return readyPromise;
    }

    /* 고객 페이지: 최근 24시간 안에 저장해 둔 캐시가 있으면 Supabase 응답을
       기다리지 않고 즉시 그 값으로 먼저 그립니다(stale-while-revalidate). */
    if (restoreBootCache()) {
      bootCacheUsed = true;
      syncCart();
      freshPromise = revalidateFromDb();
      readyPromise = Promise.resolve("db");
      return readyPromise;
    }

    syncCart();
    readyPromise = Promise.all([fetchDbProducts(), fetchSettings()])
      .then(function () {
        mode = "db";
        dbError = "";
        saveBootCache();
        emit("products");
        emit("settings");
      })
      /* 사이트를 여는 순간 10분 지난 미입금 주문을 정리합니다.
         화면을 막지 않도록 그리기가 끝난 뒤(잠시 후) 뒤에서 돌립니다. */
      .then(function () {
        setTimeout(function () { expireNow(); }, 1500);
      })
      .then(function () { return "db"; })
      .catch(function (err) {
        /* DB에 닿지 못하면 화면이 멈추지 않도록 테스트 모드로 계속 진행 */
        mode = "demo";
        dbError = (err && err.message) || "DB에 연결하지 못했습니다.";
        if (window.console && console.warn) console.warn("[ALL PO ONE] DB 연결 실패:", err);
        emit("products");
        return "demo";
      });
    return readyPromise;
  }

  function reload() {
    if (mode !== "db") {
      loadProductState();
      syncCart();
      emit("products");
      emit("orders");
      emit("settings");
      return Promise.resolve("demo");
    }
    return Promise.all([fetchDbProducts(), fetchSettings()]).then(function () {
      syncCart();
      saveBootCache();
      emit("products");
      emit("settings");
      return "db";
    });
  }

  /* ── 공개 API ─────────────────────────────────────────── */
  window.APOStore = {
    init: init,
    reload: reload,
    whenFresh: whenFresh,
    cacheUsed: function () { return bootCacheUsed; },
    mode: function () { return mode; },
    dbError: function () { return dbError; },
    isDemo: function () { return mode !== "db"; },
    configured: wantDb,

    products: products,
    allProducts: function () { return products(true); },
    getProduct: getProduct,
    bonusOf: bonusOf,
    unitOf: unitOf,
    won: won,

    cart: cartLines,
    getCart: cartLines,
    cartCount: cartCount,
    cartTotal: cartTotal,
    addToCart: addToCart,
    setQty: setQty,
    setSeats: setSeats,
    setOripaCartSeats: setOripaCartSeats,
    seatText: seatText,
    removeFromCart: removeFromCart,
    clearCart: clearCart,

    /* 바로구매 (장바구니와 별개 주문) */
    startDirectBuy: startDirectBuy,
    checkoutLines: checkoutLines,
    checkoutTotal: checkoutTotal,
    checkoutIsDirect: checkoutIsDirect,
    checkoutMode: function () { return checkoutMode; },
    setCheckoutMode: setCheckoutMode,
    clearDirect: clearDirect,

    /* 오리파 번호판 */
    getOripaBoard: getOripaBoard,
    syncOripaSeats: syncOripaSeats,
    resetOripaRound: resetOripaRound,
    restoreOripaSeat: restoreOripaSeat,
    oripaRoundStats: oripaRoundStats,
    saveOripaLineup: saveOripaLineup,

    /* 오리파 선착순 적립금 이벤트 */
    oripaBonusProgram: oripaBonusProgram,
    saveOripaBonus: saveOripaBonus,
    saveOripaHitReward: saveOripaHitReward,
    saveOripaTopHits: saveOripaTopHits,

    /* 오리파 꽝 보상 — 상품별 꽝 적립금 ON/OFF · 구당 금액 */
    missRewardReady: missRewardReady,
    missRewardOf: missRewardOf,
    oripaMissQuote: oripaMissQuote,
    orderMissInfo: orderMissInfo,
    missPointsFor: missPointsFor,

    placeOrder: placeOrder,
    payappPay: payappPay,
    payappCancel: payappCancel,
    cardPayEnabled: cardPayEnabled,
    myEarnRate: myEarnRate,
    calcEarnForLinesAt: calcEarnForLinesAt,
    lookupOrders: lookupOrders,
    listOrders: listOrders,
    setOrderStatus: setOrderStatus,
    setOrderPrizeNote: setOrderPrizeNote,
    setOripaResult: setOripaResult,
    setStock: setStock,
    setProductHidden: setProductHidden,
    reorderProducts: reorderProducts,
    saveProduct: saveProduct,
    setProductDescription: setProductDescription,
    deleteProduct: deleteProduct,
    deleteOrder: deleteOrder,
    setOrderHidden: setOrderHidden,
    awardOripaMissPoints: awardOripaMissPoints,
    uploadProductImage: uploadProductImage,
    listDepositEvents: listDepositEvents,
    dbColumns: function () { return dbColumns; },
    dbHas: dbHas,

    /* 사장님 설정 · 손님 회원 */
    requireLogin: requireLogin,
    settingsReady: settingsReady,
    setRequireLogin: setRequireLogin,

    /* 배송비 · 합배송 */
    shippingReady: shippingReady,
    shippingFee: shippingFee,
    signupBonusPoints: function () { return settings.signupBonus; },

    /* 쿠폰 (가입 즉시 5,000P / 첫주문 1만원 할인 / 쿠폰 없이 첫 주문 시 다음 주문 5천원) */
    couponReady: couponReady,
    couponEnabled: function () { return !!(settings.couponReady && settings.couponEnabled); },
    couponDiscount: function () { return Number(settings.couponDiscount) || 0; },
    couponMinSubtotal: function () { return Number(settings.couponMinSubtotal) || 0; },
    couponNextDiscount: function () { return Number(settings.couponNextDiscount) || 0; },
    couponNextMinSubtotal: function () { return Number(settings.couponNextMinSubtotal) || 0; },
    myCoupons: myCoupons,
    freeShipping: freeShipping,
    shippingQuote: shippingQuote,
    oripaReward: oripaReward,
    oripaRewardPending: oripaRewardPending,
    setOripaReward: setOripaReward,
    shippingFresh: shippingFresh,
    refreshShippingInfo: refreshShippingInfo,
    setShippingSettings: setShippingSettings,
    manWon: manWon,

    /* 적립금 */
    pointRate: pointRate,
    cardPointRate: cardPointRate,
    cardRateReady: cardRateReady,
    gradeReady: gradeReady,
    thresholdsReady: thresholdsReady,
    cardGradeRates: cardGradeRates,
    gradeThresholds: gradeThresholds,
    cardGradeRate: cardGradeRate,
    memberCardRate: memberCardRate,
    setCardGradeRates: setCardGradeRates,
    setGradeSettings: setGradeSettings,
    setMemberGrade: setMemberGrade,
    setMemberCardRate: setMemberCardRate,
    productRate: productRate,
    calcEarnForLines: calcEarnForLines,
    pointsReady: pointsReady,
    calcEarnPoints: calcEarnPoints,
    myPoints: myPoints,
    cachedPoints: cachedPoints,
    setPointRate: setPointRate,
    setCardPointRate: setCardPointRate,
    listMemberPoints: listMemberPoints,
    adjustPoints: adjustPoints,
    grantSubscriptionPoints: grantSubscriptionPoints,
    listSubscriptionGrants: listSubscriptionGrants,
    subscriptionGrantPoints: subscriptionGrantPoints,
    saveSubscriptionGrantPoints: saveSubscriptionGrantPoints,
    getMemberPointHistory: getMemberPointHistory,
    listMemberOrders: listMemberOrders,
    listBlockedPhones: listBlockedPhones,
    blockPhone: blockPhone,
    unblockPhone: unblockPhone,
    listBlockedKakao: listBlockedKakao,
    unblockKakao: unblockKakao,
    updateMemberPhone: updateMemberPhone,
    updateMemberProfile: updateMemberProfile,
    getMemberEditInfo: getMemberEditInfo,
    deleteMember: deleteMember,
    myProfile: myProfile,
    profileReady: profileReady,
    saveMyProfile: saveMyProfile,
    saveMyBirthDate: saveMyBirthDate,
    signInWithKakao: signInWithKakao,
    user: currentUser,
    userMeta: userMeta,
    displayId: displayId,
    isMemberEmail: isMemberEmail,
    signInUser: signInUser,
    signUpUser: signUpUser,
    checkPhoneAvailable: checkPhoneAvailable,
    checkNicknameAvailable: checkNicknameAvailable,
    nickname: nickname,
    nicknameProblem: nicknameProblem,
    signOutUser: signOutUser,
    saveShipping: saveShipping,
    updateProfile: updateProfile,
    myOrders: myOrders,
    cancelMyOrder: cancelMyOrder,
    cancelPendingCardOrder: cancelPendingCardOrder,
    expireNow: expireNow,
    expiresAtOf: expiresAtOf,
    TTL_MS: TTL_MS,
    TTL_CARD_MS: TTL_CARD_MS,

    /* 관리자 인증 (Supabase Auth) */
    signIn: signIn,
    signOut: signOut,
    loadSession: loadSession,
    currentUser: currentUser,
    isAdminUser: isAdminUser,
    isAdminSession: isAdminSession,

    /* 30분 채팅 이벤트 (!손) */
    chatEventState: chatEventState,
    chatEventAdminState: chatEventAdminState,
    startChatEventRound: startChatEventRound,
    setChatEventDuration: setChatEventDuration,
    setChatEventPrize: setChatEventPrize,
    setChatEventMinParticipants: setChatEventMinParticipants,
    /* v21 (2026-12-22) — 채팅 게이지 보너스 룰렛 설정 · 수동 리셋 */
    setChatEventGauge: setChatEventGauge,
    resetChatEventGauge: resetChatEventGauge,
    drawChatEventWinner: drawChatEventWinner,
    linkChatEventMember: linkChatEventMember,
    grantChatEventWinner: grantChatEventWinner,

    /* 창파나이트 출몰 이벤트 (화면 오버레이) */
    screenEventConfig: screenEventConfig,
    saveScreenEventConfig: saveScreenEventConfig,
    triggerScreenEvent: triggerScreenEvent,

    /* 상단 배너 두께 (overlay-topbar.html) */
    topbarHeight: topbarHeight,
    saveTopbarHeight: saveTopbarHeight,

    /* 채팅 이벤트 높이 (overlay-event.html) */
    eventOverlayHeight: eventOverlayHeight,
    saveEventOverlayHeight: saveEventOverlayHeight,
    deleteChatEventWinner: deleteChatEventWinner,

    /* 테스트 모드 화면 잠금 */
    unlock: demoUnlock,
    isUnlocked: demoUnlocked,
    lock: lock,

    dateBlock: ymdSeoul,
  };
})();
