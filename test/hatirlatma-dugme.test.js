// Düğmeli hatırlatma (Geliyorum / Ertele / İptal), panelde Geldi / Gelmedi ve gelmeme sonrası ek onay
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const katilim = require("../src/katilim");
const { handleMessage } = require("../src/flow");
const { templatePayload, extractMessages } = require("../src/whatsapp");
const { localToMs, fmtTime } = require("../src/time");

const H = reminders.HOUR_MS;
const PNID = "123456";
const PHONE = "905551112233";
// Randevu: Salı 22 Aralık 2026, 14:00; şimdi: 21 Aralık 15:00 (23 saat kala)
const START = localToMs(2026, 12, 22, "14:00");
const NOW = START - 23 * H;

function setup() {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  db_.seedDemoBusiness(db, PNID);
  const business = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const [service] = db_.getServices(db, business().id);
  const book = (startMs, phone = PHONE, createdMs = NOW - 3 * 24 * H) =>
    db_.bookAppointment(db, { businessId: business().id, serviceId: service.id, phone, name: "Ali", startMs, endMs: startMs + 30 * 60000, nowMs: createdMs });
  const id = book(START);
  const run = (args) => handleMessage(db, { business: business(), phone: args.phone || PHONE, name: "Ali", nowMs: args.nowMs || NOW, text: args.text || "", replyId: args.replyId });
  const tap = (replyId, o = {}) => run({ ...o, replyId });
  const say = (text, o = {}) => run({ ...o, text });
  const appt = (x) => db.prepare("SELECT * FROM appointments WHERE id = ?").get(x);
  const confirmed = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY start_ms").all();
  return { db, business, service, id, book, tap, say, appt, confirmed };
}

function fakeSender() {
  const sent = [];
  return {
    sent,
    text: async (pnid, to, body) => (sent.push({ type: "text", to, body }), true),
    template: async (pnid, to, name, lang, params, buttons) => (sent.push({ type: "template", to, name, params, buttons }), true),
  };
}

test("24 saat içinde hatırlatma üç düğmeyle gider", async () => {
  const { db, business, id } = setup();
  reminders.touchInbound(db, business().id, PHONE, NOW - H);
  const s = fakeSender();
  await reminders.runReminders(db, NOW, s, { template: "" });
  assert.equal(s.sent.length, 1);
  const msg = s.sent[0].body;
  assert.equal(msg.kind, "buttons");
  assert.deepEqual(msg.buttons.map((b) => b.id), [`rm:ok:${id}`, `rm:er:${id}`, `rm:ip:${id}`]);
  assert.deepEqual(msg.buttons.map((b) => b.title), ["✅ Geliyorum", "🔁 Ertele", "❌ İptal"]);
  assert.match(String(msg), /Yarın saat 14:00/);
});

test("pencere dışında: REMINDER_TEMPLATE_V2 varsa düğmeli şablon, yoksa eski şablon", async () => {
  const a = setup();
  const s = fakeSender();
  await reminders.runReminders(a.db, NOW, s, { template: "eski", templateV2: "randevu_hatirlatma_v2" });
  assert.equal(s.sent[0].name, "randevu_hatirlatma_v2");
  assert.deepEqual(s.sent[0].buttons, [`rm:ok:${a.id}`, `rm:er:${a.id}`, `rm:ip:${a.id}`]);
  const b = setup();
  const s2 = fakeSender();
  await reminders.runReminders(b.db, NOW, s2, { template: "eski", templateV2: "" });
  assert.equal(s2.sent[0].name, "eski");
  assert.equal(s2.sent[0].buttons, undefined);
});

test("şablon yükü hızlı cevap düğmelerini taşır; gelen şablon düğmesi id olarak okunur", () => {
  const p = templatePayload("905550000001", "randevu_hatirlatma_v2", "tr", ["A", "yarın 14:00", "Saç"], ["rm:ok:5", "rm:er:5", "rm:ip:5"]);
  const btns = p.template.components.filter((c) => c.type === "button");
  assert.equal(btns.length, 3);
  assert.deepEqual(btns[1], { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "rm:er:5" }] });
  // eski çağrılar değişmez
  assert.equal(templatePayload("905550000001", "x", "tr", ["a"]).template.components.length, 1);
  const [m] = extractMessages({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, contacts: [], messages: [{ id: "w1", from: "905550000001", type: "button", button: { text: "Geliyorum", payload: "rm:ok:5" } }] } }] }] });
  assert.equal(m.replyId, "rm:ok:5");
});

test("Geliyorum: randevu onaylandı olarak işaretlenir", () => {
  const { tap, appt, id } = setup();
  const out = tap(`rm:ok:${id}`);
  assert.match(String(out[0]), /bekliyoruz/);
  assert.ok(appt(id).customer_confirmed_ms > 0);
});

test("İptal düğmesi önce onay sorar, onaylanınca saat boşalır", () => {
  const { tap, appt, id } = setup();
  const out = tap(`rm:ip:${id}`);
  assert.match(String(out[0]), /iptal edilsin mi/);
  tap(`cc:yes:${id}`);
  assert.equal(appt(id).status, "cancelled");
});

test("Ertele: aynı hizmet için en yakın boş saatler; seçince yeni randevu alınır, eskisi iptal edilir", () => {
  const { tap, appt, id, confirmed } = setup();
  const out = tap(`rm:er:${id}`);
  const rows = out[0].rows.map((r) => r.id);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.slice(3), [`rs:${id}:x`, "rs:no"]);
  const pick = rows[0];
  const ms = Number(pick.split(":")[2]);
  const done = tap(pick);
  assert.match(String(done[0]), /ertelendi/);
  assert.equal(appt(id).status, "cancelled");
  const [n] = confirmed();
  assert.equal(n.start_ms, ms);
});

test("başka müşterinin ya da geçmiş randevunun düğmesi işlem yapmaz", () => {
  const { tap, appt, id, book } = setup();
  const other = book(START + 2 * H, "905559998877");
  assert.match(String(tap(`rm:ok:${other}`)[0]), /geçerli değil/);
  assert.equal(appt(other).customer_confirmed_ms, null);
  assert.match(String(tap(`rm:ip:${id}`, { nowMs: START + H })[0]), /geçerli değil/);
});

test("Geldi / Gelmedi işaretleme yalnızca başlamış randevuda ve kendi işletmesinde", () => {
  const { db, business, id } = setup();
  const bid = business().id;
  assert.equal(katilim.mark(db, bid, id, "gelmedi", NOW), false, "başlamamış randevu işaretlenmez");
  assert.equal(katilim.mark(db, bid + 1, id, "gelmedi", START + H), false, "başka işletme");
  assert.equal(katilim.mark(db, bid, id, "gelmedi", START + H), true);
  assert.equal(katilim.noShowCount(db, bid, PHONE), 1);
  assert.equal(katilim.mark(db, bid, id, "geldi", START + H), true);
  assert.equal(katilim.noShowCount(db, bid, PHONE), 0);
  assert.equal(katilim.mark(db, bid, id, "baska", START + H), false);
});

test("2 kez gelmeyen müşteriye randevu onayından önce ek nazik onay sorulur", () => {
  const { db, business, book, say, tap, confirmed } = setup();
  const bid = business().id;
  for (const d of [15, 16]) {
    const x = book(localToMs(2026, 12, d, "10:00"), PHONE, localToMs(2026, 12, 10, "10:00"));
    db.prepare("UPDATE appointments SET attendance = 'gelmedi' WHERE id = ?").run(x);
  }
  assert.equal(katilim.noShowCount(db, bid, PHONE), 2);
  const before = confirmed().length;
  say("yarın 16:00 boya");
  const r = tap(`cf:yes:${localToMs(2026, 12, 22, "16:00")}`);
  assert.match(String(r[0]), /gelemediğiniz/);
  assert.equal(confirmed().length, before, "ek onaydan önce kayıt yok");
  const ok = tap("ns:yes");
  assert.match(String(ok[0]), /Randevunuz oluşturuldu/);
  assert.equal(confirmed().length, before + 1);
});
