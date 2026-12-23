// PayTR iFrame API istemcisi (harici paket yok: node:crypto + yerleşik fetch).
// Kaynak: https://dev.paytr.com/iframe-api (1. Adım: token, 2. Adım: Bildirim URL).
// Gizli değerler (mağaza anahtarı ve tuzu) yalnızca ortam değişkenlerinde durur; PayTR'ye gönderilmez, kayda yazılmaz.
// Token, özet (hash), e-posta, ad, telefon ve adres hiçbir zaman kayda yazılmaz (KVKK).
const crypto = require("crypto");

const TOKEN_URL = "https://www.paytr.com/odeme/api/get-token";
const IFRAME_BASE = "https://www.paytr.com/odeme/guvenli/";
const RESIZER_URL = "https://www.paytr.com/js/iframeResizer.min.js";
const TIMEOUT_MS = 10000;
const TIMEOUT_LIMIT_MIN = 30; // PayTR'nin varsayılanı; ödeme sayfası bu süre sonunda kapanır

// PAYTR_MERCHANT_ID, PAYTR_MERCHANT_KEY ve PAYTR_MERCHANT_SALT'ın üçü de yoksa özellik tamamen kapalıdır (null)
function config(env = process.env) {
  const v = (k) => String(env[k] ?? "").trim();
  const merchantId = v("PAYTR_MERCHANT_ID");
  const merchantKey = v("PAYTR_MERCHANT_KEY");
  const merchantSalt = v("PAYTR_MERCHANT_SALT");
  if (!merchantId || !merchantKey || !merchantSalt) return null;
  return {
    merchantId,
    merchantKey,
    merchantSalt,
    testMode: v("PAYTR_TEST_MODE") === "0" ? "0" : "1", // varsayılan test
    debug: v("PAYTR_DEBUG") === "1" ? "1" : "0",
  };
}

const hmac = (key, s) => crypto.createHmac("sha256", key).update(s, "utf8").digest("base64");

// Kuruş -> PayTR sepetindeki "478.80" biçimi
const tl = (kurus) => `${Math.floor(kurus / 100)}.${String(kurus % 100).padStart(2, "0")}`;

// user_basket: [[ad, birim fiyat (TL metni), adet], ...] JSON'unun base64'ü
const basket = (items) => Buffer.from(JSON.stringify(items.map(([name, kurus, qty]) => [String(name), tl(kurus), qty])), "utf8").toString("base64");

// paytr_token = base64(HMAC-SHA256(merchant_id+user_ip+merchant_oid+email+payment_amount+user_basket+no_installment+max_installment+currency+test_mode + merchant_salt, merchant_key))
function tokenHash(f, cfg) {
  const s = [f.merchant_id, f.user_ip, f.merchant_oid, f.email, f.payment_amount, f.user_basket, f.no_installment, f.max_installment, f.currency, f.test_mode].join("");
  return hmac(cfg.merchantKey, s + cfg.merchantSalt);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Bildirim: hash = base64(HMAC-SHA256(merchant_oid + merchant_salt + status + total_amount, merchant_key))
function verifyCallback(body, cfg) {
  const { merchant_oid: oid, status, total_amount: total, hash } = body || {};
  if (typeof oid !== "string" || typeof status !== "string" || typeof total !== "string" || typeof hash !== "string" || !hash) return false;
  return safeEqual(hmac(cfg.merchantKey, oid + cfg.merchantSalt + status + total), hash);
}

// Benzersiz sipariş numarası (PayTR: en fazla 64 karakter, yalnızca harf ve rakam)
const newOid = (businessId, nowMs) => `DS${Number(businessId)}T${nowMs.toString(36).toUpperCase()}${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

const iframeUrl = (token) => IFRAME_BASE + encodeURIComponent(token);

const FRIENDLY = "Ödeme sayfası şu an açılamadı. Lütfen birkaç dakika sonra tekrar deneyin; sorun sürerse bizimle iletişime geçin.";

// 1. Adım: iframe token'ı. Dönüş: { ok: true, token } ya da { ok: false, code, message, reason? }
async function requestToken(p, cfg, { fetch = globalThis.fetch } = {}) {
  const f = {
    merchant_id: cfg.merchantId,
    user_ip: String(p.userIp),
    merchant_oid: p.merchantOid,
    email: p.email,
    payment_amount: String(p.amountKurus),
    user_basket: basket(p.items),
    no_installment: "1",
    max_installment: "0",
    currency: "TL",
    test_mode: cfg.testMode,
  };
  const form = new URLSearchParams({
    ...f,
    paytr_token: tokenHash(f, cfg),
    debug_on: cfg.debug,
    timeout_limit: String(TIMEOUT_LIMIT_MIN),
    lang: "tr",
    user_name: p.userName,
    user_address: p.userAddress,
    user_phone: p.userPhone,
    merchant_ok_url: p.okUrl,
    merchant_fail_url: p.failUrl,
  });
  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, code: "ag_hatasi", message: FRIENDLY };
  }
  if (!res.ok) return { ok: false, code: `http_${res.status}`, message: FRIENDLY };
  let j;
  try {
    j = await res.json();
  } catch {
    return { ok: false, code: "bozuk_cevap", message: FRIENDLY };
  }
  if (j && j.status === "success" && typeof j.token === "string" && j.token) return { ok: true, token: j.token };
  // reason yalnızca PAYTR_DEBUG=1 iken yöneticinin görmesi için döner; kişisel veri içermez ama kayda tamamı yazılmaz
  return { ok: false, code: "paytr_failed", message: FRIENDLY, reason: j && typeof j.reason === "string" ? j.reason.slice(0, 200) : undefined };
}

module.exports = { config, tl, basket, tokenHash, verifyCallback, requestToken, newOid, iframeUrl, safeEqual, TOKEN_URL, RESIZER_URL, TIMEOUT_LIMIT_MIN };
