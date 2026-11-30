// ALL PO ONE · 페이앱 결제요청 생성 (buyer → payurl)
// 공개 저장소에 있어도 안전한 코드만 둔다. 실제 키는 Supabase Edge Function 시크릿에만 있다.
const PAYAPP_API = "https://api.payapp.kr/oapi/v2";
const PAYAPP_USERID = "allpoone";
const SITE_URL = "https://allpoone.github.io/cards/";
const ALLOWED_ORIGINS = [
  "https://allpoone.github.io",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
];

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...cors(origin) },
  });
}

const digits = (s: unknown) => String(s ?? "").replace(/[^0-9]/g, "");

async function sbGet(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: "application/json" },
  });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${await r.text()}`);
  return await r.json();
}

async function sbPatch(path: string, body: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    method: "PATCH",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`supabase patch ${r.status}: ${await r.text()}`);
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405, origin);

  let orderNo = "";
  let phone = "";
  try {
    const body = await req.json();
    orderNo = String(body.order_no ?? "").trim().toUpperCase();
    phone = digits(body.phone);
  } catch {
    return json({ ok: false, error: "잘못된 요청입니다." }, 400, origin);
  }
  if (!orderNo) return json({ ok: false, error: "주문번호가 없습니다." }, 400, origin);

  try {
    const rows = await sbGet(
      `orders?order_no=eq.${encodeURIComponent(orderNo)}` +
        `&select=id,order_no,status,total_amount,phone,customer_name,payment_method,payapp_mul_no&limit=1`,
    );
    const order = Array.isArray(rows) ? rows[0] : null;
    if (!order) return json({ ok: false, error: "주문을 찾지 못했습니다." }, 404, origin);
    if ((order.payment_method || "bank") !== "card") {
      return json({ ok: false, error: "카드결제 주문이 아닙니다." }, 400, origin);
    }
    if (order.status !== "pending_payment") {
      return json({ ok: false, error: "이미 처리된 주문입니다. (" + order.status + ")" }, 400, origin);
    }
    if (!phone || digits(order.phone) !== phone) {
      return json({ ok: false, error: "주문 연락처와 일치하지 않습니다." }, 403, origin);
    }
    const amount = Number(order.total_amount) || 0;
    if (amount < 1000) {
      return json({ ok: false, error: "카드결제는 1,000원 이상만 가능합니다. 계좌이체를 이용해 주세요." }, 400, origin);
    }

    const items = await sbGet(`order_items?order_id=eq.${order.id}&select=product_name,qty&order=id.asc`);
    let goodname = "ALL PO ONE";
    if (Array.isArray(items) && items.length) {
      const first = String(items[0].product_name || "상품");
      goodname = items.length > 1 ? `${first} 외 ${items.length - 1}건` : first;
    }
    goodname = `${goodname}`.slice(0, 60);

    const params = new URLSearchParams({
      cmd: "payrequest",
      userid: PAYAPP_USERID,
      shopname: "ALL PO ONE",
      goodname,
      price: String(amount),
      recvphone: digits(order.phone),
      smsuse: "n",
      feedbackurl: `${SB_URL}/functions/v1/payapp-feedback`,
      returnurl: `${SITE_URL}?paid=${encodeURIComponent(order.order_no)}`,
      var1: order.order_no,
      var2: order.id,
      openpaytype: "card,kakaopay,naverpay,tosspay",
      checkretry: "y",
    });

    const res = await fetch(PAYAPP_API, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: params,
    });
    const parsed = new URLSearchParams(await res.text());
    const state = parsed.get("state");
    if (state !== "1") {
      return json(
        {
          ok: false,
          error: parsed.get("errorMessage") || "결제 요청을 만들지 못했습니다.",
          errno: parsed.get("errorCode") || parsed.get("errno") || "",
        },
        502,
        origin,
      );
    }
    const mulNo = Number(parsed.get("mul_no"));
    await sbPatch(`orders?id=eq.${order.id}`, { payapp_mul_no: mulNo });

    return json(
      { ok: true, payurl: parsed.get("payurl"), qrurl: parsed.get("qrurl"), mul_no: mulNo, order_no: order.order_no },
      200,
      origin,
    );
  } catch (e) {
    return json({ ok: false, error: "결제 요청 중 오류가 발생했습니다." }, 500, origin);
  }
});
