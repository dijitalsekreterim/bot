// Panel: haftalık / günlük takvim görünümü, Liste/Takvim seçimi, personel filtresi, işletme sınırı, boş hücre bağlantısı.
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

const calendar = require("../src/panel/calendar");
const { DAY_MS } = require("../src/time");

function book(env, businessId, day, hhmm, { name = "Ali", staffId = null, service = 0 } = {}) {
  const svc = db_.getServices(env.db, businessId)[service];
  const startMs = localToMs(2026, 12, day, hhmm);
  return db_.bookAppointment(env.db, { businessId, serviceId: svc.id, phone: "90555000" + String(day) + hhmm.replace(":", ""), name, startMs, endMs: startMs + svc.duration_min * 60000, nowMs: NOW, ...(staffId ? { staffId } : {}) });
}
const heads = (text) => [...text.matchAll(/<div class="cal-head[^"]*"[^>]*><b>([^<]+)<\/b> ([^<]+?)(?:<small>|<\/div>)/g)].map((m) => `${m[1]} ${m[2]}`);
const times = (text) => [...text.matchAll(/<div class="cal-time[^"]*"[^>]*>(\d\d:\d\d)<\/div>/g)].map((m) => m[1]);

test("takvim: varsayılan haftalık görünüm, doğru günler, gezinme", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const r = await c.get("/panel/randevular");
    assert.equal(r.status, 200);
    assert.match(r.text, /class="cal"/);
    assert.deepEqual(heads(r.text), ["Pzt 21 Ara", "Sal 22 Ara", "Çar 23 Ara", "Per 24 Ara", "Cum 25 Ara", "Cmt 26 Ara", "Paz 27 Ara"]);
    assert.match(r.text, /class="cal-head today"[^>]*><b>Pzt<\/b>/);
    assert.match(r.text, /href="\/panel\/randevular\?v=takvim&amp;k=hafta&amp;d=2026-12-14">← Önceki hafta/);
    assert.match(r.text, /href="\/panel\/randevular\?v=takvim&amp;k=hafta&amp;d=2026-12-28">Sonraki hafta →/);
    // hafta ortasından bir gün verilince o haftanın pazartesisinden başlar
    const next = await c.get("/panel/randevular?v=takvim&k=hafta&d=2026-12-31");
    assert.deepEqual(heads(next.text)[0], "Pzt 28 Ara");
    assert.deepEqual(heads(next.text)[6], "Paz 3 Oca");
    // gün görünümü
    const day = await c.get("/panel/randevular?v=takvim&k=gun&d=2026-12-23");
    assert.deepEqual(heads(day.text), ["Çar 23 Ara"]);
    assert.match(day.text, /← Önceki gün/);
    assert.match(day.text, /d=2026-12-24">Sonraki gün →/);
    // geçersiz tarih bugüne düşer
    assert.deepEqual(heads((await c.get("/panel/randevular?v=takvim&k=gun&d=2026-02-30")).text), ["Pzt 21 Ara"]);
  } finally {
    await env.close();
  }
});

test("takvim: satırlar çalışma saatlerine göre 30 dk, kapalı gün gri, hücreler doğru", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const r = await c.get("/panel/randevular?v=takvim&k=hafta&d=2026-12-21");
    const t = times(r.text);
    assert.equal(t[0], "09:00"); // en erken açılış (hafta içi 09:00)
    assert.equal(t[t.length - 1], "18:30"); // en geç kapanış 19:00
    assert.equal(t.length, 20);
    assert.ok(t.includes("09:30"));
    // pazar kapalı: başlık ve hücreler gri, bağlantı yok
    assert.match(r.text, /class="cal-head closed"[^>]*><b>Paz<\/b> 27 Ara<small>Kapalı<\/small>/);
    assert.doesNotMatch(r.text, /date=2026-12-27/);
    // cumartesi 10:00–17:00: 09:00 ve 17:00 hücreleri kapalı, 10:00 açık
    assert.doesNotMatch(r.text, /date=2026-12-26&amp;time=09:00/);
    assert.match(r.text, /date=2026-12-26&amp;time=10:00/);
    assert.doesNotMatch(r.text, /date=2026-12-26&amp;time=17:00/);
    // geçmiş saat (bugün 08:00'den önce yok; 09:00 açık) ve bugünün ileri saati bağlantılı
    assert.match(r.text, /date=2026-12-21&amp;time=09:00/);
    env.clock.t = localToMs(2026, 12, 21, "12:10");
    const later = await c.get("/panel/randevular?v=takvim&k=hafta&d=2026-12-21");
    assert.doesNotMatch(later.text, /date=2026-12-21&amp;time=12:00/);
    assert.match(later.text, /date=2026-12-21&amp;time=12:30/);
    // çalışma saati dışındaki randevu da görünür, satırlar genişler
    env.clock.t = NOW;
    book(env, env.A, 22, "20:00", { name: "Geç Müşteri" });
    const ext = await c.get("/panel/randevular?v=takvim&k=hafta&d=2026-12-21");
    assert.equal(times(ext.text).at(-1), "20:00");
    assert.match(ext.text, /Geç Müşteri/);
  } finally {
    await env.close();
  }
});

test("takvim: randevu kutusu saat, müşteri, hizmet ve personel; detay sayfası; iptal edilen görünmez", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    const id = book(env, env.A, 22, "14:00", { name: "Ayşe <Kaya>", staffId: ahmet });
    const gone = book(env, env.A, 23, "10:00", { name: "İptal Edilen" });
    pdb.cancelByOwner(env.db, env.A, gone, NOW);
    const r = await c.get("/panel/randevular");
    const m = new RegExp(`<a class="cal-appt s0" href="/panel/randevular/${id}" style="grid-column:3;grid-row:([^"]+)">([\\s\\S]*?)</a>`).exec(r.text);
    assert.ok(m, "randevu kutusu bulunamadı");
    assert.match(m[2], /<b>14:00<\/b> Ayşe &lt;Kaya&gt;<span>Saç kesimi · Ahmet<\/span>/);
    assert.match(m[1], /^62 \/ span 6;/); // 14:00 -> (840-540)/5 + 2 = 62; 30 dk = 6 satır
    assert.doesNotMatch(r.text, /İptal Edilen/);
    assert.doesNotMatch(r.text, /<Kaya>/);
    const d = await c.get(`/panel/randevular/${id}`);
    assert.equal(d.status, 200);
    assert.match(d.text, /Ayşe &lt;Kaya&gt;/);
    assert.match(d.text, new RegExp(`href="/panel/randevular/${id}/iptal"`));
    assert.doesNotMatch((await c.get(`/panel/randevular/${gone}`)).text, /\/iptal"/);
    // çakışan iki randevu yan yana
    const mehmet = staffMod.addStaff(env.db, env.A, { name: "Mehmet" }, NOW);
    book(env, env.A, 22, "14:00", { name: "Veli", staffId: mehmet });
    const two = await c.get("/panel/randevular");
    assert.match(two.text, /width:calc\(100% \/ 2 - 3px\);margin-left:calc\(100% \* 1 \/ 2 \+ 1px\)/);
    assert.match(two.text, /class="cal-appt s1"/);
  } finally {
    await env.close();
  }
});

test("takvim: personel filtresi ve renkleri, personelin izin günü kapalı", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    const mehmet = staffMod.addStaff(env.db, env.A, { name: "Mehmet", offWeekdays: [3] }, NOW);
    book(env, env.A, 22, "10:00", { name: "Ahmetin Müşterisi", staffId: ahmet });
    book(env, env.A, 22, "11:00", { name: "Mehmetin Müşterisi", staffId: mehmet });
    const all = await c.get("/panel/randevular");
    assert.match(all.text, /Ahmetin Müşterisi/);
    assert.match(all.text, /Mehmetin Müşterisi/);
    assert.match(all.text, />Tümü<\/a>/);
    assert.match(all.text, new RegExp(`p=${mehmet}"><span class="dot s1"></span>Mehmet</a>`));
    const only = await c.get(`/panel/randevular?v=takvim&p=${mehmet}`);
    assert.doesNotMatch(only.text, /Ahmetin Müşterisi/);
    assert.match(only.text, /Mehmetin Müşterisi/);
    assert.match(only.text, /class="cal-head closed"[^>]*><b>Çar<\/b>/); // Mehmet çarşamba izinli
    assert.match(only.text, new RegExp(`date=2026-12-22&amp;time=12:00&amp;staff_id=${mehmet}"`));
    // başka işletmenin personeli filtre olarak kabul edilmez
    const foreign = staffMod.addStaff(env.db, env.B, { name: "Yabancı" }, NOW);
    const f = await c.get(`/panel/randevular?v=takvim&p=${foreign}`);
    assert.match(f.text, /Ahmetin Müşterisi/);
    assert.doesNotMatch(f.text, /Yabancı/);
  } finally {
    await env.close();
  }
});

test("takvim: başka işletmenin randevusu görünmez, detayı açılmaz", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const mine = book(env, env.A, 22, "10:00", { name: "Benim Müşterim" });
    const other = book(env, env.B, 22, "10:00", { name: "Rakip Müşteri" });
    const r = await c.get("/panel/randevular");
    assert.match(r.text, /Benim Müşterim/);
    assert.doesNotMatch(r.text, /Rakip Müşteri/);
    assert.doesNotMatch(r.text, new RegExp(`/panel/randevular/${other}"`));
    assert.equal((await c.get(`/panel/randevular/${other}`)).status, 404);
    assert.equal((await c.get(`/panel/randevular/${mine}`)).status, 200);
    assert.equal((await env.client().get("/panel/randevular")).status, 303); // oturumsuz
  } finally {
    await env.close();
  }
});

test("takvim: boş hücre elle randevu ekle formunu gün, saat ve personelle doldurur", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet" }, NOW);
    const r = await c.get(`/panel/randevular?v=takvim&p=${ahmet}`);
    const href = /href="(\/panel\/randevular\/yeni\?date=2026-12-23&amp;time=15:30&amp;staff_id=\d+)"/.exec(r.text);
    assert.ok(href);
    const form = await c.get(href[1].replace(/&amp;/g, "&"));
    assert.match(form.text, /name="date" value="2026-12-23"/);
    assert.match(form.text, /name="time" value="15:30"/);
    assert.match(form.text, new RegExp(`<option value="${ahmet}" selected>Ahmet</option>`));
    // geçersiz değerler doldurulmaz, kaçışlanır
    const bad = await c.get(`/panel/randevular/yeni?date=2026-13-01&time=25:00&staff_id=999999`);
    assert.doesNotMatch(bad.text, /2026-13-01|25:00/);
    const xss = await c.get(`/panel/randevular/yeni?date=%22%3E%3Cscript%3E`);
    assert.doesNotMatch(xss.text, /<script>/);
    // form gönderimi CSRF ister ve randevuyu kaydeder
    assert.equal((await c.post("/panel/randevular/yeni", { service_id: "1", date: "2026-12-23", time: "15:30", name: "Can" })).status, 403);
    const svc = db_.getServices(env.db, env.A)[0];
    const ok = await c.submit("/panel/randevular/yeni", "/panel/randevular/yeni", { service_id: String(svc.id), date: "2026-12-23", time: "15:30", name: "Can", phone: "", staff_id: String(ahmet) });
    assert.equal(ok.status, 303);
    const after = await c.get(`/panel/randevular?v=takvim&k=hafta&d=2026-12-23&p=${ahmet}`);
    assert.match(after.text, /<b>15:30<\/b> Can/);
    assert.doesNotMatch(after.text, /date=2026-12-23&amp;time=15:30/); // dolu hücre üstte randevu kutusu
  } finally {
    await env.close();
  }
});

test("takvim: Liste / Takvim seçimi ve Gün / Hafta hatırlanır", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    assert.match((await c.get("/panel/randevular")).text, /class="cal"/);
    const l = await c.get("/panel/randevular?v=liste");
    assert.doesNotMatch(l.text, /class="cal"/);
    assert.match(l.text, /href="\/panel\/randevular\?v=liste" class="on">Liste/);
    assert.equal(c.jar[calendar.VIEW_COOKIE], "liste");
    assert.doesNotMatch((await c.get("/panel/randevular")).text, /class="cal"/); // hatırlandı
    await c.get("/panel/randevular?v=takvim&k=gun");
    assert.equal(c.jar[calendar.VIEW_COOKIE], "gun");
    assert.deepEqual(heads((await c.get("/panel/randevular")).text), ["Pzt 21 Ara"]);
    // çerez yalnızca bilinen değerleri kabul eder
    c.jar[calendar.VIEW_COOKIE] = "<x>";
    assert.match((await c.get("/panel/randevular")).text, /class="cal"/);
  } finally {
    await env.close();
  }
});

test("takvim: halı saha gece yarısına kadar, saat başı randevular", async () => {
  const env = await start();
  try {
    const c = await setupOwner(env);
    env.db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [["10:00", "24:00"]]]))), env.A);
    const svc = db_.getServices(env.db, env.A)[2]; // 90 dk
    const s = localToMs(2026, 12, 22, "22:30");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: svc.id, phone: "905550000099", name: "Gece Maçı", startMs: s, endMs: s + 90 * 60000, nowMs: NOW });
    const r = await c.get("/panel/randevular");
    assert.equal(times(r.text).at(-1), "23:30");
    assert.match(r.text, /Gece Maçı/); // gece yarısını aşan kutu gün sonunda kesilir
    assert.match(r.text, /date=2026-12-27&amp;time=23:30/);
    assert.equal(calendar.assignLanes([{ s: 0, e: 30 }, { s: 0, e: 30 }, { s: 30, e: 60 }]).map((x) => `${x.lane}/${x.lanes}`).join(","), "0/2,1/2,0/1");
    assert.ok(DAY_MS);
  } finally {
    await env.close();
  }
});
