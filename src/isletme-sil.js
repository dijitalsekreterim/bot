// Bir işletmeyi ve ona ait tüm verileri kalıcı olarak siler (yalnızca yönetici panelinden, adı yazılarak onaylanır).
// 1) Önce veritabanının tutarlı bir kopyası alınır: <yedek klasörü>/silme-oncesi-YYYYMMDD-HHMM-<id>.db
//    Yedek alınamazsa hiçbir şey silinmez.
// 2) Tek bir işlemde (BEGIN IMMEDIATE) ilişkili tüm satırlar silinir. Tablolar şemadan bulunur, böylece ileride
//    eklenecek tablolar da kapsanır:
//    - appointment_id sütunu olan tablolar: işletmenin randevularına ait satırlar (hatırlatma, yorum isteği, form onayı)
//    - user_id sütunu olan tablolar: işletmenin panel kullanıcılarına ait satırlar (oturum, davet/şifre bağlantısı)
//    - staff_id / service_id sütunu olan tablolar: personel-hizmet eşleşmeleri
//    - business_id sütunu olan tüm tablolar
//    - en son randevular, personel, hizmetler, panel kullanıcıları ve işletmenin kendisi
//    processed_messages (Meta mesaj kimlikleri, işletmeyle bağı yok) ve panel_setup_tokens (kişisel veri yok) kapsam dışıdır.
//    abonelik_odemeleri (isletme_id sütunu) bilerek silinmez: muhasebe kaydıdır (vergi mevzuatı gereği saklanır).
const backup = require("./backup");

const SAFE = /^[a-z_][a-z0-9_]*$/i;
const LAST = ["appointments", "staff", "services", "panel_users"];

function tablesWithColumns(db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((t) => t.name)
    .filter((n) => SAFE.test(n))
    .map((name) => ({ name, cols: new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name)) }));
}

// Dönüş: { ok: true, backupFile, deleted: { tablo: satır } } ya da { ok: false, error }
function deleteBusiness(db, businessId, { dbPath, dir, nowMs = Date.now() } = {}) {
  const id = Number(businessId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "geçersiz kimlik" };
  if (!db.prepare("SELECT 1 FROM businesses WHERE id = ?").get(id)) return { ok: false, error: "işletme yok" };
  const snap = backup.snapshot(db, { dbPath, dir, nowMs, label: `silme-oncesi`, suffix: String(id) });
  if (!snap.ok) return { ok: false, error: `Yedek alınamadı: ${snap.error || snap.skipped || "bilinmiyor"}` };
  const tables = tablesWithColumns(db);
  const has = (name) => tables.some((t) => t.name === name);
  const deleted = {};
  const run = (table, sql, ...args) => {
    const n = db.prepare(sql).run(...args).changes;
    if (n) deleted[table] = (deleted[table] || 0) + n;
  };
  // Google Takvim bağlantısı varsa belirteç silmeden önce alınır, silme bitince Google'da iptal edilir
  let googleToken = null;
  try { googleToken = require("./google-takvim").tokenForDeletion(db, id); } catch {}
  const APPTS = "SELECT id FROM appointments WHERE business_id = ?";
  const USERS = "SELECT id FROM panel_users WHERE business_id = ?";
  const STAFF = "SELECT id FROM staff WHERE business_id = ?";
  const SERVICES = "SELECT id FROM services WHERE business_id = ?";
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const t of tables) {
      if (t.name === "appointments" || t.name === "businesses") continue;
      if (t.cols.has("appointment_id") && has("appointments")) run(t.name, `DELETE FROM ${t.name} WHERE appointment_id IN (${APPTS})`, id);
      if (t.cols.has("user_id") && t.name !== "panel_users" && has("panel_users")) run(t.name, `DELETE FROM ${t.name} WHERE user_id IN (${USERS})`, id);
      if (t.cols.has("staff_id") && t.name !== "staff" && has("staff")) run(t.name, `DELETE FROM ${t.name} WHERE staff_id IN (${STAFF})`, id);
      if (t.cols.has("service_id") && t.name !== "services" && has("services")) run(t.name, `DELETE FROM ${t.name} WHERE service_id IN (${SERVICES})`, id);
    }
    for (const t of tables) {
      if (t.name === "businesses" || LAST.includes(t.name) || !t.cols.has("business_id")) continue;
      run(t.name, `DELETE FROM ${t.name} WHERE business_id = ?`, id);
    }
    for (const name of LAST) if (has(name)) run(name, `DELETE FROM ${name} WHERE business_id = ?`, id);
    run("businesses", "DELETE FROM businesses WHERE id = ?", id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    return { ok: false, error: e.message, backupFile: snap.file };
  }
  if (googleToken) require("./google-takvim").revoke(googleToken).catch(() => {});
  return { ok: true, backupFile: snap.file, deleted, googleRevoked: !!googleToken };
}

module.exports = { deleteBusiness };
