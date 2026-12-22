// Kurulum rehberi (Takvi): 6 adımlı spot ışıklı tur, "Kurulum %X" kontrol listesi ve adım kutlamaları.
// Adımların bitip bitmediği gerçek veriden çıkarılır; saklanan yalnızca panel kullanıcısının tur durumu
// (hangi adımda, geçti mi, bitirdi mi) ve hangi adımların kutlandığı. Veritabanı değişiklikleri yalnızca
// eklemelidir: yeni tablo ve businesses tablosuna boş başlayan bir sütun.
const bizinfo = require("./bizinfo");
const staffMod = require("./staff");
const notify = require("./notify");
const kurulum = require("./kurulum");

const STATUSES = ["yeni", "devam", "gecildi", "bitti"];

function migrate(db) {
  kurulum.migrate(db);
  notify.migrate(db);
  db.exec(`CREATE TABLE IF NOT EXISTS takvi_rehber (
    user_id INTEGER PRIMARY KEY,
    business_id INTEGER NOT NULL,
    step INTEGER NOT NULL DEFAULT 0,          -- 0..5, turda kalınan adım
    status TEXT NOT NULL DEFAULT 'yeni',      -- yeni | devam | gecildi | bitti
    celebrated TEXT NOT NULL DEFAULT '[]',    -- kutlaması gösterilmiş adımlar (JSON dizi)
    updated_ms INTEGER NOT NULL
  )`);
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  if (!have.has("rehber_test_ms")) db.exec("ALTER TABLE businesses ADD COLUMN rehber_test_ms INTEGER"); // kendine test bildirimi gönderildi
}

// Tur adımları. target: sayfada aranan öğeler (ilk bulunan gösterilir); bulunamazsa balon ortada çıkar
// ve "Sayfaya git" bağlantısı href'e götürür. Sekmeler her sayfada olduğu için tur sayfa değiştirmeden ilerler.
const STEPS = [
  { key: "hizmetler", title: "Hizmetlerinizi ekleyin", text: "Bot müşterilere bu listeyi, süreleri ve fiyatları gösterir. Buradan hizmet ekleyip düzenleyebilirsiniz.", href: "/panel/hizmetler", target: ['[data-takvi="hizmet-ekle"]', 'nav.tabs a[href="/panel/hizmetler"]'] },
  { key: "saatler", title: "Çalışma saatlerinizi seçin", text: "Açık olduğunuz gün ve saatleri girin; bot yalnızca bu saatlere randevu verir.", href: "/panel/saatler", target: ['nav.tabs a[href="/panel/saatler"]'] },
  { key: "personel", title: "Personel ekleyin (isteğe bağlı)", text: "Ekibiniz varsa her kişiyi ekleyin; bot randevuyu o saatte boş olan kişiye verir. Tek başınıza çalışıyorsanız geçebilirsiniz.", href: "/panel/personel", target: ['[data-takvi="personel-ekle"]', 'nav.tabs a[href="/panel/personel"]'] },
  { key: "bilgiler", title: "İşletme bilgileri ve Google yorum linki", text: "Adresinizi ve Google yorum bağlantınızı ekleyin; müşteri sorunca bot gönderir, randevudan sonra yorum ister.", href: "/panel/bilgiler", target: ['nav.tabs a[href="/panel/bilgiler"]'] },
  { key: "whatsapp", title: "WhatsApp numaranızı bağlayın", text: "Bildirimler sayfasına kendi WhatsApp numaranızı yazın; yeni randevu ve iptallerde size haber verelim.", href: "/panel/bildirimler", target: ['#notify_phone', 'nav.tabs a[href="/panel/bildirimler"]'] },
  { key: "test", title: "Kendinize test mesajı gönderin", text: "Test bildirimi gönderin ve telefonunuza gelip gelmediğine bakın.", href: "/panel/bildirimler", target: ['[data-takvi="test"]', 'nav.tabs a[href="/panel/bildirimler"]'] },
];

const REQUIRED = ["hizmetler", "saatler", "bilgiler", "whatsapp", "test"]; // personel yüzdeye katılmaz

const CHEERS = {
  hizmetler: "Harika! İlk hizmetiniz hazır.",
  saatler: "Süper! Çalışma saatleriniz kaydedildi.",
  personel: "Güzel! Ekibiniz eklendi.",
  bilgiler: "Harika! Adresiniz ve yorum bağlantınız hazır.",
  whatsapp: "Tamam! Yeni randevularda size WhatsApp'tan haber vereceğiz.",
  test: "Test tamam! Bildirimler telefonunuza gelecek.",
};
const FINAL = "Kurulum tamam! Artık müşterileriniz WhatsApp'tan randevu alabilir.";
const GREETING = "Merhaba! Ben Takvi, kurulumda sana yardım edeceğim.";

// business: pdb.getBusiness çıktısı (hours çözülmüş)
function checklist(db, business) {
  const st = kurulum.status(db, business);
  const info = bizinfo.getInfo(db, business.id);
  const done = {
    hizmetler: st.done.hizmetler,
    saatler: st.done.saatler,
    personel: staffMod.listStaff(db, business.id).length > 0,
    bilgiler: info.address.trim() !== "" && info.review_url.trim() !== "",
    whatsapp: !!notify.getSettings(db, business.id).notify_phone,
    test: business.kurulum_dene_ms != null || business.rehber_test_ms != null,
  };
  const items = STEPS.map((s, i) => ({ key: s.key, title: s.title, href: s.href, step: i, optional: !REQUIRED.includes(s.key), done: done[s.key] }));
  const doneCount = REQUIRED.filter((k) => done[k]).length;
  return { items, done, percent: Math.round((doneCount / REQUIRED.length) * 100), complete: doneCount === REQUIRED.length };
}

function getState(db, userId) {
  const row = db.prepare("SELECT * FROM takvi_rehber WHERE user_id = ?").get(userId);
  if (!row) return null;
  let celebrated = [];
  try {
    const v = JSON.parse(row.celebrated);
    if (Array.isArray(v)) celebrated = v.filter((k) => typeof k === "string");
  } catch {}
  return { ...row, celebrated };
}

// İlk kez: o ana kadar bitmiş adımlar kutlanmış sayılır (eski işletmelere toplu kutlama çıkmaz)
function ensure(db, userId, businessId, cl, nowMs) {
  const cur = getState(db, userId);
  if (cur) return cur;
  const celebrated = STEPS.map((s) => s.key).filter((k) => cl.done[k]);
  if (cl.complete) celebrated.push("tamam");
  db.prepare("INSERT OR IGNORE INTO takvi_rehber (user_id, business_id, step, status, celebrated, updated_ms) VALUES (?, ?, 0, 'yeni', ?, ?)").run(userId, businessId, JSON.stringify(celebrated), nowMs);
  return getState(db, userId);
}

function save(db, userId, businessId, { step, status }, nowMs) {
  if (!STATUSES.includes(status)) throw new Error("geçersiz rehber durumu");
  const s = Math.max(0, Math.min(STEPS.length - 1, Number(step) || 0));
  db.prepare(
    `INSERT INTO takvi_rehber (user_id, business_id, step, status, celebrated, updated_ms) VALUES (?, ?, ?, ?, '[]', ?)
     ON CONFLICT (user_id) DO UPDATE SET step = excluded.step, status = excluded.status, updated_ms = excluded.updated_ms`
  ).run(userId, businessId, s, status, nowMs);
}

// Formdan/fetch'ten gelen işlem. Dönüş: { step, status } ya da null (geçersiz)
const ACTIONS = { ilerle: "devam", geri: "devam", gec: "gecildi", bitir: "bitti", sifirla: "yeni" };
function applyAction(db, userId, businessId, islem, adim, nowMs) {
  if (!Object.hasOwn(ACTIONS, String(islem))) return null;
  const n = /^\d{1,2}$/.test(String(adim ?? "")) ? Number(adim) : 0;
  if (n > STEPS.length - 1) return null;
  const next = { step: islem === "sifirla" ? 0 : n, status: ACTIONS[islem] };
  save(db, userId, businessId, next, nowMs);
  return next;
}

// Sayfa açılışında: yeni biten adım varsa bir kez kutla. Dönüş: { text, pose } ya da null
function celebrate(db, userId, cl) {
  const st = getState(db, userId);
  if (!st) return null;
  const fresh = STEPS.map((s) => s.key).filter((k) => cl.done[k] && !st.celebrated.includes(k));
  const finalDue = cl.complete && !st.celebrated.includes("tamam");
  if (!fresh.length && !finalDue) return null;
  const celebrated = [...st.celebrated, ...fresh, ...(finalDue ? ["tamam"] : [])];
  db.prepare("UPDATE takvi_rehber SET celebrated = ? WHERE user_id = ?").run(JSON.stringify(celebrated), userId);
  if (finalDue) return { text: FINAL, pose: "celebrate", final: true };
  return { text: CHEERS[fresh[0]], pose: "thumbs-up" };
}

const markTest = (db, businessId, nowMs) => db.prepare("UPDATE businesses SET rehber_test_ms = ? WHERE id = ? AND rehber_test_ms IS NULL").run(nowMs, businessId);

// Sayfaya gömülen tur yapılandırması (rehber.js okur)
function config({ state, cl, autoStart }) {
  const firstOpen = cl.items.find((i) => !i.done && !i.optional);
  return {
    auto: !!autoStart,
    step: state && state.status === "devam" ? state.step : firstOpen ? firstOpen.step : 0,
    greeting: GREETING,
    steps: STEPS.map((s, i) => ({ title: s.title, text: s.text, href: s.href, target: s.target, done: cl.items[i].done })),
    labels: { next: "İleri", back: "Geri", skip: "Şimdilik geç", finish: "Bitir", go: "Sayfaya git", close: "Kapat" },
    final: FINAL,
  };
}

// Kendiliğinden açılma: tur hiç başlamadıysa (ya da sıfırlandıysa), kurulum bitmemişse ve sihirbaz açık değilse
const shouldAutoStart = ({ state, cl, wizardOpen }) => !wizardOpen && !cl.complete && (!state || state.status === "yeni");

// "Takvi'ye sor" kutusundaki sayfa ipuçları (yapay zeka yok, sabit metin)
const TIPS = {
  randevular: ["Takvimde boş bir saate dokunarak telefonla aldığınız randevuyu ekleyebilirsiniz.", "Liste görünümüne geçip bugünün ve haftanın randevularını görebilirsiniz."],
  yeni: ["Çalışma saatleri dışında bir randevu eklemek için alttaki kutuyu işaretleyin.", "Telefon yazarsanız müşteriye hatırlatma gider."],
  hizmetler: ["Bekleme süresi olan hizmetlerde (ör. boya) bekleme sırasında başka bir randevu alınabilir.", "Pasif yaptığınız hizmet botta görünmez, eski randevular korunur."],
  personel: ["Tek başınıza çalışıyorsanız personel eklemeniz gerekmez.", "Personelin izin günlerini düzenle ekranından girebilirsiniz."],
  saatler: ["Öğle arası vermek için günün ikinci aralığını kullanın (ör. 09:00–12:00 ve 13:00–19:00).", "Gece yarısına kadar açıksanız kapanışa 00:00 yazın."],
  bildirimler: ["Bildirimlerin gelmesi için bu numaradan işletme numaranıza günde bir kez yazmanız gerekebilir.", "Test bildirimi ile numaranızı hemen deneyebilirsiniz."],
  bilgiler: ["Google yorum bağlantısını Google İşletme Profilinizdeki \"Yorum iste\" düğmesinden kopyalayabilirsiniz."],
  ayarlar: ["Saat aralığını 15 dakika yaparsanız daha çok boş saat önerilir.", "Aynı anda birden fazla müşteri alabiliyorsanız (ör. 2 koltuk) buradan artırın."],
  abonelik: ["İptal etseniz de dönem sonuna kadar paneliniz ve botunuz çalışmaya devam eder."],
};
const tipsFor = (active) => TIPS[active] || ["Bir adımda takılırsanız rehberi baştan başlatabilirsiniz."];

module.exports = { migrate, STEPS, REQUIRED, CHEERS, FINAL, GREETING, checklist, getState, ensure, save, applyAction, celebrate, markTest, config, shouldAutoStart, tipsFor };
