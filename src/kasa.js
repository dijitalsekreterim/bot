// Müşteri kartı, basit kasa (adisyon) ve istatistik: veri ve hesaplar. Sağlık bilgisi alanı yoktur.
// Tutarlar kuruş olarak tamsayı saklanır (yuvarlama hatası olmasın). Her sorgu işletmeyle sınırlıdır.
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");

const METHODS = [["nakit", "Nakit"], ["kart", "Kart"], ["havale", "Havale"]];
const METHOD_KEYS = new Set(METHODS.map(([k]) => k));
const TAG_MAX = 5;

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_cards (
      business_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      notes TEXT,            -- serbest not (sağlık bilgisi yazılmaması panelde belirtilir)
      tags TEXT,             -- virgülle: VIP, Sadık ...
      formula TEXT,          -- kuaför: boya / formül notu
      updated_ms INTEGER NOT NULL,
      PRIMARY KEY (business_id, customer_key)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      amount_kurus INTEGER NOT NULL,
      method TEXT NOT NULL,   -- nakit | kart | havale
      extra_text TEXT,        -- ek ürün satırı
      extra_kurus INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL,
      UNIQUE (business_id, appointment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_payments_biz ON payments(business_id, created_ms);
  `);
  if (!columns(db, "staff").has("prim_yuzde")) db.exec("ALTER TABLE staff ADD COLUMN prim_yuzde INTEGER"); // NULL: prim yok
}

// "1.200 TL", "300 TL", "400–500 TL" -> kuruş (ilk sayı); okunamazsa null
function parsePrice(text) {
  const m = /(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/.exec(String(text || ""));
  if (!m) return null;
  return Number(m[1].replace(/\./g, "")) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
}

// Formdaki tutar: "450", "450,50", "1.200" -> kuruş; geçersizse null
function parseAmount(v) {
  const s = String(v ?? "").trim().replace(/\s|TL|₺/gi, "");
  if (!s) return 0;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(s)) return null;
  const [lira, kurus = ""] = s.replace(/\./g, "").split(",");
  const n = Number(lira) * 100 + Number(kurus.padEnd(2, "0") || 0);
  return n <= 100000000 ? n : null; // en fazla 1 milyon TL
}

const tl = (kurus) => {
  const v = Math.round(kurus) / 100;
  return `${v.toLocaleString("tr-TR", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })} TL`;
};

// ---- Kasa
function recordPayment(db, businessId, appointmentId, { amountKurus, method, extraText = "", extraKurus = 0 }, nowMs) {
  db.prepare(
    `INSERT INTO payments (business_id, appointment_id, amount_kurus, method, extra_text, extra_kurus, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (business_id, appointment_id) DO UPDATE SET amount_kurus = excluded.amount_kurus, method = excluded.method,
       extra_text = excluded.extra_text, extra_kurus = excluded.extra_kurus, created_ms = excluded.created_ms`
  ).run(businessId, appointmentId, amountKurus, method, extraText || null, extraKurus, nowMs);
}
const getPayment = (db, businessId, appointmentId) => db.prepare("SELECT * FROM payments WHERE business_id = ? AND appointment_id = ?").get(businessId, appointmentId);

// Gün sonu: o günün randevularına alınan ödemeler (randevu saatine göre)
function dayEnd(db, businessId, dayStart) {
  const rows = db
    .prepare(
      `SELECT p.*, a.start_ms, a.customer_name, c.name AS known_name, s.name AS service_name, st.name AS staff_name, st.id AS staff_id, st.prim_yuzde
       FROM payments p JOIN appointments a ON a.id = p.appointment_id AND a.business_id = p.business_id
       JOIN services s ON s.id = a.service_id
       LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE p.business_id = ? AND a.start_ms >= ? AND a.start_ms < ? ORDER BY a.start_ms`
    )
    .all(businessId, dayStart, dayStart + DAY_MS);
  const total = rows.reduce((t, r) => t + r.amount_kurus + r.extra_kurus, 0);
  const byMethod = METHODS.map(([k, label]) => ({ key: k, label, kurus: rows.filter((r) => r.method === k).reduce((t, r) => t + r.amount_kurus + r.extra_kurus, 0) }));
  const staffMap = new Map();
  for (const r of rows) {
    const k = r.staff_id || 0;
    const e = staffMap.get(k) || { name: r.staff_name || "Personel atanmamış", kurus: 0, prim: r.prim_yuzde };
    e.kurus += r.amount_kurus + r.extra_kurus;
    staffMap.set(k, e);
  }
  const byStaff = [...staffMap.values()].map((e) => ({ ...e, primKurus: e.prim ? Math.round((e.kurus * e.prim) / 100) : null }));
  return { rows, total, byMethod, byStaff };
}

// CSV (Excel Türkçe için noktalı virgül); telefon yazılmaz. Formül enjeksiyonuna karşı = + - @ ile başlayan hücre kaçışlanır.
function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function dayEndCsv(rep, fmtTime) {
  const head = ["Saat", "Müşteri", "Hizmet", "Personel", "Tutar (TL)", "Ödeme", "Ek ürün", "Ek ürün (TL)"];
  const lines = rep.rows.map((r) => [fmtTime(r.start_ms), r.customer_name || r.known_name || "", r.service_name, r.staff_name || "", (r.amount_kurus / 100).toFixed(2).replace(".", ","), r.method, r.extra_text || "", (r.extra_kurus / 100).toFixed(2).replace(".", ",")]);
  return "\uFEFF" + [head, ...lines].map((l) => l.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

// ---- Müşteri kartı
function getCard(db, businessId, key) {
  const c = db.prepare("SELECT * FROM customer_cards WHERE business_id = ? AND customer_key = ?").get(businessId, key);
  return { notes: (c && c.notes) || "", tags: (c && c.tags) || "", formula: (c && c.formula) || "" };
}
function saveCard(db, businessId, key, { notes, tags, formula }, nowMs) {
  db.prepare(
    `INSERT INTO customer_cards (business_id, customer_key, notes, tags, formula, updated_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (business_id, customer_key) DO UPDATE SET notes = excluded.notes, tags = excluded.tags, formula = excluded.formula, updated_ms = excluded.updated_ms`
  ).run(businessId, key, notes || null, tags || null, formula || null, nowMs);
}
const cleanTags = (v) => [...new Set(String(v || "").split(",").map((t) => t.replace(/[^\p{L}\p{N} ]/gu, "").trim().slice(0, 20)).filter(Boolean))].slice(0, TAG_MAX).join(", ");

// Müşterinin bu işletmedeki geçmişi
function customerSummary(db, businessId, key, nowMs) {
  const appts = db
    .prepare(
      `SELECT a.*, s.name AS service_name, st.name AS staff_name FROM appointments a JOIN services s ON s.id = a.service_id
       LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       WHERE a.business_id = ? AND a.customer_phone = ? ORDER BY a.start_ms DESC`
    )
    .all(businessId, key);
  const past = appts.filter((a) => a.status === "confirmed" && a.start_ms <= nowMs);
  const visits = past.filter((a) => a.attendance !== "gelmedi");
  const spent = db.prepare("SELECT COALESCE(SUM(p.amount_kurus + p.extra_kurus), 0) AS t FROM payments p JOIN appointments a ON a.id = p.appointment_id AND a.business_id = p.business_id WHERE p.business_id = ? AND a.customer_phone = ?").get(businessId, key).t;
  const c = db.prepare("SELECT phone, name FROM customers WHERE business_id = ? AND customer_key = ?").get(businessId, key) || {};
  const phone = c.phone || (/^\d{10,15}$/.test(key) ? key : null);
  return {
    key,
    name: c.name || (appts.find((a) => a.customer_name) || {}).customer_name || "İsimsiz müşteri",
    phone,
    visits: visits.length,
    noShows: past.filter((a) => a.attendance === "gelmedi").length,
    lastVisit: visits.length ? visits[0].start_ms : null,
    upcoming: appts.filter((a) => a.status === "confirmed" && a.start_ms > nowMs).reverse(),
    last: visits[0] || appts[0] || null,
    history: appts.slice(0, 20),
    spent,
  };
}

// Panelde gösterilecek maske: 90532*****67
const maskPhone = (p) => (p && p.length > 6 ? p.slice(0, 5) + "*".repeat(Math.max(0, p.length - 7)) + p.slice(-2) : p ? "***" : "");

function listCustomers(db, businessId, query = "", limit = 50) {
  const q = `%${String(query).trim().toLocaleLowerCase("tr")}%`;
  return db
    .prepare(
      `SELECT a.customer_phone AS key, MAX(COALESCE(c.name, a.customer_name)) AS name, COUNT(*) AS n, MAX(a.start_ms) AS last_ms
       FROM appointments a LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE a.business_id = ? AND a.status = 'confirmed'
       GROUP BY a.customer_phone
       HAVING LOWER(COALESCE(MAX(COALESCE(c.name, a.customer_name)), '')) LIKE ?
       ORDER BY last_ms DESC LIMIT ?`
    )
    .all(businessId, q, limit);
}

// ---- İstatistik. aralık: gun | hafta | ay (bugünü içeren)
function rangeOf(kind, nowMs) {
  const today = startOfLocalDay(nowMs);
  if (kind === "gun") return { from: today, to: today + DAY_MS };
  if (kind === "ay") {
    const p = localParts(nowMs);
    const from = localToMs(p.year, p.month, 1, "00:00");
    const to = p.month === 12 ? localToMs(p.year + 1, 1, 1, "00:00") : localToMs(p.year, p.month + 1, 1, "00:00");
    return { from, to };
  }
  const monday = today - ((localParts(nowMs).weekday + 6) % 7) * DAY_MS;
  return { from: monday, to: monday + 7 * DAY_MS };
}

const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

function stats(db, business, kind, nowMs) {
  const { from, to } = rangeOf(kind, nowMs);
  const appts = db
    .prepare(
      `SELECT a.*, s.name AS service_name, s.price_text FROM appointments a JOIN services s ON s.id = a.service_id
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms >= ? AND a.start_ms < ?`
    )
    .all(business.id, from, to);
  // Doluluk: randevu dakikası / açık dakika (personel varsa aktif personel sayısıyla, yoksa kapasiteyle çarpılır)
  let openMin = 0;
  for (let d = from; d < to; d += DAY_MS) {
    const wd = localParts(d + 12 * 3600 * 1000).weekday;
    for (const [o, c] of (business.hours && business.hours[String(wd)]) || []) openMin += Math.max(0, toMin(c) - toMin(o));
  }
  const staffCount = db.prepare("SELECT COUNT(*) AS n FROM staff WHERE business_id = ? AND active = 1").get(business.id).n;
  const seats = staffCount || Math.max(1, business.parallel_capacity || 1);
  const bookedMin = appts.reduce((t, a) => t + (a.end_ms - a.start_ms) / 60000, 0);
  const occupancy = openMin ? Math.min(100, Math.round((bookedMin / (openMin * seats)) * 100)) : 0;
  const expected = appts.reduce((t, a) => t + (parsePrice(a.price_text) || 0), 0);
  const realized = db
    .prepare("SELECT COALESCE(SUM(p.amount_kurus + p.extra_kurus), 0) AS t FROM payments p JOIN appointments a ON a.id = p.appointment_id AND a.business_id = p.business_id WHERE p.business_id = ? AND a.start_ms >= ? AND a.start_ms < ?")
    .get(business.id, from, to).t;
  // Yoğun saatler: haftanın günü x saat
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const a of appts) { const p = localParts(a.start_ms); grid[p.weekday][p.hour]++; }
  const count = (arr, keyFn) => { const m = new Map(); for (const x of arr) { const k = keyFn(x); m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const topServices = count(appts, (a) => a.service_name).slice(0, 5);
  const past = appts.filter((a) => a.start_ms <= nowMs);
  const marked = past.filter((a) => a.attendance);
  const noShowRate = marked.length ? Math.round((marked.filter((a) => a.attendance === "gelmedi").length / marked.length) * 100) : null;
  const sources = { bot: 0, panel: 0, simdi: 0 };
  for (const a of appts) sources[a.source === "panel" ? "panel" : a.source === "simdi" ? "simdi" : "bot"]++;
  const loyal = db
    .prepare(
      `SELECT a.customer_phone AS key, MAX(COALESCE(c.name, a.customer_name)) AS name, COUNT(*) AS n
       FROM appointments a LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms <= ? AND COALESCE(a.attendance, '') <> 'gelmedi'
       GROUP BY a.customer_phone HAVING COUNT(*) >= 2 ORDER BY n DESC LIMIT 5`
    )
    .all(business.id, nowMs);
  return { from, to, total: appts.length, occupancy, expected, realized, grid, topServices, noShowRate, sources, loyal };
}

module.exports = {
  migrate, METHODS, METHOD_KEYS, parsePrice, parseAmount, tl, recordPayment, getPayment, dayEnd, dayEndCsv, csvCell,
  getCard, saveCard, cleanTags, customerSummary, listCustomers, maskPhone, rangeOf, stats,
};
