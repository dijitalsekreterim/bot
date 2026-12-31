// Personel (usta) yönetimi: işletmenin çalışanları, yapabildikleri hizmetler, kendi çalışma saatleri ve izin günleri.
// Aktif personeli olmayan işletmede hiçbir şey değişmez: bot ve panel eskisi gibi işletme bazında çalışır.
// Veritabanı değişiklikleri yalnızca eklemelidir (yeni tablo / yeni sütun).
const { localParts, localToMs, startOfLocalDay } = require("./time");
const kapali = require("./kapali");

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      name TEXT NOT NULL,
      description TEXT,                         -- isteğe bağlı kısa açıklama (ör. "Kadın saç")
      active INTEGER NOT NULL DEFAULT 1,
      hours_json TEXT,                          -- NULL: işletmenin çalışma saatleri geçerli
      off_weekdays_json TEXT NOT NULL DEFAULT '[]', -- haftalık izin günleri [0..6], 0=Pazar
      off_dates_json TEXT NOT NULL DEFAULT '[]',    -- izinli tarihler ["2026-12-24", ...] (İstanbul)
      sort INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_staff_business ON staff(business_id);
    -- Personelin yapabildiği hizmetler. Hiç satırı olmayan personel tüm hizmetleri yapar.
    CREATE TABLE IF NOT EXISTS staff_services (
      staff_id INTEGER NOT NULL REFERENCES staff(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      PRIMARY KEY (staff_id, service_id)
    );
    -- İşletmenin personel ayarları. Satır yoksa: müşteriye personel seçtirilmez, soru sektörün varsayılanı.
    CREATE TABLE IF NOT EXISTS staff_settings (
      business_id INTEGER PRIMARY KEY REFERENCES businesses(id),
      ask_customer INTEGER NOT NULL DEFAULT 0,  -- 1: bot müşteriye personel sorar
      question TEXT,                            -- boşsa sektörün varsayılan sorusu
      updated_ms INTEGER NOT NULL
    );
  `);
  if (!columns(db, "appointments").has("staff_id")) db.exec("ALTER TABLE appointments ADD COLUMN staff_id INTEGER");
  db.exec("CREATE INDEX IF NOT EXISTS idx_appt_staff_time ON appointments(staff_id, start_ms)");
}

function parseJson(s, fallback) {
  try {
    const v = JSON.parse(s);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function hydrate(row) {
  if (!row) return null;
  return {
    ...row,
    hours: row.hours_json ? parseJson(row.hours_json, null) : null,
    offWeekdays: parseJson(row.off_weekdays_json, []),
    offDates: parseJson(row.off_dates_json, []),
  };
}

// ---- Sorgular (hepsi işletmeyle sınırlı)
function listStaff(db, businessId, { activeOnly = false } = {}) {
  return db
    .prepare(`SELECT * FROM staff WHERE business_id = ? ${activeOnly ? "AND active = 1" : ""} ORDER BY active DESC, sort, id`)
    .all(businessId)
    .map(hydrate);
}

const getStaff = (db, businessId, id) => hydrate(db.prepare("SELECT * FROM staff WHERE business_id = ? AND id = ?").get(businessId, id));

const hasActiveStaff = (db, businessId) => !!db.prepare("SELECT 1 FROM staff WHERE business_id = ? AND active = 1 LIMIT 1").get(businessId);

function serviceIdsOf(db, staffId) {
  return db.prepare("SELECT service_id FROM staff_services WHERE staff_id = ? ORDER BY service_id").all(staffId).map((r) => r.service_id);
}

// Bu hizmeti yapabilen aktif personel (hizmet listesi boş olan herkes her hizmeti yapar)
function capableStaff(db, businessId, serviceId) {
  return db
    .prepare(
      `SELECT st.* FROM staff st
       WHERE st.business_id = ? AND st.active = 1
         AND (NOT EXISTS (SELECT 1 FROM staff_services x WHERE x.staff_id = st.id)
              OR EXISTS (SELECT 1 FROM staff_services x WHERE x.staff_id = st.id AND x.service_id = ?))
       ORDER BY st.sort, st.id`
    )
    .all(businessId, serviceId)
    .map(hydrate);
}

function setServices(db, staffId, serviceIds) {
  db.prepare("DELETE FROM staff_services WHERE staff_id = ?").run(staffId);
  const ins = db.prepare("INSERT OR IGNORE INTO staff_services (staff_id, service_id) VALUES (?, ?)");
  for (const sid of serviceIds) ins.run(staffId, sid);
}

function addStaff(db, businessId, s, nowMs) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = db
      .prepare(
        "INSERT INTO staff (business_id, name, description, hours_json, off_weekdays_json, off_dates_json, sort, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(businessId, s.name, s.description || null, s.hours ? JSON.stringify(s.hours) : null, JSON.stringify(s.offWeekdays || []), JSON.stringify(s.offDates || []), s.sort || 0, nowMs);
    const id = Number(r.lastInsertRowid);
    setServices(db, id, s.serviceIds || []);
    db.exec("COMMIT");
    return id;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function updateStaff(db, businessId, id, s) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const ok =
      db
        .prepare(
          "UPDATE staff SET name = ?, description = ?, hours_json = ?, off_weekdays_json = ?, off_dates_json = ?, sort = ? WHERE id = ? AND business_id = ?"
        )
        .run(s.name, s.description || null, s.hours ? JSON.stringify(s.hours) : null, JSON.stringify(s.offWeekdays || []), JSON.stringify(s.offDates || []), s.sort || 0, id, businessId)
        .changes > 0;
    if (ok) setServices(db, id, s.serviceIds || []);
    db.exec("COMMIT");
    return ok;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

const setStaffActive = (db, businessId, id, active) =>
  db.prepare("UPDATE staff SET active = ? WHERE id = ? AND business_id = ?").run(active ? 1 : 0, id, businessId).changes > 0;

// ---- Ayarlar: müşteriye personel seçtirme ve soru metni
// Sektöre göre varsayılan soru ("-ımız" ekiyle). İşletme soruyu panelden değiştirebilir.
// Eski "Kuaför/Berber" değeri kuaför sorusunu alır.
const DEFAULT_QUESTIONS = {
  berber: "Hangi berberimizden hizmet almak istersiniz?",
  kuafor: "Hangi kuaförümüzden hizmet almak istersiniz?",
  guzellik: "Hangi uzmanımızdan hizmet almak istersiniz?",
  dis: "Hangi doktorumuzdan randevu almak istersiniz?",
  pilates: "Hangi eğitmenimizle çalışmak istersiniz?",
  veteriner: "Hangi veteriner hekimimizden randevu almak istersiniz?",
  halisaha: "Hangi sahayı istersiniz?",
  diger: "Kimden hizmet almak istersiniz?",
};
const QUESTION_MAX = 120;
const LEGACY_SECTORS = { "Kuaför/Berber": "kuafor", "kuafor/berber": "kuafor", kuafor_berber: "kuafor" };
const defaultQuestion = (sector) => {
  const k = Object.hasOwn(DEFAULT_QUESTIONS, sector) ? sector : LEGACY_SECTORS[sector];
  return DEFAULT_QUESTIONS[k] || DEFAULT_QUESTIONS.diger;
};

function getSettings(db, businessId) {
  const row = db.prepare("SELECT ask_customer, question FROM staff_settings WHERE business_id = ?").get(businessId);
  return { askCustomer: !!(row && row.ask_customer), question: (row && row.question) || "" };
}

function saveSettings(db, businessId, { askCustomer, question }, nowMs) {
  db.prepare(
    `INSERT INTO staff_settings (business_id, ask_customer, question, updated_ms) VALUES (?, ?, ?, ?)
     ON CONFLICT (business_id) DO UPDATE SET ask_customer = excluded.ask_customer, question = excluded.question, updated_ms = excluded.updated_ms`
  ).run(businessId, askCustomer ? 1 : 0, question || null, nowMs);
}

// Botun soracağı metin: işletmenin kendi metni, yoksa sektörün varsayılanı
function questionFor(db, business) {
  const s = getSettings(db, business.id);
  return s.question || defaultQuestion(business.sector);
}

// ---- Çalışma saatleri
const pad = (n) => String(n).padStart(2, "0");
const isoOf = (p) => `${p.year}-${pad(p.month)}-${pad(p.day)}`;

// İki aralık listesinin kesişimi ("SS:DD" metinleri sıralı karşılaştırılabilir; gece yarısı "24:00")
function intersectRanges(a, b) {
  const out = [];
  for (const [o1, c1] of a || []) {
    for (const [o2, c2] of b || []) {
      const o = o1 > o2 ? o1 : o2;
      const c = c1 < c2 ? c1 : c2;
      if (o < c) out.push([o, c]);
    }
  }
  return out.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
}

// Personelin o günkü çalışma aralıkları ([["09:00","18:00"], ...]). İzinliyse boş.
// Personelin kendi saatleri işletmenin o günkü saatleriyle kırpılır: personel işletme kapalıyken çalışamaz
// (eski kayıtlar ya da sonradan daralan işletme saatleri müşteriye kapalı saat önermesin).
function staffRangesForDay(staff, business, dayStartMs) {
  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000);
  if ((staff.offWeekdays || []).includes(p.weekday)) return [];
  if ((staff.offDates || []).includes(isoOf(p))) return [];
  const businessRanges = kapali.ranges(business, dayStartMs); // kapalı günde (tatil) boş
  if (!staff.hours) return businessRanges;
  return intersectRanges(staff.hours[String(p.weekday)] || [], businessRanges);
}

// Randevu [startMs, endMs) personelin çalışma saatleri içinde mi.
// staffRangesForDay günün başlangıcını bekler (öğlene 12 saat ekleyerek günü bulur); randevu saati
// doğrudan verilirse öğleden sonraki saatlerde ertesi günün programı okunur. Bu yüzden günün başı verilir.
function staffWorksAt(staff, business, startMs, endMs) {
  const p = localParts(startMs);
  return staffRangesForDay(staff, business, startOfLocalDay(startMs)).some(([o, c]) => startMs >= localToMs(p.year, p.month, p.day, o) && endMs <= localToMs(p.year, p.month, p.day, c));
}

// Listede gösterim: "Ahmet (Erkek saç)"
const label = (s) => (s.description ? `${s.name} (${s.description})` : s.name);

module.exports = {
  migrate,
  label,
  DEFAULT_QUESTIONS,
  QUESTION_MAX,
  defaultQuestion,
  getSettings,
  saveSettings,
  questionFor,
  listStaff,
  getStaff,
  hasActiveStaff,
  serviceIdsOf,
  capableStaff,
  addStaff,
  updateStaff,
  setStaffActive,
  staffRangesForDay,
  staffWorksAt,
  intersectRanges,
};
