// Kurulum sihirbazı durumu: yeni kayıt olan işletmenin "botum hazır" noktasına gelişi.
// Adımların tamamlanması gerçek veriden çıkarılır (adres dolu, saatler geçerli, en az 1 aktif hizmet).
// Saklanan yalnızca veriden çıkarılamayanlar: yeni kayıt işareti, şablondan gelen saat/hizmetin
// gözden geçirildiği an, 4. adımın görüldüğü an ve kurulumun bittiği an.
// Veritabanı değişiklikleri yalnızca eklemelidir (eksik sütun eklenir).
const bizinfo = require("./bizinfo");
const staffMod = require("./staff");
const notify = require("./notify");

const COLUMNS = [
  ["kurulum_gerekli", "INTEGER NOT NULL DEFAULT 0"], // 1: sihirbaz bu kayıtla açıldı (eski işletmeler 0)
  ["kurulum_saat_ms", "INTEGER"], // şablondaki saatler sahibi tarafından onaylandı
  ["kurulum_hizmet_ms", "INTEGER"], // şablondaki hizmetler sahibi tarafından onaylandı
  ["kurulum_dene_ms", "INTEGER"], // "Botunuzu deneyin" adımı ilk kez görüldü
  ["kurulum_bitti_ms", "INTEGER"], // "Kurulumu bitir" (ya da yönetici "tamamlandı say")
  ["wa_phone", "TEXT"], // botun WhatsApp numarası (90XXXXXXXXXX), wa.me bağlantısı için; yönetici girer
];

function migrate(db) {
  bizinfo.migrate(db);
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  for (const [name, def] of COLUMNS) if (!have.has(name)) db.exec(`ALTER TABLE businesses ADD COLUMN ${name} ${def}`);
}

const STEPS = [
  { key: "adres", title: "Adresiniz" },
  { key: "saatler", title: "Çalışma saatleri" },
  { key: "hizmetler", title: "Hizmetler ve fiyatlar" },
  { key: "dene", title: "Botunuzu deneyin" },
];
const STEP_KEYS = STEPS.map((s) => s.key);

const HHMM_24 = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
// Kayıtlı saatler geçerli mi ve en az bir gün açık mı
function hoursValid(hours) {
  let open = 0;
  for (let d = 0; d < 7; d++) {
    const r = hours && hours[String(d)];
    if (r == null) continue;
    if (!Array.isArray(r) || r.length > 2) return false;
    let prevEnd = "";
    for (const range of r) {
      if (!Array.isArray(range) || !HHMM_24.test(range[0]) || !HHMM_24.test(range[1]) || range[0] === "24:00") return false;
      if (range[0] >= range[1] || range[0] < prevEnd) return false;
      prevEnd = range[1];
    }
    if (r.length) open++;
  }
  return open > 0;
}
const openDays = (hours) => [0, 1, 2, 3, 4, 5, 6].filter((d) => Array.isArray(hours && hours[String(d)]) && hours[String(d)].length > 0).length;

const activeServiceCount = (db, businessId) =>
  db.prepare("SELECT COUNT(*) AS n FROM services WHERE business_id = ? AND active = 1").get(businessId).n;

// business: pdb.getBusiness çıktısı (hours çözülmüş). Dönüş: adımlar, yüzde, sıradaki adım.
function status(db, business) {
  const required = business.kurulum_gerekli === 1;
  const info = bizinfo.getInfo(db, business.id);
  const services = activeServiceCount(db, business.id);
  const done = {
    adres: info.address.trim() !== "",
    saatler: hoursValid(business.hours) && (!required || business.kurulum_saat_ms != null),
    hizmetler: services > 0 && (!required || business.kurulum_hizmet_ms != null),
  };
  // Eski işletmeler: adres + saat + en az 1 hizmet varsa tamam sayılır
  const complete = business.kurulum_bitti_ms != null || (!required && done.adres && done.saatler && done.hizmetler);
  done.dene = complete;
  const doneCount = 1 + STEP_KEYS.filter((k) => done[k]).length; // "Hesabınız açıldı" baştan tamam
  const next = STEP_KEYS.find((k) => !done[k]) || null;
  return {
    required,
    complete,
    done,
    next,
    readyToFinish: done.adres && done.saatler && done.hizmetler,
    doneCount,
    total: STEP_KEYS.length + 1,
    percent: Math.round((doneCount / (STEP_KEYS.length + 1)) * 100),
    summary: { services, openDays: openDays(business.hours), address: done.adres },
  };
}

// Sihirbaza zorla yönlendirme ve kalıcı banner yalnızca yeni kayıtlarda, kurulum bitene kadar
const needsWizard = (db, business) => business.kurulum_gerekli === 1 && !status(db, business).complete;

// Bitiş ekranındaki isteğe bağlı liste: veri varsa kendiliğinden ✅
function checklist(db, businessId) {
  const info = bizinfo.getInfo(db, businessId);
  return [
    { key: "personel", label: "Personel ekle", hint: "Tek başınıza çalışıyorsanız gerekmez.", href: "/panel/personel", done: staffMod.listStaff(db, businessId).length > 0 },
    { key: "bildirim", label: "Bildirimleri aç", hint: "Yeni randevuda WhatsApp'tan haber alın.", href: "/panel/bildirimler", done: !!notify.getSettings(db, businessId).notify_phone },
    { key: "google", label: "Google yorum ve harita bağlantınızı ekleyin", hint: "Müşterileriniz yorum bıraksın, yolu kolay bulsun.", href: "/panel/bilgiler", done: !!(info.review_url && info.maps_url) },
  ];
}

const stamp = (db, businessId, column, nowMs, { onlyIfEmpty = true } = {}) => {
  if (!COLUMNS.some(([c]) => c === column)) throw new Error("bilinmeyen kurulum sütunu");
  return db.prepare(`UPDATE businesses SET ${column} = ? WHERE id = ?${onlyIfEmpty ? ` AND ${column} IS NULL` : ""}`).run(nowMs, businessId).changes > 0;
};
const markRequired = (db, businessId) => db.prepare("UPDATE businesses SET kurulum_gerekli = 1 WHERE id = ?").run(businessId);
const setWaPhone = (db, businessId, phone) => db.prepare("UPDATE businesses SET wa_phone = ? WHERE id = ?").run(phone || null, businessId);

module.exports = { migrate, STEPS, STEP_KEYS, hoursValid, openDays, status, needsWizard, checklist, stamp, markRequired, setWaPhone };
