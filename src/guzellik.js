// Güzellik merkezi şablonu: cihaz / oda (kaynak), bölge seçmeli hizmet, seans paketi, randevu öncesi / sonrası bilgi,
// cihaz atış kaydı, "Sadece kadın müşteri" ve uzman cinsiyeti tercihi.
// Hepsi isteğe bağlıdır ve yalnızca işletmede "Güzellik merkezi özellikleri" açıkken (businesses.guzellik_on) çalışır;
// kapalıyken (varsayılan) kuaför / berber ve diğer işletmeler bugünkü gibi davranır.
// KVKK: bot hiçbir zaman sağlık sorusu sormaz (hamilelik, ilaç, cilt hastalığı vb.); müşteri böyle bir bilgi yazarsa
// otomatik olarak hiçbir yere (soru listesi, not) kaydedilmez. Seans geçmişinde sağlık alanı yoktur.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const occupancy = require("./occupancy");
const kasa = require("./kasa");
const { DAY_MS, startOfLocalDay, localParts, localToMs, fmtDate } = require("./time");

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
const WINDOW_MS = 24 * 3600 * 1000;

function migrate(db) {
  const add = (table, defs) => {
    const have = columns(db, table);
    for (const [name, def] of defs) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  add("businesses", [
    ["guzellik_on", "INTEGER NOT NULL DEFAULT 0"], // güzellik merkezi özellikleri (varsayılan kapalı)
    ["sadece_kadin", "INTEGER NOT NULL DEFAULT 0"], // yalnızca kadın müşteri kabul ediliyor (bot nazikçe belirtir)
    ["uzman_cinsiyet", "INTEGER NOT NULL DEFAULT 0"], // müşteri kadın / erkek uzman seçebilsin
  ]);
  add("staff", [["gender", "TEXT"]]); // kadin | erkek | NULL
  add("services", [
    ["region_select", "INTEGER NOT NULL DEFAULT 0"], // bölge seçmeli (ör. lazer epilasyon)
    ["setup_min", "INTEGER NOT NULL DEFAULT 0"], // bölge seçmeli hizmette bölgelere eklenen hazırlık (dk)
    ["before_info", "TEXT"], // randevu öncesi bilgi (hatırlatmayla gider)
    ["after_info", "TEXT"], // randevu sonrası bilgi (bitişten 2 saat sonra, yalnızca 24 saat penceresinde)
  ]);
  add("appointments", [
    ["regions_json", "TEXT"], // seçilen bölgeler: [{ name, minutes, price }] (alındığı andaki hali)
    ["after_info_sent_ms", "INTEGER"],
  ]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS resources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'cihaz',      -- cihaz | oda
      count INTEGER NOT NULL DEFAULT 1,        -- aynı anda kaç randevu (1–10)
      maint_every INTEGER,                     -- bakım aralığı (atış); NULL: yok
      maint_base INTEGER NOT NULL DEFAULT 0,   -- son bakımda toplam atış
      active INTEGER NOT NULL DEFAULT 1,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_resources_biz ON resources (business_id);
    CREATE TABLE IF NOT EXISTS service_resources (
      service_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      business_id INTEGER NOT NULL,
      PRIMARY KEY (service_id, resource_id)
    );
    -- Randevunun alındığı anda kullandığı kaynaklar (hizmet sonradan değişse de eski randevular aynı kalır)
    CREATE TABLE IF NOT EXISTS appointment_resources (
      appointment_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      business_id INTEGER NOT NULL,
      PRIMARY KEY (appointment_id, resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_appt_res_res ON appointment_resources (resource_id);
    CREATE TABLE IF NOT EXISTS service_regions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      service_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      minutes INTEGER NOT NULL,
      price_text TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_regions_svc ON service_regions (service_id);
    CREATE TABLE IF NOT EXISTS packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      customer_name TEXT,
      service_id INTEGER NOT NULL,
      total INTEGER NOT NULL,
      interval_weeks INTEGER NOT NULL,
      price_text TEXT,
      note TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_packages_cust ON packages (business_id, customer_key);
    -- Pakete düşen seans: randevu "Geldi" işaretlenince eklenir, "Gelmedi"ye çevrilirse silinir
    CREATE TABLE IF NOT EXISTS package_uses (
      package_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL UNIQUE,
      business_id INTEGER NOT NULL,
      start_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS package_due_sent (
      package_id INTEGER NOT NULL,
      after_ms INTEGER NOT NULL,               -- hangi seanstan sonraki hatırlatma
      result TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      PRIMARY KEY (package_id, after_ms)
    );
    CREATE TABLE IF NOT EXISTS device_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      resource_id INTEGER NOT NULL,
      customer_key TEXT NOT NULL,
      region TEXT,
      shots INTEGER NOT NULL,
      setting_note TEXT,
      staff_id INTEGER,
      start_ms INTEGER NOT NULL,
      created_ms INTEGER NOT NULL,
      UNIQUE (appointment_id, resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_device_res ON device_sessions (resource_id, start_ms);
  `);
}

const enabled = (business) => !!(business && Number(business.guzellik_on) === 1);
const flat = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const multi = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);

// ---- Varsayılan metinler (düzenlenebilir taslak). Hiçbiri sağlık sorusu sormaz (test var).
const LASER_BEFORE =
  "Lazer öncesi bilgi (taslak, işletme düzenleyebilir): Randevudan 2–4 hafta önce ağda ve cımbız kullanmayın; jilet kullanabilirsiniz. Bölgeyi bir gün önce tıraş edip temiz gelmeniz yeterli. Randevudan önceki günlerde bronzlaşmaktan kaçının.";
const LASER_AFTER =
  "Lazer sonrası bilgi (taslak, işletme düzenleyebilir): 1–2 hafta güneşten ve solaryumdan uzak durun, dışarı çıkarken SPF 30+ güneş kremi kullanın. Uygulanan bölgeyi birkaç gün sıcak su ve sertçe ovmaktan koruyun.";
const MEDICAL_NOTE = "Bu metinler bilgilendirme amaçlıdır, tıbbi tavsiye değildir.";
const WOMEN_ONLY_TEXT = "ℹ️ Merkezimiz yalnızca kadın müşterilerimize hizmet vermektedir, anlayışınız için teşekkür ederiz.";
const LASER_REGIONS = [
  ["Dudak üstü", 10], ["Çene", 10], ["Yüz komple", 20], ["Koltuk altı", 15], ["Kol", 30], ["Yarım bacak", 30],
  ["Tüm bacak", 50], ["Bikini", 20], ["Sırt", 30], ["Göğüs", 20], ["Karın", 20], ["Ense", 10],
];

// Sağlıkla ilgili bilgi içeren metin (müşteri yazarsa saklanmaz; varsayılan metinlerde soru olarak geçmez)
const HEALTH_RX = /(hamile|gebe|emzir|ilac|antibiyotik|roakutan|isotretinoin|hastalig|hastaliktir|hastayim|diyabet|seker hasta|tansiyon|kanser|epilepsi|sara\b|egzama|sedef|vitiligo|akne tedavi|cilt hastal|hormon|tiroid|kalp pil|ameliyat|alerji|kan sulandir)/;
const isHealthText = (k) => HEALTH_RX.test(String(k || ""));
const HEALTH_REPLY =
  "Sağlık durumunuzla ilgili bilgileri buraya yazmanıza gerek yok 🙏 Uygun olup olmadığını randevunuzda uzmanımızla yüz yüze konuşabilirsiniz.";

// ---- Kaynaklar (cihaz / oda)
const RESOURCE_TYPES = { cihaz: "Cihaz", oda: "Oda / kabin" };
function listResources(db, businessId, { activeOnly = true } = {}) {
  return db.prepare(`SELECT * FROM resources WHERE business_id = ?${activeOnly ? " AND active = 1" : ""} ORDER BY type, name, id`).all(businessId);
}
const getResource = (db, businessId, id) => db.prepare("SELECT * FROM resources WHERE id = ? AND business_id = ? AND active = 1").get(id, businessId) || null;

function validateResource(body) {
  const name = flat(body.name, 40);
  const type = Object.hasOwn(RESOURCE_TYPES, body.type) ? body.type : null;
  const count = Number(body.count);
  if (!name) return { error: "Kaynak adı gerekli (ör. Lazer cihazı, Kabin 1)." };
  if (!type) return { error: "Tür seçin: cihaz ya da oda." };
  if (!Number.isInteger(count) || count < 1 || count > 10) return { error: "Adet 1 ile 10 arasında olmalı." };
  return { value: { name, type, count } };
}
function addResource(db, businessId, { name, type, count }, nowMs) {
  return Number(db.prepare("INSERT INTO resources (business_id, name, type, count, created_ms) VALUES (?, ?, ?, ?, ?)").run(businessId, name, type, count, nowMs).lastInsertRowid);
}
const removeResource = (db, businessId, id) => db.prepare("UPDATE resources SET active = 0 WHERE id = ? AND business_id = ?").run(id, businessId).changes > 0;
function setMaintenance(db, businessId, id, every) {
  const v = every == null || every === "" ? null : Number(every);
  if (v != null && (!Number.isInteger(v) || v < 1000 || v > 10000000)) return false;
  return db.prepare("UPDATE resources SET maint_every = ? WHERE id = ? AND business_id = ? AND type = 'cihaz'").run(v, id, businessId).changes > 0;
}
function markMaintained(db, businessId, id) {
  const total = totalShots(db, businessId, id);
  return db.prepare("UPDATE resources SET maint_base = ? WHERE id = ? AND business_id = ?").run(total, id, businessId).changes > 0;
}

function serviceResourceIds(db, businessId, serviceId) {
  return db
    .prepare("SELECT sr.resource_id AS id FROM service_resources sr JOIN resources r ON r.id = sr.resource_id AND r.active = 1 WHERE sr.service_id = ? AND sr.business_id = ?")
    .all(serviceId, businessId)
    .map((r) => r.id);
}
function setServiceResources(db, businessId, serviceId, ids) {
  const valid = new Set(listResources(db, businessId).map((r) => r.id));
  db.prepare("DELETE FROM service_resources WHERE service_id = ? AND business_id = ?").run(serviceId, businessId);
  const ins = db.prepare("INSERT OR IGNORE INTO service_resources (service_id, resource_id, business_id) VALUES (?, ?, ?)");
  for (const id of ids) if (valid.has(id)) ins.run(serviceId, id, businessId);
}

// Hizmetin gerektirdiği etkin kaynaklar (özellik kapalıysa hiç)
function requiredResources(db, business, serviceId) {
  if (!enabled(business)) return [];
  return db
    .prepare("SELECT r.* FROM service_resources sr JOIN resources r ON r.id = sr.resource_id AND r.active = 1 AND r.business_id = sr.business_id WHERE sr.service_id = ? AND sr.business_id = ?")
    .all(serviceId, business.id);
}

// Kaynağı kullanan, [fromMs, toMs) ile çakışan onaylı randevular
function resourceBusy(db, businessId, resourceId, fromMs, toMs) {
  return db
    .prepare(
      `SELECT a.* FROM appointments a JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.resource_id = ?
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms < ? AND COALESCE(a.block_end_ms, a.end_ms) > ?`
    )
    .all(resourceId, businessId, toMs, fromMs);
}

// Boş saat hesabı için: günün kaynak doluluğunu bir kez okuyup aday aralıkları kontrol eden işlev; kaynak yoksa null
function resourceChecker(db, business, serviceId, dayStartMs) {
  const req = requiredResources(db, business, serviceId);
  if (!req.length) return null;
  const busy = req.map((r) => ({ r, appts: resourceBusy(db, business.id, r.id, dayStartMs - DAY_MS, dayStartMs + 2 * DAY_MS) }));
  return (intervals) => busy.every(({ r, appts }) => occupancy.fits(intervals, appts, r.count));
}

// Kayıt işleminin içinde (BEGIN IMMEDIATE): her kaynakta yer var mı
function resourcesFit(db, business, serviceId, intervals, fromMs, toMs) {
  for (const r of requiredResources(db, business, serviceId)) {
    if (!occupancy.fits(intervals, resourceBusy(db, business.id, r.id, fromMs, toMs), r.count)) return false;
  }
  return true;
}
function attachResources(db, business, serviceId, appointmentId) {
  const ins = db.prepare("INSERT OR IGNORE INTO appointment_resources (appointment_id, resource_id, business_id) VALUES (?, ?, ?)");
  for (const r of requiredResources(db, business, serviceId)) ins.run(appointmentId, r.id, business.id);
}
const appointmentResources = (db, businessId, appointmentId) =>
  db.prepare("SELECT r.* FROM appointment_resources ar JOIN resources r ON r.id = ar.resource_id WHERE ar.appointment_id = ? AND ar.business_id = ?").all(appointmentId, businessId);

// ---- Bölge seçmeli hizmet
const isRegionService = (business, service) => enabled(business) && !!service && Number(service.region_select) === 1;
function listRegions(db, businessId, serviceId) {
  return db.prepare("SELECT * FROM service_regions WHERE business_id = ? AND service_id = ? AND active = 1 ORDER BY sort, id").all(businessId, serviceId);
}
function validateRegion(body) {
  const name = flat(body.name, 30);
  const minutes = Number(body.minutes);
  const price = flat(body.price_text, 30);
  if (!name) return { error: "Bölge adı gerekli." };
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) return { error: "Bölge süresi 5 ile 240 dakika arasında olmalı." };
  return { value: { name, minutes, price_text: price || null } };
}
function addRegion(db, businessId, serviceId, { name, minutes, price_text }) {
  const n = db.prepare("SELECT COUNT(*) AS n FROM service_regions WHERE business_id = ? AND service_id = ? AND active = 1").get(businessId, serviceId).n;
  if (n >= 30) return null;
  return Number(db.prepare("INSERT INTO service_regions (business_id, service_id, name, minutes, price_text, sort) VALUES (?, ?, ?, ?, ?, ?)").run(businessId, serviceId, name, minutes, price_text || null, n + 1).lastInsertRowid);
}
const removeRegion = (db, businessId, id) => db.prepare("UPDATE service_regions SET active = 0 WHERE id = ? AND business_id = ?").run(id, businessId).changes > 0;
function addLaserTemplate(db, businessId, serviceId) {
  const have = new Set(listRegions(db, businessId, serviceId).map((r) => r.name));
  let n = 0;
  for (const [name, minutes] of LASER_REGIONS) if (!have.has(name) && addRegion(db, businessId, serviceId, { name, minutes })) n++;
  return n;
}

// Seçilen bölgelerle randevu: süre = bölgelerin toplamı + hazırlık; fiyat = toplam (fiyatı olmayan bölge varsa yazılmaz)
function regionPlan(db, business, service, regionIds) {
  const all = listRegions(db, business.id, service.id);
  const picked = all.filter((r) => regionIds.includes(r.id));
  if (!picked.length) return null;
  const minutes = picked.reduce((s, r) => s + r.minutes, 0) + Math.max(0, Number(service.setup_min) || 0);
  const prices = picked.map((r) => kasa.parsePrice(r.price_text));
  const priceText = prices.every((p) => p != null) ? kasa.tl(prices.reduce((s, p) => s + p, 0)) : null;
  const label = picked.map((r) => r.name).join(" + ");
  return { regions: picked, minutes, priceText, label, json: JSON.stringify(picked.map((r) => ({ name: r.name, minutes: r.minutes, price: r.price_text || null }))) };
}
// Akışın kullandığı "sanal" hizmet: aynı kimlik, bölgelere göre süre, beklemesiz
function regionService(service, plan) {
  return { ...service, duration_min: plan.minutes, wait_min: 0, active_before_min: null, active_after_min: 0, price_text: plan.priceText, name: `${service.name} (${plan.label})`, regionPlan: plan };
}
function regionsOf(appt) {
  try {
    const v = JSON.parse(appt && appt.regions_json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ---- Seans paketleri
function validatePackage(body) {
  const total = Number(body.total);
  const weeks = Number(body.interval_weeks);
  if (!Number.isInteger(total) || total < 1 || total > 50) return { error: "Seans sayısı 1 ile 50 arasında olmalı." };
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) return { error: "Seans aralığı 1 ile 26 hafta arasında olmalı." };
  return { value: { total, interval_weeks: weeks, price_text: flat(body.price_text, 30) || null, note: flat(body.note, 200) || null } };
}
function sellPackage(db, businessId, { customerKey, customerName, serviceId, total, interval_weeks, price_text, note }, nowMs) {
  return Number(
    db
      .prepare("INSERT INTO packages (business_id, customer_key, customer_name, service_id, total, interval_weeks, price_text, note, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(businessId, customerKey, customerName || null, serviceId, total, interval_weeks, price_text || null, note || null, nowMs).lastInsertRowid
  );
}
const removePackage = (db, businessId, id) => db.prepare("UPDATE packages SET active = 0 WHERE id = ? AND business_id = ?").run(id, businessId).changes > 0;

const PKG_SELECT = `SELECT p.*, s.name AS service_name,
  (SELECT COUNT(*) FROM package_uses u WHERE u.package_id = p.id) AS used,
  (SELECT MAX(u.start_ms) FROM package_uses u WHERE u.package_id = p.id) AS last_ms
  FROM packages p JOIN services s ON s.id = p.service_id AND s.business_id = p.business_id`;
const withRemaining = (p) => ({ ...p, remaining: Math.max(0, p.total - p.used) });
function listPackages(db, businessId, { customerKey = null } = {}) {
  const rows = customerKey == null
    ? db.prepare(`${PKG_SELECT} WHERE p.business_id = ? AND p.active = 1 ORDER BY p.created_ms DESC, p.id DESC`).all(businessId)
    : db.prepare(`${PKG_SELECT} WHERE p.business_id = ? AND p.active = 1 AND p.customer_key = ? ORDER BY p.created_ms DESC, p.id DESC`).all(businessId, customerKey);
  return rows.map(withRemaining);
}
const remainingText = (p) => `${p.total} seanstan ${p.remaining} kaldı`;

// Randevuya "Geldi" / "Gelmedi" işareti: aynı hizmetin seansı kalan en eski paketinden düşülür ya da geri alınır
function onAttendance(db, businessId, appointmentId, value) {
  if (value !== "geldi") {
    db.prepare("DELETE FROM package_uses WHERE appointment_id = ? AND business_id = ?").run(appointmentId, businessId);
    return null;
  }
  if (db.prepare("SELECT 1 FROM package_uses WHERE appointment_id = ?").get(appointmentId)) return null;
  const a = db.prepare("SELECT * FROM appointments WHERE id = ? AND business_id = ?").get(appointmentId, businessId);
  if (!a) return null;
  const p = listPackages(db, businessId, { customerKey: a.customer_phone })
    .filter((x) => x.service_id === a.service_id && x.remaining > 0)
    .sort((x, y) => x.created_ms - y.created_ms || x.id - y.id)[0];
  if (!p) return null;
  db.prepare("INSERT OR IGNORE INTO package_uses (package_id, appointment_id, business_id, start_ms) VALUES (?, ?, ?, ?)").run(p.id, a.id, businessId, a.start_ms);
  return p.id;
}

// Seansı yaklaşan / gelen paketler: kalan seansı var, en az bir seans yapılmış, son seans + aralık en fazla 3 gün sonra,
// bu hizmet için gelecekte randevusu yok. Liste paneldedir; gönderim runPackageDue ile (bir kez).
function packagesDue(db, businessId, nowMs) {
  const upcoming = db.prepare("SELECT 1 FROM appointments WHERE business_id = ? AND customer_phone = ? AND service_id = ? AND status = 'confirmed' AND start_ms > ? LIMIT 1");
  return listPackages(db, businessId)
    .filter((p) => p.remaining > 0 && p.last_ms != null)
    .map((p) => ({ ...p, due_ms: p.last_ms + p.interval_weeks * 7 * DAY_MS }))
    .filter((p) => p.due_ms <= nowMs + 3 * DAY_MS && nowMs - p.due_ms < 90 * DAY_MS && !upcoming.get(businessId, p.customer_key, p.service_id, nowMs))
    .sort((a, b) => a.due_ms - b.due_ms);
}
const dueMessage = (businessName, p) =>
  `Merhaba 😊 ${businessName} olarak yazıyoruz. ${p.service_name} paketinizde ${p.remaining} seans kaldı ve sıradaki seansınızın zamanı geldi. Uygun bir gün seçmek ister misiniz?`;

// Pencere içindeyse serbest mesaj (Randevu al düğmesiyle), dışındaysa PACKAGE_TEMPLATE; ikisi de yoksa gönderilmez
async function runPackageDue(db, nowMs, send, { template = process.env.PACKAGE_TEMPLATE, lang = "tr", log = () => {}, buttonsReply } = {}) {
  if (!send) return 0;
  let n = 0;
  for (const b of db.prepare("SELECT * FROM businesses WHERE active = 1 AND guzellik_on = 1").all()) {
    for (const p of packagesDue(db, b.id, nowMs)) {
      if (p.due_ms > nowMs) continue;
      if (db.prepare("SELECT 1 FROM package_due_sent WHERE package_id = ? AND after_ms = ?").get(p.id, p.last_ms)) continue;
      const known = db.prepare("SELECT phone FROM customers WHERE business_id = ? AND customer_key = ?").get(b.id, p.customer_key);
      const to = (known && known.phone) || (/^\d{10,15}$/.test(p.customer_key) ? p.customer_key : null);
      if (!to) continue;
      const li = db.prepare("SELECT last_ms FROM last_inbound WHERE business_id = ? AND customer_phone = ?").get(b.id, p.customer_key);
      let result = null;
      if (li && nowMs - li.last_ms < WINDOW_MS) {
        const msg = buttonsReply ? buttonsReply(dueMessage(b.name, p), [{ id: "go:book", title: "📅 Randevu al", text: "Randevu al" }]) : dueMessage(b.name, p);
        result = (await send.text(b.phone_number_id, to, msg)) ? "sent" : "failed";
      } else if (template) {
        result = (await send.template(b.phone_number_id, to, template, lang, [b.name, p.service_name, String(p.remaining)])) ? "template" : "failed";
      }
      if (!result) continue; // gönderilemedi: panelde "Seansı yaklaşanlar" listesinde kalır
      db.prepare("INSERT OR IGNORE INTO package_due_sent (package_id, after_ms, result, sent_ms) VALUES (?, ?, ?, ?)").run(p.id, p.last_ms, result, nowMs);
      log(`Seans hatırlatması paket #${p.id} -> ${result}`);
      n++;
    }
  }
  return n;
}
const dueSent = (db, p) => !!db.prepare("SELECT 1 FROM package_due_sent WHERE package_id = ? AND after_ms = ?").get(p.id, p.last_ms);

// "Kaç seansım kaldı?" (yalnızca soran müşterinin kendi paketleri)
const SESSIONS_Q = /seans/;
const isSessionsQuestion = (k) => SESSIONS_Q.test(k) && /(kac|kalan|kaldi|kaldimi|bitti|bitmedi|durum)/.test(k);
function sessionsAnswer(db, business, customerKey) {
  const list = listPackages(db, business.id, { customerKey });
  if (!list.length) return "Adınıza kayıtlı bir seans paketi göremedim. Paketiniz varsa işletmemiz panelden ekleyebilir 🙂";
  return list.map((p) => `📦 ${p.service_name}: ${remainingText(p)}`).join("\n");
}

// ---- Randevu öncesi / sonrası bilgi
function beforeInfoFor(db, appt) {
  const r = db
    .prepare("SELECT s.before_info, b.guzellik_on FROM services s JOIN businesses b ON b.id = s.business_id WHERE s.id = ? AND s.business_id = ?")
    .get(appt.service_id, appt.business_id);
  return r && Number(r.guzellik_on) === 1 && r.before_info ? r.before_info : null;
}
const AFTER_DELAY_MS = 2 * 3600 * 1000;
function afterCareDue(db, nowMs) {
  return db
    .prepare(
      `SELECT a.*, s.after_info, s.name AS service_name, b.name AS business_name, b.phone_number_id, li.last_ms, c.phone AS known_phone
       FROM appointments a JOIN services s ON s.id = a.service_id
       JOIN businesses b ON b.id = a.business_id AND b.active = 1 AND b.guzellik_on = 1
       LEFT JOIN customers c ON c.business_id = a.business_id AND c.customer_key = a.customer_phone
       LEFT JOIN last_inbound li ON li.business_id = a.business_id AND li.customer_phone = a.customer_phone
       WHERE a.status = 'confirmed' AND a.after_info_sent_ms IS NULL AND COALESCE(a.attendance, '') <> 'gelmedi'
         AND s.after_info IS NOT NULL AND s.after_info <> '' AND a.end_ms + ? <= ? AND a.end_ms + ? > ?`
    )
    .all(AFTER_DELAY_MS, nowMs, AFTER_DELAY_MS + 12 * 3600 * 1000, nowMs);
}
// Yalnızca 24 saat penceresinde gönderilir; pencere dışındaysa hiç gönderilmez (şablon yok)
async function runAfterCare(db, nowMs, send, { log = () => {} } = {}) {
  if (!send) return 0;
  let n = 0;
  for (const a of afterCareDue(db, nowMs)) {
    const inWindow = a.last_ms != null && nowMs - a.last_ms < WINDOW_MS;
    let result = "skipped";
    if (inWindow) {
      const to = a.known_phone || (/^\d{10,15}$/.test(a.customer_phone) ? a.customer_phone : null);
      if (to) result = (await send.text(a.phone_number_id, to, `${a.business_name} · ${a.service_name}\n\n${a.after_info}`)) ? "sent" : "failed";
    }
    db.prepare("UPDATE appointments SET after_info_sent_ms = ? WHERE id = ? AND after_info_sent_ms IS NULL").run(nowMs, a.id);
    log(`Randevu sonrası bilgi #${a.id} -> ${result}`);
    n++;
  }
  return n;
}

// ---- Cihaz atış kaydı (sağlık alanı yok)
function logSession(db, businessId, appt, resourceId, { shots, region, note }, nowMs) {
  const r = getResource(db, businessId, resourceId);
  if (!r || r.type !== "cihaz") return false;
  if (!appointmentResources(db, businessId, appt.id).some((x) => x.id === r.id)) return false;
  db.prepare(
    `INSERT INTO device_sessions (business_id, appointment_id, resource_id, customer_key, region, shots, setting_note, staff_id, start_ms, created_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (appointment_id, resource_id) DO UPDATE SET region = excluded.region, shots = excluded.shots, setting_note = excluded.setting_note`
  ).run(businessId, appt.id, r.id, appt.customer_phone, region || null, shots, note || null, appt.staff_id ?? null, appt.start_ms, nowMs);
  return true;
}
const sessionFor = (db, businessId, appointmentId, resourceId) =>
  db.prepare("SELECT * FROM device_sessions WHERE business_id = ? AND appointment_id = ? AND resource_id = ?").get(businessId, appointmentId, resourceId) || null;
const totalShots = (db, businessId, resourceId) =>
  db.prepare("SELECT COALESCE(SUM(shots), 0) AS n FROM device_sessions WHERE business_id = ? AND resource_id = ?").get(businessId, resourceId).n;
function deviceStats(db, businessId, resource, nowMs) {
  const p = localParts(nowMs);
  const monthStart = localToMs(p.year, p.month, 1, "00:00");
  const month = db.prepare("SELECT COALESCE(SUM(shots), 0) AS n FROM device_sessions WHERE business_id = ? AND resource_id = ? AND start_ms >= ?").get(businessId, resource.id, monthStart).n;
  const total = totalShots(db, businessId, resource.id);
  const since = total - (resource.maint_base || 0);
  const maintDue = resource.maint_every ? since >= resource.maint_every : false;
  return { month, total, since, maintDue };
}
function sessionsForCustomer(db, businessId, customerKey) {
  return db
    .prepare(
      `SELECT d.*, r.name AS resource_name, st.name AS staff_name FROM device_sessions d JOIN resources r ON r.id = d.resource_id
       LEFT JOIN staff st ON st.id = d.staff_id AND st.business_id = d.business_id
       WHERE d.business_id = ? AND d.customer_key = ? ORDER BY d.start_ms DESC LIMIT 50`
    )
    .all(businessId, customerKey);
}

// ---- Ayarlar ve uzman cinsiyeti
function saveSettings(db, businessId, { on, womenOnly, genderPref }) {
  db.prepare("UPDATE businesses SET guzellik_on = ?, sadece_kadin = ?, uzman_cinsiyet = ? WHERE id = ?").run(on ? 1 : 0, womenOnly ? 1 : 0, genderPref ? 1 : 0, businessId);
}
const GENDERS = { kadin: "Kadın uzman", erkek: "Erkek uzman" };
const setStaffGender = (db, businessId, staffId, g) =>
  db.prepare("UPDATE staff SET gender = ? WHERE id = ? AND business_id = ?").run(Object.hasOwn(GENDERS, g) ? g : null, staffId, businessId);
// Uzman cinsiyeti sorulsun mu: ayar açık ve uygun personelde iki cinsiyet de var
function genderChoice(business, capable) {
  if (!enabled(business) || Number(business.uzman_cinsiyet) !== 1) return null;
  const have = new Set(capable.map((s) => s.gender).filter((g) => Object.hasOwn(GENDERS, g)));
  return have.size === 2 ? [...Object.keys(GENDERS)] : null;
}
const womenOnly = (business) => enabled(business) && Number(business.sadece_kadin) === 1;

// Kayıt sırasında "Güzellik merkezi" şablonu: örnek hizmetler, lazer cihazı, bölgeler ve taslak bilgilendirme metinleri
function applyPreset(db, businessId, nowMs) {
  db.prepare("UPDATE businesses SET guzellik_on = 1 WHERE id = ?").run(businessId);
  const laser = db.prepare("SELECT * FROM services WHERE business_id = ? AND name = 'Lazer epilasyon'").get(businessId);
  if (!laser) return;
  db.prepare("UPDATE services SET region_select = 1, setup_min = 10, before_info = ?, after_info = ? WHERE id = ?").run(LASER_BEFORE, LASER_AFTER, laser.id);
  addLaserTemplate(db, businessId, laser.id);
  const rid = addResource(db, businessId, { name: "Lazer cihazı", type: "cihaz", count: 1 }, nowMs);
  setServiceResources(db, businessId, laser.id, [rid]);
}

module.exports = {
  migrate, enabled, flat, multi,
  LASER_BEFORE, LASER_AFTER, MEDICAL_NOTE, WOMEN_ONLY_TEXT, LASER_REGIONS, HEALTH_RX, isHealthText, HEALTH_REPLY,
  RESOURCE_TYPES, listResources, getResource, validateResource, addResource, removeResource, setMaintenance, markMaintained,
  serviceResourceIds, setServiceResources, requiredResources, resourceBusy, resourceChecker, resourcesFit, attachResources, appointmentResources,
  isRegionService, listRegions, validateRegion, addRegion, removeRegion, addLaserTemplate, regionPlan, regionService, regionsOf,
  validatePackage, sellPackage, removePackage, listPackages, remainingText, onAttendance, packagesDue, runPackageDue, dueSent, dueMessage,
  isSessionsQuestion, sessionsAnswer,
  beforeInfoFor, afterCareDue, runAfterCare,
  logSession, sessionFor, totalShots, deviceStats, sessionsForCustomer,
  saveSettings, GENDERS, setStaffGender, genderChoice, womenOnly, applyPreset,
  startOfLocalDay, fmtDate,
};
