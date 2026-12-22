// Google Takvim bağlantısı (isteğe bağlı). İşletme sahibi kendi Google Takvim'ini panelden bağlar:
// - randevular Google Takvim'e eklenir / güncellenir / silinir (kuyruk ve yeniden deneme; Google'ın arızası randevuyu engellemez),
// - Google Takvim'deki dolu saatlerde bot randevu vermez (freeBusy, işletme başına 2 dakikalık önbellek).
// Müşteri bunu hiç görmez. SDK ve yeni paket yok: OAuth 2.0 (yetki kodu + PKCE, çevrimdışı erişim) ve Calendar REST API, fetch ile.
// GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI ve TOKEN_ENC_KEY girilmemişse özellik tamamen gizlidir.
// KVKK: belirteçler AES-256-GCM ile şifreli saklanır; belirteç, etkinlik içeriği ya da müşteri bilgisi kayda yazılmaz;
// etkinlikte telefon yok, varsayılan olarak müşteri adının yalnızca baş harfi. Her sorgu işletmeyle sınırlıdır.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const crypto = require("crypto");
const { DAY_MS, startOfLocalDay } = require("./time");

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";
const SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.freebusy"];
const STATE_TTL_MS = 10 * 60 * 1000;
const BUSY_TTL_MS = 2 * 60 * 1000;
const MAX_TRIES = 5;
const TIMEOUT_MS = 8000;

const cfg = { fetch: (...a) => globalThis.fetch(...a), log: () => {}, env: process.env };
function configure(o = {}) {
  if (o.fetch) cfg.fetch = o.fetch;
  if (o.log) cfg.log = o.log;
  if (o.env) cfg.env = o.env;
}
function reset() {
  cfg.fetch = (...a) => globalThis.fetch(...a);
  cfg.log = () => {};
  cfg.env = process.env;
}

// Şifreleme anahtarı: 32 bayt, 64 hane onaltılık ya da base64
function encKey() {
  const v = String(cfg.env.TOKEN_ENC_KEY || "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  try {
    const b = Buffer.from(v, "base64");
    if (b.length === 32) return b;
  } catch {}
  return null;
}
const settings = () => ({
  clientId: String(cfg.env.GOOGLE_CLIENT_ID || "").trim(),
  clientSecret: String(cfg.env.GOOGLE_CLIENT_SECRET || "").trim(),
  redirectUri: String(cfg.env.GOOGLE_REDIRECT_URI || "").trim(),
});
// Ortam değişkenlerinin hepsi (ve geçerli şifreleme anahtarı) yoksa özellik kapalı
function enabled() {
  const s = settings();
  return !!(s.clientId && s.clientSecret && /^https:\/\//.test(s.redirectUri) && encKey());
}

function encrypt(text) {
  const key = encKey();
  if (!key) throw new Error("TOKEN_ENC_KEY eksik");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return `v1:${iv.toString("base64")}:${c.getAuthTag().toString("base64")}:${ct.toString("base64")}`;
}
function decrypt(blob) {
  const key = encKey();
  const m = /^v1:([^:]+):([^:]+):(.*)$/.exec(String(blob || ""));
  if (!key || !m) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(m[1], "base64"));
    d.setAuthTag(Buffer.from(m[2], "base64"));
    return Buffer.concat([d.update(Buffer.from(m[3], "base64")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS google_links (
      business_id INTEGER PRIMARY KEY,
      enc_refresh TEXT,
      enc_access TEXT,
      access_exp_ms INTEGER,
      calendar_id TEXT NOT NULL DEFAULT 'primary',
      push_on INTEGER NOT NULL DEFAULT 1,       -- randevuları Google Takvim'e ekle
      block_on INTEGER NOT NULL DEFAULT 1,      -- Google'daki dolu saatlerde randevu verme
      full_name INTEGER NOT NULL DEFAULT 0,     -- etkinlikte müşterinin tam adı (varsayılan: baş harf)
      connected_ms INTEGER,
      last_sync_ms INTEGER,
      last_error TEXT,                          -- yalnızca kısa durum kodu, içerik yok
      busy_json TEXT,                           -- önbellek: [[başlangıç, bitiş], ...]
      busy_from INTEGER,
      busy_to INTEGER,
      busy_fetched_ms INTEGER
    );
    CREATE TABLE IF NOT EXISTS google_oauth_state (
      state TEXT PRIMARY KEY,
      business_id INTEGER NOT NULL,
      enc_verifier TEXT NOT NULL,
      created_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS google_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      action TEXT NOT NULL,                     -- upsert | delete
      tries INTEGER NOT NULL DEFAULT 0,
      next_ms INTEGER NOT NULL,
      last_error TEXT,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gq_next ON google_queue (next_ms);
  `);
  if (!columns(db, "appointments").has("google_event_id")) db.exec("ALTER TABLE appointments ADD COLUMN google_event_id TEXT");
  if (!columns(db, "businesses").has("google_bar_hidden")) db.exec("ALTER TABLE businesses ADD COLUMN google_bar_hidden INTEGER NOT NULL DEFAULT 0");
}

const getLink = (db, businessId) => db.prepare("SELECT * FROM google_links WHERE business_id = ?").get(businessId) || null;
const connected = (db, businessId) => {
  const l = getLink(db, businessId);
  return !!(l && l.enc_refresh);
};

// ---- OAuth (yetki kodu + PKCE)
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function authUrl(db, businessId, nowMs) {
  if (!enabled()) return null;
  db.prepare("DELETE FROM google_oauth_state WHERE created_ms < ?").run(nowMs - STATE_TTL_MS);
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  db.prepare("INSERT INTO google_oauth_state (state, business_id, enc_verifier, created_ms) VALUES (?, ?, ?, ?)").run(state, businessId, encrypt(verifier), nowMs);
  const s = settings();
  const q = new URLSearchParams({
    client_id: s.clientId,
    redirect_uri: s.redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${q}`;
}

async function call(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await cfg.fetch(url, { ...opts, signal: ctl.signal });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}
const form = (o) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

// Geri dönüş: state bu işletmenin, süresi geçmemiş ve tek kullanımlık olmalı. Dönüş: { ok } ya da { error }
async function handleCallback(db, businessId, { state, code, error }, nowMs) {
  if (!enabled()) return { error: "kapali" };
  const row = state ? db.prepare("SELECT * FROM google_oauth_state WHERE state = ?").get(String(state)) : null;
  if (row) db.prepare("DELETE FROM google_oauth_state WHERE state = ?").run(row.state);
  if (!row || row.business_id !== businessId || nowMs - row.created_ms > STATE_TTL_MS) return { error: "state" };
  if (error || !code) return { error: "iptal" };
  const verifier = decrypt(row.enc_verifier);
  if (!verifier) return { error: "state" };
  const s = settings();
  let r;
  try {
    r = await call(TOKEN_URL, form({ code: String(code), client_id: s.clientId, client_secret: s.clientSecret, redirect_uri: s.redirectUri, grant_type: "authorization_code", code_verifier: verifier }));
  } catch {
    return { error: "ag" };
  }
  if (!r.ok || !r.data || !r.data.access_token) return { error: "token" };
  const old = getLink(db, businessId);
  const refresh = r.data.refresh_token || (old && decrypt(old.enc_refresh));
  if (!refresh) return { error: "token" };
  db.prepare(
    `INSERT INTO google_links (business_id, enc_refresh, enc_access, access_exp_ms, connected_ms, last_error)
     VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT (business_id) DO UPDATE SET enc_refresh = excluded.enc_refresh, enc_access = excluded.enc_access,
       access_exp_ms = excluded.access_exp_ms, connected_ms = excluded.connected_ms, last_error = NULL, busy_fetched_ms = NULL`
  ).run(businessId, encrypt(refresh), encrypt(r.data.access_token), nowMs + (Number(r.data.expires_in) || 3600) * 1000 - 60000, nowMs);
  cfg.log(`Google Takvim bağlandı: işletme #${businessId}`);
  return { ok: true };
}

// Geçerli erişim belirteci; süresi dolmuşsa yenilenir (Google yeni yenileme belirteci verirse o saklanır).
// Yenileme belirteci geçersizse (iptal edilmiş) bağlantı kaldırılmış sayılır.
async function accessToken(db, businessId, nowMs) {
  const l = getLink(db, businessId);
  if (!l || !l.enc_refresh) return null;
  if (l.enc_access && l.access_exp_ms > nowMs) {
    const t = decrypt(l.enc_access);
    if (t) return t;
  }
  const refresh = decrypt(l.enc_refresh);
  if (!refresh) return null;
  const s = settings();
  const r = await call(TOKEN_URL, form({ client_id: s.clientId, client_secret: s.clientSecret, refresh_token: refresh, grant_type: "refresh_token" }));
  if (!r.ok || !r.data || !r.data.access_token) {
    if (r.data && r.data.error === "invalid_grant") {
      db.prepare("UPDATE google_links SET enc_refresh = NULL, enc_access = NULL, last_error = 'yetki_kaldirildi' WHERE business_id = ?").run(businessId);
      cfg.log(`Google Takvim yetkisi kaldırılmış: işletme #${businessId}`);
    }
    return null;
  }
  db.prepare("UPDATE google_links SET enc_access = ?, access_exp_ms = ?, enc_refresh = COALESCE(?, enc_refresh) WHERE business_id = ?").run(
    encrypt(r.data.access_token),
    nowMs + (Number(r.data.expires_in) || 3600) * 1000 - 60000,
    r.data.refresh_token ? encrypt(r.data.refresh_token) : null,
    businessId
  );
  return r.data.access_token;
}

// Bağlantıyı kaldır: belirteç Google'da iptal edilir, şifreli belirteçler ve kuyruk silinir
async function disconnect(db, businessId) {
  const l = getLink(db, businessId);
  const token = l && decrypt(l.enc_refresh);
  db.prepare("DELETE FROM google_links WHERE business_id = ?").run(businessId);
  db.prepare("DELETE FROM google_queue WHERE business_id = ?").run(businessId);
  db.prepare("DELETE FROM google_oauth_state WHERE business_id = ?").run(businessId);
  if (token) await revoke(token);
  return !!l;
}
async function revoke(token) {
  try {
    await call(REVOKE_URL, form({ token }));
  } catch {
    cfg.log("Google belirteci iptal edilemedi (ağ)");
  }
}
// İşletme silinmeden önce: belirteç alınıp satırlar silinir; iptal arka planda yapılır
function tokenForDeletion(db, businessId) {
  const l = getLink(db, businessId);
  return l ? decrypt(l.enc_refresh) : null;
}

function saveSettings(db, businessId, { calendarId, pushOn, blockOn, fullName }) {
  const cal = String(calendarId || "").trim().slice(0, 200) || "primary";
  if (!/^[\w.@+-]+$/.test(cal)) return false;
  return db
    .prepare("UPDATE google_links SET calendar_id = ?, push_on = ?, block_on = ?, full_name = ?, busy_fetched_ms = NULL WHERE business_id = ?")
    .run(cal, pushOn ? 1 : 0, blockOn ? 1 : 0, fullName ? 1 : 0, businessId).changes > 0;
}

// ---- Gönderim (bizden Google'a): kuyruk
function enqueue(db, ev) {
  try {
    if (!ev || !ev.businessId || !ev.appointmentId || (ev.type !== "booked" && ev.type !== "cancelled" && ev.type !== "updated")) return;
    const l = getLink(db, ev.businessId);
    if (!l || !l.enc_refresh || !l.push_on) return;
    const action = ev.type === "cancelled" ? "delete" : "upsert";
    db.prepare("INSERT INTO google_queue (business_id, appointment_id, action, next_ms, created_ms) VALUES (?, ?, ?, ?, ?)").run(ev.businessId, ev.appointmentId, action, ev.nowMs || Date.now(), ev.nowMs || Date.now());
  } catch {
    // kuyruk hatası randevuyu asla etkilemez
  }
}

const initial = (name) => {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  return first ? `${Array.from(first)[0].toLocaleUpperCase("tr")}***` : "Müşteri";
};
const isoLocal = (ms) => new Date(ms).toISOString();
// Etkinlik gövdesi: başlık "Saç kesimi – A*** (Dijital Sekreterim)", açıklamada hizmet ve personel; telefon yok
function eventBody(a, { fullName = false } = {}) {
  const who = fullName && a.customer_name ? String(a.customer_name).slice(0, 60) : initial(a.customer_name);
  return {
    summary: `${a.service_name} – ${who} (Dijital Sekreterim)`,
    description: `Hizmet: ${a.service_name}${a.staff_name ? `\nPersonel: ${a.staff_name}` : ""}\n\nDijital Sekreterim randevusu.`,
    start: { dateTime: isoLocal(a.start_ms), timeZone: "Europe/Istanbul" },
    end: { dateTime: isoLocal(a.end_ms), timeZone: "Europe/Istanbul" },
    reminders: { useDefault: true },
  };
}

async function processQueue(db, nowMs) {
  if (!enabled()) return 0;
  const items = db.prepare("SELECT * FROM google_queue WHERE next_ms <= ? AND tries < ? ORDER BY id LIMIT 50").all(nowMs, MAX_TRIES);
  let n = 0;
  for (const it of items) {
    const l = getLink(db, it.business_id);
    if (!l || !l.enc_refresh) {
      db.prepare("DELETE FROM google_queue WHERE id = ?").run(it.id);
      continue;
    }
    const a = db
      .prepare(
        `SELECT a.*, s.name AS service_name, st.name AS staff_name FROM appointments a JOIN services s ON s.id = a.service_id
         LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id WHERE a.id = ? AND a.business_id = ?`
      )
      .get(it.appointment_id, it.business_id);
    let ok = false, code = "hata";
    try {
      const token = await accessToken(db, it.business_id, nowMs);
      if (!token) code = "yetki";
      else {
        const base = `${API}/calendars/${encodeURIComponent(l.calendar_id)}/events`;
        const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
        if (!a) ok = true; // randevu silinmiş: yapılacak bir şey yok
        else if (it.action === "delete" || a.status !== "confirmed") {
          if (!a.google_event_id) ok = true;
          else {
            const r = await call(`${base}/${encodeURIComponent(a.google_event_id)}`, { method: "DELETE", headers: auth });
            ok = r.ok || r.status === 404 || r.status === 410;
            code = `http_${r.status}`;
            if (ok) db.prepare("UPDATE appointments SET google_event_id = NULL WHERE id = ?").run(a.id);
          }
        } else {
          const body = JSON.stringify(eventBody(a, { fullName: !!l.full_name }));
          const r = a.google_event_id
            ? await call(`${base}/${encodeURIComponent(a.google_event_id)}`, { method: "PATCH", headers: auth, body })
            : await call(base, { method: "POST", headers: auth, body });
          ok = r.ok && r.data && typeof r.data.id === "string";
          code = `http_${r.status}`;
          if (ok) db.prepare("UPDATE appointments SET google_event_id = ? WHERE id = ? AND business_id = ?").run(r.data.id, a.id, it.business_id);
        }
      }
    } catch {
      code = "ag";
    }
    if (ok) {
      db.prepare("DELETE FROM google_queue WHERE id = ?").run(it.id);
      db.prepare("UPDATE google_links SET last_sync_ms = ?, last_error = NULL WHERE business_id = ?").run(nowMs, it.business_id);
    } else {
      const tries = it.tries + 1;
      // 1, 2, 4, 8 dk sonra yeniden; 5. denemeden sonra durur (panelde "Senkronizasyon bekliyor")
      db.prepare("UPDATE google_queue SET tries = ?, next_ms = ?, last_error = ? WHERE id = ?").run(tries, nowMs + 60000 * 2 ** (tries - 1), code, it.id);
      db.prepare("UPDATE google_links SET last_error = ? WHERE business_id = ?").run(code, it.business_id);
      cfg.log(`Google Takvim eşitlemesi başarısız: işletme #${it.business_id}, deneme ${tries} (${code})`);
    }
    n++;
  }
  return n;
}
const pendingCount = (db, businessId) => db.prepare("SELECT COUNT(*) AS n FROM google_queue WHERE business_id = ?").get(businessId).n;
const failedCount = (db, businessId) => db.prepare("SELECT COUNT(*) AS n FROM google_queue WHERE business_id = ? AND tries > 0").get(businessId).n;
// "Senkronizasyon bekliyor": başarısız denemesi olan kayıtları yeniden sıraya alır
const retryAll = (db, businessId, nowMs) => db.prepare("UPDATE google_queue SET tries = 0, next_ms = ? WHERE business_id = ?").run(nowMs, businessId).changes;

// ---- Okuma (Google'dan bize): dolu saatler
// İki aralık listesinden ikincisini çıkarır
function subtract(busy, own) {
  let out = busy.map(([s, e]) => [s, e]);
  for (const [os, oe] of own) {
    const next = [];
    for (const [s, e] of out) {
      if (oe <= s || os >= e) next.push([s, e]);
      else {
        if (os > s) next.push([s, os]);
        if (oe < e) next.push([oe, e]);
      }
    }
    out = next;
  }
  return out.filter(([s, e]) => e > s);
}

// Önbellek 2 dakikadan eskiyse freeBusy ile yenilenir. Hata olursa önbellek boşaltılır (yalnızca kendi verimiz kullanılır).
async function refreshBusy(db, business, nowMs) {
  try {
    if (!enabled() || !business) return false;
    const l = getLink(db, business.id);
    if (!l || !l.enc_refresh || !l.block_on) return false;
    if (l.busy_fetched_ms != null && nowMs - l.busy_fetched_ms < BUSY_TTL_MS) return true;
    const from = startOfLocalDay(nowMs);
    const to = from + (Math.max(0, Number(business.booking_days) || 14) + 2) * DAY_MS;
    const token = await accessToken(db, business.id, nowMs);
    let busy = null;
    if (token) {
      const r = await call(`${API}/freeBusy`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: [{ id: l.calendar_id }] }),
      });
      const cal = r.ok && r.data && r.data.calendars && r.data.calendars[l.calendar_id];
      if (cal && Array.isArray(cal.busy) && !(cal.errors && cal.errors.length)) {
        busy = cal.busy.map((b) => [Date.parse(b.start), Date.parse(b.end)]).filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s);
      }
    }
    if (!busy) {
      db.prepare("UPDATE google_links SET busy_json = NULL, busy_fetched_ms = ?, last_error = 'dolu_saat_okunamadi' WHERE business_id = ?").run(nowMs, business.id);
      cfg.log(`Google Takvim dolu saatleri okunamadı: işletme #${business.id}; yalnızca kendi randevularımız kullanılıyor`);
      return false;
    }
    db.prepare("UPDATE google_links SET busy_json = ?, busy_from = ?, busy_to = ?, busy_fetched_ms = ?, last_sync_ms = ? WHERE business_id = ?").run(JSON.stringify(busy), from, to, nowMs, nowMs, business.id);
    return true;
  } catch {
    try {
      db.prepare("UPDATE google_links SET busy_json = NULL, busy_fetched_ms = ? WHERE business_id = ?").run(nowMs, business.id);
    } catch {}
    cfg.log(`Google Takvim dolu saatleri okunamadı: işletme #${business && business.id}`);
    return false;
  }
}

// Önbellekteki dış dolu aralıklar (bizim Google'a eklediğimiz randevularımız çıkarılmış). Özellik kapalıysa boş.
function externalBusy(db, business) {
  if (!enabled() || !business) return [];
  const l = getLink(db, business.id);
  if (!l || !l.enc_refresh || !l.block_on || !l.busy_json) return [];
  let busy;
  try { busy = JSON.parse(l.busy_json); } catch { return []; }
  if (!Array.isArray(busy) || !busy.length) return [];
  const own = db
    .prepare("SELECT start_ms, end_ms FROM appointments WHERE business_id = ? AND google_event_id IS NOT NULL AND start_ms < ? AND end_ms > ?")
    .all(business.id, l.busy_to, l.busy_from)
    .map((a) => [a.start_ms, a.end_ms]);
  return subtract(busy, own);
}
// Boş saat hesabı ve kayıt işlemi için: aday aralıklar dış dolu saatlerle çakışıyor mu (yoksa null)
function busyChecker(db, business) {
  const ext = externalBusy(db, business);
  if (!ext.length) return null;
  return (intervals) => !intervals.some(([s, e]) => ext.some(([bs, be]) => bs < e && be > s));
}

module.exports = {
  configure, reset, enabled, encrypt, decrypt, migrate, getLink, connected, authUrl, handleCallback, accessToken, disconnect, revoke, tokenForDeletion,
  saveSettings, enqueue, eventBody, initial, processQueue, pendingCount, failedCount, retryAll, subtract, refreshBusy, externalBusy, busyChecker,
  SCOPES, MAX_TRIES,
};
