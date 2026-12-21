// Takvim kapasitesi: aynı anda birden fazla müşteri (koltuk sayısı), bekleme süreli hizmetler, randevular arası
// hazırlık süresi, saat adımı önerisi, en erken randevu seçenekleri ve onay anında işlem içinde yeniden kontrol.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const booking = require("../src/booking");
const yon = require("../src/yonetim");
const occ = require("../src/occupancy");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");
const { createPanel } = require("../src/panel/router");
const { localToMs, startOfLocalDay, fmtTime } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const DAY = 24 * 3600 * 1000;
const TUE = startOfLocalDay(NOW) + DAY; // Salı 09:00–19:00 (demo)
const PNID = "123456";
const PASSWORD = "cok-gizli-sifre-123";
const at = (hhmm) => localToMs(2026, 12, 22, hhmm);

function env({ capacity = 1, buffer = 0, step = 30 } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID, "Kuaför A");
  db.prepare("UPDATE businesses SET parallel_capacity = ?, buffer_min = ?, slot_step_min = ? WHERE id = ?").run(capacity, buffer, step, id);
  const business = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const svc = Object.fromEntries(db_.getServices(db, id).map((s) => [s.name, s])); // Saç kesimi 30, Saç + sakal 45, Boya 90
  const addService = (name, before, wait, after) => {
    const r = db.prepare("INSERT INTO services (business_id, name, duration_min, active_before_min, wait_min, active_after_min, sort) VALUES (?, ?, ?, ?, ?, ?, 9)").run(id, name, before + wait + after, before, wait, after);
    return db_.getService(db, id, Number(r.lastInsertRowid));
  };
  let n = 0;
  const book = (service, hhmm, extra = {}) => booking.tryBook(db, { business: business(), service, startMs: at(hhmm), nowMs: NOW, phone: `90555000${String(++n).padStart(4, "0")}`, ...extra });
  const times = (service, staffId = null) => freeSlotsForDay(db, business(), service, TUE, NOW, staffId).map(fmtTime);
  return { db, id, business, svc, addService, book, times };
}

// ---- a) Aynı anda kaç müşteri
test("kapasite 1 (varsayılan): var olan işletme eskisi gibi, çakışan ikinci randevu alınamaz", () => {
  const e = env();
  assert.equal(e.business().parallel_capacity, 1);
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  assert.equal(e.book(e.svc["Saç kesimi"], "10:00").error, "dolu");
  assert.ok(!e.times(e.svc["Saç kesimi"]).includes("10:00"));
});

test("kapasite 3, personel yok: çakışan randevu sayısı kapasiteden azken saat boş, dolunca kapanır", () => {
  const e = env({ capacity: 3 });
  for (let i = 0; i < 3; i++) {
    assert.ok(e.times(e.svc["Saç kesimi"]).includes("10:00"), `${i}. randevudan önce 10:00 boş olmalı`);
    assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  }
  assert.ok(!e.times(e.svc["Saç kesimi"]).includes("10:00"));
  assert.equal(e.book(e.svc["Saç kesimi"], "10:00").error, "dolu");
  // 09:45 başlayan 45 dk'lık hizmet 10:00-10:30 dolu dilime taşar; 10:30 yine boş
  assert.ok(!e.times(e.svc["Saç + sakal"]).includes("09:30"));
  assert.ok(e.times(e.svc["Saç kesimi"]).includes("10:30"));
});

test("kapasite: üst üste binmeyen randevular birbirini saymaz (aynı anda en çok kaç kişi olduğu sayılır)", () => {
  const e = env({ capacity: 2 });
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id); // 10:00-10:30
  assert.ok(e.book(e.svc["Saç kesimi"], "10:30").id); // 10:30-11:00
  // 10:00-11:00 arası her anda 1 kişi var: 60 dk'lık bir randevu daha sığar
  const one = e.addService("Bakım", 60, 0, 0);
  assert.ok(e.book(one, "10:00").id);
  assert.equal(e.book(one, "10:00").error, "dolu");
});

test("kapasite personel varken dikkate alınmaz: her personel aynı anda bir müşteri", () => {
  const e = env({ capacity: 5 });
  staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  assert.equal(e.book(e.svc["Saç kesimi"], "10:00").error, "dolu");
});

// ---- b) Bekleme süreli hizmet
test("bekleme süresi: personel yalnızca uygulama ve bitiriş kısmında meşgul; beklemeye sığan randevu aynı personele verilir", () => {
  const e = env({ step: 10 });
  const ahmet = staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
  const boya = e.addService("Boya", 30, 40, 20); // 10:00-10:30 sürme, 10:30-11:10 bekleme, 11:10-11:30 yıkama-fön
  const r = e.book(boya, "10:00");
  assert.equal(r.staffId, ahmet);
  const t = e.times(e.svc["Saç kesimi"]);
  assert.ok(t.includes("10:30") && t.includes("10:40"), "beklemeye tamamen sığan 30 dk'lık randevu önerilir");
  assert.ok(!t.includes("10:50"), "11:20'de biter, bitiriş kısmına taşar");
  assert.ok(!t.includes("10:20") && !t.includes("11:10") && !t.includes("11:20"));
  assert.equal(e.book(e.svc["Saç kesimi"], "10:30").staffId, ahmet);
  assert.equal(e.book(e.svc["Saç kesimi"], "10:40").error, "dolu"); // 10:30 alındı
  const row = e.db.prepare("SELECT * FROM appointments WHERE id = ?").get(r.id);
  assert.equal(row.end_ms - row.start_ms, 90 * 60000, "müşteri tek randevu ve toplam süre görür");
  assert.equal(fmtTime(row.wait_start_ms), "10:30");
  assert.equal(fmtTime(row.wait_end_ms), "11:10");
});

test("bekleme süresi: bekleme sırasında başka bekleme süreli randevunun uygulama kısmı da sığabilir", () => {
  const e = env({ step: 10 });
  staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
  const boya = e.addService("Boya", 30, 40, 20);
  const kina = e.addService("Kına", 10, 30, 10); // 10:30-10:40 uygulama, 10:40-11:10 bekleme, 11:10-11:20 bitiriş
  assert.ok(e.book(boya, "10:00").id);
  assert.ok(e.times(kina).includes("10:30") === false, "kınanın bitirişi boyanın bitirişiyle çakışır");
  assert.ok(e.times(kina).includes("10:20") === false);
  const kisa = e.addService("Fön", 10, 10, 10); // 30 dk
  assert.ok(e.times(kisa).includes("10:30"));
});

test("bekleme süresi personelsiz işletmede de koltuk için geçerli", () => {
  const e = env({ step: 10, capacity: 1 });
  const boya = e.addService("Boya", 30, 40, 20);
  assert.ok(e.book(boya, "10:00").id);
  assert.ok(e.times(e.svc["Saç kesimi"]).includes("10:30"));
});

test("bekleme süreli hizmet: sohbet özetinde tek randevu ve toplam süre", () => {
  const e = env({ step: 10 });
  e.db.prepare("UPDATE services SET active = 0").run();
  e.addService("Boya", 30, 40, 20);
  const say = (text) => handleMessage(e.db, { business: e.business(), phone: "905550001111", name: "Ali", text, nowMs: NOW }).join("\n");
  assert.match(say("merhaba"), /Merhaba|menü|Randevu/i);
  assert.match(say("1"), /Boya.*90 dk/s);
});

// ---- c) Randevular arası hazırlık süresi
test("hazırlık süresi 10 dk: sonraki randevu 10 dk sonra başlar, müşteriye gösterilmez; son randevu kapanışa kadar sürebilir", () => {
  const e = env({ buffer: 10, step: 10 });
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  const t = e.times(e.svc["Saç kesimi"]);
  assert.ok(!t.includes("10:30"), "10:30-10:40 hazırlık");
  assert.ok(t.includes("10:40"));
  assert.ok(!t.includes("09:40"), "09:40-10:10 + 10 dk hazırlık 10:00 randevusuna taşar");
  assert.ok(t.includes("09:20"), "09:20-09:50 + 10 dk hazırlık tam 10:00'da biter");
  assert.ok(t.includes("18:30"), "son randevu 19:00'da biter; hazırlık kapanıştan sonraya taşabilir");
  const row = e.db.prepare("SELECT * FROM appointments").get();
  assert.equal(row.end_ms - row.start_ms, 30 * 60000);
  assert.equal(row.block_end_ms - row.end_ms, 10 * 60000);
});

test("hazırlık süresi personel bazında: başka personel aynı saatte boş", () => {
  const e = env({ buffer: 15, step: 15 });
  staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
  staffMod.addStaff(e.db, e.id, { name: "Mehmet" }, NOW);
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  assert.ok(e.times(e.svc["Saç kesimi"]).includes("10:30")); // Mehmet boş
  assert.equal(e.book(e.svc["Saç kesimi"], "10:30").staffId, e.db.prepare("SELECT id FROM staff WHERE name = 'Mehmet'").get().id);
});

// ---- f) Onay anında işlem içinde yeniden kontrol
test("onay anı: özet gösterildikten sonra kapasite düşürülürse son yer verilmez", () => {
  const e = env({ capacity: 2 });
  assert.ok(e.book(e.svc["Saç kesimi"], "10:00").id);
  assert.ok(e.times(e.svc["Saç kesimi"]).includes("10:00"));
  e.db.prepare("UPDATE businesses SET parallel_capacity = 1 WHERE id = ?").run(e.id);
  assert.equal(e.book(e.svc["Saç kesimi"], "10:00", { business: { ...e.business(), parallel_capacity: 2 } }).error, "dolu");
});

test("onay anı: en erken süre, çalışma saati, personel durumu ve askı işlem içinde güncel değerlerle kontrol edilir", () => {
  const e = env();
  const stale = e.business(); // özet gösterilirken okunan eski ayarlar
  e.db.prepare("UPDATE businesses SET min_lead_min = 240 WHERE id = ?").run(e.id);
  assert.equal(booking.tryBook(e.db, { business: stale, service: e.svc["Saç kesimi"], startMs: localToMs(2026, 12, 21, "10:00"), nowMs: NOW, phone: "x1" }).error, "gecmis");
  e.db.prepare("UPDATE businesses SET min_lead_min = 60, hours_json = ? WHERE id = ?").run(JSON.stringify({ 2: [["12:00", "19:00"]] }), e.id);
  assert.equal(booking.tryBook(e.db, { business: stale, service: e.svc["Saç kesimi"], startMs: at("10:00"), nowMs: NOW, phone: "x2" }).error, "uygun_degil");
  e.db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(stale.hours_json, e.id);
  const ahmet = staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
  staffMod.addStaff(e.db, e.id, { name: "Mehmet" }, NOW);
  staffMod.setStaffActive(e.db, e.id, ahmet, false);
  assert.equal(booking.tryBook(e.db, { business: stale, service: e.svc["Saç kesimi"], startMs: at("10:00"), nowMs: NOW, phone: "x3", staffId: ahmet }).error, "uygun_degil");
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  assert.equal(booking.tryBook(e.db, { business: stale, service: e.svc["Saç kesimi"], startMs: at("10:00"), nowMs: NOW, phone: "x4" }).error, "kapali");
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  e.db.prepare("UPDATE services SET active = 0 WHERE id = ?").run(e.svc["Saç kesimi"].id);
  assert.equal(booking.tryBook(e.db, { business: stale, service: e.svc["Saç kesimi"], startMs: at("10:00"), nowMs: NOW, phone: "x5" }).error, "uygun_degil");
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM appointments").get().n, 0);
});

test("onay anı: iki ayrı bağlantıdan aynı son yeri onaylayan iki müşteriden yalnızca biri alır", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kapasite-")), "bot.db");
  const a = db_.openDb(file);
  yon.migrate(a);
  const id = db_.seedDemoBusiness(a, PNID, "Kuaför A");
  a.prepare("UPDATE businesses SET parallel_capacity = 2 WHERE id = ?").run(id);
  const b = db_.openDb(file);
  const biz = db_.getBusinessByPhoneNumberId(a, PNID);
  const svc = db_.getServices(a, id)[0];
  assert.ok(booking.tryBook(a, { business: biz, service: svc, startMs: at("10:00"), nowMs: NOW, phone: "x0" }).id);
  const r1 = booking.tryBook(a, { business: biz, service: svc, startMs: at("10:00"), nowMs: NOW, phone: "x1" });
  const r2 = booking.tryBook(b, { business: biz, service: svc, startMs: at("10:00"), nowMs: NOW, phone: "x2" });
  assert.equal([r1, r2].filter((r) => r.id).length, 1);
  assert.equal(a.prepare("SELECT COUNT(*) AS n FROM appointments WHERE status = 'confirmed'").get().n, 2);
  a.close();
  b.close();
});

// ---- d) Saat adımı
test("yeni kuaför ve berber kayıtları 15 dk aralıkla başlar; diğer sektörler değişmez", () => {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const k = yon.createBusiness(db, { name: "K", sector: "kuafor", nowMs: NOW });
  const b = yon.createBusiness(db, { name: "B", sector: "berber", nowMs: NOW });
  const d = yon.createBusiness(db, { name: "D", sector: "dis", nowMs: NOW });
  const step = (x) => db.prepare("SELECT slot_step_min FROM businesses WHERE id = ?").get(x).slot_step_min;
  assert.equal(step(k), 15);
  assert.equal(step(b), 15);
  assert.equal(step(d), 30);
});

test("göç: iki kez açmak güvenli; var olan işletme ve hizmetler varsayılanlarla aynı davranır", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "goc-")), "bot.db");
  const db1 = db_.openDb(file);
  db_.seedDemoBusiness(db1, PNID);
  db1.close();
  const db2 = db_.openDb(file);
  const b = db_.getBusinessByPhoneNumberId(db2, PNID);
  assert.equal(b.parallel_capacity, 1);
  assert.equal(b.buffer_min, 0);
  const s = db_.getServices(db2, b.id)[0];
  assert.deepEqual(occ.parts(s), { total: 30, before: 30, wait: 0, after: 0 });
  db2.close();
});

// ---- Panel
class Client {
  constructor(base) { this.base = base; this.jar = {}; }
  async req(method, p, form) {
    const headers = {};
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
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  }
  get(p) { return this.req("GET", p); }
  async submit(page, action, form) {
    const m = /name="csrf" value="([0-9a-f]+)"/.exec((await this.get(page)).text);
    assert.ok(m, `csrf yok: ${page}`);
    return this.req("POST", action, { ...form, csrf: m[1] });
  }
}

async function panelEnv() {
  const e = env();
  const panel = createPanel(e.db, { now: () => NOW, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const c = new Client(`http://127.0.0.1:${server.address().port}`);
  const r = await c.req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(e.id), email: "sahip@ornek.com", password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return { ...e, c, close: () => new Promise((res) => server.close(res)) };
}

const settingsForm = (extra = {}) => ({ name: "Kuaför A", slot_step_min: "30", min_lead_min: "60", booking_days: "14", max_active_per_customer: "3", parallel_capacity: "1", buffer_min: "0", ...extra });

test("panel ayarlar: aynı anda kaç müşteri, hazırlık süresi ve en erken randevu seçenekleri", async () => {
  const e = await panelEnv();
  try {
    const page = await e.c.get("/panel/ayarlar");
    assert.match(page.text, /Aynı anda kaç müşteri alabilirsiniz\?/);
    assert.match(page.text, /Koltuk ya da çalışan sayınız\. Personel eklediyseniz her personel aynı anda bir müşteri alır\./);
    assert.match(page.text, /Randevular arası hazırlık süresi/);
    assert.match(page.text, /<option value="0" selected>Yok<\/option>/);
    assert.match(page.text, /Müşteri en erken kaç dakika sonrasına randevu alabilir\?/);
    for (const v of ["15", "30", "60", "120"]) assert.match(page.text, new RegExp(`<option value="${v}"`));
    const ok = await e.c.submit("/panel/ayarlar", "/panel/ayarlar", settingsForm({ parallel_capacity: "3", buffer_min: "10", min_lead_min: "30" }));
    assert.equal(ok.status, 303);
    const b = e.business();
    assert.equal(b.parallel_capacity, 3);
    assert.equal(b.buffer_min, 10);
    assert.equal(b.min_lead_min, 30);
    for (const [k, v, msg] of [["parallel_capacity", "0", /1 ile 20/], ["parallel_capacity", "21", /1 ile 20/], ["buffer_min", "7", /Hazırlık süresi/], ["min_lead_min", "45", /En erken randevu süresi/]]) {
      const r = await e.c.submit("/panel/ayarlar", "/panel/ayarlar", settingsForm({ [k]: v }));
      assert.equal(r.status, 400, `${k}=${v}`);
      assert.match(r.text, msg);
    }
    // Personel varken not gösterilir
    staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, NOW);
    assert.match((await e.c.get("/panel/ayarlar")).text, /Personel eklediğiniz için bu alan dikkate alınmıyor/);
  } finally {
    await e.close();
  }
});

test("panel ayarlar: listede olmayan eski en erken randevu değeri korunur", async () => {
  const e = await panelEnv();
  try {
    e.db.prepare("UPDATE businesses SET min_lead_min = 45 WHERE id = ?").run(e.id);
    const page = await e.c.get("/panel/ayarlar");
    assert.match(page.text, /<option value="45" selected>45 dakika \(mevcut\)<\/option>/);
    const r = await e.c.submit("/panel/ayarlar", "/panel/ayarlar", settingsForm({ min_lead_min: "45" }));
    assert.equal(r.status, 303);
    assert.equal(e.business().min_lead_min, 45);
  } finally {
    await e.close();
  }
});

test("panel hizmet formu: bekleme süresi açılınca uygulama/bekleme/bitiriş kaydedilir, toplam süre eşitlenir", async () => {
  const e = await panelEnv();
  try {
    const form = await e.c.get("/panel/hizmetler/yeni");
    assert.match(form.text, /Bu hizmette bekleme süresi var/);
    assert.match(form.text, /Uygulama \(dk\)/);
    assert.match(form.text, /Bekleme \(dk\)/);
    assert.match(form.text, /Bitiriş \(dk\)/);
    assert.match(form.text, /Örn\. boya: 30 dk sürme, 40 dk bekleme, 20 dk yıkama-fön/);
    const r = await e.c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "Boya", duration_min: "30", price_text: "", sort: "1", has_wait: "1", active_before_min: "30", wait_min: "40", active_after_min: "20" });
    assert.equal(r.status, 303);
    const s = e.db.prepare("SELECT * FROM services WHERE name = 'Boya' ORDER BY id DESC").get();
    assert.equal(s.duration_min, 90);
    assert.deepEqual([s.active_before_min, s.wait_min, s.active_after_min], [30, 40, 20]);
    const list = await e.c.get("/panel/hizmetler");
    assert.match(list.text, /90 dk \(30 \+ 40 bekleme \+ 20\)/);
    // Kapatılınca bekleme sıfırlanır, girilen toplam süre kullanılır
    const off = await e.c.submit(`/panel/hizmetler/${s.id}`, `/panel/hizmetler/${s.id}`, { name: "Boya", duration_min: "60", price_text: "", sort: "1" });
    assert.equal(off.status, 303);
    const s2 = e.db.prepare("SELECT * FROM services WHERE id = ?").get(s.id);
    assert.deepEqual([s2.duration_min, s2.wait_min, s2.active_after_min], [60, 0, 0]);
    assert.equal(s2.active_before_min, 60);
    // Hatalı: bekleme 0
    const bad = await e.c.submit("/panel/hizmetler/yeni", "/panel/hizmetler/yeni", { name: "X", duration_min: "30", sort: "0", has_wait: "1", active_before_min: "20", wait_min: "0", active_after_min: "10" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /Bekleme süresi 5 ile 240 dakika arasında olmalı/);
  } finally {
    await e.close();
  }
});

test("panel: hizmet süresi saat aralığına tam bölünmüyorsa 15 dk önerisi", async () => {
  const e = await panelEnv();
  try {
    // demo: 45 dk Saç + sakal, aralık 30 dk
    assert.match((await e.c.get("/panel/hizmetler")).text, /15 dakika/);
    assert.match((await e.c.get("/panel/ayarlar")).text, /Saç \+ sakal \(45 dk\)/);
    e.db.prepare("UPDATE businesses SET slot_step_min = 15 WHERE id = ?").run(e.id);
    assert.doesNotMatch((await e.c.get("/panel/hizmetler")).text, /tam bölünmüyor/);
  } finally {
    await e.close();
  }
});

test("panel takvim: bekleme kısmı ayrı (çizgili) ve 'Bekleme' yazılı gösterilir", async () => {
  const e = await panelEnv();
  try {
    const boya = e.addService("Boya", 30, 40, 20);
    assert.ok(e.book(boya, "10:00").id);
    const r = await e.c.get("/panel/randevular?v=takvim&k=gun&d=2026-12-22");
    assert.match(r.text, /<span class="cal-wait" style="top:33\.33%;height:44\.44%">Bekleme<\/span>/);
  } finally {
    await e.close();
  }
});
