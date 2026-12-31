// Yapay zekâ ile akıcı cevap (deneme): müşterinin işletmeyle ilgili sorusunu, akıllı cevaplarla (src/sss.js) AYNI
// kurallarla ama daha doğal bir dille cevaplar. Yalnızca işletmenin panelde girdiği bilgiler kullanılır; bilgi yoksa
// model sabit "BILGI_YOK" işaretini döndürür ve kural tabanlı akış devreye girer (soru panelde "Cevaplanamayan sorular"
// listesine düşer). Yapay zekâ randevu oluşturmaz, değiştirmez, iptal etmez; randevu akışı her zaman önceliklidir.
// İki anahtar: ortamda AI_ENABLED (ve ANTHROPIC_API_KEY) ile panelde işletmenin kendi açma kutusu; biri kapalıysa hiç çağrılmaz.
// KVKK: yalnızca maskelenmiş mesaj metni, işletme bilgileri ve bu sohbetin son birkaç maskelenmiş mesajı gönderilir.
// Telefon, WhatsApp adı, müşteri notu ya da başka müşterilerin randevuları gönderilmez. Anahtar, istek ve cevap metni kayda yazılmaz.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const sss = require("./sss");
const bizinfo = require("./bizinfo");
const staffMod = require("./staff");
const db_ = require("./db");
const { localParts, fmtDate } = require("./time");
const kapali = require("./kapali");

const API_URL = "https://api.anthropic.com/v1/messages";
const MARKER = "BILGI_YOK";
const TIMEOUT_MS = 8000;
const MAX_TOKENS = 300;
const PER_CUSTOMER_HOURLY = 20;
const HISTORY_TURNS = 3;
const HISTORY_TTL_MS = 30 * 60 * 1000;

const cfg = { fetch: (...a) => globalThis.fetch(...a), env: process.env, log: () => {}, timeoutMs: TIMEOUT_MS };
function configure(o = {}) {
  if (o.fetch) cfg.fetch = o.fetch;
  if (o.timeoutMs) cfg.timeoutMs = o.timeoutMs;
  if (o.env) cfg.env = o.env;
  if (o.log) cfg.log = o.log;
}
function reset() {
  cfg.fetch = (...a) => globalThis.fetch(...a);
  cfg.env = process.env;
  cfg.log = () => {};
  cfg.timeoutMs = TIMEOUT_MS;
  rate.clear();
  history.clear();
}

function migrate(db) {
  bizinfo.migrate(db); // adres ve hakkında alanları (eklemeli; panel de aynısını çağırır)
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  if (!have.has("ai_on")) db.exec("ALTER TABLE businesses ADD COLUMN ai_on INTEGER NOT NULL DEFAULT 0"); // panel: "Yapay zekâ ile akıcı cevap (deneme)"
  // Günlük çağrı sayısı (yalnızca sayı; metin yok)
  db.exec("CREATE TABLE IF NOT EXISTS ai_usage (business_id INTEGER NOT NULL, day TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (business_id, day))");
}

const globallyEnabled = () => /^(1|true|evet|acik)$/i.test(String(cfg.env.AI_ENABLED || "").trim()) && !!String(cfg.env.ANTHROPIC_API_KEY || "").trim();
const enabledFor = (business) => globallyEnabled() && !!business && Number(business.ai_on) === 1;
const model = () => String(cfg.env.AI_MODEL || "").trim() || "claude-haiku-5-5";
const dailyLimit = () => {
  const n = Number(cfg.env.AI_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : 200;
};
const setEnabled = (db, businessId, on) => db.prepare("UPDATE businesses SET ai_on = ? WHERE id = ?").run(on ? 1 : 0, businessId);

// ---- Maskeleme: telefon, e-posta, T.C. kimlik no, IBAN, kart numarası -> [gizlendi]
const HIDDEN = "[gizlendi]";
function redact(text) {
  return String(text ?? "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, HIDDEN)
    .replace(/\bTR\s?\d{2}(?:\s?[0-9A-Z]{4}){5}\s?[0-9A-Z]{0,2}\b/gi, HIDDEN)
    .replace(/(?<![\d])(?:\d[ -]?){13,19}(?![\d])/g, HIDDEN) // kart benzeri uzun numaralar
    .replace(/(?<![\d])\d{11}(?![\d])/g, HIDDEN) // T.C. kimlik numarası
    .replace(/(?<![\w\d])(?:\+?90[ -]?)?\(?0?5\d{2}\)?[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}(?![\d])/g, HIDDEN) // cep telefonu
    .replace(/(?<![\w\d])(?:\+?90[ -]?)?\(?0?[2-4]\d{2}\)?[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}(?![\d])/g, HIDDEN) // sabit hat
    .replace(/(?<![\d])\+?\d[\d ()-]{8,}\d(?![\d])/g, (m) => (m.replace(/\D/g, "").length >= 10 ? HIDDEN : m)); // diğer uzun numaralar
}

// ---- Sistem talimatı (Türkçe) ve işletme bilgisi bloğu
const SYSTEM_PROMPT = (businessName) =>
  [
    `Sen "${businessName}" işletmesinin WhatsApp asistanısın.`,
    "Müşteriye Türkçe, kısa (en fazla 3 cümle), sıcak ve nazik cevap ver.",
    "YALNIZCA aşağıda verilen işletme bilgilerini kullan. Bilgide olmayan hiçbir şeyi uydurma, tahmin etme, genel bilgiyle tamamlama.",
    `Sorunun cevabı verilen bilgilerde yoksa ya da emin değilsen yalnızca şunu yaz: ${MARKER}`,
    "Tıbbi, hukuki ya da mali tavsiye verme.",
    "Bilgide yazmayan fiyat, süre, saat, indirim ya da söz verme.",
    "Müşteriden telefon, kimlik, adres, sağlık bilgisi gibi kişisel bilgi isteme.",
    "Randevu oluşturamaz, değiştiremez, iptal edemezsin. Randevu için müşteriye \"📅 Randevu al\" düğmesine dokunmasını söyle; randevularını görmek ya da iptal etmek için \"menü\" yazmasını söyle.",
    "Cevabında bağlantı, kod, emoji yığını ya da madde listesi kullanma; düz ve kısa yaz.",
  ].join("\n");

const GUN = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
function businessBlock(db, business, nowMs = Date.now()) {
  const info = bizinfo.getInfo(db, business.id);
  const extra = sss.getExtra(db, business.id);
  const services = db_.getServices(db, business.id);
  const staff = staffMod.listStaff(db, business.id, { activeOnly: true });
  const lines = [`İŞLETME BİLGİLERİ (yalnızca bunları kullan)`, `Ad: ${business.name}`];
  if (info.address) lines.push(`Adres: ${info.address}`);
  if (extra.tarif) lines.push(`Yol tarifi: ${extra.tarif}`);
  if (info.about) lines.push(`Hakkında: ${info.about}`);
  lines.push("Çalışma saatleri:");
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const r = (business.hours && business.hours[String(d)]) || [];
    lines.push(`- ${GUN[d]}: ${r.length ? r.map(([a, b]) => `${a}–${b}`).join(", ") : "kapalı"}`);
  }
  const closed = kapali.list(business, nowMs);
  if (closed.length) lines.push(`Kapalı günler: ${closed.map((d) => fmtDate(kapali.dayOf(d))).join(", ")}`);
  if (services.length) {
    lines.push("Hizmetler:");
    for (const s of services) lines.push(`- ${s.name}: ${s.duration_min} dk${s.price_text ? `, ${s.price_text}` : ", fiyat bilgisi yok"}`);
  }
  if (staff.length) lines.push(`Personel: ${staff.map((s) => staffMod.label(s)).join(", ")}`);
  const pay = Object.entries(extra.odeme).filter(([, v]) => v).map(([k]) => ({ nakit: "nakit", kart: "kredi / banka kartı", iban: "IBAN ile havale" })[k]);
  if (pay.length) lines.push(`Ödeme: ${pay.join(", ")}`);
  const labels = { otopark: "Otopark", engelli: "Engelli erişimi", cocuk: "Çocuk", randevusuz: "Randevusuz kabul", iptal: "İptal kuralı", kampanya: "Kampanya" };
  for (const [k, label] of Object.entries(labels)) if (extra[k]) lines.push(`${label}: ${extra[k]}`);
  if (extra.sss.length) {
    lines.push("Sık sorulan sorular:");
    for (const p of extra.sss) lines.push(`- Soru: ${p.q} Cevap: ${p.a}`);
  }
  return lines.join("\n");
}

// ---- Sınırlar: işletme başına günlük, müşteri başına saatlik (bellekte); sohbet geçmişi (bellekte, maskeli)
const rate = new Map(); // `${bid}:${müşteri}` -> [zaman damgaları]
const history = new Map(); // `${bid}:${müşteri}` -> { at, turns: [{ role, content }] }
const dayKey = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
};
const usageToday = (db, businessId, nowMs) => {
  const r = db.prepare("SELECT calls FROM ai_usage WHERE business_id = ? AND day = ?").get(businessId, dayKey(nowMs));
  return r ? r.calls : 0;
};
function countCall(db, businessId, nowMs) {
  db.prepare("INSERT INTO ai_usage (business_id, day, calls) VALUES (?, ?, 1) ON CONFLICT (business_id, day) DO UPDATE SET calls = calls + 1").run(businessId, dayKey(nowMs));
}
function allowedNow(db, businessId, customerKey, nowMs) {
  if (usageToday(db, businessId, nowMs) >= dailyLimit()) return false;
  const k = `${businessId}:${customerKey}`;
  const list = (rate.get(k) || []).filter((t) => nowMs - t < 3600 * 1000);
  rate.set(k, list);
  return list.length < PER_CUSTOMER_HOURLY;
}
function historyFor(businessId, customerKey, nowMs) {
  const h = history.get(`${businessId}:${customerKey}`);
  if (!h || nowMs - h.at > HISTORY_TTL_MS) return [];
  return h.turns.slice(-HISTORY_TURNS * 2);
}
function remember(businessId, customerKey, nowMs, q, a) {
  const k = `${businessId}:${customerKey}`;
  const turns = [...historyFor(businessId, customerKey, nowMs), { role: "user", content: q }, { role: "assistant", content: a }].slice(-HISTORY_TURNS * 2);
  history.set(k, { at: nowMs, turns });
}

// Modelden cevap. Dönüş: { text } | { none: true } (BILGI_YOK) | { error }
async function ask(db, business, customerKey, text, nowMs) {
  if (!enabledFor(business)) return { error: "kapali" };
  if (!allowedNow(db, business.id, customerKey, nowMs)) return { error: "sinir" };
  const q = redact(text).slice(0, 1000);
  if (!q.trim()) return { error: "bos" };
  const body = {
    model: model(),
    max_tokens: MAX_TOKENS,
    system: [
      { type: "text", text: SYSTEM_PROMPT(business.name) },
      { type: "text", text: businessBlock(db, business, nowMs), cache_control: { type: "ephemeral" } }, // işletme bilgisi önbelleğe alınabilir
    ],
    messages: [...historyFor(business.id, customerKey, nowMs), { role: "user", content: q }],
  };
  rate.get(`${business.id}:${customerKey}`).push(nowMs);
  countCall(db, business.id, nowMs);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  try {
    const res = await cfg.fetch(API_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": String(cfg.env.ANTHROPIC_API_KEY).trim(), "anthropic-version": "2023-06-01" },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!res.ok) {
      cfg.log(`Yapay zekâ cevabı alınamadı: işletme #${business.id}, durum ${res.status}`);
      return { error: "http" };
    }
    const data = await res.json();
    const out = Array.isArray(data && data.content) ? data.content.filter((c) => c && c.type === "text").map((c) => c.text).join("").trim() : "";
    if (!out) return { error: "bos" };
    if (out.includes(MARKER)) return { none: true };
    const answer = out.replace(/\s+\n/g, "\n").slice(0, 700);
    remember(business.id, customerKey, nowMs, q, answer);
    return { text: answer };
  } catch {
    cfg.log(`Yapay zekâ cevabı alınamadı: işletme #${business.id} (zaman aşımı ya da ağ)`);
    return { error: "ag" };
  } finally {
    clearTimeout(timer);
  }
}

// Akışın { ai: true } işaretini çözer: cevap varsa menü düğmeleriyle gönderilir; yoksa kural tabanlı cevap (fallback)
async function resolve(db, business, m, nowMs, fallback) {
  const r = await ask(db, business, m.from, m.text || "", nowMs);
  if (r.text) return require("./flow").aiAnswerReply(db, { business, phone: m.from, nowMs }, r.text);
  return fallback();
}

module.exports = {
  resolve, configure, reset, migrate, globallyEnabled, enabledFor, setEnabled, redact, ask, businessBlock, SYSTEM_PROMPT, usageToday, dailyLimit, MARKER, HIDDEN, API_URL };
