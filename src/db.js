// Veritabanı: Node'un yerleşik SQLite'ı (ek paket gerekmez).
// Coolify'da /app/data klasörü kalıcı depolama (volume) olarak bağlanmalı, yoksa her yayında veriler silinir.
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const staff = require("./staff");
const occupancy = require("./occupancy");

function openDb(file = process.env.DB_PATH || path.join(__dirname, "..", "data", "bot.db")) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS businesses (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone_number_id TEXT NOT NULL UNIQUE,   -- Meta'daki WhatsApp numara kimliği
      hours_json TEXT NOT NULL,               -- {"1":[["09:00","18:00"]], ...}  0=Pazar
      slot_step_min INTEGER NOT NULL DEFAULT 30,
      min_lead_min INTEGER NOT NULL DEFAULT 60, -- en erken kaç dk sonrasına randevu
      booking_days INTEGER NOT NULL DEFAULT 14, -- kaç gün ilerisine randevu
      max_active_per_customer INTEGER NOT NULL DEFAULT 3,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      name TEXT NOT NULL,
      duration_min INTEGER NOT NULL,
      price_text TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      customer_phone TEXT NOT NULL,
      customer_name TEXT,
      start_ms INTEGER NOT NULL,
      end_ms INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | cancelled
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_appt_business_time ON appointments(business_id, start_ms);
    CREATE INDEX IF NOT EXISTS idx_appt_customer ON appointments(business_id, customer_phone);

    CREATE TABLE IF NOT EXISTS sessions (
      business_id INTEGER NOT NULL,
      customer_phone TEXT NOT NULL,
      state TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_ms INTEGER NOT NULL,
      PRIMARY KEY (business_id, customer_phone)
    );

    -- Müşteri rehberi: kalıcı anahtar (kullanıcı kimliği ya da telefon), bilinen telefon ve ad
    CREATE TABLE IF NOT EXISTS customers (
      business_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      phone TEXT,
      name TEXT,
      updated_ms INTEGER NOT NULL,
      PRIMARY KEY (business_id, customer_key)
    );

    -- Meta aynı mesajı tekrar gönderebilir; bir kez işlemek için
    CREATE TABLE IF NOT EXISTS processed_messages (
      id TEXT PRIMARY KEY,
      created_ms INTEGER NOT NULL
    );
  `);
  staff.migrate(db); // personel tabloları ve randevulara staff_id sütunu (eklemeli)
  occupancy.migrate(db); // kapasite, bekleme süreli hizmet, hazırlık süresi sütunları (eklemeli)
  require("./hizli").migrate(db); // randevunun kaynağı (bot / panel / şimdi geldi) sütunu (eklemeli)
  require("./katilim").migrate(db); // "Geliyorum" onayı ve Geldi / Gelmedi sütunları (eklemeli)
  require("./sss").migrate(db); // akıllı cevaplar: ek işletme bilgileri ve cevaplanamayan sorular (eklemeli)
  require("./kapali").migrate(db); // kapalı günler: tatil, bayram (eklemeli)
  require("./kasa").migrate(db); // müşteri kartı, kasa ödemeleri, personel prim yüzdesi (eklemeli)
  require("./bekleme").migrate(db); // bekleme listesi, tekrar gelme, .ics anahtarı, randevu bağlantısı kısa adı (eklemeli)
  require("./guzellik").migrate(db); // güzellik merkezi: cihaz / oda, bölge, paket, bilgilendirme, atış kaydı (eklemeli)
  require("./google-takvim").migrate(db); // Google Takvim bağlantısı, eşitleme kuyruğu, google_event_id (eklemeli)
  require("./yapay-zeka").migrate(db); // yapay zekâ açma kutusu ve günlük çağrı sayısı (eklemeli)
  return db;
}

const DEFAULT_HOURS = {
  0: [],
  1: [["09:00", "19:00"]],
  2: [["09:00", "19:00"]],
  3: [["09:00", "19:00"]],
  4: [["09:00", "19:00"]],
  5: [["09:00", "19:00"]],
  6: [["10:00", "17:00"]],
};

// İlk kurulumda örnek işletme (test numarası için). Gerçek işletmeler ileride panelden eklenecek.
function seedDemoBusiness(db, phoneNumberId, name = process.env.DEMO_BUSINESS_NAME || "Demo Kuaför") {
  if (!phoneNumberId) return null;
  const existing = db.prepare("SELECT id FROM businesses WHERE phone_number_id = ?").get(phoneNumberId);
  if (existing) return existing.id;
  const { lastInsertRowid } = db
    .prepare("INSERT INTO businesses (name, phone_number_id, hours_json) VALUES (?, ?, ?)")
    .run(name, phoneNumberId, JSON.stringify(DEFAULT_HOURS));
  const id = Number(lastInsertRowid);
  const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, price_text, sort) VALUES (?, ?, ?, ?, ?)");
  ins.run(id, "Saç kesimi", 30, "300 TL", 1);
  ins.run(id, "Saç + sakal", 45, "450 TL", 2);
  ins.run(id, "Boya", 90, "1.200 TL", 3);
  return id;
}

function getBusinessByPhoneNumberId(db, phoneNumberId) {
  const b = db.prepare("SELECT * FROM businesses WHERE phone_number_id = ? AND active = 1").get(phoneNumberId);
  if (!b) return null;
  return { ...b, hours: JSON.parse(b.hours_json) };
}

function getServices(db, businessId) {
  return db
    .prepare("SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id")
    .all(businessId);
}

function getService(db, businessId, serviceId) {
  return db.prepare("SELECT * FROM services WHERE business_id = ? AND id = ? AND active = 1").get(businessId, serviceId);
}

// Belirli aralıkla çakışan onaylı randevular (hazırlık süresi dahil: block_end_ms).
// staffId verilirse o personelin dolu saatleri: kendi randevuları + personelsiz (eski) randevular.
// Personelsiz randevunun kime ait olduğu bilinmediği için herkesi meşgul sayar (çift randevu olmasın).
function getAppointmentsBetween(db, businessId, fromMs, toMs, staffId = null) {
  if (staffId != null) {
    return db
      .prepare(
        `SELECT * FROM appointments WHERE business_id = ? AND status = 'confirmed' AND start_ms < ? AND COALESCE(block_end_ms, end_ms) > ?
         AND (staff_id = ? OR staff_id IS NULL) ORDER BY start_ms`
      )
      .all(businessId, toMs, fromMs, staffId);
  }
  return db
    .prepare(
      "SELECT * FROM appointments WHERE business_id = ? AND status = 'confirmed' AND start_ms < ? AND COALESCE(block_end_ms, end_ms) > ? ORDER BY start_ms"
    )
    .all(businessId, toMs, fromMs);
}

function getUpcomingForCustomer(db, businessId, phone, nowMs) {
  return db
    .prepare(
      `SELECT a.*, s.name AS service_name, st.name AS staff_name FROM appointments a JOIN services s ON s.id = a.service_id
       LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       WHERE a.business_id = ? AND a.customer_phone = ? AND a.status = 'confirmed' AND a.start_ms > ?
       ORDER BY a.start_ms`
    )
    .all(businessId, phone, nowMs);
}

// Çakışmayı aynı işlem içinde kontrol edip kaydeder. Saat doluysa null döner.
// - staffId yok, staffCandidates yok: işletme bazında (personelsiz işletme); aynı anda en fazla parallel_capacity randevu.
// - staffId: sadece o personelin randevuları ve personelsiz randevular çakışır (personel aynı anda bir müşteri).
// - staffCandidates [id, ...] ("Farketmez"): sırayla ilk boş personel atanır; hepsi doluysa null.
// Bekleme süreli hizmette yalnızca uygulama ve bitiriş kısmı, hazırlık süresi de randevu sonuna eklenerek sayılır.
// Kontrol ve kayıt aynı BEGIN IMMEDIATE işleminde olduğu için eşzamanlı isteklerde çift randevu oluşmaz.
function bookAppointment(db, args) {
  const r = bookChecked(db, args);
  return r.id || null;
}

// bookAppointment'ın ayrıntılı hali. validate(): işlemin içinde, doluluktan önce çağrılır; { error } dönerse kayıt
// yapılmaz, { staffId } ya da { staffCandidates } dönerse personel seçimi onunla değiştirilir (güncel kurallar).
// Dönüş: { id, staffId } ya da { error: "dolu" | validate'in hatası }
// durationMin: bölge seçmeli hizmette seçilen bölgelerin toplam süresi (beklemesiz); regionsJson: seçilen bölgeler.
// Güzellik merkezinde hizmetin gerektirdiği cihaz / odaların doluluğu da aynı işlemde kontrol edilir.
// checkGoogle: Google Takvim'deki dış dolu saatler de kontrol edilir (bot ve WhatsApp formu; panelden sahip girişi hariç).
function bookChecked(db, { businessId, serviceId, phone, name, startMs, endMs, nowMs, staffId = null, staffCandidates = null, validate = null, durationMin = null, regionsJson = null, checkGoogle = false }) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (validate) {
      const v = validate() || {};
      if (v.error) {
        db.exec("ROLLBACK");
        return { error: v.error };
      }
      if (v.staffId !== undefined || v.staffCandidates !== undefined) {
        staffId = v.staffId ?? null;
        staffCandidates = v.staffCandidates ?? null;
      }
    }
    const biz = db.prepare("SELECT * FROM businesses WHERE id = ?").get(businessId) || {};
    const baseService = db.prepare("SELECT * FROM services WHERE id = ? AND business_id = ?").get(serviceId, businessId);
    const service = baseService && durationMin != null ? { ...baseService, duration_min: durationMin, wait_min: 0, active_before_min: null, active_after_min: 0 } : baseService;
    if (validate && service) endMs = startMs + occupancy.parts(service).total * 60000; // güncel hizmet süresi
    const buffer = occupancy.bufferOf(biz);
    // Süre hizmetin toplam süresinden farklı verildiyse (eski çağrılar) beklemesiz tek parça sayılır
    const pl = service && endMs === startMs + occupancy.parts(service).total * 60000
      ? occupancy.plan(startMs, service, buffer)
      : { endMs, waitStartMs: null, waitEndMs: null, blockEndMs: endMs + buffer * 60000, intervals: [[startMs, endMs + buffer * 60000]] };
    const from = startMs;
    const to = pl.blockEndMs;
    const busyFor = (sid) => getAppointmentsBetween(db, businessId, from, to, sid);
    let chosen = null;
    if (Array.isArray(staffCandidates)) {
      chosen = staffCandidates.find((sid) => occupancy.fits(pl.intervals, busyFor(sid), 1)) ?? null;
    } else if (staffId != null) {
      chosen = occupancy.fits(pl.intervals, busyFor(staffId), 1) ? staffId : null;
    } else if (occupancy.fits(pl.intervals, busyFor(null), occupancy.capacityOf(biz))) {
      chosen = "none";
    }
    if (chosen != null && !require("./guzellik").resourcesFit(db, biz, serviceId, pl.intervals, from, to)) chosen = null;
    if (chosen != null && checkGoogle) {
      const fit = require("./google-takvim").busyChecker(db, biz);
      if (fit && !fit(pl.intervals)) chosen = null;
    }
    if (chosen == null) {
      db.exec("ROLLBACK");
      return { error: "dolu" };
    }
    const sid = chosen === "none" ? null : chosen;
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO appointments (business_id, service_id, customer_phone, customer_name, start_ms, end_ms, created_ms, staff_id, wait_start_ms, wait_end_ms, block_end_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(businessId, serviceId, phone, name || null, startMs, pl.endMs, nowMs, sid, pl.waitStartMs, pl.waitEndMs, pl.blockEndMs);
    const g = require("./guzellik");
    g.attachResources(db, biz, serviceId, Number(lastInsertRowid));
    if (regionsJson) db.prepare("UPDATE appointments SET regions_json = ? WHERE id = ?").run(regionsJson, Number(lastInsertRowid));
    db.exec("COMMIT");
    return { id: Number(lastInsertRowid), staffId: sid };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

// Başlama saati geçmiş (ya da tam şu an başlayan) randevu iptal edilemez: nowMs verilirse koşul aynı sorguda kontrol edilir.
function cancelAppointment(db, businessId, phone, appointmentId, nowMs = null) {
  const r = db
    .prepare(
      `UPDATE appointments SET status = 'cancelled' WHERE id = ? AND business_id = ? AND customer_phone = ? AND status = 'confirmed'
       ${nowMs != null ? "AND start_ms > ?" : ""}`
    )
    .run(...[appointmentId, businessId, phone, ...(nowMs != null ? [nowMs] : [])]);
  return r.changes > 0;
}

function getSession(db, businessId, phone) {
  const s = db.prepare("SELECT * FROM sessions WHERE business_id = ? AND customer_phone = ?").get(businessId, phone);
  return s ? { state: s.state, data: JSON.parse(s.data_json), updatedMs: s.updated_ms } : null;
}

function saveSession(db, businessId, phone, state, data, nowMs) {
  db.prepare(
    `INSERT INTO sessions (business_id, customer_phone, state, data_json, updated_ms) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (business_id, customer_phone) DO UPDATE SET state = excluded.state, data_json = excluded.data_json, updated_ms = excluded.updated_ms`
  ).run(businessId, phone, state, JSON.stringify(data || {}), nowMs);
}

// true: ilk kez görülüyor, işle. false: daha önce işlendi, atla.
function markMessageProcessed(db, messageId, nowMs) {
  if (!messageId) return true;
  const r = db.prepare("INSERT OR IGNORE INTO processed_messages (id, created_ms) VALUES (?, ?)").run(messageId, nowMs);
  return r.changes > 0;
}

// Müşteri kaydını günceller. Hem kimlik hem telefon biliniyorsa, daha önce telefonla açılmış
// kayıtları (randevu, oturum) kimliğe taşır; böylece aynı kişi iki müşteri sayılmaz.
function upsertCustomer(db, businessId, { key, phone, name }, nowMs) {
  if (!key) return;
  db.prepare(
    `INSERT INTO customers (business_id, customer_key, phone, name, updated_ms) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (business_id, customer_key) DO UPDATE SET
       phone = COALESCE(excluded.phone, customers.phone),
       name = COALESCE(excluded.name, customers.name),
       updated_ms = excluded.updated_ms`
  ).run(businessId, key, phone || null, name || null, nowMs);
  if (phone && phone !== key) {
    db.prepare("UPDATE appointments SET customer_phone = ? WHERE business_id = ? AND customer_phone = ?").run(key, businessId, phone);
    db.prepare("UPDATE OR IGNORE sessions SET customer_phone = ? WHERE business_id = ? AND customer_phone = ?").run(key, businessId, phone);
    db.prepare("DELETE FROM sessions WHERE business_id = ? AND customer_phone = ?").run(businessId, phone);
    db.prepare("DELETE FROM customers WHERE business_id = ? AND customer_key = ?").run(businessId, phone);
  }
}

function getCustomerPhone(db, businessId, key) {
  const c = db.prepare("SELECT phone FROM customers WHERE business_id = ? AND customer_key = ?").get(businessId, key);
  return (c && c.phone) || null;
}

module.exports = {
  openDb,
  upsertCustomer,
  getCustomerPhone,
  seedDemoBusiness,
  getBusinessByPhoneNumberId,
  getServices,
  getService,
  getAppointmentsBetween,
  getUpcomingForCustomer,
  bookAppointment,
  bookChecked,
  cancelAppointment,
  getSession,
  saveSession,
  markMessageProcessed,
  DEFAULT_HOURS,
};
