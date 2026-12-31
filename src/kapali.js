// Kapalı günler (bayram, resmi tatil, izin): işletmenin panelden girdiği tarihler. O gün haftalık saatlere bakılmaz,
// işletme de personel de kapalıdır. Bir günün çalışma aralıkları her yerde ranges() ile okunur.
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtDate } = require("./time");

const MAX_DATES = 60;
const MAX_SPAN = 31; // tek seferde eklenebilecek en uzun aralık (gün)
const GUNLER = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const pad = (n) => String(n).padStart(2, "0");

function migrate(db) {
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  if (!have.has("closed_dates_json")) db.exec("ALTER TABLE businesses ADD COLUMN closed_dates_json TEXT"); // ["2027-01-01", ...] (İstanbul)
}

const isoOf = (dayStartMs) => {
  const p = localParts(dayStartMs + 12 * 3600 * 1000);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};

// "2027-01-01" -> o günün başlangıcı (ms); geçersizse null
function dayOf(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return null;
  const ms = localToMs(+m[1], +m[2], +m[3], "00:00");
  return isoOf(ms) === m[0] ? ms : null;
}

function dates(business) {
  try {
    const v = JSON.parse((business && business.closed_dates_json) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Bugün ve sonrası, sıralı
const list = (business, nowMs) => dates(business).filter((d) => d >= isoOf(startOfLocalDay(nowMs))).sort();
const isClosed = (business, dayStartMs) => dates(business).includes(isoOf(dayStartMs));

// O günün çalışma aralıkları ([["09:00","19:00"], ...]); kapalıysa boş
function ranges(business, dayStartMs) {
  if (isClosed(business, dayStartMs)) return [];
  return (business.hours && business.hours[String(localParts(dayStartMs + 12 * 3600 * 1000).weekday)]) || [];
}

// Müşteriye: "1 Ocak Cuma kapalıyız." ya da "Pazar günleri kapalıyız."
const closedText = (business, dayStartMs) =>
  isClosed(business, dayStartMs) ? `${fmtDate(dayStartMs)} kapalıyız.` : `${GUNLER[localParts(dayStartMs + 12 * 3600 * 1000).weekday]} günleri kapalıyız.`;

const read = (db, businessId) => db.prepare("SELECT closed_dates_json FROM businesses WHERE id = ?").get(businessId);
const save = (db, businessId, arr) => db.prepare("UPDATE businesses SET closed_dates_json = ? WHERE id = ?").run(JSON.stringify(arr), businessId);

// Tek gün ya da aralık ekler. Dönüş: { added: [tarih...] } ya da { error }
function add(db, businessId, { from, to }, nowMs) {
  const a = dayOf(from);
  const b = to ? dayOf(to) : a;
  if (a == null || b == null) return { error: "Geçerli bir tarih seçin." };
  if (b < a) return { error: "Bitiş tarihi başlangıçtan önce olamaz." };
  if (a < startOfLocalDay(nowMs)) return { error: "Geçmiş bir tarih seçilemez." };
  if ((b - a) / DAY_MS >= MAX_SPAN) return { error: `Tek seferde en fazla ${MAX_SPAN} gün ekleyebilirsiniz.` };
  const have = list(read(db, businessId), nowMs);
  const added = [];
  for (let d = a; d <= b; d += DAY_MS) if (!have.includes(isoOf(d))) added.push(isoOf(d));
  if (have.length + added.length > MAX_DATES) return { error: `En fazla ${MAX_DATES} kapalı gün girilebilir.` };
  save(db, businessId, [...have, ...added].sort());
  return { added };
}

const remove = (db, businessId, iso) => save(db, businessId, dates(read(db, businessId)).filter((d) => d !== iso));

module.exports = { migrate, list, isClosed, ranges, closedText, add, remove, dayOf };
