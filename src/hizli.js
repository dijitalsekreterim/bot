// Panelde tek cümleyle randevu ("Ali yarın 15:00 saç kesimi Ahmet") ve "şimdi geldi" (randevusuz gelen müşteri).
// Ayrıştırıcı saf fonksiyondur: yalnızca verilen işletmenin hizmet ve personel listesine bakar, veritabanına dokunmaz.
// Kayıt panelde booking.tryBook ile yapılır (botla aynı işlem içi kontrol: çalışma saatleri, personel, kapasite, hazırlık süresi).
const nlu = require("./nlu");
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");

const MAX_LEN = 200;

// Ad sayılmayacak kelimeler (katlanmış yazımla)
const NOT_NAME = new Set(("randevu randevuyu randevusu randevuya randevum icin ile ve bir de da saat sabah aksam ogle oglen ogleden sonra gece bucuk yarim " +
  "bugun yarin obur gun gune hafta haftaya gelecek bu su an suan simdi az once yeni geldi geldiler gelen iptal et edin sil silin kaldir kim kimler var " +
  "bos bosluk musait mi mu yaz ekle kaydet lutfen usta ustaya ustayla bey hanim abi abla hoca hocam personel ocak subat mart nisan mayis haziran temmuz " +
  "agustos eylul ekim kasim aralik").split(" "));
const NUM_WORD = /^(bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|onbir|oniki)(de|da|te|ta|e|a|ye|ya|i|u)?$/;
const WEEKDAY = /^(pazartesi|pzt|sali|carsamba|persembe|cuma|cumartesi|pazar|cmt)/;
const PHONE = /(?:\+?90[\s.-]?|0)?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}/;

// Başlangıç harfi büyük (Türkçe: i -> İ)
const title = (w) => w.charAt(0).toLocaleUpperCase("tr") + w.slice(1).toLocaleLowerCase("tr");

// Metinde adı geçen müşteri: hizmet, personel, gün, saat ve sık kelimeler çıkarıldıktan sonra kalan en fazla üç kelime
function extractName(raw, { services, staffTokens }) {
  const svcToks = services.flatMap((s) => nlu.key(s.name).split(" ").filter((t) => t.length >= 2));
  const words = [];
  for (const piece of raw.split(/\s+/)) {
    const word = piece.replace(/['’`´].*$/, "").replace(/[^\p{L}]/gu, ""); // Ali'ye -> Ali
    const k = nlu.key(word);
    if (k.length < 2 || /\d/.test(piece.replace(/['’`´].*$/, ""))) continue;
    if (NOT_NAME.has(k) || NUM_WORD.test(k) || WEEKDAY.test(k)) continue;
    if (staffTokens.has(nlu.key(piece))) continue;
    if (svcToks.some((st) => k === st || (st.length >= 3 && k.startsWith(st)) || (k.length >= 3 && st.startsWith(k)) || nlu.fuzzyEq(k, st))) continue;
    words.push(title(word));
    if (words.length === 3) break;
  }
  return words.length ? words.join(" ") : null;
}

// Dönüş biçimleri:
// { kind: "book", startMs|null, service|null, candidates, staff|null, name|null, phone|null, missing: ["saat"|"hizmet"] }
// { kind: "walkin", service|null, candidates, staff|null, name|null, phone|null }
// { kind: "cancel", startMs|null, dayStart }
// { kind: "who" | "free", dayStart }
// { kind: "unknown" }
function parseQuick(text, { services = [], staff = [], nowMs }) {
  let raw = String(text ?? "").slice(0, MAX_LEN).trim();
  if (!raw) return { kind: "unknown" };
  let phone = null;
  const pm = PHONE.exec(raw);
  if (pm) {
    phone = pm[0].replace(/\D/g, "");
    if (phone.startsWith("90")) phone = "0" + phone.slice(2);
    else if (phone.startsWith("5")) phone = "0" + phone;
    raw = (raw.slice(0, pm.index) + " " + raw.slice(pm.index + pm[0].length)).trim();
  }
  // "3'teki", "14:00'deki" -> saat eki
  const k = nlu.key(raw).replace(/(\d)(teki|deki|taki|daki|tekini|dekini)(?= |$)/g, "$1te");
  const today = startOfLocalDay(nowMs);
  const day = nlu.parseDay(k, nowMs);
  const rest = day ? day.rest : k;
  const nums = rest.match(/(?:^| )\d{1,2}(?= |$)/g);
  const tm = nlu.parseTime(rest, { bareNumber: !!nums && nums.length === 1 });
  const hasTime = tm && tm.h != null;
  const at = (dayStart) => localToMs(...(() => { const p = localParts(dayStart + 12 * 3600 * 1000); return [p.year, p.month, p.day]; })(), `${String(tm.h).padStart(2, "0")}:${String(tm.m).padStart(2, "0")}`);

  if (/(^| )(iptal|sil|silin|kaldir)/.test(k)) {
    const dayStart = day ? day.dayStart : today;
    return { kind: "cancel", dayStart, startMs: hasTime ? at(dayStart) : null };
  }
  if (/(^| )kim(ler)? (var|gelecek|geliyor)|(^| )neler var/.test(k)) return { kind: "who", dayStart: day ? day.dayStart : today };
  if (/(^| )(bosluk|bos saat|bos yer|bos var|musait)/.test(k)) return { kind: "free", dayStart: day ? day.dayStart : today };

  const st = nlu.matchStaff(k, staff);
  const staffTokens = new Set(st.tokens || []);
  const svc = nlu.matchServices(nlu.withoutTokens(k, st.tokens), services);
  const service = svc.service || null;
  const candidates = svc.candidates || [];
  const common = { service, candidates, staff: st.staff || null, phone, name: extractName(raw, { services, staffTokens }) };

  if (/(^| )(simdi|su an|suan|az once|yeni) geldi|^geldi( |$)/.test(k)) return { kind: "walkin", ...common };

  if (!hasTime && !service && !candidates.length) return { kind: "unknown" };
  let startMs = null;
  if (hasTime) {
    startMs = at(day ? day.dayStart : today);
    if (!day && startMs <= nowMs) startMs += DAY_MS; // gün yazılmadıysa ve saat geçtiyse yarın
  }
  const missing = [];
  if (!hasTime) missing.push("saat");
  if (!service) missing.push("hizmet");
  return { kind: "book", startMs, ...common, missing };
}

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

// Randevunun nereden geldiği (istatistik için): NULL = bot ya da eski kayıt, "panel", "simdi" (şimdi geldi). Yalnızca ekleme.
function migrate(db) {
  if (!columns(db, "appointments").has("source")) db.exec("ALTER TABLE appointments ADD COLUMN source TEXT");
}

module.exports = { parseQuick, migrate, MAX_LEN };
