// Panel: Personel sayfası, personel ayarları, elle randevuda personel seçimi, filtre, yetki ve CSRF.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const staffMod = require("../src/staff");
const { createPanel } = require("../src/panel/router");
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


const staffForm = (o = {}) => ({ name: "Ahmet", description: "", sort: "0", off_dates: "", ...o });

test("personel sayfası: giriş ister, menüde 'Personel', ekleme/düzenleme/pasif, kaçış", async () => {
  const env = await start();
  try {
    const anon = env.client();
    assert.equal((await anon.get("/panel/personel")).status, 303);
    const c = await setupOwner(env);
    const page = await c.get("/panel/personel");
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>Personel<\/h1>/);
    assert.match(page.text, /href="\/panel\/personel"[^>]*>Personel<\/a>/);
    assert.match(page.text, /\+ Personel ekle/);

    const [cut, , boya] = db_.getServices(env.db, env.A);
    const r = await c.submit("/panel/personel/yeni", "/panel/personel/yeni",
      staffForm({ name: "<b>Ayşe</b>", description: "Kadın saç", [`svc_${boya.id}`]: "1", own_hours: "1",
        a1_1: "13:00", b1_1: "19:00", closed_0: "1", a1_2: "13:00", b1_2: "19:00", a1_3: "13:00", b1_3: "19:00", a1_4: "13:00", b1_4: "19:00",
        a1_5: "13:00", b1_5: "19:00", closed_6: "1", off_3: "1", off_dates: "24.12.2026\n2026-12-31\n01.01.2020" }));
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/personel?m=personel_eklendi");
    const [s] = staffMod.listStaff(env.db, env.A);
    assert.equal(s.name, "<b>Ayşe</b>");
    assert.equal(s.description, "Kadın saç");
    assert.deepEqual(staffMod.serviceIdsOf(env.db, s.id), [boya.id]);
    assert.deepEqual(s.hours["1"], [["13:00", "19:00"]]);
    assert.deepEqual(s.offWeekdays, [3]);
    assert.deepEqual(s.offDates, ["2026-12-24", "2026-12-31"]); // geçmiş tarih atıldı
    const list = await c.get("/panel/personel");
    assert.ok(list.text.includes("&lt;b&gt;Ayşe&lt;/b&gt;"));
    assert.ok(!list.text.includes("<b>Ayşe</b>"));

    // aynı isim reddedilir, hatalı tarih reddedilir
    assert.equal((await c.submit("/panel/personel/yeni", "/panel/personel/yeni", staffForm({ name: "<B>ayşe</B>" }))).status, 400);
    const bad = await c.submit("/panel/personel/yeni", "/panel/personel/yeni", staffForm({ off_dates: "31.02.2027" }));
    assert.equal(bad.status, 400);
    assert.match(bad.text, /geçerli bir tarih değil/);

    // düzenleme: işletme saatlerine dön, tüm hizmetler
    const ed = await c.submit(`/panel/personel/${s.id}`, `/panel/personel/${s.id}`, staffForm({ name: "Ayşe", description: "Kadın saç" }));
    assert.equal(ed.status, 303);
    const s2 = staffMod.getStaff(env.db, env.A, s.id);
    assert.equal(s2.hours, null);
    assert.deepEqual(staffMod.serviceIdsOf(env.db, s.id), []);
    assert.ok(cut);

    // pasif yap
    assert.equal((await c.submit("/panel/personel", `/panel/personel/${s.id}/durum`, { active: "0" })).status, 303);
    assert.equal(staffMod.getStaff(env.db, env.A, s.id).active, 0);
  } finally {
    await env.close();
  }
});

test("personel: gelecek randevusu olan personel pasif yapılınca uyarı gösterilir, randevu silinmez", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const sid = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    const bos = staffMod.addStaff(env.db, env.A, { name: "Mehmet" }, NOW);
    const svc = pdb.listServices(env.db, env.A)[0];
    const start = localToMs(2026, 12, 22, "15:00");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: svc.id, phone: "905550000009", name: "Can", startMs: start, endMs: start + 30 * 60000, nowMs: NOW, staffId: sid });
    const r = await c.submit("/panel/personel", `/panel/personel/${sid}/durum`, { active: "0" });
    assert.equal(r.location, "/panel/personel?m=personel_pasif_randevulu");
    assert.match((await c.get(r.location)).text, /gelecekte randevuları var/);
    // randevusu olmayan personel: normal mesaj
    assert.equal((await c.submit("/panel/personel", `/panel/personel/${bos}/durum`, { active: "0" })).location, "/panel/personel?m=personel_durum");
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE status = 'confirmed'").get().n, 1);
    assert.match((await c.get("/panel/randevular?tarih=2026-12-22")).text + (await c.get("/panel/takvim?tarih=2026-12-22")).text, /Can/);
  } finally {
    await env.close();
  }
});

test("personel: CSRF'siz POST reddedilir", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    assert.equal((await c.post("/panel/personel/yeni", staffForm())).status, 403);
    assert.equal((await c.post("/panel/personel/ayarlar", { ask_customer: "1" })).status, 403);
    assert.equal(staffMod.listStaff(env.db, env.A).length, 0);
    assert.equal(staffMod.getSettings(env.db, env.A).askCustomer, false);
  } finally {
    await env.close();
  }
});

test("personel ayarları: varsayılan kapalı, açma ve özel soru, sınır", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const page = await c.get("/panel/personel");
    assert.match(page.text, /Müşteriye personel seçtir/);
    assert.doesNotMatch(page.text, /name="ask_customer" value="1" checked/);
    assert.match(page.text, /Kimden hizmet almak istersiniz\?/); // sektörsüz işletme: Diğer
    const r = await c.submit("/panel/personel", "/panel/personel/ayarlar", { ask_customer: "1", question: "Hangi ustamızla?" });
    assert.equal(r.status, 303);
    assert.deepEqual(staffMod.getSettings(env.db, env.A), { askCustomer: true, question: "Hangi ustamızla?" });
    assert.equal(staffMod.getSettings(env.db, env.B).askCustomer, false);
    const long = await c.submit("/panel/personel", "/panel/personel/ayarlar", { ask_customer: "1", question: "x".repeat(200) });
    assert.equal(long.status, 400);
  } finally {
    await env.close();
  }
});

test("personel: işletmeler birbirinin personelini göremez, değiştiremez, kullanamaz", async () => {
  const env = await start();
  try {
    const a = await setupOwner(env);
    const b = await addUser(env, "b@ornek.com", env.B);
    const aid = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    staffMod.addStaff(env.db, env.B, { name: "Bora" }, NOW);
    assert.equal((await b.get(`/panel/personel/${aid}`)).status, 404);
    assert.equal((await b.submit("/panel/personel", `/panel/personel/${aid}`, staffForm({ name: "Hack" }))).status, 404);
    assert.equal((await b.submit("/panel/personel", `/panel/personel/${aid}/durum`, { active: "0" })).status, 404);
    assert.equal(staffMod.getStaff(env.db, env.A, aid).name, "Ahmet");
    assert.equal(staffMod.getStaff(env.db, env.A, aid).active, 1);
    const bl = await b.get("/panel/personel");
    assert.ok(!bl.text.includes("Ahmet"));
    // B'nin elle randevusunda A'nın personeli
    const [bs] = db_.getServices(env.db, env.B);
    const r = await b.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(bs.id), staff_id: String(aid), date: "2026-12-22", time: "12:00", name: "X" });
    assert.equal(r.status, 400);
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE staff_id = ?").get(aid).n, 0);
    // A'nın listesinde B'nin personeliyle filtre yok sayılır
    assert.ok(a);
  } finally {
    await env.close();
  }
});

test("elle randevu: personel seçimi, Farketmez, personel bazlı çakışma, listede ad ve filtre", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    const mehmet = staffMod.addStaff(env.db, env.A, { name: "Mehmet" }, NOW);
    const [cut] = db_.getServices(env.db, env.A);
    const form = await c.get("/panel/randevular/yeni");
    assert.match(form.text, /<label for="staff_id">Personel<\/label>/);
    assert.match(form.text, /Farketmez/);
    const add = (o) => c.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(cut.id), date: "2026-12-22", time: "12:00", name: "Müşteri", ...o });
    assert.equal((await add({ staff_id: String(ahmet), name: "Bir" })).status, 303);
    const clash = await add({ staff_id: String(ahmet), name: "İki" });
    assert.equal(clash.status, 400);
    assert.match(clash.text, /çakışıyor/);
    assert.equal((await add({ staff_id: "", name: "Üç" })).status, 303); // Farketmez -> Mehmet
    assert.equal((await add({ staff_id: "", name: "Dört" })).status, 400); // ikisi de dolu
    const rows = env.db.prepare("SELECT customer_name, staff_id FROM appointments ORDER BY id").all();
    assert.deepEqual(rows.map((x) => [x.customer_name, x.staff_id]), [["Bir", ahmet], ["Üç", mehmet]]);

    const list = await c.get("/panel/randevular?g=tumu");
    assert.match(list.text, /Saç kesimi<\/b> · Ahmet/);
    assert.match(list.text, /Saç kesimi<\/b> · Mehmet/);
    const only = await c.get(`/panel/randevular?g=tumu&p=${mehmet}`);
    assert.ok(only.text.includes("Üç") && !only.text.includes("Bir"));
    const foreign = await c.get("/panel/randevular?g=tumu&p=999999");
    assert.ok(foreign.text.includes("Üç") && foreign.text.includes("Bir"));
  } finally {
    await env.close();
  }
});

test("personelsiz işletmede elle randevu formu personel sormaz, eskisi gibi çalışır", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const form = await c.get("/panel/randevular/yeni");
    assert.doesNotMatch(form.text, /name="staff_id"/);
    const [cut] = db_.getServices(env.db, env.A);
    const r = await c.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(cut.id), date: "2026-12-22", time: "12:00", name: "X" });
    assert.equal(r.status, 303);
    assert.equal(env.db.prepare("SELECT staff_id FROM appointments").get().staff_id, null);
  } finally {
    await env.close();
  }
});
