// Akıllı cevaplar: müşterinin işletmeyle ilgili sorularını YALNIZCA işletmenin panelde girdiği bilgilerden cevaplar.
// Kural tabanlıdır (yapay zekâ ya da dış servis yok). Bilgi yoksa ya da soru anlaşılmazsa uydurmaz:
// "Bu konuda bilgim yok, işletmeye iletiyorum" der ve soru panelde "Cevaplanamayan sorular" listesine yazılır.
const nlu = require("./nlu");
const { DAY_MS, localParts, startOfLocalDay, fmtDate } = require("./time");
const kapali = require("./kapali");

const GUNLER = nlu.GUNLER;
const MAX_SSS = 10;
const MAX_QUESTIONS = 50; // işletme başına saklanan cevaplanamayan soru
const LIMITS = { tarif: 200, otopark: 200, engelli: 200, cocuk: 200, randevusuz: 200, iptal: 300, kampanya: 300, q: 120, a: 300 };
const TEXT_FIELDS = ["tarif", "otopark", "engelli", "cocuk", "randevusuz", "iptal", "kampanya"];
const ODEME = [["nakit", "nakit"], ["kart", "kredi / banka kartı"], ["iban", "IBAN ile havale"]];

// ---- Veri
function migrate(db) {
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  if (!have.has("sss_json")) db.exec("ALTER TABLE businesses ADD COLUMN sss_json TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS sss_sorular (
    id INTEGER PRIMARY KEY,
    business_id INTEGER NOT NULL,
    question TEXT NOT NULL,
    created_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sss_sorular_biz ON sss_sorular(business_id, created_ms);`);
}

function emptyExtra() {
  return { tarif: "", otopark: "", engelli: "", cocuk: "", randevusuz: "", iptal: "", kampanya: "", odeme: { nakit: false, kart: false, iban: false }, sss: [] };
}

function getExtra(db, businessId) {
  const row = db.prepare("SELECT sss_json FROM businesses WHERE id = ?").get(businessId);
  const out = emptyExtra();
  if (!row || !row.sss_json) return out;
  try {
    const j = JSON.parse(row.sss_json) || {};
    for (const f of TEXT_FIELDS) if (typeof j[f] === "string") out[f] = j[f];
    if (j.odeme && typeof j.odeme === "object") for (const [k] of ODEME) out.odeme[k] = !!j.odeme[k];
    if (Array.isArray(j.sss)) out.sss = j.sss.filter((p) => p && typeof p.q === "string" && typeof p.a === "string").slice(0, MAX_SSS);
  } catch {}
  return out;
}

const saveExtra = (db, businessId, extra) => db.prepare("UPDATE businesses SET sss_json = ? WHERE id = ?").run(JSON.stringify(extra), businessId);

const badChars = (s) => /[\u0000-\u0008\u000b-\u001f\u007f]/.test(s);
const flat = (v) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/\s*\n\s*/g, " ").trim();

// Panel formu: alanlar, ödeme kutuları ve sss_q_0..9 / sss_a_0..9
function validateExtra(body = {}) {
  const extra = emptyExtra();
  for (const f of TEXT_FIELDS) {
    extra[f] = flat(body[f]);
    if (badChars(extra[f])) return { extra, error: "Geçersiz karakter var." };
    if ([...extra[f]].length > LIMITS[f]) return { extra, error: `${FIELD_LABELS[f]} en fazla ${LIMITS[f]} karakter olabilir.` };
  }
  for (const [k] of ODEME) extra.odeme[k] = body[`odeme_${k}`] === "1";
  for (let i = 0; i < MAX_SSS; i++) {
    const q = flat(body[`sss_q_${i}`]);
    const a = flat(body[`sss_a_${i}`]);
    if (!q && !a) continue;
    if (!q || !a) return { extra, error: "Her ek soru için hem soruyu hem cevabı yazın." };
    if (badChars(q) || badChars(a)) return { extra, error: "Geçersiz karakter var." };
    if ([...q].length > LIMITS.q || [...a].length > LIMITS.a) return { extra, error: `Soru en fazla ${LIMITS.q}, cevap en fazla ${LIMITS.a} karakter olabilir.` };
    extra.sss.push({ q, a });
  }
  return { extra };
}

const FIELD_LABELS = {
  tarif: "Adres tarifi / yakın yer",
  otopark: "Otopark",
  engelli: "Engelli erişimi",
  cocuk: "Çocuk kabulü",
  randevusuz: "Randevusuz kabul",
  iptal: "İptal kuralı",
  kampanya: "Kampanyalar",
};

// Cevaplanamayan soru: işletme başına en yeni 50 tanesi tutulur. Soru metni yalnızca veritabanına (sahibin paneli için) yazılır, kayda yazılmaz.
function recordQuestion(db, businessId, question, nowMs) {
  const q = flat(question).slice(0, 300);
  if (!q) return null;
  const id = Number(db.prepare("INSERT INTO sss_sorular (business_id, question, created_ms) VALUES (?, ?, ?)").run(businessId, q, nowMs).lastInsertRowid);
  db.prepare(
    `DELETE FROM sss_sorular WHERE business_id = ? AND id NOT IN (SELECT id FROM sss_sorular WHERE business_id = ? ORDER BY created_ms DESC, id DESC LIMIT ${MAX_QUESTIONS})`
  ).run(businessId, businessId);
  return id;
}
const listQuestions = (db, businessId) => db.prepare("SELECT * FROM sss_sorular WHERE business_id = ? ORDER BY created_ms DESC, id DESC").all(businessId);
const getQuestion = (db, businessId, id) => db.prepare("SELECT * FROM sss_sorular WHERE business_id = ? AND id = ?").get(businessId, id);
const deleteQuestion = (db, businessId, id) => db.prepare("DELETE FROM sss_sorular WHERE business_id = ? AND id = ?").run(businessId, id).changes > 0;

// ---- Anlama
const has = (k, list) => nlu.hasAny(k, list);
const toks = (k) => (k ? k.split(" ") : []);
const fuzzyHas = (k, words) => toks(k).some((t) => t.length >= 5 && words.some((w) => w.length >= 5 && (t === w || nlu.editDistance(t, w) <= 1)));

const SYN = {
  hours: ["acik mi", "acik misiniz", "acikmisiniz", "acikmi", "acik olur", "kacta acil", "kacta kapan", "kaca kadar", "calisiyor musunuz", "calisiyormusunuz",
    "calisiyor mu", "kapali mi", "kapali misiniz", "kapalimisiniz", "mesai", "calisma saat", "saat kacta", "kacta acik"],
  duration: ["ne kadar sur", "kac dakika", "kac dk", "kac saat sur", "suresi", "sure ne", "ne kadar zaman", "uzun sur", "surer mi"],
  price: ["fiyat", "ucret", "ne kadar", "kac para", "kac tl", "kac lira", "kaca", "kac liraya"],
  staff: ["hangi usta", "hangi personel", "hangi uzman", "kim kes", "kim yap", "kim bak", "ustalar", "ustaniz", "ustalariniz", "personeliniz", "calisanlar", "kimler calis", "uzmanlar"],
  parking: ["otopark", "park yeri", "park yer", "park edebil", "park var", "araba", "arabayla", "aracla", "arac park"],
  payment: ["kart", "kredi kart", "banka kart", "nakit", "iban", "havale", "eft", "odeme", "pos=", "temassiz", "taksit"],
  access: ["engelli", "tekerlekli", "rampa", "asansor"],
  kids: ["cocuk", "bebek", "cocuklar", "kucuk yas", "yasinda"],
  walkin: ["randevusuz", "randevu almadan", "randevu olmadan", "direk gel", "direkt gel", "dogrudan gel", "sira ile", "sirayla"],
  cancelPolicy: ["iptal kural", "iptal ucret", "iptal politika", "iptal sart", "iptal edersem", "iptal etsem", "iptal olur mu", "iptal edebilir miyim", "son dakika iptal", "kac saat once iptal"],
  campaign: ["kampanya", "indirim", "ogrenci", "firsat", "promosyon"],
};
const FUZZY = { parking: ["otopark"], payment: ["havale", "temassiz"], access: ["engelli", "tekerlekli"], campaign: ["kampanya", "indirim"], walkin: ["randevusuz"], kids: ["cocuklar"] };

function matches(k, kind) {
  if (kind === "price") k = nlu.withoutUntil(k); // "kaça kadar açıksınız" fiyat sorusu değil
  return has(k, SYN[kind]) || (FUZZY[kind] ? fuzzyHas(k, FUZZY[kind]) : false);
}

// Soru gibi mi? (cevaplanamayanları kaydetmek için)
function isQuestion(text) {
  const raw = String(text ?? "");
  const k = nlu.key(raw);
  if (toks(k).length < 2) return false;
  if (raw.includes("?")) return true;
  return /(^| )(mi|mu|misiniz|musunuz|miyim|muyum|mudur|midir|mısınız)( |$)|(^| )(ne|nasil|nerede|nereden|kac|hangi|kim|neden|niye)( |$)/.test(k);
}

// Aynı soruya her seferinde aynı, farklı sorulara farklı söyleyiş (testler kararlı kalsın diye rastgele değil)
function pick(list, k) {
  let h = 0;
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

const fill = (v) => typeof v === "string" && v.trim() !== "";

// Haftanın hangi günü soruluyor? (bugün / yarın / cumartesi / 25 aralık)
function askedDay(k, nowMs) {
  const d = nlu.parseDay(k, nowMs);
  return d ? d.dayStart : null;
}

function hoursOnDay(business, dayStart, nowMs, k) {
  const wd = localParts(dayStart + 12 * 3600 * 1000).weekday;
  const ranges = kapali.ranges(business, dayStart);
  const diff = Math.round((dayStart - startOfLocalDay(nowMs)) / DAY_MS);
  const label = diff === 0 ? "Bugün" : diff === 1 ? "Yarın" : kapali.isClosed(business, dayStart) ? fmtDate(dayStart) : `${GUNLER[wd]} günü`;
  if (!ranges.length) return pick([`${label} kapalıyız.`, `${label} maalesef kapalıyız 🙏`, `${label} çalışmıyoruz.`], k);
  const span = ranges.map(([a, b]) => `${a}–${b}`).join(" ve ");
  return pick([`${label} ${span} arası açığız 😊`, `Evet, ${label.toLocaleLowerCase("tr")} ${span} arası açığız.`, `${label} ${span} saatleri arasında hizmet veriyoruz.`], k);
}

function serviceOf(k, services) {
  const m = nlu.matchServices(k, services);
  return m.service || null;
}

// Dönüş: { answers: [metin...], covers: Set(nlu faq türleri), missing: [tür...] }
// answers: en fazla 2. missing: sorulan ama işletmenin bilgi girmediği konular (cevaplanamayan soru sayılır).
function answer(k, { business, services = [], staff = [], extra = emptyExtra(), nowMs }) {
  const found = [];
  const covers = new Set();
  const missing = [];
  const add = (text) => text && found.push(text);

  // Özel SSS (işletmenin kendi soruları) önce: en iyi eşleşme
  const own = matchOwnSss(k, extra.sss);
  if (own) add(own.a);

  if (matches(k, "hours")) {
    const day = askedDay(k, nowMs);
    if (day != null) {
      add(hoursOnDay(business, day, nowMs, k));
      covers.add("hours");
    }
  }
  const svc = serviceOf(k, services);
  if (svc && matches(k, "duration")) {
    add(pick([`${svc.name} yaklaşık ${svc.duration_min} dakika sürüyor.`, `${svc.name} ortalama ${svc.duration_min} dk sürer.`], k));
    covers.add("price");
  } else if (svc && matches(k, "price")) {
    if (fill(svc.price_text)) {
      add(pick([`${svc.name}: ${svc.price_text} (${svc.duration_min} dk)`, `${svc.name} ücretimiz ${svc.price_text}, yaklaşık ${svc.duration_min} dakika sürüyor.`], k));
      covers.add("price"); // tek hizmet soruldu: tüm liste ayrıca gönderilmez
    } else missing.push("price"); // fiyat girilmemiş: genel fiyat listesi (süreler) gösterilir, uydurulmaz
  }
  if (matches(k, "staff")) {
    const list = svc ? staff.filter((s) => !s.serviceIds || s.serviceIds.includes(svc.id)) : staff;
    if (list.length) add(`${svc ? svc.name + " için" : "Ekibimiz"}: ${list.map((s) => (s.description ? `${s.name} (${s.description})` : s.name)).join(", ")}`);
    else missing.push("staff");
  }
  const field = (kind, key, prefix) => {
    if (!matches(k, kind)) return;
    if (fill(extra[key])) add(`${prefix} ${extra[key].trim()}`);
    else missing.push(kind);
  };
  field("parking", "otopark", "🚗");
  field("access", "engelli", "♿");
  field("kids", "cocuk", "👧");
  field("walkin", "randevusuz", "🚶");
  field("cancelPolicy", "iptal", "ℹ️ İptal kuralımız:");
  field("campaign", "kampanya", "🎉");
  if (matches(k, "payment")) {
    const on = ODEME.filter(([key]) => extra.odeme[key]).map(([, label]) => label);
    if (on.length) add(pick([`💳 Ödeme: ${on.join(", ")} kabul ediyoruz.`, `💳 ${on.join(", ")} ile ödeme yapabilirsiniz.`], k));
    else missing.push("payment");
  }
  return { answers: [...new Set(found)].slice(0, 2), covers, missing };
}

// İşletmenin yazdığı soru–cevaplarla eşleştirme: sorunun içerik kelimelerinin en az %60'ı (yazım hatası toleranslı)
const STOP = new Set("mi mu misiniz musunuz var yok ve ile bir bu su o ne nasil icin de da mi ki ben siz sizde sizin".split(" "));
function matchOwnSss(k, list = []) {
  const userToks = toks(k).filter((t) => t.length >= 2 && !STOP.has(t));
  if (!userToks.length) return null;
  let best = null;
  for (const p of list) {
    const qt = toks(nlu.key(p.q)).filter((t) => t.length >= 2 && !STOP.has(t));
    if (!qt.length) continue;
    let hit = 0;
    let strong = false;
    for (const w of qt) {
      if (userToks.some((u) => u === w || (w.length >= 4 && (u.startsWith(w) || w.startsWith(u)) && Math.min(u.length, w.length) >= 4) || (w.length >= 5 && nlu.editDistance(u, w) <= 1))) {
        hit++;
        if (w.length >= 4) strong = true;
      }
    }
    const score = hit / qt.length;
    if (strong && score >= 0.6 && (!best || score > best.score)) best = { ...p, score };
  }
  return best;
}

const isPolicyQuestion = (k) => matches(k, "cancelPolicy");

module.exports = {
  isPolicyQuestion,
  migrate, getExtra, saveExtra, validateExtra, emptyExtra, recordQuestion, listQuestions, getQuestion, deleteQuestion,
  answer, isQuestion, matchOwnSss, FIELD_LABELS, TEXT_FIELDS, ODEME, LIMITS, MAX_SSS, MAX_QUESTIONS,
};
