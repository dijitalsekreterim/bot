// Kalite denetimi: hatırlatmalar ve işletme bildirim metinleri (sabit saat).
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const notify = require("../src/notify");
const staffMod = require("../src/staff");
const { localToMs } = require("../src/time");

const PNID = "123456";
const PHONE = "905550000001";
const at = (d, hm) => localToMs(2026, 12, d, hm);

function setup() {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID);
  const [svc] = db_.getServices(db, id);
  const book = (startMs, createdMs, staffId = null) =>
    db_.bookAppointment(db, { businessId: id, serviceId: svc.id, phone: PHONE, name: "Ali", startMs, endMs: startMs + 30 * 60000, nowMs: createdMs, staffId });
  const sent = [];
  const sender = { text: async (pnid, to, body) => (sent.push(String(body)), true), template: async (pnid, to, name, lang, params) => (sent.push(params.join(" | ")), true) };
  const run = (nowMs) => reminders.runReminders(db, nowMs, sender, { template: "hatirlatma" });
  return { db, id, svc, book, sent, run };
}

test("24 ve 2 saat hatırlatması: her biri tam bir kez; gün sözcüğü gece yarısı sınırında doğru", async () => {
  const e = setup();
  e.book(at(23, "00:30"), at(20, "10:00")); // Çarşamba 00:30
  reminders.touchInbound(e.db, e.id, PHONE, at(22, "00:00"));
  assert.equal(await e.run(at(22, "00:31")), 1); // 24 saat kala (salı 00:31)
  assert.match(e.sent[0], /Yarın saat 00:30/);
  assert.equal(await e.run(at(22, "00:40")), 0); // tekrar gönderilmez
  assert.equal(await e.run(at(22, "22:31")), 1); // 2 saat kala (salı 22:31), hâlâ "yarın"
  assert.match(e.sent[1], /yarın 00:30|Yarın saat 00:30/);
  assert.equal(await e.run(at(22, "23:00")), 0);
  assert.equal(e.sent.length, 2);
});

test("iptal edilen ve geçmiş randevuya hatırlatma gitmez", async () => {
  const e = setup();
  const id = e.book(at(22, "10:00"), at(20, "10:00"));
  db_.cancelAppointment(e.db, e.id, PHONE, id);
  e.book(at(21, "09:00"), at(19, "10:00"));
  assert.equal(await e.run(at(21, "09:30")), 0); // 09:00 geçti, 10:00 iptal
  assert.equal(e.sent.length, 0);
});

test("1 saat sonrasına alınan randevuya ne 24 ne 2 saat hatırlatması gider; 4 saat sonrasına yalnızca 2 saatlik", async () => {
  const e = setup();
  e.book(at(22, "11:00"), at(22, "10:00"));
  e.book(at(22, "16:00"), at(22, "12:00"));
  for (const hm of ["10:01", "10:30", "13:00", "14:01", "15:00", "15:59"]) await e.run(at(22, hm));
  assert.equal(e.sent.length, 1);
  assert.match(e.sent[0], /bugün 16:00/);
});

test("işletme bildirimi: saat, hizmet ve usta doğru; gece yarısını geçen 'Yarın'", () => {
  const e = setup();
  const sid = staffMod.addStaff(e.db, e.id, { name: "Ahmet" }, at(21, "08:00"));
  const a = { customer_name: "Ali", service_name: "Saç kesimi", staff_name: "Ahmet", start_ms: at(22, "09:30") };
  assert.equal(notify.eventText("booked", a, at(21, "23:59")), "📅 Yeni randevu: Ali · Saç kesimi · Ahmet · Yarın 09:30");
  assert.equal(notify.eventText("booked", a, at(22, "00:01")), "📅 Yeni randevu: Ali · Saç kesimi · Ahmet · Bugün 09:30");
  assert.equal(notify.eventText("cancelled", { ...a, customer_name: null, staff_name: null, start_ms: at(31, "18:00") }, at(29, "10:00")), "❌ İptal: İsimsiz müşteri · Saç kesimi · 31 Aralık Per 18:00 (müşteri iptal etti)");
  assert.ok(sid);
});
