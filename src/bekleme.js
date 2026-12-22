// Bekleme listesi, tekrar gelme hatırlatması, "Takvimime ekle" (.ics) ve işletmenin randevu bağlantısı (/r/<kısa ad>).
// WhatsApp kuralları: müşteriye yalnızca 24 saat penceresi içinde serbest mesaj; pencere dışında onaylı şablon
// (ortam değişkeniyle) ya da hiç gönderilmez, iş panelde wa.me bağlantısıyla sahibe kalır.
const crypto = require("crypto");
const { DAY_MS, localParts, startOfLocalDay, fmtTime, fmtDate, fmtDateShort } = require("./time");
const { buttonsReply } = require("./interactive");

const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_WAIT_PER_CUSTOMER = 3;
const REBOOK_OPTIONS = [2, 3, 4, 5, 6, 8, 10, 12];

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS waitlist (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      service_id INTEGER NOT NULL,
      staff_id INTEGER,
      day_start INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'bekliyor', -- bekliyor | alindi | silindi
      offered_ms INTEGER,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_waitlist_biz_day ON waitlist(business_id, day_start, status);
    CREATE TABLE IF NOT EXISTS rebook_sent (
      appointment_id INTEGER PRIMARY KEY,
      result TEXT NOT NULL,
      sent_ms INTEGER NOT NULL
    );
  `);
  if (!columns(db, "services").has("rebook_weeks")) db.exec("ALTER TABLE services ADD COLUMN rebook_weeks INTEGER"); // NULL: hatırlatma yok
  if (!columns(db, "appointments").has("ics_token")) db.exec("ALTER TABLE appointments ADD COLUMN ics_token TEXT");
  const bc = columns(db, "businesses");
  if (!bc.has("slug")) db.exec("ALTER TABLE businesses ADD COLUMN slug TEXT");
  if (!bc.has("wa_phone")) db.exec("ALTER TABLE businesses ADD COLUMN wa_phone TEXT"); // kurulum.migrate ile aynı sütun (önce hangisi çalışırsa)
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_businesses_slug ON businesses(slug) WHERE slug IS NOT NULL");
}

const inWindow = (db, businessId, key, nowMs) => {
  const r = db.prepare("SELECT last_ms FROM last_inbound WHERE business_id = ? AND customer_phone = ?").get(businessId, key);
  return !!r && nowMs - r.last_ms < WINDOW_MS;
};

// ---- Bekleme listesi
// Dönüş: { id } ya da { error: "sinir" }. Aynı müşteri, hizmet ve gün için tek kayıt.
function join(db, { businessId, customerKey, serviceId, staffId = null, dayStart, nowMs }) {
  const same = db
    .prepare("SELECT id FROM waitlist WHERE business_id = ? AND customer_key = ? AND service_id = ? AND day_start = ? AND status = 'bekliyor'")
    .get(businessId, customerKey, serviceId, dayStart);
  if (same) return { id: same.id };
  const n = db.prepare("SELECT COUNT(*) AS n FROM waitlist WHERE business_id = ? AND customer_key = ? AND status = 'bekliyor' AND day_start >= ?").get(businessId, customerKey, startOfLocalDay(nowMs)).n;
  if (n >= MAX_WAIT_PER_CUSTOMER) return { error: "sinir" };
  const r = db
    .prepare("INSERT INTO waitlist (business_id, customer_key, service_id, staff_id, day_start, created_ms) VALUES (?, ?, ?, ?, ?, ?)")
    .run(businessId, customerKey, serviceId, staffId, dayStart, nowMs);
  return { id: Number(r.lastInsertRowid) };
}

const getEntry = (db, businessId, id) => db.prepare("SELECT * FROM waitlist WHERE business_id = ? AND id = ?").get(businessId, id);
const setStatus = (db, businessId, id, status) => db.prepare("UPDATE waitlist SET status = ? WHERE business_id = ? AND id = ?").run(status, businessId, id).changes > 0;

function listWaiting(db, businessId, nowMs) {
  return db
    .prepare(
      `SELECT w.*, s.name AS service_name, c.phone AS known_phone, c.name AS known_name FROM waitlist w
       JOIN services s ON s.id = w.service_id AND s.business_id = w.business_id
       LEFT JOIN customers c ON c.business_id = w.business_id AND c.customer_key = w.customer_key
       WHERE w.business_id = ? AND w.status = 'bekliyor' AND w.day_start >= ? ORDER BY w.day_start, w.created_ms`
    )
    .all(businessId, startOfLocalDay(nowMs));
}

const offerButtons = (entryId, startMs) => [
  { id: `wo:${entryId}:${startMs}`, title: "✅ Bu saati al", text: "Bu saati al" },
  { id: `wo:no:${entryId}`, title: "Hayır, teşekkürler", text: "Hayır, teşekkürler" },
];

// İptal edilen randevunun saati: aynı gün ve hizmet için bekleyen, son 24 saatte yazmış ilk müşteriye teklif edilir.
// Teklif yalnızca haber verir; saati ilk onaylayan alır (kayıt booking.tryBook işleminde). Pencere içinde kimse yoksa
// mesaj gitmez, kayıt panelde "Bekleyenler" listesinde wa.me bağlantısıyla kalır.
async function processCancel(db, { businessId, appointmentId, nowMs }, sender, log = () => {}) {
  if (!sender) return "no_sender";
  const a = db
    .prepare("SELECT a.*, s.name AS service_name, b.name AS business_name, b.phone_number_id FROM appointments a JOIN services s ON s.id = a.service_id JOIN businesses b ON b.id = a.business_id WHERE a.id = ? AND a.business_id = ?")
    .get(appointmentId, businessId);
  if (!a || a.status !== "cancelled" || a.start_ms <= nowMs) return "ignored";
  const entries = db
    .prepare("SELECT * FROM waitlist WHERE business_id = ? AND service_id = ? AND day_start = ? AND status = 'bekliyor' AND customer_key <> ? ORDER BY created_ms")
    .all(businessId, a.service_id, startOfLocalDay(a.start_ms), a.customer_phone);
  const e = entries.find((x) => inWindow(db, businessId, x.customer_key, nowMs));
  if (!e) return "panel";
  const phone = (db.prepare("SELECT phone FROM customers WHERE business_id = ? AND customer_key = ?").get(businessId, e.customer_key) || {}).phone || e.customer_key;
  const body = `🔔 Müjde, yer açıldı!\n\n${a.business_name} · ${a.service_name}\n📅 ${fmtDate(a.start_ms)}\n🕐 ${fmtTime(a.start_ms)}\n\nBu saati almak ister misiniz? İlk onaylayan alır.`;
  const ok = await sender.text(a.phone_number_id, phone, buttonsReply(body, offerButtons(e.id, a.start_ms)));
  if (ok) db.prepare("UPDATE waitlist SET offered_ms = ? WHERE id = ?").run(nowMs, e.id);
  log(`Bekleme listesi teklifi #${e.id} -> ${ok ? "sent" : "failed"}`);
  return ok ? "sent" : "failed";
}

// ---- Tekrar gelme
// Hizmette "tekrar gelme" haftası tanımlı; son ziyaretin üzerinden o kadar geçmiş ve yaklaşan randevusu olmayan müşteriler
function rebookDue(db, businessId, nowMs) {
  const rows = db
    .prepare(
      `SELECT a.id, a.customer_phone AS key, a.service_id, a.staff_id, a.start_ms, s.name AS service_name, s.rebook_weeks,
              c.phone AS known_phone, COALESCE(c.name, a.customer_name) AS name
       FROM appointments a JOIN services s ON s.id = a.service_id AND s.business_id = a.business_id
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms <= ? AND s.rebook_weeks IS NOT NULL AND s.active = 1
         AND COALESCE(a.attendance, '') <> 'gelmedi'
         AND a.start_ms = (SELECT MAX(x.start_ms) FROM appointments x WHERE x.business_id = a.business_id AND x.customer_phone = a.customer_phone
                           AND x.service_id = a.service_id AND x.status = 'confirmed' AND x.start_ms <= ? AND COALESCE(x.attendance, '') <> 'gelmedi')
         AND NOT EXISTS (SELECT 1 FROM appointments u WHERE u.business_id = a.business_id AND u.customer_phone = a.customer_phone AND u.status = 'confirmed' AND u.start_ms > ?)
       ORDER BY a.start_ms`
    )
    .all(businessId, nowMs, nowMs, nowMs);
  return rows.filter((r) => r.start_ms + r.rebook_weeks * 7 * DAY_MS <= nowMs && nowMs - r.start_ms < 180 * DAY_MS);
}

// REBOOK_TEMPLATE girilmişse vadesi gelen her ziyaret için bir kez şablon gönderilir (yalnızca pencere dışı şablon;
// pazarlama kategorisindeyse İYS / onay gerekir, README). Girilmemişse hiçbir şey gönderilmez, liste panelde kalır.
async function runRebook(db, nowMs, send, { template = process.env.REBOOK_TEMPLATE, lang = "tr", log = () => {}, isAllowed = () => true } = {}) {
  if (!template || !send) return 0;
  let n = 0;
  for (const b of db.prepare("SELECT id, name, phone_number_id FROM businesses WHERE active = 1").all()) {
    if (!isAllowed(b, nowMs)) continue;
    for (const r of rebookDue(db, b.id, nowMs)) {
      if (db.prepare("SELECT 1 FROM rebook_sent WHERE appointment_id = ?").get(r.id)) continue;
      const to = r.known_phone || (/^\d{10,15}$/.test(r.key) ? r.key : null);
      let result = "skipped";
      if (to) result = (await send.template(b.phone_number_id, to, template, lang, [b.name, r.service_name])) ? "template" : "failed";
      db.prepare("INSERT OR IGNORE INTO rebook_sent (appointment_id, result, sent_ms) VALUES (?, ?, ?)").run(r.id, result, nowMs);
      log(`Tekrar gelme hatırlatması #${r.id} -> ${result}`);
      n++;
    }
  }
  return n;
}

// ---- Takvimime ekle (.ics). Bağlantıda kişisel veri yok, yalnızca rastgele anahtar.
function icsToken(db, appointmentId) {
  const r = db.prepare("SELECT ics_token FROM appointments WHERE id = ?").get(appointmentId);
  if (r && r.ics_token) return r.ics_token;
  const t = crypto.randomBytes(16).toString("hex");
  db.prepare("UPDATE appointments SET ics_token = ? WHERE id = ? AND ics_token IS NULL").run(t, appointmentId);
  return db.prepare("SELECT ics_token FROM appointments WHERE id = ?").get(appointmentId).ics_token;
}

const icsEsc = (s) => String(s ?? "").replace(/[\\;,]/g, (c) => "\\" + c).replace(/\r?\n/g, "\\n");
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function icsFor(db, token, nowMs) {
  if (!/^[0-9a-f]{32}$/.test(String(token))) return null;
  const a = db
    .prepare("SELECT a.*, s.name AS service_name FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.ics_token = ?")
    .get(token);
  if (!a || a.status !== "confirmed") return null;
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(a.business_id) || {};
  a.business_name = b.name;
  a.address = b.address || "";
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Dijital Sekreterim//TR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT", `UID:${token}@dijitalsekreterim`, `DTSTAMP:${icsTime(nowMs)}`, `DTSTART:${icsTime(a.start_ms)}`, `DTEND:${icsTime(a.end_ms)}`,
    `SUMMARY:${icsEsc(`${a.service_name} – ${a.business_name}`)}`,
    ...(a.address ? [`LOCATION:${icsEsc(a.address)}`] : []),
    "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY", `DESCRIPTION:${icsEsc("Randevu hatırlatması")}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

// ---- Randevu bağlantısı (/r/<kısa ad>)
function slugify(text) {
  const s = String(text || "")
    .toLocaleLowerCase("tr").replace(/ı/g, "i").normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return s.length >= 3 ? s : "";
}
const RESERVED = new Set(["panel", "webhook", "flows", "health", "admin", "yonetim", "api", "ics", "r"]);
const validSlug = (s) => /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(s) && !/--/.test(s) && !RESERVED.has(s);

function ensureSlug(db, business) {
  if (business.slug) return business.slug;
  const base = slugify(business.name) || `isletme-${business.id}`;
  let s = base;
  for (let i = 2; db.prepare("SELECT 1 FROM businesses WHERE slug = ? AND id <> ?").get(s, business.id); i++) s = `${base}-${i}`;
  db.prepare("UPDATE businesses SET slug = ? WHERE id = ? AND slug IS NULL").run(s, business.id);
  return db.prepare("SELECT slug FROM businesses WHERE id = ?").get(business.id).slug;
}

// Dönüş: { slug } ya da { error }
function setSlug(db, businessId, input) {
  const s = slugify(input);
  if (!validSlug(s)) return { error: "Kısa ad 3–40 harf, rakam ya da tire olmalı (ör. ornek-kuafor)." };
  if (db.prepare("SELECT 1 FROM businesses WHERE slug = ? AND id <> ?").get(s, businessId)) return { error: "Bu kısa ad başka bir işletmede kullanılıyor." };
  db.prepare("UPDATE businesses SET slug = ? WHERE id = ?").run(s, businessId);
  return { slug: s };
}

// Botun herkese açık adresi (panelle aynı alan adı)
const publicBase = () => (String(process.env.PANEL_BASE_URL || "").trim() || "https://api.dijitalsekreterim.com.tr").replace(/\/+$/, "").replace(/\/panel$/, "");

const LINK_TEXT = "Merhaba, randevu almak istiyorum";
// /r/<kısa ad> -> wa.me/<işletmenin WhatsApp numarası>. Numara yoksa null.
function redirectFor(db, slug) {
  if (!validSlug(String(slug))) return null;
  const b = db.prepare("SELECT id, name, wa_phone, active FROM businesses WHERE slug = ?").get(slug);
  if (!b) return null;
  if (!b.active || !/^\d{10,15}$/.test(String(b.wa_phone || ""))) return { business: b, url: null };
  return { business: b, url: `https://wa.me/${b.wa_phone}?text=${encodeURIComponent(LINK_TEXT)}` };
}

module.exports = {
  migrate, join, getEntry, setStatus, listWaiting, processCancel, offerButtons, rebookDue, runRebook, icsToken, icsFor,
  publicBase, slugify, validSlug, ensureSlug, setSlug, redirectFor, REBOOK_OPTIONS, inWindow, fmtDateShort, localParts,
};
