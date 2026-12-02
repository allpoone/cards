// ALL PO ONE · 페이앱 웹노티(feedbackurl) 수신 → DB 반영 후 즉시 "SUCCESS"
// 이 함수는 페이앱 서버가 호출하므로 JWT 검증을 끄고(verify_jwt=false) linkval + hash 로 검증한다.
const PAYAPP_USERID = "allpoone";
const REQUEST_KEY = Deno.env.get("PAYAPP_REQUEST_KEY")!;
const LINKVAL = Deno.env.get("PAYAPP_LINKVAL")!;
const CONFIRM_SECRET = Deno.env.get("ORDER_CONFIRM_SECRET")!;

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function rpc(name: string, args: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status}: ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const ok = (body = "SUCCESS", status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok("FAIL", 405);

  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await req.text());
  } catch {
    return ok("FAIL", 400);
  }
  const g = (k: string) => form.get(k) ?? "";

  // 1) 발신자 검증: userid + linkval + hash(sha256(userid + responsedate + requestkey))
  const hashOk = (await sha256hex(PAYAPP_USERID + g("responsedate") + REQUEST_KEY)).toLowerCase() ===
    g("hash").toLowerCase();
  if (g("userid") !== PAYAPP_USERID || g("linkval") !== LINKVAL || !hashOk) {
    return ok("FAIL", 400);
  }

  const state = Number(g("pay_state"));
  const orderNo = (g("var1") || "").trim().toUpperCase();
  const mulNo = Number(g("mul_no"));
  const price = Number(g("price"));

  try {
    if (state === 4) {
      await rpc("confirm_card_payment", {
        p_order_no: orderNo,
        p_mul_no: mulNo,
        p_price: price,
        p_pay_type: Number(g("pay_type") || 0),
        p_paid_at: g("pay_date"),
        p_csturl: g("csturl") || null,
        p_secret: CONFIRM_SECRET,
      });
    } else if ([8, 32, 9, 64, 70, 71].includes(state)) {
      await rpc("cancel_card_payment", {
        p_order_no: orderNo,
        p_mul_no: mulNo,
        p_state: state,
        p_secret: CONFIRM_SECRET,
      });
    }
    // pay_state 1(요청) / 10(가상계좌 대기)은 손대지 않는다.
    return ok("SUCCESS");
  } catch (_e) {
    // 처리 실패 → FAIL 이면 페이앱이 5분 간격으로 최대 10회 다시 보낸다.
    return ok("FAIL", 500);
  }
});
