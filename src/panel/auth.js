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
    // Önceden sayılmış bir denemeyi geri al (başarılı giriş)
    undo(key, at) {
      const a = hits.get(key);
      if (!a) return;
      const i = a.lastIndexOf(at);
      if (i >= 0) a.splice(i, 1);
      if (!a.length) hits.delete(key);
    },
  };
}

// İstemci IP'si: vekil sunucu (Traefik) gerçek istemci adresini X-Forwarded-For'un SONUNA ekler.
// İlk adres istemcinin kendi yazdığı değer olabilir (sahte), bu yüzden sondan sayılır.
// Önde birden fazla güvenilir vekil varsa (ör. CDN + Traefik) PANEL_PROXY_HOPS ile artırılır.
function clientIp(req, hops = Number(process.env.PANEL_PROXY_HOPS) || 1) {
  const list = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const ip = list.length ? list[Math.max(0, list.length - hops)] : "";
  return ip || (req.socket && req.socket.remoteAddress) || "?";
}

// Kayıtlar için kısaltılmış IP (KVKK): IPv4 ilk 3 bölüm + ".x", IPv6 ilk 3 grup + ":x"
function maskIp(ip) {
  let s = String(ip || "").trim();
  if (!s || s === "?") return "bilinmiyor";
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i.exec(s);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.x`;
  if (s.includes(":")) {
    s = s.replace(/%.*$/, "");
    const [head, tail = ""] = s.split("::");
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    const groups = s.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
    return `${groups.slice(0, 3).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}:x`;
  }
  return "bilinmiyor";
}

module.exports = { maskIp, hashPassword, verifyPassword, safeEqual, parseCookies, cookie, createLimiter, clientIp, MIN_PASSWORD, MAX_PASSWORD };
