// Bekleme listesi, Aynısını tekrar al, Takvimime ekle, tekrar gelme, randevu bağlantısı
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const notify = require("../src/notify");
const bekleme = require("../src/bekleme");
const { handleMessage } = require("../src/flow");
const { localToMs, startOfLocalDay } = require("../src/time");

const H = 3600000;
const NOW = localToMs(2026, 12, 21, "10:00"); // Pazartesi
const PNID = "123456";
const A = "905551110001", B = "905551110002";

function setup() {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  db_.seedDemoBusiness(db, PNID);
  const business = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const bid = business().id;
  const svc = db_.getServices(db, bid)[0]; // Saç kesimi 30 dk
  const book = (phone, hhmm, day = 22, nowMs = NOW) => db_.bookAppointment(db, { businessId: bid, serviceId: svc.id, phone, name: "X", startMs: localToMs(2026, 12, day, hhmm), endMs: localToMs(2026, 12, day, hhmm) + 30 * 60000, nowMs });
  const run = (phone, args) => handleMessage(db, { business: business(), phone, name: "Ali", nowMs: args.nowMs || NOW, text: args.text || "", replyId: args.replyId });
  return { db, bid, svc, book, run, business };
}

// Salı 22 Aralık'ı tamamen doldurur (09:00–19:00, 30 dk)
function fillDay(env, phone = "905550009999") {
  for (let m = 9 * 60; m + 30 <= 19 * 60; m += 30) env.book(phone, `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
}

test("dolu günde 'Yer açılırsa haber ver' çıkar ve bekleme listesine yazar", () => {
  const env = setup();
  fillDay(env);
  const out = env.run(A, { text: "yarın saç kesimi" });
  const rows = out[0].rows.map((r) => r.id);
  const wl = rows.find((x) => x.startsWith("wl:"));
  assert.ok(wl, "bekleme listesi satırı var");
  const r = env.run(A, { replyId: wl });
  assert.match(String(r[0]), /yer açılırsa size buradan haber vereceğim/);
  assert.equal(bekleme.listWaiting(env.db, env.bid, NOW).length, 1);
  env.run(A, { replyId: wl }); // aynı kayıt tekrar eklenmez
  assert.equal(bekleme.listWaiting(env.db, env.bid, NOW).length, 1);
});

test("iptal olunca 24 saat penceresindeki ilk bekleyene teklif gider; ilk onaylayan alır", async () => {
  const env = setup();
  const day = startOfLocalDay(localToMs(2026, 12, 22, "12:00"));
  const id = env.book("905550009999", "15:00");
  const e1 = bekleme.join(env.db, { businessId: env.bid, customerKey: A, serviceId: env.svc.id, dayStart: day, nowMs: NOW }).id;
  bekleme.join(env.db, { businessId: env.bid, customerKey: B, serviceId: env.svc.id, dayStart: day, nowMs: NOW + 1 });
  reminders.touchInbound(env.db, env.bid, B, NOW - H); // yalnızca B pencere içinde
  const sent = [];
  notify.configure({ sender: { text: async (p, to, body) => (sent.push({ to, body }), true), template: async () => true } });
  try {
    env.db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(id);
    notify.emit(env.db, { type: "cancelled", businessId: env.bid, appointmentId: id, source: "bot", nowMs: NOW });
    await notify.flush();
  } finally { notify.reset(); }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, B, "pencere dışındaki A'ya mesaj gitmez");
  const btn = sent[0].body.buttons[0].id;
  assert.match(btn, /^wo:\d+:\d+$/);
  const ok = env.run(B, { replyId: btn });
  assert.match(String(ok[0]), /Randevunuz oluşturuldu/);
  // A da kendi kaydıyla aynı saati denese alamaz
  const late = env.run(A, { replyId: `wo:${e1}:${localToMs(2026, 12, 22, "15:00")}` });
  assert.match(String(late[0]), /başka biri tarafından alındı/);
  // başkasının teklif düğmesi çalışmaz
  assert.match(String(env.run("905550000777", { replyId: btn })[0]), /geçerli değil/);
});

test("Aynısını tekrar al: daha önce gelen müşteriye menüde çıkar, en yakın saatle özet gelir", () => {
  const env = setup();
  env.book(A, "10:00", 15, localToMs(2026, 12, 14, "10:00"));
  const m = env.run(A, { text: "merhaba" });
  assert.equal(m[0].buttons[0].id, "go:again");
  const r = env.run(A, { replyId: "go:again" });
  assert.match(String(r[0]), /Son randevunuzla aynı/);
  assert.match(String(r[0]), /Saç kesimi/);
  // yeni müşteri eski menüyü görür
  assert.equal(env.run(B, { text: "merhaba" })[0].buttons[0].id, "m:book");
});

test("onayda Takvimime ekle bağlantısı; .ics kişisel veri içermez", () => {
  const env = setup();
  env.run(A, { text: "yarın 11:00 saç kesimi" });
  const out = env.run(A, { replyId: `cf:yes:${localToMs(2026, 12, 22, "11:00")}` });
  assert.equal(out[0].button, "📅 Takvimime ekle");
  const token = /\/ics\/([0-9a-f]{32})\.ics$/.exec(out[0].url)[1];
  const ics = bekleme.icsFor(env.db, token, NOW);
  assert.match(ics, /DTSTART:20261222T080000Z/);
  assert.match(ics, /SUMMARY:Saç kesimi – Demo Kuaför/);
  assert.ok(!ics.includes(A) && !ics.includes("Ali"));
  assert.equal(bekleme.icsFor(env.db, "0".repeat(32), NOW), null);
});

test("tekrar gelme: süresi dolan ve yeni randevusu olmayan müşteri listelenir; şablon yoksa gönderilmez", async () => {
  const env = setup();
  env.db.prepare("UPDATE services SET rebook_weeks = 4 WHERE id = ?").run(env.svc.id);
  env.book(A, "10:00", 16, localToMs(2026, 11, 10, "10:00")); // 16 Aralık değil: bu ay
  env.db.prepare("UPDATE appointments SET start_ms = ?, end_ms = ? WHERE customer_phone = ?").run(localToMs(2026, 11, 16, "10:00"), localToMs(2026, 11, 16, "10:30"), A);
  env.book(B, "10:00", 16, localToMs(2026, 11, 10, "10:00"));
  env.db.prepare("UPDATE appointments SET start_ms = ?, end_ms = ? WHERE customer_phone = ?").run(localToMs(2026, 11, 16, "10:00"), localToMs(2026, 11, 16, "10:30"), B);
  env.book(B, "12:00", 23); // B'nin yaklaşan randevusu var
  const due = bekleme.rebookDue(env.db, env.bid, NOW);
  assert.deepEqual(due.map((d) => d.key), [A]);
  const sent = [];
  const send = { template: async (...a) => (sent.push(a), true) };
  assert.equal(await bekleme.runRebook(env.db, NOW, send, { template: "" }), 0);
  assert.equal(await bekleme.runRebook(env.db, NOW, send, { template: "tekrar_gel" }), 1);
  assert.equal(await bekleme.runRebook(env.db, NOW + H, send, { template: "tekrar_gel" }), 0, "bir kez");
  assert.equal(sent.length, 1);
});

test("randevu bağlantısı: Türkçe uyumlu kısa ad, benzersiz, wa.me yönlendirmesi", () => {
  const env = setup();
  assert.equal(bekleme.slugify("Çağrı Güzellik Salonu"), "cagri-guzellik-salonu");
  const b = env.business();
  const s1 = bekleme.ensureSlug(env.db, b);
  assert.equal(s1, "demo-kuafor");
  const other = db_.seedDemoBusiness(env.db, "999", "Demo Kuaför");
  assert.equal(bekleme.ensureSlug(env.db, env.db.prepare("SELECT * FROM businesses WHERE id = ?").get(other)), "demo-kuafor-2");
  assert.match(bekleme.setSlug(env.db, other, "demo-kuafor").error, /başka bir işletmede/);
  assert.match(bekleme.setSlug(env.db, other, "panel").error, /Kısa ad/);
  assert.equal(bekleme.redirectFor(env.db, "demo-kuafor").url, null, "numara yoksa yönlendirme yok");
  env.db.prepare("UPDATE businesses SET wa_phone = '905550001122' WHERE id = ?").run(env.bid);
  assert.match(bekleme.redirectFor(env.db, "demo-kuafor").url, /^https:\/\/wa\.me\/905550001122\?text=Merhaba%2C%20randevu/);
  assert.equal(bekleme.redirectFor(env.db, "yok-boyle"), null);
});
