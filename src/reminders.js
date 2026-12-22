// Randevu hatırlatmaları: randevudan 24 saat ve 2 saat önce müşteriye mesaj.
//
// WhatsApp kuralı: müşteri son 24 saat içinde yazdıysa serbest metin gönderilebilir.
// Daha eskiyse sadece Meta'nın onayladığı bir şablon (template) gönderilebilir.
// REMINDER_TEMPLATE_V2 (Geliyorum / Ertele / İptal hızlı cevap düğmeli şablon) girilmişse o, yoksa REMINDER_TEMPLATE
// kullanılır; ikisi de yoksa pencere dışındaki hatırlatma atlanır ve kayda yazılır.
// Pencere içindeki hatırlatma üç düğmeli etkileşimli mesajdır (gönderilemezse düz metne düşer).
const { DAY_MS, fmtTime, fmtDate, startOfLocalDay } = require("./time");
const { buttonsReply } = require("./interactive");

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * HOUR_MS;

// kind: hatırlatma türü; before: randevudan ne kadar önce; minGap: randevu bundan daha
// yakın bir zamanda alındıysa bu hatırlatma gereksiz sayılır.
const KINDS = [
  { kind: "24h", before: 24 * HOUR_MS, minGap: 6 * HOUR_MS },
  { kind: "2h", before: 2 * HOUR_MS, minGap: 3 * HOUR_MS },
];

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminders_sent (
      appointment_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      result TEXT NOT NULL,          -- sent | template | skipped | failed | paused (işletme askıda)
      sent_ms INTEGER NOT NULL,
      PRIMARY KEY (appointment_id, kind)
    );
    CREATE TABLE IF NOT EXISTS last_inbound (
      business_id INTEGER NOT NULL,
      customer_phone TEXT NOT NULL,
      last_ms INTEGER NOT NULL,
      PRIMARY KEY (business_id, customer_phone)
    );
  `);
}

// Müşteriden mesaj geldikçe çağrılır (24 saat penceresi için)
function touchInbound(db, businessId, phone, nowMs) {
  db.prepare(
    `INSERT INTO last_inbound (business_id, customer_phone, last_ms) VALUES (?, ?, ?)
     ON CONFLICT (business_id, customer_phone) DO UPDATE SET last_ms = MAX(last_ms, excluded.last_ms)`
  ).run(businessId, phone, nowMs);
}

// Şu anda gönderilmesi gereken hatırlatmalar
function dueReminders(db, nowMs) {
  const out = [];
  for (const k of KINDS) {
    const rows = db
      .prepare(
        `SELECT a.*, s.name AS service_name, b.name AS business_name, b.phone_number_id, li.last_ms, c.phone AS known_phone,
                st.name AS staff_name
         FROM appointments a
         JOIN services s ON s.id = a.service_id
         LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
         JOIN businesses b ON b.id = a.business_id AND b.active = 1
         LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
         LEFT JOIN last_inbound li ON li.business_id = a.business_id AND li.customer_phone = a.customer_phone
         LEFT JOIN reminders_sent r ON r.appointment_id = a.id AND r.kind = ?
         WHERE a.status = 'confirmed' AND r.appointment_id IS NULL
           AND a.start_ms > ? AND a.start_ms <= ?
           AND a.start_ms - a.created_ms >= ?`
      )
      .all(k.kind, nowMs, nowMs + k.before, k.minGap);
    for (const a of rows) {
      // 24 saatlik hatırlatma 2 saatlik hatırlatmanın aralığına düştüyse (geç kalındıysa) atla
      if (k.kind === "24h" && a.start_ms - nowMs <= 2 * HOUR_MS) continue;
      out.push({ ...a, kind: k.kind, inWindow: a.last_ms != null && nowMs - a.last_ms < WINDOW_MS });
    }
  }
  return out;
}

function dayWord(startMs, nowMs) {
  const diff = Math.round((startOfLocalDay(startMs) - startOfLocalDay(nowMs)) / DAY_MS);
  if (diff === 0) return "bugün";
  if (diff === 1) return "yarın";
  return fmtDate(startMs);
}

function reminderText(r, nowMs) {
  const day = dayWord(r.start_ms, nowMs);
  const when = `${day.charAt(0).toLocaleUpperCase("tr")}${day.slice(1)} saat ${fmtTime(r.start_ms)}`;
  // İşletme adına ek (-da/-de) getirmemek için ayrı yazılır
  return (
    `⏰ Randevu hatırlatması\n${when}\n${r.business_name} · ${r.service_name}${r.staff_name ? ` · ${r.staff_name}` : ""}\n\n` +
    `Gelemeyecekseniz "randevularım" yazıp iptal edebilirsiniz.`
  );
}

// Düğmelerin kimlikleri randevu numarasını taşır: eski bir hatırlatmadaki düğme başka randevuyu etkilemez
const reminderButtonIds = (id) => [`rm:ok:${id}`, `rm:er:${id}`, `rm:ip:${id}`];

// beforeInfo: güzellik merkezinde hizmetin "Randevu öncesi bilgi" metni (yalnızca pencere içindeki serbest mesajda)
function reminderMessage(r, nowMs, beforeInfo = null) {
  const body = reminderText(r, nowMs).replace(/\n\nGelemeyecekseniz[^\n]*$/, `${beforeInfo ? `\n\n${beforeInfo}` : ""}\n\nGelebilecek misiniz?`);
  const [ok, er, ip] = reminderButtonIds(r.id);
  return buttonsReply(body, [
    { id: ok, title: "✅ Geliyorum", text: "Geliyorum" },
    { id: er, title: "🔁 Ertele", text: "Ertele (başka saat)" },
    { id: ip, title: "❌ İptal", text: "İptal" },
  ]);
}

// Şablon parametreleri: {{1}} işletme, {{2}} gün ve saat, {{3}} hizmet (personel varsa "Saç kesimi · Ahmet")
function templateParams(r, nowMs) {
  return [r.business_name, `${dayWord(r.start_ms, nowMs)} ${fmtTime(r.start_ms)}`, r.staff_name ? `${r.service_name} · ${r.staff_name}` : r.service_name];
}

function markReminder(db, appointmentId, kind, result, nowMs) {
  db.prepare("INSERT OR IGNORE INTO reminders_sent (appointment_id, kind, result, sent_ms) VALUES (?, ?, ?, ?)").run(
    appointmentId,
    kind,
    result,
    nowMs
  );
}

// Askıdaki / denemesi biten işletmenin hatırlatması gönderilmez ve "başarısız" sayılmaz: "paused" olarak bekler.
// İşletme yeniden açıldığında randevusu hâlâ gelecekteyse kayıt silinir ve hatırlatma normal zamanında tekrar
// denenir; randevu geçmişse, iptal edildiyse ya da 24 saatlik hatırlatmanın zamanı geçtiyse "skipped" olur.
// Önceki sürümde askı yüzünden "failed" yazılmış kayıtlar da (işletme hâlâ askıdaysa) "paused" sayılır.
const defaultIsBlocked = (b, nowMs) => require("./yonetim").isBlocked(b, nowMs);

function resumePaused(db, nowMs, isBlocked, log) {
  const rows = db
    .prepare(
      `SELECT r.appointment_id, r.kind, r.result, a.status, a.start_ms, a.business_id
       FROM reminders_sent r JOIN appointments a ON a.id = r.appointment_id
       WHERE r.result = 'paused' OR (r.result = 'failed' AND a.status = 'confirmed' AND a.start_ms > ?)`
    )
    .all(nowMs);
  if (!rows.length) return;
  const blocked = blockedCheck(db, nowMs, isBlocked);
  const setResult = db.prepare("UPDATE reminders_sent SET result = ?, sent_ms = ? WHERE appointment_id = ? AND kind = ?");
  const remove = db.prepare("DELETE FROM reminders_sent WHERE appointment_id = ? AND kind = ?");
  for (const r of rows) {
    const isBlockedNow = blocked(r.business_id);
    if (r.result === "failed") {
      if (isBlockedNow) setResult.run("paused", nowMs, r.appointment_id, r.kind); // eski sürümden kalan askı kaydı
      continue;
    }
    if (isBlockedNow) continue;
    const tooLate = r.status !== "confirmed" || r.start_ms <= nowMs || (r.kind === "24h" && r.start_ms - nowMs <= 2 * HOUR_MS);
    if (tooLate) setResult.run("skipped", nowMs, r.appointment_id, r.kind);
    else remove.run(r.appointment_id, r.kind);
    log(`Hatırlatma ${r.kind} #${r.appointment_id} işletme açıldı -> ${tooLate ? "skipped" : "yeniden denenecek"}`);
  }
}

// İşletme başına bir kez okunur (aynı tur içinde)
function blockedCheck(db, nowMs, isBlocked) {
  const cache = new Map();
  const get = db.prepare("SELECT * FROM businesses WHERE id = ?");
  return (businessId) => {
    if (!cache.has(businessId)) {
      const b = get.get(businessId);
      cache.set(businessId, !b || !!isBlocked(b, nowMs));
    }
    return cache.get(businessId);
  };
}

// Hatırlatmaları gönderir. send: { text(pnid, to, body), template(pnid, to, name, lang, params) } -> Promise<boolean>
async function runReminders(db, nowMs, send, { template = process.env.REMINDER_TEMPLATE, templateV2 = process.env.REMINDER_TEMPLATE_V2, lang = "tr", log = () => {}, isBlocked = defaultIsBlocked } = {}) {
  resumePaused(db, nowMs, isBlocked, log);
  const due = dueReminders(db, nowMs);
  const blocked = blockedCheck(db, nowMs, isBlocked);
  for (const r of due) {
    let result;
    if (blocked(r.business_id)) {
      markReminder(db, r.id, r.kind, "paused", nowMs);
      log(`Hatırlatma ${r.kind} #${r.id} -> paused (işletme askıda ya da denemesi bitmiş)`);
      continue;
    }
    if (r.inWindow) {
      result = (await send.text(r.phone_number_id, r.known_phone || r.customer_phone, reminderMessage(r, nowMs, require("./guzellik").beforeInfoFor(db, r)))) ? "sent" : "failed";
    } else if (templateV2) {
      const ok = await send.template(r.phone_number_id, r.known_phone || r.customer_phone, templateV2, lang, templateParams(r, nowMs), reminderButtonIds(r.id));
      result = ok ? "template" : "failed";
    } else if (template) {
      result = (await send.template(r.phone_number_id, r.known_phone || r.customer_phone, template, lang, templateParams(r, nowMs)))
        ? "template"
        : "failed";
    } else {
      result = "skipped";
    }
    markReminder(db, r.id, r.kind, result, nowMs);
    log(`Hatırlatma ${r.kind} #${r.id} -> ${result}${result === "skipped" ? " (24 saat penceresi dışında, şablon yok)" : ""}`);
  }
  return due.length;
}

module.exports = { migrate, touchInbound, dueReminders, runReminders, reminderText, reminderMessage, reminderButtonIds, templateParams, HOUR_MS };
