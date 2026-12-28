// Panelden PayTR ile abonelik ödemesi (uçtan uca, ağ yok: PayTR token isteği taklit edilir):
// abonelik sayfası, sözleşme onayı, token isteği, iframe ve CSP, bildirim (doğru/yanlış özet, bilinmeyen sipariş,
// tekrar, başarısız), sonuç sayfaları, kiracı sınırı, CSRF, indirim kodu, süresi biten deneme, yönetici sayfaları.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const yon = require("../src/yonetim");
const indirim = require("../src/indirim");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 23, "10:00");
const DAY = 24 * 3600 * 1000;
const PASSWORD = "cok-gizli-sifre-123";
const CFG = { merchantId: "999001", merchantKey: "test-anahtar", merchantSalt: "test-tuz", testMode: "1", debug: "0" };

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  async req(method, p, form, headers = {}) {
    const h = { ...headers };
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    let body;
    if (form) { h["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const res = await fetch(this.base + p, { method, headers: h, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/Max-Age=0/.test(c) || !nv.slice(i + 1)) delete this.jar[nv.slice(0, i)];
      else this.jar[nv.slice(0, i)] = nv.slice(i + 1);
    }
    return { status: res.status, location: res.headers.get("location"), headers: res.headers, text: await res.text() };
  }
  get(p) { return this.req("GET", p); }
  async csrf(p) {
    const m = /name="csrf" value="([0-9a-f]+)"/.exec((await this.get(p)).text);
    assert.ok(m, `csrf yok: ${p}`);
    return m[1];
  }
  async submit(page, action, form = {}) { return this.req("POST", action, { ...form, csrf: await this.csrf(page) }); }
}

const sign = (oid, status, total, cfg = CFG) => crypto.createHmac("sha256", cfg.merchantKey).update(oid + cfg.merchantSalt + status + total).digest("base64");

async function start({ paytr = CFG, status = "deneme", trialEnds = NOW + 2 * DAY, tokenReply = null } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Yönetici İşletmesi");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const C = db_.seedDemoBusiness(db, "333", "Kuaför C");
  for (const id of [B, C]) db.prepare("UPDATE businesses SET status = ?, trial_ends_ms = ?, address = 'Fatih Mah. Örnek Sk. 1, Kütahya' WHERE id = ?").run(status, trialEnds, id);
  const clock = { t: NOW };
  const logs = [];
  const tokenCalls = [];
  const fakeFetch = async (url, init) => {
    tokenCalls.push({ url, form: Object.fromEntries(new URLSearchParams(init.body)) });
    const reply = tokenReply || { status: "success", token: "tok" + tokenCalls.length };
    return { ok: true, json: async () => reply };
  };
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test", paytr, fetch: fakeFetch });
  const server = http.createServer((req, res) => (req.url.startsWith("/odeme/paytr/bildirim") ? panel.paytrCallback(req, res) : panel.handle(req, res)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = new Client(base);
  await admin.req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  const auth = require("../src/panel/auth");
  const login = async (email, bid) => {
    yon.createOwner(db, { email, passwordHash: await auth.hashPassword(PASSWORD), businessId: bid, name: "Ayşe Örnek", phone: "905550000000", nowMs: NOW });
    const c = new Client(base);
    const r = await c.req("POST", "/panel/giris", { csrf: await c.csrf("/panel/giris"), email, password: PASSWORD });
    assert.equal(r.status, 303);
    return c;
  };
  const owner = await login("sahip@ornek.com", B);
  const other = await login("diger@ornek.com", C);
  const row = (id = B) => db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
  const pays = (id = B) => db.prepare("SELECT * FROM abonelik_odemeleri WHERE isletme_id = ? ORDER BY id").all(id);
  const notify = (form) => fetch(base + "/odeme/paytr/bildirim", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() }).then(async (r) => ({ status: r.status, text: await r.text(), type: r.headers.get("content-type") }));
  return { db, A, B, C, clock, logs, tokenCalls, owner, other, admin, base, row, pays, notify, close: () => new Promise((res) => server.close(res)) };
}

const pay = (e, form = {}) => e.owner.submit("/panel/abonelik", "/panel/odeme/baslat", { paket: "profesyonel", onay: "1", ...form });

test("ortam değişkeni yoksa ödeme tamamen gizli: eski metin, ödeme adresleri ve bildirim 404", async () => {
  const e = await start({ paytr: null });
  try {
    const page = await e.owner.get("/panel/abonelik");
    assert.match(page.text, /Ödeme sistemi yakında/);
    assert.doesNotMatch(page.text, /İndirim kodu|Paketi seç ve öde|odeme\/baslat/);
    assert.doesNotMatch(page.text, /İlk 20|ömür boyu/);
    assert.equal((await e.owner.submit("/panel/abonelik", "/panel/odeme/baslat", { paket: "baslangic", onay: "1" })).status, 404);
    assert.equal((await e.owner.get("/panel/odeme/sonuc?s=X")).status, 404);
    assert.equal((await e.notify({ merchant_oid: "X", status: "success", total_amount: "1", hash: "x" })).status, 404);
    assert.equal(e.tokenCalls.length, 0);
  } finally {
    await e.close();
  }
});

test("abonelik sayfası: 3 paket, KDV ve toplam, sözleşme onayı, plan değişikliği notu", async () => {
  const e = await start();
  try {
    const t = (await e.owner.get("/panel/abonelik")).text;
    assert.match(t, /Paketi seç ve öde/);
    for (const s of ["399,00", "79,80", "478,80", "899,00", "179,80", "1.078,80", "1.899,00", "379,80", "2.278,80"]) assert.ok(t.includes(s), s);
    assert.match(t, /Mesafeli Satış Sözleşmesi<\/a> ve <a[^>]*>Ön Bilgilendirme Formu<\/a>'nu okudum, onaylıyorum\./);
    assert.match(t, /href="https:\/\/dijitalsekreterim\.com\.tr\/mesafeli-satis\.html"/);
    assert.match(t, /href="https:\/\/dijitalsekreterim\.com\.tr\/on-bilgilendirme\.html"/);
    assert.match(t, /name="onay" value="1" required/);
    assert.match(t, /kalan günler için fark/i);
    assert.match(t, /İndirim kodu/);
    assert.match(t, /Ödeme geçmişi/);
  } finally {
    await e.close();
  }
});

test("ödeme başlat: onay zorunlu; tutar sunucuda hesaplanır, tarayıcıdan gelen tutar yok sayılır; iframe ve CSP", async () => {
  const e = await start();
  try {
    const noAgree = await pay(e, { onay: "" });
    assert.equal(noAgree.status, 400);
    assert.match(noAgree.text, /Devam etmek için Mesafeli Satış Sözleşmesi ve Ön Bilgilendirme Formu/);
    assert.equal(e.tokenCalls.length, 0);
    const r = await pay(e, { paket: "baslangic", payment_amount: "1", tutar: "1", total_kurus: "1" });
    assert.equal(r.status, 200);
    assert.equal(e.tokenCalls.length, 1);
    const f = e.tokenCalls[0].form;
    assert.equal(f.payment_amount, "47880");
    assert.equal(f.email, "sahip@ornek.com");
    assert.equal(f.user_name, "Ayşe Örnek");
    assert.match(f.merchant_oid, /^DS\d+T[A-Z0-9]+$/);
    assert.equal(f.merchant_ok_url, `https://ornek.test/panel/odeme/sonuc?s=${f.merchant_oid}`);
    assert.equal(f.merchant_fail_url, `https://ornek.test/panel/odeme/hata?s=${f.merchant_oid}`);
    assert.equal(JSON.parse(Buffer.from(f.user_basket, "base64").toString())[0][1], "478.80");
    assert.match(r.text, /src="https:\/\/www\.paytr\.com\/odeme\/guvenli\/tok1"/);
    assert.match(r.text, /iframeResizer\.min\.js/);
    const csp = r.headers.get("content-security-policy");
    // 3D Secure'da iframe, kartın bankasının sayfasına gider: alan adı bankaya göre değişir
    assert.match(csp, /frame-src 'self' https:;/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self' https:\/\/www\.paytr\.com/);
    const p = e.pays()[0];
    assert.deepEqual([p.status, p.total_kurus, p.net_kurus, p.kdv_kurus, p.merchant_oid], ["bekliyor", 47880, 39900, 7980, f.merchant_oid]);
    assert.equal(e.row().status, "deneme", "abonelik yalnızca bildirimle değişir");
    const acc = e.db.prepare("SELECT kind, version, action, context FROM legal_acceptances WHERE business_id = ? AND context = 'odeme' ORDER BY id").all(e.B).map((x) => ({ ...x }));
    assert.deepEqual(acc.map((a) => [a.kind, a.action]), [["mesafeli_satis", "kabul"], ["on_bilgilendirme", "kabul"]]);
    // Diğer panel sayfaları PayTR'ye izin vermez
    assert.doesNotMatch((await e.owner.get("/panel/randevular")).headers.get("content-security-policy"), /paytr/);
    // Kayıtlarda e-posta, ad, telefon, token yok
    const all = e.logs.join("\n");
    for (const s of ["sahip@ornek.com", "Ayşe", "905550000000", "tok1"]) assert.ok(!all.includes(s), s);
  } finally {
    await e.close();
  }
});

test("token isteği hatası: kibar Türkçe mesaj, kayıt başarısız olarak kapanır", async () => {
  const e = await start({ tokenReply: { status: "failed", reason: "user_ip hatali" } });
  try {
    const r = await pay(e);
    assert.equal(r.status, 502);
    assert.match(r.text, /Ödeme sayfası şu an açılamadı/);
    assert.doesNotMatch(r.text, /user_ip hatali/, "PAYTR_DEBUG kapalıyken PayTR'nin hata metni gösterilmez");
    assert.equal(e.pays()[0].status, "basarisiz");
  } finally {
    await e.close();
  }
});

test("bildirim: doğru özet abonelği uzatır ve düz 'OK' döner; tekrar gelen bildirim süreyi iki kez uzatmaz", async () => {
  const e = await start();
  try {
    await pay(e);
    const oid = e.tokenCalls[0].form.merchant_oid;
    const good = { merchant_oid: oid, status: "success", total_amount: "107880", hash: sign(oid, "success", "107880"), payment_type: "card", currency: "TL", payment_amount: "107880", test_mode: "1" };
    const r1 = await e.notify(good);
    assert.deepEqual([r1.status, r1.text], [200, "OK"]);
    assert.match(r1.type, /^text\/plain/);
    const end = localToMs(2027, 1, 25, "10:00"); // deneme 25 Aralık 10:00'da bitiyordu
    assert.deepEqual([e.row().status, e.row().plan, e.row().paid_until_ms], ["aktif", "profesyonel", end]);
    const r2 = await e.notify(good);
    assert.deepEqual([r2.status, r2.text], [200, "OK"]);
    assert.equal(e.row().paid_until_ms, end);
    assert.equal(e.pays()[0].status, "odendi");
    // Sonuç sayfası ve durum: yalnızca kendi siparişi
    const st = await e.owner.get(`/panel/odeme/durum?s=${oid}`);
    assert.equal(JSON.parse(st.text).durum, "odendi");
    assert.equal((await e.other.get(`/panel/odeme/durum?s=${oid}`)).status, 404);
    assert.equal((await e.other.get(`/panel/odeme/sonuc?s=${oid}`)).status, 404);
    assert.equal((await e.other.get(`/panel/odeme/hata?s=${oid}`)).status, 404);
    assert.equal((await e.other.get("/panel/odeme/durum?s=<script>")).status, 404);
    const ok = await e.owner.get(`/panel/odeme/sonuc?s=${oid}`);
    assert.match(ok.text, /Ödemeniz alınıyor/);
    assert.match(ok.text, /data-odeme-durum="/);
    assert.match(ok.headers.get("content-security-policy"), /frame-ancestors 'self'/);
    // Ödeme geçmişi
    const hist = (await e.owner.get("/panel/abonelik")).text;
    assert.ok(hist.includes(oid));
    assert.match(hist, /Ödendi/);
    assert.ok(!e.logs.join("\n").includes(good.hash), "özet kayda yazılmaz");
  } finally {
    await e.close();
  }
});

test("bildirim: yanlış özet ve bilinmeyen sipariş 400, süreç düşmez; başarısız ödeme kaydı işaretler", async () => {
  const e = await start();
  try {
    await pay(e);
    const oid = e.tokenCalls[0].form.merchant_oid;
    const bad = await e.notify({ merchant_oid: oid, status: "success", total_amount: "107880", hash: sign(oid, "success", "107880", { ...CFG, merchantSalt: "baska" }) });
    assert.equal(bad.status, 400);
    assert.equal(e.row().status, "deneme");
    const unknown = await e.notify({ merchant_oid: "DS0TYOK", status: "success", total_amount: "1", hash: sign("DS0TYOK", "success", "1") });
    assert.equal(unknown.status, 400);
    assert.equal((await e.notify({})).status, 400);
    assert.ok(e.logs.some((l) => /PayTR bildirimi reddedildi: ozet_gecersiz/.test(l)));
    assert.ok(e.logs.some((l) => /PayTR bildirimi reddedildi: siparis_yok/.test(l)));
    const failed = await e.notify({ merchant_oid: oid, status: "failed", total_amount: "107880", hash: sign(oid, "failed", "107880"), failed_reason_code: "6", failed_reason_msg: "Ödeme zaman aşımına uğradı" });
    assert.deepEqual([failed.status, failed.text], [200, "OK"]);
    assert.deepEqual([e.pays()[0].status, e.pays()[0].failed_reason], ["basarisiz", "Ödeme zaman aşımına uğradı"]);
    assert.equal(e.row().status, "deneme");
    assert.equal(JSON.parse((await e.owner.get(`/panel/odeme/durum?s=${oid}`)).text).durum, "basarisiz");
    assert.match((await e.owner.get(`/panel/odeme/hata?s=${oid}`)).text, /Ödeme tamamlanamadı/);
  } finally {
    await e.close();
  }
});

test("CSRF: panel ödeme ve yönetici POST'ları anahtarsız reddedilir", async () => {
  const e = await start();
  try {
    for (const [c, p, f] of [
      [e.owner, "/panel/odeme/baslat", { paket: "baslangic", onay: "1" }],
      [e.owner, "/panel/abonelik/indirim", { kod: "X" }],
      [e.admin, "/panel/yonetim/indirim-kodlari/yeni", { kod: "DENEME1", tur: "yuzde", deger: "10" }],
      [e.admin, "/panel/yonetim/odemeler/havale", { isletme: "2", paket: "baslangic", ay: "1" }],
    ]) {
      const r = await c.req("POST", p, { ...f, csrf: "0".repeat(64) });
      assert.equal(r.status, 403, p);
    }
    assert.equal(e.tokenCalls.length, 0);
    assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM discount_codes").get().n, 0);
  } finally {
    await e.close();
  }
});

test("süresi biten deneme: panel görüntüleme modunda ama abonelik sayfası açılır ve ödeme yapılabilir", async () => {
  const e = await start({ trialEnds: NOW - DAY });
  try {
    assert.equal((await e.owner.get("/panel/hizmetler/yeni")).location, "/panel/abonelik");
    const page = await e.owner.get("/panel/abonelik");
    assert.equal(page.status, 200);
    assert.match(page.text, /Paketi seç ve öde/);
    const r = await pay(e, { paket: "baslangic" });
    assert.equal(r.status, 200);
    const oid = e.tokenCalls[0].form.merchant_oid;
    await e.notify({ merchant_oid: oid, status: "success", total_amount: "47880", hash: sign(oid, "success", "47880") });
    assert.equal(e.row().paid_until_ms, localToMs(2027, 1, 23, "10:00"));
    assert.equal((await e.owner.get("/panel/hizmetler/yeni")).status, 200);
  } finally {
    await e.close();
  }
});

test("askıdaki işletme ödeme formu görmez, ödeme başlatamaz", async () => {
  const e = await start({ status: "askida" });
  try {
    const page = await e.owner.get("/panel/abonelik");
    assert.doesNotMatch(page.text, /odeme\/baslat/);
    assert.match(page.text, /bizimle iletişime geçin/);
    const r = await pay(e);
    assert.equal(r.status, 403);
    assert.equal(e.tokenCalls.length, 0);
  } finally {
    await e.close();
  }
});

test("üst uyarı: denemenin son günü ve bir gün önce öde düğmesi; ödeme süresi geçince ek süre uyarısı", async () => {
  const e = await start({ trialEnds: localToMs(2026, 12, 24, "18:00") });
  try {
    let t = (await e.owner.get("/panel/randevular")).text;
    assert.match(t, /Deneme süreniz yarın bitiyor/);
    assert.match(t, /href="\/panel\/abonelik">Paketi seç ve öde/);
    e.clock.t = localToMs(2026, 12, 24, "09:00");
    t = (await e.owner.get("/panel/randevular")).text;
    assert.match(t, /Deneme süreniz bugün 18:00'de bitiyor/);
    e.db.prepare("UPDATE businesses SET status = 'aktif', odeme_takibi = 1, paid_until_ms = ? WHERE id = ?").run(localToMs(2026, 12, 23, "09:00"), e.B);
    t = (await e.owner.get("/panel/randevular")).text;
    assert.match(t, /Ödenen döneminiz 23 Aralık/);
    assert.match(t, /2 gün içinde/);
  } finally {
    await e.close();
  }
});

test("indirim kodu: Uygula üstü çizili fiyatı ve yeni toplamı gösterir; hatalar Türkçe; kod ödemeye taşınır", async () => {
  const e = await start();
  try {
    indirim.create(e.db, { code: "YENI2027", kind: "yuzde", value: 30, months: 3, maxUses: 20, expiresMs: null, oncePerBusiness: true }, NOW);
    indirim.create(e.db, { code: "ESKIKOD", kind: "yuzde", value: 10, months: 1, maxUses: null, expiresMs: NOW - 1, oncePerBusiness: true }, NOW);
    const bad = await e.owner.submit("/panel/abonelik", "/panel/abonelik/indirim", { kod: "yok" });
    assert.match(bad.text, /Kod geçersiz/);
    assert.match((await e.owner.submit("/panel/abonelik", "/panel/abonelik/indirim", { kod: "eskikod" })).text, /Kodun süresi dolmuş/);
    const ok = await e.owner.submit("/panel/abonelik", "/panel/abonelik/indirim", { kod: " yenİ2027 " });
    assert.match(ok.text, /<s>899,00 TL<\/s>/);
    assert.match(ok.text, /755,16/); // 629,30 + 125,86 KDV
    assert.match(ok.text, /name="kod" value="YENI2027"/);
    const r = await e.owner.submit("/panel/abonelik", "/panel/odeme/baslat", { paket: "profesyonel", onay: "1", kod: "YENI2027" });
    assert.equal(r.status, 200);
    assert.equal(e.tokenCalls[0].form.payment_amount, "75516");
    assert.equal(e.pays()[0].discount_code, "YENI2027");
  } finally {
    await e.close();
  }
});

test("yönetici: indirim kodu oluştur, düzenle, pasifleştir; liste kullanım sayısını gösterir; sahip göremez", async () => {
  const e = await start();
  try {
    assert.equal((await e.owner.get("/panel/yonetim/indirim-kodlari")).status, 404);
    const home = await e.admin.get("/panel/yonetim");
    assert.match(home.text, /href="\/panel\/yonetim\/indirim-kodlari"/);
    assert.match(home.text, /href="\/panel\/yonetim\/odemeler"/);
    const bad = await e.admin.submit("/panel/yonetim/indirim-kodlari/yeni", "/panel/yonetim/indirim-kodlari/yeni", { kod: "yeni2027", tur: "yuzde", deger: "150" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /1 ile 100/);
    const r = await e.admin.submit("/panel/yonetim/indirim-kodlari/yeni", "/panel/yonetim/indirim-kodlari/yeni", {
      kod: "yeni2027", tur: "yuzde", deger: "30", ay: "3", limit: "20", son_tarih: "2027-01-31", isletme_basina: "1",
    });
    assert.equal(r.status, 303);
    const c = indirim.findByCode(e.db, "YENI2027");
    assert.deepEqual([c.kind, c.value, c.months, c.max_uses, c.once_per_business, c.expires_ms], ["yuzde", 30, 3, 20, 1, localToMs(2027, 1, 31, "23:59")]);
    const dup = await e.admin.submit("/panel/yonetim/indirim-kodlari/yeni", "/panel/yonetim/indirim-kodlari/yeni", { kod: "YENİ2027", tur: "sabit", deger: "50" });
    assert.match(dup.text, /Bu kod zaten var/);
    const ed = await e.admin.submit(`/panel/yonetim/indirim-kodlari/${c.id}`, `/panel/yonetim/indirim-kodlari/${c.id}`, { tur: "sabit", deger: "50,50", ay: "suresiz", limit: "" });
    assert.equal(ed.status, 303);
    const c2 = indirim.get(e.db, c.id);
    assert.deepEqual([c2.kind, c2.value, c2.months, c2.max_uses, c2.once_per_business], ["sabit", 5050, null, null, 0]);
    const off = await e.admin.submit("/panel/yonetim/indirim-kodlari", `/panel/yonetim/indirim-kodlari/${c.id}/durum`, { aktif: "0" });
    assert.equal(off.status, 303);
    assert.equal(indirim.get(e.db, c.id).active, 0);
    const list = await e.admin.get("/panel/yonetim/indirim-kodlari");
    assert.match(list.text, /YENI2027/);
    assert.match(list.text, /0 \/ sınırsız|Kullanım/);
  } finally {
    await e.close();
  }
});

test("yönetici: havale kaydı dönemi uzatır; Ödemeler listesi duruma göre süzülür, bu ayın toplamları", async () => {
  const e = await start();
  try {
    assert.equal((await e.owner.get("/panel/yonetim/odemeler")).status, 404);
    assert.equal((await e.owner.submit("/panel/abonelik", "/panel/yonetim/odemeler/havale", { isletme: String(e.B), paket: "isletme", ay: "12" })).status, 404);
    assert.equal(e.row(e.B).paid_until_ms, null, "sahip kendine havale kaydı giremez");
    const r = await e.admin.submit("/panel/yonetim/odemeler", "/panel/yonetim/odemeler/havale", { isletme: String(e.C), paket: "isletme", ay: "1", tutar: "", not: "Dekont" });
    assert.equal(r.status, 303);
    const c = e.row(e.C);
    assert.deepEqual([c.status, c.plan, c.odeme_takibi], ["aktif", "isletme", 1]);
    assert.equal(c.paid_until_ms, localToMs(2027, 1, 25, "10:00"));
    await pay(e); // bekleyen PayTR ödemesi
    const list = await e.admin.get("/panel/yonetim/odemeler");
    assert.match(list.text, /Havale \/ EFT/);
    assert.match(list.text, /Kuaför C/);
    assert.match(list.text, /2\.278,80/);
    assert.match(list.text, /1\.899,00/); // net
    assert.match(list.text, /379,80/); // KDV
    const only = await e.admin.get("/panel/yonetim/odemeler?durum=bekliyor");
    assert.doesNotMatch(only.text, /<td>Kuaför C<\/td>/);
    assert.match(only.text, /<td>Kuaför B<\/td>/);
    assert.match(list.text, /Bu ay/);
    const badBiz = await e.admin.submit("/panel/yonetim/odemeler", "/panel/yonetim/odemeler/havale", { isletme: "9999", paket: "isletme", ay: "1" });
    assert.equal(badBiz.status, 400);
  } finally {
    await e.close();
  }
});

test("yıllık ödeme panelden: fiyatlar sayfada, PayTR'ye 10 aylık tutar gider, bildirimle 12 ay uzar; hatalı dönem reddedilir", async () => {
  const e = await start({ trialEnds: NOW - DAY });
  try {
    const t = (await e.owner.get("/panel/abonelik")).text;
    for (const s of ["4.788,00", "10.788,00", "22.788,00", "2 ay bedava"]) assert.ok(t.includes(s), s);
    assert.match(t, /name="donem" value="aylik" checked/);
    const bad = await pay(e, { donem: "omurboyu" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /ödeme dönemi seçin/);
    assert.equal(e.tokenCalls.length, 0);
    const r = await pay(e, { paket: "baslangic", donem: "yillik" });
    assert.equal(r.status, 200);
    assert.match(r.text, /1 yıl · Toplam <b>4\.788,00 TL/);
    const f = e.tokenCalls[0].form;
    assert.equal(f.payment_amount, "478800");
    assert.match(JSON.parse(Buffer.from(f.user_basket, "base64").toString())[0][0], /1 yıl/);
    const n = await e.notify({ merchant_oid: f.merchant_oid, status: "success", total_amount: "478800", hash: sign(f.merchant_oid, "success", "478800"), test_mode: "1" });
    assert.equal(n.text, "OK");
    assert.deepEqual([e.row().paid_until_ms, e.row().billing_period], [localToMs(2027, 12, 23, "10:00"), "yillik"]);
  } finally {
    await e.close();
  }
});

test("telefonu ya da adresi kayıtlı olmayan hesapta ödeme formu bunları ister; PayTR'ye boş ya da '-' gitmez", async () => {
  const e = await start();
  try {
    assert.doesNotMatch((await e.owner.get("/panel/abonelik")).text, /name="telefon"|name="adres"/, "kayıtlıysa tekrar sorulmaz");
    e.db.prepare("UPDATE panel_users SET phone = NULL WHERE email = 'sahip@ornek.com'").run();
    e.db.prepare("UPDATE businesses SET address = 'yok' WHERE id = ?").run(e.B); // kullanılamayacak kadar kısa
    const t = (await e.owner.get("/panel/abonelik")).text;
    assert.match(t, /name="telefon"/);
    assert.match(t, /name="adres"/);
    for (const [form, msg] of [
      [{}, /Cep telefonunuzu girin/],
      [{ telefon: "123", adres: "Örnek Mah. 1, Kütahya" }, /Telefon numarası geçersiz/],
      [{ telefon: "0555 000 00 01", adres: "x" }, /Adresinizi yazın/],
    ]) {
      const r = await pay(e, form);
      assert.equal(r.status, 400);
      assert.match(r.text, msg);
    }
    assert.equal(e.tokenCalls.length, 0);
    assert.equal(e.pays().length, 0, "eksik bilgiyle sipariş açılmaz");
    assert.equal((await pay(e, { telefon: "0555 000 00 01", adres: "Örnek Mah. 1, Kütahya" })).status, 200);
    const f = e.tokenCalls[0].form;
    assert.deepEqual([f.user_phone, f.user_address], ["905550000001", "Örnek Mah. 1, Kütahya"]);
    assert.equal(e.db.prepare("SELECT phone FROM panel_users WHERE email = 'sahip@ornek.com'").get().phone, "905550000001", "telefon bir kez sorulur");
    assert.equal(e.db.prepare("SELECT phone FROM panel_users WHERE email = 'diger@ornek.com'").get().phone, "905550000000", "başka hesap değişmez");
    assert.equal(e.row().address, "yok", "botun müşteriye söylediği adres değişmez");
    assert.doesNotMatch(e.logs.join("\n"), /5550000001|Örnek Mah/);
  } finally {
    await e.close();
  }
});
