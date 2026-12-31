// İşletme sahibine WhatsApp bildirimleri: yeni randevu, iptal ve günlük özet.
//
// Randevu oluşturulan/iptal edilen yerler tek satırla emit() çağırır. Gönderim arka planda
// yapılır: cevap akışını bekletmez, hata olursa sadece kayda yazılır (numara maskelenir).
//
// WhatsApp kuralı: sahip son 24 saatte işletme numarasına yazdıysa düz metin gider.
// Daha eskiyse OWNER_NOTIFY_TEMPLATE (onaylı şablon "isletme_bildirimi": {{1}} müşteri, {{2}} tarih-saat,
// {{3}} hizmet, {{4}} "oluşturuldu"/"iptal edildi") varsa o
// kullanılır; yoksa bildirim atlanır ve kayda yazılır.
const reminders = require("./reminders");
const { DAY_MS, localParts, startOfLocalDay, fmtTime, fmtDate } = require("./time");

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * HOUR_MS;
const SUMMARY_HOUR = 8; // günlük özet 08:00 İstanbul
const SUMMARY_LAST_HOUR = 11; // sunucu kapalıyken kaçırılırsa en geç 11:59'a kadar gönderilir
const MAX_SUMMARY_LINES = 40;
const TEMPLATE_PARAM_MAX = 900; // Meta şablon parametresi sınırının altında kalsın

const AYLAR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const GUN_KISA = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];

function migrate(db) {
  reminders.migrate(db); // last_inbound (24 saat penceresi) tablosu
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_notify_settings (
      business_id INTEGER PRIMARY KEY REFERENCES businesses(id),
      notify_phone TEXT,                         -- 90XXXXXXXXXX ya da NULL (kapalı)
      notify_new INTEGER NOT NULL DEFAULT 1,
      notify_cancel INTEGER NOT NULL DEFAULT 1,
      notify_manual INTEGER NOT NULL DEFAULT 0,  -- panelden elle eklenen randevular da bildirilsin mi
      notify_daily_summary INTEGER NOT NULL DEFAULT 0,
      updated_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_daily_summary_sent (
      business_id INTEGER NOT NULL,
      day TEXT NOT NULL,                         -- YYYY-MM-DD (İstanbul)
      result TEXT NOT NULL,                      -- sent | template | skipped | failed | pending
      sent_ms INTEGER NOT NULL,
      PRIMARY KEY (business_id, day)
    );
  `);
}

// ---- Yardımcılar
const pad = (n) => String(n).padStart(2, "0");
const isoDay = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};

// 90532*****67 biçiminde maskeler (kayıtlarda tam numara olmasın)
function maskPhone(phone) {
  const s = String(phone || "");
  if (s.length < 8) return "***";
  return `${s.slice(0, 5)}*****${s.slice(-2)}`;
}

// Türkiye numarası: 0532..., 532..., +90 532..., 0090 532..., 90532... -> 90XXXXXXXXXX
function normalizeOwnerPhone(input) {
  let d = String(input ?? "").replace(/[\s()\-.\/]/g, "");
  if (!d) return { phone: null };
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  if (!/^\d+$/.test(d)) return { error: "Telefon numarası sadece rakamlardan oluşmalı." };
  if (d.length === 11 && d.startsWith("0")) d = "9" + d;
  else if (d.length === 10 && !d.startsWith("0")) d = "90" + d;
  if (!/^90[1-9]\d{9}$/.test(d)) return { error: "Geçerli bir Türkiye telefon numarası girin. Örnek: 0532 123 45 67" };
  return { phone: d };
}

const DEFAULTS = { notify_phone: null, notify_new: 1, notify_cancel: 1, notify_manual: 0, notify_daily_summary: 0 };

function getSettings(db, businessId) {
  const row = db.prepare("SELECT * FROM owner_notify_settings WHERE business_id = ?").get(businessId);
  return { ...DEFAULTS, ...(row || {}), business_id: businessId };
}

function saveSettings(db, businessId, s, nowMs) {
  db.prepare(
    `INSERT INTO owner_notify_settings (business_id, notify_phone, notify_new, notify_cancel, notify_manual, notify_daily_summary, updated_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (business_id) DO UPDATE SET notify_phone = excluded.notify_phone, notify_new = excluded.notify_new,
       notify_cancel = excluded.notify_cancel, notify_manual = excluded.notify_manual,
       notify_daily_summary = excluded.notify_daily_summary, updated_ms = excluded.updated_ms`
  ).run(businessId, s.notify_phone || null, s.notify_new ? 1 : 0, s.notify_cancel ? 1 : 0, s.notify_manual ? 1 : 0, s.notify_daily_summary ? 1 : 0, nowMs);
}

// Panel formundan gelen değerleri doğrular. Onay kutuları işaretliyse "1" gelir.
function validateSettings(body) {
  const b = body || {};
  const values = {
    notify_phone: String(b.notify_phone ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 25),
    notify_new: b.notify_new === "1",
    notify_cancel: b.notify_cancel === "1",
    notify_manual: b.notify_manual === "1",
    notify_daily_summary: b.notify_daily_summary === "1",
  };
  const ph = normalizeOwnerPhone(values.notify_phone);
  if (ph.error) return { values, error: ph.error };
  const anyOn = values.notify_new || values.notify_cancel || values.notify_manual || values.notify_daily_summary;
  if (!ph.phone && anyOn) return { values, error: "Bildirim almak için telefon numaranızı girin ya da tüm bildirimleri kapatın." };
  return { values, settings: { ...values, notify_phone: ph.phone } };
}

// ---- Metinler
// "Bugün 14:00", "Yarın 14:00", "21 Aralık Pzt 14:00"
function whenText(startMs, nowMs) {
  const diff = Math.round((startOfLocalDay(startMs) - startOfLocalDay(nowMs)) / DAY_MS);
  const t = fmtTime(startMs);
  if (diff === 0) return `Bugün ${t}`;
  if (diff === 1) return `Yarın ${t}`;
  const p = localParts(startMs);
  return `${p.day} ${AYLAR[p.month - 1]} ${GUN_KISA[p.weekday]} ${t}`;
}

const SOURCE_NOTE = {
  booked: { manual: " (panelden eklendi)" },
  cancelled: { bot: " (müşteri iptal etti)", panel: " (panelden iptal edildi)" },
};

// a: { customer_name, service_name, start_ms }
function eventText(type, a, nowMs, source = "bot") {
  const name = a.customer_name || "İsimsiz müşteri";
  const note = (SOURCE_NOTE[type] && SOURCE_NOTE[type][source]) || "";
  const body = `${name} · ${a.service_name}${a.staff_name ? ` · ${a.staff_name}` : ""} · ${whenText(a.start_ms, nowMs)}`;
  return type === "cancelled" ? `❌ İptal: ${body}${note}` : `📅 Yeni randevu: ${body}${note}`;
}

function summaryText(list, dayMs) {
  const dayLabel = fmtDate(startOfLocalDay(dayMs) + 12 * HOUR_MS);
  if (!list.length) return `☀️ Günaydın! Bugün randevu yok. (${dayLabel})`;
  const shown = list
    .slice(0, MAX_SUMMARY_LINES)
    .map((a) => `${fmtTime(a.start_ms)} ${a.customer_name || "İsimsiz müşteri"} · ${a.service_name}${a.staff_name ? ` · ${a.staff_name}` : ""}`);
  const more = list.length > MAX_SUMMARY_LINES ? `\n… ve ${list.length - MAX_SUMMARY_LINES} randevu daha` : "";
  return `☀️ Günaydın! Bugünkü randevular (${dayLabel}):\n\n${shown.join("\n")}${more}\n\nToplam ${list.length} randevu.`;
}

// Şablon parametresi satır sonu ve art arda 4+ boşluk içeremez
// Randevu olayı için şablon parametreleri: [müşteri, tarih-saat, hizmet, durum]
function eventTemplateParams(type, a, nowMs) {
  const p = localParts(a.start_ms);
  const when = `${p.day} ${AYLAR[p.month - 1]} ${fmtTime(a.start_ms)}`;
  const state = type === "cancelled" ? "iptal edildi" : "oluşturuldu";
  return [a.customer_name || "İsimsiz müşteri", when, a.staff_name ? `${a.service_name} · ${a.staff_name}` : a.service_name, state].map(templateParam);
}

function templateParam(text) {
  const flat = String(text).replace(/\s*\n+\s*/g, " · ").replace(/\s{2,}/g, " ").replace(/^ · /, "").trim();
  return flat.length > TEMPLATE_PARAM_MAX ? flat.slice(0, TEMPLATE_PARAM_MAX - 1) + "…" : flat;
}

// ---- Veri
function loadAppointment(db, businessId, appointmentId) {
  return db
    .prepare(
      `SELECT a.*, s.name AS service_name, COALESCE(a.customer_name, c.name) AS customer_name, st.name AS staff_name
       FROM appointments a JOIN services s ON s.id = a.service_id
       LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE a.business_id = ? AND a.id = ?`
    )
    .get(businessId, appointmentId);
}

function todaysAppointments(db, businessId, nowMs) {
  const from = startOfLocalDay(nowMs);
  return db
    .prepare(
      `SELECT a.start_ms, s.name AS service_name, COALESCE(a.customer_name, c.name) AS customer_name, st.name AS staff_name
       FROM appointments a JOIN services s ON s.id = a.service_id
       LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms >= ? AND a.start_ms < ?
       ORDER BY a.start_ms, a.id`
    )
    .all(businessId, from, from + DAY_MS);
}

// Sahip de sıradan bir gönderendir: müşteri anahtarı telefon ya da kullanıcı kimliği olabilir;
// customers.phone sütunundan telefonla eşlenir.
function ownerLastInbound(db, businessId, phone) {
  const r = db
    .prepare(
      `SELECT MAX(last_ms) AS m FROM last_inbound WHERE business_id = ? AND (customer_phone = ?
         OR customer_phone IN (SELECT customer_key FROM customers WHERE business_id = ? AND phone = ?))`
    )
    .get(businessId, phone, businessId, phone);
  return r && r.m != null ? Number(r.m) : null;
}

function getBusinessRow(db, businessId) {
  return db.prepare("SELECT id, name, phone_number_id, active FROM businesses WHERE id = ?").get(businessId);
}

// ---- Yapılandırma (server.js bir kez ayarlar; testler sahte gönderici verir)
// sender: { text(pnid, to, body), template(pnid, to, name, lang, params) } -> Promise<boolean>
const config = { sender: null, log: () => {}, template: undefined, lang: "tr", now: Date.now };
const pending = new Set();

function configure(opts = {}) {
  for (const k of ["sender", "log", "template", "lang", "now"]) if (k in opts) config[k] = opts[k];
  if (!config.log) config.log = () => {};
  if (!config.now) config.now = Date.now;
}
function reset() {
  Object.assign(config, { sender: null, log: () => {}, template: undefined, lang: "tr", now: Date.now });
}
const templateName = () => (config.template !== undefined ? config.template : process.env.OWNER_NOTIFY_TEMPLATE || "");

// Sahibe tek mesaj: pencere içindeyse düz metin, değilse şablon, o da yoksa atla.
// Döner: "sent" | "template" | "skipped" | "failed" | "no_phone" | "no_sender"
// tplParams yoksa (günlük özet gibi) pencere dışında şablon gönderilmez, atlanır.
async function deliver(db, business, phone, text, nowMs, sender = config.sender, tplParams = null) {
  if (!phone) return "no_phone";
  if (!sender) return "no_sender";
  const last = ownerLastInbound(db, business.id, phone);
  const inWindow = last != null && nowMs - last < WINDOW_MS;
  const tpl = templateName();
  let result;
  if (inWindow) {
    result = (await sender.text(business.phone_number_id, phone, text)) ? "sent" : "failed";
  } else if (tpl && tplParams) {
    result = (await sender.template(business.phone_number_id, phone, tpl, config.lang || "tr", tplParams)) ? "template" : "failed";
  } else {
    result = "skipped";
  }
  return result;
}

function resultNote(result) {
  if (result === "skipped") return " (sahip son 24 saatte yazmamış; şablon yok ya da bu mesaj şablonla gönderilemiyor)";
  return "";
}

// Randevu olayını işler (arka planda çağrılır). source: bot | panel | manual
async function handleEvent(db, ev) {
  const { type, businessId, appointmentId, source = "bot" } = ev;
  const nowMs = ev.nowMs || config.now();
  if (type !== "booked" && type !== "cancelled") return "ignored";
  if (source === "panel") return "ignored"; // sahip kendisi yaptı
  const s = getSettings(db, businessId);
  if (!s.notify_phone) return "off";
  if (type === "booked" && !(source === "manual" ? s.notify_manual : s.notify_new)) return "off";
  if (type === "cancelled" && !s.notify_cancel) return "off";
  const business = getBusinessRow(db, businessId);
  const appt = loadAppointment(db, businessId, appointmentId);
  if (!business || !business.active || !appt) return "ignored";
  const result = await deliver(db, business, s.notify_phone, eventText(type, appt, nowMs, source), nowMs, config.sender, eventTemplateParams(type, appt, nowMs));
  config.log(`Sahip bildirimi (${type}, #${appointmentId}) ${maskPhone(s.notify_phone)} -> ${result}${resultNote(result)}`);
  return result;
}

// Cevaplanamayan müşteri sorusu: sahip yeni randevu bildirimlerini açtıysa ve son 24 saatte yazdıysa düz mesaj
// gider; pencere dışındaysa şablonla gönderilmez (soru zaten paneldeki listede bekler). Müşteri numarası maskelenir.
async function handleQuestion(db, { businessId, questionId, customerKey, contactPhone = null, note = false, nowMs = config.now() }) {
  const s = getSettings(db, businessId);
  if (!s.notify_phone || !s.notify_new) return "off";
  const business = getBusinessRow(db, businessId);
  const q = db.prepare("SELECT question FROM sss_sorular WHERE id = ? AND business_id = ?").get(questionId, businessId);
  if (!business || !business.active || !q) return "ignored";
  // note: gecikme haberi, geri arama ya da KVKK talebi; sahip müşteriye dönebilsin diye numara maskelenmez (yalnızca mesajda, kayıtlarda değil)
  const text = note ? `📩 ${q.question}${contactPhone ? `\n\nMüşteri: +${contactPhone}` : ""}` : `❓ Botun cevaplayamadığı soru (${maskPhone(customerKey)}):\n"${q.question}"\n\nCevabını panelde Sorular bölümünden ekleyebilirsiniz; bot bir dahakine bilir.`;
  const result = await deliver(db, business, s.notify_phone, text, nowMs, config.sender, null);
  config.log(`Sahip bildirimi (soru #${questionId}) ${maskPhone(s.notify_phone)} -> ${result}`);
  return result;
}

function emitQuestion(db, ev) {
  try {
    if (!config.sender) return;
    const p = new Promise((resolve) => setImmediate(resolve))
      .then(() => handleQuestion(db, ev))
      .catch((e) => {
        try { config.log("Sahip bildirimi gönderilemedi:", e && e.message); } catch {}
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  } catch {}
}

// Randevu oluşturulan/iptal edilen yerlerden çağrılır. Hemen döner; hiçbir zaman hata fırlatmaz.
// İptalde boşalan saat, bekleme listesindeki uygun müşteriye teklif edilir (src/bekleme.js).
function emit(db, ev) {
  try {
    require("./google-takvim").enqueue(db, ev); // Google Takvim bağlıysa eşitleme kuyruğuna (yalnızca veritabanı)
    if (!config.sender) return;
    if (ev && ev.type === "cancelled") {
      const w = new Promise((resolve) => setImmediate(resolve))
        .then(() => require("./bekleme").processCancel(db, { ...ev, nowMs: ev.nowMs || config.now() }, config.sender, config.log))
        .catch((e) => {
          try { config.log("Bekleme listesi teklifi gönderilemedi:", e && e.message); } catch {}
        })
        .finally(() => pending.delete(w));
      pending.add(w);
    }
    const p = new Promise((resolve) => setImmediate(resolve))
      .then(() => handleEvent(db, ev))
      .catch((e) => {
        try { config.log("Sahip bildirimi gönderilemedi:", e && e.message); } catch {}
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  } catch {
    // bildirim asla cevap akışını bozmaz
  }
}

// Testler için: bekleyen tüm bildirimler bitene kadar bekler
async function flush() {
  while (pending.size) await Promise.all([...pending]);
}

// Panelden "Test bildirimi gönder"
async function sendTest(db, businessId, nowMs = config.now()) {
  const s = getSettings(db, businessId);
  const business = getBusinessRow(db, businessId);
  if (!business) return "no_phone";
  const text = `🔔 Test bildirimi: ${business.name} bildirimleri bu numaraya gelecek. ${fmtTime(nowMs)}`;
  let result;
  try {
    const sample = ["Test Müşteri", `${localParts(nowMs).day} ${AYLAR[localParts(nowMs).month - 1]} ${fmtTime(nowMs)}`, "Test bildirimi", "oluşturuldu"];
    result = await deliver(db, business, s.notify_phone, text, nowMs, config.sender, sample);
  } catch (e) {
    config.log("Test bildirimi gönderilemedi:", e && e.message);
    result = "failed";
  }
  if (s.notify_phone) config.log(`Sahip test bildirimi ${maskPhone(s.notify_phone)} -> ${result}${resultNote(result)}`);
  return result;
}

// ---- Günlük özet: her dakika çağrılır; 08:00–11:59 arasında, işletme başına günde bir kez.
async function runDailySummaries(db, nowMs, { sender = config.sender, log = config.log } = {}) {
  const hour = localParts(nowMs).hour;
  if (hour < SUMMARY_HOUR || hour > SUMMARY_LAST_HOUR) return 0;
  if (!sender) return 0;
  const day = isoDay(nowMs);
  const rows = db
    .prepare(
      `SELECT s.business_id, s.notify_phone FROM owner_notify_settings s
       JOIN businesses b ON b.id = s.business_id AND b.active = 1
       LEFT JOIN owner_daily_summary_sent d ON d.business_id = s.business_id AND d.day = ?
       WHERE s.notify_daily_summary = 1 AND s.notify_phone IS NOT NULL AND d.business_id IS NULL`
    )
    .all(day);
  let count = 0;
  for (const r of rows) {
    // Önce kaydı al (yeniden başlatma / eşzamanlı tur iki kez göndermesin)
    const claim = db
      .prepare("INSERT OR IGNORE INTO owner_daily_summary_sent (business_id, day, result, sent_ms) VALUES (?, ?, 'pending', ?)")
      .run(r.business_id, day, nowMs);
    if (!claim.changes) continue;
    let result = "failed";
    try {
      const business = getBusinessRow(db, r.business_id);
      result = await deliver(db, business, r.notify_phone, summaryText(todaysAppointments(db, r.business_id, nowMs), nowMs), nowMs, sender);
    } catch (e) {
      log("Günlük özet hatası:", e && e.message);
    }
    db.prepare("UPDATE owner_daily_summary_sent SET result = ?, sent_ms = ? WHERE business_id = ? AND day = ?").run(result, nowMs, r.business_id, day);
    log(`Günlük özet (işletme #${r.business_id}, ${day}) ${maskPhone(r.notify_phone)} -> ${result}${resultNote(result)}`);
    count++;
  }
  return count;
}

// server.js: her dakika günlük özeti kontrol eder (bir tur bitmeden yenisi başlamaz)
function startDailySummary(db, { intervalMs = 60 * 1000 } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runDailySummaries(db, config.now());
    } catch (e) {
      try { config.log("Günlük özet hatası:", e && (e.stack || e.message)); } catch {}
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  emitQuestion,
  handleQuestion,
  migrate,
  configure,
  reset,
  emit,
  flush,
  handleEvent,
  deliver,
  sendTest,
  runDailySummaries,
  startDailySummary,
  getSettings,
  saveSettings,
  validateSettings,
  normalizeOwnerPhone,
  maskPhone,
  eventText,
  summaryText,
  templateParam,
  eventTemplateParams,
  whenText,
  ownerLastInbound,
  WINDOW_MS,
};
