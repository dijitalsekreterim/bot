// Kapalı günler (tatil, bayram): işletmenin panelden girdiği tarihlerde bot, form ve takvim randevu vermez.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const flows = require("../src/flows");
const yon = require("../src/yonetim");
const staffMod = require("../src/staff");
const booking = require("../src/booking");
const kapali = require("../src/kapali");
const { freeSlotsForDay } = require("../src/slots");
const { handleMessage } = require("../src/flow");
const { localToMs, startOfLocalDay } = require("../src/time");

const NOW = localToMs(2026, 12, 28, "10:07"); // Pazartesi
const JAN1 = startOfLocalDay(localToMs(2027, 1, 1, "12:00")); // Cuma
const say = (r) => r.map((x) => (typeof x === "string" ? x : x.text || x.body || JSON.stringify(x))).join("\n");

function env() {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  yon.migrate(db);
  flows.migrate(db);
  const id = db_.seedDemoBusiness(db, "1", "Kuaför A");
  const business = () => db_.getBusinessByPhoneNumberId(db, "1");
  const svc = db_.getServices(db, id)[0];
  const send = (text, i = 0) => say(handleMessage(db, { business: business(), phone: "905550000001", name: "Ali", text, nowMs: NOW + i * 1000 }));
  return { db, id, business, svc, send };
}

test("kapalı gün eklenince o gün boş saat yok, ertesi gün etkilenmez; silinince geri gelir", () => {
  const { db, id, business, svc } = env();
  assert.ok(freeSlotsForDay(db, business(), svc, JAN1, NOW).length > 0);
  assert.deepEqual(kapali.add(db, id, { from: "2027-01-01" }, NOW).added, ["2027-01-01"]);
  assert.deepEqual(freeSlotsForDay(db, business(), svc, JAN1, NOW), []);
  assert.ok(freeSlotsForDay(db, business(), svc, JAN1 + 24 * 3600 * 1000, NOW).length > 0);
  kapali.remove(db, id, "2027-01-01");
  assert.ok(freeSlotsForDay(db, business(), svc, JAN1, NOW).length > 0);
});

test("kapalı günde kendi saatleri olan personel de çalışmaz ve kayıt reddedilir", () => {
  const { db, id, business, svc } = env();
  const staffId = staffMod.addStaff(db, id, { name: "Ahmet", hours: { 5: [["09:00", "18:00"]] } }, NOW);
  kapali.add(db, id, { from: "2027-01-01" }, NOW);
  assert.deepEqual(staffMod.staffRangesForDay(staffMod.getStaff(db, id, staffId), business(), JAN1), []);
  const r = booking.tryBook(db, { business: business(), service: svc, startMs: localToMs(2027, 1, 1, "14:00"), nowMs: NOW, phone: "905550000001", staffId });
  assert.equal(r.error, "uygun_degil");
});

test("özet gösterildikten sonra gün kapatılırsa onay kayıt oluşturmaz", () => {
  const { db, id, send } = env();
  assert.match(send("cuma 14:00 saç kesimi"), /Randevu özeti/);
  kapali.add(db, id, { from: "2027-01-01" }, NOW);
  assert.doesNotMatch(send("evet", 1), /oluşturuldu/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM appointments").get().n, 0);
});

test("tarih aralığı eklenir; geçersiz, ters, geçmiş ve çok uzun aralık reddedilir", () => {
  const { db, id, business } = env();
  assert.equal(kapali.add(db, id, { from: "2027-03-09", to: "2027-03-11" }, NOW).added.length, 3);
  assert.deepEqual(kapali.list(business(), NOW), ["2027-03-09", "2027-03-10", "2027-03-11"]);
  for (const bad of [{ from: "" }, { from: "2027-02-30" }, { from: "2027-03-11", to: "2027-03-09" }, { from: "2026-12-01" }, { from: "2027-01-01", to: "2027-12-31" }]) {
    assert.ok(kapali.add(db, id, bad, NOW).error, JSON.stringify(bad));
  }
});

test("bot kapalı günü söyler: soruda ve randevu isterken", () => {
  const { db, id, send } = env();
  kapali.add(db, id, { from: "2027-01-01" }, NOW);
  assert.match(send("1 ocakta açık mısınız"), /kapalıyız|çalışmıyoruz/);
  assert.match(send("yılbaşında açık mısınız", 1), /kapalıyız|çalışmıyoruz/);
  const r = send("cuma 14:00 saç kesimi", 2);
  assert.match(r, /1 Ocak Cuma.*kapalıyız/);
  assert.doesNotMatch(r, /Cuma günleri/);
});

test("yapay zekâya verilen işletme bilgisinde kapalı günler yer alır", () => {
  const { db, id, business } = env();
  kapali.add(db, id, { from: "2027-01-01" }, NOW);
  assert.match(require("../src/yapay-zeka").businessBlock(db, business(), NOW), /Kapalı günler: 1 Ocak Cuma/);
});
