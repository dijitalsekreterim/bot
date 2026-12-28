// Abonelik ödemeleri: aylık ya da yıllık elle ödeme (PayTR iFrame ya da yöneticinin girdiği havale). Kayıtlı kartla otomatik
// çekim yok (PayTR'den ayrı servis onayı gerekir).
// - Tutarlar her zaman sunucuda paket tablosundan hesaplanır (tarayıcıdan gelen tutar kullanılmaz); net, KDV ve
//   toplam ayrı ayrı kuruş olarak saklanır.
// - Abonelik yalnızca doğrulanmış PayTR bildirimiyle (ya da havale kaydıyla) değişir. Aynı sipariş numarası ikinci
//   kez işlenmez (merchant_oid UNIQUE + durum kontrolü aynı işlemde).
// - abonelik_odemeleri tablosu işletme silinse de kalır (muhasebe kaydı): bu yüzden sütun adı business_id değil isletme_id,
//   işletme adı da kayda yazılır (src/isletme-sil.js business_id sütunu olan tabloları siler).
// Veritabanı değişiklikleri yalnızca eklemelidir.
const indirim = require("./indirim");
const { localParts, localToMs, DAY_MS } = require("./time");

const KDV_RATE = 20; // %
const YEARLY_MONTHS = 12;
const YEARLY_PAID_MONTHS = 10; // yıllık ödemede 12 ay yerine 10 aylık ücret (site: "2 ay bedava")
const STATUSES = { bekliyor: "Bekliyor", odendi: "Ödendi", basarisiz: "Başarısız", inceleme: "İncelenecek" };
const METHODS = { paytr: "Kart (PayTR)", havale: "Havale / EFT", indirim: "İndirimle ücretsiz" };

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
function migrate(db) {
  if (!columns(db, "businesses").has("odeme_takibi")) {
    // 1: dönemi ödemeyle yönetilir (bitişten GRACE_DAYS gün sonra erişim durur). Eski işletmeler 0 kalır.
    db.exec("ALTER TABLE businesses ADD COLUMN odeme_takibi INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS abonelik_odemeleri (
      id INTEGER PRIMARY KEY,
      isletme_id INTEGER NOT NULL,
      isletme_adi TEXT,
      merchant_oid TEXT NOT NULL UNIQUE,
      method TEXT NOT NULL,                   -- paytr | havale | indirim
      plan TEXT NOT NULL,
      months INTEGER NOT NULL DEFAULT 1,
      list_kurus INTEGER NOT NULL,            -- indirimsiz net (paket fiyatı × ay)
      discount_kurus INTEGER NOT NULL DEFAULT 0,
      net_kurus INTEGER NOT NULL,
      kdv_kurus INTEGER NOT NULL,
      total_kurus INTEGER NOT NULL,
      discount_code_id INTEGER,
      discount_code TEXT,
      discount_source TEXT,                   -- yeni | devam
      status TEXT NOT NULL,                   -- bekliyor | odendi | basarisiz | inceleme
      failed_reason TEXT,
      paid_total_kurus INTEGER,               -- PayTR'nin bildirdiği tahsil edilen tutar
      period_end_ms INTEGER,                  -- bu ödemeyle ulaşılan dönem bitişi
      test_mode INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      kaydeden_kullanici INTEGER,             -- havale: kaydı giren yönetici
      created_ms INTEGER NOT NULL,
      updated_ms INTEGER NOT NULL,
      paid_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS abonelik_odemeleri_isletme ON abonelik_odemeleri(isletme_id, created_ms);
    CREATE INDEX IF NOT EXISTS abonelik_odemeleri_durum ON abonelik_odemeleri(status, created_ms);
  `);
}

const graceDays = () => {
  const s = String(process.env.GRACE_DAYS ?? "").trim();
  const n = Number(s);
  return s && Number.isInteger(n) && n >= 0 && n <= 60 ? n : 3;
};
// yonetim.js bu modülü migrate sırasında çağırdığı için paket tablosu geç yüklenir (döngüsel require)
const planPrices = () => require("./yonetim").PLAN_PRICES;
const priceKurus = (plan) => (Object.hasOwn(planPrices(), plan) ? planPrices()[plan] * 100 : null);
// n aylık liste fiyatı; tam yıl alınırsa 10 aylık ücret
const listKurusFor = (unit, months) => unit * (months === YEARLY_MONTHS ? YEARLY_PAID_MONTHS : months);
const kdvOf = (net) => Math.round((net * KDV_RATE) / 100);
const hhmm = (p) => `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;

// İstanbul saatiyle aynı gün ve saat, n ay sonra (31 Ocak + 1 ay = 28/29 Şubat)
function addMonths(ms, n) {
  const p = localParts(ms);
  const idx = p.month - 1 + n;
  const y = p.year + Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return localToMs(y, m, Math.min(p.day, last), hhmm(p));
}

// Yeni dönem: max(şimdi, ödenen dönem bitişi, deneme bitişi) + n ay
function newPeriodEnd(b, nowMs, months = 1) {
  let start = nowMs;
  if (b.paid_until_ms != null) start = Math.max(start, Number(b.paid_until_ms));
  if (b.status === "deneme" && b.trial_ends_ms != null) start = Math.max(start, Number(b.trial_ends_ms));
  return addMonths(start, months);
}

// Fiyat teklifi (months: 1 aylık, 12 yıllık). codeText boşsa işletmenin süren indirimi (varsa) uygulanır.
// İndirim kodları yalnızca aylık ödemede geçerlidir: yıllıkta uygulanmaz, hakkı da harcanmaz.
function quote(db, businessId, plan, codeText, nowMs, months = 1) {
  const unit = priceKurus(plan);
  if (unit == null) return { error: "Paket bulunamadı." };
  if (months !== 1 && months !== YEARLY_MONTHS) return { error: "Lütfen bir ödeme dönemi seçin." };
  const list = listKurusFor(unit, months);
  let discount = null;
  if (months === YEARLY_MONTHS) {
    // indirimsiz
  } else if (String(codeText || "").trim()) {
    const c = indirim.check(db, businessId, codeText, nowMs);
    if (!c.ok) return { error: c.error, plan, listKurus: list };
    discount = { codeId: c.code.id, code: c.code.code, kind: c.code.kind, value: c.code.value, months: c.code.months, source: "yeni" };
  } else {
    const u = indirim.activeUse(db, businessId);
    if (u) discount = { codeId: u.code_id, code: u.code, kind: u.kind, value: u.value, months: u.months, monthsLeft: u.months == null ? null : u.months - u.months_used, source: "devam" };
  }
  const discountKurus = discount ? indirim.amount(discount.kind, discount.value, list) : 0;
  const net = list - discountKurus;
  const kdv = kdvOf(net);
  return { plan, listKurus: list, discountKurus, netKurus: net, kdvKurus: kdv, totalKurus: net + kdv, discount };
}

function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

const getByOid = (db, oid) => db.prepare("SELECT * FROM abonelik_odemeleri WHERE merchant_oid = ?").get(oid) || null;

// Ödenmiş kaydı işletmeye uygular (çağıranın işlemi içinde): dönem uzar, paket ayarlanır, bekleyen iptal kalkar
function applyPaid(db, p, nowMs) {
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(p.isletme_id);
  if (!b) return null; // işletme silinmiş: kayıt yine ödendi olarak kalır
  const end = newPeriodEnd(b, nowMs, p.months);
  // Yöneticinin verdiği askı / iptal kararı ödemeyle değişmez; deneme ve aktif işletme aktif olur
  const status = b.status === "askida" || b.status === "iptal" ? b.status : "aktif";
  db.prepare(
    "UPDATE businesses SET paid_until_ms = ?, plan = ?, billing_period = ?, status = ?, odeme_takibi = 1, cancel_requested_ms = NULL, cancel_at_ms = NULL, auto_renew = 1 WHERE id = ?"
  ).run(end, p.plan, p.months === YEARLY_MONTHS ? "yillik" : "aylik", status, b.id);
  if (p.discount_code_id != null) indirim.consume(db, { businessId: b.id, codeId: p.discount_code_id, source: p.discount_source }, nowMs);
  return end;
}

// PayTR ödemesi başlatılırken: teklif + kod hakkı kontrolü + bekleyen kayıt aynı işlemde (limit aşılamaz).
// Toplam 0 ise (ör. %100 indirim) PayTR'ye gidilmeden ödendi sayılır.
function createPending(db, { businessId, plan, codeText, oid, testMode, nowMs, months = 1 }) {
  return tx(db, () => {
    const q = quote(db, businessId, plan, codeText, nowMs, months);
    if (q.error) return { error: q.error };
    const name = (db.prepare("SELECT name FROM businesses WHERE id = ?").get(businessId) || {}).name || null;
    const d = q.discount;
    const free = q.totalKurus === 0;
    db.prepare(
      `INSERT INTO abonelik_odemeleri (isletme_id, isletme_adi, merchant_oid, method, plan, months, list_kurus, discount_kurus, net_kurus, kdv_kurus, total_kurus,
         discount_code_id, discount_code, discount_source, status, test_mode, created_ms, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bekliyor', ?, ?, ?)`
    ).run(businessId, name, oid, free ? "indirim" : "paytr", plan, months, q.listKurus, q.discountKurus, q.netKurus, q.kdvKurus, q.totalKurus, d ? d.codeId : null, d ? d.code : null, d ? d.source : null, testMode ? 1 : 0, nowMs, nowMs);
    if (free) {
      const p = getByOid(db, oid);
      const end = applyPaid(db, p, nowMs);
      db.prepare("UPDATE abonelik_odemeleri SET status = 'odendi', paid_ms = ?, paid_total_kurus = 0, period_end_ms = ?, updated_ms = ? WHERE id = ?").run(nowMs, end, nowMs, p.id);
    }
    return getByOid(db, oid);
  });
}

// PayTR bildirimi (özeti doğrulanmış). İlk sonuç geçerlidir; tekrarlar hiçbir şeyi değiştirmez.
// Dönüş: { found, applied, already, status }
function applyResult(db, { oid, status, totalAmount, failedMsg, testMode }, nowMs) {
  return tx(db, () => {
    const p = getByOid(db, oid);
    if (!p) return { found: false };
    if (p.status !== "bekliyor") return { found: true, applied: false, already: true, status: p.status };
    const paid = /^\d{1,12}$/.test(String(totalAmount)) ? Number(totalAmount) : null;
    const tm = testMode == null ? p.test_mode : String(testMode) === "1" ? 1 : 0;
    if (status === "success") {
      if (paid == null || paid < p.total_kurus) {
        // Özet doğru ama tutar eksik: süre uzatılmaz, yönetici inceler
        db.prepare("UPDATE abonelik_odemeleri SET status = 'inceleme', paid_total_kurus = ?, test_mode = ?, updated_ms = ? WHERE id = ?").run(paid, tm, nowMs, p.id);
        return { found: true, applied: true, status: "inceleme" };
      }
      const end = applyPaid(db, p, nowMs);
      db.prepare("UPDATE abonelik_odemeleri SET status = 'odendi', paid_total_kurus = ?, paid_ms = ?, period_end_ms = ?, test_mode = ?, updated_ms = ? WHERE id = ?").run(paid, nowMs, end, tm, nowMs, p.id);
      return { found: true, applied: true, status: "odendi" };
    }
    const reason = String(failedMsg || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) || null;
    db.prepare("UPDATE abonelik_odemeleri SET status = 'basarisiz', failed_reason = ?, paid_total_kurus = ?, test_mode = ?, updated_ms = ? WHERE id = ?").run(reason, paid, tm, nowMs, p.id);
    return { found: true, applied: true, status: "basarisiz" };
  });
}

// Havale / EFT (yönetici girer): dönem aynı şekilde uzar. totalKurus verilirse net ve KDV ondan ayrılır.
function recordManual(db, { businessId, plan, months = 1, totalKurus = null, note = "", userId = null, nowMs }) {
  const unit = priceKurus(plan);
  if (unit == null) return { error: "Paket bulunamadı." };
  const n = Number(months);
  if (!Number.isInteger(n) || n < 1 || n > 12) return { error: "Ay sayısı 1 ile 12 arasında olmalı." };
  const b = db.prepare("SELECT id, name FROM businesses WHERE id = ?").get(businessId);
  if (!b) return { error: "İşletme bulunamadı." };
  const list = listKurusFor(unit, n);
  let net = list;
  let kdv = kdvOf(net);
  let total = net + kdv;
  if (totalKurus != null) {
    total = totalKurus;
    net = Math.round((total * 100) / (100 + KDV_RATE));
    kdv = total - net;
  }
  const oid = `HV${b.id}T${nowMs.toString(36).toUpperCase()}${require("crypto").randomBytes(4).toString("hex").toUpperCase()}`;
  return tx(db, () => {
    db.prepare(
      `INSERT INTO abonelik_odemeleri (isletme_id, isletme_adi, merchant_oid, method, plan, months, list_kurus, discount_kurus, net_kurus, kdv_kurus, total_kurus,
         status, note, kaydeden_kullanici, created_ms, updated_ms)
       VALUES (?, ?, ?, 'havale', ?, ?, ?, 0, ?, ?, ?, 'bekliyor', ?, ?, ?, ?)`
    ).run(b.id, b.name, oid, plan, n, list, net, kdv, total, String(note || "").slice(0, 200) || null, userId, nowMs, nowMs);
    const p = getByOid(db, oid);
    const end = applyPaid(db, p, nowMs);
    db.prepare("UPDATE abonelik_odemeleri SET status = 'odendi', paid_total_kurus = total_kurus, paid_ms = ?, period_end_ms = ?, updated_ms = ? WHERE id = ?").run(nowMs, end, nowMs, p.id);
    return getByOid(db, oid);
  });
}

// İşletmenin kendi ödemesi (kiracı sınırı: sipariş numarası başka işletmeninse null)
const ownPayment = (db, businessId, oid) => db.prepare("SELECT * FROM abonelik_odemeleri WHERE merchant_oid = ? AND isletme_id = ?").get(String(oid || ""), businessId) || null;
const listForBusiness = (db, businessId, limit = 50) => db.prepare("SELECT * FROM abonelik_odemeleri WHERE isletme_id = ? ORDER BY id DESC LIMIT ?").all(businessId, limit);

function listAll(db, { status = null, limit = 300 } = {}) {
  if (status && Object.hasOwn(STATUSES, status)) return db.prepare("SELECT * FROM abonelik_odemeleri WHERE status = ? ORDER BY id DESC LIMIT ?").all(status, limit);
  return db.prepare("SELECT * FROM abonelik_odemeleri ORDER BY id DESC LIMIT ?").all(limit);
}

// Bu ay (İstanbul) ödenenlerin toplamları; test modundaki ödemeler hariç
function monthTotals(db, nowMs) {
  const p = localParts(nowMs);
  const from = localToMs(p.year, p.month, 1, "00:00");
  const to = addMonths(from, 1);
  return db
    .prepare(
      "SELECT COUNT(*) AS n, COALESCE(SUM(net_kurus),0) AS net, COALESCE(SUM(kdv_kurus),0) AS kdv, COALESCE(SUM(total_kurus),0) AS total FROM abonelik_odemeleri WHERE status = 'odendi' AND test_mode = 0 AND paid_ms >= ? AND paid_ms < ?"
    )
    .get(from, to);
}

// ---- Abonelik iptali kancaları (src/panel/router.js çağırır). Kayıtlı kartla otomatik çekim olmadığı için
// iptalde PayTR tarafında durdurulacak bir şey yok; ileride tekrarlayan ödeme gelirse burası doldurulur.
// Kancalar hata fırlatırsa iptal yine kaydedilir (müşterinin iptal hakkı ödeme sağlayıcısına bağlı değil),
// sonuç kayda yazılır ve yönetici elle kontrol eder.
const hooks = {
  cancelRecurring: async (_business) => ({ ok: true, skipped: "tekrarlayan_odeme_yok" }),
  resumeRecurring: async (_business) => ({ ok: true, skipped: "tekrarlayan_odeme_yok" }),
};

async function call(name, business, log = () => {}) {
  try {
    const r = (await hooks[name](business)) || { ok: true };
    if (!r.ok) log(`Ödeme kancası ${name} başarısız: işletme #${business.id}`);
    return r;
  } catch (e) {
    log(`Ödeme kancası ${name} hata verdi: işletme #${business.id}`);
    return { ok: false, error: e && e.message };
  }
}

module.exports = {
  KDV_RATE,
  YEARLY_MONTHS,
  STATUSES,
  METHODS,
  migrate,
  graceDays,
  priceKurus,
  addMonths,
  newPeriodEnd,
  quote,
  createPending,
  applyResult,
  recordManual,
  getByOid,
  ownPayment,
  listForBusiness,
  listAll,
  monthTotals,
  hooks,
  call,
};
