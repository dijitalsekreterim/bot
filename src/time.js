// Zaman yardımcıları. Türkiye 2016'dan beri yaz/kış saati uygulamıyor: sabit UTC+3.
const OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const GUNLER = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const GUN_KISA = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
const AYLAR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

// UTC milisaniyeyi İstanbul yerel saat parçalarına çevirir
function localParts(ms) {
  const d = new Date(ms + OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

// İstanbul yerel tarih + "HH:MM" -> UTC milisaniye
function localToMs(year, month, day, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return Date.UTC(year, month - 1, day, h, m) - OFFSET_MS;
}

// Verilen andan itibaren İstanbul'da o günün 00:00'ı (UTC ms)
function startOfLocalDay(ms) {
  const p = localParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day) - OFFSET_MS;
}

const pad = (n) => String(n).padStart(2, "0");
const fmtTime = (ms) => { const p = localParts(ms); return `${pad(p.hour)}:${pad(p.minute)}`; };
const fmtDate = (ms) => { const p = localParts(ms); return `${p.day} ${AYLAR[p.month - 1]} ${GUNLER[p.weekday]}`; };
const fmtDateShort = (ms) => { const p = localParts(ms); return `${p.day} ${AYLAR[p.month - 1].slice(0, 3)} ${GUN_KISA[p.weekday]}`; };

module.exports = { OFFSET_MS, DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate, fmtDateShort };
