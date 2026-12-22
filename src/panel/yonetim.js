// Panelin yönetim (platform işletmecisi), kayıt, davet ve şifre sıfırlama bölümleri.
// router.js bu modülü çağırır; burada yalnızca bu özelliklere ait sayfalar vardır.
const crypto = require("crypto");
const yon = require("../yonetim");
const flows = require("../flows");
const kurulum = require("../kurulum");
const notify = require("../notify");
const auth = require("./auth");
const pdb = require("./db");
const views = require("./views");
const yv = require("./yonetim-views");
const sil = require("../isletme-sil");
const legal = require("../legal");
const { localToMs, localParts } = require("../time");

const HOUR_MS = 60 * 60 * 1000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max + 1);
const validEmail = (e) => e.length <= 120 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e);
const pad = (n) => String(n).padStart(2, "0");

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}
const hhmmOf = (ms) => {
  const p = localParts(ms);
  return `${pad(p.hour)}:${pad(p.minute)}`;
};

const FLASH = {
  davet: "Hesabınız oluşturuldu. Hoş geldiniz!",
};

// Askıdaki / süresi dolmuş işletmede izin verilen istekler (görüntüleme + hesap güvenliği)
const READ_PAGES = new Set(["/panel", "/", "/panel/randevular", "/panel/hizmetler", "/panel/personel", "/panel/saatler", "/panel/ayarlar", "/panel/bilgiler", "/panel/bildirimler", "/panel/sifre", "/panel/abonelik", "/panel/kurulum"]);
const WRITE_OK = new Set(["/panel/cikis", "/panel/sifre", "/panel/kurulum/gizle", "/panel/rehber"]); // rehber: yalnızca tur durumu
const READ_RE = /^\/panel\/(randevular\/\d{1,12}|kurulum\/(adres|saatler|hizmetler|dene|tamam))$/; // kurulum sihirbazı salt okunur açılır
const allowedWhenBlocked = (path, method) => (method === "GET" ? READ_PAGES.has(path) || READ_RE.test(path) : WRITE_OK.has(path));

// Ortak doğrulama: yönetici işletme formu
function validateBusinessForm(db, body, { current = null, nowMs }) {
  const values = {
    name: clean(body.name, 80),
    sector: String(body.sector || ""),
    status: String(body.status || ""),
    plan: String(body.plan || ""),
    billing_period: String(body.billing_period || ""),
    kurucu: body.kurucu === "1",
    trial_date: String(body.trial_date || "").trim().slice(0, 10),
    trial_time: String(body.trial_time || "").trim().slice(0, 5),
    phone_number_id: String(body.phone_number_id || "").replace(/\s+/g, "").slice(0, 31),
    paid_until_date: String(body.paid_until_date || "").trim().slice(0, 10),
  };
  const fail = (error) => ({ values, error });
  if (!values.name || values.name.length > 80) return fail("İşletme adı 1–80 karakter olmalı.");
  values.sector = yon.normalizeSector(values.sector) || (current && yon.normalizeSector(current.sector)) || "diger";
  if (!yon.STATUSES[values.status]) return fail("Geçerli bir durum seçin.");
  if (!yon.PLANS[values.plan]) return fail("Geçerli bir paket seçin.");
  if (!yon.PERIODS[values.billing_period]) return fail("Geçerli bir ödeme dönemi seçin.");
  if (values.kurucu && !(current && current.kurucu) && yon.kurucuLeft(db) <= 0) {
    return fail(`Kurucu müşteri kontenjanı (${yon.KURUCU_LIMIT}) dolu.`);
  }
  let trialEndsMs = null;
  if (values.trial_date || values.trial_time) {
    const d = parseDate(values.trial_date);
    if (!d) return fail("Deneme bitiş tarihi geçersiz.");
    const time = values.trial_time || "23:59";
    if (!HHMM.test(time)) return fail("Deneme bitiş saati SS:DD biçiminde olmalı.");
    trialEndsMs = localToMs(d.y, d.mo, d.d, time);
  }
  let paidUntilMs = current ? current.paid_until_ms ?? null : null;
  if (body.paid_until_date !== undefined) {
    paidUntilMs = null;
    if (values.paid_until_date) {
      const d = parseDate(values.paid_until_date);
      if (!d) return fail("Ödenen dönemin bitiş tarihi geçersiz.");
      paidUntilMs = localToMs(d.y, d.mo, d.d, "23:59");
    }
  }
  let pnid = values.phone_number_id;
  if (pnid) {
    if (!/^\d{5,30}$/.test(pnid)) return fail("WhatsApp numara kimliği sadece rakamlardan oluşmalı (5–30 hane).");
    const other = yon.businessByNumberId(db, pnid);
    if (other && (!current || other.id !== current.id)) return fail("Bu WhatsApp numara kimliği başka bir işletmede kayıtlı.");
  } else {
    // Boş: bağlı değil. Var olan yer tutucu korunur, yoksa yenisi üretilir (NOT NULL / UNIQUE)
    pnid = current && !yon.isMetaNumberId(current.phone_number_id) ? current.phone_number_id : yon.placeholderNumberId();
  }
  return {
    values,
    business: {
      name: values.name,
      sector: values.sector,
      status: values.status,
      plan: values.plan,
      billing_period: values.billing_period,
      kurucu: values.kurucu,
      trial_ends_ms: trialEndsMs,
      phone_number_id: pnid,
      paid_until_ms: paidUntilMs,
    },
  };
}

function formValuesOf(b) {
  return {
    name: b.name,
    sector: yon.normalizeSector(b.sector) || "diger",
    status: b.status,
    plan: b.plan,
    billing_period: b.billing_period,
    kurucu: !!b.kurucu,
    trial_date: b.trial_ends_ms != null ? yv.isoDate(b.trial_ends_ms) : "",
    trial_time: b.trial_ends_ms != null ? hhmmOf(b.trial_ends_ms) : "",
    phone_number_id: yon.isMetaNumberId(b.phone_number_id) ? b.phone_number_id : "",
    paid_until_date: b.paid_until_ms != null ? yv.isoDate(b.paid_until_ms) : "",
  };
}

// kit: { base, secure, preCookie, sessionMs, sessionCookie, loadSession, log }
function createYonetim(db, kit) {
  const log = kit.log || (() => {});
  // Kayıt: IP başına saatte 5 başarılı kayıt, ayrıca saatte 20 deneme (e-posta yoklamasına ve yüke karşı)
  const signupLimiter = auth.createLimiter({ max: 5, windowMs: HOUR_MS });
  const signupAttempts = auth.createLimiter({ max: 20, windowMs: HOUR_MS });

  const forbidden = (r, href = "/panel/giris") =>
    r.send(403, views.messagePage("Güvenlik kontrolü", "Form süresi dolmuş. Lütfen sayfayı yenileyip tekrar deneyin.", { href, label: "Sayfayı yenile" }));

  // Oturum öncesi CSRF (giriş formuyla aynı çerez): yoksa üret
  function ensurePre(cookies, r) {
    let pre = cookies[kit.preCookie];
    if (!pre || !/^[0-9a-f]{48}$/.test(pre)) {
      pre = crypto.randomBytes(24).toString("hex");
      r.setCookies.push(auth.cookie(kit.preCookie, pre, { maxAgeSec: 24 * 3600, secure: kit.secure }));
    }
    return pre;
  }
  function checkPre(cookies, body) {
    const pre = cookies[kit.preCookie];
    return pre && /^[0-9a-f]{48}$/.test(pre) && auth.safeEqual(body.csrf, pre) ? pre : null;
  }
  function startSession(r, userId, t) {
    const sid = pdb.createSession(db, userId, t, kit.sessionMs);
    r.setCookies.push(kit.sessionCookie(sid), auth.cookie(kit.preCookie, "", { maxAgeSec: 0, secure: kit.secure }));
  }

  // ---- Oturum gerektirmeyen sayfalar. İşlendiyse true döner.
  async function publicRoute(req, r, a) {
    if (a.path === "/panel/kayit") await signup(req, r, a);
    else if (a.path === "/panel/davet") await invite(r, a);
    else if (a.path === "/panel/personel-davet") await staffInvite(r, a);
    else if (a.path === "/panel/sifre-sifirla") await reset(r, a);
    else if (a.path === "/panel/sifremi-unuttum" && a.method === "GET") r.send(200, yv.forgotPage());
    else return false;
    return true;
  }

  async function signup(req, r, { method, body, cookies, t }) {
    if (pdb.countUsers(db) === 0) {
      // İlk yönetici kurulum bağlantısıyla açılmadan kayıt kapalı (kurulum bağlantısı boşa düşmesin)
      return r.send(503, views.messagePage("Kayıt kapalı", "Kayıt şu an kapalı. Lütfen daha sonra tekrar deneyin."));
    }
    if (method === "GET") {
      if (kit.loadSession(cookies, t, r)) return r.redirect("/panel/randevular");
      return r.send(200, yv.signupPage({ csrf: ensurePre(cookies, r) }));
    }
    const pre = checkPre(cookies, body);
    if (!pre) return forbidden(r, "/panel/kayit");
    const values = {
      business_name: clean(body.business_name, 80),
      sector: String(body.sector || ""),
      owner_name: clean(body.owner_name, 80),
      email: clean(body.email, 120).toLowerCase(),
      phone: clean(body.phone, 20),
      sozlesmeler: body.sozlesmeler === "1",
    };
    const page = (status, error) => r.send(status, yv.signupPage({ csrf: pre, values, error }));
    const ip = auth.clientIp(req);
    if (signupLimiter.blocked(ip, t) || signupAttempts.blocked(ip, t)) {
      log(`Kayıt sınırlandı, IP ${auth.maskIp(ip)}`);
      return page(429, "Çok fazla kayıt denemesi. Lütfen bir saat sonra tekrar deneyin.");
    }
    signupAttempts.fail(ip, t);
    if (String(body.website || "") !== "") {
      log(`Kayıt reddedildi (bot tuzağı), IP ${auth.maskIp(ip)}`);
      return page(400, "Kayıt tamamlanamadı. Lütfen tekrar deneyin.");
    }
    if (!values.business_name || values.business_name.length > 80) return page(400, "İşletme adı 1–80 karakter olmalı.");
    values.sector = yon.normalizeSector(values.sector) || "";
    if (!values.sector) return page(400, "Lütfen sektörünüzü seçin.");
    if (values.owner_name.length < 2 || values.owner_name.length > 80) return page(400, "Adınızı ve soyadınızı yazın.");
    if (!validEmail(values.email)) return page(400, "Geçerli bir e-posta adresi girin.");
    const ph = kit.normalizePhone(values.phone);
    if (ph.error || !ph.phone) return page(400, ph.error || "Cep telefonunuzu girin.");
    const pw = String(body.password || "");
    if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return page(400, "Şifre 10–200 karakter olmalı.");
    const legalError = legal.checkAcceptance(body); // Aydınlatma bilgilendirme; sözleşmeler ayrı zorunlu kabul
    if (legalError) return page(400, legalError);
    const dup = () => page(400, "Bu e-posta ile zaten bir hesap var. Giriş yapabilir ya da şifrenizi unuttuysanız bizimle iletişime geçebilirsiniz.");
    if (pdb.getUserByEmail(db, values.email)) return dup();

    signupLimiter.fail(ip, t); // await'ten önce sayılır (eşzamanlı istekler sınırı aşmasın)
    const hash = await auth.hashPassword(pw);
    let userId, businessId;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (pdb.getUserByEmail(db, values.email)) {
        db.exec("ROLLBACK");
        signupLimiter.undo(ip, t);
        return dup();
      }
      businessId = yon.createBusiness(db, { name: values.business_name, sector: values.sector, status: "deneme", trialEndsMs: t + yon.TRIAL_MS, nowMs: t });
      userId = yon.createOwner(db, { email: values.email, passwordHash: hash, businessId, name: values.owner_name, phone: ph.phone, kvkkMs: t, nowMs: t });
      legal.recordAcceptances(db, { businessId, userId, context: "kayit", nowMs: t }); // hangi metnin hangi sürümü, ne zaman
      kurulum.markRequired(db, businessId); // yeni kayıt: kurulum sihirbazı açılır
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      signupLimiter.undo(ip, t);
      throw e;
    }
    log(`Yeni kayıt: işletme #${businessId} (${yon.SECTORS[values.sector].label}), deneme 3 gün`);
    startSession(r, userId, t);
    // Hesap adımı baştan tamam (%20): sihirbaz ilk adımla açılır
    return r.redirect("/panel/kurulum/adres?ok=hesap&d=0");
  }

  async function invite(r, { url, method, body, cookies, t }) {
    const token = method === "GET" ? url.searchParams.get("t") : body.t;
    const row = yon.findToken(db, "davet", token, t);
    const business = row && yon.getBusinessRow(db, row.business_id);
    if (!row || !business) {
      return r.send(404, views.messagePage("Bağlantı geçersiz", "Davet bağlantısı geçersiz, kullanılmış ya da süresi dolmuş. Yeni bağlantı için bizimle iletişime geçin.", { href: "/panel/giris", label: "Giriş sayfası" }));
    }
    if (method === "GET") return r.send(200, yv.invitePage({ csrf: ensurePre(cookies, r), token, businessName: business.name }));
    const pre = checkPre(cookies, body);
    if (!pre) return forbidden(r);
    const values = { owner_name: clean(body.owner_name, 80), email: clean(body.email, 120).toLowerCase() };
    const fail = (error) => r.send(400, yv.invitePage({ csrf: pre, token, businessName: business.name, values, error }));
    if (values.owner_name.length < 2 || values.owner_name.length > 80) return fail("Adınızı ve soyadınızı yazın.");
    if (!validEmail(values.email)) return fail("Geçerli bir e-posta adresi girin.");
    const pw = String(body.password || "");
    if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return fail("Şifre 10–200 karakter olmalı.");
    if (pw !== String(body.password2 || "")) return fail("Şifreler birbirini tutmuyor.");
    if (pdb.getUserByEmail(db, values.email)) return fail("Bu e-posta ile zaten bir hesap var.");
    const hash = await auth.hashPassword(pw);
    let userId;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!yon.consumeToken(db, row.token_hash, t)) {
        db.exec("ROLLBACK");
        return r.send(410, views.messagePage("Bağlantı kullanıldı", "Bu davet bağlantısı az önce kullanıldı.", { href: "/panel/giris", label: "Giriş yap" }));
      }
      if (pdb.getUserByEmail(db, values.email)) {
        db.exec("ROLLBACK");
        return fail("Bu e-posta ile zaten bir hesap var.");
      }
      userId = yon.createOwner(db, { email: values.email, passwordHash: hash, businessId: business.id, name: values.owner_name, nowMs: t });
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    log(`Davetle panel hesabı oluşturuldu (işletme #${business.id})`);
    startSession(r, userId, t);
    return r.redirect("/panel/randevular?m=davet");
  }

  // Personel daveti: hesap "personel" rolüyle ve personel kaydına bağlı açılır (yalnızca kendi takvimi)
  async function staffInvite(r, { url, method, body, cookies, t }) {
    const token = method === "GET" ? url.searchParams.get("t") : body.t;
    const row = yon.findToken(db, "personel", token, t);
    const business = row && yon.getBusinessRow(db, row.business_id);
    const staff = row && business && require("../staff").getStaff(db, business.id, row.staff_id);
    if (!row || !business || !staff || !staff.active) {
      return r.send(404, views.messagePage("Bağlantı geçersiz", "Davet bağlantısı geçersiz, kullanılmış ya da süresi dolmuş. İşletme sahibinden yeni bağlantı isteyin.", { href: "/panel/giris", label: "Giriş sayfası" }));
    }
    const page = (status, extra) => r.send(status, yv.invitePage({ csrf: extra.csrf, token, businessName: business.name, action: "/panel/personel-davet", staffName: staff.name, values: extra.values || { owner_name: staff.name }, error: extra.error }));
    if (method === "GET") return page(200, { csrf: ensurePre(cookies, r) });
    const pre = checkPre(cookies, body);
    if (!pre) return forbidden(r);
    const values = { owner_name: clean(body.owner_name, 80), email: clean(body.email, 120).toLowerCase() };
    const fail = (error) => page(400, { csrf: pre, values, error });
    if (values.owner_name.length < 2 || values.owner_name.length > 80) return fail("Adınızı ve soyadınızı yazın.");
    if (!validEmail(values.email)) return fail("Geçerli bir e-posta adresi girin.");
    const pw = String(body.password || "");
    if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return fail("Şifre 10–200 karakter olmalı.");
    if (pw !== String(body.password2 || "")) return fail("Şifreler birbirini tutmuyor.");
    if (pdb.getUserByEmail(db, values.email)) return fail("Bu e-posta ile zaten bir hesap var.");
    const pg = require("./personel-giris");
    if (pg.accountOf(db, business.id, staff.id)) return fail("Bu personelin zaten bir panel hesabı var.");
    const hash = await auth.hashPassword(pw);
    let userId;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!yon.consumeToken(db, row.token_hash, t)) {
        db.exec("ROLLBACK");
        return r.send(410, views.messagePage("Bağlantı kullanıldı", "Bu davet bağlantısı az önce kullanıldı.", { href: "/panel/giris", label: "Giriş yap" }));
      }
      if (pdb.getUserByEmail(db, values.email) || pg.accountOf(db, business.id, staff.id)) {
        db.exec("ROLLBACK");
        return fail("Bu e-posta ile ya da bu personel için zaten bir hesap var.");
      }
      userId = pg.createAccount(db, { email: values.email, passwordHash: hash, businessId: business.id, staffId: staff.id, name: values.owner_name, nowMs: t });
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    log(`Personel panel hesabı oluşturuldu (işletme #${business.id}, personel #${staff.id})`);
    startSession(r, userId, t);
    return r.redirect("/panel/randevular?m=davet");
  }

  async function reset(r, { url, method, body, cookies, t }) {
    const token = method === "GET" ? url.searchParams.get("t") : body.t;
    const row = yon.findToken(db, "sifre", token, t);
    const user = row && yon.getUserBasic(db, row.user_id);
    if (!row || !user) {
      return r.send(404, views.messagePage("Bağlantı geçersiz", "Şifre sıfırlama bağlantısı geçersiz, kullanılmış ya da süresi dolmuş. Yeni bağlantı için bizimle iletişime geçin.", { href: "/panel/giris", label: "Giriş sayfası" }));
    }
    if (method === "GET") return r.send(200, yv.resetPage({ csrf: ensurePre(cookies, r), token, email: user.email }));
    const pre = checkPre(cookies, body);
    if (!pre) return forbidden(r);
    const fail = (error) => r.send(400, yv.resetPage({ csrf: pre, token, email: user.email, error }));
    const pw = String(body.password || "");
    if (pw.length < auth.MIN_PASSWORD || pw.length > auth.MAX_PASSWORD) return fail("Şifre 10–200 karakter olmalı.");
    if (pw !== String(body.password2 || "")) return fail("Şifreler birbirini tutmuyor.");
    const hash = await auth.hashPassword(pw);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!yon.consumeToken(db, row.token_hash, t)) {
        db.exec("ROLLBACK");
        return r.send(410, views.messagePage("Bağlantı kullanıldı", "Bu bağlantı az önce kullanıldı.", { href: "/panel/giris", label: "Giriş yap" }));
      }
      pdb.setPassword(db, user.id, hash);
      yon.deleteAllSessions(db, user.id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    log(`Şifre sıfırlandı (kullanıcı #${user.id}), tüm oturumlar kapatıldı`);
    return r.redirect("/panel/giris?m=sifirlandi");
  }

  // ---- WhatsApp formu (Flow): WABA kimliği, kurulum ve yayınlama. Yalnızca yönetici; POST'larda CSRF router'da.
  const flowCfg = kit.flows || {};
  const kurulumInfo = (b) => ({ ...kurulum.status(db, pdb.getBusiness(db, b.id)), waPhone: b.wa_phone || "" });
  const flowInfo = (b) => ({ wabaId: b.waba_id || "", flowId: b.flow_id || "", status: b.flow_status || "", ready: !!(flowCfg.publicPem && flowCfg.graphToken) });

  async function flowAction(r, ctx, { id, action, body, t }) {
    const b = yon.getBusinessRow(db, id);
    if (!b) return r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/yonetim", label: "Yönetime dön" }));
    const back = `/panel/yonetim/isletmeler/${b.id}`;
    const result = (title, { ok, steps = [], validation = [], note = "" }) =>
      r.send(ok ? 200 : 400, yv.flowResultPage(ctx, { title, ok, steps, validation, note, backHref: back }));
    if (action === "waba") {
      const waba = String(body.waba_id || "").replace(/\s+/g, "");
      if (waba && !/^\d{5,30}$/.test(waba)) return result("WABA kimliği", { ok: false, steps: [{ label: "WABA kimliği", ok: false, detail: "Sadece rakamlardan oluşmalı (5–30 hane)." }] });
      flows.setWaba(db, b.id, waba);
      log(`Yönetim: işletme #${b.id} WABA kimliği güncellendi`);
      return r.redirect(`${back}?f=waba`);
    }
    if (!flowCfg.publicPem) return result("WhatsApp formu", { ok: false, steps: [{ label: "Şifreleme anahtarı", ok: false, detail: "Sunucuda form anahtarı oluşturulamadı; kayıtlara bakın." }] });
    if (action === "kur") {
      const res = await flows.setupFlow({ business: b, token: flowCfg.graphToken, publicPem: flowCfg.publicPem, endpointUri: flowCfg.endpointUri, base: flowCfg.graphBase, fetch: flowCfg.graphFetch });
      if (res.flowId) flows.setFlow(db, b.id, { flowId: res.flowId, status: "draft", nowMs: t });
      log(`Yönetim: işletme #${b.id} WhatsApp formu kurulumu ${res.ok ? "tamam" : "hatalı"}`);
      return result("WhatsApp formu kurulumu", {
        ...res,
        note: res.ok ? "Form taslak olarak hazır. Bot şimdiden test için taslak formu gönderir; müşterilere açmak için Yayınla'ya basın." : "",
      });
    }
    // yayinla
    if (!b.flow_id || b.flow_status !== "draft") return result("Yayınla", { ok: false, steps: [{ label: "Yayınlama", ok: false, detail: "Yayınlanacak taslak form yok. Önce \"WhatsApp formunu kur\" düğmesine basın." }] });
    if (body.onay !== "1") return result("Yayınla", { ok: false, steps: [{ label: "Onay", ok: false, detail: "Yayınlama geri alınamaz. Onay kutusunu işaretleyip tekrar deneyin." }] });
    const p = await flows.publishFlow({ flowId: b.flow_id, token: flowCfg.graphToken, base: flowCfg.graphBase, fetch: flowCfg.graphFetch });
    if (!p.ok) return result("Yayınla", { ok: false, steps: [{ label: "Yayınlama", ok: false, detail: p.detail }] });
    flows.setFlow(db, b.id, { flowId: b.flow_id, status: "published", nowMs: t });
    log(`Yönetim: işletme #${b.id} WhatsApp formu yayınlandı`);
    return r.redirect(`${back}?f=yayinlandi`);
  }

  // ---- Yönetim (yalnızca yönetici; router rolü kontrol eder)
  function adminRoute(r, ctx, { path, url, method, body, t }) {
    const notFound = () => r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/yonetim", label: "Yönetime dön" }));
    let mm;
    if (path === "/panel/yonetim" && method === "GET") {
      const flash = url && url.searchParams.get("m") === "silindi" ? "İşletme ve tüm verileri silindi. Silmeden önce veritabanının yedeği alındı." : null;
      return r.send(200, yv.adminHome(ctx, { businesses: yon.listBusinessesAdmin(db, t), kurucuLeft: yon.kurucuLeft(db), nowMs: t, flash }));
    }
    if (path === "/panel/yonetim/isletmeler/yeni") {
      if (method === "GET") {
        const values = { status: "deneme", plan: "baslangic", billing_period: "aylik", sector: "kuafor", trial_date: yv.isoDate(t + yon.TRIAL_MS), trial_time: hhmmOf(t + yon.TRIAL_MS) };
        return r.send(200, yv.businessNewPage(ctx, { values, kurucuLeft: yon.kurucuLeft(db) }));
      }
      const v = validateBusinessForm(db, body, { nowMs: t });
      if (v.error) return r.send(400, yv.businessNewPage(ctx, { values: v.values, error: v.error, kurucuLeft: yon.kurucuLeft(db) }));
      const b = v.business;
      const id = yon.createBusiness(db, {
        name: b.name,
        sector: b.sector,
        phoneNumberId: b.phone_number_id,
        status: b.status,
        plan: b.plan,
        billingPeriod: b.billing_period,
        kurucu: b.kurucu,
        trialEndsMs: b.trial_ends_ms,
        nowMs: t,
      });
      log(`Yönetim: işletme #${id} oluşturuldu`);
      return r.redirect(`/panel/yonetim/isletmeler/${id}?m=olustu`);
    }
    if ((mm = /^\/panel\/yonetim\/isletmeler\/(\d{1,12})$/.exec(path))) {
      const current = yon.getBusinessRow(db, Number(mm[1]));
      if (!current) return notFound();
      const users = yon.listUsersOf(db, current.id);
      if (method === "GET") {
        const m = url && url.searchParams.get("m");
        const flash = m === "olustu" ? "İşletme oluşturuldu." : m === "kaydedildi" ? "Değişiklikler kaydedildi." : null;
        const fm = url && url.searchParams.get("f");
        const fflash = fm === "waba" ? "WABA kimliği kaydedildi." : fm === "yayinlandi" ? "WhatsApp formu yayınlandı." : null;
        const km = url && url.searchParams.get("k");
        const kflash = km === "tamam" ? "Kurulum tamamlandı sayıldı." : km === "numara" ? "Bot numarası kaydedildi." : null;
        const kerr = km === "hatali" ? "Bot numarası geçersiz. Örnek: 0532 123 45 67" : null;
        const canDelete = current.id !== ctx.business.id && !users.some((u) => u.role === "admin");
        return r.send(200, yv.businessEditPage(ctx, { id: current.id, values: formValuesOf(current), kurucuLeft: yon.kurucuLeft(db), users, flash: flash || fflash || kflash, error: kerr, flow: flowInfo(current), kurulum: kurulumInfo(current), canDelete }));
      }
      const v = validateBusinessForm(db, body, { current, nowMs: t });
      if (v.error) return r.send(400, yv.businessEditPage(ctx, { id: current.id, values: v.values, error: v.error, kurucuLeft: yon.kurucuLeft(db), users, flow: flowInfo(current), kurulum: kurulumInfo(current) }));
      yon.updateBusinessAdmin(db, current.id, v.business);
      db.prepare("UPDATE businesses SET paid_until_ms = ? WHERE id = ?").run(v.business.paid_until_ms, current.id);
      log(`Yönetim: işletme #${current.id} güncellendi (durum ${v.business.status}, paket ${v.business.plan})`);
      return r.redirect(`/panel/yonetim/isletmeler/${current.id}?m=kaydedildi`);
    }
    // İşletmeyi sil: onay sayfasında adı birebir yazılır; önce yedek, sonra tek işlemde tüm veriler
    if ((mm = /^\/panel\/yonetim\/isletmeler\/(\d{1,12})\/sil$/.exec(path))) {
      const b = yon.getBusinessRow(db, Number(mm[1]));
      if (!b) return notFound();
      const page = (status, error = null) => r.send(status, yv.deletePage(ctx, { business: b, error }));
      if (b.id === ctx.business.id) return page(400, "Kendi işletmenizi silemezsiniz.");
      if (yon.listUsersOf(db, b.id).some((u) => u.role === "admin")) return page(400, "Yönetici hesabı olan bir işletme silinemez. Önce yöneticiyi başka bir işletmeye taşıyın.");
      if (method === "GET") return page(200);
      if (method !== "POST") return notFound();
      if (String(body.onay_adi ?? "") !== b.name) return page(400, "İşletme adı eşleşmiyor. Silmek için adı büyük-küçük harf ve boşluklar dahil aynen yazın.");
      const res = sil.deleteBusiness(db, b.id, { dbPath: kit.dbPath, nowMs: t });
      if (!res.ok) {
        log(`İşletme silinemedi: id=${b.id}`);
        return page(500, "İşletme silinemedi, hiçbir veri değişmedi. Yedek alınamamış olabilir; sunucu kayıtlarına bakın.");
      }
      log(`İşletme silindi: id=${b.id}`);
      return r.redirect("/panel/yonetim?m=silindi");
    }
    if ((mm = /^\/panel\/yonetim\/isletmeler\/(\d{1,12})\/form\/(waba|kur|yayinla)$/.exec(path)) && method === "POST") {
      return flowAction(r, ctx, { id: Number(mm[1]), action: mm[2], body, t });
    }
    if ((mm = /^\/panel\/yonetim\/isletmeler\/(\d{1,12})\/kurulum$/.exec(path)) && method === "POST") {
      const b = yon.getBusinessRow(db, Number(mm[1]));
      if (!b) return notFound();
      if (body.islem === "tamam") {
        kurulum.stamp(db, b.id, "kurulum_bitti_ms", t);
        log(`Yönetim: işletme #${b.id} kurulumu tamamlandı sayıldı`);
        return r.redirect(`/panel/yonetim/isletmeler/${b.id}?k=tamam`);
      }
      // Botun WhatsApp numarası (sihirbazın "WhatsApp'ta dene" düğmesi için); boş: kaldır
      const input = String(body.wa_phone || "").trim();
      const ph = input ? notify.normalizeOwnerPhone(input) : { phone: null };
      if (ph.error) return r.redirect(`/panel/yonetim/isletmeler/${b.id}?k=hatali`);
      kurulum.setWaPhone(db, b.id, ph.phone);
      log(`Yönetim: işletme #${b.id} bot numarası güncellendi`);
      return r.redirect(`/panel/yonetim/isletmeler/${b.id}?k=numara`);
    }
    if ((mm = /^\/panel\/yonetim\/isletmeler\/(\d{1,12})\/davet$/.exec(path)) && method === "POST") {
      const b = yon.getBusinessRow(db, Number(mm[1]));
      if (!b) return notFound();
      const { token, expiresMs } = yon.issueToken(db, { kind: "davet", businessId: b.id, nowMs: t });
      log(`Yönetim: işletme #${b.id} için davet bağlantısı oluşturuldu`);
      return r.send(200, yv.linkPage(ctx, { title: `${b.name} · sahip daveti`, link: `${kit.base}/panel/davet?t=${token}`, expiresMs, note: "Önceki kullanılmamış davet bağlantısı geçersiz oldu.", backHref: `/panel/yonetim/isletmeler/${b.id}` }));
    }
    if ((mm = /^\/panel\/yonetim\/kullanicilar\/(\d{1,12})\/sifre$/.exec(path)) && method === "POST") {
      const u = yon.getUserBasic(db, Number(mm[1]));
      if (!u) return notFound();
      const { token, expiresMs } = yon.issueToken(db, { kind: "sifre", userId: u.id, nowMs: t });
      log(`Yönetim: kullanıcı #${u.id} için şifre sıfırlama bağlantısı oluşturuldu`);
      return r.send(200, yv.linkPage(ctx, { title: `${u.email} · şifre sıfırlama`, link: `${kit.base}/panel/sifre-sifirla?t=${token}`, expiresMs, note: "Kullanıldığında kullanıcının tüm oturumları kapanır.", backHref: `/panel/yonetim/isletmeler/${u.business_id}` }));
    }
    return notFound();
  }

  return { publicRoute, adminRoute, allowedWhenBlocked };
}

module.exports = { createYonetim, FLASH, allowedWhenBlocked, validateBusinessForm };
