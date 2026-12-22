// Personel girişi (yalnızca kendi takvimi) ve paneli ana ekrana ekleme (manifest, hizmet çalışanı, simgeler)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const zlib = require("node:zlib");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "10:00");
const PASSWORD = "cok-gizli-sifre-123";

async function start() {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const clock = { t: NOW };
  const panel = createPanel(db, { now: () => clock.t, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, A, clock, panel, base, close: () => new Promise((r) => server.close(r)) };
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
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get("location"), headers: res.headers, buf, text: buf.toString("utf8") };
  }
  get(p) { return this.req("GET", p); }
  async csrf(page = "/panel/randevular") {
    const r = await this.get(page);
    return /name="csrf" value="([0-9a-f]+)"/.exec(r.text)[1];
  }
  async post(p, form) { return this.req("POST", p, { ...form, csrf: await this.csrf() }); }
}
async function owner(env) {
  const c = new Client(env.base);
  const r = await c.req("POST", "/panel/kurulum", { t: env.panel.setupToken, business_id: String(env.A), email: "sahip@ornek.com", password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}
// Sahip davet oluşturur, personel bağlantıyla hesabını açar
async function staffClient(env, ownerC, staffId, email = "ahmet@ornek.com") {
  const r = await ownerC.post(`/panel/personel/${staffId}/davet`, {});
  assert.equal(r.status, 200);
  const link = /https:\/\/ornek\.test(\/panel\/personel-davet\?t=[0-9a-f]{48})/.exec(r.text)[1];
  const s = new Client(env.base);
  const g = await s.get(link);
  assert.equal(g.status, 200);
  const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(g.text)[1];
  const t = new URL("https://x" + link).searchParams.get("t");
  const p = await s.req("POST", "/panel/personel-davet", { csrf, t, owner_name: "Ahmet Usta", email, password: PASSWORD, password2: PASSWORD });
  assert.equal(p.status, 303, p.text.slice(0, 300));
  return { s, link, t };
}

function seedStaff(env) {
  const svcs = db_.getServices(env.db, env.A).map((x) => x.id);
  const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet", serviceIds: svcs }, NOW);
  const mehmet = staffMod.addStaff(env.db, env.A, { name: "Mehmet", serviceIds: svcs }, NOW);
  const svc = db_.getServices(env.db, env.A)[0];
  const at = (h, d = 22) => localToMs(2026, 12, d, h);
  const mine = db_.bookAppointment(env.db, { businessId: env.A, serviceId: svc.id, phone: "905551110001", name: "Bircan", startMs: at("11:00"), endMs: at("11:30"), nowMs: NOW, staffId: ahmet });
  const other = db_.bookAppointment(env.db, { businessId: env.A, serviceId: svc.id, phone: "905551110002", name: "Ceylan", startMs: at("12:00"), endMs: at("12:30"), nowMs: NOW, staffId: mehmet });
  const pastMine = db_.bookAppointment(env.db, { businessId: env.A, serviceId: svc.id, phone: "905551110003", name: "Deniz", startMs: localToMs(2026, 12, 21, "09:00"), endMs: localToMs(2026, 12, 21, "09:30"), nowMs: NOW - 86400000, staffId: ahmet });
  return { ahmet, mehmet, mine, other, pastMine, svc };
}

test("personel daveti: personel yalnızca kendi takvimini görür; ayarlar ve başka personelin randevusu kapalı", async () => {
  const env = await start();
  try {
    const o = await owner(env);
    const st = seedStaff(env);
    const { s } = await staffClient(env, o, st.ahmet);
    // Sahip listesinde hesap görünür
    assert.match((await o.get("/panel/personel")).text, /Panel girişi: ahmet@ornek\.com/);
    let r = await s.get("/panel/randevular?g=tumu");
    assert.equal(r.status, 200);
    assert.match(r.text, /Takvimim/);
    assert.match(r.text, /Bircan/);
    assert.doesNotMatch(r.text, /Ceylan|905551110002/);
    assert.doesNotMatch(r.text, /Tek cümleyle randevu/);
    assert.doesNotMatch(r.text, /href="\/panel\/ayarlar"/);
    // Başka personel filtresi zorla verilse de kendi randevuları
    r = await s.get(`/panel/randevular?g=tumu&p=${st.mehmet}`);
    assert.doesNotMatch(r.text, /Ceylan/);
    r = await s.get(`/panel/randevular?v=takvim&p=${st.mehmet}`);
    assert.doesNotMatch(r.text, /Ceylan/);
    for (const p of ["/panel/ayarlar", "/panel/hizmetler", "/panel/personel", "/panel/musteriler", "/panel/gun-sonu", "/panel/abonelik", "/panel/bilgiler"]) {
      assert.equal((await s.get(p)).status, 403, p);
    }
    // Ayrıntı: kendi randevusu açılır (iptal ve müşteri kartı yok), başkasınınki bulunamaz
    r = await s.get(`/panel/randevular/${st.mine}`);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /İptal et|Müşteri kartını aç/);
    assert.equal((await s.get(`/panel/randevular/${st.other}`)).status, 404);
    assert.equal((await s.get(`/panel/randevular/${st.mine}/iptal`)).status, 403);
    // Geldi işareti: kendi geçmiş randevusu evet, başkasınınki hayır
    r = await s.post(`/panel/randevular/${st.pastMine}/geldi`, {});
    assert.equal(r.status, 303);
    assert.equal(env.db.prepare("SELECT attendance FROM appointments WHERE id = ?").get(st.pastMine).attendance, "geldi");
    assert.equal((await s.post(`/panel/randevular/${st.other}/gelmedi`, {})).status, 404);
    // Randevu ekleme: başka personel seçilse de kendine eklenir
    r = await s.post("/panel/randevular/yeni", { service_id: String(st.svc.id), date: "2026-12-23", time: "15:00", name: "Ece", phone: "0555 111 00 04", staff_id: String(st.mehmet) });
    assert.equal(r.status, 303, r.text.slice(0, 400));
    assert.equal(env.db.prepare("SELECT staff_id FROM appointments WHERE customer_name = 'Ece'").get().staff_id, st.ahmet);
    // Kendi şifresini değiştirebilir
    r = await s.post("/panel/sifre", { current: PASSWORD, password: "yeni-cok-gizli-456", password2: "yeni-cok-gizli-456" });
    assert.equal(r.location, "/panel/randevular?m=sifre");
  } finally { await env.close(); }
});

test("davet tek kullanımlık; girişi kaldırınca oturum kapanır; personel pasifse panel açılmaz", async () => {
  const env = await start();
  try {
    const o = await owner(env);
    const st = seedStaff(env);
    const { s, link, t } = await staffClient(env, o, st.ahmet);
    // Aynı bağlantı ikinci kez
    const x = new Client(env.base);
    assert.equal((await x.get(link)).status, 404);
    // Süresi dolan davet
    const r1 = await o.post(`/panel/personel/${st.mehmet}/davet`, {});
    const link2 = /https:\/\/ornek\.test(\/panel\/personel-davet\?t=[0-9a-f]{48})/.exec(r1.text)[1];
    env.clock.t = NOW + 73 * 3600 * 1000;
    assert.equal((await new Client(env.base).get(link2)).status, 404);
    env.clock.t = NOW;
    assert.ok(t);
    // Pasif personel
    staffMod.setStaffActive(env.db, env.A, st.ahmet, false);
    assert.equal((await s.get("/panel/randevular")).status, 403);
    staffMod.setStaffActive(env.db, env.A, st.ahmet, true);
    assert.equal((await s.get("/panel/randevular")).status, 200);
    // Girişi kaldır
    const r = await o.post(`/panel/personel/${st.ahmet}/giris-kaldir`, {});
    assert.equal(r.location, "/panel/personel?m=personel_giris_kaldirildi");
    const after = await s.get("/panel/randevular");
    assert.equal(after.status, 303);
    assert.match(after.location, /\/panel\/giris/);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM panel_users WHERE role = 'personel'").get().n, 0);
  } finally { await env.close(); }
});

test("ana ekrana ekle: manifest, hizmet çalışanı, çevrimdışı sayfa ve geçerli PNG simgeler; ipucu kapatılabilir", async () => {
  const env = await start();
  try {
    const c = new Client(env.base);
    let r = await c.get("/panel/manifest.webmanifest");
    assert.equal(r.status, 200);
    const m = JSON.parse(r.text);
    assert.equal(m.start_url, "/panel/randevular");
    assert.equal(m.scope, "/panel/");
    assert.equal(m.display, "standalone");
    assert.equal(m.lang, "tr");
    for (const icon of m.icons) {
      const ir = await c.get(icon.src);
      assert.equal(ir.status, 200);
      assert.equal(ir.headers.get("content-type"), "image/png");
      assert.deepEqual([...ir.buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      const [w] = icon.sizes.split("x").map(Number);
      assert.equal(ir.buf.readUInt32BE(16), w);
      // IDAT çözülebilir ve boyut doğru
      const idatLen = ir.buf.readUInt32BE(33);
      const raw = zlib.inflateSync(ir.buf.subarray(41, 41 + idatLen));
      assert.equal(raw.length, (w * 4 + 1) * w);
    }
    assert.equal((await c.get("/panel/static/apple-touch-icon.png")).buf.readUInt32BE(16), 180);
    r = await c.get("/panel/sw.js");
    assert.equal(r.headers.get("service-worker-allowed"), "/panel/");
    assert.match(r.headers.get("content-type"), /javascript/);
    assert.match(r.text, /cevrimdisi/);
    assert.doesNotMatch(r.text, /cache\.put|caches\.open\(ONBELLEK\)\.then\(\(c\) => c\.put/);
    r = await c.get("/panel/cevrimdisi");
    assert.match(r.text, /İnternet bağlantısı yok/);
    // Giriş sayfasında manifest bağlantısı
    assert.match((await c.get("/panel/giris")).text, /rel="manifest"/);
    // Randevular sayfasında kayıt betiği ve ipucu; kapatılınca gizlenir
    const o = await owner(env);
    r = await o.get("/panel/randevular");
    assert.match(r.text, /src="\/panel\/static\/pwa\.js"/);
    assert.match(r.text, /ana ekranına ekleyin/);
    await o.post("/panel/ana-ekran-gizle", {});
    assert.doesNotMatch((await o.get("/panel/randevular")).text, /ana ekranına ekleyin/);
    assert.doesNotMatch((await o.get("/panel/ayarlar")).text, /pwa\.js/, "kayıt betiği yalnızca randevular sayfasında");
  } finally { await env.close(); }
});
