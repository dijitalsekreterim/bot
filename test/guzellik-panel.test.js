// Panel: güzellik merkezi özellikleri (uçtan uca). Sahte numaralar.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const g = require("../src/guzellik");
const booking = require("../src/booking");
const katilim = require("../src/katilim");
const { createPanel } = require("../src/panel/router");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "10:00");
const PASSWORD = "cok-gizli-sifre-123";

async function start() {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Güzellik A");
  const B = db_.seedDemoBusiness(db, "222", "Güzellik B");
  const clock = { t: NOW };
  const panel = createPanel(db, { now: () => clock.t, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, A, B, clock, panel, base, close: () => new Promise((r) => server.close(r)) };
}

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  async req(method, path, form) {
    const headers = {};
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const res = await fetch(this.base + path, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/Max-Age=0/.test(c) || !nv.slice(i + 1)) delete this.jar[nv.slice(0, i)];
      else this.jar[nv.slice(0, i)] = nv.slice(i + 1);
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  }
  get(p) { return this.req("GET", p); }
  async csrf() {
    const r = await this.get("/panel/randevular");
    return /name="csrf" value="([0-9a-f]+)"/.exec(r.text)[1];
  }
  async post(p, form) { return this.req("POST", p, { ...form, csrf: await this.csrf() }); }
}
async function owner(env, businessId = env.A, email = "sahip@ornek.com") {
  const c = new Client(env.base);
  if (businessId !== env.A) {
    // ikinci işletme: kullanıcı oluşturulup giriş yapılır (kurulum bağlantısı tek kullanımlık)
    pdb.createUser(env.db, { email, passwordHash: await auth.hashPassword(PASSWORD), businessId, nowMs: NOW });
    const g0 = await c.get("/panel/giris");
    const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(g0.text)[1];
    assert.equal((await c.req("POST", "/panel/giris", { csrf, email, password: PASSWORD })).status, 303);
    return c;
  }
  const r = await c.req("POST", "/panel/kurulum", { t: env.panel.setupToken, business_id: String(businessId), email, password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}

test("özellik kapalıyken sayfalar kapalı, sekmeler görünmez; açınca cihaz, bölge ve paket sayfaları çalışır", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    let r = await c.get("/panel/randevular");
    assert.doesNotMatch(r.text, /Cihaz \/ oda<\/a>/);
    r = await c.get("/panel/kaynaklar");
    assert.match(r.text, /Bu özellik kapalı/);
    r = await c.get("/panel/ayarlar");
    assert.match(r.text, /Güzellik merkezi özellikleri/);
    r = await c.post("/panel/guzellik", { on: "1", kadin: "1" });
    assert.equal(r.location, "/panel/guzellik?m=g_guzellik");
    const b = env.db.prepare("SELECT * FROM businesses WHERE id = ?").get(env.A);
    assert.equal(b.guzellik_on, 1);
    assert.equal(b.sadece_kadin, 1);
    assert.equal(b.uzman_cinsiyet, 0);

    r = await c.post("/panel/kaynaklar/ekle", { name: "Lazer cihazı", type: "cihaz", count: "1" });
    assert.equal(r.location, "/panel/kaynaklar?m=g_kaynak_eklendi");
    r = await c.post("/panel/kaynaklar/ekle", { name: "", type: "cihaz", count: "1" });
    assert.equal(r.status, 400);
    const res = g.listResources(env.db, env.A)[0];
    r = await c.get("/panel/kaynaklar");
    assert.match(r.text, /Lazer cihazı/);
    assert.match(r.text, /Cihaz \/ oda<\/a>/);

    // Hizmet formu: kaynak, bölge seçmeli, bilgi metinleri
    const svc = db_.getServices(env.db, env.A)[0];
    r = await c.get(`/panel/hizmetler/${svc.id}`);
    assert.match(r.text, /Bölge seçmeli/);
    assert.match(r.text, /tıbbi tavsiye değildir/);
    r = await c.post(`/panel/hizmetler/${svc.id}`, { name: "Lazer epilasyon", duration_min: "30", sort: "1", price_text: "", [`res_${res.id}`]: "1", region_select: "1", setup_min: "10", before_info: "Ağda yapmayın.", after_info: "Güneşten korunun." });
    assert.equal(r.status, 303);
    const s2 = env.db.prepare("SELECT * FROM services WHERE id = ?").get(svc.id);
    assert.equal(s2.region_select, 1);
    assert.equal(s2.setup_min, 10);
    assert.equal(s2.before_info, "Ağda yapmayın.");
    assert.deepEqual(g.serviceResourceIds(env.db, env.A, svc.id), [res.id]);

    r = await c.post(`/panel/hizmetler/${svc.id}/bolgeler/sablon`, {});
    assert.equal(g.listRegions(env.db, env.A, svc.id).length, 12);
    r = await c.post(`/panel/hizmetler/${svc.id}/bolgeler/ekle`, { name: "Parmak", minutes: "5", price_text: "150 TL" });
    assert.equal(g.listRegions(env.db, env.A, svc.id).length, 13);
    r = await c.get(`/panel/hizmetler/${svc.id}/bolgeler`);
    assert.match(r.text, /Parmak/);

    // Paket sat
    r = await c.post("/panel/paketler/ekle", { phone: "0555 111 00 01", name: "Ayla", service_id: String(svc.id), total: "8", interval_weeks: "6", price_text: "6.000 TL", note: "" });
    assert.equal(r.location, "/panel/paketler?m=g_paket_eklendi");
    r = await c.post("/panel/paketler/ekle", { phone: "abc", service_id: String(svc.id), total: "8", interval_weeks: "6" });
    assert.equal(r.status, 400);
    r = await c.get("/panel/paketler");
    assert.match(r.text, /8 seanstan 8 kaldı/);
    assert.doesNotMatch(r.text.replace(/href="[^"]*"/g, ""), /905551110001/, "tam numara sayfa metninde görünmez");
  } finally { await env.close(); }
});

test("randevu ayrıntısında atış kaydı, müşteri kartında paket ve seans geçmişi; başka işletme göremez", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const other = await owner(env, env.B, "diger@ornek.com");
    g.saveSettings(env.db, env.A, { on: true });
    g.saveSettings(env.db, env.B, { on: true });
    const svc = db_.getServices(env.db, env.A)[0];
    const rid = g.addResource(env.db, env.A, { name: "Lazer cihazı", type: "cihaz", count: 1 }, NOW);
    g.setServiceResources(env.db, env.A, svc.id, [rid]);
    const biz = db_.getBusinessByPhoneNumberId(env.db, "111");
    const r1 = booking.tryBook(env.db, { business: biz, service: svc, startMs: NOW + 3600000, nowMs: NOW, phone: "905551110001", name: "Ayla", owner: true });
    assert.ok(r1.id);
    g.sellPackage(env.db, env.A, { customerKey: "905551110001", serviceId: svc.id, total: 6, interval_weeks: 4 }, NOW);
    env.clock.t = NOW + 2 * 3600000;
    katilim.mark(env.db, env.A, r1.id, "geldi", env.clock.t);
    let r = await c.get(`/panel/randevular/${r1.id}`);
    assert.match(r.text, /Lazer cihazı: seans kaydı/);
    r = await c.post(`/panel/randevular/${r1.id}/atis`, { resource_id: String(rid), shots: "850", region: "Kol", note: "12 J" });
    assert.equal(r.location, `/panel/randevular/${r1.id}?m=g_atis`);
    r = await c.get(`/panel/musteri?k=905551110001`);
    assert.match(r.text, /6 seanstan 5 kaldı/);
    assert.match(r.text, /850 atış/);
    r = await c.get(`/panel/kaynaklar/${rid}`);
    assert.match(r.text, /850/);
    // Başka işletme
    r = await other.post(`/panel/randevular/${r1.id}/atis`, { resource_id: String(rid), shots: "1" });
    assert.match(r.location, /g_hata/);
    r = await other.get(`/panel/kaynaklar/${rid}`);
    assert.equal(r.status, 404);
    r = await other.get("/panel/paketler");
    assert.doesNotMatch(r.text, /seanstan/);
    assert.equal(g.sessionFor(env.db, env.A, r1.id, rid).shots, 850);
  } finally { await env.close(); }
});

test("personel formunda uzman cinsiyeti yalnızca özellik açıkken var ve kaydedilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    let r = await c.get("/panel/personel/yeni");
    assert.doesNotMatch(r.text, /Uzman cinsiyeti/);
    g.saveSettings(env.db, env.A, { on: true, genderPref: true });
    r = await c.get("/panel/personel/yeni");
    assert.match(r.text, /Uzman cinsiyeti/);
    r = await c.post("/panel/personel/yeni", { name: "Selin", description: "", sort: "0", gender: "kadin" });
    assert.equal(r.status, 303);
    assert.equal(env.db.prepare("SELECT gender FROM staff WHERE business_id = ? AND name = 'Selin'").get(env.A).gender, "kadin");
  } finally { await env.close(); }
});
