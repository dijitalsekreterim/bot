// WhatsApp Flows için imzalı flow_token: içinde işletme id'si ve müşteri anahtarı, HMAC-SHA256 ile imzalı.
// Sunucu yalnızca kendi ürettiği (imzası tutan, süresi geçmemiş) token'ları kabul eder.
// Gizli anahtar /app/data altındaki dosyadan gelir (src/flows.js loadKeys); repoya ve kayıtlara yazılmaz.
const crypto = require("crypto");

const TTL_MS = 24 * 60 * 60 * 1000;
let SECRET = null;

const configure = (secret) => { SECRET = secret ? String(secret) : null; };
const ready = () => !!SECRET;
const sign = (secret, body) => crypto.createHmac("sha256", secret).update(body).digest("base64url");

function makeToken(businessId, customerKey, nowMs, secret = SECRET) {
  if (!secret) throw new Error("flow_token anahtarı yok");
  const body = ["v1", String(businessId), Buffer.from(String(customerKey)).toString("base64url"), String(nowMs + TTL_MS), crypto.randomBytes(6).toString("base64url")].join(".");
  return `${body}.${sign(secret, body)}`;
}

// Geçerliyse { businessId, customerKey, expMs }, değilse null
function verifyToken(token, nowMs, secret = SECRET) {
  if (!secret || typeof token !== "string" || token.length > 600) return null;
  const parts = token.split(".");
  if (parts.length !== 6 || parts[0] !== "v1") return null;
  const body = parts.slice(0, 5).join(".");
  const want = Buffer.from(sign(secret, body));
  const got = Buffer.from(parts[5]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const businessId = Number(parts[1]);
  const expMs = Number(parts[3]);
  if (!Number.isSafeInteger(businessId) || businessId <= 0 || !Number.isFinite(expMs) || expMs <= nowMs) return null;
  const customerKey = Buffer.from(parts[2], "base64url").toString("utf8");
  if (!customerKey) return null;
  return { businessId, customerKey, expMs };
}

module.exports = { configure, ready, makeToken, verifyToken, TTL_MS };
