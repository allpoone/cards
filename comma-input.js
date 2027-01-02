/* ============================================================
   ALL PO ONE — comma-input.js
   ------------------------------------------------------------
   천 단위 쉼표가 붙는 금액 입력칸([data-comma]) 공용 처리.
   · 치는 동안 쉼표만 끼워 넣고, 커서는 '앞에 있던 숫자 개수'를 기준으로
     되돌려 앞·중간·뒤 어디를 고쳐도 커서가 끝으로 튀지 않습니다.
   · 커서가 쉼표 바로 뒤에 있을 때 Backspace 를 누르면 쉼표가 아니라
     쉼표 앞의 숫자를 지웁니다. (예: 5,|000 → 000)
   · 커서가 쉼표 바로 앞에 있을 때 Delete 를 누르면 쉼표가 아니라
     쉼표 뒤의 숫자를 지웁니다. (예: 5|,000 → 500)
   · 데스크톱(keydown)과 안드로이드·iOS 가상 키보드(beforeinput) 모두에서
     같은 규칙으로 동작하고, 두 이벤트가 겹쳐도 한 번만 지웁니다.
   · 안드로이드 Chrome·삼성 인터넷처럼 keydown 이 Unidentified(229) 로 오고
     beforeinput 이 cancelable:false 로 와서 기본 삭제를 막을 수 없는 환경에서는
     브라우저가 먼저 쉼표를 지워 버립니다. 그 경우를 대비해 입력칸마다
     '직전 상태'(el.__apoCommaPrev = { value, start, end })를 늘 최신으로 남겨 두고,
     뒤따라 오는 input 에서 '쉼표 한 글자만 사라졌다'를 알아채 쉼표 너머의
     숫자 하나를 대신 지우고 다시 포맷합니다. (input 폴백)
   · data-comma="normalize" 인 칸은 입력 중에도 앞자리 0을 정리합니다
     (주문서 적립금 사용칸). 나머지 칸은 친 숫자를 그대로 두고
     칸을 벗어날 때(blur) 앞자리 0을 정리합니다.
   ============================================================ */
(function () {
  "use strict";

  var SELECTOR = "[data-comma]";

  function digitsOnly(s) {
    return String(s == null ? "" : s).replace(/[^0-9]/g, "");
  }

  function groupDigits(d) {
    return String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function isNegative(s) {
    return /^\s*-/.test(String(s == null ? "" : s));
  }

  function countDigits(s) {
    return digitsOnly(s).length;
  }

  /* opts.normalize → 앞자리 0을 정리(칸을 벗어날 때 · normalize 칸).
     아니면 사용자가 친 숫자는 하나도 합치지 않고 쉼표만 끼워 넣습니다.
     예) "30,000" 에서 앞의 "30" 을 지우면 "000" 이 그대로 남아
         이어서 "25" 를 치면 "25,000" 이 됩니다. */
  function formatText(raw, opts) {
    var neg = isNegative(raw);
    var d = digitsOnly(raw);
    if (d === "") return neg ? "-" : "";
    if (opts && opts.normalize) d = String(Number(d));
    return (neg ? "-" : "") + groupDigits(d);
  }

  function normalizeMode(el) {
    return !!(el && el.getAttribute && el.getAttribute("data-comma") === "normalize");
  }

  function useNormalize(el, opts) {
    if (opts && opts.normalize != null) return !!opts.normalize;
    return normalizeMode(el);
  }

  /* next 문자열에서 '앞에서 센 숫자 개수'가 digitIdx 인 자리의 위치. */
  function caretForDigitIndex(text, digitIdx) {
    if (digitIdx <= 0) return 0;
    var pos = 0;
    var seen = 0;
    while (pos < text.length && seen < digitIdx) {
      if (/[0-9]/.test(text.charAt(pos))) seen++;
      pos++;
    }
    return pos;
  }

  /* 값을 다시 쓰고 커서를 숫자 개수 자리에 둡니다. */
  function writeValue(el, next, digitIdx) {
    el.value = next;
    var pos = caretForDigitIndex(next, digitIdx);
    try { el.setSelectionRange(pos, pos); } catch (e) { /* 입력칸이 아니면 무시 */ }
  }

  /* ── 직전 상태(__apoCommaPrev) ────────────────────────────────
     브라우저가 값을 바꾸기 전의 값·커서를 늘 최신으로 남겨 둡니다.
     focus · 클릭 · 손가락 뗌 · 키 뗌 · 캐럿 이동(selectionchange) ·
     input 처리 직후마다 갱신합니다. */
  function syncPrev(el, opts) {
    if (!isField(el)) return;
    var v = String(el.value == null ? "" : el.value);
    var s = el.selectionStart;
    var t = el.selectionEnd;
    if (s == null || t == null) return;
    var prev = el.__apoCommaPrev;
    /* 값이 '직전 값에서 쉼표 한 글자만 사라진 모양'이면 브라우저가 방금 쉼표를
       지우고 input 이 곧 올 수 있는 상태이므로 예전 직전 상태를 지켜 둡니다. */
    if (opts && opts.protect && prev && commaRemovedKind(v, prev)) return;
    el.__apoCommaPrev = { value: v, start: s, end: t };
  }

  /* 입력칸마다 '직전 상태'를 갱신할 때 쓰는 이벤트. */
  function onCaretMove(e) {
    var t = e && e.target;
    if (!isField(t)) return;
    var type = e.type;
    var protect = type === "selectionchange" || type === "pointerup" || type === "click" || type === "keyup";
    syncPrev(t, { protect: protect });
  }

  function onSelectionChange() {
    var el = document.activeElement;
    if (isField(el)) syncPrev(el, { protect: true });
  }

  /* 값 v 가 직전 상태 prev 에서 '커서 옆 쉼표 한 글자만' 사라진 모양인지.
     뒤로 지우기(Backspace)면 -1, 앞으로 지우기(Delete)면 1, 아니면 0. */
  function commaRemovedKind(v, prev) {
    if (!prev || typeof prev.value !== "string") return 0;
    var pv = prev.value;
    if (v === pv) return 0;
    var s = prev.start;
    if (s == null || s !== prev.end) return 0;
    if (s > 0 && pv.charAt(s - 1) === "," && v === pv.slice(0, s - 1) + pv.slice(s)) return -1;
    if (s < pv.length && pv.charAt(s) === "," && v === pv.slice(0, s) + pv.slice(s + 1)) return 1;
    return 0;
  }

  /* 안드로이드처럼 기본 삭제를 취소할 수 없어 브라우저가 먼저 쉼표를 지워 버린
     경우를 직전 상태와 비교해 바로잡습니다. 쉼표가 아니라 그 너머의 숫자 하나를
     지우고 천 단위 쉼표를 다시 붙입니다. (예: 5,|000 → 000 / 12,|345 → 1,345)
     실제로 지웠으면 true. */
  function tryCommaDeleteFallback(el, inputType, opts) {
    var prev = el.__apoCommaPrev;
    if (!prev || typeof prev.value !== "string") return false;
    var pv = prev.value;
    var s = prev.start;
    if (s == null || s !== prev.end) return false;
    var raw = String(el.value == null ? "" : el.value);

    var eff = commaRemovedKind(raw, prev); /* 정확히 커서 옆 쉼표 한 글자만 사라진 경우 */
    if (!eff) {
      /* 모양이 조금 달라도 '지우기' 입력이고 숫자 개수가 그대로(쉼표만 하나 줄음)라면
         브라우저가 쉼표를 지운 것으로 봅니다. */
      var it = inputType || "";
      var dir = it === "deleteContentBackward" ? -1 : (it === "deleteContentForward" ? 1 : 0);
      if (!dir) return false;
      if (raw.length !== pv.length - 1 || countDigits(raw) !== countDigits(pv)) return false;
      if (dir < 0 && s > 0 && pv.charAt(s - 1) === ",") eff = -1;
      else if (dir > 0 && s < pv.length && pv.charAt(s) === ",") eff = 1;
      else return false;
    }

    var digits = digitsOnly(pv);
    var di = countDigits(pv.slice(0, s)); /* 커서 앞 숫자 개수 */
    var kill = eff < 0 ? di - 1 : di;     /* 지울 숫자 자리 */
    if (kill < 0 || kill >= digits.length) return false;
    var rest = digits.slice(0, kill) + digits.slice(kill + 1);
    var neg = isNegative(pv);
    var next = rest === "" ? "" : formatText((neg ? "-" : "") + rest, { normalize: useNormalize(el, opts) });
    writeValue(el, next, eff < 0 ? di - 1 : di);
    syncPrev(el);
    notifyInput(el);
    return true;
  }

  /* 값이 바뀐 뒤 다른 입력 리스너(미리보기·합계 계산 등)가 곧바로 돌도록 input 이벤트를 알립니다.
     (프로그램으로 value 만 바꾸면 input 이벤트가 나지 않기 때문) */
  function notifyInput(el) {
    var ev;
    try {
      ev = new Event("input", { bubbles: true });
    } catch (err) {
      ev = document.createEvent("Event");
      ev.initEvent("input", true, false);
    }
    try { ev.__apoCommaManual = true; } catch (err2) { /* 무시 */ }
    try { el.dispatchEvent(ev); } catch (err3) { /* 무시 */ }
  }

  /* [data-comma] 입력칸에 쉼표를 붙입니다.
     normalize 를 주면(칸을 벗어날 때) 앞자리 0까지 정리합니다.
     값이 바뀌었으면 true. */
  function format(el, opts) {
    if (!el) return false;
    /* 브라우저가 쉼표만 먼저 지워 둔 값이면(취소 불가 삭제 직후), 다른 input 리스너가
       format 을 먼저 불러도 여기서 숫자 하나를 지워 바로잡습니다. */
    if (tryCommaDeleteFallback(el, "", opts)) return true;
    var before = el.value;
    if (before == null || before === "") return false;
    var next = formatText(before, { normalize: useNormalize(el, opts) });
    if (next === before) return false;
    var caret = el.selectionStart;
    /* 커서 위치를 읽을 수 없는 입력칸은 값을 다시 쓰지 않습니다(다시 쓰면 커서가 끝으로 튐). */
    if (caret == null) return false;
    var digitsBefore = countDigits(before.slice(0, caret));
    writeValue(el, next, digitsBefore);
    syncPrev(el);
    return true;
  }

  /* 지금 커서(선택 영역 없음)가 쉼표에 닿아 있는지.
     dir = -1: 커서 바로 앞이 쉼표 / dir = +1: 커서 바로 뒤가 쉼표 */
  function commaAtCaret(el, dir) {
    var v = String(el.value == null ? "" : el.value);
    var s = el.selectionStart;
    var t = el.selectionEnd;
    if (s == null || t == null || s !== t) return false;
    if (dir < 0) return s > 0 && v.charAt(s - 1) === ",";
    return s < v.length && v.charAt(s) === ",";
  }

  /* 커서가 쉼표에 닿아 있을 때, 쉼표 대신 그 너머의 숫자 하나를 지우고 다시 포맷합니다.
     실제로 지웠으면 true. */
  function deleteDigitBeyondComma(el, dir, opts) {
    if (!commaAtCaret(el, dir)) return false;
    var v = String(el.value == null ? "" : el.value);
    var s = el.selectionStart;
    var digits = digitsOnly(v);
    var di = countDigits(v.slice(0, s));
    var kill = dir < 0 ? di - 1 : di;
    if (kill < 0 || kill >= digits.length) return false;
    var rest = digits.slice(0, kill) + digits.slice(kill + 1);
    var neg = isNegative(v);
    var next = rest === "" ? "" : formatText((neg ? "-" : "") + rest, { normalize: useNormalize(el, opts) });
    /* 지운 숫자 자리에 커서를 둡니다(Backspace 는 그 앞, Delete 는 그 자리). */
    writeValue(el, next, dir < 0 ? di - 1 : di);
    syncPrev(el);
    notifyInput(el);
    return true;
  }

  /* 같은 키 입력이 keydown · beforeinput · input 으로 겹쳐 와도 한 번만 지우도록 표시.
     이번 이벤트 처리(한 태스크)가 끝나면 바로 지워, 다음 키 입력을 가로채지 않습니다. */
  function markHandled(el) {
    var ts = Date.now();
    el.__apoCommaKeyHandled = true;
    el.__apoCommaKeyTs = ts;
    setTimeout(function () {
      if (el.__apoCommaKeyTs === ts) el.__apoCommaKeyHandled = false;
    }, 0);
  }

  function isField(t) {
    return !!(t && t.nodeType === 1 && t.matches && t.matches(SELECTOR));
  }

  /* keydown 의 키 → 방향. 안드로이드 구형 크롬처럼 key 가 Unidentified 여도
     keyCode 로 Backspace(8)·Delete(46) 를 알아봅니다. */
  function keyDir(e) {
    var k = e.key;
    if (k === "Backspace") return -1;
    if (k === "Delete" || k === "Del") return 1;
    if ((k == null || k === "" || k === "Unidentified") && e.keyCode === 8) return -1;
    if ((k == null || k === "" || k === "Unidentified") && e.keyCode === 46) return 1;
    return 0;
  }

  function onKeydown(e) {
    var el = e.target;
    if (!isField(el)) return;
    /* 이번 키 입력은 새로 판단합니다 — 앞 키 입력의 중복 방지 표시는 지웁니다. */
    el.__apoCommaKeyHandled = false;
    if (e.isComposing) return;
    /* Ctrl+Backspace 같은 단어 단위 삭제 등은 손대지 않습니다. */
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var dir = keyDir(e);
    if (!dir) return;
    if (!commaAtCaret(el, dir)) return;
    if (deleteDigitBeyondComma(el, dir)) {
      /* 브라우저가 쉼표를 지우는 기본 동작을 막습니다. */
      e.preventDefault();
      /* 같은 키 입력으로 beforeinput 이 한 번 더 오더라도 두 번 지우지 않습니다. */
      markHandled(el);
    }
  }

  function onBeforeInput(e) {
    var el = e.target;
    if (!isField(el)) return;
    var it = e.inputType;
    var dir = it === "deleteContentBackward" ? -1 : (it === "deleteContentForward" ? 1 : 0);
    if (!dir) return;
    /* 안드로이드·iOS 가상 키보드는 글자를 조합 중(e.isComposing)이라고 알려 오면서
       지우기를 보내기도 합니다. 숫자 입력칸이라 조합 중이어도 커서 옆 쉼표를 건너뛰어
       숫자를 지우는 편이 맞아 여기서는 isComposing 을 가리지 않습니다. */
    /* keydown 에서 이미 지운 삭제라면 브라우저 기본 삭제만 막고 끝냅니다.
       (아주 오래 지난 표시는 이번 키와 상관없는 이벤트이므로 그냥 지웁니다.) */
    if (el.__apoCommaKeyHandled) {
      el.__apoCommaKeyHandled = false;
      if (Date.now() - (el.__apoCommaKeyTs || 0) < 250) {
        if (e.cancelable) e.preventDefault();
        return;
      }
    }
    /* 이 이벤트는 브라우저가 값을 바꾸기 직전에 옵니다 — 지금 값을 직전 상태로 남겨
       두어야, 취소할 수 없는 삭제(cancelable:false) 뒤에 오는 input 에서 쉼표가
       사라진 것을 알아챌 수 있습니다. */
    syncPrev(el);
    if (!commaAtCaret(el, dir)) return;
    /* 기본 삭제를 취소할 수 없는 환경이면 여기서는 표시를 세우지도, 손대지도 않고
       input 폴백이 반드시 처리하게 둡니다. */
    if (e.cancelable === false) return;
    e.preventDefault();
    /* beforeinput 에서 지운 경우에도 직전 상태·값이 이미 새 값으로 갱신되므로,
       뒤따라 오는 input 은 "쉼표가 사라진 모양"이 아니라 지우지 않습니다. */
    deleteDigitBeyondComma(el, dir);
  }

  function onInput(e) {
    var el = e.target;
    if (!isField(el)) return;
    if (e.__apoCommaManual) { syncPrev(el); return; } /* 위에서 직접 지우고 알린 input */

    /* keydown·beforeinput(cancelable:true) 에서 이미 지운 삭제라면 뒤따라 오는 input 으로
       또 지우지 않습니다. */
    if (el.__apoCommaKeyHandled) {
      var recent = Date.now() - (el.__apoCommaKeyTs || 0) < 250;
      el.__apoCommaKeyHandled = false;
      if (recent) { syncPrev(el); return; }
    }

    /* 안드로이드 취소 불가(cancelable:false) 삭제 등 — 브라우저가 쉼표를 먼저 지워 버린
       경우를 직전 상태와 비교해 되돌립니다. */
    if (tryCommaDeleteFallback(el, e.inputType || "", null)) { syncPrev(el); return; }

    if (e.isComposing) { syncPrev(el); return; } /* 한글 조합 중에는 값을 다시 쓰지 않음 */
    format(el);
    syncPrev(el);
  }

  function onBlur(e) {
    var el = e.target;
    if (!isField(el)) return;
    format(el, { normalize: true });
    syncPrev(el);
  }

  function install() {
    if (typeof document === "undefined" || document.__apoCommaInputInstalled) return;
    document.__apoCommaInputInstalled = true;
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("beforeinput", onBeforeInput, true);
    document.addEventListener("input", onInput, false);
    document.addEventListener("blur", onBlur, true);
    /* 직전 상태(__apoCommaPrev)를 늘 최신으로 유지하는 이벤트들 */
    document.addEventListener("selectionchange", onSelectionChange, false);
    document.addEventListener("focus", onCaretMove, true);
    document.addEventListener("click", onCaretMove, true);
    document.addEventListener("pointerup", onCaretMove, true);
    document.addEventListener("keyup", onCaretMove, true);
  }

  window.APOCommaInput = {
    format: format,
    formatText: formatText,
    deleteBeyondComma: function (el, dir, opts) { return deleteDigitBeyondComma(el, dir, opts); },
    install: install
  };
  install();
})();
