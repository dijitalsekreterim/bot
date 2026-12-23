// İndirim kodları (yalnızca yönetici panelinden oluşturulur; repoda hiçbir kod yazılı değildir).
// - Kod büyük/küçük harf, boşluk ve Türkçe İ/ı farkı gözetmeden eşleşir (normalize).
// - Tür: yüzde (1–100) ya da sabit TL (kuruş olarak saklanır).
// - months: kaç ödeme boyunca geçerli (1 = yalnızca ilk ödeme, N ay, NULL = süresiz).
// - max_uses: kaç işletme kullanabilir (NULL = sınırsız). used_count, kodu ilk kez başarıyla ödeyen işletme sayısıdır.
// - Kod ilk başarılı ödemede işletmeye bağlanır (discount_uses); tür, değer ve ay sayısı o anki haliyle saklanır,
//   sonraki ödemelerde kendiliğinden uygulanır. Kodu sonradan pasifleştirmek ya da süresini bitirmek yalnızca
//   yeni kullanımları durdurur, verilmiş indirimi geri almaz.
// Veritabanı değişiklikleri yalnızca eklemelidir.

const KINDS = { yuzde: "Yüzde", sabit: "Sabit TL" };
const ERR = {
  invalid: "Kod geçersiz",
  expired: "Kodun süresi dolmuş",
  limit: "Kodun kullanım hakkı bitti",
  used: "Bu kodu daha önce kullandınız",
  hasOther: "Hesabınızda zaten geçerli bir indirim var",
};
// Ödeme sayfası açık kalan (bildirimi henüz gelmemiş) kayıtların ayırdığı hak bu süre sonunda serbest kalır.
// PayTR ödeme sayfası 30 dakikada kapanır (timeout_limit); 10 dakika pay.
const RESERVE_MS = 40 * 60 * 1000;

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discount_codes (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,              -- normalize edilmiş hali (ör. YENI2027)
      kind TEXT NOT NULL,                     -- yuzde | sabit
      value INTEGER NOT NULL,                 -- yüzde (1-100) ya da kuruş
      months INTEGER,                         -- NULL = süresiz
      max_uses INTEGER,                       -- NULL = sınırsız
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_ms INTEGER,                     -- NULL = son kullanma yok
      once_per_business INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1,
      created_ms INTEGER NOT NULL,
      updated_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS discount_uses (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      code_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      value INTEGER NOT NULL,
      months INTEGER,                          -- kodun ilk kullanımdaki ay sayısı (NULL = süresiz)
      months_used INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS discount_uses_business ON discount_uses(business_id);
  `);
}

// " yenİ 2027 " -> "YENI2027"
function normalize(s) {
  return String(s ?? "")
    .replace(/\s+/g, "")
    .replace(/[İıIi]/g, "I")
    .replace(/[şŞ]/g, "S")
    .replace(/[ğĞ]/g, "G")
    .replace(/[üÜ]/g, "U")
    .replace(/[öÖ]/g, "O")
    .replace(/[çÇ]/g, "C")
    .toUpperCase();
}
const VALID = /^[A-Z0-9_-]{3,32}$/;

function create(db, v, nowMs) {
  const r = db
    .prepare(
      "INSERT INTO discount_codes (code, kind, value, months, max_uses, expires_ms, once_per_business, active, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(normalize(v.code), v.kind, v.value, v.months ?? null, v.maxUses ?? null, v.expiresMs ?? null, v.oncePerBusiness ? 1 : 0, nowMs, nowMs);
  return Number(r.lastInsertRowid);
}
// Kodun kendisi değiştirilemez (ödeme kayıtlarında bu adla geçer)
const update = (db, id, v, nowMs) =>
  db
    .prepare("UPDATE discount_codes SET kind = ?, value = ?, months = ?, max_uses = ?, expires_ms = ?, once_per_business = ?, updated_ms = ? WHERE id = ?")
    .run(v.kind, v.value, v.months ?? null, v.maxUses ?? null, v.expiresMs ?? null, v.oncePerBusiness ? 1 : 0, nowMs, id).changes > 0;
const setActive = (db, id, active, nowMs) => db.prepare("UPDATE discount_codes SET active = ?, updated_ms = ? WHERE id = ?").run(active ? 1 : 0, nowMs, id).changes > 0;
const get = (db, id) => db.prepare("SELECT * FROM discount_codes WHERE id = ?").get(id) || null;
const findByCode = (db, text) => db.prepare("SELECT * FROM discount_codes WHERE code = ?").get(normalize(text)) || null;
const list = (db) => db.prepare("SELECT * FROM discount_codes ORDER BY id DESC").all();

// İşletmenin hâlâ süren indirimi (en eskisi)
const activeUse = (db, businessId) =>
  db
    .prepare(
      `SELECT u.*, c.code FROM discount_uses u JOIN discount_codes c ON c.id = u.code_id
       WHERE u.business_id = ? AND (u.months IS NULL OR u.months_used < u.months) ORDER BY u.id LIMIT 1`
    )
    .get(businessId) || null;

// Başka işletmelerin bekleyen (süresi geçmemiş) ödemelerinin ayırdığı haklar
const reservedByOthers = (db, codeId, businessId, nowMs) =>
  db
    .prepare(
      `SELECT COUNT(DISTINCT isletme_id) AS n FROM abonelik_odemeleri
       WHERE discount_code_id = ? AND discount_source = 'yeni' AND status = 'bekliyor' AND created_ms > ? AND isletme_id <> ?`
    )
    .get(codeId, nowMs - RESERVE_MS, businessId).n;

// Yeni kod uygulanabilir mi? { ok: true, code } | { ok: false, error }
function check(db, businessId, text, nowMs) {
  const key = normalize(text);
  const c = VALID.test(key) ? findByCode(db, key) : null;
  if (!c || c.active !== 1) return { ok: false, error: ERR.invalid };
  if (c.expires_ms != null && nowMs > c.expires_ms) return { ok: false, error: ERR.expired };
  if (activeUse(db, businessId)) return { ok: false, error: ERR.hasOther };
  if (c.once_per_business === 1 && db.prepare("SELECT 1 FROM discount_uses WHERE business_id = ? AND code_id = ?").get(businessId, c.id)) {
    return { ok: false, error: ERR.used };
  }
  if (c.max_uses != null && c.used_count + reservedByOthers(db, c.id, businessId, nowMs) >= c.max_uses) return { ok: false, error: ERR.limit };
  return { ok: true, code: c };
}

// Liste fiyatı (kuruş) üzerinden indirim; sonuç fiyatı geçmez
function amount(kind, value, listKurus) {
  const d = kind === "yuzde" ? Math.round((listKurus * value) / 100) : value;
  return Math.max(0, Math.min(listKurus, d));
}

// Başarılı ödemede (çağıranın işlemi içinde): ilk kullanımda işletmeye bağla ve sayacı artır, sonra ay say
function consume(db, { businessId, codeId, source }, nowMs) {
  const use = db.prepare("SELECT * FROM discount_uses WHERE business_id = ? AND code_id = ? AND (months IS NULL OR months_used < months) ORDER BY id LIMIT 1").get(businessId, codeId);
  if (use) {
    db.prepare("UPDATE discount_uses SET months_used = months_used + 1 WHERE id = ?").run(use.id);
    return;
  }
  if (source !== "yeni") return; // süresi bitmiş devam: yapılacak bir şey yok
  const c = get(db, codeId);
  if (!c) return;
  db.prepare("INSERT INTO discount_uses (business_id, code_id, kind, value, months, months_used, created_ms) VALUES (?, ?, ?, ?, ?, 1, ?)").run(
    businessId,
    c.id,
    c.kind,
    c.value,
    c.months,
    nowMs
  );
  db.prepare("UPDATE discount_codes SET used_count = used_count + 1 WHERE id = ?").run(c.id);
}

module.exports = { KINDS, ERR, RESERVE_MS, VALID, migrate, normalize, create, update, setActive, get, findByCode, list, activeUse, check, amount, consume };
