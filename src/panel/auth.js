// Panel güvenliği: şifre özeti (scrypt), çerezler, CSRF karşılaştırma, giriş deneme sınırı.
const crypto = require("crypto");

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

function scrypt(password, salt, { N, r, p, keylen }) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, keylen, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("hex")}$${key.toString("hex")}`;
}

// Kullanıcı yoksa da aynı süre harcansın diye sahte bir özetle karşılaştırılır
const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${"00".repeat(16)}$${"00".repeat(64)}`;

async function verifyPassword(password, stored) {
  const parts = String(stored || DUMMY_HASH).split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, saltHex, keyHex] = parts;
  const expected = Buffer.from(keyHex, "hex");
  const key = await scrypt(String(password), Buffer.from(saltHex, "hex"), { N: +N, r: +r, p: +p, keylen: expected.length });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

function cookie(name, value, { maxAgeSec, secure }) {
  return [
    `${name}=${value}`,
    "Path=/panel",
    "HttpOnly",
    "SameSite=Lax",
    secure ? "Secure" : null,
    maxAgeSec != null ? `Max-Age=${maxAgeSec}` : null,
  ]
    .filter(Boolean)
    .join("; ");
}

// Bellek içi deneme sınırı: pencere içinde en fazla `max` başarısız deneme
function createLimiter({ max = 5, windowMs = 15 * 60 * 1000 } = {}) {
  const hits = new Map();
  const recent = (key, now) => (hits.get(key) || []).filter((t) => now - t < windowMs);
  return {
    blocked(key, now) {
      const a = recent(key, now);
      if (a.length) hits.set(key, a);
      else hits.delete(key);
      return a.length >= max;
    },
    fail(key, now) {
      const a = recent(key, now);
      a.push(now);
      hits.set(key, a);
      if (hits.size > 10000) for (const k of hits.keys()) if (!recent(k, now).length) hits.delete(k);
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

// İstemci IP'si: vekil sunucu arkasında X-Forwarded-For'un ilk adresi
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xff || (req.socket && req.socket.remoteAddress) || "?";
}

module.exports = { hashPassword, verifyPassword, safeEqual, parseCookies, cookie, createLimiter, clientIp, MIN_PASSWORD, MAX_PASSWORD };
