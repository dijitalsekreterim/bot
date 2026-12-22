// Personel girişi: işletme sahibi bir personeline tek kullanımlık davet bağlantısı oluşturur (72 saat).
// Personel ("personel" rolü) yalnızca kendi takvimini görür, kendi randevusunu ekler ve Geldi / Gelmedi işaretler;
// ayarlara, diğer personelin randevularına ve müşterilerinin telefonlarına erişemez.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const crypto = require("crypto");
const staffMod = require("../staff");

const INVITE_TTL_MS = 72 * 3600 * 1000;
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function migrate(db) {
  const add = (table, name, def) => {
    if (!columns(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  add("panel_users", "staff_id", "INTEGER"); // personel hesabının bağlı olduğu personel kaydı
  add("panel_users", "pwa_hint_hidden", "INTEGER NOT NULL DEFAULT 0"); // "Ana ekrana ekle" ipucu kapatıldı
  add("panel_tokens", "staff_id", "INTEGER");
}

// Personel hesabının bağlı personel kaydı (aktif değilse null: giriş yapsa da panel kapalı)
function staffOf(db, userId, businessId) {
  const u = db.prepare("SELECT role, staff_id FROM panel_users WHERE id = ? AND business_id = ?").get(userId, businessId);
  if (!u || u.role !== "personel" || u.staff_id == null) return null;
  const s = staffMod.getStaff(db, businessId, u.staff_id);
  return s && s.active ? s : null;
}

// Personelin açabildiği sayfalar; diğer her şey yalnızca işletme sahibine açıktır
function allowed(path, method) {
  if ((path === "/panel/randevular" || path === "/panel" || path === "/") && method === "GET") return true;
  if (path === "/panel/randevular/yeni") return true;
  if (/^\/panel\/randevular\/\d{1,12}$/.test(path) && method === "GET") return true;
  if (/^\/panel\/randevular\/\d{1,12}\/(geldi|gelmedi|atis)$/.test(path) && method === "POST") return true;
  if (path === "/panel/cikis" || path === "/panel/sifre" || path === "/panel/ana-ekran-gizle") return true;
  return false;
}

function issueInvite(db, businessId, staffId, nowMs) {
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("DELETE FROM panel_tokens WHERE expires_ms <= ? OR used_ms IS NOT NULL").run(nowMs);
  db.prepare("DELETE FROM panel_tokens WHERE kind = 'personel' AND business_id = ? AND staff_id = ?").run(businessId, staffId);
  db.prepare("INSERT INTO panel_tokens (token_hash, kind, business_id, user_id, staff_id, expires_ms, created_ms) VALUES (?, 'personel', ?, NULL, ?, ?, ?)").run(
    sha256(token), businessId, staffId, nowMs + INVITE_TTL_MS, nowMs
  );
  return { token, expiresMs: nowMs + INVITE_TTL_MS };
}

const accountOf = (db, businessId, staffId) =>
  db.prepare("SELECT id, email FROM panel_users WHERE business_id = ? AND role = 'personel' AND staff_id = ?").get(businessId, staffId) || null;

function createAccount(db, { email, passwordHash, businessId, staffId, name, nowMs }) {
  return Number(
    db
      .prepare("INSERT INTO panel_users (email, password_hash, business_id, created_ms, role, name, staff_id) VALUES (?, ?, ?, ?, 'personel', ?, ?)")
      .run(email, passwordHash, businessId, nowMs, name, staffId).lastInsertRowid
  );
}

// Girişi kaldır: hesap ve tüm oturumları silinir (yalnızca bu işletmenin personel hesabı)
function removeAccount(db, businessId, staffId) {
  const u = accountOf(db, businessId, staffId);
  if (!u) return false;
  db.prepare("DELETE FROM panel_sessions WHERE user_id = ?").run(u.id);
  db.prepare("DELETE FROM panel_tokens WHERE user_id = ?").run(u.id);
  return db.prepare("DELETE FROM panel_users WHERE id = ? AND role = 'personel'").run(u.id).changes > 0;
}

const hintHidden = (db, userId) => {
  const u = db.prepare("SELECT pwa_hint_hidden FROM panel_users WHERE id = ?").get(userId);
  return !!(u && u.pwa_hint_hidden);
};
const hideHint = (db, userId) => db.prepare("UPDATE panel_users SET pwa_hint_hidden = 1 WHERE id = ?").run(userId);

module.exports = { migrate, staffOf, allowed, issueInvite, accountOf, createAccount, removeAccount, hintHidden, hideHint, INVITE_TTL_MS };
