// Maskot "Takvi" ve kurulum rehberi: tek satır içi SVG (pozlar sınıfla), rehber ilerlemesi veritabanında,
// "Kurulum %X" kartı, adım bitince kutlama, boş sayfalarda yol gösterme, "Takvi'ye sor", CSP uyumlu işaretleme.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const yon = require("../src/yonetim");
const takvi = require("../src/takvi");
const rehber = require("../src/rehber");
const notify = require("../src/notify");
const bizinfo = require("../src/bizinfo");
const staffMod = require("../src/staff");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00");
const PASSWORD = "cok-gizli-sifre-123";

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  async req(method, p, form, headers = {}) {
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const res = await fetch(this.base + p, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/Max-Age=0/.test(c) || !nv.slice(i + 1)) delete this.jar[nv.slice(0, i)];
      else this.jar[nv.slice(0, i)] = nv.slice(i + 1);
    }
    return { status: res.status, location: res.headers.get("location"), type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), text: await res.text() };
  }
  get(p) { return this.req("GET", p); }
  async csrf(p) {
    const m = /name="csrf" value="([0-9a-f]+)"/.exec((await this.get(p)).text);
    assert.ok(m, `csrf yok: ${p}`);
    return m[1];
  }
  async submit(page, action, form = {}, headers = {}) { return this.req("POST", action, { ...form, csrf: await this.csrf(page) }, headers); }
}

// B: kendi kaydolmuş ve sihirbazı bitirmiş işletme (old: true ile sihirbazdan önceki eski işletme)
async function start({ emptyServices = false, old = false } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  if (emptyServices) db.prepare("DELETE FROM services WHERE business_id = ?").run(B);
  const panel = createPanel(db, { now: () => NOW, log: () => {}, baseUrl: "https://ornek.test" });
  if (!old) db.prepare("UPDATE businesses SET kurulum_gerekli = 1, kurulum_saat_ms = ?, kurulum_hizmet_ms = ?, kurulum_bitti_ms = ? WHERE id = ?").run(NOW, NOW, NOW, B);
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await new Client(base).req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  const uid = yon.createOwner(db, { email: "sahip@ornek.com", passwordHash: await auth.hashPassword(PASSWORD), businessId: B, nowMs: NOW });
  const c = new Client(base);
  assert.equal((await c.req("POST", "/panel/giris", { csrf: await c.csrf("/panel/giris"), email: "sahip@ornek.com", password: PASSWORD })).status, 303);
  return { db, A, B, uid, c, base, close: () => new Promise((res) => server.close(res)) };
}

// ---- Maskot
test("Takvi: tek satır içi SVG, 10 KB altı, betik ve dış kaynak yok, ad tek sabitte", () => {
  assert.equal(takvi.NAME, "Takvi");
  const logo = takvi.svg({ pose: "idle" });
  const guide = takvi.svg({ pose: "wave", hands: true });
  for (const s of [logo, guide]) {
    assert.ok(Buffer.byteLength(String(s)) < 10 * 1024, `boyut ${Buffer.byteLength(String(s))}`);
    assert.match(String(s), /^<svg[^>]*class="takvi takvi--/);
    assert.doesNotMatch(String(s), /<script|href=|xlink|<image|url\(/);
  }
  assert.doesNotMatch(String(logo), /tk-arm/, "logo sürümünde el yok");
  assert.match(String(guide), /tk-arm-r/);
  assert.match(String(guide), /takvi--wave/);
  assert.match(String(logo), /#0E7490/);
  assert.match(String(logo), /#F97316/);
  for (const pose of takvi.POSES) assert.match(String(takvi.svg({ pose, hands: true })), new RegExp(`takvi--${pose}`));
  assert.throws(() => takvi.svg({ pose: "dans" }));
});

test("Takvi CSS: animasyonlar yalnızca transform ve opacity; hareket azaltmada durur", () => {
  const css = takvi.CSS;
  const frames = [...css.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]);
  assert.ok(frames.length >= 6);
  for (const f of frames) {
    for (const prop of f.matchAll(/([a-z-]+)\s*:/g)) assert.ok(["transform", "opacity"].includes(prop[1]), `animasyonda izin verilmeyen özellik: ${prop[1]}`);
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /min-height:\s*44px/);
});

test("statik dosyalar: CSS ve rehber betiği oturumsuz, önbellekli sunulur; betikte satır içi işleyici yok", async () => {
  const e = await start();
  try {
    const anon = new Client(e.base);
    const js = await anon.get("/panel/static/rehber.js");
    assert.equal(js.status, 200);
    assert.match(js.type, /javascript/);
    assert.match(js.cache, /max-age/);
    assert.match(js.text, /Escape/);
    assert.match(js.text, /aria-live|ariaLive|setAttribute\("aria-live"/);
    const css = await anon.get("/panel/static/takvi.css");
    assert.equal(css.status, 200);
    assert.match(css.type, /text\/css/);
    assert.equal((await anon.get("/panel/static/yok.js")).status, 404);
    assert.ok(Buffer.byteLength(fs.readFileSync(path.join(__dirname, "../src/panel/static/rehber.js"))) < 16 * 1024);
  } finally {
    await e.close();
  }
});

// ---- Rehber durumu
test("rehber ilerlemesi kullanıcı başına veritabanında: ileri, geri, geç, bitir, sıfırla", async () => {
  const e = await start();
  try {
    const post = (form) => e.c.submit("/panel/randevular", "/panel/rehber", form, { "x-takvi": "1" });
    let r = await post({ islem: "ilerle", adim: "2" });
    assert.equal(r.status, 204);
    assert.deepEqual(pick(rehber.getState(e.db, e.uid)), { step: 2, status: "devam" });
    await post({ islem: "geri", adim: "1" });
    assert.deepEqual(pick(rehber.getState(e.db, e.uid)), { step: 1, status: "devam" });
    await post({ islem: "gec", adim: "1" });
    assert.deepEqual(pick(rehber.getState(e.db, e.uid)), { step: 1, status: "gecildi" });
    await post({ islem: "bitir", adim: "5" });
    assert.equal((await post({ islem: "ilerle", adim: "6" })).status, 400, "6. indeks yok (adımlar 0–5)");
    assert.equal(rehber.getState(e.db, e.uid).status, "bitti");
    // JavaScript'siz form: sıfırla ve geri dön (rehber yeniden başlar)
    r = await e.c.submit("/panel/hizmetler", "/panel/rehber", { islem: "sifirla", geri: "/panel/hizmetler" });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/hizmetler?rehber=1");
    assert.deepEqual(pick(rehber.getState(e.db, e.uid)), { step: 0, status: "yeni" });
    // Güvensiz dönüş adresi kabul edilmez
    r = await e.c.submit("/panel/hizmetler", "/panel/rehber", { islem: "sifirla", geri: "https://kotu.example/x" });
    assert.equal(r.location, "/panel/randevular?rehber=1");
    // Geçersiz işlem
    assert.equal((await post({ islem: "sil", adim: "1" })).status, 400);
    // Başka kullanıcının durumu değişmez
    assert.equal(rehber.getState(e.db, 999), null);
  } finally {
    await e.close();
  }
});
const pick = (s) => ({ step: s.step, status: s.status });

test("rehber: kurulumu bitmemiş işletmede ilk girişte kendiliğinden açılır; yapılandırma sayfaya veri olarak gömülür", async () => {
  const e = await start();
  try {
    const page = await e.c.get("/panel/randevular");
    const m = /<div id="takvi-rehber" hidden data-config="([^"]+)"><\/div>/.exec(page.text);
    assert.ok(m, "rehber yapılandırması yok");
    const cfg = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    assert.equal(cfg.auto, true);
    assert.equal(cfg.steps.length, 6);
    assert.deepEqual(cfg.steps.map((s) => s.title), [
      "Hizmetlerinizi ekleyin",
      "Çalışma saatlerinizi seçin",
      "Personel ekleyin (isteğe bağlı)",
      "İşletme bilgileri ve Google yorum linki",
      "WhatsApp numaranızı bağlayın",
      "Kendinize test mesajı gönderin",
    ]);
    assert.equal(cfg.greeting, "Merhaba! Ben Takvi, kurulumda sana yardım edeceğim.");
    assert.match(page.text, /<script src="\/panel\/static\/rehber\.js" defer><\/script>/);
    // geçildikten sonra kendiliğinden açılmaz
    await e.c.submit("/panel/randevular", "/panel/rehber", { islem: "gec", adim: "0" }, { "x-takvi": "1" });
    const again = await e.c.get("/panel/randevular");
    assert.match(again.text, /&quot;auto&quot;:false/);
  } finally {
    await e.close();
  }
});

// ---- Kurulum kartı ve kutlama
test("panel ana sayfasında 'Kurulum %X' kartı: eksik adımlara bağlantı, tamamlanınca kaybolur", async () => {
  const e = await start();
  try {
    let page = await e.c.get("/panel/randevular");
    const pct = rehber.checklist(e.db, pdb.getBusiness(e.db, e.B), e.uid).percent;
    assert.match(page.text, new RegExp(`Kurulum %${pct}`));
    assert.match(page.text, /href="\/panel\/bildirimler"/);
    // Eksikleri tamamla
    db_.bookAppointment; // (yalnızca okunur)
    bizinfo.saveInfo(e.db, e.B, { ...bizinfo.getInfo(e.db, e.B), address: "Atatürk Cad. 1", review_url: "https://g.page/r/ornek/review" });
    notify.saveSettings(e.db, e.B, { ...notify.getSettings(e.db, e.B), notify_phone: "905320000000" }, NOW);
    e.db.prepare("UPDATE businesses SET kurulum_dene_ms = ? WHERE id = ?").run(NOW, e.B);
    const cl = rehber.checklist(e.db, pdb.getBusiness(e.db, e.B), e.uid);
    assert.equal(cl.percent, 100);
    page = await e.c.get("/panel/randevular");
    assert.doesNotMatch(page.text, /Kurulum %\d+/);
  } finally {
    await e.close();
  }
});

test("bir adım bitince bir kez kutlama: başparmak + tik + gülümseme ve kısa mesaj", async () => {
  const e = await start({ emptyServices: true });
  try {
    await e.c.get("/panel/randevular"); // rehber satırı oluşur, mevcut durum kutlanmış sayılır
    const r = await e.c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Saç kesimi", duration_min: "30", sort: "1" });
    assert.equal(r.status, 303);
    const page = await e.c.get("/panel/hizmetler");
    assert.match(page.text, /Harika! İlk hizmetiniz hazır\./);
    assert.match(page.text, /takvi--thumbs-up/);
    assert.match(page.text, /role="status"/);
    const again = await e.c.get("/panel/hizmetler");
    assert.doesNotMatch(again.text, /İlk hizmetiniz hazır/);
  } finally {
    await e.close();
  }
});

test("son adım bitince kutlama: 'Kurulum tamam!'", async () => {
  const e = await start();
  try {
    await e.c.get("/panel/randevular");
    bizinfo.saveInfo(e.db, e.B, { ...bizinfo.getInfo(e.db, e.B), address: "Atatürk Cad. 1", review_url: "https://g.page/r/ornek/review" });
    notify.saveSettings(e.db, e.B, { ...notify.getSettings(e.db, e.B), notify_phone: "905320000000" }, NOW);
    e.db.prepare("UPDATE businesses SET kurulum_dene_ms = ? WHERE id = ?").run(NOW, e.B);
    const page = await e.c.get("/panel/randevular");
    assert.match(page.text, /Kurulum tamam! Artık müşterileriniz WhatsApp&#39;tan randevu alabilir\./);
    assert.match(page.text, /takvi--celebrate/);
  } finally {
    await e.close();
  }
});

test("eski işletmeler bugünkü gibi: kendiliğinden tur, kurulum kartı ve kutlama yok; yardım kutusu var", async () => {
  const e = await start({ old: true, emptyServices: true });
  try {
    const page = await e.c.get("/panel/randevular");
    assert.doesNotMatch(page.text, /Kurulum %/);
    assert.match(page.text, /&quot;auto&quot;:false/);
    assert.match(page.text, /<details class="tk-help">/);
    await e.c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Saç kesimi", duration_min: "30", sort: "1" });
    assert.doesNotMatch((await e.c.get("/panel/hizmetler")).text, /tk-yay/);
  } finally {
    await e.close();
  }
});

// ---- Boş sayfalar
test("boş sayfalarda Takvi doğru düğmeyi gösterir: personel, hizmet, randevu", async () => {
  const e = await start({ emptyServices: true });
  try {
    const staff = await e.c.get("/panel/personel");
    assert.match(staff.text, /class="tk-empty"/);
    assert.match(staff.text, /takvi--point-down/);
    assert.match(staff.text, /Personel ekleyin/);
    const svc = await e.c.get("/panel/hizmetler");
    assert.match(svc.text, /class="tk-empty"/);
    assert.match(svc.text, /ilk hizmetinizi/);
    const list = await e.c.get("/panel/randevular?v=liste");
    assert.match(list.text, /class="tk-empty"/);
    // Veri varsa gösterilmez
    staffMod.addStaff(e.db, e.B, { name: "Ahmet" }, NOW);
    assert.doesNotMatch((await e.c.get("/panel/personel")).text, /class="tk-empty"/);
  } finally {
    await e.close();
  }
});

// ---- Takvi'ye sor ve CSP
test("Takvi'ye sor: JavaScript'siz açılan yardım kutusu, sayfaya özel ipuçları ve rehberi yeniden başlatma", async () => {
  const e = await start();
  try {
    const page = await e.c.get("/panel/saatler");
    assert.match(page.text, /<details class="tk-help">/);
    assert.match(page.text, /<summary[^>]*>[\s\S]*Takvi&#39;ye sor/);
    assert.match(page.text, /Rehberi tekrar başlat/);
    assert.match(page.text, /öğle arası/i, "çalışma saatleri sayfasına özel ipucu");
  } finally {
    await e.close();
  }
});

test("CSP: panel sayfalarında satır içi betik ve olay işleyicisi yok", async () => {
  const e = await start();
  try {
    for (const p of ["/panel/randevular", "/panel/randevular?v=liste", "/panel/hizmetler", "/panel/personel", "/panel/saatler", "/panel/bildirimler", "/panel/ayarlar", "/panel/abonelik"]) {
      const r = await e.c.get(p);
      assert.equal(r.status, 200, p);
      assert.doesNotMatch(r.text, /<script(?![^>]*\bsrc=)[^>]*>/, `${p}: satır içi betik`);
      assert.doesNotMatch(r.text, /\son[a-z]+\s*=/i, `${p}: satır içi olay işleyicisi`);
    }
  } finally {
    await e.close();
  }
});

// ---- Kurulum sihirbazı
test("sihirbaz: 1. adımda Takvi el sallar, kaydedilen adımda başparmak + tik, bitişte kutlama", async () => {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const panel = createPanel(db, { now: () => NOW, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await new Client(base).req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
    const c = new Client(base);
    const r = await c.submit("/panel/kayit", "/panel/kayit", { business_name: "Yeni Berber", sector: "berber", owner_name: "Ali Kaya", email: "ali@ornek.com", phone: "0532 111 22 44", password: PASSWORD, website: "", sozlesmeler: "1" });
    assert.equal(r.status, 303);
    const s1 = await c.get(r.location);
    assert.match(s1.text, /takvi--wave/);
    assert.match(s1.text, /Merhaba! Ben Takvi, kurulumda sana yardım edeceğim\./);
    const saved = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Fatih Mah. 1" });
    const s2 = await c.get(saved.location);
    assert.match(s2.text, /takvi--thumbs-up/);
    assert.match(s2.text, /tk-check/);
    // bitiş ekranı
    const bid = pdb.getUserByEmail(db, "ali@ornek.com").business_id;
    db.prepare("UPDATE businesses SET kurulum_saat_ms = ?, kurulum_hizmet_ms = ?, kurulum_bitti_ms = ? WHERE id = ?").run(NOW, NOW, NOW, bid);
    const done = await c.get("/panel/kurulum/tamam?ok=dene&d=80");
    assert.match(done.text, /takvi--celebrate/);
    assert.doesNotMatch(done.text, /<script(?![^>]*\bsrc=)[^>]*>/);
  } finally {
    await new Promise((res) => server.close(res));
  }
});
