// Randevuya katılım: müşterinin hatırlatmadaki "Geliyorum" onayı ve işletmenin "Geldi / Gelmedi" işareti.
// Veritabanı değişiklikleri yalnızca eklemelidir; boş sütun = bilinmiyor (eski davranış).
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

const ATTENDANCE = new Set(["geldi", "gelmedi"]);
// Bu sayıda "gelmedi" işareti olan müşteriye bot, yeni randevuyu kaydetmeden önce nazik bir ek onay sorar
const NO_SHOW_LIMIT = 2;

function migrate(db) {
  const have = columns(db, "appointments");
  if (!have.has("customer_confirmed_ms")) db.exec("ALTER TABLE appointments ADD COLUMN customer_confirmed_ms INTEGER"); // "Geliyorum" zamanı
  if (!have.has("attendance")) db.exec("ALTER TABLE appointments ADD COLUMN attendance TEXT"); // geldi | gelmedi | NULL
}

// Müşteri "Geliyorum" dedi (yalnızca kendi, gelecekteki, onaylı randevusu)
function confirmByCustomer(db, businessId, phone, id, nowMs) {
  return db
    .prepare("UPDATE appointments SET customer_confirmed_ms = ? WHERE id = ? AND business_id = ? AND customer_phone = ? AND status = 'confirmed' AND start_ms > ?")
    .run(nowMs, id, businessId, phone, nowMs).changes > 0;
}

// İşletme işaretler: başlama saati gelmiş, onaylı randevu; değer geldi | gelmedi. Tekrar işaretlenirse değişir.
function mark(db, businessId, id, value, nowMs) {
  if (!ATTENDANCE.has(value)) return false;
  const ok = db
    .prepare("UPDATE appointments SET attendance = ? WHERE id = ? AND business_id = ? AND status = 'confirmed' AND start_ms <= ?")
    .run(value, id, businessId, nowMs).changes > 0;
  if (ok) require("./guzellik").onAttendance(db, businessId, id, value); // seans paketi: Geldi'de bir seans düşer, Gelmedi'de geri alınır
  return ok;
}

const noShowCount = (db, businessId, customerKey) =>
  db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE business_id = ? AND customer_phone = ? AND attendance = 'gelmedi'").get(businessId, customerKey).n;

module.exports = { migrate, confirmByCustomer, mark, noShowCount, NO_SHOW_LIMIT, ATTENDANCE };
