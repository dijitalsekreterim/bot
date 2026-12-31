// Doğal dil anlama (kural tabanlı, dış servis yok).
// Müşterinin serbest yazdığı Türkçe mesajı normalleştirir; niyet (selam, randevu, iptal, SSS...),
// hizmet adı (yazım hatası toleranslı), gün ve saat ifadelerini çıkarır. Saf fonksiyonlar: veritabanına dokunmaz.
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");

const GUNLER = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];

// ---------------------------------------------------------------- Normalleştirme
// Türkçe küçük harf, noktalama/emoji temizliği, boşluk sadeleştirme.
// Rakamlar arasındaki ":" "." "/" korunur (15:00, 25.12, 25/12).
function normalize(text) {
  let s = String(text ?? "").normalize("NFC").toLocaleLowerCase("tr").replace(/\u0307/g, "");
  s = s.replace(/['’`´]/g, ""); // 3'te -> 3te, salı'ya -> salıya
  const SEP = { ":": "\u0001", ".": "\u0002", "/": "\u0003" };
  s = s.replace(/(\d)\s*([:./])\s*(?=\d)/g, (_, d, sep) => d + SEP[sep]);
  s = s.replace(/[^\p{L}\p{N}\u0001-\u0003]+/gu, " ");
  s = s.replace(/\u0001/g, ":").replace(/\u0002/g, ".").replace(/\u0003/g, "/");
  return s.replace(/\s+/g, " ").trim();
}

// ASCII'ye katlama: ç→c, ğ→g, ı→i, ö→o, ş→s, ü→u (eşleştirme için)
function fold(s) {
  return String(s ?? "")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC");
}

// Eşleştirme anahtarı: normalleştir + katla + 3'ten fazla tekrar eden harfi teke indir (selaaam -> selam)
function key(text) {
  return fold(normalize(text)).replace(/(\p{L})\1{2,}/gu, "$1");
}

// ---------------------------------------------------------------- Yazım hatası toleransı
// Damerau-Levenshtein (yan yana harf yer değiştirmesi dahil, OSA)
function editDistance(a, b) {
  const n = a.length, m = b.length;
  if (Math.abs(n - m) > 2) return 3;
  const d = Array.from({ length: n + 1 }, (_, i) => {
    const r = new Array(m + 1).fill(0);
    r[0] = i;
    return r;
  });
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[n][m];
}

// Kısa kelimede (≤5 harf) en fazla 1, uzunda en fazla 2 hata; ilk harf aynı olmalı
function fuzzyEq(tok, word) {
  if (tok === word) return true;
  if (word.length < 4 || tok.length < 3 || tok[0] !== word[0]) return false;
  return editDistance(tok, word) <= (word.length <= 5 ? 1 : 2);
}

// ---------------------------------------------------------------- Kalıp eşleştirme
// Liste öğesi: "kelime" -> kelime başında geçerse (ekleri kabul eder: iptali, randevuya)
//              "kelime=" -> tam kelime olarak geçmeli
function hasAny(k, list) {
  const padded = " " + k + " ";
  return list.some((p) => (p.endsWith("=") ? padded.includes(" " + p.slice(0, -1) + " ") : padded.includes(" " + p)));
}

const tokensOf = (k) => (k ? k.split(" ") : []);

const L = {
  greet: ["selam", "slm=", "slm", "merhaba", "mrb=", "mrbn", "mrhb", "meraba", "hey=", "hi=", "hello=", "iyi gunler", "gunaydin", "iyi aksamlar",
    "iyi geceler", "naber", "nbr=", "ne haber", "nasilsin", "sa=", "selamun aleykum", "selamunaleykum", "s a=", "hayirli gunler", "hayirli aksamlar", "kolay gelsin", "alo="],
  howareyou: ["naber", "nbr=", "ne haber", "nasilsin"],
  thanks: ["tesekkur", "tsk=", "tskler", "tsklr", "tskrler", "sagol", "sag ol", "eyvallah", "eline saglik", "mersi", "thanks", "thank you", "rica ederim"],
  menu: ["menu", "ana menu", "basa don", "bastan basla", "yardim", "help=", "secenek"],
  cancel: ["iptal", "vazgec", "gelemeyece", "gelemiyece", "gelemeyecem", "gelemicem", "gelemem", "gelemiyorum", "gelemeyiz", "ertele", "sil=", "silin", "silebilir", "kaldirin"],
  reschedule: ["ertele", "degistir", "baska gun", "baska saat", "saati degis", "gunu degis"],
  mineStrong: ["randevularim", "randevum", "randevular", "randevumuz", "kayitlarim"],
  book: ["randevu=", "randevuya", "randevu al", "randevu ver", "randevu olus", "randevu istiyorum", "rezervasyon", "rezerve", "yer ayirt", "ayirtmak", "sira al",
    "musait", "bos saat", "bos yer", "bos musunuz", "bosluk", "yer var mi", "yeriniz var mi", "gelmek istiyorum", "almak istiyorum"],
  price: ["fiyat", "ucret", "ne kadar", "kac para", "kac tl", "kac lira", "kaca", "tarife", "pahali", "hizmetleriniz", "hizmetler=", "neler yapiyorsunuz", "hangi hizmet"],
  address: ["adres", "nerede", "nerdesiniz", "nerde=", "neresi", "konum", "lokasyon", "harita", "yol tarifi", "nasil gelirim", "nasil gelebilirim", "yeriniz nere"],
  hours: ["calisma saat", "calisma gun", "kacta acil", "kacta acik", "kacta kapan", "kaca kadar", "acik mi", "acik misiniz", "acikmisiniz", "acikmi", "kapali mi",
    "kapali misiniz", "kapalimisiniz", "acilis", "kapanis", "mesai", "saatleriniz", "saatler=", "hangi gunler", "calisiyor musunuz", "calisiyormusunuz", "calisiyor mu"],
  phone: ["telefon", "tel no", "tel numara", "numaraniz", "numara=", "numarasi", "iletisim", "ulasabilir", "ulasmak", "arayabilir", "nasil arar", "sizi ara"],
  review: ["yorum", "degerlendir", "puan ver", "puanla", "yildiz ver", "review"],
  about: ["hakkinda", "hakkiniz", "isletme hakk", "kimsiniz", "nesiniz", "tanit", "ne is yap", "kim bu"],
  yes: ["evet", "evt=", "tamam", "tmm=", "tmam", "olur=", "olurr", "onay", "ok=", "okey", "okay", "tabi", "aynen", "uygun", "kabul", "dogru", "e=", "he=", "hee", "yes="],
  no: ["hayir", "hyr=", "yok=", "olmaz", "degil", "olmasin", "istemem", "istemiyorum", "vazgec", "gerek yok", "no="],
};

// "onaylama", "istemiyorum", "etme", "yapmayın", "olmaz" gibi olumsuz fiiller
const NEG_TOKEN = /^(onayla|iste|et|yap|al|ol|gel|ayir|kaydet|ayarla|edil|onaylan)(m[ae](z|yin|yiniz|yalim|sin|sin|di|dim|yacagim|yacam|yayim)?|m[iu]yor(um|uz)?|mem|mam|mesin|masin)$/;
const isNegToken = (t) => NEG_TOKEN.test(t);

// Mesajdaki tüm niyet işaretleri
function intents(k) {
  const toks = tokensOf(k);
  const fuzzyAny = (words) => toks.some((t) => words.some((w) => fuzzyEq(t, w)));
  const mine = hasAny(k, L.mineStrong);
  const book =
    hasAny(k, L.book) ||
    (!mine && toks.some((t) => !t.startsWith("randevu") && t.length >= 5 && fuzzyEq(t, "randevu")));
  return {
    menuExact: /^(menu|menuye don|ana menu|0|basa don|bastan|bastan basla|yardim|help)$/.test(k),
    vazgecExact: /^(vazgec|vazgectim|vazgeciyorum)$/.test(k),
    greet: hasAny(k, L.greet) || fuzzyAny(["merhaba", "selam"]),
    howareyou: hasAny(k, L.howareyou),
    thanks: hasAny(k, L.thanks) || fuzzyAny(["tesekkurler", "tesekkur", "sagolun"]),
    menu: hasAny(k, L.menu),
    cancel: hasAny(k, L.cancel) || fuzzyAny(["iptal"]),
    reschedule: hasAny(k, L.reschedule),
    // "randevumu/randevuyu iptal" mevcut randevuya işaret eder
    existing: /\b(randevum|randevular|randevuyu|randevumu)/.test(k),
    mine,
    book,
    faq: faqKinds(k),
  };
}

// "Kaça kadar açıksınız": saat sorusu; "kaça" fiyat sayılmasın
const withoutUntil = (k) => k.replace(/(^| )kaca kadar(?= |$)/g, " ").trim();

function faqKinds(k) {
  const out = [];
  if (hasAny(withoutUntil(k), L.price)) out.push("price");
  if (hasAny(k, L.address)) out.push("address");
  if (hasAny(k, L.hours)) out.push("hours");
  if (hasAny(k, L.phone)) out.push("phone");
  if (hasAny(k, L.about)) out.push("about");
  if (hasAny(k, L.review)) out.push("review");
  return out;
}

// Evet / hayır. cancelContext: "iptal et" de evet sayılır (iptal onay adımı).
// Dönüş: "yes" | "no" | "mixed" (ikisi birden, ör. "iptal et onaylama") | null
function yesNo(k, { cancelContext = false } = {}) {
  const toks = tokensOf(k);
  const neg = hasAny(k, L.no) || toks.some(isNegToken);
  let yes = toks.some((t) => !isNegToken(t) && hasAny(t, L.yes));
  if (cancelContext && /(^| )iptal(?! (etme|etmeyin|edilmesin|etmiyorum|istemiyorum|olmasin))/.test(k)) yes = true;
  if (yes && neg) return "mixed";
  if (yes) return "yes";
  if (neg) return "no";
  return null;
}

// Mesajın tamamı "1", "2." gibi tek sayıysa sayı, değilse null
function bareNumber(k) {
  const m = /^(\d{1,2})$/.exec(k);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------- Hizmet eşleştirme
const STOP = new Set(("randevu randevuya randevum almak al alalim istiyorum isterim istiyoruz icin bir ve ile lutfen olsun olur mu mi musunuz misiniz " +
  "bugun yarin saat sabah aksam ogle ogleden oglen sonra gibi bucuk merhaba selam ben bana benim yaptirmak yaptirmam yaptiracagim yaptir var yok ne kadar " +
  "de da ama tamam evet hayir bu su o haftaya gelecek hafta te ta e a icin rica abi abla hocam usta kac fiyat fiyati ucret ucreti").split(" "));

const isDayWord = (t) => /^(bugun|yarin|obur)/.test(t) || weekdayOf(t) != null || monthOf(t) != null;

function serviceTokens(name) {
  return key(name).split(" ").filter((t) => t.length >= 2 && t !== "ve" && t !== "ile" && !/^\d+$/.test(t));
}

function tokenScore(ut, st) {
  if (ut === st) return 3;
  if (st.length >= 3 && ut.startsWith(st)) return 2.5; // boyası -> boya
  if (ut.length >= 3 && st.startsWith(ut)) return 2; // "kesim" -> kesimi, "sac" -> sac
  if (fuzzyEq(ut, st)) return 1.5; // boyq -> boya
  if (st.length >= 5 && ut.length > st.length && fuzzyEq(ut.slice(0, st.length), st)) return 1.2; // kesmi.. ekli hatalı
  return 0;
}

// Dönüş: { service } tekse; { candidates:[...] } belirsizse; { } eşleşme yoksa
function matchServices(k, services) {
  const userToks = tokensOf(k).filter((t) => t.length >= 2 && !STOP.has(t) && !/^\d/.test(t) && !isDayWord(t));
  if (!userToks.length || !services.length) return {};
  const cands = [];
  for (const s of services) {
    const st = serviceTokens(s.name);
    if (!st.length) continue;
    let m = 0, score = 0;
    for (const w of st) {
      let best = 0;
      for (const u of userToks) best = Math.max(best, tokenScore(u, w));
      if (best > 0) { m++; score += best; }
    }
    if (!m) continue;
    if ((" " + k + " ").includes(" " + st.join(" ") + " ")) score += 1; // tam ad geçiyor
    cands.push({ s, m, cov: m / st.length, score });
  }
  if (!cands.length) return {};
  cands.sort((a, b) => b.m - a.m || b.cov - a.cov || b.score - a.score);
  const [top, second] = cands;
  if (!second || top.m > second.m || top.cov > second.cov || top.score > second.score + 0.5) return { service: top.s };
  const tied = cands.filter((c) => c.m === top.m && c.cov === top.cov && c.score >= top.score - 0.5).map((c) => c.s);
  return { candidates: tied };
}

// ---------------------------------------------------------------- Personel (usta) adı
// "Ahmet", "ahmetle", "Ahmet'e", "Ahmet olsun", "Ahmet Bey", "Ayşe Hanım", "ahmt" (yazım hatası) gibi.
// Unvanlar ad sayılmaz. Kısa adlarda (≤3 harf) yalnızca tam eşleşme ya da ek kabul edilir ("ali" ≠ "alirim").
const TITLES = new Set(["usta", "ustaya", "ustayla", "ustanin", "ustam", "bey", "beye", "beyle", "beyin", "hanim", "hanima", "hanimla", "hanimin",
  "abi", "abiye", "abiyle", "abla", "ablaya", "ablayla", "hoca", "hocam", "hocaya", "hocayla", "dr", "doktor", "doktora", "doktorla", "dt", "personel"]);
const NAME_SUFFIXES = ["nin", "nun", "yla", "yle", "ile", "den", "dan", "ten", "tan", "nde", "nda", "la", "le", "ya", "ye", "yi", "yu", "in", "un", "de", "da", "te", "ta", "a", "e", "i", "u"];

function stemsOf(tok) {
  const out = [tok];
  for (const suf of NAME_SUFFIXES) if (tok.length - suf.length >= 2 && tok.endsWith(suf)) out.push(tok.slice(0, -suf.length));
  return out;
}

function nameTokens(name) {
  return key(name).split(" ").filter((t) => t.length >= 2 && !TITLES.has(t) && !/^\d+$/.test(t));
}

function nameScore(tok, word) {
  // Sık kelimeler ("ne kadar" ≠ Kader, "cuma" günü) yalnızca birebir aynıysa ad sayılır
  if (STOP.has(tok) || isDayWord(tok) || /^\d/.test(tok)) return tok === word ? 3 : 0;
  let best = 0;
  for (const st of stemsOf(tok)) {
    if (st === word) best = Math.max(best, 3);
    else if (word.length >= 4 && fuzzyEq(st, word)) best = Math.max(best, 2);
  }
  return best;
}

// staff: [{ id, name }]. Dönüş: { staff, tokens } tekse; { candidates } birden fazla aynı adlıysa; { } yoksa.
// tokens: eşleşen kelimeler (hizmet/gün/saat ayrıştırmasından önce metinden çıkarılır).
function matchStaff(k, staff) {
  const toks = tokensOf(k);
  if (!toks.length || !staff || !staff.length) return {};
  const cands = [];
  for (const s of staff) {
    const words = nameTokens(s.name);
    if (!words.length) continue;
    let score = 0, hits = 0;
    const used = new Set();
    for (const w of words) {
      let best = 0, bestTok = null;
      for (const t of toks) {
        const sc = nameScore(t, w);
        if (sc > best) { best = sc; bestTok = t; }
      }
      if (best) { score += best; hits++; used.add(bestTok); }
    }
    if (hits) cands.push({ s, score, hits, used });
  }
  if (!cands.length) return {};
  cands.sort((a, b) => b.hits - a.hits || b.score - a.score);
  const [top, second] = cands;
  if (second && second.hits === top.hits && second.score === top.score) {
    return { candidates: cands.filter((c) => c.hits === top.hits && c.score === top.score).map((c) => c.s) };
  }
  return { staff: top.s, tokens: [...top.used] };
}

// Metinden kelimeleri (ve yanlarındaki unvanları) çıkarır
function withoutTokens(k, tokens = []) {
  const drop = new Set(tokens);
  return tokensOf(k).filter((t) => !drop.has(t) && !TITLES.has(t)).join(" ");
}

// "Farketmez", "kim olursa", "herhangi biri". strict: seçim sorusu dışında, yalnızca personel bağlamında
// ("usta farketmez", "kim müsaitse") kabul edilir; "saat farketmez" personel sayılmaz.
function staffAny(k, { strict = false } = {}) {
  if (strict) {
    return /(^| )(usta|personel|calisan|kuafor|berber|doktor|hoca|uzman|egitmen)\w* (fark ?etmez|farketmiyor|fark etmiyor|farkmaz|olur|herhangi)|(^| )kim (olursa|musait|bos|uygun)|(^| )herhangi (bir )?(usta|personel|calisan|biri)/.test(k);
  }
  return /(^| )(fark ?etmez|farketmiyor|fark etmiyor|farkmaz|farkemez|fark etmz|farketmz|herhangi|kim olursa|kim musait|kim bos|kim uygun|hangisi olursa|hangisi musait|biri olsun|hepsi olur|musait olan|bos olan|uygun olan|farketmez)/.test(k);
}

// ---------------------------------------------------------------- Gün ifadeleri
const MONTHS = [
  ["ocak", "oca"], ["subat", "sub", "şub"], ["mart", "mar"], ["nisan", "nis"], ["mayis", "may"], ["haziran", "haz"],
  ["temmuz", "tem"], ["agustos", "agu", "agus"], ["eylul", "eyl"], ["ekim", "eki"], ["kasim", "kas"], ["aralik", "ara"],
];
function monthOf(tok) {
  for (let i = 0; i < 12; i++) {
    const [full, ...abbr] = MONTHS[i];
    if (tok.startsWith(full) || abbr.includes(tok)) return i + 1;
  }
  return null;
}

function weekdayOf(t) {
  if (t.startsWith("pazartesi") || ["pzt", "pts", "ptesi", "pazartsi"].includes(t) || fuzzyEq(t, "pazartesi")) return 1;
  if (t.startsWith("cumartesi") || ["cmt", "cts", "ctesi", "cumrtesi"].includes(t) || fuzzyEq(t, "cumartesi")) return 6;
  if (t.startsWith("pazar") || t === "paz") return 0;
  if (t.startsWith("sali") || t === "sal") return 2;
  if (t.startsWith("carsamba") || ["car", "crs", "cars", "carsmb"].includes(t) || fuzzyEq(t, "carsamba")) return 3;
  if (t.startsWith("persembe") || ["per", "prs", "pers", "prsmb"].includes(t) || fuzzyEq(t, "persembe")) return 4;
  if (t.startsWith("cuma") || t === "cum") return 5;
  return null;
}

function validDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const dayMs = (y, mo, d) => localToMs(y, mo, d, "00:00");

// Gün ifadesini çözer. Dönüş: { dayStart, rest } ya da null.
// rest: gün ifadesi çıkarılmış metin (saat ayrıştırması için).
// opts.bareNumber: tek başına "25" gün sayılsın mı; opts.isBookable(dayStart): bugün hâlâ randevu verilebilir mi
function parseDay(k, nowMs, opts = {}) {
  const today = startOfLocalDay(nowMs);
  const tp = localParts(nowMs);
  const cut = (s, frag) => s.replace(frag, " ").replace(/\s+/g, " ").trim();
  const ret = (dayStart, frag) => ({ dayStart, rest: cut(k, frag) });

  // Gün + ay sayısal: 25.12, 25/12, 25.12.2026
  let m = /(?:^| )(\d{1,2})([./])(\d{1,2})(?:[./](\d{2,4}))?(?= |$)/.exec(k);
  if (m) {
    const d = +m[1], mo = +m[3];
    const looksTime = m[2] === "." && !m[4] && (/^(00|15|30|45)$/.test(m[3]) || /saat $/.test(k.slice(0, m.index + 1)));
    if (!looksTime) {
      let y = m[4] ? +m[4] : tp.year;
      if (y < 100) y += 2000;
      let ds = validDate(y, mo, d) ? dayMs(y, mo, d) : null;
      if (!m[4] && (ds == null || ds < today) && validDate(y + 1, mo, d)) ds = dayMs(y + 1, mo, d);
      if (ds != null) return ret(ds, m[0]);
    }
  }
  // Gün + ay adı: 25 aralık, 3 ocakta
  const re = /(?:^| )(\d{1,2}) ([a-z]+)/g;
  while ((m = re.exec(k))) {
    const mo = monthOf(m[2]);
    if (!mo) continue;
    const d = +m[1];
    const y = tp.year;
    // 29 Şubat: bu yıl geçersizse ya da geçmişse gelecek yıl denenir (artık yıl)
    let ds = validDate(y, mo, d) ? dayMs(y, mo, d) : null;
    if ((ds == null || ds < today) && validDate(y + 1, mo, d)) ds = dayMs(y + 1, mo, d);
    if (ds == null) return null;
    return ret(ds, m[0]);
  }
  // Göreli günler
  if ((m = /(?:^| )(yarindan sonra|obur gun|oburgun|obursu gun|obur gune)/.exec(k))) return ret(today + 2 * DAY_MS, m[0]);
  if ((m = /(?:^| )(bugun|bu gun|bu aksam|bu sabah|bu oglen|bu ogleden sonra)(?= |$|e |de |ku |ki )/.exec(k)) || (m = /(?:^| )bugun\w*/.exec(k))) {
    const keepPeriod = /aksam|sabah|ogle/.test(m[0]) ? m[0].replace(/bu /, "") : "";
    return { dayStart: today, rest: (cut(k, m[0]) + " " + keepPeriod).trim() };
  }
  if ((m = /(?:^| )yarin\w*/.exec(k))) return ret(today + DAY_MS, m[0]);

  // Yılbaşı: 1 Ocak ("yılbaşı gecesi / akşamı": 31 Aralık)
  if ((m = /(?:^| )yilbasi(?:nda|na)?(?: (gecesi|aksami|gunu))?(?= |$)/.exec(k)) && !/yilbasi\w* (sonra|once)/.test(k)) {
    const eve = m[1] === "gecesi" || m[1] === "aksami";
    if (eve) return ret(dayMs(tp.year, 12, 31), m[0]);
    return ret(tp.month === 1 && tp.day === 1 ? today : dayMs(tp.year + 1, 1, 1), m[0]);
  }

  // Haftanın günleri (haftaya salı, bu cuma, pzt)
  const toks = tokensOf(k);
  for (let i = 0; i < toks.length; i++) {
    const wd = weekdayOf(toks[i]);
    if (wd == null) continue;
    const prev = toks.slice(Math.max(0, i - 2), i).join(" ");
    const nextWeek = /(haftaya|gelecek hafta|onumuzdeki hafta|haftaki|haftaya ki|sonraki hafta)$/.test(prev) || /(haftaya|gelecek hafta)/.test(k);
    let ds;
    if (nextWeek) {
      const toMonday = (1 - tp.weekday + 7) % 7 || 7;
      ds = today + (toMonday + ((wd + 6) % 7)) * DAY_MS;
    } else {
      let off = (wd - tp.weekday + 7) % 7;
      if (off === 0 && opts.isBookable && !opts.isBookable(today)) off = 7;
      ds = today + off * DAY_MS;
    }
    const frag = new RegExp(`(?:(?:haftaya|gelecek hafta|onumuzdeki hafta|bu) )?${toks[i]}`);
    return ret(ds, frag);
  }

  // Ayın günü: "ayın 25'i", "25inde", tek başına "25"
  m = /(?:^| )(?:ayin )?(\d{1,2})(i|u|si|su|inde|unde|sinde|sunde|ine|une|sine|sune|nde)(?= |$)/.exec(k);
  if (!m && opts.bareNumber) m = /^(\d{1,2})$/.exec(k);
  if (!m && opts.bareNumber) m = /(?:^| )ayin (\d{1,2})(?= |$)/.exec(k);
  if (m) {
    const d = +m[1];
    let y = tp.year, mo = tp.month;
    if (d < tp.day) { mo++; if (mo > 12) { mo = 1; y++; } }
    if (!validDate(y, mo, d)) return null;
    return ret(dayMs(y, mo, d), m[0]);
  }
  return null;
}

// ---------------------------------------------------------------- Saat ifadeleri
// Dönüş: { h, m } ya da { period } ("sabah" | "ogle" | "ogleden_sonra" | "aksam") ya da null
// opts.bareNumber: metinde tek başına kalan sayı saat sayılsın mı ("yarın 15")
// Yazıyla saat: "dokuz buçuk", "saat üçte", "beşte", "akşam yedi" -> rakam.
// Yalnızca saat bağlamında çevrilir; "bir randevu", "iki kişi", "bir de sakal" saat sayılmaz.
const NUM_WORDS = { "on bir": 11, "on iki": 12, onbir: 11, oniki: 12, bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10 };
const NUM_RE = Object.keys(NUM_WORDS).join("|");
function wordsToDigits(k) {
  const n = (w) => NUM_WORDS[w];
  return k
    .replace(new RegExp(`(^| )(saat|sabah|aksam|oglen|ogle|ogleden sonra|gece) (${NUM_RE})(?=de|da|te|ta|e|a|ye|ya| |$)`, "g"), (_, a, b, w) => `${a}${b} ${n(w)}`)
    .replace(new RegExp(`(^| )(${NUM_RE}) (bucuk|yarim)`, "g"), (_, a, w, b) => `${a}${n(w)} ${b}`)
    .replace(/(^| )(on bir|on iki|onbir|oniki|iki|uc|dort|bes|alti|yedi|sekiz|dokuz)(de|da|te|ta)(?= |$)/g, (_, a, w, s) => `${a}${n(w)}${s}`);
}

function parseTime(k, opts = {}) {
  k = wordsToDigits(k);
  let period = null;
  if (/ogleden sonra|ogle sonrasi|oglen sonra|ikindi/.test(k)) period = "ogleden_sonra";
  else if (/aksam|gece/.test(k)) period = "aksam";
  else if (/sabah/.test(k)) period = "sabah";
  else if (/(^| )(ogle|oglen|ogleyin)( |$)/.test(k)) period = "ogle";

  let h = null, mi = 0, m;
  const SUF = "(?:de|da|te|ta|e|a|ye|ya|den|dan|ten|tan)?";
  if ((m = /(?:^| )(\d{1,2}):(\d{2})(?:\w*)(?= |$)/.exec(k)) || (m = /(?:^| )(\d{1,2})\.(\d{2})(?:\w*)(?= |$)/.exec(k))) {
    h = +m[1]; mi = +m[2];
    if (m[0].includes(".") && +m[2] <= 12 && !/^(00|15|30|45)$/.test(m[2]) && !/saat/.test(k)) h = null; // 25.12 tarih olabilir
  }
  // "18 30 olsun": boşlukla yazılmış saat ("15 30 dk" değil)
  if (h == null && (m = /(?:^| )(\d{1,2}) (00|15|30|45)(?= |$)(?! (?:dk|dakika))/.exec(k)) && +m[1] >= 1 && +m[1] <= 23) { h = +m[1]; mi = +m[2]; }
  if (h == null && (m = new RegExp(`(?:^| )(\\d{1,2})${SUF} ?(bucuk|yarim)`).exec(k))) { h = +m[1]; mi = 30; }
  if (h == null && (m = new RegExp(`(?:^| )saat ?(\\d{1,2})${SUF}(?= |$)`).exec(k))) h = +m[1];
  if (h == null && (m = new RegExp(`(?:^| )(\\d{1,2})${SUF} (gibi|civari|sularinda|dogru|olur|uygun|musait|bos)`).exec(k))) h = +m[1];
  if (h == null && (m = /(?:^| )(\d{1,2})(de|da|te|ta)(?= |$)/.exec(k))) h = +m[1];
  if (h == null && (m = new RegExp(`(?:sabah|ogleden sonra|ogle sonrasi|ogle|oglen|aksam|aksamustu|gece|ikindi) (?:saat )?(\\d{1,2})${SUF}(?= |$)`).exec(k))) h = +m[1];
  if (h == null && opts.bareNumber) {
    const nums = k.match(/(?:^| )(\d{1,2})(?:ye|ya|e|a)?(?= |$)/g); // "yarın 3", "yarın 3e"
    if (nums && nums.length === 1) h = parseInt(nums[0], 10);
  }
  if (h == null) return period ? { period } : null;

  if ((period === "ogleden_sonra" || period === "aksam") && h < 12) h += 12;
  else if (!period && h >= 1 && h <= 7) h += 12; // "saat 3" -> 15:00 (gece 3'e randevu olmaz)
  else if (period === "ogle" && h >= 1 && h <= 5) h += 12;
  if (h === 24) h = 0;
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return { h, m: mi };
}

const PERIOD_RANGES = { sabah: [0, 12], ogle: [11, 14], ogleden_sonra: [12, 18], aksam: [17, 24] };
const PERIOD_LABEL = { sabah: "Sabah", ogle: "Öğle", ogleden_sonra: "Öğleden sonra", aksam: "Akşam" };
function inPeriod(ms, period) {
  const r = PERIOD_RANGES[period];
  if (!r) return true;
  const h = localParts(ms).hour;
  return h >= r[0] && h < r[1];
}

// Hedef saate en yakın n boş saat (kronolojik sırada)
function nearestSlots(slots, targetMs, n = 3) {
  return [...slots].sort((a, b) => Math.abs(a - targetMs) - Math.abs(b - targetMs) || a - b).slice(0, n).sort((a, b) => a - b);
}

// ---------------------------------------------------------------- SSS cevapları
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
function hoursText(hours) {
  const sig = (d) => ((hours && hours[String(d)]) || []).map(([a, b]) => `${a}–${b}`).join(", ");
  const groups = [];
  for (const d of DAY_ORDER) {
    const s = sig(d);
    const last = groups[groups.length - 1];
    if (last && last.sig === s) last.to = d;
    else groups.push({ from: d, to: d, sig: s });
  }
  if (groups.every((g) => !g.sig)) return null;
  return groups
    .map((g) => `${g.from === g.to ? GUNLER[g.from] : `${GUNLER[g.from]}–${GUNLER[g.to]}`}: ${g.sig || "kapalı"}`)
    .join("\n");
}

const httpsUrl = (u) => typeof u === "string" && /^https:\/\/[^\s]+$/i.test(u.trim());
const filled = (v) => typeof v === "string" && v.trim() !== "";

const REVIEW_BUTTON = "⭐ Yorum yaz";
const REVIEW_BODY = "⭐ Bizi Google'da değerlendirir misiniz?\n\nAşağıdaki düğmeye dokunarak birkaç saniyede yıldız verip yorum yazabilirsiniz. Şimdiden teşekkür ederiz 🙏";
const MAPS_BUTTON = "🗺️ Yol tarifi al";
// Yol tarifi düğmesi Google Haritalar'ı doğrudan açmalı. maps.app.goo.gl ve google.com/maps
// bağlantıları uygulamayı açar; share.google, g.page gibi paylaşım bağlantıları ise arama sayfasına
// gider. O durumda (ve hiç bağlantı yokken) adres doluysa resmi Haritalar yol tarifi adresi kurulur.
function opensMapsApp(u) {
  try {
    const x = new URL(u);
    const h = x.hostname.toLowerCase();
    return h === "maps.app.goo.gl" || h === "maps.google.com" || (/(^|\.)google\.(com|com\.tr)$/.test(h) && x.pathname.startsWith("/maps"));
  } catch {
    return false;
  }
}
function mapsUrlOf(b) {
  if (!b) return "";
  const given = httpsUrl(b.maps_url) ? b.maps_url.trim() : "";
  if (given && opensMapsApp(given)) return given;
  if (filled(b.address)) {
    const dest = [b.name, b.address.trim()].filter(Boolean).join(", ");
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
  }
  return given;
}
const addressBody = (b) => (filled(b && b.address) ? `📍 Adresimiz:\n${b.address.trim()}` : `📍 ${(b && b.name) || "İşletmemiz"} haritada:`);
const reviewUrlOf = (b) => (b && httpsUrl(b.review_url) ? b.review_url.trim() : "");

function faqAnswer(kind, business, services) {
  const b = business || {};
  switch (kind) {
    case "price": {
      if (!services || !services.length) return "Fiyat bilgisini işletme yakında paylaşacak 🙏";
      const lines = services.map((s) => `• ${s.name}: ${s.price_text ? s.price_text + ", " : ""}${s.duration_min} dk`);
      return `💈 Hizmetlerimiz ve fiyatlarımız:\n\n${lines.join("\n")}`;
    }
    case "address": {
      const parts = [];
      if (filled(b.address)) parts.push(`📍 Adresimiz:\n${b.address.trim()}`);
      if (httpsUrl(b.maps_url)) parts.push(`🗺️ Harita: ${b.maps_url.trim()}`);
      return parts.length ? parts.join("\n\n") : "Adres bilgisini işletme yakında paylaşacak 🙏";
    }
    case "hours": {
      const t = hoursText(b.hours);
      return t ? `🕐 Çalışma saatlerimiz:\n\n${t}` : "Çalışma saatlerini işletme yakında paylaşacak 🙏";
    }
    case "phone":
      return filled(b.phone_display)
        ? `📞 Telefon: ${b.phone_display.trim()}`
        : "Telefon bilgisini işletme yakında paylaşacak 🙏 Bu WhatsApp hattından bize yazabilirsiniz.";
    case "about":
      return filled(b.about) ? `${b.name ? b.name + "\n\n" : ""}${b.about.trim()}` : `${b.name || "İşletme"} hakkında bilgiyi işletme yakında paylaşacak 🙏`;
    case "review":
      return httpsUrl(b.review_url)
        ? `⭐ Bizi Google'da değerlendirmek için:\n${b.review_url.trim()}\n\nYorumunuz için şimdiden teşekkür ederiz 🙏`
        : "Değerlendirme bağlantısını işletme yakında paylaşacak 🙏";
    default:
      return null;
  }
}

// Tek çağrıda mesajın çözümlenmiş hali
function analyze(text) {
  const norm = normalize(text);
  const k = key(text);
  return { text: String(text ?? ""), norm, key: k, number: bareNumber(k), intents: intents(k) };
}

module.exports = {
  GUNLER,
  normalize,
  fold,
  key,
  editDistance,
  fuzzyEq,
  hasAny,
  withoutUntil,
  intents,
  yesNo,
  bareNumber,
  matchServices,
  matchStaff,
  withoutTokens,
  staffAny,
  parseDay,
  parseTime,
  inPeriod,
  PERIOD_LABEL,
  nearestSlots,
  hoursText,
  faqAnswer,
  reviewUrlOf,
  mapsUrlOf,
  addressBody,
  MAPS_BUTTON,
  REVIEW_BODY,
  REVIEW_BUTTON,
  httpsUrl,
  analyze,
};
