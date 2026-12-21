// Panel veritabanı: kullanıcılar, oturumlar, kurulum bağlantısı ve işletmeye göre sınırlanmış sorgular.
// Var olan tablolara dokunulmaz; yeni tablolar CREATE TABLE IF NOT EXISTS ile eklenir.
const crypto = require("crypto");
const reminders = require("../reminders");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function migrate(db) {
  reminders.migrate(db); // reminders_sent tablosu elle eklenen randevular için de kullanılır
  db.exec(`
    CREATE TABLE IF NOT EXISTS panel_users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,          -- scrypt$N$r$p$tuz$özet
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      created_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS panel_sessions (
      id_hash TEXT PRIMARY KEY,             -- çerezdeki kimliğin sha256 özeti
      user_id INTEGER NOT NULL REFERENCES panel_users(id),
      csrf TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_panel_sessions_user ON panel_sessions(user_id);
    CREATE TABLE IF NOT EXISTS panel_setup_tokens (
      token_hash TEXT PRIMARY KEY,          -- tek kullanımlık kurulum bağlantısının sha256 özeti
      expires_ms INTEGER NOT NULL
    );
  `);
}

// ---- Kullanıcılar
const countUsers = (db) => db.prepare("SELECT COUNT(*) AS n FROM panel_users").get().n;
const getUserByEmail = (db, email) => db.prepare("SELECT * FROM panel_users WHERE email = ?").get(email);
const getUser = (db, id) => db.prepare("SELECT * FROM panel_users WHERE id = ?").get(id);
function createUser(db, { email, passwordHash, businessId, nowMs }) {
  const r = db
    .prepare("INSERT INTO panel_users (email, password_hash, business_id, created_ms) VALUES (?, ?, ?, ?)")
    .run(email, passwordHash, businessId, nowMs);
  return Number(r.lastInsertRowid);
}
const setPassword = (db, userId, hash) => db.prepare("UPDATE panel_users SET password_hash = ? WHERE id = ?").run(hash, userId);

// ---- Kurulum bağlantısı
const SETUP_TTL_MS = 24 * 60 * 60 * 1000;
// Panel kullanıcısı yoksa eski bağlantıları siler, yenisini üretir ve düz token'ı döndürür (sadece özeti saklanır).
function issueSetupToken(db, nowMs) {
  if (countUsers(db) > 0) return null;
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("DELETE FROM panel_setup_tokens").run();
  db.prepare("INSERT INTO panel_setup_tokens (token_hash, expires_ms) VALUES (?, ?)").run(sha256(token), nowMs + SETUP_TTL_MS);
  return token;
}
function validSetupToken(db, token, nowMs) {
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) return false;
  const row = db.prepare("SELECT expires_ms FROM panel_setup_tokens WHERE token_hash = ?").get(sha256(token));
  return !!row && row.expires_ms > nowMs && countUsers(db) === 0;
}
const clearSetupTokens = (db) => db.prepare("DELETE FROM panel_setup_tokens").run();

// ---- Oturumlar
function createSession(db, userId, nowMs, ttlMs) {
  const id = crypto.randomBytes(32).toString("hex");
  const csrf = crypto.randomBytes(24).toString("hex");
  db.prepare("DELETE FROM panel_sessions WHERE expires_ms <= ?").run(nowMs);
  db.prepare("INSERT INTO panel_sessions (id_hash, user_id, csrf, expires_ms, created_ms) VALUES (?, ?, ?, ?, ?)").run(
    sha256(id),
    userId,
    csrf,
    nowMs + ttlMs,
    nowMs
  );
  return id;
}
function findSession(db, id) {
  return db
    .prepare(
      `SELECT s.id_hash, s.user_id, s.csrf, s.expires_ms, u.email, u.business_id
       FROM panel_sessions s JOIN panel_users u ON u.id = s.user_id WHERE s.id_hash = ?`
    )
    .get(sha256(id));
}
const touchSession = (db, idHash, expiresMs) => db.prepare("UPDATE panel_sessions SET expires_ms = ? WHERE id_hash = ?").run(expiresMs, idHash);
const deleteSession = (db, idHash) => db.prepare("DELETE FROM panel_sessions WHERE id_hash = ?").run(idHash);
const deleteOtherSessions = (db, userId, keepHash) =>
  db.prepare("DELETE FROM panel_sessions WHERE user_id = ? AND id_hash <> ?").run(userId, keepHash);

// ---- İşletme
const listBusinesses = (db) => db.prepare("SELECT id, name FROM businesses ORDER BY id").all();
function getBusiness(db, id) {
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
  if (!b) return null;
  let hours = {};
  try { hours = JSON.parse(b.hours_json) || {}; } catch { hours = {}; }
  return { ...b, hours };
}
const saveHours = (db, businessId, hours) =>
  db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(JSON.stringify(hours), businessId);
const saveSettings = (db, businessId, s) =>
  db
    .prepare(
      "UPDATE businesses SET name = ?, slot_step_min = ?, min_lead_min = ?, booking_days = ?, max_active_per_customer = ?, parallel_capacity = ?, buffer_min = ? WHERE id = ?"
    )
    .run(s.name, s.slot_step_min, s.min_lead_min, s.booking_days, s.max_active_per_customer, s.parallel_capacity ?? 1, s.buffer_min ?? 0, businessId);

// ---- Hizmetler (pasifler dahil)
const listServices = (db, businessId) =>
  db.prepare("SELECT * FROM services WHERE business_id = ? ORDER BY active DESC, sort, id").all(businessId);
const getServiceAny = (db, businessId, id) => db.prepare("SELECT * FROM services WHERE business_id = ? AND id = ?").get(businessId, id);
// Bekleme alanları verilmezse (ör. kurulum sihirbazı) beklemesiz hizmet; duration_min her zaman toplam süre
const waitParts = (s) => [s.active_before_min ?? s.duration_min, s.wait_min || 0, s.active_after_min || 0];
function addService(db, businessId, s) {
  const r = db
    .prepare("INSERT INTO services (business_id, name, duration_min, price_text, sort, active_before_min, wait_min, active_after_min) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(businessId, s.name, s.duration_min, s.price_text || null, s.sort, ...waitParts(s));
  return Number(r.lastInsertRowid);
}
const updateService = (db, businessId, id, s) =>
  db
    .prepare("UPDATE services SET name = ?, duration_min = ?, price_text = ?, sort = ?, active_before_min = ?, wait_min = ?, active_after_min = ? WHERE id = ? AND business_id = ?")
    .run(s.name, s.duration_min, s.price_text || null, s.sort, ...waitParts(s), id, businessId).changes > 0;
const setServiceActive = (db, businessId, id, active) =>
  db.prepare("UPDATE services SET active = ? WHERE id = ? AND business_id = ?").run(active ? 1 : 0, id, businessId).changes > 0;

// ---- Randevular
const APPT_SELECT = `
  SELECT a.*, s.name AS service_name, c.phone AS known_phone, c.name AS known_name, st.name AS staff_name
  FROM appointments a
  JOIN services s ON s.id = a.service_id
  LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
  LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone`;

// staffId verilirse yalnızca o personelin randevuları
function listAppointments(db, businessId, fromMs, toMs, desc = false, staffId = null) {
  const sf = staffId != null ? " AND a.staff_id = ?" : "";
  const args = [businessId, fromMs, toMs, ...(staffId != null ? [staffId] : [])];
  return db
    .prepare(`${APPT_SELECT} WHERE a.business_id = ? AND a.start_ms >= ? AND a.start_ms < ?${sf} ORDER BY a.start_ms ${desc ? "DESC" : "ASC"}, a.id`)
    .all(...args);
}
const getAppointment = (db, businessId, id) => db.prepare(`${APPT_SELECT} WHERE a.business_id = ? AND a.id = ?`).get(businessId, id);
const countConfirmed = (db, businessId, fromMs, toMs, staffId = null) =>
  staffId != null
    ? db
        .prepare("SELECT COUNT(*) AS n FROM appointments WHERE business_id = ? AND status = 'confirmed' AND start_ms >= ? AND start_ms < ? AND staff_id = ?")
        .get(businessId, fromMs, toMs, staffId).n
    : db
        .prepare("SELECT COUNT(*) AS n FROM appointments WHERE business_id = ? AND status = 'confirmed' AND start_ms >= ? AND start_ms < ?")
        .get(businessId, fromMs, toMs).n;
// Başlama saati geçmiş randevu iptal edilemez (koşul aynı sorguda)
const cancelByOwner = (db, businessId, id, nowMs) =>
  db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ? AND business_id = ? AND status = 'confirmed' AND start_ms > ?").run(id, businessId, nowMs)
    .changes > 0;
const findCustomerKeyByPhone = (db, businessId, phone) => {
  const r = db.prepare("SELECT customer_key FROM customers WHERE business_id = ? AND phone = ? ORDER BY updated_ms DESC LIMIT 1").get(businessId, phone);
  return r ? r.customer_key : null;
};
// Telefonu olmayan elle randevuya hatırlatma gönderilemez; hatırlatıcı boşuna denemesin
function skipReminders(db, appointmentId, nowMs) {
  const ins = db.prepare("INSERT OR IGNORE INTO reminders_sent (appointment_id, kind, result, sent_ms) VALUES (?, ?, 'skipped', ?)");
  ins.run(appointmentId, "24h", nowMs);
  ins.run(appointmentId, "2h", nowMs);
}

module.exports = {
  sha256,
  migrate,
  countUsers,
  getUserByEmail,
  getUser,
  createUser,
  setPassword,
  issueSetupToken,
  validSetupToken,
  clearSetupTokens,
  createSession,
  findSession,
  touchSession,
  deleteSession,
  deleteOtherSessions,
  listBusinesses,
  getBusiness,
  saveHours,
  saveSettings,
  listServices,
  getServiceAny,
  addService,
  updateService,
  setServiceActive,
  listAppointments,
  getAppointment,
  countConfirmed,
  cancelByOwner,
  findCustomerKeyByPhone,
  skipReminders,
};
