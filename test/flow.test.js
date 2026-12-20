const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");
const { localToMs, startOfLocalDay, fmtTime, localParts } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul
const NOW = localToMs(2026, 12, 21, "08:00");
const PNID = "123456";

function setup() {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, PNID);
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  const say = (text, phone = "905551112233", nowMs = NOW) =>
    handleMessage(db, { business, phone, name: "Ali", text, nowMs }).join("\n---\n");
  return { db, business, say };
}

test("saat dönüşümü İstanbul'a göre doğru", () => {
  assert.equal(fmtTime(NOW), "08:00");
  assert.equal(localParts(NOW).weekday, 1);
  assert.equal(fmtTime(startOfLocalDay(NOW)), "00:00");
});

test("ilk mesajda menü gelir", () => {
  const { say } = setup();
  const r = say("Merhaba");
  assert.match(r, /Randevu al/);
  assert.match(r, /Demo Kuaför/);
});

test("baştan sona randevu alma", () => {
  const { db, business, say } = setup();
  say("merhaba");
  assert.match(say("1"), /Saç kesimi \(30 dk, 300 TL\)/);
  const days = say("1");
  assert.match(days, /1\. 21 Ara Pzt/);
  // 20 boş saat: önce zaman dilimi düğmeleri
  const bands = say("1");
  assert.match(bands, /1\. Sabah \(6 boş saat\)\n2\. Öğle \(10 boş saat\)\n3\. Akşam \(4 boş saat\)/);
  const times = say("1");
  // en erken: 08:00 + 60 dk = 09:00, açılış 09:00
  assert.match(times, /1\. 09:00/);
  assert.match(times, /2\. 09:30/);
  assert.match(say("2"), /Randevu özeti/);
  assert.match(say("1"), /Randevunuz oluşturuldu/);

  const appts = db_.getUpcomingForCustomer(db, business.id, "905551112233", NOW);
  assert.equal(appts.length, 1);
  assert.equal(fmtTime(appts[0].start_ms), "09:30");
});

test("dolu saat başkasına gösterilmez ve çakışma engellenir", () => {
  const { db, business, say } = setup();
  for (const m of ["1", "1", "1", "1", "1", "1"]) say(m); // Ali 09:00 alır
  const service = db_.getServices(db, business.id)[0];
  const slots = freeSlotsForDay(db, business, service, startOfLocalDay(NOW), NOW).map(fmtTime);
  assert.ok(!slots.includes("09:00"));
  assert.ok(slots.includes("09:30"));

  // 90 dk'lık boya 08:30'da başlayamaz, 09:00'ı da kapsayan hiçbir saat olmamalı
  const boya = db_.getServices(db, business.id)[2];
  const boyaSlots = freeSlotsForDay(db, business, boya, startOfLocalDay(NOW), NOW).map(fmtTime);
  assert.equal(boyaSlots[0], "09:30");

  // doğrudan çakışan kayıt reddedilir
  const id = db_.bookAppointment(db, {
    businessId: business.id, serviceId: service.id, phone: "905550000000", name: "Veli",
    startMs: localToMs(2026, 12, 21, "09:15"), endMs: localToMs(2026, 12, 21, "09:45"), nowMs: NOW,
  });
  assert.equal(id, null);
});

test("iki kişi aynı saati seçerse ikincisine 'az önce doldu' denir", () => {
  const { say } = setup();
  const A = "905551111111", B = "905552222222";
  for (const m of ["1", "1", "1", "1", "1"]) { say(m, A); say(m, B); } // ikisi de 09:00 özetinde
  assert.match(say("1", A), /oluşturuldu/);
  assert.match(say("1", B), /az önce doldu/);
});

test("pazar günü kapalı, gün listesinde yok", () => {
  const { say } = setup();
  say("1");
  const days = say("1");
  assert.doesNotMatch(days, /Paz\b/);
  assert.match(days, /Cmt/);
});

test("randevularım ve iptal", () => {
  const { say } = setup();
  for (const m of ["1", "1", "1", "1", "1", "1"]) say(m);
  assert.match(say("2"), /21 Aralık Pazartesi 09:00 - Saç kesimi/);
  assert.match(say("3"), /Hangi randevuyu iptal/);
  assert.match(say("1"), /iptal edilsin mi/);
  assert.match(say("1"), /iptal edildi/);
  assert.match(say("2"), /Yaklaşan randevunuz yok/);
});

test("geçersiz cevap ve menüye dönüş", () => {
  const { say } = setup();
  say("1");
  assert.match(say("9"), /Lütfen listeden bir numara/);
  assert.match(say("menü"), /Randevu al/);
});

test("30 dk sessizlikten sonra oturum sıfırlanır", () => {
  const { say } = setup();
  say("1");
  assert.match(say("1", undefined, NOW + 31 * 60000), /Hangi hizmet|Randevu al/);
});

test("müşteri başına aktif randevu sınırı", () => {
  const { say } = setup();
  for (let i = 0; i < 3; i++) for (const m of ["1", "1", "1", "1", "1", "1"]) say(m);
  assert.match(say("1"), /daha fazla alınamıyor/);
});

test("aynı mesaj kimliği iki kez işlenmez", () => {
  const { db } = setup();
  assert.equal(db_.markMessageProcessed(db, "wamid.X", NOW), true);
  assert.equal(db_.markMessageProcessed(db, "wamid.X", NOW), false);
});

const { extractMessages } = require("../src/whatsapp");
const wrap = (value) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, ...value } }] }] });

test("gönderen 'from' alanından okunur", () => {
  const [m] = extractMessages(wrap({ contacts: [{ wa_id: "905301", profile: { name: "Ali" } }], messages: [{ id: "a", from: "905301", type: "text", text: { body: "menü" } }] }));
  assert.equal(m.from, "905301");
  assert.equal(m.name, "Ali");
});

test("'from' yoksa gönderen kişi listesinden alınır", () => {
  const [m] = extractMessages(wrap({ contacts: [{ wa_id: "905302", profile: { name: "Ayşe" } }], messages: [{ id: "b", type: "text", text: { body: "menü" } }] }));
  assert.equal(m.from, "905302");
  assert.equal(m.name, "Ayşe");
});

test("telefon yoksa kullanıcı kimliği kullanılır", () => {
  const [m] = extractMessages(wrap({ contacts: [{ user_id: "TR.123" }], messages: [{ id: "c", from_user_id: "TR.123", type: "text", text: { body: "menü" } }] }));
  assert.equal(m.from, "TR.123");
  assert.match(m.debugShape, /from_user_id/);
});

const { textPayload } = require("../src/whatsapp");

test("telefon numarasına 'to', kullanıcı kimliğine 'recipient' ile gönderilir", () => {
  const p1 = textPayload("905301234567", "selam");
  assert.equal(p1.to, "905301234567");
  assert.equal(p1.recipient, undefined);
  const p2 = textPayload("TR.1433048279895260", "selam");
  assert.equal(p2.recipient, "TR.1433048279895260");
  assert.equal(p2.to, undefined);
  assert.equal(p2.text.body, "selam");
});

test("TEST_RECIPIENT_MAP ile kullanıcı kimliği telefona çevrilir", () => {
  process.env.TEST_RECIPIENT_MAP = "TR.1433=905301112233, TR.9=abc";
  try {
    assert.equal(textPayload("TR.1433", "x").to, "905301112233");
    assert.equal(textPayload("TR.1433", "x").recipient, undefined);
    assert.equal(textPayload("TR.9", "x").recipient, "TR.9"); // geçersiz eşleme yok sayılır
  } finally {
    delete process.env.TEST_RECIPIENT_MAP;
  }
});

test("hem telefon hem kimlik gelirse anahtar kimlik, cevap telefona gider", () => {
  const [m] = extractMessages(wrap({ contacts: [{ wa_id: "905301", user_id: "TR.55", profile: { name: "Ali" } }], messages: [{ id: "d", from: "905301", from_user_id: "TR.55", type: "text", text: { body: "1" } }] }));
  assert.equal(m.from, "TR.55");
  assert.equal(m.phone, "905301");
  assert.equal(m.sendTo, "905301");
});

test("telefonla açılan randevu, kimlik öğrenilince aynı müşteriye taşınır", () => {
  const { db, business, say } = setup();
  say("merhaba", "905301");
  say("1", "905301"); say("1", "905301"); say("1", "905301"); say("1", "905301");
  const r = say("1", "905301");
  if (/onayla/i.test(r)) say("onayla", "905301");
  const before = db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE customer_phone = '905301'").get().n;
  assert.equal(before, 1);
  db_.upsertCustomer(db, business.id, { key: "TR.55", phone: "905301", name: "Ali" }, NOW);
  const afterPhone = db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE customer_phone = '905301'").get().n;
  const afterKey = db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE customer_phone = 'TR.55'").get().n;
  assert.equal(afterPhone, 0);
  assert.equal(afterKey, before);
  assert.equal(db_.getCustomerPhone(db, business.id, "TR.55"), "905301");
});

test("APP_SECRET yoksa imzasız webhook reddedilir", () => {
  const { validSignature } = require("../src/whatsapp");
  delete process.env.ALLOW_UNSIGNED_WEBHOOKS;
  assert.equal(validSignature(Buffer.from("{}"), undefined, ""), false);
  const crypto = require("crypto");
  const sig = "sha256=" + crypto.createHmac("sha256", "s").update("{}").digest("hex");
  assert.equal(validSignature(Buffer.from("{}"), sig, "s"), true);
});
