const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const { localToMs } = require("../src/time");
const { templatePayload } = require("../src/whatsapp");

const H = reminders.HOUR_MS;
const PNID = "123456";
const PHONE = "905551112233";
// Randevu: Salı 22 Aralık 2026, 14:00 İstanbul
const START = localToMs(2026, 12, 22, "14:00");

function setup({ createdMs = START - 3 * 24 * H } = {}) {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  db_.seedDemoBusiness(db, PNID);
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  const [service] = db_.getServices(db, business.id);
  const id = db_.bookAppointment(db, {
    businessId: business.id,
    serviceId: service.id,
    phone: PHONE,
    name: "Ali",
    startMs: START,
    endMs: START + 30 * 60 * 1000,
    nowMs: createdMs,
  });
  return { db, business, id };
}

function fakeSender(ok = true) {
  const sent = [];
  return {
    sent,
    text: async (pnid, to, body) => (sent.push({ type: "text", pnid, to, body }), ok),
    template: async (pnid, to, name, lang, params) => (sent.push({ type: "template", pnid, to, name, lang, params }), ok),
  };
}

test("randevuya 24 saatten fazla varken hatırlatma yok", () => {
  const { db } = setup();
  assert.equal(reminders.dueReminders(db, START - 25 * H).length, 0);
});

test("24 saat kala, müşteri yakın zamanda yazdıysa serbest metin gider; ikinci kez gitmez", async () => {
  const { db, business } = setup();
  const now = START - 23 * H;
  reminders.touchInbound(db, business.id, PHONE, now - 2 * H);
  const s = fakeSender();
  await reminders.runReminders(db, now, s, { template: "" });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].type, "text");
  assert.match(String(s.sent[0].body), /Yarın saat 14:00\nDemo Kuaför · Saç kesimi/);
  await reminders.runReminders(db, now + 60 * 1000, s, { template: "" });
  assert.equal(s.sent.length, 1);
});

test("24 saat penceresi dışındaysa şablon kullanılır", async () => {
  const { db } = setup();
  const s = fakeSender();
  await reminders.runReminders(db, START - 23 * H, s, { template: "randevu_hatirlatma" });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].type, "template");
  assert.deepEqual(s.sent[0].params, ["Demo Kuaför", "yarın 14:00", "Saç kesimi"]);
});

test("pencere dışında ve şablon yoksa gönderilmez, tekrar denenmez", async () => {
  const { db } = setup();
  const s = fakeSender();
  await reminders.runReminders(db, START - 23 * H, s, { template: "" });
  assert.equal(s.sent.length, 0);
  assert.equal(reminders.dueReminders(db, START - 23 * H + 60 * 1000).length, 0);
});

test("2 saat kala ikinci hatırlatma 'bugün' diye gider", async () => {
  const { db, business } = setup();
  const s = fakeSender();
  reminders.touchInbound(db, business.id, PHONE, START - 5 * H);
  await reminders.runReminders(db, START - 23 * H, s, { template: "" });
  await reminders.runReminders(db, START - 90 * 60 * 1000, s, { template: "" });
  assert.equal(s.sent.length, 2);
  assert.match(String(s.sent[1].body), /Bugün saat 14:00/);
});

test("iptal edilen randevuya hatırlatma gitmez", async () => {
  const { db, business, id } = setup();
  db_.cancelAppointment(db, business.id, PHONE, id);
  assert.equal(reminders.dueReminders(db, START - 23 * H).length, 0);
});

test("randevu son anda alındıysa gereksiz hatırlatma gitmez", () => {
  const { db } = setup({ createdMs: START - 2.5 * H });
  assert.equal(reminders.dueReminders(db, START - 90 * 60 * 1000).length, 0);
});

test("şablon kullanıcı kimliğine recipient ile gider", () => {
  const p = templatePayload("TR.1433", "randevu_hatirlatma", "tr", ["A", "B"]);
  assert.equal(p.recipient, "TR.1433");
  assert.equal(p.template.components[0].parameters[1].text, "B");
});
