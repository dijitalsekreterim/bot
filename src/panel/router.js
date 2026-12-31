// İşletme sahibi paneli: /panel altındaki tüm istekler buradan geçer.
// Ek paket yok: node:http istek/yanıt nesneleri, node:sqlite ve node:crypto.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const db_ = require("../db");
const pdb = require("./db");
const auth = require("./auth");
const views = require("./views");
const notifyPage = require("./notify-page");
const bizinfo = require("../bizinfo");
const notify = require("../notify");
const yon = require("../yonetim");
const yv = require("./yonetim-views");
const { createYonetim, FLASH: YON_FLASH } = require("./yonetim");
const calendar = require("./calendar");
const flows = require("../flows");
const { freeSlotsForDay, staffCandidatesAt } = require("../slots");
const staffMod = require("../staff");
const kapali = require("../kapali");
const staffPage = require("./staff-page");
const kurulum = require("../kurulum");
const kurulumPage = require("./kurulum-page");
const abonelik = require("../abonelik");
const odeme = require("../odeme");
const rehber = require("../rehber");
const takvi = require("../takvi");
const { createHizliPage } = require("./hizli-page");
const katilim = require("../katilim");
const sorularPage = require("./sorular-page");
const raporPage = require("./rapor-page");
const guzellikPage = require("./guzellik-page");
const googlePage = require("./google-page");
const pwa = require("./pwa");
const personelGiris = require("./personel-giris");
const beklemePage = require("./bekleme-page");
const paytr = require("../paytr");
const { createOdemePage } = require("./odeme-page");
const odemeAdmin = require("./odeme-admin");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate } = require("../time");
const { HHMM, clean, intIn, validateService, hoursToForm, parseHoursForm } = require("./forms");

const DEFAULT_BASE_URL = "https://api.dijitalsekreterim.com.tr";
const SESSION_MS = 30 * DAY_MS;
const HOUR_MS = 60 * 60 * 1000;
const MAX_BODY = 64 * 1024;
const SESSION_COOKIE = "ds_panel";
const PRE_COOKIE = "ds_panel_pre"; // giriş formu için CSRF (oturum açılmadan önce)
const KURULUM_HIDE_COOKIE = "ds_kurulum_gizle"; // kurulum hatırlatması bu tarayıcı oturumunda kapatıldı
const SAFE_RETURN = /^\/panel(\/[a-z0-9-]+){0,4}$/;

// Panelden sunulan durağan dosyalar (Takvi stili ve rehber betiği); CSP gereği betik ayrı dosyada
const STATIC = {
  "/panel/static/takvi.css": { type: "text/css; charset=utf-8", body: takvi.CSS },
  "/panel/static/rehber.js": { type: "text/javascript; charset=utf-8", body: fs.readFileSync(path.join(__dirname, "static", "rehber.js"), "utf8") },
  "/panel/static/odeme.js": { type: "text/javascript; charset=utf-8", body: require("./odeme-page").STATIC_JS }, // PayTR iframe ve sonuç bekleme
};

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

const FLASH = {
  kurulum: "Hesabınız oluşturuldu. Hoş geldiniz!",
  iptal: "Randevu iptal edildi.",
  iptal_bildirildi: "Randevu iptal edildi ve müşteriye WhatsApp ile bildirildi.",
  iptal_bildirilemedi:
    "Randevu iptal edildi ancak WhatsApp bildirimi gönderilemedi (müşteri son 24 saatte yazmamış olabilir). Müşteriyi arayarak haber verebilirsiniz.",
  iptal_yok: "Bu randevu bulunamadı ya da artık iptal edilemiyor.",
  iptal_gecmis: "Başlama saati geçmiş randevular iptal edilemez.",
  eklendi: "Randevu eklendi.",
  katilim: "Kaydedildi.",
  kart: "Müşteri kartı kaydedildi.",
  link: "Randevu bağlantınız güncellendi.",
  odeme: "Ödeme kasaya kaydedildi.",
  odeme_hata: "Tutar ya da ödeme yöntemi geçersiz. Örn. 400 ya da 450,50 yazın ve bir yöntem seçin.",
  odeme_yok: "Bu randevuya ödeme girilemez (henüz başlamamış ya da iptal edilmiş).",
  prim: "Prim yüzdeleri kaydedildi.",
  soru_cevaplandi: "Cevap eklendi. Bot bu soruyu artık biliyor.",
  soru_silindi: "Soru silindi.",
  katilim_yok: "Bu randevu işaretlenemedi (henüz başlamamış ya da iptal edilmiş olabilir).",
  simdi_geldi: "Randevusuz gelen müşteri takvime şu andan başlayarak eklendi.",
  hizmet_eklendi: "Hizmet eklendi.",
  hizmet_guncellendi: "Hizmet güncellendi.",
  hizmet_durum: "Hizmet durumu güncellendi.",
  saatler: "Çalışma saatleri kaydedildi.",
  kapali_eklendi: "Kapalı gün eklendi. Bot o gün için randevu vermeyecek.",
  kapali_randevulu: "Kapalı gün eklendi ama o gün için alınmış randevular var. Randevular silinmedi; takvimden kontrol edip müşterilerinize haber verin.",
  kapali_silindi: "Kapalı gün kaldırıldı. O gün yeniden randevu alınabilir.",
  ayarlar: "Ayarlar kaydedildi.",
  yapay_zeka: "Yapay zekâ ayarı kaydedildi.",
  sifre: "Şifreniz değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.",
};

Object.assign(FLASH, YON_FLASH, staffPage.FLASH, guzellikPage.FLASH, googlePage.FLASH);
const FLASH_WARN = new Set(["kapali_randevulu", "google_hata", "g_hata", "odeme_hata", "odeme_yok", "katilim_yok", "iptal_bildirilemedi", "iptal_yok", "iptal_gecmis", "personel_pasif_randevulu"]);
const LOGIN_NOTICE = { cikis: "Çıkış yaptınız.", sifirlandi: "Şifreniz değiştirildi. Yeni şifrenizle giriş yapın." };

// ---- Doğrulama yardımcıları
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}
const isoDate = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
};
const validEmail = (e) => e.length <= 120 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e);

// Türkiye numaraları: 05xx..., 5xx..., +90..., 0090... -> 905xx... ; diğerleri ülke koduyla 10-15 hane
function normalizePhone(input) {
  let d = String(input || "").replace(/[\s()\-.]/g, "");
  if (!d) return { phone: null };
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  if (!/^\d+$/.test(d)) return { error: "Telefon numarası sadece rakamlardan oluşmalı." };
  if (d.length === 11 && d.startsWith("0")) d = "9" + d;
  else if (d.length === 10 && d.startsWith("5")) d = "90" + d;
  // Ülke kodu 0 ile başlamaz (ör. eksik haneli "0532..." ya da "+0...")
  if (d.length < 10 || d.length > 15 || d.startsWith("0")) return { error: "Telefon numarası geçersiz. Örnek: 0532 123 45 67" };
  return { phone: d };
}

function withinHours(business, startMs, endMs) {
  const p = localParts(startMs);
  const ranges = kapali.ranges(business, startOfLocalDay(startMs));
  return ranges.some(([open, close]) => {
    const o = localToMs(p.year, p.month, p.day, open);
    const c = localToMs(p.year, p.month, p.day, close);
    return startMs >= o && endMs <= c;
  });
}

// Bildirim hedefi: bilinen telefon, yoksa WhatsApp kimliği; elle eklenmiş telefonsuz kayıtlarda yok
function notifyTarget(appt) {
  if (appt.known_phone) return appt.known_phone;
  if (String(appt.customer_phone).startsWith("elle:")) return null;
  return appt.customer_phone;
}

function normalizeBase(v) {
  return (String(v || "").trim() || DEFAULT_BASE_URL).replace(/\/+$/, "").replace(/\/panel$/, "");
}

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

function readForm(req) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] || 0) > MAX_BODY) return reject(new HttpError(413, "İstek çok büyük."));
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > MAX_BODY) { done = true; reject(new HttpError(413, "İstek çok büyük.")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      const type = String(req.headers["content-type"] || "");
      const out = Object.create(null);
      if (type.startsWith("application/x-www-form-urlencoded")) {
        for (const [k, v] of new URLSearchParams(Buffer.concat(chunks).toString("utf8"))) if (!(k in out)) out[k] = v;
      }
      resolve(out);
    });
    req.on("error", (e) => { if (!done) { done = true; reject(e); } });
  });
}

function createPanel(db, opts = {}) {
  const now = opts.now || Date.now;
  const log = opts.log || (() => {});
  const sendText = opts.sendText || null; // (phoneNumberId, to, body) => Promise<boolean>
  const base = normalizeBase(opts.baseUrl !== undefined ? opts.baseUrl : process.env.PANEL_BASE_URL);
  const secure = !base.startsWith("http://"); // yerel denemede (http://localhost) Secure bayrağı konmaz

  pdb.migrate(db);
  notify.migrate(db);
  bizinfo.migrate(db);
  yon.migrate(db); // roller, işletme durumu/paketi, davet ve şifre bağlantıları
  personelGiris.migrate(db); // personel hesapları (kendi takvimi) ve "Ana ekrana ekle" ipucu
  flows.migrate(db); // WhatsApp formu (Flow) alanları
  kurulum.migrate(db); // kurulum sihirbazı alanları
  const hizliPage = createHizliPage({ db, log, normalizePhone });
  rehber.migrate(db); // Takvi kurulum rehberi: kullanıcı başına tur durumu
  const setupToken = pdb.issueSetupToken(db, now());
  // Kurulum bağlantısı kayda yazılmaz (anahtar içerir): yalnızca oluşturulduğu yazılır, bağlantı veritabanı
  // klasöründe 600 izinli bir dosyaya konur (Coolify → Terminal: cat /app/data/panel-kurulum-baglantisi.txt).
  if (setupToken) {
    let where = "";
    if (opts.setupLinkDir) {
      try {
        const file = path.join(opts.setupLinkDir, "panel-kurulum-baglantisi.txt");
        fs.mkdirSync(opts.setupLinkDir, { recursive: true });
        fs.writeFileSync(file, `${base}/panel/kurulum?t=${setupToken}\n`, { mode: 0o600 });
        fs.chmodSync(file, 0o600);
        where = ` Bağlantı ${file} dosyasında (tek kullanımlık, 24 saat geçerli).`;
      } catch (e) {
        where = " Bağlantı dosyaya yazılamadı: " + e.message;
      }
    }
    log(`Panel kurulum bağlantısı oluşturuldu.${where}`);
  }

  // Giriş sınırı: hatalı denemeler e-posta+IP çiftine göre sayılır (15 dakikada 5), böylece saldırgan
  // kendi adresinden sahibini kilitleyemez. E-posta başına daha yüksek bir üst sınır (30) dağıtık
  // denemeleri, IP başına sınır (20) çok sayıda e-postanın denenmesini durdurur.
  const emailIpLimiter = auth.createLimiter({ max: 5, windowMs: 15 * 60 * 1000 });
  const emailLimiter = auth.createLimiter({ max: 30, windowMs: 15 * 60 * 1000 });
  const ipLimiter = auth.createLimiter({ max: 20, windowMs: 15 * 60 * 1000 });
  const pwChangeLimiter = auth.createLimiter({ max: 5, windowMs: 15 * 60 * 1000 }); // şifre değiştirmede mevcut şifre

  const sessionCookie = (id) => auth.cookie(SESSION_COOKIE, id, { maxAgeSec: SESSION_MS / 1000, secure });
  const clearCookie = (name) => auth.cookie(name, "", { maxAgeSec: 0, secure });
  // WhatsApp formu (Flows): public key, Graph API token'ı ve uç nokta adresi (yalnızca yönetim düğmeleri kullanır)
  const flowsCfg = { ...(opts.flows || {}), endpointUri: `${base}/flows` };
  // Abonelik ödemesi (PayTR iFrame). PAYTR_MERCHANT_ID / KEY / SALT yoksa tamamen kapalı.
  const odemePage = createOdemePage({ db, cfg: opts.paytr !== undefined ? opts.paytr : paytr.config(), fetch: opts.fetch || globalThis.fetch, base, log, now, normalizePhone });
  const ext = createYonetim(db, { base, secure, preCookie: PRE_COOKIE, sessionMs: SESSION_MS, sessionCookie, loadSession: (c, t, r) => loadSession(c, t, r), normalizePhone, log, flows: flowsCfg, dbPath: opts.dbPath });

  async function handle(req, res) {
    const setCookies = [];
    const send = (status, body, headers = {}) => {
      if (res.headersSent) return;
      const h = { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", ...headers };
      if (setCookies.length) h["Set-Cookie"] = setCookies;
      res.writeHead(status, h);
      res.end(body);
    };
    const redirect = (location) => send(303, "", { Location: location });

    try {
      await route(req, { send, redirect, setCookies });
    } catch (e) {
      if (e instanceof HttpError) {
        send(e.status, views.messagePage("Hata", e.message), e.status === 413 ? { Connection: "close" } : {});
        if (e.status === 413) req.resume();
        return;
      }
      log("Panel hatası:", e.stack || e.message);
      send(500, views.messagePage("Hata", "Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin."));
    }
  }

  async function route(req, r) {
    const url = requestUrl(req.url);
    if (!url) return r.send(400, views.messagePage("Hata", "Geçersiz adres."));
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method === "HEAD" ? "GET" : req.method;
    if (method !== "GET" && method !== "POST") return r.send(405, views.messagePage("Hata", "Bu işlem desteklenmiyor."), { Allow: "GET, POST" });
    const cookies = auth.parseCookies(req.headers.cookie);
    const body = method === "POST" ? await readForm(req) : Object.create(null);
    const t = now();

    // ---- Oturum gerektirmeyen sayfalar
    // İlk yönetici kurulumu (?t= bağlantısı) ile işletme kurulum sihirbazı aynı adresi paylaşır:
    // bağlantı varsa ya da henüz hiç kullanıcı yoksa eski kurulum, değilse oturumlu sihirbaz.
    if (path === "/panel/kurulum" && (pdb.countUsers(db) === 0 || url.searchParams.has("t") || (method === "POST" && body.t !== undefined))) {
      return setup(req, r, { url, method, body, t });
    }
    if (path === "/panel/giris") return login(req, r, { url, method, body, cookies, t });
    // Ana ekrana ekle: manifest, hizmet çalışanı, çevrimdışı sayfa, simgeler (oturum gerektirmez, kişisel veri yok)
    const pw = method === "GET" ? pwa.serve(path) : null;
    if (pw) return r.send(200, pw.body, { "Content-Type": pw.type, ...pw.headers });
    if (path.startsWith("/panel/static/") && method === "GET") {
      const file = STATIC[path];
      if (!file) return r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı."));
      return r.send(200, file.body, { "Content-Type": file.type, "Cache-Control": "public, max-age=3600" });
    }
    if (await ext.publicRoute(req, r, { path, url, method, body, cookies, t })) return;

    // ---- Oturum kontrolü
    const session = loadSession(cookies, t, r);
    if (!session) return r.redirect("/panel/giris");
    if (method === "POST" && !auth.safeEqual(body.csrf, session.csrf)) {
      return r.send(403, views.messagePage("Güvenlik kontrolü", "Oturum doğrulaması başarısız. Sayfayı yenileyip tekrar deneyin.", { href: "/panel/randevular", label: "Panele dön" }));
    }
    const business = pdb.getBusiness(db, session.business_id);
    if (!business) return r.send(500, views.messagePage("Hata", "Bu hesaba bağlı işletme bulunamadı."));
    const m = url.searchParams.get("m");
    const ctx = { business, csrf: session.csrf, flash: m && Object.hasOwn(FLASH, m) ? { type: FLASH_WARN.has(m) ? "err" : "ok", text: FLASH[m] } : null };
    const bid = business.id;
    let mm;
    // Roller ve deneme/askı durumu
    const role = yon.getRole(db, session.user_id);
    const access = yon.businessAccess(business, t);
    ctx.banner = role === "personel" ? yv.banner(access) : odemePage.banner(access, business, t); // personel ödeme sayfasını göremez
    ctx.userId = session.user_id;
    // Personel girişi: yalnızca kendi takvimi, kendi randevusunu ekleme ve Geldi / Gelmedi
    if (role === "personel") {
      const self = personelGiris.staffOf(db, session.user_id, bid);
      if (!self) return r.send(403, views.messagePage("Erişim kapalı", "Personel kaydınız pasif ya da kaldırılmış. Lütfen işletme sahibiyle görüşün."));
      if (!access.ok && path !== "/panel/cikis") return r.send(403, views.messagePage("Panel kapalı", "İşletmenin paneli şu an kapalı. Lütfen işletme sahibiyle görüşün."));
      if (!personelGiris.allowed(path, method)) return r.send(403, views.messagePage("Yetki yok", "Bu sayfa yalnızca işletme sahibine açık.", { href: "/panel/randevular", label: "Takvimime dön" }));
      const ap = /^\/panel\/randevular\/(\d{1,12})(\/|$)/.exec(path);
      if (ap) {
        const own = pdb.getAppointment(db, bid, Number(ap[1]));
        if (!own || own.staff_id !== self.id) return r.send(404, views.messagePage("Bulunamadı", "Bu randevu bulunamadı.", { href: "/panel/randevular", label: "Takvimime dön" }));
      }
      ctx.staffSelf = self;
      ctx.tabs = [["randevular", "/panel/randevular", "Takvimim"], ["yeni", "/panel/randevular/yeni", "+ Randevu ekle"]];
    }
    ctx.extraTabs = role === "personel" ? [] : [
      ...(Number(business.guzellik_on) === 1 ? [["kaynaklar", "/panel/kaynaklar", "Cihaz / oda"], ["paketler", "/panel/paketler", "Paketler"]] : []),
      ["abonelik", "/panel/abonelik", "Abonelik"],
      ...(role === "admin" ? [["yonetim", "/panel/yonetim", "Yönetim"]] : []),
    ];
    if (path === "/panel/yonetim" || path.startsWith("/panel/yonetim/")) {
      if (role !== "admin") return r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/randevular", label: "Panele dön" }));
      const adm = odemeAdmin.handle(r, ctx, { db, path, url, method, body, t, userId: session.user_id });
      if (adm !== null) return adm;
      return ext.adminRoute(r, ctx, { path, url, method, body, t });
    }
    if (path === "/panel/abonelik" && method === "GET") {
      const am = url.searchParams.get("m");
      const st = abonelik.state(business, t);
      const notice =
        am === "abonelik_iptal" && st.pending ? `Aboneliğiniz iptal edildi. Hizmetiniz ${yv.longDate(st.effectiveMs)} tarihine kadar devam edecek.`
        : am === "abonelik_geri" && !st.canceled ? "İptal geri alındı; aboneliğiniz devam ediyor."
        : am === "odeme_tamam" ? "Ödemeniz alındı, aboneliğiniz güncellendi. Teşekkür ederiz!" : null;
      return r.send(200, odemePage.subscriptionPage(ctx, { access, nowMs: t, notice }));
    }
    // Ödeme sayfaları (deneme bitse ya da ödeme süresi geçse de açık; yalnızca sahip/yönetici, personel yukarıda engellenir)
    const od = await odemePage.handle(r, ctx, { req, path, method, body, url, t, session });
    if (od !== null) return od;
    if (!access.ok && !ext.allowedWhenBlocked(path, method)) return r.redirect("/panel/abonelik");
    // Abonelik iptali: onay adımı, dönem sonuna kadar erişim, yenileme kapalı; dönem bitmeden geri alınabilir
    if (path === "/panel/abonelik/iptal") {
      const st = abonelik.state(business, t);
      if (st.canceled) return r.redirect("/panel/abonelik");
      if (method === "GET") return r.send(200, yv.cancelConfirmPage(ctx, { effectiveMs: abonelik.periodEnd(business, t) }));
      if (method !== "POST") return r.redirect("/panel/abonelik");
      const at = abonelik.cancel(db, bid, t);
      if (at == null) return r.redirect("/panel/abonelik");
      await odeme.call("cancelRecurring", business, log); // TODO(PayTR): tekrarlayan ödemeyi durdur
      log(`Abonelik iptal edildi: işletme #${bid}`);
      return r.redirect("/panel/abonelik?m=abonelik_iptal");
    }
    if (path === "/panel/abonelik/iptal-geri-al" && method === "POST") {
      if (!abonelik.undo(db, bid, t)) return r.redirect("/panel/abonelik");
      await odeme.call("resumeRecurring", business, log); // TODO(PayTR): tekrarlayan ödemeyi yeniden başlat
      log(`Abonelik iptali geri alındı: işletme #${bid}`);
      return r.redirect("/panel/abonelik?m=abonelik_geri");
    }
    ctx.access = access;

    // Kurulum sihirbazı ve diğer sayfalarda ince hatırlatma şeridi (yalnızca yeni kayıtlarda, bitene kadar)
    if (path === "/panel/kurulum/gizle" && method === "POST") {
      r.setCookies.push(auth.cookie(KURULUM_HIDE_COOKIE, "1", { secure }));
      const back = String(body.geri || "");
      return r.redirect(SAFE_RETURN.test(back) && !back.startsWith("/panel/kurulum") ? back : "/panel/randevular");
    }
    if (path === "/panel/kurulum" || path.startsWith("/panel/kurulum/")) {
      return kurulumPage.handle(r, ctx, { db, path, method, body, url, t, log });
    }
    if (!ctx.staffSelf && cookies[KURULUM_HIDE_COOKIE] !== "1" && kurulum.needsWizard(db, business)) {
      ctx.banner = [ctx.banner, kurulumPage.banner(ctx, kurulum.status(db, business), SAFE_RETURN.test(path) ? path : "/panel/randevular")];
    }

    // Takvi kurulum rehberi: tur durumu kullanıcı başına; adım bitince bir kez kutlama (yalnızca sayfa açılışında)
    if (path === "/panel/rehber" && method === "POST") {
      const done = rehber.applyAction(db, session.user_id, bid, body.islem, body.adim, t);
      if (!done) return r.send(400, views.messagePage("Hata", "Geçersiz işlem.", { href: "/panel/randevular", label: "Panele dön" }));
      if (req.headers["x-takvi"] === "1") return r.send(204, "");
      const back = String(body.geri || "");
      const to = SAFE_RETURN.test(back) && !back.startsWith("/panel/kurulum") && back !== "/panel/rehber" ? back : "/panel/randevular";
      return r.redirect(body.islem === "sifirla" ? `${to}?rehber=1` : to);
    }
    if (method === "GET" && !ctx.staffSelf) {
      // Kendiliğinden açılan tur, kurulum kartı ve kutlamalar yalnızca kendi kaydolan (sihirbazlı) işletmelerde;
      // eski işletmeler bugünkü gibi kalır, yalnızca "Takvi'ye sor" ve boş sayfa ipuçlarını görür.
      const isNew = business.kurulum_gerekli === 1;
      const cl = rehber.checklist(db, business);
      const state = rehber.ensure(db, session.user_id, bid, cl, t);
      ctx.rehber = {
        checklist: isNew ? cl : null,
        cheer: isNew ? rehber.celebrate(db, session.user_id, cl) : null,
        config: rehber.config({ state, cl, autoStart: isNew && rehber.shouldAutoStart({ state, cl, wizardOpen: kurulum.needsWizard(db, business) }) }),
        path: SAFE_RETURN.test(path) ? path : "/panel/randevular",
        tipsFor: rehber.tipsFor,
      };
    }

    if (path === "/panel" || path === "/") return r.redirect("/panel/randevular");

    if (path === "/panel/ana-ekran-gizle" && method === "POST") {
      personelGiris.hideHint(db, session.user_id);
      return r.redirect("/panel/randevular");
    }
    if (path === "/panel/cikis" && method === "POST") {
      pdb.deleteSession(db, session.id_hash);
      r.setCookies.push(clearCookie(SESSION_COOKIE));
      return r.redirect("/panel/giris?m=cikis");
    }

    if (path === "/panel/randevular" && method === "GET") return listPage(r, ctx, url, t, cookies);

    if (path === "/panel/randevular/yeni") return newAppointment(r, ctx, method, body, t, url);
    if (path === "/panel/hizli" || path === "/panel/hizli/kaydet" || path === "/panel/simdi-geldi") return hizliPage.handle(r, ctx, { path, method, body, t });

    if ((mm = /^\/panel\/randevular\/(\d{1,12})$/.exec(path)) && method === "GET") {
      const appt = pdb.getAppointment(db, bid, Number(mm[1]));
      if (!appt) return r.send(404, views.messagePage("Bulunamadı", "Bu randevu bulunamadı.", { href: "/panel/randevular", label: "Randevulara dön" }));
      return r.send(200, views.detailPage(ctx, { appt, nowMs: t, noShows: katilim.noShowCount(db, bid, appt.customer_phone), extra: [ctx.staffSelf ? "" : raporPage.detailExtra(ctx, { db, appt, nowMs: t }), guzellikPage.detailExtra(ctx, { db, appt, nowMs: t })] }));
    }
    // Geldi / Gelmedi (tek dokunuş): yalnızca başlamış, onaylı ve bu işletmeye ait randevu
    if ((mm = /^\/panel\/randevular\/(\d{1,12})\/(geldi|gelmedi)$/.exec(path)) && method === "POST") {
      const ok = katilim.mark(db, bid, Number(mm[1]), mm[2], t);
      const back = body.geri === "liste" ? "/panel/randevular?v=liste&g=gecmis&" : `/panel/randevular/${Number(mm[1])}?`;
      return r.redirect(`${back}m=${ok ? "katilim" : "katilim_yok"}`);
    }

    if ((mm = /^\/panel\/randevular\/(\d{1,12})\/iptal$/.exec(path))) {
      const appt = pdb.getAppointment(db, bid, Number(mm[1]));
      if (!appt || appt.status !== "confirmed") return r.redirect("/panel/randevular?m=iptal_yok");
      if (appt.start_ms <= t) return r.redirect("/panel/randevular?m=iptal_gecmis");
      const target = notifyTarget(appt);
      if (method === "GET") return r.send(200, views.cancelPage(ctx, { appt, canNotify: !!target }));
      if (!pdb.cancelByOwner(db, bid, appt.id, t)) return r.redirect("/panel/randevular?m=iptal_yok");
      log(`[${business.name}] Panelden iptal: randevu #${appt.id}`);
      notify.emit(db, { type: "cancelled", businessId: bid, appointmentId: appt.id, source: "panel", nowMs: t });
      if (body.notify !== "1" || !target) return r.redirect("/panel/randevular?m=iptal");
      const name = appt.customer_name || appt.known_name;
      const text =
        `Merhaba${name ? " " + name : ""}, ${business.name} işletmesindeki ${fmtDate(appt.start_ms)} saat ${fmtTime(appt.start_ms)} ` +
        `${appt.service_name} randevunuz işletme tarafından iptal edildi. Yeni randevu almak için bu numaraya "menü" yazabilirsiniz.`;
      let ok = false;
      try {
        ok = sendText ? !!(await sendText(business.phone_number_id, target, text)) : false;
      } catch (e) {
        log("İptal bildirimi gönderilemedi:", e.message);
      }
      return r.redirect(`/panel/randevular?m=${ok ? "iptal_bildirildi" : "iptal_bildirilemedi"}`);
    }

    if (googlePage.PATHS.test(path)) {
      const done = await googlePage.handle(r, ctx, { db, path, method, body, url, t });
      if (done !== null) return done;
    }
    if (guzellikPage.PATHS.test(path)) {
      const done = guzellikPage.handle(r, ctx, { db, path, method, body, t, normalizePhone });
      if (done !== null) return done;
    }
    if (beklemePage.PATHS.test(path)) {
      const done = beklemePage.handle(r, ctx, { db, path, method, body, t });
      if (done !== null) return done;
    }
    if (raporPage.PATHS.test(path)) {
      const done = raporPage.handle(r, ctx, { db, path, method, body, url, t });
      if (done !== null) return done;
    }
    if (path === "/panel/bilgiler") return bizinfo.handle(r, ctx, { db, method, body, url });
    if (path === "/panel/sorular" || path === "/panel/sorular/cevapla" || path === "/panel/sorular/sil" || path === "/panel/sorular/yapay-zeka") return sorularPage.handle(r, ctx, { db, path, method, body, t });
    if (path === "/panel/bildirimler" || path === "/panel/bildirimler/test") return notifyPage.handle(r, ctx, { db, path, method, body, url, t });

    if (path === "/panel/personel" || path.startsWith("/panel/personel/")) {
      return staffPage.handle(r, ctx, { db, path, method, body, t, helpers: { parseHoursForm, hoursToForm, views, base } });
    }

    if (path === "/panel/hizmetler" && method === "GET") {
      return r.send(200, views.servicesPage(ctx, { services: pdb.listServices(db, bid), step: business.slot_step_min }));
    }
    if (path === "/panel/hizmetler/yeni") {
      if (method === "GET") return r.send(200, views.serviceFormPage(ctx, { extra: guzellikPage.serviceExtra(ctx, db, null, {}) }));
      const v = validateService(body);
      if (v.error) return r.send(400, views.serviceFormPage(ctx, { values: v.values, error: v.error, extra: guzellikPage.serviceExtra(ctx, db, null, body) }));
      const newId = pdb.addService(db, bid, v.service);
      saveRebook(newId, body.rebook_weeks);
      guzellikPage.saveServiceExtras(ctx, db, newId, body);
      return r.redirect("/panel/hizmetler?m=hizmet_eklendi");
    }
    if ((mm = /^\/panel\/hizmetler\/(\d{1,12})$/.exec(path))) {
      const s = pdb.getServiceAny(db, bid, Number(mm[1]));
      if (!s) return r.send(404, views.messagePage("Bulunamadı", "Hizmet bulunamadı.", { href: "/panel/hizmetler", label: "Hizmetlere dön" }));
      if (method === "GET") return r.send(200, views.serviceFormPage(ctx, { id: s.id, values: s, extra: guzellikPage.serviceExtra(ctx, db, s.id, s) }));
      const v = validateService(body);
      if (v.error) return r.send(400, views.serviceFormPage(ctx, { id: s.id, values: v.values, error: v.error, extra: guzellikPage.serviceExtra(ctx, db, s.id, body) }));
      pdb.updateService(db, bid, s.id, v.service);
      saveRebook(s.id, body.rebook_weeks);
      guzellikPage.saveServiceExtras(ctx, db, s.id, body);
      return r.redirect("/panel/hizmetler?m=hizmet_guncellendi");
    }
    if ((mm = /^\/panel\/hizmetler\/(\d{1,12})\/durum$/.exec(path)) && method === "POST") {
      const s = pdb.getServiceAny(db, bid, Number(mm[1]));
      if (!s) return r.send(404, views.messagePage("Bulunamadı", "Hizmet bulunamadı.", { href: "/panel/hizmetler", label: "Hizmetlere dön" }));
      pdb.setServiceActive(db, bid, s.id, body.active === "1");
      return r.redirect("/panel/hizmetler?m=hizmet_durum");
    }

    if (path === "/panel/saatler") {
      if (method === "GET") return r.send(200, views.hoursPage(ctx, { form: hoursToForm(business.hours), closed: kapali.list(business, t) }));
      const p = parseHoursForm(body);
      if (p.error) return r.send(400, views.hoursPage(ctx, { form: p.form, error: p.error, closed: kapali.list(business, t) }));
      pdb.saveHours(db, bid, p.hours);
      return r.redirect("/panel/saatler?m=saatler");
    }

    if (path === "/panel/saatler/kapali" && method === "POST") {
      const res = kapali.add(db, bid, { from: String(body.from || ""), to: String(body.to || "") }, t);
      if (res.error) return r.send(400, views.hoursPage(ctx, { form: hoursToForm(business.hours), closed: kapali.list(business, t), closedError: res.error }));
      const busy = res.added.some((d) => db_.getAppointmentsBetween(db, bid, kapali.dayOf(d), kapali.dayOf(d) + DAY_MS).length);
      return r.redirect(`/panel/saatler?m=${busy ? "kapali_randevulu" : "kapali_eklendi"}`);
    }
    if (path === "/panel/saatler/kapali-sil" && method === "POST") {
      kapali.remove(db, bid, String(body.d || ""));
      return r.redirect("/panel/saatler?m=kapali_silindi");
    }

    if (path === "/panel/ayarlar") {
      const pageOpts = { email: session.email, services: pdb.listServices(db, bid), hasStaff: staffMod.hasActiveStaff(db, bid), extra: googlePage.card(ctx, db, t) };
      if (method === "GET") return r.send(200, views.settingsPage(ctx, { values: business, ...pageOpts }));
      const values = {
        name: clean(body.name, 80),
        slot_step_min: String(body.slot_step_min ?? ""),
        min_lead_min: String(body.min_lead_min ?? ""),
        booking_days: String(body.booking_days ?? ""),
        max_active_per_customer: String(body.max_active_per_customer ?? ""),
        parallel_capacity: String(body.parallel_capacity ?? "1"),
        buffer_min: String(body.buffer_min ?? "0"),
      };
      const fail = (error) => r.send(400, views.settingsPage(ctx, { values, error, ...pageOpts }));
      if (!values.name || values.name.length > 80) return fail("İşletme adı 1–80 karakter olmalı.");
      const step = intIn(values.slot_step_min, 10, 60);
      if (![10, 15, 20, 30, 60].includes(step)) return fail("Saat aralığı 10, 15, 20, 30 ya da 60 dakika olmalı.");
      // En erken randevu: 15 / 30 / 60 / 120; listede olmayan eski değer (ör. 45) değiştirilmeden kaydedilebilir
      const lead = intIn(values.min_lead_min, 0, 1440);
      if (lead == null || (!views.LEAD_OPTIONS.includes(lead) && lead !== business.min_lead_min)) return fail("En erken randevu süresi 15, 30, 60 ya da 120 dakika olmalı.");
      const capacity = intIn(values.parallel_capacity, 1, 20);
      if (capacity == null) return fail("Aynı anda kaç müşteri alabileceğiniz 1 ile 20 arasında olmalı.");
      const buffer = intIn(values.buffer_min, 0, 15);
      if (![0, 5, 10, 15].includes(buffer)) return fail("Hazırlık süresi Yok, 5, 10 ya da 15 dakika olmalı.");
      const days = intIn(values.booking_days, 1, 60);
      if (days == null) return fail("İleri tarih sınırı 1 ile 60 gün arasında olmalı.");
      const maxActive = intIn(values.max_active_per_customer, 1, 10);
      if (maxActive == null) return fail("Müşteri başına aktif randevu 1 ile 10 arasında olmalı.");
      pdb.saveSettings(db, bid, { name: values.name, slot_step_min: step, min_lead_min: lead, booking_days: days, max_active_per_customer: maxActive, parallel_capacity: capacity, buffer_min: buffer });
      return r.redirect("/panel/ayarlar?m=ayarlar");
    }

    if (path === "/panel/sifre") {
      if (method === "GET") return r.send(200, views.passwordPage(ctx, {}));
      const fail = (error) => r.send(400, views.passwordPage(ctx, { error }));
      const user = pdb.getUser(db, session.user_id);
      const current = String(body.current || "");
      const pw = String(body.password || "");
      if (pwChangeLimiter.blocked(user.id, t)) return r.send(429, views.passwordPage(ctx, { error: "Çok fazla hatalı deneme. Lütfen 15 dakika sonra tekrar deneyin." }));
      pwChangeLimiter.fail(user.id, t); // await'ten önce sayılır; doğruysa geri alınır
      if (current.length > auth.MAX_PASSWORD || !(await auth.verifyPassword(current, user.password_hash))) return fail("Mevcut şifre hatalı.");
      pwChangeLimiter.undo(user.id, t);
      if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return fail("Yeni şifre 10–200 karakter olmalı.");
      if (pw !== String(body.password2 || "")) return fail("Yeni şifreler birbirini tutmuyor.");
      pdb.setPassword(db, user.id, await auth.hashPassword(pw));
      pdb.deleteOtherSessions(db, user.id, session.id_hash);
      return r.redirect(ctx.staffSelf ? "/panel/randevular?m=sifre" : "/panel/ayarlar?m=sifre");
    }

    return r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/randevular", label: "Panele dön" }));
  }

  function loadSession(cookies, t, r) {
    const id = cookies[SESSION_COOKIE];
    if (!id || !/^[0-9a-f]{64}$/.test(id)) return null;
    const s = pdb.findSession(db, id);
    if (!s) return null;
    if (s.expires_ms <= t) {
      pdb.deleteSession(db, s.id_hash);
      return null;
    }
    // Kayan süre: saatte en fazla bir kez uzatılır
    if (t + SESSION_MS - s.expires_ms > HOUR_MS) {
      pdb.touchSession(db, s.id_hash, t + SESSION_MS);
      r.setCookies.push(sessionCookie(id));
    }
    return s;
  }

  async function login(req, r, { url, method, body, cookies, t }) {
    let pre = cookies[PRE_COOKIE];
    if (!pre || !/^[0-9a-f]{48}$/.test(pre)) pre = null;
    if (method === "GET") {
      const s = loadSession(cookies, t, r);
      if (s) return r.redirect("/panel/randevular");
      if (!pre) {
        pre = crypto.randomBytes(24).toString("hex");
        r.setCookies.push(auth.cookie(PRE_COOKIE, pre, { maxAgeSec: 24 * 3600, secure }));
      }
      const lm = url.searchParams.get("m");
      const notice = lm && Object.hasOwn(LOGIN_NOTICE, lm) ? LOGIN_NOTICE[lm] : null;
      return r.send(200, views.loginPage({ csrf: pre, notice }));
    }
    if (!pre || !auth.safeEqual(body.csrf, pre)) {
      return r.send(403, views.messagePage("Güvenlik kontrolü", "Form süresi dolmuş. Lütfen giriş sayfasını yenileyip tekrar deneyin.", { href: "/panel/giris", label: "Giriş sayfası" }));
    }
    const email = clean(body.email, 120).toLowerCase();
    const password = String(body.password || "");
    const ip = auth.clientIp(req);
    const page = (status, error) => r.send(status, views.loginPage({ csrf: pre, email, error }));
    const pairKey = `${email}|${ip}`;
    if (emailIpLimiter.blocked(pairKey, t) || emailLimiter.blocked(email, t) || ipLimiter.blocked(ip, t)) {
      log(`Panel girişi sınırlandı (çok fazla başarısız deneme), IP ${auth.maskIp(ip)}`);
      return page(429, "Çok fazla başarısız deneme. Lütfen 15 dakika sonra tekrar deneyin.");
    }
    // Deneme, şifre kontrolünden (await) ÖNCE sayılır; yoksa aynı anda gönderilen çok sayıda
    // istek sınırı aşar. Başarılı girişte bu deneme geri alınır.
    emailIpLimiter.fail(pairKey, t);
    emailLimiter.fail(email, t);
    ipLimiter.fail(ip, t);
    const user = email ? pdb.getUserByEmail(db, email) : null;
    const ok = password.length <= auth.MAX_PASSWORD && (await auth.verifyPassword(password, user && user.password_hash)) && !!user;
    if (!ok) return page(401, "E-posta ya da şifre hatalı.");
    emailIpLimiter.reset(pairKey);
    emailLimiter.reset(email);
    ipLimiter.undo(ip, t);
    const sid = pdb.createSession(db, user.id, t, SESSION_MS);
    r.setCookies.push(sessionCookie(sid), clearCookie(PRE_COOKIE));
    // Kurulumu bitmemiş yeni kayıt girişte sihirbaza gider
    const biz = pdb.getBusiness(db, user.business_id);
    return r.redirect(biz && kurulum.needsWizard(db, biz) ? "/panel/kurulum" : "/panel/randevular");
  }

  async function setup(req, r, { url, method, body, t }) {
    if (pdb.countUsers(db) > 0) {
      return r.send(410, views.messagePage("Kurulum tamamlandı", "Panel hesabı zaten oluşturulmuş.", { href: "/panel/giris", label: "Giriş yap" }));
    }
    const token = method === "GET" ? url.searchParams.get("t") : body.t;
    if (!pdb.validSetupToken(db, token, t)) {
      return r.send(404, views.messagePage("Bağlantı geçersiz", "Kurulum bağlantısı geçersiz ya da süresi dolmuş. Sunucu yeniden başlatıldığında kayıtlarda yeni bir bağlantı oluşur."));
    }
    const businesses = pdb.listBusinesses(db);
    if (!businesses.length) return r.send(409, views.messagePage("İşletme yok", "Önce veritabanına bir işletme eklenmeli (ör. DEMO_PHONE_NUMBER_ID ile)."));
    if (method === "GET") return r.send(200, views.setupPage({ token, businesses }));

    const values = { email: clean(body.email, 120).toLowerCase(), business_id: String(body.business_id || "") };
    const fail = (error) => r.send(400, views.setupPage({ token, businesses, values, error }));
    const businessId = intIn(values.business_id, 1, 1e9);
    if (!businessId || !businesses.some((b) => b.id === businessId)) return fail("Lütfen bir işletme seçin.");
    if (!validEmail(values.email)) return fail("Geçerli bir e-posta adresi girin.");
    const pw = String(body.password || "");
    if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return fail("Şifre 10–200 karakter olmalı.");
    if (pw !== String(body.password2 || "")) return fail("Şifreler birbirini tutmuyor.");
    const hash = await auth.hashPassword(pw);

    let userId;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!pdb.validSetupToken(db, token, t)) {
        db.exec("ROLLBACK");
        return r.send(410, views.messagePage("Bağlantı kullanıldı", "Bu kurulum bağlantısı az önce kullanıldı.", { href: "/panel/giris", label: "Giriş yap" }));
      }
      userId = pdb.createUser(db, { email: values.email, passwordHash: hash, businessId, nowMs: t });
      yon.setRole(db, userId, "admin"); // kurulum bağlantısıyla açılan ilk kullanıcı platform yöneticisi (ve seçtiği işletmenin sahibi)
      pdb.clearSetupTokens(db);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    log(`Panel hesabı oluşturuldu (işletme #${businessId})`);
    const sid = pdb.createSession(db, userId, t, SESSION_MS);
    r.setCookies.push(sessionCookie(sid));
    return r.redirect("/panel/randevular?m=kurulum");
  }

  // Hizmet çalışanı kaydı yalnızca randevular sayfasında (kurulum sihirbazı JavaScript'siz kalır)
  const PWA_SCRIPT = views.raw('<script src="/panel/static/pwa.js" defer></script>');
  // "Ana ekrana ekle" ipucu kartı (kullanıcı kapatana kadar; uygulama gibi açılmışsa da görünebilir)
  function installHint(ctx) {
    if (!ctx.userId || personelGiris.hintHidden(db, ctx.userId)) return "";
    return views.html`<details class="card"><summary>📲 Paneli telefonunuzun ana ekranına ekleyin</summary>
<p><b>iPhone:</b> Safari'de alttaki Paylaş düğmesine, sonra "Ana Ekrana Ekle"ye dokunun.</p>
<p><b>Android:</b> Chrome'da sağ üstteki ⋮ menüsünden "Ana ekrana ekle" ya da "Uygulamayı yükle"yi seçin.</p>
<p class="muted">Panel uygulama gibi tam ekran açılır; bağlantı yokken bilgilendirme sayfası gösterilir.</p>
<form method="post" action="/panel/ana-ekran-gizle">${views.csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit">Kapat, tekrar gösterme</button></form></details>`;
  }

  function listPage(r, ctx, url, t, cookies) {
    const bid = ctx.business.id;
    // "Kurulum %X" kartı panel ana sayfasında; sihirbaz açıkken onun şeridi yeterli
    if (!kurulum.needsWizard(db, ctx.business)) ctx = { ...ctx, showSetupCard: true };
    ctx = { ...ctx, banner: [ctx.banner || "", ctx.staffSelf ? "" : googlePage.bar(ctx, db), installHint(ctx), PWA_SCRIPT] }; // Google Takvim daveti, "Ana ekrana ekle" ipucu ve kaydı
    const today = startOfLocalDay(t);
    const weekStart = today - ((localParts(t).weekday + 6) % 7) * DAY_MS; // Pazartesi
    const weekEnd = weekStart + 7 * DAY_MS;
    // Personel filtresi: yalnızca bu işletmenin personeli kabul edilir
    const staff = ctx.staffSelf ? [] : staffMod.listStaff(db, bid); // personel filtre seçeneklerini görmez
    const pid = intIn(url.searchParams.get("p"), 1, 1e12);
    const staffId = ctx.staffSelf ? ctx.staffSelf.id : pid && staff.some((s) => s.id === pid) ? pid : null;
    const counts = {
      today: pdb.countConfirmed(db, bid, today, today + DAY_MS, staffId),
      week: pdb.countConfirmed(db, bid, weekStart, weekEnd, staffId),
    };
    // Liste / Takvim: seçim çerezde hatırlanır (varsayılan haftalık takvim)
    const pick = calendar.pickView(url, cookies[calendar.VIEW_COOKIE]);
    if (pick.change) r.setCookies.push(auth.cookie(calendar.VIEW_COOKIE, pick.change, { maxAgeSec: 365 * 24 * 3600, secure }));
    if (pick.view !== "liste") {
      const d = parseDate(url.searchParams.get("d"));
      let anchor = d ? localToMs(d.y, d.mo, d.d, "12:00") : t;
      if (Math.abs(anchor - t) > 2 * 365 * DAY_MS) anchor = t;
      const cal = calendar.build(db, ctx.business, { view: pick.view, anchorMs: anchor, staffId, nowMs: t });
      if (ctx.staffSelf) cal.staffList = [];
      return r.send(200, calendar.calendarPage(ctx, cal, { counts }));
    }
    const g = url.searchParams.get("g");
    const filter = ["bugun", "hafta", "tumu", "gecmis"].includes(g) ? g : "tumu";
    let list;
    if (filter === "bugun") list = pdb.listAppointments(db, bid, today, today + DAY_MS, false, staffId);
    else if (filter === "hafta") list = pdb.listAppointments(db, bid, today, weekEnd, false, staffId);
    else if (filter === "gecmis") list = pdb.listAppointments(db, bid, today - 30 * DAY_MS, t, true, staffId);
    else list = pdb.listAppointments(db, bid, today, today + 31 * DAY_MS, false, staffId);

    const groups = [];
    for (const a of list) {
      const day = startOfLocalDay(a.start_ms);
      let grp = groups[groups.length - 1];
      if (!grp || grp.day !== day) {
        const diff = Math.round((day - today) / DAY_MS);
        const prefix = diff === 0 ? "Bugün · " : diff === 1 ? "Yarın · " : diff === -1 ? "Dün · " : "";
        grp = { day, label: prefix + fmtDate(day + 12 * HOUR_MS), items: [] };
        groups.push(grp);
      }
      grp.items.push(a);
    }
    return r.send(200, views.appointmentsPage(ctx, { filter, groups, counts, nowMs: t, staff, staffId, toggle: calendar.viewToggle("liste", staffId != null ? `&p=${staffId}` : "") }));
  }

  // Hizmetin "tekrar gelme" süresi (hafta): listeden biri ya da boş (kapalı)
  function saveRebook(serviceId, v) {
    const w = intIn(v, 1, 52);
    db.prepare("UPDATE services SET rebook_weeks = ? WHERE id = ?").run(w && require("../bekleme").REBOOK_OPTIONS.includes(w) ? w : null, serviceId);
  }

  function newAppointment(r, ctx, method, body, t, url) {
    const business = ctx.business;
    const services = pdb.listServices(db, business.id);
    // Personel girişi: yalnızca kendine randevu ekler
    const staff = ctx.staffSelf ? [ctx.staffSelf] : staffMod.listStaff(db, business.id, { activeOnly: true });
    if (ctx.staffSelf) {
      if (method === "GET") url.searchParams.set("staff_id", String(ctx.staffSelf.id));
      else body.staff_id = String(ctx.staffSelf.id);
    }
    const minDate = isoDate(t);
    if (method === "GET") {
      // Takvimde boş hücreden gelince gün, saat ve (filtre varsa) personel dolu gelir
      const q = url.searchParams;
      const values = {};
      if (parseDate(q.get("date"))) values.date = q.get("date");
      if (HHMM.test(q.get("time") || "")) values.time = q.get("time");
      const sid = intIn(q.get("staff_id"), 1, 1e12);
      if (sid && staff.some((s) => s.id === sid)) values.staff_id = String(sid);
      // Hızlı ekleme kartındaki "Düzenle" ve boş saat kutucukları: hizmet, ad ve telefon da dolu gelir
      const svid = intIn(q.get("service_id"), 1, 1e12);
      if (svid && services.some((s) => s.id === svid && s.active)) values.service_id = String(svid);
      if (q.get("name")) values.name = clean(q.get("name"), 80);
      if (q.get("phone")) values.phone = clean(q.get("phone"), 20);
      return r.send(200, views.newAppointmentPage(ctx, { services, values, minDate, staff }));
    }

    const values = {
      service_id: String(body.service_id || ""),
      date: String(body.date || "").slice(0, 10),
      time: String(body.time || "").slice(0, 5),
      name: clean(body.name, 80),
      phone: clean(body.phone, 20),
      outside: body.outside === "1",
      staff_id: String(body.staff_id || ""),
    };
    const fail = (error, freeSlots) => r.send(400, views.newAppointmentPage(ctx, { services, values, error, freeSlots, minDate, staff }));
    const sid = intIn(values.service_id, 1, 1e12);
    const service = sid && services.find((s) => s.id === sid && s.active);
    if (!service) return fail("Lütfen bir hizmet seçin.");
    const date = parseDate(values.date);
    if (!date) return fail("Geçerli bir tarih seçin.");
    if (!HHMM.test(values.time)) return fail("Saati SS:DD biçiminde girin (ör. 14:30).");
    if (!values.name || values.name.length > 80) return fail("Müşteri adı 1–80 karakter olmalı.");
    const ph = normalizePhone(values.phone);
    if (ph.error) return fail(ph.error);

    const startMs = localToMs(date.y, date.mo, date.d, values.time);
    const endMs = startMs + service.duration_min * 60000;
    if (startMs < t) return fail("Geçmiş bir saate randevu eklenemez.");
    if (startMs > t + 365 * DAY_MS) return fail("En fazla bir yıl sonrasına randevu eklenebilir.");
    const OUTSIDE_MSG = "Bu saat çalışma saatleri dışında kalıyor. Yine de eklemek için \"Çalışma saatleri dışında olsa da ekle\" kutusunu işaretleyin.";
    // Personelli işletme: seçilen personel (ya da "Farketmez" için uygun olanlar); personelsiz: işletme bazında, eskisi gibi
    let staffPart = {};
    let pickedStaffId = null;
    if (staff.length) {
      const capable = staffMod.capableStaff(db, business.id, service.id);
      if (!capable.length) return fail("Bu hizmeti yapan aktif personel yok. Personel sayfasından hizmeti bir personele ekleyin.");
      if (values.staff_id) {
        const chosen = capable.find((s) => String(s.id) === values.staff_id);
        if (!chosen) return fail(staff.some((s) => String(s.id) === values.staff_id) ? "Seçtiğiniz personel bu hizmeti vermiyor." : "Lütfen listeden bir personel seçin.");
        if (!values.outside && !staffMod.staffWorksAt(chosen, business, startMs, endMs)) {
          return fail(`Bu saat ${chosen.name} için çalışma saatleri dışında ya da izin gününde. Yine de eklemek için "Çalışma saatleri dışında olsa da ekle" kutusunu işaretleyin.`);
        }
        pickedStaffId = chosen.id;
        staffPart = { staffId: chosen.id };
      } else {
        const ids = values.outside ? capable.map((s) => s.id) : staffCandidatesAt(db, business, service, startMs);
        if (!ids.length) return fail(OUTSIDE_MSG);
        staffPart = { staffCandidates: ids };
      }
    } else if (!values.outside && !withinHours(business, startMs, endMs)) {
      return fail(OUTSIDE_MSG);
    }

    let key;
    let existingCustomer = false;
    if (ph.phone) {
      key = pdb.findCustomerKeyByPhone(db, business.id, ph.phone);
      existingCustomer = !!key;
      key = key || ph.phone;
    } else {
      key = "elle:" + crypto.randomBytes(8).toString("hex");
    }
    const id = db_.bookAppointment(db, {
      businessId: business.id,
      serviceId: service.id,
      phone: key,
      name: values.name,
      startMs,
      endMs,
      nowMs: t,
      ...staffPart,
    });
    if (!id) {
      const free = freeSlotsForDay(db, business, service, startOfLocalDay(startMs), t, pickedStaffId).map(fmtTime);
      return fail("Bu saat başka bir randevuyla çakışıyor. Lütfen başka bir saat seçin.", free);
    }
    if (ph.phone && !existingCustomer) db_.upsertCustomer(db, business.id, { key, phone: ph.phone, name: values.name }, t);
    if (!ph.phone) pdb.skipReminders(db, id, t);
    log(`[${business.name}] Panelden randevu eklendi: #${id}`);
    notify.emit(db, { type: "booked", businessId: business.id, appointmentId: id, source: "manual", nowMs: t });
    return r.redirect("/panel/randevular?m=eklendi");
  }

  return { handle, setupToken, paytrCallback: odemePage.paytrCallback };
}

const isPanelPath = (pathname) => pathname === "/panel" || pathname.startsWith("/panel/");

// req.url'i güvenle çözer. WHATWG URL bazı geçerli HTTP istek hedeflerinde (ör. "//a:99999/")
// hata fırlatır; yakalanmazsa tek bir istek tüm süreci düşürür. Geçersizse null döner.
function requestUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || "/"), "http://localhost");
  } catch {
    return null;
  }
}

module.exports = { createPanel, isPanelPath, requestUrl, parseHoursForm, normalizePhone, validateService, hoursToForm };
