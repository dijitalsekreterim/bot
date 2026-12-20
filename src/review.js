// Google yorum isteği: randevu bittikten REVIEW_DELAY_HOURS (varsayılan 3) saat sonra müşteriye,
// işletme "İşletme bilgileri" sayfasında Google yorum bağlantısı girdiyse, tek seferlik nazik bir mesaj.
//
// Kurallar:
// - Sadece gerçekleşmiş (iptal edilmemiş) randevular; her randevu için en fazla bir kez.
// - Randevu bitişinden 48 saatten eski olanlar için gönderilmez (sunucu uzun süre kapalı kalırsa
//   eski müşterilere toplu mesaj gitmesin).
// - Aynı müşteriye aynı işletmeden 30 gün içinde ikinci istek gitmez.
// - Herkese gönderilir (yalnızca memnun müşteriye sormak Google kurallarına aykırıdır), ödül/indirim vaat edilmez.
// - WhatsApp 24 saat kuralı: pencere içindeyse düz metin; değilse REVIEW_TEMPLATE varsa şablon,
//   yoksa atlanır ve kaydedilir.
const { ctaReply } = require("./whatsapp");
const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * HOUR_MS;
const MAX_AGE_MS = 48 * HOUR_MS;
const COOLDOWN_MS = 30 * 24 * HOUR_MS;

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_requests (
      appointment_id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      result TEXT NOT NULL,          -- sent | template | skipped | failed
      sent_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS review_requests_customer ON review_requests (business_id, customer_key, sent_ms);
  `);
}

const delayMs = () => {
  const h = Number(process.env.REVIEW_DELAY_HOURS);
  return (Number.isFinite(h) && h >= 0 && h <= 24 ? h : 3) * HOUR_MS;
};

function dueRequests(db, nowMs, delay = delayMs()) {
  return db
    .prepare(
      `SELECT a.id, a.business_id, a.customer_phone AS customer_key, a.customer_name, a.end_ms,
              s.name AS service_name, b.name AS business_name, b.phone_number_id, b.review_url,
              c.phone AS known_phone, COALESCE(a.customer_name, c.name) AS name, li.last_ms
       FROM appointments a
       JOIN services s ON s.id = a.service_id
       JOIN businesses b ON b.id = a.business_id AND b.active = 1
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       LEFT JOIN last_inbound li ON li.business_id = a.business_id AND li.customer_phone = a.customer_phone
       LEFT JOIN review_requests rr ON rr.appointment_id = a.id
       WHERE a.status = 'confirmed' AND rr.appointment_id IS NULL
         AND b.review_url IS NOT NULL AND b.review_url != ''
         AND a.end_ms + ? <= ? AND a.end_ms > ?
         AND a.customer_phone NOT LIKE 'elle:%'
       ORDER BY a.end_ms`
    )
    .all(delay, nowMs, nowMs - MAX_AGE_MS);
}

function recentlyAsked(db, businessId, customerKey, nowMs) {
  return !!db
    .prepare("SELECT 1 FROM review_requests WHERE business_id = ? AND customer_key = ? AND sent_ms > ? AND result IN ('sent','template') LIMIT 1")
    .get(businessId, customerKey, nowMs - COOLDOWN_MS);
}

function firstName(name) {
  const n = String(name || "").trim().split(/\s+/)[0];
  return n && n.length <= 30 ? n : "";
}

// Düğmeli mesaj: bağlantı "⭐ Yorum yaz" düğmesi olarak görünür (gönderilemezse düz metne düşer)
function reviewText(r) {
  const hi = firstName(r.name) ? `Merhaba ${firstName(r.name)}!` : "Merhaba!";
  const body =
    `${hi} Bugün ${r.business_name} olarak sizi ağırlamaktan mutluluk duyduk 🙏\n\n` +
    `Deneyiminizi Google'da birkaç kelimeyle paylaşırsanız çok seviniriz. Aşağıdaki düğmeye dokunmanız yeterli.\n\n` +
    `Teşekkür ederiz, tekrar görüşmek üzere!`;
  return ctaReply(body, "⭐ Yorum yaz", r.review_url);
}

// Şablon parametreleri: {{1}} işletme adı, {{2}} hizmet, {{3}} Google yorum bağlantısı
function templateParams(r) {
  return [r.business_name, r.service_name, r.review_url];
}

function mark(db, r, result, nowMs) {
  db.prepare("INSERT OR IGNORE INTO review_requests (appointment_id, business_id, customer_key, result, sent_ms) VALUES (?, ?, ?, ?, ?)").run(
    r.id,
    r.business_id,
    r.customer_key,
    result,
    nowMs
  );
}

// send: { text(pnid, to, body), template(pnid, to, name, lang, params) } -> Promise<boolean>
async function runReviewRequests(db, nowMs, send, { template = process.env.REVIEW_TEMPLATE, lang = "tr", log = () => {} } = {}) {
  const due = dueRequests(db, nowMs);
  for (const r of due) {
    let result;
    try {
      if (recentlyAsked(db, r.business_id, r.customer_key, nowMs)) {
        result = "skipped";
      } else if (r.last_ms != null && nowMs - r.last_ms < WINDOW_MS) {
        result = (await send.text(r.phone_number_id, r.known_phone || r.customer_key, reviewText(r))) ? "sent" : "failed";
      } else if (template) {
        result = (await send.template(r.phone_number_id, r.known_phone || r.customer_key, template, lang, templateParams(r))) ? "template" : "failed";
      } else {
        result = "skipped";
      }
    } catch (e) {
      result = "failed";
      log("Yorum isteği hatası:", e && e.message);
    }
    mark(db, r, result, nowMs);
    log(`Yorum isteği #${r.id} -> ${result}`);
  }
  return due.length;
}

module.exports = { migrate, dueRequests, runReviewRequests, reviewText, templateParams, HOUR_MS };
