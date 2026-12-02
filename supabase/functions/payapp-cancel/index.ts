// ALL PO ONE · 관리자 카드결제 취소 (paycancel)
// 관리자 JWT(app_metadata.role = 'admin')만 호출할 수 있다.
const PAYAPP_API = "https://api.payapp.kr/oapi/v2";
const PAYAPP_USERID = "allpoone";
const REQUEST_KEY = Deno.env.get("PAYAPP_REQUEST_KEY")!;
const LINKKEY = Deno.env.get("PAYAPP_LINKKEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const ALLOWED_ORIGINS = ["https://allpoone.github.io", "http://localhost:8000"];

function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}
const json = (b: unknown, s = 200, origin: string | null = null) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { "content-type": "application/json; charset=utf-8", ...cors(origin) },
  });

async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 페이앱은 요청일시를 한국 시간(±15분)으로 본다.
function kstStamp() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds())
  );
}

async function sbGet(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405, origin);

  const auth = req.headers.get("authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return json({ ok: false, error: "로그인이 필요합니다." }, 401, origin);
  }
  // 관리자 확인
  const meRes = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: auth },
  });
  if (!meRes.ok) return json({ ok: false, error: "로그인이 필요합니다." }, 401, origin);
  const me = await meRes.json();
  if (!(me && me.app_metadata && me.app_metadata.role === "admin")) {
    return json({ ok: false, error: "관리자만 취소할 수 있습니다." }, 403, origin);
  }

  let orderNo = "";
  let memo = "";
  try {
    const body = await req.json();
    orderNo = String(body.order_no ?? "").trim().toUpperCase();
    memo = String(body.memo ?? "").trim();
  } catch {
    return json({ ok: false, error: "잘못된 요청입니다." }, 400, origin);
  }
  if (!orderNo) return json({ ok: false, error: "주문번호가 없습니다." }, 400, origin);

  try {
    const rows = await sbGet(
      `orders?order_no=eq.${encodeURIComponent(orderNo)}&select=order_no,status,payment_method,payapp_mul_no,total_amount&limit=1`,
    );
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order) return json({ ok: false, error: "주문을 찾지 못했습니다." }, 404, origin);
    if ((order.payment_method || "bank") !== "card") {
      return json({ ok: false, error: "카드결제 주문이 아닙니다." }, 400, origin);
    }
    if (!order.payapp_mul_no) {
      return json({ ok: false, error: "페이앱 결제요청번호가 없습니다." }, 400, origin);
    }
    if (order.status === "cancelled") {
      return json({ ok: true, already: true, order_no: order.order_no }, 200, origin);
    }

    const requestdate = kstStamp();
    const hash = await sha256hex(PAYAPP_USERID + requestdate + REQUEST_KEY);
    const params = new URLSearchParams({
      cmd: "paycancel",
      userid: PAYAPP_USERID,
      linkkey: LINKKEY,
      requestdate,
      hash,
      mul_no: String(order.payapp_mul_no),
      cancelmemo: (memo || "ALL PO ONE 관리자 취소").slice(0, 200),
    });
    if (order.status === "pending_payment") params.set("cancelmode", "ready");

    const res = await fetch(PAYAPP_API, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: params,
    });
    const parsed = new URLSearchParams(await res.text());
    if (parsed.get("state") !== "1") {
      return json(
        {
          ok: false,
          error: parsed.get("errorMessage") || "페이앱 취소에 실패했습니다.",
          errno: parsed.get("errorCode") || "",
        },
        502,
        origin,
      );
    }
    return json({ ok: true, order_no: order.order_no, mul_no: order.payapp_mul_no }, 200, origin);
  } catch (_e) {
    return json({ ok: false, error: "취소 처리 중 오류가 발생했습니다." }, 500, origin);
  }
});
