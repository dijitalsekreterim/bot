// Roller, yönetim alanı, kayıt, davet / şifre sıfırlama bağlantıları, deneme süresi ve askı.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const yon = require("../src/yonetim");
const { createPanel } = require("../src/panel/router");
const { extractMessages } = require("../src/whatsapp");
const { localToMs, DAY_MS, startOfLocalDay, fmtTime } = require("../src/time");
const staffMod = require("../src/staff");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const HOUR = 60 * 60 * 1000;
const PASSWORD = "cok-gizli-sifre-123";

async function start() {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, A, B, clock, logs, panel, base, close: () => new Promise((r) => server.close(r)), client: (ip) => new Client(base, ip) };
}

class Client {
  constructor(base, ip) {
    this.base = base;
    this.ip = ip;
    this.jar = {};
  }
  async req(method, path, form) {
    const headers = {};
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    if (this.ip) headers["x-forwarded-for"] = this.ip;
    let body;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(this.base + path, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      const k = nv.slice(0, i);
      const v = nv.slice(i + 1);
      if (/Max-Age=0/.test(c) || !v) delete this.jar[k];
      else this.jar[k] = v;
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  }
  get(path) { return this.req("GET", path); }
  post(path, form) { return this.req("POST", path, form); }
  async csrf(path) {
    const r = await this.get(path);
    const m = /name="csrf" value="([0-9a-f]+)"/.exec(r.text);
    assert.ok(m, `csrf bulunamadı: ${path} (${r.status})`);
    return m[1];
  }
  async submit(pagePath, actionPath, form) {
    return this.post(actionPath, { ...form, csrf: await this.csrf(pagePath) });
  }
  async login(email, password = PASSWORD) {
    return this.post("/panel/giris", { csrf: await this.csrf("/panel/giris"), email, password });
  }
}

async function setupAdmin(env, email = "yonetici@ornek.com", businessId = env.A) {
  const c = env.client("10.0.0.1");
  const r = await c.post("/panel/kurulum", { t: env.panel.setupToken, business_id: String(businessId), email, password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}

async function addOwner(env, email, businessId) {
  pdb.createUser(env.db, { email, passwordHash: await auth.hashPassword(PASSWORD), businessId, nowMs: NOW });
  const c = env.client("10.0.0.2");
  assert.equal((await c.login(email)).status, 303);
  return c;
}

const SIGNUP = {
  business_name: "Gülüş Diş",
  sector: "dis",
  owner_name: "Ayşe Yılmaz",
  email: "ayse@ornek.com",
  phone: "0532 123 45 67",
  password: PASSWORD,
  sozlesmeler: "1", // sözleşmeler kabulü (Aydınlatma Metni ayrı, bilgilendirme)
  website: "",
};
const signup = async (c, form = {}) => c.submit("/panel/kayit", "/panel/kayit", { ...SIGNUP, ...form });
const linkFrom = (text) => {
  const m = /https:\/\/ornek\.test(\/panel\/[a-z-]+\?t=[0-9a-f]{48})/.exec(text);
  assert.ok(m, "bağlantı bulunamadı");
  return m[1];
};
const count = (env, sql, ...p) => env.db.prepare(sql).get(...p).n;

test("göç: mevcut ilk kullanıcı yönetici olur, mevcut işletmeler aktif kalır; tekrar çalıştırmak bir şey değiştirmez", async () => {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111");
  pdb.migrate(db);
  pdb.createUser(db, { email: "ilk@ornek.com", passwordHash: "x", businessId: A, nowMs: NOW });
  pdb.createUser(db, { email: "ikinci@ornek.com", passwordHash: "x", businessId: A, nowMs: NOW });
  createPanel(db, { now: () => NOW, log: () => {} });
  assert.equal(pdb.getUserByEmail(db, "ilk@ornek.com").role, "admin");
  assert.equal(pdb.getUserByEmail(db, "ikinci@ornek.com").role, "owner");
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(A);
  assert.equal(b.status, "aktif");
  assert.equal(b.plan, "baslangic");
  assert.equal(b.kurucu, 0);
  assert.equal(yon.businessAccess(b, NOW).ok, true);
  yon.setRole(db, pdb.getUserByEmail(db, "ilk@ornek.com").id, "owner");
  yon.migrate(db);
  createPanel(db, { now: () => NOW, log: () => {} });
  assert.equal(pdb.getUserByEmail(db, "ilk@ornek.com").role, "owner"); // sadece ilk göçte
});

test("roller: kurulum bağlantısı yönetici + işletme sahibi açar; sahip /panel/yonetim'e erişemez", async () => {
  const env = await start();
  try {
    const admin = await setupAdmin(env, "yonetici@ornek.com", env.B);
    const u = pdb.getUserByEmail(env.db, "yonetici@ornek.com");
    assert.equal(u.role, "admin");
    assert.equal(u.business_id, env.B);
    const home = await admin.get("/panel/randevular");
    assert.match(home.text, /Kuaför B/);
    assert.match(home.text, /href="\/panel\/yonetim"/);
    const y = await admin.get("/panel/yonetim");
    assert.equal(y.status, 200);
    assert.match(y.text, /Kuaför A/);
    assert.match(y.text, /Kuaför B/);
    assert.match(y.text, /<b>20<\/b><span>Kalan kurucu kontenjanı/);

    const owner = await addOwner(env, "sahip@ornek.com", env.A);
    const oh = await owner.get("/panel/randevular");
    assert.doesNotMatch(oh.text, /href="\/panel\/yonetim"/);
    for (const p of ["/panel/yonetim", "/panel/yonetim/", "/panel/yonetim/isletmeler/yeni", `/panel/yonetim/isletmeler/${env.B}`]) {
      assert.equal((await owner.get(p)).status, 404, p);
    }
    const before = count(env, "SELECT COUNT(*) AS n FROM businesses");
    const csrf = await owner.csrf("/panel/randevular");
    const r = await owner.post("/panel/yonetim/isletmeler/yeni", { csrf, name: "Hack", status: "aktif", plan: "baslangic", billing_period: "aylik" });
    assert.equal(r.status, 404);
    const r2 = await owner.post(`/panel/yonetim/kullanicilar/${u.id}/sifre`, { csrf });
    assert.equal(r2.status, 404);
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM businesses"), before);
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM panel_tokens"), 0);
    // oturumsuz: girişe yönlenir
    assert.equal((await env.client().get("/panel/yonetim")).location, "/panel/giris");
  } finally {
    await env.close();
  }
});

test("yönetim: işletme oluşturma ve düzenleme doğrulaması, numara kimliği, kurucu kontenjanı", async () => {
  const env = await start();
  try {
    const admin = await setupAdmin(env);
    const form = { name: "Pati Veteriner", sector: "veteriner", status: "deneme", plan: "profesyonel", billing_period: "yillik", trial_date: "2026-12-24", trial_time: "18:00", phone_number_id: "" };
    const create = (f) => admin.submit("/panel/yonetim/isletmeler/yeni", "/panel/yonetim/isletmeler/yeni", { ...form, ...f });
    const newPage = await admin.get("/panel/yonetim/isletmeler/yeni");
    assert.match(newPage.text, /name="trial_date" value="2026-12-24"/); // varsayılan: 3 gün sonra
    for (const [f, msg] of [
      [{ name: "" }, /İşletme adı/],
      [{ status: "bilinmiyor" }, /durum/],
      [{ plan: "altin" }, /paket/],
      [{ billing_period: "haftalik" }, /ödeme dönemi/],
      [{ trial_date: "2026-02-30" }, /tarihi geçersiz/],
      [{ trial_time: "25:00" }, /SS:DD/],
      [{ phone_number_id: "12ab34" }, /sadece rakam/],
      [{ phone_number_id: "1234" }, /sadece rakam/],
      [{ phone_number_id: "111" }, /sadece rakam/],
    ]) {
      const r = await create(f);
      assert.equal(r.status, 400, JSON.stringify(f));
      assert.match(r.text, msg);
    }
    env.db.prepare("UPDATE businesses SET phone_number_id = '100000000000001' WHERE id = ?").run(env.B);
    const dup = await create({ phone_number_id: "100000000000001" });
    assert.equal(dup.status, 400);
    assert.match(dup.text, /başka bir işletmede/);

    const r = await create({});
    assert.equal(r.status, 303);
    const id = Number(/isletmeler\/(\d+)/.exec(r.location)[1]);
    let b = yon.getBusinessRow(env.db, id);
    assert.equal(b.name, "Pati Veteriner");
    assert.equal(b.status, "deneme");
    assert.equal(b.plan, "profesyonel");
    assert.equal(b.billing_period, "yillik");
    assert.equal(b.trial_ends_ms, localToMs(2026, 12, 24, "18:00"));
    assert.match(b.phone_number_id, /^bekliyor:[0-9a-f]{16}$/);
    assert.equal(b.created_ms, NOW);
    assert.deepEqual(db_.getServices(env.db, id).map((s) => s.name), ["Muayene", "Aşı", "Tıraş ve bakım"]);
    const list = await admin.get("/panel/yonetim");
    assert.match(list.text, /Pati Veteriner/);

    const edit = (f) => admin.submit(`/panel/yonetim/isletmeler/${id}`, `/panel/yonetim/isletmeler/${id}`, { name: "Pati Veteriner", status: "aktif", plan: "isletme", billing_period: "aylik", trial_date: "", trial_time: "", phone_number_id: "", ...f });
    const placeholder = b.phone_number_id;
    assert.equal((await edit({ kurucu: "1" })).status, 303);
    b = yon.getBusinessRow(env.db, id);
    assert.deepEqual([b.status, b.plan, b.billing_period, b.kurucu, b.trial_ends_ms, b.phone_number_id], ["aktif", "isletme", "aylik", 1, null, placeholder]);
    assert.equal(yon.kurucuLeft(env.db), 19);
    assert.equal((await edit({ kurucu: "1", phone_number_id: " 123456789012345 " })).status, 303);
    assert.equal(yon.getBusinessRow(env.db, id).phone_number_id, "123456789012345");
    assert.equal(db_.getBusinessByPhoneNumberId(env.db, "123456789012345").id, id); // bot artık bu numarayı tanır
    assert.match((await admin.get("/panel/yonetim")).text, /Bağlı/);
    const bad = await edit({ phone_number_id: "<script>" });
    assert.equal(bad.status, 400);
    assert.doesNotMatch(bad.text, /<script>/);
    assert.equal((await edit({ kurucu: "1", phone_number_id: "" })).status, 303);
    assert.match(yon.getBusinessRow(env.db, id).phone_number_id, /^bekliyor:/);

    // kurucu kontenjanı dolunca yeni kurucu işaretlenemez; zaten kurucu olan korunur
    for (let i = 0; i < 19; i++) yon.createBusiness(env.db, { name: `K${i}`, kurucu: true, nowMs: NOW });
    assert.equal(yon.kurucuLeft(env.db), 0);
    const full = await admin.submit(`/panel/yonetim/isletmeler/${env.B}`, `/panel/yonetim/isletmeler/${env.B}`, { name: "Kuaför B", status: "aktif", plan: "baslangic", billing_period: "aylik", kurucu: "1" });
    assert.equal(full.status, 400);
    assert.match(full.text, /kontenjanı \(20\) dolu/);
    assert.equal((await edit({ kurucu: "1" })).status, 303);
    assert.equal((await admin.get(`/panel/yonetim/isletmeler/999999`)).status, 404);
  } finally {
    await env.close();
  }
});

test("davet bağlantısı: tek kullanımlık, 72 saat, özet olarak saklanır, yenisi eskisini geçersiz kılar", async () => {
  const env = await start();
  try {
    const admin = await setupAdmin(env);
    const issue = async () => {
      const r = await admin.submit(`/panel/yonetim/isletmeler/${env.B}`, `/panel/yonetim/isletmeler/${env.B}/davet`, {});
      assert.equal(r.status, 200);
      return linkFrom(r.text);
    };
    const first = await issue();
    const token = first.split("t=")[1];
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM panel_tokens WHERE token_hash = ?", token), 0);
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM panel_tokens WHERE token_hash = ?", yon.sha256(token)), 1);
    assert.ok(!env.logs.some((l) => l.includes(token)));
    const link = await issue();
    assert.equal((await env.client().get(first)).status, 404); // önceki geçersiz

    const c = env.client("10.5.0.1");
    const page = await c.get(link);
    assert.equal(page.status, 200);
    assert.match(page.text, /Kuaför B/);
    const t = link.split("t=")[1];
    const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(page.text)[1];
    assert.equal((await env.client().post("/panel/davet", { t, owner_name: "Bora", email: "bora@ornek.com", password: PASSWORD, password2: PASSWORD })).status, 403); // CSRF
    let r = await c.post("/panel/davet", { csrf, t, owner_name: "Bora", email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
    assert.equal(r.status, 400);
    assert.match(r.text, /zaten bir hesap/);
    r = await c.post("/panel/davet", { csrf, t, owner_name: "Bora", email: "bora@ornek.com", password: PASSWORD, password2: "farkli-sifre-1234" });
    assert.equal(r.status, 400);
    r = await c.post("/panel/davet", { csrf, t, owner_name: "Bora Kaya", email: "Bora@Ornek.com", password: PASSWORD, password2: PASSWORD });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/randevular?m=davet");
    const u = pdb.getUserByEmail(env.db, "bora@ornek.com");
    assert.deepEqual([u.business_id, u.role, u.name], [env.B, "owner", "Bora Kaya"]);
    const home = await c.get("/panel/randevular?m=davet");
    assert.match(home.text, /Kuaför B/);
    assert.equal((await c.get("/panel/yonetim")).status, 404);

    // ikinci kullanım reddedilir
    assert.equal((await env.client().get(link)).status, 404);
    const c2 = env.client();
    const csrf2 = await c2.csrf("/panel/giris");
    assert.equal((await c2.post("/panel/davet", { csrf: csrf2, t, owner_name: "X Y", email: "x@ornek.com", password: PASSWORD, password2: PASSWORD })).status, 404);

    // süre dolumu: 72 saat
    const late = await issue();
    env.clock.t += 71 * HOUR;
    assert.equal((await env.client().get(late)).status, 200);
    env.clock.t += 2 * HOUR;
    assert.equal((await env.client().get(late)).status, 404);
  } finally {
    await env.close();
  }
});

test("şifre sıfırlama bağlantısı: tek kullanımlık, 2 saat, tüm oturumları kapatır", async () => {
  const env = await start();
  try {
    const admin = await setupAdmin(env);
    const owner1 = await addOwner(env, "sahip@ornek.com", env.B);
    const owner2 = env.client("10.0.0.3");
    assert.equal((await owner2.login("sahip@ornek.com")).status, 303);
    const uid = pdb.getUserByEmail(env.db, "sahip@ornek.com").id;
    const issue = async () => {
      const r = await admin.submit(`/panel/yonetim/isletmeler/${env.B}`, `/panel/yonetim/kullanicilar/${uid}/sifre`, {});
      assert.equal(r.status, 200);
      return linkFrom(r.text);
    };
    const link = await issue();
    const t = link.split("t=")[1];
    const c = env.client();
    const page = await c.get(link);
    assert.equal(page.status, 200);
    assert.match(page.text, /sahip@ornek\.com/);
    const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(page.text)[1];
    let r = await c.post("/panel/sifre-sifirla", { csrf, t, password: "kisa", password2: "kisa" });
    assert.equal(r.status, 400);
    r = await c.post("/panel/sifre-sifirla", { csrf, t, password: "yeni-sifre-12345", password2: "yeni-sifre-12345" });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/giris?m=sifirlandi");
    assert.match((await c.get("/panel/giris?m=sifirlandi")).text, /Şifreniz değiştirildi/);
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM panel_sessions WHERE user_id = ?", uid), 0);
    assert.equal((await owner1.get("/panel/randevular")).status, 303);
    assert.equal((await owner2.get("/panel/randevular")).status, 303);
    assert.equal((await env.client().login("sahip@ornek.com")).status, 401);
    assert.equal((await env.client().login("sahip@ornek.com", "yeni-sifre-12345")).status, 303);
    // tekrar kullanılamaz
    assert.equal((await env.client().get(link)).status, 404);
    const c3 = env.client();
    const csrf3 = await c3.csrf("/panel/giris");
    assert.equal((await c3.post("/panel/sifre-sifirla", { csrf: csrf3, t, password: "baska-sifre-12345", password2: "baska-sifre-12345" })).status, 404);
    // süre: 2 saat
    const late = await issue();
    env.clock.t += 2 * HOUR + 1000;
    assert.equal((await env.client().get(late)).status, 404);
    // yönetici kendi şifresi için de bağlantı üretebilir; geçersiz kullanıcı 404
    const csrfA = await admin.csrf("/panel/yonetim");
    assert.equal((await admin.post("/panel/yonetim/kullanicilar/99999/sifre", { csrf: csrfA })).status, 404);
  } finally {
    await env.close();
  }
});

test("kayıt: işletme + sahip + sektöre göre hizmetler + 3 gün deneme; bot yer tutucu numarayı tanımaz", async () => {
  const env = await start();
  try {
    // ilk yönetici kurulmadan kayıt kapalı
    assert.equal((await env.client().get("/panel/kayit")).status, 503);
    await setupAdmin(env);
    const c = env.client("20.0.0.1");
    const page = await c.get("/panel/kayit");
    assert.equal(page.status, 200);
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/kvkk\.html"/);
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/kullanim-kosullari\.html"/);
    assert.match(page.text, /<option value="kuafor">Kuaför<\/option>/);
    assert.match(page.text, /<option value="berber">Berber<\/option>/);
    assert.match(page.text, /<option value="halisaha">Halı saha<\/option>/);
    assert.doesNotMatch(page.text, /Kuaför\/Berber/);
    assert.match(page.text, /Oto servis/);
    assert.match(page.text, /name="website"/);

    const r = await signup(c);
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/kurulum/adres?ok=hesap&d=0"); // yeni kayıt kurulum sihirbazıyla başlar
    const u = pdb.getUserByEmail(env.db, "ayse@ornek.com");
    assert.deepEqual([u.role, u.name, u.phone, u.kvkk_ms], ["owner", "Ayşe Yılmaz", "905321234567", NOW]);
    assert.ok(!u.password_hash.includes(PASSWORD));
    const b = yon.getBusinessRow(env.db, u.business_id);
    assert.deepEqual([b.name, b.status, b.sector, b.trial_ends_ms, b.created_ms], ["Gülüş Diş", "deneme", "dis", NOW + 3 * DAY_MS, NOW]);
    assert.match(b.phone_number_id, /^bekliyor:[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(b.hours_json)["1"], [["09:00", "12:30"], ["13:30", "18:00"]]);
    assert.deepEqual(db_.getServices(env.db, b.id).map((s) => [s.name, s.duration_min]), [["Muayene", 30], ["Diş taşı temizliği", 45], ["Dolgu", 60]]);
    const wz = await c.get(r.location);
    assert.equal(wz.status, 200);
    assert.match(wz.text, /3 günlük denemeniz başladı/);
    const home = await c.get("/panel/randevular");
    assert.equal(home.status, 200);
    assert.match(home.text, /Gülüş Diş/);
    assert.match(home.text, /Deneme sürenizin bitmesine 3 gün kaldı/);
    assert.match(home.text, /Kurulum %20 tamamlandı/);
    assert.equal((await c.get("/panel/kayit")).location, "/panel/randevular"); // girişliyken
    assert.equal((await c.get("/panel/yonetim")).status, 404);

    // Bot: Meta'dan gelen numara kimliği her zaman rakamdır; yer tutucuya hiçbir mesaj eşlenmez
    const msgs = extractMessages({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "999" }, messages: [{ id: "m1", from: "905551112233", type: "text", text: { body: "1" } }] } }] }] });
    assert.equal(db_.getBusinessByPhoneNumberId(env.db, msgs[0].phoneNumberId), null);
    assert.equal(yon.isMetaNumberId(b.phone_number_id), false);
    assert.equal(db_.getBusinessByPhoneNumberId(env.db, "bekliyor:"), null);

    // yinelenen e-posta
    const d = await signup(env.client("20.0.0.2"), { email: "AYSE@ornek.com", business_name: "Başka" });
    assert.equal(d.status, 400);
    assert.match(d.text, /Bu e-posta ile zaten bir hesap var/);
    const n = count(env, "SELECT COUNT(*) AS n FROM businesses");
    // bot tuzağı, eksik onay, geçersiz alanlar, CSRF
    const hp = await signup(env.client("20.0.0.3"), { email: "bot@ornek.com", website: "http://spam" });
    assert.equal(hp.status, 400);
    assert.ok(!pdb.getUserByEmail(env.db, "bot@ornek.com"));
    for (const f of [{ sozlesmeler: "" }, { sector: "kumarhane" }, { password: "kisa-sifre" .slice(0, 9) }, { phone: "123" }, { phone: "" }, { email: "gecersiz" }, { business_name: "" }, { owner_name: "A" }]) {
      const x = await signup(env.client("20.0.0.4"), { ...f, email: f.email || "yeni@ornek.com" });
      assert.equal(x.status, 400, JSON.stringify(f));
    }
    const nocsrf = await env.client("20.0.0.5").post("/panel/kayit", { ...SIGNUP, email: "csrf@ornek.com" });
    assert.equal(nocsrf.status, 403);
    assert.equal(count(env, "SELECT COUNT(*) AS n FROM businesses"), n);
    // çıktılar kaçışlanır
    const esc = await signup(env.client("20.0.0.6"), { business_name: "<b>x</b>", sozlesmeler: "" });
    assert.doesNotMatch(esc.text, /<b>x<\/b>/);
  } finally {
    await env.close();
  }
});

test("kayıt: IP başına saatte 5 kayıt sınırı", async () => {
  const env = await start();
  try {
    await setupAdmin(env);
    for (let i = 0; i < 5; i++) assert.equal((await signup(env.client("30.0.0.1"), { email: `k${i}@ornek.com` })).status, 303);
    const r = await signup(env.client("30.0.0.1"), { email: "k5@ornek.com" });
    assert.equal(r.status, 429);
    assert.match(r.text, /Çok fazla kayıt denemesi/);
    assert.equal((await signup(env.client("30.0.0.2"), { email: "k6@ornek.com" })).status, 303);
    env.clock.t += HOUR + 1000;
    assert.equal((await signup(env.client("30.0.0.1"), { email: "k7@ornek.com" })).status, 303);
  } finally {
    await env.close();
  }
});

test("deneme bitince / askıda / iptalde panel salt okunur, abonelik sayfası açık; yönetici tekrar aktif yapınca düzelir", async () => {
  const env = await start();
  try {
    const admin = await setupAdmin(env);
    const c = env.client("40.0.0.1");
    assert.equal((await signup(c)).status, 303);
    const bid = pdb.getUserByEmail(env.db, "ayse@ornek.com").business_id;
    const services = () => count(env, "SELECT COUNT(*) AS n FROM services WHERE business_id = ?", bid);

    env.clock.t = NOW + 2 * DAY_MS + 12 * HOUR;
    assert.match((await c.get("/panel/randevular")).text, /Deneme süreniz bugün bitiyor/);
    assert.equal((await c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Kontrol", duration_min: "20" })).status, 303);
    assert.equal(services(), 4);

    env.clock.t = NOW + 3 * DAY_MS + 60 * 1000; // deneme bitti
    const list = await c.get("/panel/randevular");
    assert.equal(list.status, 200);
    assert.match(list.text, /Deneme süreniz sona erdi/);
    assert.match(list.text, /sadece görüntüleme/);
    for (const p of ["/panel/hizmetler", "/panel/saatler", "/panel/ayarlar", "/panel/bilgiler", "/panel/bildirimler"]) assert.equal((await c.get(p)).status, 200, p);
    for (const p of ["/panel/randevular/yeni", "/panel/hizmetler/yeni"]) assert.equal((await c.get(p)).location, "/panel/abonelik", p);
    const csrf = await c.csrf("/panel/randevular");
    for (const [p, f] of [
      ["/panel/hizmetler/yeni", { name: "X", duration_min: "20" }],
      ["/panel/ayarlar", { name: "Yeni", slot_step_min: "30", min_lead_min: "60", booking_days: "14", max_active_per_customer: "3" }],
      ["/panel/saatler", { closed_0: "1" }],
      ["/panel/bilgiler", { address: "X" }],
      ["/panel/bildirimler", { enabled: "1", notify_phone: "05551112233" }],
    ]) {
      const r = await c.post(p, { ...f, csrf });
      assert.equal(r.status, 303, p);
      assert.equal(r.location, "/panel/abonelik");
    }
    assert.equal(services(), 4);
    assert.equal(yon.getBusinessRow(env.db, bid).name, "Gülüş Diş");
    const sub = await c.get("/panel/abonelik");
    assert.equal(sub.status, 200);
    assert.match(sub.text, /Ödeme sistemi yakında/);
    assert.match(sub.text, /0530 930 29 72/);
    assert.match(sub.text, /399 TL/);
    assert.match(sub.text, /1\.899 TL/);
    // şifre değiştirme ve çıkış çalışır
    const pw = await c.submit("/panel/sifre", "/panel/sifre", { current: PASSWORD, password: "yeni-sifre-12345", password2: "yeni-sifre-12345" });
    assert.equal(pw.status, 303);

    // yönetici aktif yapar -> yazılabilir
    const form = { name: "Gülüş Diş", status: "aktif", plan: "baslangic", billing_period: "aylik" };
    assert.equal((await admin.submit(`/panel/yonetim/isletmeler/${bid}`, `/panel/yonetim/isletmeler/${bid}`, form)).status, 303);
    const ok = await c.get("/panel/randevular");
    assert.doesNotMatch(ok.text, /sona erdi|Deneme sürenizin/);
    assert.equal((await c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Beyazlatma", duration_min: "60" })).status, 303);
    assert.equal(services(), 5);

    for (const [status, text] of [["askida", /askıya alındı/], ["iptal", /iptal edildi/]]) {
      assert.equal((await admin.submit(`/panel/yonetim/isletmeler/${bid}`, `/panel/yonetim/isletmeler/${bid}`, { ...form, status })).status, 303);
      const pg = await c.get("/panel/randevular");
      assert.match(pg.text, text);
      assert.equal((await c.submit("/panel/hizmetler", "/panel/hizmetler/yeni", { name: "Y", duration_min: "20" })).location, "/panel/abonelik");
    }
    // yöneticinin kendi işletmesi askıda olsa da yönetim alanı açık
    env.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(env.A);
    assert.equal((await admin.get("/panel/yonetim")).status, 200);
    const out = await c.submit("/panel/randevular", "/panel/cikis", {});
    assert.equal(out.location, "/panel/giris?m=cikis");
  } finally {
    await env.close();
  }
});

test("bot: askıdaki / iptal / denemesi biten işletmenin müşterisine kibar cevap, aktif işletmede normal akış", () => {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const id = db_.seedDemoBusiness(db, "555", "Salon");
  const msg = { from: "905551112233", name: "Ali", text: "merhaba" };
  const biz = () => db_.getBusinessByPhoneNumberId(db, "555");
  assert.match(String(yon.inboundReplies(db, biz(), msg, NOW)[0]), /Salon randevu asistanıyım/);
  for (const [status, trial] of [["askida", null], ["iptal", null], ["deneme", NOW - 1]]) {
    db.prepare("UPDATE businesses SET status = ?, trial_ends_ms = ? WHERE id = ?").run(status, trial, id);
    assert.deepEqual(yon.inboundReplies(db, biz(), msg, NOW), ["Şu anda online randevu alınamıyor, lütfen işletmeyi arayın."], status);
    assert.deepEqual(yon.inboundReplies(db, biz(), { ...msg, text: null }, NOW), [yon.BLOCKED_REPLY]);
  }
  // deneme süresi dolmadıysa normal akış
  db.prepare("UPDATE businesses SET status = 'deneme', trial_ends_ms = ? WHERE id = ?").run(NOW + HOUR, id);
  assert.match(String(yon.inboundReplies(db, biz(), { ...msg, text: "1" }, NOW)[0]), /Hangi hizmet/);
  // engellenen mesajda oturum değişmez, akış çalışmaz
  db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(id);
  const before = db_.getSession(db, id, msg.from);
  yon.inboundReplies(db, biz(), { ...msg, text: "1" }, NOW);
  assert.deepEqual(db_.getSession(db, id, msg.from), before);
  // bozuk girdi süreci düşürmez
  assert.equal(yon.isBlocked(null, NOW), false);
  assert.equal(yon.isBlocked({ status: "aktif" }, NOW), false);
  assert.equal(yon.isMetaNumberId("123456789012345"), true);
  assert.equal(yon.isMetaNumberId("bekliyor:abc"), false);
});

test("bildirim: askıdaki / denemesi biten / numarası bağlanmamış işletmenin sahibine bildirim gönderilmez", () => {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const id = db_.seedDemoBusiness(db, "555", "Salon");
  assert.equal(yon.ownerNotifyAllowed(db, "555", NOW), true); // demo / eski işletme: aktif
  assert.equal(yon.ownerNotifyAllowed(db, "bekliyor:abcd", NOW), false);
  for (const [status, trial] of [["askida", null], ["iptal", null], ["deneme", NOW - 1]]) {
    db.prepare("UPDATE businesses SET status = ?, trial_ends_ms = ? WHERE id = ?").run(status, trial, id);
    assert.equal(yon.ownerNotifyAllowed(db, "555", NOW), false, status);
  }
  db.prepare("UPDATE businesses SET status = 'deneme', trial_ends_ms = ? WHERE id = ?").run(NOW + HOUR, id);
  assert.equal(yon.ownerNotifyAllowed(db, "555", NOW), true);
});

test("şifre değiştirmede mevcut şifre denemesi sınırlı", async () => {
  const env = await start();
  try {
    const c = await setupAdmin(env);
    const change = (current) => c.submit("/panel/sifre", "/panel/sifre", { current, password: "yeni-sifre-12345", password2: "yeni-sifre-12345" });
    for (let i = 0; i < 5; i++) assert.equal((await change("yanlis-sifre-000")).status, 400);
    const r = await change(PASSWORD);
    assert.equal(r.status, 429);
    assert.match(r.text, /Çok fazla hatalı deneme/);
    env.clock.t += 16 * 60 * 1000;
    assert.equal((await change(PASSWORD)).status, 303);
  } finally {
    await env.close();
  }
});

test("giriş sayfasında 'Şifremi unuttum' ve kayıt bağlantısı", async () => {
  const env = await start();
  try {
    const c = env.client();
    const login = await c.get("/panel/giris");
    assert.match(login.text, /href="\/panel\/sifremi-unuttum"/);
    assert.match(login.text, /href="\/panel\/kayit"/);
    const f = await c.get("/panel/sifremi-unuttum");
    assert.equal(f.status, 200);
    assert.match(f.text, /0530 930 29 72/);
    assert.equal((await c.get("/panel/giris?m=constructor")).status, 200);
    assert.doesNotMatch((await c.get("/panel/giris?m=constructor")).text, /native code/);
  } finally {
    await env.close();
  }
});

test("kayıt: Berber sektörü başlangıç hizmetleri ve berber sorusu", async () => {
  const env = await start();
  try {
    await setupAdmin(env);
    const c = env.client("30.0.0.1");
    const r = await signup(c, { business_name: "Usta Berber", sector: "berber", email: "berber@ornek.com" });
    assert.equal(r.status, 303);
    const b = yon.getBusinessRow(env.db, pdb.getUserByEmail(env.db, "berber@ornek.com").business_id);
    assert.equal(b.sector, "berber");
    assert.equal(b.slot_step_min, 15); // yeni kuaför/berber kayıtları 15 dk aralıkla başlar
    assert.deepEqual(db_.getServices(env.db, b.id).map((s) => [s.name, s.duration_min]), [["Saç kesimi", 30], ["Saç + sakal", 45], ["Sakal", 15]]);
    assert.equal(staffMod.questionFor(env.db, b), "Hangi berberimizden hizmet almak istersiniz?");
    assert.equal(staffMod.getSettings(env.db, b.id).askCustomer, false); // berberde personel seçtirme varsayılan kapalı
    // bot: 2 berber + seçtirme açık -> berber sorusu
    const bot = db_.getBusinessByPhoneNumberId(env.db, b.phone_number_id);
    staffMod.addStaff(env.db, b.id, { name: "Ahmet" }, NOW);
    staffMod.addStaff(env.db, b.id, { name: "Mehmet" }, NOW);
    staffMod.saveSettings(env.db, b.id, { askCustomer: true, question: "" }, NOW);
    const say = (text) => handleMessage(env.db, { business: { ...bot, status: "aktif", trial_ends_ms: null }, phone: "905550000001", name: "Ali", text, nowMs: NOW }).join("\n");
    say("merhaba");
    say("1");
    assert.match(say("1"), /Hangi berberimizden hizmet almak istersiniz\?/);
  } finally {
    await env.close();
  }
});

test("kayıt: Halı saha 10:00–24:00 her gün, saat başı, saha kiralama 60 dk, saha sorusu", async () => {
  const env = await start();
  try {
    await setupAdmin(env);
    const c = env.client("30.0.0.2");
    const r = await signup(c, { business_name: "Yeşil Saha", sector: "halisaha", email: "saha@ornek.com" });
    assert.equal(r.status, 303);
    const b = yon.getBusinessRow(env.db, pdb.getUserByEmail(env.db, "saha@ornek.com").business_id);
    assert.equal(b.sector, "halisaha");
    assert.equal(b.slot_step_min, 60);
    const hours = JSON.parse(b.hours_json);
    for (let d = 0; d < 7; d++) assert.deepEqual(hours[String(d)], [["10:00", "24:00"]], `gün ${d}`);
    assert.deepEqual(db_.getServices(env.db, b.id).map((s) => [s.name, s.duration_min]), [["Saha kiralama", 60]]);
    assert.equal(staffMod.questionFor(env.db, b), "Hangi sahayı istersiniz?");
    assert.equal(staffMod.getSettings(env.db, b.id).askCustomer, true);

    // boş saatler: 10:00, 11:00 ... 23:00 (son maç gece yarısı biter)
    const bot = db_.getBusinessByPhoneNumberId(env.db, b.phone_number_id);
    const svc = db_.getServices(env.db, b.id)[0];
    const day = startOfLocalDay(NOW) + DAY_MS;
    const slots = freeSlotsForDay(env.db, bot, svc, day, NOW).map(fmtTime);
    assert.equal(slots.length, 14);
    assert.equal(slots[0], "10:00");
    assert.equal(slots[13], "23:00");
    assert.ok(slots.every((t) => t.endsWith(":00")));

    // sahalar Personel sayfasından eklenir; 2 saha varken bot saha sorar
    const pg = await c.get("/panel/personel");
    assert.match(pg.text, /her sahanızı buraya ayrı kayıt olarak ekleyin/);
    staffMod.addStaff(env.db, b.id, { name: "Saha 1" }, NOW);
    staffMod.addStaff(env.db, b.id, { name: "Kapalı saha" }, NOW);
    const say = (text) => handleMessage(env.db, { business: { ...bot, status: "aktif", trial_ends_ms: null }, phone: "905550000002", name: "Ali", text, nowMs: NOW }).join("\n");
    say("merhaba");
    const q = say("1"); // tek hizmet: doğrudan saha sorusu ya da hizmet listesi
    const r2 = /Hangi sahayı istersiniz\?/.test(q) ? q : say("1");
    assert.match(r2, /Hangi sahayı istersiniz\?/);
    assert.match(r2, /Saha 1/);
    assert.match(r2, /Farketmez/);

    // çalışma saatleri sayfası gece yarısını 00:00 gösterir, kaydedince 24:00 olarak saklar
    const hp = await c.get("/panel/saatler");
    assert.match(hp.text, /name="b1_1" value="00:00"/);
    const form = {};
    for (let d = 0; d < 7; d++) Object.assign(form, { [`a1_${d}`]: "10:00", [`b1_${d}`]: "00:00", [`a2_${d}`]: "", [`b2_${d}`]: "" });
    assert.equal((await c.submit("/panel/saatler", "/panel/saatler", form)).status, 303);
    assert.deepEqual(JSON.parse(yon.getBusinessRow(env.db, b.id).hours_json)["3"], [["10:00", "24:00"]]);
  } finally {
    await env.close();
  }
});

test("sektör: eski 'Kuaför/Berber' değeri Kuaför sayılır; yönetimde sektör düzenlenir", async () => {
  assert.equal(yon.normalizeSector("Kuaför/Berber"), "kuafor");
  assert.equal(yon.normalizeSector("kuafor"), "kuafor");
  assert.equal(yon.normalizeSector("Halı saha"), "halisaha");
  assert.equal(yon.normalizeSector("kumarhane"), null);
  assert.equal(staffMod.defaultQuestion("Kuaför/Berber"), "Hangi kuaförümüzden hizmet almak istersiniz?");
  assert.equal(staffMod.defaultQuestion("kuafor"), "Hangi kuaförümüzden hizmet almak istersiniz?");
  const env = await start();
  try {
    const admin = await setupAdmin(env);
    env.db.prepare("UPDATE businesses SET sector = 'Kuaför/Berber' WHERE id = ?").run(env.B);
    const page = await admin.get(`/panel/yonetim/isletmeler/${env.B}`);
    assert.match(page.text, /<option value="kuafor" selected>Kuaför<\/option>/);
    const base = { name: "Kuaför B", status: "aktif", plan: "baslangic", billing_period: "aylik" };
    const edit = (f) => admin.submit(`/panel/yonetim/isletmeler/${env.B}`, `/panel/yonetim/isletmeler/${env.B}`, { ...base, ...f });
    const servicesBefore = db_.getServices(env.db, env.B).map((s) => s.name);
    assert.equal((await edit({ sector: "berber" })).status, 303);
    const b = yon.getBusinessRow(env.db, env.B);
    assert.equal(b.sector, "berber");
    assert.deepEqual(db_.getServices(env.db, env.B).map((s) => s.name), servicesBefore); // hizmetler değişmez
    assert.equal(staffMod.questionFor(env.db, b), "Hangi berberimizden hizmet almak istersiniz?");
    assert.equal((await edit({ sector: "kumarhane" })).status, 303); // geçersiz değer mevcut sektörü korur
    assert.equal(yon.getBusinessRow(env.db, env.B).sector, "berber");
    assert.match((await admin.get("/panel/yonetim/isletmeler/yeni")).text, /<option value="halisaha">Halı saha<\/option>/);
  } finally {
    await env.close();
  }
});
