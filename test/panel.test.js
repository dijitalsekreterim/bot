const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const { createPanel, parseHoursForm, normalizePhone } = require("../src/panel/router");
const { localToMs } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul
const NOW = localToMs(2026, 12, 21, "08:00");
const PASSWORD = "cok-gizli-sifre-123";

async function start({ sendText = null } = {}) {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test", sendText });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => server.close(r));
  return { db, A, B, clock, logs, panel, base, close, client: (ip) => new Client(base, ip) };
}

class Client {
  constructor(base, ip) {
    this.base = base;
    this.ip = ip;
    this.jar = {};
  }
  async req(method, path, form, extraHeaders = {}) {
    const headers = { ...extraHeaders };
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
    return { status: res.status, location: res.headers.get("location"), headers: res.headers, text: await res.text() };
  }
  get(path) { return this.req("GET", path); }
  post(path, form, h) { return this.req("POST", path, form, h); }
  async csrf(path) {
    const r = await this.get(path);
    const m = /name="csrf" value="([0-9a-f]+)"/.exec(r.text);
    assert.ok(m, `csrf bulunamadı: ${path} (${r.status})`);
    return m[1];
  }
  // Formu sayfadaki CSRF ile gönderir
  async submit(pagePath, actionPath, form) {
    const csrf = await this.csrf(pagePath);
    return this.post(actionPath, { ...form, csrf });
  }
  async login(email, password = PASSWORD) {
    const csrf = await this.csrf("/panel/giris");
    return this.post("/panel/giris", { csrf, email, password });
  }
}

async function setupOwner(env, email = "sahip@ornek.com", businessId = env.A) {
  const c = env.client();
  const r = await c.post("/panel/kurulum", { t: env.panel.setupToken, business_id: String(businessId), email, password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}

async function addUser(env, email, businessId) {
  pdb.createUser(env.db, { email, passwordHash: await auth.hashPassword(PASSWORD), businessId, nowMs: NOW });
  const c = env.client();
  const r = await c.login(email);
  assert.equal(r.status, 303);
  return c;
}

function book(env, businessId, hhmm, name = "Ali", phone = "905551112233", day = 21) {
  const [service] = db_.getServices(env.db, businessId);
  const startMs = localToMs(2026, 12, day, hhmm);
  return db_.bookAppointment(env.db, { businessId, serviceId: service.id, phone, name, startMs, endMs: startMs + service.duration_min * 60000, nowMs: NOW });
}

const status = (env, id) => env.db.prepare("SELECT status FROM appointments WHERE id = ?").get(id).status;

test("kurulum bağlantısı hesap açar ve tekrar kullanılamaz", async () => {
  const env = await start();
  try {
    const token = env.panel.setupToken;
    assert.match(token, /^[0-9a-f]{48}$/);
    // KVKK/güvenlik: bağlantının anahtarı kayda yazılmaz, yalnızca oluşturulduğu yazılır
    assert.equal(env.logs.filter((l) => l.startsWith("Panel kurulum bağlantısı oluşturuldu")).length, 1);
    assert.ok(!env.logs.join("\n").includes(token));
    // veritabanında düz token yok, sadece özeti var
    const row = env.db.prepare("SELECT token_hash FROM panel_setup_tokens").get();
    assert.notEqual(row.token_hash, token);

    const c = env.client();
    assert.equal((await c.get("/panel/kurulum?t=" + "0".repeat(48))).status, 404);
    const page = await c.get("/panel/kurulum?t=" + token);
    assert.equal(page.status, 200);
    assert.match(page.text, /Kuaför A/);
    assert.match(page.text, /Kuaför B/);

    const short = await c.post("/panel/kurulum", { t: token, business_id: String(env.A), email: "a@b.co", password: "kisa", password2: "kisa" });
    assert.equal(short.status, 400);
    assert.match(short.text, /10–200 karakter/);

    const r = await c.post("/panel/kurulum", { t: token, business_id: String(env.B), email: "Sahip@Ornek.com", password: PASSWORD, password2: PASSWORD });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/randevular?m=kurulum");
    const user = pdb.getUserByEmail(env.db, "sahip@ornek.com");
    assert.equal(user.business_id, env.B);
    assert.ok(!user.password_hash.includes(PASSWORD));
    const home = await c.get("/panel/randevular?m=kurulum");
    assert.equal(home.status, 200);
    assert.match(home.text, /Kuaför B/);

    const again = await env.client().post("/panel/kurulum", { t: token, business_id: String(env.A), email: "kotu@ornek.com", password: PASSWORD, password2: PASSWORD });
    assert.equal(again.status, 410);
    assert.equal(pdb.countUsers(env.db), 1);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM panel_setup_tokens").get().n, 0);
  } finally {
    await env.close();
  }
});

test("yeniden başlatınca yeni kurulum bağlantısı, eskisi geçersiz; kullanıcı varsa bağlantı yok", async () => {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, "111");
  const p1 = createPanel(db, { now: () => NOW, log: () => {} });
  const p2 = createPanel(db, { now: () => NOW, log: () => {} });
  assert.notEqual(p1.setupToken, p2.setupToken);
  assert.equal(pdb.validSetupToken(db, p1.setupToken, NOW), false);
  assert.equal(pdb.validSetupToken(db, p2.setupToken, NOW), true);
  assert.equal(pdb.validSetupToken(db, p2.setupToken, NOW + 25 * 3600 * 1000), false); // 24 saat
  pdb.createUser(db, { email: "x@y.co", passwordHash: "x", businessId: 1, nowMs: NOW });
  const logs = [];
  const p3 = createPanel(db, { now: () => NOW, log: (m) => logs.push(m) });
  assert.equal(p3.setupToken, null);
  assert.equal(logs.length, 0);
});

test("giriş: doğru/yanlış şifre; e-posta+IP başına deneme sınırı sahibini kilitlemez", async () => {
  const env = await start();
  try {
    await setupOwner(env);
    const bad = await env.client("10.0.0.1").login("sahip@ornek.com", "yanlis-sifre-000");
    assert.equal(bad.status, 401);
    assert.match(bad.text, /E-posta ya da şifre hatalı/);
    assert.equal((await env.client("10.0.0.1").login("yok@ornek.com", PASSWORD)).status, 401);

    const ok = env.client("10.0.0.2");
    const r = await ok.login("sahip@ornek.com");
    assert.equal(r.status, 303);
    assert.match(ok.jar.ds_panel, /^[0-9a-f]{64}$/);
    assert.equal((await ok.get("/panel/randevular")).status, 200);

    // Saldırgan kendi IP'sinden 5 hatalı deneme yapar -> sadece o IP + e-posta çifti kilitlenir
    for (let i = 0; i < 4; i++) assert.equal((await env.client("6.6.6.6").login("sahip@ornek.com", "yanlis-sifre-000")).status, 401);
    const blocked = await env.client("6.6.6.6").login("sahip@ornek.com");
    assert.equal(blocked.status, 303); // 4 hatadan sonra doğru şifre hâlâ geçer (ve çifti sıfırlar)
    for (let i = 0; i < 5; i++) assert.equal((await env.client("6.6.6.6").login("sahip@ornek.com", "yanlis-sifre-000")).status, 401);
    const locked = await env.client("6.6.6.6").login("sahip@ornek.com");
    assert.equal(locked.status, 429);
    assert.match(locked.text, /Çok fazla başarısız deneme/);
    // sahip kendi IP'sinden girebilir
    assert.equal((await env.client("10.2.0.1").login("sahip@ornek.com")).status, 303);
    env.clock.t += 16 * 60 * 1000; // 15 dk sonra saldırganın çifti de açılır
    assert.equal((await env.client("6.6.6.6").login("sahip@ornek.com")).status, 303);
  } finally {
    await env.close();
  }
});

test("giriş: e-posta başına üst sınır (30) dağıtık denemeleri durdurur", async () => {
  const env = await start();
  try {
    await setupOwner(env);
    for (let i = 0; i < 30; i++) assert.equal((await env.client(`10.1.${i}.1`).login("sahip@ornek.com", "yanlis-sifre-000")).status, 401);
    assert.equal((await env.client("10.2.0.1").login("sahip@ornek.com")).status, 429);
    env.clock.t += 16 * 60 * 1000;
    assert.equal((await env.client("10.2.0.1").login("sahip@ornek.com")).status, 303);
  } finally {
    await env.close();
  }
});

test("giriş: IP başına deneme sınırı (X-Forwarded-For'un vekilin eklediği son adresi)", async () => {
  const env = await start();
  try {
    await setupOwner(env);
    // İlk adres saldırganın uydurduğu değer; her denemede değiştirse de sınır son adrese (gerçek IP) göre işler
    for (let i = 0; i < 20; i++) assert.equal((await env.client(`1.2.3.${i}, 7.7.7.7`).login(`baska${i}@ornek.com`, "yanlis-sifre-000")).status, 401);
    assert.equal((await env.client("9.9.9.9, 7.7.7.7").login("sahip@ornek.com")).status, 429);
    assert.equal((await env.client("7.7.7.7").login("sahip@ornek.com")).status, 429);
    assert.equal((await env.client("8.8.8.8").login("sahip@ornek.com")).status, 303);
    // başarılı giriş IP sayacını artırmaz
    for (let i = 0; i < 25; i++) assert.equal((await env.client("6.6.6.6").login("sahip@ornek.com")).status, 303);
  } finally {
    await env.close();
  }
});

test("giriş: aynı anda gönderilen denemeler sınırı aşamaz", async () => {
  const env = await start();
  try {
    await setupOwner(env);
    const clients = [];
    for (let i = 0; i < 12; i++) {
      const c = env.client("10.9.0.1");
      clients.push({ c, csrf: await c.csrf("/panel/giris") });
    }
    const results = await Promise.all(
      clients.map(({ c, csrf }) => c.post("/panel/giris", { csrf, email: "sahip@ornek.com", password: "yanlis-sifre-000" }))
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 5, statuses.join(","));
    assert.equal(statuses.filter((s) => s === 429).length, 7, statuses.join(","));
  } finally {
    await env.close();
  }
});

test("geçersiz istek adresi 400 döner, süreç ayakta kalır", async () => {
  const env = await start();
  try {
    const { requestUrl } = require("../src/panel/router");
    assert.equal(requestUrl("//a:99999/"), null);
    assert.equal(requestUrl("/panel/giris?m=x").pathname, "/panel/giris");
    const port = new URL(env.base).port;
    const raw = (target) =>
      new Promise((resolve, reject) => {
        const net = require("node:net");
        const sock = net.connect(port, "127.0.0.1", () => sock.end(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let out = "";
        sock.on("data", (d) => (out += d));
        sock.on("end", () => resolve(out));
        sock.on("error", reject);
      });
    assert.match(await raw("//a:99999/panel"), /^HTTP\/1\.1 400/);
    assert.match(await raw("/panel/giris"), /^HTTP\/1\.1 200/);
  } finally {
    await env.close();
  }
});

test("oturum çerezi olmadan sayfalar açılmaz", async () => {
  const env = await start();
  try {
    const c = env.client();
    for (const p of ["/panel", "/panel/randevular", "/panel/hizmetler", "/panel/saatler", "/panel/ayarlar", "/panel/randevular/yeni"]) {
      const r = await c.get(p);
      assert.equal(r.status, 303, p);
      assert.equal(r.location, "/panel/giris");
    }
    c.jar.ds_panel = "a".repeat(64);
    assert.equal((await c.get("/panel/randevular")).status, 303);
    const before = env.db.prepare("SELECT COUNT(*) AS n FROM services").get().n;
    assert.equal((await c.post("/panel/hizmetler/yeni", { name: "X", duration_min: "30" })).status, 303);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM services").get().n, before);
  } finally {
    await env.close();
  }
});

test("çerez ayarları ve güvenlik başlıkları", async () => {
  const env = await start();
  try {
    const c = env.client();
    const r = await c.post("/panel/kurulum", { t: env.panel.setupToken, business_id: String(env.A), email: "s@ornek.com", password: PASSWORD, password2: PASSWORD });
    const sc = r.headers.getSetCookie().find((x) => x.startsWith("ds_panel="));
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /Secure/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Path=\/panel/);
    const page = await c.get("/panel/randevular");
    assert.match(page.headers.get("content-security-policy"), /default-src 'self'.*frame-ancestors 'none'.*base-uri 'none'/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("referrer-policy"), "same-origin");
    // oturum veritabanında özet olarak saklanır
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM panel_sessions WHERE id_hash = ?").get(c.jar.ds_panel).n, 0);
    // çok büyük istek gövdesi reddedilir
    const big = await c.post("/panel/hizmetler/yeni", { name: "x".repeat(70 * 1024) });
    assert.equal(big.status, 413);
    // çıkış oturumu siler
    const out = await c.submit("/panel/randevular", "/panel/cikis", {});
    assert.equal(out.location, "/panel/giris?m=cikis");
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM panel_sessions").get().n, 0);
    assert.equal((await c.get("/panel/randevular")).status, 303);
  } finally {
    await env.close();
  }
});

test("CSRF token'ı olmayan ya da yanlış olan POST reddedilir", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const count = () => env.db.prepare("SELECT COUNT(*) AS n FROM services").get().n;
    const before = count();
    assert.equal((await c.post("/panel/hizmetler/yeni", { name: "Fön", duration_min: "20" })).status, 403);
    assert.equal((await c.post("/panel/hizmetler/yeni", { name: "Fön", duration_min: "20", csrf: "f".repeat(48) })).status, 403);
    assert.equal(count(), before);
    assert.equal((await c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Fön", duration_min: "20" })).status, 303);
    assert.equal(count(), before + 1);
    // giriş formu da CSRF ister
    const anon = env.client();
    assert.equal((await anon.post("/panel/giris", { email: "sahip@ornek.com", password: PASSWORD })).status, 403);
  } finally {
    await env.close();
  }
});

test("işletmeler birbirinin verisini göremez ve değiştiremez", async () => {
  const env = await start();
  try {
    const a = await setupOwner(env, "a@ornek.com", env.A);
    const b = await addUser(env, "b@ornek.com", env.B);
    const bAppt = book(env, env.B, "11:00", "Bora Müşteri");
    const aAppt = book(env, env.A, "11:00", "Ayşe Müşteri");

    const listA = await a.get("/panel/randevular?g=tumu");
    assert.match(listA.text, /Ayşe Müşteri/);
    assert.doesNotMatch(listA.text, /Bora Müşteri/);
    const listB = await b.get("/panel/randevular?g=tumu");
    assert.match(listB.text, /Bora Müşteri/);
    assert.doesNotMatch(listB.text, /Ayşe Müşteri/);

    const g = await a.get(`/panel/randevular/${bAppt}/iptal`);
    assert.equal(g.status, 303);
    assert.equal(g.location, "/panel/randevular?m=iptal_yok");
    const p = await a.submit("/panel/randevular", `/panel/randevular/${bAppt}/iptal`, {});
    assert.equal(p.location, "/panel/randevular?m=iptal_yok");
    assert.equal(status(env, bAppt), "confirmed");
    assert.equal(status(env, aAppt), "confirmed");

    const bService = db_.getServices(env.db, env.B)[0];
    assert.equal((await a.get(`/panel/hizmetler/${bService.id}`)).status, 404);
    assert.equal((await a.submit("/panel/hizmetler", `/panel/hizmetler/${bService.id}`, { name: "Hack", duration_min: "10" })).status, 404);
    assert.equal((await a.submit("/panel/hizmetler", `/panel/hizmetler/${bService.id}/durum`, { active: "0" })).status, 404);
    assert.equal(db_.getServices(env.db, env.B)[0].name, bService.name);
    // A'nın elle randevu formunda B'nin hizmeti seçilemez
    const r = await a.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(bService.id), date: "2026-12-21", time: "12:00", name: "X" });
    assert.equal(r.status, 400);
  } finally {
    await env.close();
  }
});

test("hizmet ekleme, düzenleme, doğrulama ve pasif yapma", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const add = (form) => c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", form);
    let r = await add({ name: "", duration_min: "30" });
    assert.equal(r.status, 400);
    assert.match(r.text, /Hizmet adı boş olamaz/);
    r = await add({ name: "Kısa", duration_min: "3" });
    assert.equal(r.status, 400);
    assert.match(r.text, /5 ile 480/);
    r = await add({ name: "Uzun", duration_min: "481" });
    assert.equal(r.status, 400);
    r = await add({ name: "Ondalık", duration_min: "30.5" });
    assert.equal(r.status, 400);
    r = await add({ name: "x".repeat(61), duration_min: "30" });
    assert.equal(r.status, 400);
    r = await add({ name: "Manikür", duration_min: "40", price_text: "250 TL", sort: "5" });
    assert.equal(r.status, 303);
    const s = env.db.prepare("SELECT * FROM services WHERE business_id = ? AND name = 'Manikür'").get(env.A);
    assert.equal(s.duration_min, 40);
    assert.equal(s.price_text, "250 TL");
    assert.equal(s.sort, 5);

    r = await c.submit(`/panel/hizmetler/${s.id}`, `/panel/hizmetler/${s.id}`, { name: "Manikür + Bakım", duration_min: "60", price_text: "", sort: "2" });
    assert.equal(r.status, 303);
    const s2 = pdb.getServiceAny(env.db, env.A, s.id);
    assert.equal(s2.name, "Manikür + Bakım");
    assert.equal(s2.duration_min, 60);
    assert.equal(s2.price_text, null);

    r = await c.submit("/panel/hizmetler", `/panel/hizmetler/${s.id}/durum`, { active: "0" });
    assert.equal(r.status, 303);
    assert.equal(pdb.getServiceAny(env.db, env.A, s.id).active, 0);
    assert.ok(!db_.getServices(env.db, env.A).some((x) => x.id === s.id)); // bot artık göstermez
    const list = await c.get("/panel/hizmetler");
    assert.match(list.text, /Pasif/);
  } finally {
    await env.close();
  }
});

test("çalışma saatleri doğrulanır ve mevcut biçimde kaydedilir", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const before = pdb.getBusiness(env.db, env.A).hours_json;
    const form = {};
    for (let d = 1; d <= 5; d++) Object.assign(form, { [`a1_${d}`]: "09:00", [`b1_${d}`]: "18:00" });
    form.closed_0 = "1";
    Object.assign(form, { a1_6: "10:00", b1_6: "13:00", a2_6: "14:00", b2_6: "17:00" });

    let r = await c.submit("/panel/saatler", "/panel/saatler", { ...form, a1_2: "18:00", b1_2: "09:00" });
    assert.equal(r.status, 400);
    assert.match(r.text, /Salı: kapanış saati açılıştan sonra olmalı/);
    r = await c.submit("/panel/saatler", "/panel/saatler", { ...form, a2_6: "12:00" });
    assert.equal(r.status, 400);
    assert.match(r.text, /ikinci aralık birinci aralık bittikten sonra/);
    r = await c.submit("/panel/saatler", "/panel/saatler", { ...form, a1_3: "9:00" });
    assert.equal(r.status, 400);
    r = await c.submit("/panel/saatler", "/panel/saatler", { ...form, a1_4: "", b1_4: "" });
    assert.equal(r.status, 400);
    assert.match(r.text, /Perşembe/);
    assert.equal(pdb.getBusiness(env.db, env.A).hours_json, before);

    r = await c.submit("/panel/saatler", "/panel/saatler", form);
    assert.equal(r.status, 303);
    assert.deepEqual(pdb.getBusiness(env.db, env.A).hours, {
      0: [], 1: [["09:00", "18:00"]], 2: [["09:00", "18:00"]], 3: [["09:00", "18:00"]], 4: [["09:00", "18:00"]], 5: [["09:00", "18:00"]],
      6: [["10:00", "13:00"], ["14:00", "17:00"]],
    });
    // bot da yeni saatleri kullanır
    assert.deepEqual(db_.getBusinessByPhoneNumberId(env.db, "111").hours["6"], [["10:00", "13:00"], ["14:00", "17:00"]]);
    const page = await c.get("/panel/saatler");
    assert.match(page.text, /name="a2_6" value="14:00"/);
  } finally {
    await env.close();
  }
});

test("ayarlar doğrulanır ve kaydedilir", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const good = { name: "Yeni Ad", slot_step_min: "15", min_lead_min: "30", booking_days: "21", max_active_per_customer: "2" };
    assert.equal((await c.submit("/panel/ayarlar", "/panel/ayarlar", { ...good, slot_step_min: "25" })).status, 400);
    assert.equal((await c.submit("/panel/ayarlar", "/panel/ayarlar", { ...good, booking_days: "61" })).status, 400);
    assert.equal((await c.submit("/panel/ayarlar", "/panel/ayarlar", { ...good, max_active_per_customer: "0" })).status, 400);
    assert.equal((await c.submit("/panel/ayarlar", "/panel/ayarlar", good)).status, 303);
    const b = pdb.getBusiness(env.db, env.A);
    assert.deepEqual([b.name, b.slot_step_min, b.min_lead_min, b.booking_days, b.max_active_per_customer], ["Yeni Ad", 15, 30, 21, 2]);
  } finally {
    await env.close();
  }
});

test("elle randevu: kayıt, çakışma reddi, çalışma saati kontrolü", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const service = db_.getServices(env.db, env.A)[0]; // Saç kesimi 30 dk
    const add = (form) => c.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(service.id), date: "2026-12-21", ...form });

    let r = await add({ time: "10:00", name: "Telefonla Gelen", phone: "0532 123 45 67" });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/randevular?m=eklendi");
    const appt = env.db.prepare("SELECT * FROM appointments WHERE customer_name = 'Telefonla Gelen'").get();
    assert.equal(appt.customer_phone, "905321234567");
    assert.equal(db_.getCustomerPhone(env.db, env.A, "905321234567"), "905321234567");

    r = await add({ time: "10:15", name: "Çakışan" });
    assert.equal(r.status, 400);
    assert.match(r.text, /çakışıyor/);
    assert.match(r.text, /O gün için boş saatler/);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE customer_name = 'Çakışan'").get().n, 0);

    r = await add({ time: "20:00", name: "Akşamcı" });
    assert.equal(r.status, 400);
    assert.match(r.text, /çalışma saatleri dışında/);
    r = await add({ time: "20:00", name: "Akşamcı", outside: "1" });
    assert.equal(r.status, 303);

    r = await add({ time: "07:00", name: "Geçmiş" });
    assert.equal(r.status, 400);
    assert.match(r.text, /Geçmiş bir saate/);
    assert.equal((await add({ time: "25:00", name: "X" })).status, 400);
    assert.equal((await add({ time: "11:00", name: "X", date: "2026-02-30" })).status, 400);
    assert.equal((await add({ time: "11:00", name: "X", phone: "12ab" })).status, 400);
    assert.equal((await add({ time: "11:00", name: "" })).status, 400);

    // telefonsuz randevu: hatırlatma denenmez
    r = await add({ time: "12:00", name: "Kapıdan Gelen" });
    assert.equal(r.status, 303);
    const walk = env.db.prepare("SELECT * FROM appointments WHERE customer_name = 'Kapıdan Gelen'").get();
    assert.match(walk.customer_phone, /^elle:/);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM reminders_sent WHERE appointment_id = ? AND result = 'skipped'").get(walk.id).n, 2);
    const list = await c.get("/panel/randevular?g=bugun");
    assert.match(list.text, /Kapıdan Gelen/);
    assert.match(list.text, /Telefon yok/);
    assert.match(list.text, /\+905321234567/);

    // bot da bu saati dolu görür
    const id = db_.bookAppointment(env.db, { businessId: env.A, serviceId: service.id, phone: "905550000000", name: "Bot", startMs: localToMs(2026, 12, 21, "10:00"), endMs: localToMs(2026, 12, 21, "10:30"), nowMs: NOW });
    assert.equal(id, null);
  } finally {
    await env.close();
  }
});

test("sahip iptali: durum iptal olur, isteğe bağlı WhatsApp bildirimi", async () => {
  const sent = [];
  let fail = false;
  const env = await start({
    sendText: async (pnid, to, body) => {
      if (fail) throw new Error("ağ hatası");
      sent.push({ pnid, to, body });
      return true;
    },
  });
  try {
    const c = await setupOwner(env);
    // kullanıcı kimliğiyle gelen müşteri, telefonu biliniyor
    db_.upsertCustomer(env.db, env.A, { key: "TR.123", phone: "905301112233", name: "Ali" }, NOW);
    const id1 = book(env, env.A, "10:00", "Ali", "TR.123");
    const id2 = book(env, env.A, "11:00", "Veli", "TR.999"); // telefonu bilinmiyor
    const id3 = book(env, env.A, "12:00", "Can", "905551234567");

    const list = await c.get("/panel/randevular?v=liste");
    assert.match(list.text, /\+905301112233/);
    assert.match(list.text, /WhatsApp kullanıcısı/);

    const confirm = await c.get(`/panel/randevular/${id1}/iptal`);
    assert.equal(confirm.status, 200);
    assert.match(confirm.text, /Müşteriye WhatsApp ile bildir/);
    let r = await c.submit(`/panel/randevular/${id1}/iptal`, `/panel/randevular/${id1}/iptal`, { notify: "1" });
    assert.equal(r.location, "/panel/randevular?m=iptal_bildirildi");
    assert.equal(status(env, id1), "cancelled");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].pnid, "111");
    assert.equal(sent[0].to, "905301112233");
    assert.match(sent[0].body, /Kuaför A.*iptal edildi/);

    r = await c.submit(`/panel/randevular/${id2}/iptal`, `/panel/randevular/${id2}/iptal`, {});
    assert.equal(r.location, "/panel/randevular?m=iptal");
    assert.equal(status(env, id2), "cancelled");
    assert.equal(sent.length, 1);

    fail = true;
    r = await c.submit(`/panel/randevular/${id3}/iptal`, `/panel/randevular/${id3}/iptal`, { notify: "1" });
    assert.equal(r.location, "/panel/randevular?m=iptal_bildirilemedi");
    assert.equal(status(env, id3), "cancelled");
    const page = await c.get(r.location);
    assert.match(page.text, /bildirimi gönderilemedi/);

    // iptal edilmiş randevu tekrar iptal edilemez
    r = await c.submit("/panel/randevular", `/panel/randevular/${id1}/iptal`, {});
    assert.equal(r.location, "/panel/randevular?m=iptal_yok");
    // saat tekrar boşa çıktı
    assert.ok(book(env, env.A, "10:00", "Yeni"));
  } finally {
    await env.close();
  }
});

test("müşteri adı HTML olarak kaçışlanır", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const evil = `<script>alert("x")</script>`;
    const id = book(env, env.A, "10:00", evil);
    db_.upsertCustomer(env.db, env.A, { key: "905551112233", phone: "905551112233\"><img src=x>", name: evil }, NOW);
    for (const p of ["/panel/randevular", `/panel/randevular/${id}/iptal`]) {
      const r = await c.get(p);
      assert.ok(!r.text.includes("<script>alert"), p);
      assert.ok(!r.text.includes("<img src=x>"), p);
      assert.match(r.text, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
    }
    await c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "<b>kalın</b>", duration_min: "30" });
    const s = await c.get("/panel/hizmetler");
    assert.ok(!s.text.includes("<b>kalın</b>"));
    assert.match(s.text, /&lt;b&gt;kalın&lt;\/b&gt;/);
  } finally {
    await env.close();
  }
});

test("randevu listesi: gün grupları, filtreler ve sayılar", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    book(env, env.A, "10:00", "Bugünkü");
    book(env, env.A, "10:00", "Yarınki", "905551112233", 22);
    book(env, env.A, "10:00", "Gelecek Hafta", "905551112233", 29);
    const past = book(env, env.A, "10:00", "Geçen Hafta", "905551112233", 14);
    const all = await c.get("/panel/randevular?v=liste");
    assert.match(all.text, /Bugün · 21 Aralık Pazartesi/);
    assert.match(all.text, /Yarın · 22 Aralık Salı/);
    assert.match(all.text, /Gelecek Hafta/);
    assert.doesNotMatch(all.text, /Geçen Hafta/);
    assert.match(all.text, /<b>1<\/b><span>Bugün<\/span>/);
    assert.match(all.text, /<b>2<\/b><span>Bu hafta<\/span>/);
    const today = await c.get("/panel/randevular?g=bugun");
    assert.match(today.text, /Bugünkü/);
    assert.doesNotMatch(today.text, /Yarınki/);
    const week = await c.get("/panel/randevular?g=hafta");
    assert.match(week.text, /Yarınki/);
    assert.doesNotMatch(week.text, /Gelecek Hafta/);
    const old = await c.get("/panel/randevular?g=gecmis");
    assert.match(old.text, /Geçen Hafta/);
    assert.match(old.text, /Tamamlandı/);
    assert.ok(past);
  } finally {
    await env.close();
  }
});

test("şifre değiştirme diğer oturumları kapatır", async () => {
  const env = await start();
  try {
    const c1 = await setupOwner(env);
    const c2 = env.client();
    assert.equal((await c2.login("sahip@ornek.com")).status, 303);
    let r = await c1.submit("/panel/sifre", "/panel/sifre", { current: "yanlis-sifre-000", password: "yeni-sifre-12345", password2: "yeni-sifre-12345" });
    assert.equal(r.status, 400);
    r = await c1.submit("/panel/sifre", "/panel/sifre", { current: PASSWORD, password: "kisa", password2: "kisa" });
    assert.equal(r.status, 400);
    r = await c1.submit("/panel/sifre", "/panel/sifre", { current: PASSWORD, password: "yeni-sifre-12345", password2: "yeni-sifre-12345" });
    assert.equal(r.status, 303);
    assert.equal((await c1.get("/panel/randevular")).status, 200);
    assert.equal((await c2.get("/panel/randevular")).status, 303);
    assert.equal((await env.client().login("sahip@ornek.com")).status, 401);
    assert.equal((await env.client().login("sahip@ornek.com", "yeni-sifre-12345")).status, 303);
  } finally {
    await env.close();
  }
});

test("yardımcılar: saat formu ve telefon biçimi", () => {
  const { hours, error } = parseHoursForm({ closed_0: "1", a1_1: "09:00", b1_1: "18:00", closed_2: "1", closed_3: "1", closed_4: "1", closed_5: "1", closed_6: "1" });
  assert.equal(error, null);
  assert.deepEqual(hours["1"], [["09:00", "18:00"]]);
  assert.deepEqual(hours["0"], []);
  assert.equal(normalizePhone("05321234567").phone, "905321234567");
  assert.equal(normalizePhone("+90 532 123 45 67").phone, "905321234567");
  assert.equal(normalizePhone("532 123 4567").phone, "905321234567");
  assert.equal(normalizePhone("").phone, null);
  assert.ok(normalizePhone("123").error);
  // eksik haneli yerel numara ya da 0 ile başlayan ülke kodu kabul edilmez
  assert.ok(normalizePhone("0532123456").error);
  assert.ok(normalizePhone("+0532123456").error);
  assert.equal(normalizePhone("0044 20 7946 0958").phone, "442079460958");
});

test("işletme bilgileri sayfası: kaydet, doğrula, kaçış, CSRF, işletmeye özel", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const page = await c.get("/panel/bilgiler");
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/panel\/bilgiler" class="on">İşletme bilgileri/);
    assert.match((await c.get("/panel/randevular")).text, /href="\/panel\/bilgiler"/);
    assert.equal((await c.post("/panel/bilgiler", { address: "x" })).status, 403);

    const bad = await c.submit("/panel/bilgiler", "/panel/bilgiler", { address: '"><script>x</script>', maps_url: "javascript:alert(1)" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /https:\/\//);
    assert.doesNotMatch(bad.text, /<script>x/);
    assert.match(bad.text, /&lt;script&gt;/);

    const ok = await c.submit("/panel/bilgiler", "/panel/bilgiler", { address: "Fatih Mah. No 5", maps_url: "https://maps.app.goo.gl/x", phone_display: "0274 123 45 67", about: "Merhaba <b>" });
    assert.equal(ok.status, 303);
    const again = await c.get(ok.location);
    assert.match(again.text, /kaydedildi/);
    assert.match(again.text, /Merhaba &lt;b&gt;/);
    const row = env.db.prepare("SELECT address, maps_url, phone_display, about FROM businesses WHERE id = ?").get(env.A);
    assert.equal(row.address, "Fatih Mah. No 5");
    assert.equal(row.maps_url, "https://maps.app.goo.gl/x");
    const other = env.db.prepare("SELECT address FROM businesses WHERE id = ?").get(env.B);
    assert.equal(other.address, null);
  } finally {
    await env.close();
  }
});

test("kapalı günler panelden eklenir ve silinir; randevulu günde uyarır; başka işletmeyi etkilemez", async () => {
  const s = await start();
  try {
    const kapali = require("../src/kapali");
    const c = await setupOwner(s);
    let r = await c.submit("/panel/saatler", "/panel/saatler/kapali", { from: "2027-01-01", to: "" });
    assert.match(r.location, /m=kapali_eklendi/);
    r = await c.get("/panel/saatler");
    assert.match(r.text, /1 Ocak Cuma/);
    const rows = (id) => kapali.list(s.db.prepare("SELECT * FROM businesses WHERE id = ?").get(id), NOW);
    assert.deepEqual(rows(s.A), ["2027-01-01"]);
    assert.deepEqual(rows(s.B), []);
    r = await c.submit("/panel/saatler", "/panel/saatler/kapali", { from: "2020-01-01", to: "" });
    assert.equal(r.status, 400);
    assert.match(r.text, /Geçmiş bir tarih/);
    const st = localToMs(2026, 12, 24, "14:00");
    db_.bookAppointment(s.db, { businessId: s.A, serviceId: db_.getServices(s.db, s.A)[0].id, phone: "905550000001", name: "Ali", startMs: st, endMs: st + 30 * 60000, nowMs: NOW });
    r = await c.submit("/panel/saatler", "/panel/saatler/kapali", { from: "2026-12-24", to: "2026-12-25" });
    assert.match(r.location, /m=kapali_randevulu/);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE status = 'confirmed'").get().n, 1); // randevu silinmez
    r = await c.submit("/panel/saatler", "/panel/saatler/kapali-sil", { d: "2027-01-01" });
    assert.match(r.location, /m=kapali_silindi/);
    assert.deepEqual(rows(s.A), ["2026-12-24", "2026-12-25"]);
    assert.equal((await c.post("/panel/saatler/kapali", { from: "2027-02-01" })).status, 403); // CSRF anahtarı yok
  } finally {
    s.close();
  }
});
