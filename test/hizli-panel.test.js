// Panelde tek cümleyle randevu ve "Şimdi geldi": uçtan uca panel testleri
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const { createPanel } = require("../src/panel/router");
const { localToMs, fmtTime } = require("../src/time");

// Pazartesi 21 Aralık 2026, 10:00 İstanbul
const NOW = localToMs(2026, 12, 21, "10:00");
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
  return { db, A, B, clock, logs, panel, base, close: () => new Promise((r) => server.close(r)) };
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
  const r = await c.req("POST", "/panel/kurulum", { t: env.panel.setupToken, business_id: String(businessId), email, password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}

const appts = (env, bid) => env.db.prepare("SELECT * FROM appointments WHERE business_id = ? AND status = 'confirmed' ORDER BY start_ms").all(bid);
const svc = (env, bid, name) => db_.getServices(env.db, bid).find((s) => s.name === name);
// Onay kartındaki Kaydet formunun alanları
function cardFields(text) {
  const f = /<form[^>]*action="\/panel\/hizli\/kaydet"[^>]*>([\s\S]*?)<\/form>/.exec(text);
  assert.ok(f, "onay kartı yok");
  const out = {};
  for (const m of f[1].matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)"/g)) if (m[1] !== "csrf") out[m[1]] = m[2].replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  return out;
}

test("randevular sayfasında hızlı ekleme kutusu ve Şimdi geldi düğmesi var", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.get("/panel/randevular");
    assert.match(r.text, /action="\/panel\/hizli"/);
    assert.match(r.text, /Örn\. Ali yarın 15:00 saç kesimi/);
    assert.match(r.text, /Klavyedeki mikrofonla söyleyebilirsiniz/);
    assert.match(r.text, /href="\/panel\/simdi-geldi"/);
    const l = await c.get("/panel/randevular?v=liste");
    assert.match(l.text, /action="\/panel\/hizli"/);
  } finally { await env.close(); }
});

test("tek cümle: onay kartı gösterilir, Kaydet ile randevu eklenir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Ali yarın 15:00 saç kesimi" });
    assert.equal(r.status, 200);
    assert.match(r.text, /Ali/);
    assert.match(r.text, /15:00–15:30/);
    assert.match(r.text, /Saç kesimi/);
    assert.equal(appts(env, env.A).length, 0, "onaydan önce kayıt yok");
    const f = cardFields(r.text);
    const s = await c.post("/panel/hizli/kaydet", f);
    assert.equal(s.status, 303);
    assert.match(s.location, /m=eklendi/);
    const [a] = appts(env, env.A);
    assert.equal(fmtTime(a.start_ms), "15:00");
    assert.equal(a.customer_name, "Ali");
    assert.equal(a.source, "panel");
    assert.match(a.customer_phone, /^elle:/);
    // telefonsuz kayıtta hatırlatma denenmez
    assert.equal(env.db.prepare("SELECT COUNT(*) n FROM reminders_sent WHERE appointment_id = ?").get(a.id).n, 2);
    // kayıtlara ad yazılmaz
    assert.ok(!env.logs.join("\n").includes("Ali"));
  } finally { await env.close(); }
});

test("dolu saatte en yakın 3 boş saat düğme olarak önerilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const at = localToMs(2026, 12, 22, "15:00");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "X", startMs: at, endMs: at + 30 * 60000, nowMs: NOW });
    const r = await c.post("/panel/hizli", { q: "Veli yarın 15:00 saç kesimi" });
    assert.match(r.text, /dolu/);
    const times = [...r.text.matchAll(/name="time" value="(\d\d:\d\d)"/g)].map((m) => m[1]);
    assert.deepEqual(times, ["14:00", "14:30", "15:30"]);
    // önerilen saatle kayıt
    const forms = [...r.text.matchAll(/<form[^>]*action="\/panel\/hizli\/kaydet"[^>]*>([\s\S]*?)<\/form>/g)];
    const f = {};
    for (const m of forms[0][1].matchAll(/name="([a-z_]+)" value="([^"]*)"/g)) if (m[1] !== "csrf") f[m[1]] = m[2];
    assert.equal((await c.post("/panel/hizli/kaydet", f)).status, 303);
    assert.equal(appts(env, env.A).length, 2);
  } finally { await env.close(); }
});

test("kaydetme anında dolmuşsa çift randevu olmaz", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Ali yarın 15:00 saç kesimi" });
    const f = cardFields(r.text);
    const s = svc(env, env.A, "Saç kesimi");
    const at = localToMs(2026, 12, 22, "15:00");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "X", startMs: at, endMs: at + 30 * 60000, nowMs: NOW });
    const x = await c.post("/panel/hizli/kaydet", f);
    assert.equal(x.status, 409);
    assert.match(x.text, /dolu/);
    assert.equal(appts(env, env.A).length, 1);
  } finally { await env.close(); }
});

test("çalışma saati dışı ve geçmiş saat reddedilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Ali yarın 21:00 saç kesimi" });
    assert.match(r.text, /çalışma saatleri dışında/);
    const f = { service_id: String(svc(env, env.A, "Saç kesimi").id), date: "2026-12-21", time: "09:00", name: "Ali", phone: "", staff_id: "" };
    const x = await c.post("/panel/hizli/kaydet", f);
    assert.equal(x.status, 400);
    assert.equal(appts(env, env.A).length, 0);
  } finally { await env.close(); }
});

test("telefon verilirse KVKK bilgilendirme kutusu zorunlu; kayıttan sonra WhatsApp bağlantısı sunulur", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Ayşe 0555 111 22 33 yarın 11:00 boya" });
    assert.match(r.text, /Müşteriye WhatsApp bildirimi için bilgi verildi/);
    const f = cardFields(r.text);
    assert.equal(f.phone, "05551112233");
    const x = await c.post("/panel/hizli/kaydet", f);
    assert.equal(x.status, 400);
    assert.equal(appts(env, env.A).length, 0);
    const ok = await c.post("/panel/hizli/kaydet", { ...f, bilgi: "1" });
    assert.equal(ok.status, 200);
    assert.match(ok.text, /href="https:\/\/wa\.me\/905551112233\?text=/);
    assert.match(ok.text, /Onay mesajını WhatsApp'tan gönder/);
    const [a] = appts(env, env.A);
    assert.equal(a.customer_phone, "905551112233");
    // otomatik WhatsApp gönderilmez, telefon kayıtlara yazılmaz
    assert.ok(!env.logs.join("\n").includes("5551112233"));
  } finally { await env.close(); }
});

test("eksik hizmet: hizmet seçenekleri kutucuk olarak sorulur", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Ali yarın 15:00" });
    assert.match(r.text, /Hangi hizmet/);
    assert.match(r.text, /name="service_id" value="\d+"/);
  } finally { await env.close(); }
});

test("personelli işletme: adı geçen personele yazılır, başkasının adı eşleşmez", async () => {
  const env = await start();
  try {
    const all = db_.getServices(env.db, env.A).map((s) => s.id);
    const ahmet = staffMod.addStaff(env.db, env.A, { name: "Ahmet", serviceIds: all }, NOW);
    staffMod.addStaff(env.db, env.A, { name: "Mehmet", serviceIds: all }, NOW);
    staffMod.addStaff(env.db, env.B, { name: "Zübeyde", serviceIds: db_.getServices(env.db, env.B).map((s) => s.id) }, NOW);
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "Can yarın 14:00 saç kesimi ahmetle" });
    const f = cardFields(r.text);
    assert.equal(f.staff_id, String(ahmet));
    assert.equal((await c.post("/panel/hizli/kaydet", f)).status, 303);
    assert.equal(appts(env, env.A)[0].staff_id, ahmet);
    // başka işletmenin personel kimliği reddedilir
    const zub = env.db.prepare("SELECT id FROM staff WHERE name = 'Zübeyde'").get().id;
    const bad = await c.post("/panel/hizli/kaydet", { ...f, time: "16:00", staff_id: String(zub) });
    assert.equal(bad.status, 400);
  } finally { await env.close(); }
});

test("Şimdi geldi: iki dokunuşta şu an başlayan randevu", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const g = await c.get("/panel/simdi-geldi");
    assert.equal(g.status, 200);
    const s = svc(env, env.A, "Saç kesimi");
    assert.match(g.text, new RegExp(`name="service_id" value="${s.id}"`));
    const r = await c.post("/panel/simdi-geldi", { service_id: String(s.id) });
    assert.equal(r.status, 303);
    assert.match(r.location, /m=simdi_geldi/);
    const [a] = appts(env, env.A);
    assert.equal(a.start_ms, NOW);
    assert.equal(a.source, "simdi");
  } finally { await env.close(); }
});

test("Şimdi geldi cümlesi doğrudan kaydeder; koltuk doluysa en yakın saat söylenir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "şimdi geldi saç kesimi" });
    assert.equal(r.status, 303);
    assert.equal(appts(env, env.A).length, 1);
    const again = await c.post("/panel/simdi-geldi", { service_id: String(svc(env, env.A, "Saç kesimi").id) });
    assert.equal(again.status, 409);
    assert.match(again.text, /10:30/);
    assert.equal(appts(env, env.A).length, 1);
  } finally { await env.close(); }
});

test("iptal komutu tek eşleşmede iptal ekranını açar, başka işletmenin randevusu bulunmaz", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const at = localToMs(2026, 12, 25, "14:00");
    const sa = svc(env, env.A, "Saç kesimi");
    const sb = svc(env, env.B, "Saç kesimi");
    const id = db_.bookAppointment(env.db, { businessId: env.A, serviceId: sa.id, phone: "905550000001", name: "X", startMs: at, endMs: at + 30 * 60000, nowMs: NOW });
    const r = await c.post("/panel/hizli", { q: "cuma 14:00'ü iptal et" });
    assert.equal(r.status, 303);
    assert.equal(r.location, `/panel/randevular/${id}/iptal`);
    env.db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(id);
    db_.bookAppointment(env.db, { businessId: env.B, serviceId: sb.id, phone: "905550000002", name: "Y", startMs: at, endMs: at + 30 * 60000, nowMs: NOW });
    const none = await c.post("/panel/hizli", { q: "cuma 14:00'ü iptal et" });
    assert.equal(none.status, 200);
    assert.match(none.text, /randevu bulunamadı/);
  } finally { await env.close(); }
});

test("yarın kim var ve bugün boşluk var mı", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Boya");
    const at = localToMs(2026, 12, 22, "11:00");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "Fatma", startMs: at, endMs: at + 90 * 60000, nowMs: NOW });
    const w = await c.post("/panel/hizli", { q: "yarın kim var" });
    assert.match(w.text, /Fatma/);
    assert.match(w.text, /11:00/);
    const f = await c.post("/panel/hizli", { q: "bugün boşluk var mı" });
    assert.match(f.text, /Saç kesimi/);
    assert.match(f.text, /10:00/);
  } finally { await env.close(); }
});

test("anlaşılmayan cümlede yardım ve örnekler", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.post("/panel/hizli", { q: "merhaba nasılsın" });
    assert.equal(r.status, 200);
    assert.match(r.text, /Şöyle yazabilirsiniz/);
    assert.equal((r.text.match(/name="q" value="/g) || []).length >= 4, true);
  } finally { await env.close(); }
});

test("CSRF olmadan hızlı ekleme reddedilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const r = await c.req("POST", "/panel/hizli", { q: "Ali yarın 15:00 saç kesimi" });
    assert.equal(r.status, 403);
  } finally { await env.close(); }
});

// ---- Geldi / Gelmedi (hatırlatma düğmeleri parçası)
test("geçmiş randevuda tek dokunuşla Geldi / Gelmedi; gelecektekinde ve başka işletmede olmaz", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const sb = svc(env, env.B, "Saç kesimi");
    const past = localToMs(2026, 12, 21, "09:00");
    const id = db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "X", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    const fut = localToMs(2026, 12, 22, "12:00");
    const fid = db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "X", startMs: fut, endMs: fut + 30 * 60000, nowMs: NOW });
    const bid = db_.bookAppointment(env.db, { businessId: env.B, serviceId: sb.id, phone: "905550000002", name: "Y", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    const d = await c.get(`/panel/randevular/${id}`);
    assert.match(d.text, /Müşteri geldi mi\?/);
    const r = await c.post(`/panel/randevular/${id}/gelmedi`, {});
    assert.equal(r.status, 303);
    assert.match(r.location, /m=katilim$/);
    const att = (x) => env.db.prepare("SELECT attendance FROM appointments WHERE id = ?").get(x).attendance;
    assert.equal(att(id), "gelmedi");
    assert.match((await c.get(`/panel/randevular/${id}`)).text, /1 randevuya gelmedi/);
    assert.match((await c.post(`/panel/randevular/${fid}/geldi`, {})).location, /katilim_yok/);
    assert.equal(att(fid), null);
    assert.match((await c.post(`/panel/randevular/${bid}/geldi`, {})).location, /katilim_yok/);
    assert.equal(att(bid), null);
    // liste görünümünde geçmiş randevuda düğmeler
    const l = await c.get("/panel/randevular?v=liste&g=gecmis");
    assert.match(l.text, new RegExp(`action="/panel/randevular/${id}/geldi"`));
  } finally { await env.close(); }
});

test("müşteri Geliyorum dediyse panelde işaret görünür", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const fut = localToMs(2026, 12, 22, "12:00");
    const id = db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "X", startMs: fut, endMs: fut + 30 * 60000, nowMs: NOW });
    env.db.prepare("UPDATE appointments SET customer_confirmed_ms = ? WHERE id = ?").run(NOW, id);
    assert.match((await c.get(`/panel/randevular/${id}`)).text, /Geliyorum dedi/);
    assert.match((await c.get("/panel/randevular?v=liste&g=hafta")).text, /Geliyorum dedi/);
  } finally { await env.close(); }
});

// ---- Akıllı cevaplar: panel
const sss = require("../src/sss");

test("işletme bilgilerinde ek alanlar kaydedilir; hatalı ek soru reddedilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const g = await c.get("/panel/bilgiler");
    assert.match(g.text, /Sık sorulan bilgiler/);
    assert.match(g.text, /name="otopark"/);
    const r = await c.post("/panel/bilgiler", { otopark: "Arkada ücretsiz otopark", odeme_kart: "1", sss_q_0: "Kına yapıyor musunuz?", sss_a_0: "Evet" });
    assert.equal(r.status, 303);
    const x = sss.getExtra(env.db, env.A);
    assert.equal(x.otopark, "Arkada ücretsiz otopark");
    assert.equal(x.odeme.kart, true);
    assert.deepEqual(x.sss, [{ q: "Kına yapıyor musunuz?", a: "Evet" }]);
    assert.equal(sss.getExtra(env.db, env.B).otopark, "", "başka işletme etkilenmez");
    const bad = await c.post("/panel/bilgiler", { sss_q_0: "Soru var ama cevap yok" });
    assert.equal(bad.status, 400);
  } finally { await env.close(); }
});

test("cevaplanamayan sorular: listelenir, cevap tek adımda ek soru olur, silinir, başka işletmeninki görünmez", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const q1 = sss.recordQuestion(env.db, env.A, "Evcil hayvan getirebilir miyim?", NOW);
    const q2 = sss.recordQuestion(env.db, env.A, "Kahve ikram ediyor musunuz?", NOW + 1);
    const qb = sss.recordQuestion(env.db, env.B, "Gizli B sorusu var mı?", NOW);
    const l = await c.get("/panel/sorular");
    assert.match(l.text, /Evcil hayvan/);
    assert.ok(!l.text.includes("Gizli B sorusu"));
    const a = await c.post("/panel/sorular/cevapla", { id: String(q1), a: "Küçük evcil hayvanlar gelebilir." });
    assert.match(a.location, /soru_cevaplandi/);
    assert.deepEqual(sss.getExtra(env.db, env.A).sss, [{ q: "Evcil hayvan getirebilir miyim?", a: "Küçük evcil hayvanlar gelebilir." }]);
    await c.post("/panel/sorular/sil", { id: String(q2) });
    assert.equal(sss.listQuestions(env.db, env.A).length, 0);
    // başka işletmenin sorusu silinemez / cevaplanamaz
    await c.post("/panel/sorular/sil", { id: String(qb) });
    await c.post("/panel/sorular/cevapla", { id: String(qb), a: "x" });
    assert.equal(sss.listQuestions(env.db, env.B).length, 1);
    assert.equal(sss.getExtra(env.db, env.B).sss.length, 0);
  } finally { await env.close(); }
});

// ---- Müşteri kartı, kasa, gün sonu, istatistik (panel)
test("kasa: başlamış randevuda ödeme alınır, gün sonu ve CSV; başka işletmede ve gelecekte olmaz", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const sb = svc(env, env.B, "Saç kesimi");
    const past = localToMs(2026, 12, 21, "09:00");
    const id = db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905550000001", name: "Kemal", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    const bid = db_.bookAppointment(env.db, { businessId: env.B, serviceId: sb.id, phone: "905550000002", name: "Y", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    const d = await c.get(`/panel/randevular/${id}`);
    assert.match(d.text, /Ödeme al/);
    assert.match(d.text, /name="amount" value="300"/, "hizmet fiyatı hazır gelir");
    const r = await c.post(`/panel/randevular/${id}/odeme`, { amount: "300", method: "kart", extra_text: "Jöle", extra_amount: "50" });
    assert.match(r.location, /m=odeme$/);
    assert.equal(env.db.prepare("SELECT attendance FROM appointments WHERE id = ?").get(id).attendance, "geldi");
    assert.match((await c.post(`/panel/randevular/${id}/odeme`, { amount: "x", method: "kart" })).location, /odeme_hata/);
    assert.match((await c.post(`/panel/randevular/${bid}/odeme`, { amount: "100", method: "nakit" })).location, /odeme_yok/);
    const g = await c.get("/panel/gun-sonu?d=2026-12-21");
    assert.match(g.text, /350 TL/);
    const csv = await c.get("/panel/gun-sonu.csv?d=2026-12-21");
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Kemal;Saç kesimi;;300,00;kart;Jöle;50,00/);
    assert.ok(!csv.text.includes(" Y;"), "başka işletmenin kaydı yok");
  } finally { await env.close(); }
});

test("müşteri kartı: özet, maskeli telefon, not kaydı, sağlık alanı yok, başka işletmenin müşterisi açılmaz", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const sb = svc(env, env.B, "Saç kesimi");
    const past = localToMs(2026, 12, 20, "11:00");
    db_.bookAppointment(env.db, { businessId: env.A, serviceId: s.id, phone: "905551234567", name: "Kemal", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    db_.bookAppointment(env.db, { businessId: env.B, serviceId: sb.id, phone: "905559998877", name: "Gizli", startMs: past, endMs: past + 30 * 60000, nowMs: past - 86400000 });
    const l = await c.get("/panel/musteriler");
    assert.match(l.text, /Kemal/);
    assert.ok(!l.text.includes("Gizli"));
    const k = await c.get("/panel/musteri?k=905551234567");
    assert.equal(k.status, 200);
    assert.match(k.text, /90555\*\*\*\*\*67/);
    assert.ok(!/>[^<]*905551234567[^<]*</.test(k.text), "tam numara sayfada metin olarak görünmez");
    assert.match(k.text, /Aynısını tekrar ekle/);
    assert.match(k.text, /wa\.me\/905551234567/);
    assert.match(k.text, /Boya \/ formül notu/);
    assert.ok(!/name="(saglik|alerji|ilac|hastalik)"/.test(k.text), "sağlık alanı yok");
    const sv = await c.post("/panel/musteri", { k: "905551234567", tags: "VIP", notes: "Kısa keser", formula: "7.1" });
    assert.match(sv.location, /m=kart/);
    assert.deepEqual(require("../src/kasa").getCard(env.db, env.A, "905551234567"), { notes: "Kısa keser", tags: "VIP", formula: "7.1" });
    assert.equal((await c.get("/panel/musteri?k=905559998877")).status, 404);
  } finally { await env.close(); }
});

test("istatistik sayfası açılır ve aralık seçilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    for (const a of ["gun", "hafta", "ay"]) {
      const r = await c.get(`/panel/istatistik?a=${a}`);
      assert.equal(r.status, 200);
      assert.match(r.text, /Doluluk/);
      assert.match(r.text, /En yoğun saatler/);
    }
  } finally { await env.close(); }
});

// ---- Bekleyenler ve randevu bağlantısı (panel)
test("randevu linki sayfası: bağlantı, QR, afiş ve kısa ad değiştirme", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const p = await c.get("/panel/randevu-linki");
    assert.equal(p.status, 200);
    assert.match(p.text, /\/r\/kuafor-a/);
    assert.match(p.text, /<svg/);
    assert.match((await c.get("/panel/randevu-linki/afis")).text, /WhatsApp'tan randevu alın/);
    assert.match((await c.post("/panel/randevu-linki", { slug: "Yeni Ad" })).location, /m=link/);
    assert.equal(env.db.prepare("SELECT slug FROM businesses WHERE id = ?").get(env.A).slug, "yeni-ad");
    assert.equal((await c.post("/panel/randevu-linki", { slug: "x" })).status, 400);
  } finally { await env.close(); }
});

test("bekleyenler: bekleme listesi wa.me ile görünür, silinir; başka işletmeninki görünmez", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const bek = require("../src/bekleme");
    const day = localToMs(2026, 12, 23, "00:00");
    const s = svc(env, env.A, "Saç kesimi");
    const sb = svc(env, env.B, "Saç kesimi");
    const id = bek.join(env.db, { businessId: env.A, customerKey: "905551112299", serviceId: s.id, dayStart: day, nowMs: NOW }).id;
    bek.join(env.db, { businessId: env.B, customerKey: "905551112288", serviceId: sb.id, dayStart: day, nowMs: NOW });
    const l = await c.get("/panel/bekleyenler");
    assert.match(l.text, /wa\.me\/905551112299/);
    assert.ok(!l.text.includes("905551112288"));
    await c.post("/panel/bekleyenler/sil", { id: String(id) });
    assert.equal(bek.listWaiting(env.db, env.A, NOW).length, 0);
  } finally { await env.close(); }
});

test("hizmette tekrar gelme süresi kaydedilir", async () => {
  const env = await start();
  try {
    const c = await owner(env);
    const s = svc(env, env.A, "Saç kesimi");
    const r = await c.post(`/panel/hizmetler/${s.id}`, { name: "Saç kesimi", duration_min: "30", price_text: "300 TL", sort: "1", rebook_weeks: "4" });
    assert.equal(r.status, 303);
    assert.equal(env.db.prepare("SELECT rebook_weeks FROM services WHERE id = ?").get(s.id).rebook_weeks, 4);
  } finally { await env.close(); }
});
