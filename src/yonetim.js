// Platform yönetimi: roller (sahip / yönetici), işletme durumu ve paketi, deneme süresi,
// tek kullanımlık davet ve şifre sıfırlama bağlantıları, kendi kendine kayıt.
// Veritabanı değişiklikleri yalnızca eklemelidir (yeni sütun / yeni tablo).
const crypto = require("crypto");
const { DAY_MS } = require("./time");
const { handleMessage } = require("./flow");
const staffMod = require("./staff");

const HOUR_MS = 60 * 60 * 1000;
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

const STATUSES = { deneme: "Deneme", aktif: "Aktif", askida: "Askıda", iptal: "İptal" };
const PLANS = { baslangic: "Başlangıç", profesyonel: "Profesyonel", isletme: "İşletme" };
const PLAN_PRICES = { baslangic: 399, profesyonel: 899, isletme: 1899 }; // TL/ay + KDV
const PERIODS = { aylik: "Aylık", yillik: "Yıllık" };
const KURUCU_LIMIT = 20;
const KURUCU_DISCOUNT = 30; // %
const TRIAL_MS = 3 * DAY_MS;
const INVITE_TTL_MS = 72 * HOUR_MS;
const RESET_TTL_MS = 2 * HOUR_MS;
const SUPPORT_PHONE = "0530 930 29 72";
const BLOCKED_REPLY = "Şu anda online randevu alınamıyor, lütfen işletmeyi arayın.";

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function addColumns(db, table, defs) {
  const have = columns(db, table);
  const added = [];
  for (const [name, def] of defs) {
    if (have.has(name)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
    added.push(name);
  }
  return added;
}

function migrate(db) {
  require("./abonelik").migrate(db); // abonelik iptali alanları
  require("./legal").migrate(db); // hukuki metin onayları
  addColumns(db, "businesses", [
    ["status", "TEXT NOT NULL DEFAULT 'aktif'"], // var olan işletmeler aktif kalır
    ["plan", "TEXT NOT NULL DEFAULT 'baslangic'"],
    ["billing_period", "TEXT NOT NULL DEFAULT 'aylik'"],
    ["kurucu", "INTEGER NOT NULL DEFAULT 0"],
    ["trial_ends_ms", "INTEGER"],
    ["created_ms", "INTEGER"],
    ["sector", "TEXT"],
  ]);
  // panel_users tablosu panel modülünde oluşturulur; yoksa (yalnızca bot) atlanır
  if (columns(db, "panel_users").size) {
    const added = addColumns(db, "panel_users", [
      ["role", "TEXT NOT NULL DEFAULT 'owner'"],
      ["name", "TEXT"],
      ["phone", "TEXT"],
      ["kvkk_ms", "INTEGER"],
    ]);
    // Sütun ilk kez eklendiğinde: kurulum bağlantısıyla açılmış ilk kullanıcı yönetici olur
    if (added.includes("role")) {
      db.prepare("UPDATE panel_users SET role = 'admin' WHERE id = (SELECT MIN(id) FROM panel_users)").run();
    }
  }
  require("./odeme").migrate(db); // abonelik ödemeleri (PayTR / havale)
  require("./indirim").migrate(db); // indirim kodları
  db.exec(`
    CREATE TABLE IF NOT EXISTS panel_tokens (
      token_hash TEXT PRIMARY KEY,          -- bağlantının sha256 özeti (düz hali saklanmaz)
      kind TEXT NOT NULL,                   -- davet | sifre
      business_id INTEGER,
      user_id INTEGER,
      expires_ms INTEGER NOT NULL,
      used_ms INTEGER,
      created_ms INTEGER NOT NULL
    );
  `);
}

// ---- Erişim (deneme / askı / iptal / ödeme gecikti)
// { ok, reason: null | 'deneme_bitti' | 'askida' | 'iptal' | 'odeme_gecikti', trialMsLeft, paidMsLeft, graceMsLeft }
// Ödeme takibi (odeme_takibi = 1, ilk PayTR ya da havale ödemesiyle açılır) olan işletmede ödenen dönem bitince
// GRACE_DAYS gün (varsayılan 3) ek süre verilir, sonra erişim durur. Takibi olmayan eski işletmeler aynen devam eder.
function businessAccess(business, nowMs) {
  const status = business && business.status ? business.status : "aktif";
  if (status === "askida" || status === "iptal") return { ok: false, reason: status, status };
  // Panelden iptal edilmiş abonelik: dönem sonuna kadar açık, sonra kapalı
  if (business && business.cancel_at_ms != null && nowMs >= Number(business.cancel_at_ms)) return { ok: false, reason: "iptal", status };
  if (status === "deneme" && business.trial_ends_ms != null) {
    const left = Number(business.trial_ends_ms) - nowMs;
    if (left <= 0) return { ok: false, reason: "deneme_bitti", status };
    return { ok: true, reason: null, status, trialMsLeft: left };
  }
  if (status === "aktif" && Number(business.odeme_takibi) === 1 && business.paid_until_ms != null) {
    const left = Number(business.paid_until_ms) - nowMs;
    if (left > 0) return { ok: true, reason: null, status, paidMsLeft: left };
    const grace = left + require("./odeme").graceDays() * DAY_MS;
    if (grace <= 0) return { ok: false, reason: "odeme_gecikti", status };
    return { ok: true, reason: null, status, graceMsLeft: grace };
  }
  return { ok: true, reason: null, status };
}

// Bot için: hata olursa da süreç düşmesin (engelleme yok sayılır)
function isBlocked(business, nowMs) {
  try {
    return !businessAccess(business, nowMs).ok;
  } catch {
    return false;
  }
}

// Gelen mesaja cevaplar. Askıdaki / süresi biten işletmenin müşterisine kibar bir mesaj gider.
// opts.aiAllowed: yapay zekâ açıksa akış, bilgi sorularında { ai: true } işaretini döndürür (server.js çözer)
function inboundReplies(db, business, m, nowMs, opts = {}) {
  if (m.flowReply) return []; // Flow formu cevabı: onay mesajı uç noktadan gönderildi
  if (isBlocked(business, nowMs)) return [BLOCKED_REPLY];
  return m.text || m.replyId
    ? handleMessage(db, { business, phone: m.from, name: m.name, text: m.text || "", replyId: m.replyId || null, nowMs, aiAllowed: !!opts.aiAllowed })
    : ['Şimdilik sadece yazılı mesajları anlayabiliyorum. Başlamak için "menü" yazın.'];
}

// Meta'dan gelen gerçek numara kimliği sadece rakamdır; "bekliyor:..." yer tutucularına mesaj gönderilmez
const isMetaNumberId = (v) => /^\d{1,30}$/.test(String(v || ""));
// Sahibe giden bildirimler: numarası bağlı olmayan ya da askıdaki / süresi biten işletmeye gönderilmez
function ownerNotifyAllowed(db, pnid, nowMs) {
  try {
    if (!isMetaNumberId(pnid)) return false;
    const b = db.prepare("SELECT * FROM businesses WHERE phone_number_id = ?").get(String(pnid));
    return !b || !isBlocked(b, nowMs);
  } catch {
    return true;
  }
}
const placeholderNumberId = () => "bekliyor:" + crypto.randomBytes(8).toString("hex");

// ---- Sektöre göre başlangıç ayarları
const H = (a, b) => [[a, b]];
function weekHours(weekday, saturday, sunday = []) {
  return { 0: sunday, 1: weekday, 2: weekday, 3: weekday, 4: weekday, 5: weekday, 6: saturday };
}
// slotStep: randevu saat aralığı (dk, yoksa 30); askCustomer: müşteriye personel/saha seçtirme açık başlasın
const SECTORS = {
  kuafor: {
    label: "Kuaför",
    slotStep: 15, // 45 dk gibi süreler 30 dk aralığa tam bölünmediği için kuaför/berberde 15 dk
    hours: weekHours(H("09:00", "20:00"), H("09:00", "20:00")),
    services: [["Saç kesimi", 30], ["Saç + sakal", 45], ["Sakal tıraşı", 20]],
  },
  berber: {
    label: "Berber",
    slotStep: 15,
    hours: weekHours(H("09:00", "20:00"), H("09:00", "20:00")),
    services: [["Saç kesimi", 30], ["Saç + sakal", 45], ["Sakal", 15]],
  },
  guzellik: {
    label: "Güzellik merkezi",
    hours: weekHours(H("10:00", "19:00"), H("10:00", "19:00")),
    // Lazer epilasyon bölge seçmeli kurulur (süre bölgelerden hesaplanır), "Lazer cihazı ×1" kaynağıyla (guzellik.applyPreset)
    services: [["Lazer epilasyon", 30], ["Cilt bakımı", 60], ["Kaş ve kirpik", 30], ["Manikür", 45]],
    guzellik: true,
  },
  dis: {
    label: "Diş kliniği",
    hours: weekHours([["09:00", "12:30"], ["13:30", "18:00"]], H("09:00", "13:00")),
    services: [["Muayene", 30], ["Diş taşı temizliği", 45], ["Dolgu", 60]],
  },
  veteriner: {
    label: "Veteriner",
    hours: weekHours(H("09:00", "19:00"), H("10:00", "17:00")),
    services: [["Muayene", 30], ["Aşı", 15], ["Tıraş ve bakım", 60]],
  },
  pilates: {
    label: "Pilates/Spor",
    hours: weekHours(H("08:00", "21:00"), H("09:00", "15:00")),
    services: [["Özel ders", 60], ["Deneme dersi", 45], ["Grup dersi", 50]],
  },
  halisaha: {
    label: "Halı saha",
    hours: weekHours(H("10:00", "24:00"), H("10:00", "24:00"), H("10:00", "24:00")),
    services: [["Saha kiralama", 60]],
    slotStep: 60,
    askCustomer: true,
  },
  oto: {
    label: "Oto servis",
    hours: weekHours(H("08:30", "18:30"), H("08:30", "14:00")),
    services: [["Periyodik bakım", 120], ["Yağ değişimi", 45], ["Arıza tespiti", 60]],
  },
  diger: {
    label: "Diğer",
    hours: weekHours(H("09:00", "19:00"), H("10:00", "17:00")),
    services: [["Ön görüşme", 30], ["Standart hizmet", 60], ["Uzun hizmet", 90]],
  },
};

// Eski kayıtlardaki "Kuaför/Berber" (etiket ya da benzer yazımlar) "kuafor" sayılır; bilinmeyen değer null
function normalizeSector(v) {
  const s = String(v || "").trim();
  if (Object.hasOwn(SECTORS, s)) return s;
  const k = s.toLocaleLowerCase("tr").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ı/g, "i").replace(/[\s/_-]+/g, "");
  if (k === "kuaforberber" || k === "kuafor") return "kuafor";
  if (k === "berber") return "berber";
  if (k === "halisaha") return "halisaha";
  return null;
}

// İşletme + başlangıç hizmetleri. Çağıran işlem (transaction) açabilir.
function createBusiness(db, { name, sector = "diger", phoneNumberId, status = "deneme", plan = "baslangic", billingPeriod = "aylik", kurucu = false, trialEndsMs = null, nowMs }) {
  const key = normalizeSector(sector) || "diger";
  const preset = SECTORS[key];
  const r = db
    .prepare(
      `INSERT INTO businesses (name, phone_number_id, hours_json, status, plan, billing_period, kurucu, trial_ends_ms, created_ms, sector, slot_step_min)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, phoneNumberId || placeholderNumberId(), JSON.stringify(preset.hours), status, plan, billingPeriod, kurucu ? 1 : 0, trialEndsMs, nowMs, key, preset.slotStep || 30);
  const id = Number(r.lastInsertRowid);
  const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, price_text, sort) VALUES (?, ?, ?, NULL, ?)");
  preset.services.forEach(([n, d], i) => ins.run(id, n, d, i + 1));
  if (preset.askCustomer) staffMod.saveSettings(db, id, { askCustomer: true, question: "" }, nowMs);
  if (preset.guzellik) require("./guzellik").applyPreset(db, id, nowMs);
  return id;
}

function updateBusinessAdmin(db, id, v) {
  return (
    db
      .prepare(
        "UPDATE businesses SET name = ?, sector = ?, status = ?, plan = ?, billing_period = ?, kurucu = ?, trial_ends_ms = ?, phone_number_id = ? WHERE id = ?"
      )
      .run(v.name, v.sector, v.status, v.plan, v.billing_period, v.kurucu ? 1 : 0, v.trial_ends_ms, v.phone_number_id, id).changes > 0
  );
}

const getBusinessRow = (db, id) => db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
const businessByNumberId = (db, pnid) => db.prepare("SELECT id FROM businesses WHERE phone_number_id = ?").get(pnid);
const kurucuUsed = (db) => db.prepare("SELECT COUNT(*) AS n FROM businesses WHERE kurucu = 1").get().n;
const kurucuLeft = (db) => Math.max(0, KURUCU_LIMIT - kurucuUsed(db));

function listBusinessesAdmin(db, nowMs) {
  return db
    .prepare(
      `SELECT b.id, b.name, b.status, b.plan, b.billing_period, b.kurucu, b.trial_ends_ms, b.created_ms, b.phone_number_id, b.sector,
         (SELECT COUNT(*) FROM appointments a WHERE a.business_id = b.id AND a.created_ms >= ?) AS appt30,
         (SELECT GROUP_CONCAT(u.email, ', ') FROM panel_users u WHERE u.business_id = b.id) AS emails
       FROM businesses b ORDER BY b.id DESC`
    )
    .all(nowMs - 30 * DAY_MS);
}

// ---- Kullanıcılar
const getRole = (db, userId) => {
  const u = db.prepare("SELECT role FROM panel_users WHERE id = ?").get(userId);
  if (u && u.role === "personel") return "personel"; // yalnızca kendi takvimi (src/panel/personel-giris.js)
  return u && u.role === "admin" ? "admin" : "owner";
};
const setRole = (db, userId, role) => db.prepare("UPDATE panel_users SET role = ? WHERE id = ?").run(role === "admin" ? "admin" : "owner", userId);
const listUsersOf = (db, businessId) =>
  db.prepare("SELECT id, email, name, phone, role, created_ms FROM panel_users WHERE business_id = ? ORDER BY id").all(businessId);
const getUserBasic = (db, id) => db.prepare("SELECT id, email, name, business_id, role FROM panel_users WHERE id = ?").get(id);
function createOwner(db, { email, passwordHash, businessId, name = null, phone = null, kvkkMs = null, nowMs }) {
  const r = db
    .prepare("INSERT INTO panel_users (email, password_hash, business_id, created_ms, role, name, phone, kvkk_ms) VALUES (?, ?, ?, ?, 'owner', ?, ?, ?)")
    .run(email, passwordHash, businessId, nowMs, name, phone, kvkkMs);
  return Number(r.lastInsertRowid);
}
const deleteAllSessions = (db, userId) => db.prepare("DELETE FROM panel_sessions WHERE user_id = ?").run(userId);

// ---- Tek kullanımlık bağlantılar (davet: 72 saat, şifre: 2 saat)
function issueToken(db, { kind, businessId = null, userId = null, nowMs }) {
  const ttl = kind === "davet" ? INVITE_TTL_MS : RESET_TTL_MS;
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("DELETE FROM panel_tokens WHERE expires_ms <= ? OR used_ms IS NOT NULL").run(nowMs);
  // Aynı hedef için önceki kullanılmamış bağlantı geçersiz olur
  if (kind === "davet") db.prepare("DELETE FROM panel_tokens WHERE kind = 'davet' AND business_id = ?").run(businessId);
  else db.prepare("DELETE FROM panel_tokens WHERE kind = 'sifre' AND user_id = ?").run(userId);
  db.prepare("INSERT INTO panel_tokens (token_hash, kind, business_id, user_id, expires_ms, created_ms) VALUES (?, ?, ?, ?, ?, ?)").run(
    sha256(token),
    kind,
    businessId,
    userId,
    nowMs + ttl,
    nowMs
  );
  return { token, expiresMs: nowMs + ttl };
}

function findToken(db, kind, token, nowMs) {
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) return null;
  const row = db.prepare("SELECT * FROM panel_tokens WHERE token_hash = ? AND kind = ?").get(sha256(token), kind);
  if (!row || row.used_ms != null || row.expires_ms <= nowMs) return null;
  return row;
}

// Bağlantıyı kullanılmış say; aynı anda iki istek gelirse yalnızca biri true alır
const consumeToken = (db, tokenHash, nowMs) =>
  db.prepare("UPDATE panel_tokens SET used_ms = ? WHERE token_hash = ? AND used_ms IS NULL AND expires_ms > ?").run(nowMs, tokenHash, nowMs).changes > 0;

module.exports = {
  sha256,
  migrate,
  STATUSES,
  PLANS,
  PLAN_PRICES,
  PERIODS,
  SECTORS,
  normalizeSector,
  KURUCU_LIMIT,
  KURUCU_DISCOUNT,
  TRIAL_MS,
  INVITE_TTL_MS,
  RESET_TTL_MS,
  SUPPORT_PHONE,
  BLOCKED_REPLY,
  businessAccess,
  isBlocked,
  inboundReplies,
  isMetaNumberId,
  ownerNotifyAllowed,
  placeholderNumberId,
  createBusiness,
  updateBusinessAdmin,
  getBusinessRow,
  businessByNumberId,
  kurucuUsed,
  kurucuLeft,
  listBusinessesAdmin,
  getRole,
  setRole,
  listUsersOf,
  getUserBasic,
  createOwner,
  deleteAllSessions,
  issueToken,
  findToken,
  consumeToken,
};
