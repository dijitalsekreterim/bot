// Personel (usta) seçimi: bot akışı, boş saatler, çakışma, otomatik atama, izin günleri, metinler.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const nlu = require("../src/nlu");
const reminders = require("../src/reminders");
const notify = require("../src/notify");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");
const { localToMs, startOfLocalDay, fmtTime } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul
const NOW = localToMs(2026, 12, 21, "08:00");
const TODAY = startOfLocalDay(NOW);
const TOMORROW = TODAY + 24 * 3600 * 1000;
const PNID = "123456";
const PHONE = "905551112233";

function setup({ staff = [], ask = false, question = "", sector = null } = {}) {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, PNID);
  let business = db_.getBusinessByPhoneNumberId(db, PNID);
  const services = db_.getServices(db, business.id); // Saç kesimi 30, Saç + sakal 45, Boya 90
  const svc = Object.fromEntries(services.map((s) => [s.name, s]));
  const ids = {};
  for (const s of staff) {
    ids[s.name] = staffMod.addStaff(db, business.id, { ...s, serviceIds: (s.services || []).map((n) => svc[n].id) }, NOW);
    if (s.active === false) staffMod.setStaffActive(db, business.id, ids[s.name], false);
  }
  if (ask || question) staffMod.saveSettings(db, business.id, { askCustomer: ask, question }, NOW);
  if (sector) business = { ...business, sector };
  const say = (text, phone = PHONE, nowMs = NOW) => handleMessage(db, { business, phone, name: "Ali", text, nowMs }).join("\n---\n");
  const appts = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY id").all();
  return { db, business, svc, ids, say, appts };
}

const TWO = [{ name: "Ahmet" }, { name: "Mehmet" }];

test("personelsiz işletme: akış eskisi gibi, soru yok, staff_id boş", () => {
  const { say, appts } = setup();
  say("merhaba");
  const r = say("1");
  assert.doesNotMatch(r, /Farketmez|hizmet almak/);
  say("1"); // gün
  say("1"); // Sabah
  say("1"); // 09:00
  say("1"); // özet
  assert.match(say("1"), /Randevunuz oluşturuldu/);
  assert.equal(appts()[0].staff_id, null);
});

test("ayar kapalı (varsayılan), çok personel: soru sorulmaz, boş personele otomatik atanır, aynı saate iki randevu", () => {
  const { say, appts, ids } = setup({ staff: TWO });
  for (const m of ["merhaba", "1", "1", "1", "1", "1"]) assert.doesNotMatch(say(m), /Farketmez/);
  const ok = say("1");
  assert.match(ok, /Randevunuz oluşturuldu/);
  assert.match(ok, /👤 Ahmet/);
  // ikinci müşteri aynı saati (09:00) yine alabilir, Mehmet'e atanır
  const p2 = "905550000002";
  for (const m of ["merhaba", "1", "1", "1"]) say(m, p2);
  const times = say("1", p2);
  assert.match(times, /1\. 09:00/);
  say("1", p2);
  assert.match(say("1", p2), /👤 Mehmet/);
  const a = appts();
  assert.equal(a.length, 2);
  assert.equal(a[0].start_ms, a[1].start_ms);
  assert.deepEqual(a.map((x) => x.staff_id).sort(), [ids.Ahmet, ids.Mehmet].sort());
  // üçüncü müşteriye 09:00 artık gösterilmez
  const p3 = "905550000003";
  for (const m of ["merhaba", "1", "1", "1"]) say(m, p3);
  assert.doesNotMatch(say("1", p3), /1\. 09:00/);
});

test("ayar açık, çok personel: sektöre göre soru, açıklamalı liste, Farketmez son seçenek", () => {
  const { say } = setup({ staff: [{ name: "Ahmet", description: "Erkek saç" }, { name: "Ayşe" }], ask: true, sector: "kuafor" });
  say("merhaba");
  const r = say("1");
  assert.match(r, /Hizmet/i);
  const q = say("1");
  assert.match(q, /Hangi kuaförümüzden hizmet almak istersiniz\?/);
  assert.match(q, /1\. Ahmet \(Erkek saç\)\n2\. Ayşe\n3\. Farketmez/);
});

test("sektöre göre varsayılan sorular ve özel soru metni", () => {
  const cases = {
    berber: "Hangi berberimizden hizmet almak istersiniz?",
    guzellik: "Hangi uzmanımızdan hizmet almak istersiniz?",
    dis: "Hangi doktorumuzdan randevu almak istersiniz?",
    pilates: "Hangi eğitmenimizle çalışmak istersiniz?",
    veteriner: "Hangi veteriner hekimimizden randevu almak istersiniz?",
    halisaha: "Hangi sahayı istersiniz?",
    diger: "Kimden hizmet almak istersiniz?",
    oto: "Kimden hizmet almak istersiniz?",
  };
  for (const [sector, q] of Object.entries(cases)) {
    const { say } = setup({ staff: TWO, ask: true, sector });
    say("merhaba");
    say("1");
    assert.ok(say("1").includes(q), sector);
  }
  const { say } = setup({ staff: TWO, ask: true, sector: "kuafor", question: "Hangi ustamızla?" });
  say("merhaba");
  say("1");
  const r = say("1");
  assert.match(r, /Hangi ustamızla\?/);
  assert.doesNotMatch(r, /kuaförümüzden/);
});

test("ayar açık ama 1 aktif personel: soru sorulmaz, o personele atanır", () => {
  const { say, appts, ids } = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet", active: false }], ask: true });
  for (const m of ["merhaba", "1", "1", "1", "1"]) assert.doesNotMatch(say(m), /Farketmez/);
  assert.match(say("1"), /👤 Ahmet/);
  say("1");
  assert.equal(appts()[0].staff_id, ids.Ahmet);
});

test("ayar açık: personel seçimi, özet ve onayda isim, seçilen personele kayıt", () => {
  const { say, appts, ids } = setup({ staff: TWO, ask: true });
  say("merhaba");
  say("1");
  say("1");
  assert.match(say("2"), /hangi gün/);
  assert.match(say("1"), /Mehmet için 20 boş saat var/);
  const times = say("1");
  assert.match(times, /Mehmet için boş saatler/);
  const sum = say("1");
  assert.match(sum, /👤 Mehmet/);
  assert.match(say("1"), /✅[\s\S]*👤 Mehmet/);
  assert.equal(appts()[0].staff_id, ids.Mehmet);
});

test("Farketmez: o saatte boş olan personel atanır", () => {
  const { db, business, svc, say, appts, ids } = setup({ staff: TWO, ask: true });
  // Ahmet yarın 10:00 dolu
  const s = localToMs(2026, 12, 22, "10:00");
  db_.bookAppointment(db, { businessId: business.id, serviceId: svc["Saç kesimi"].id, phone: "905550000009", startMs: s, endMs: s + 30 * 60000, nowMs: NOW, staffId: ids.Ahmet });
  say("merhaba");
  say("yarın 10:00 saç kesimi");
  const sum = say("farketmez");
  assert.match(sum, /Randevu özeti/);
  say("evet");
  const mine = appts().find((a) => a.customer_phone === PHONE);
  assert.equal(mine.staff_id, ids.Mehmet);
});

test("personel bazlı çakışma: aynı saatte farklı personel olur, aynı personel olmaz; eşzamanlı Farketmez çift randevu açmaz", () => {
  const { db, business, svc, ids } = setup({ staff: TWO });
  const s = localToMs(2026, 12, 22, "11:00");
  const base = { businessId: business.id, serviceId: svc["Saç kesimi"].id, startMs: s, endMs: s + 30 * 60000, nowMs: NOW };
  assert.ok(db_.bookAppointment(db, { ...base, phone: "1", staffId: ids.Ahmet }));
  assert.equal(db_.bookAppointment(db, { ...base, phone: "2", staffId: ids.Ahmet }), null);
  // 11:15'te başlayan çakışan randevu da Ahmet'e olmaz
  assert.equal(db_.bookAppointment(db, { ...base, startMs: s + 15 * 60000, endMs: s + 45 * 60000, phone: "2", staffId: ids.Ahmet }), null);
  const c = [ids.Ahmet, ids.Mehmet];
  const id2 = db_.bookAppointment(db, { ...base, phone: "3", staffCandidates: c });
  assert.equal(db.prepare("SELECT staff_id FROM appointments WHERE id = ?").get(id2).staff_id, ids.Mehmet);
  assert.equal(db_.bookAppointment(db, { ...base, phone: "4", staffCandidates: c }), null);
  // boş saat listeleri personel bazında
  const ahmet = freeSlotsForDay(db, business, svc["Saç kesimi"], TOMORROW, NOW, ids.Ahmet).map(fmtTime);
  assert.ok(!ahmet.includes("11:00") && ahmet.includes("11:30"));
});

test("eski personelsiz randevu herkesi meşgul sayar (mevcut randevular bozulmaz)", () => {
  const { db, business, svc } = setup();
  const s = localToMs(2026, 12, 22, "12:00");
  const base = { businessId: business.id, serviceId: svc["Saç kesimi"].id, startMs: s, endMs: s + 30 * 60000, nowMs: NOW };
  const old = db_.bookAppointment(db, { ...base, phone: "1" });
  assert.ok(old);
  const a = staffMod.addStaff(db, business.id, { name: "Ahmet" }, NOW);
  const m = staffMod.addStaff(db, business.id, { name: "Mehmet" }, NOW);
  assert.equal(db_.bookAppointment(db, { ...base, phone: "2", staffCandidates: [a, m] }), null);
  assert.ok(!freeSlotsForDay(db, business, svc["Saç kesimi"], TOMORROW, NOW).map(fmtTime).includes("12:00"));
  assert.equal(db.prepare("SELECT status, staff_id FROM appointments WHERE id = ?").get(old).status, "confirmed");
});

test("izin günleri, haftalık izin ve kendi çalışma saatleri", () => {
  const H = { 0: [], 1: [["13:00", "19:00"]], 2: [["13:00", "19:00"]], 3: [["13:00", "19:00"]], 4: [["13:00", "19:00"]], 5: [["13:00", "19:00"]], 6: [] };
  const { db, business, svc, ids, say } = setup({
    staff: [{ name: "Ahmet", offDates: ["2026-12-22"], offWeekdays: [3] }, { name: "Mehmet", hours: H }],
    ask: true,
  });
  const cut = svc["Saç kesimi"];
  assert.deepEqual(freeSlotsForDay(db, business, cut, TOMORROW, NOW, ids.Ahmet), []); // 22 Aralık izinli
  const wed = TOMORROW + 24 * 3600 * 1000;
  assert.deepEqual(freeSlotsForDay(db, business, cut, wed, NOW, ids.Ahmet), []); // Çarşamba haftalık izin
  assert.equal(fmtTime(freeSlotsForDay(db, business, cut, TOMORROW, NOW, ids.Mehmet)[0]), "13:00");
  // bot: Ahmet yarın izinli
  say("merhaba");
  const r = say("yarın Ahmet ile saç kesimi");
  assert.match(r, /Ahmet 22 Aralık Salı çalışmıyor/);
});

test("hizmeti yapamayan personel listede yok; tek uygun personel varsa soru sorulmaz", () => {
  const { say, appts, ids } = setup({ staff: [{ name: "Ahmet", services: ["Saç kesimi", "Boya"] }, { name: "Mehmet", services: ["Saç kesimi"] }], ask: true });
  say("merhaba");
  say("1");
  const r = say("3"); // Boya
  assert.doesNotMatch(r, /Farketmez/);
  assert.match(r, /Boya için hangi gün/);
  say("1");
  say("1");
  say("1");
  say("1");
  assert.equal(appts()[0].staff_id, ids.Ahmet);
});

test("tek mesaj: 'yarın 3'te Ahmet'e saç kesimi' ve hitap kelimeli isimler", () => {
  const { say } = setup({ staff: [{ name: "Ahmet" }, { name: "Ayşe" }], ask: true });
  const r = say("yarın 3'te Ahmet'e saç kesimi");
  assert.match(r, /Randevu özeti/);
  assert.match(r, /Saç kesimi/);
  assert.match(r, /22 Aralık Salı/);
  assert.match(r, /15:00/);
  assert.match(r, /👤 Ahmet/);

  for (const [text, who] of [
    ["yarın 14:00 saç kesimi ahmetle", "Ahmet"],
    ["yarın 14:00 saç kesimi Ahmet Bey olsun", "Ahmet"],
    ["yarın 14:00 saç kesimi Ayşe Hanım", "Ayşe"],
    ["yarın 14:00 saç kesimi ahmt usta", "Ahmet"],
    ["yarın 14:00 saç kesimi Ahmet abi", "Ahmet"],
    ["yarın 14:00 saç kesimi Dr. Ayşe", "Ayşe"],
    ["yarın 14:00 saç kesimi ayşe hocaya", "Ayşe"],
  ]) {
    const t = setup({ staff: [{ name: "Ahmet" }, { name: "Ayşe" }], ask: true });
    const out = t.say(text);
    assert.match(out, new RegExp(`👤 ${who}`), text);
  }
});

test("seçim sorusunda isimle ve hitapla cevap; onay adımında personel değiştirme", () => {
  const { say, appts, ids } = setup({ staff: TWO, ask: true });
  say("merhaba");
  say("1");
  say("1");
  say("Mehmet olsun");
  say("1");
  say("1");
  assert.match(say("1"), /👤 Mehmet/);
  const sw = say("Ahmet usta olsun");
  assert.match(sw, /👤 Ahmet/);
  say("evet");
  assert.equal(appts()[0].staff_id, ids.Ahmet);
});

test("ayar kapalıyken müşteri isim yazarsa: boşsa ona, doluysa boş olana verilir", () => {
  const { db, business, svc, say, appts, ids } = setup({ staff: TWO });
  const r = say("yarın 14:00 Mehmet'e saç kesimi");
  assert.doesNotMatch(r, /Farketmez/);
  assert.match(r, /👤 Mehmet/);
  say("evet");
  assert.equal(appts()[0].staff_id, ids.Mehmet);

  const s = localToMs(2026, 12, 22, "16:00");
  db_.bookAppointment(db, { businessId: business.id, serviceId: svc["Saç kesimi"].id, phone: "9", startMs: s, endMs: s + 30 * 60000, nowMs: NOW, staffId: ids.Mehmet });
  const r2 = say("yarın 16:00 Mehmet'e saç kesimi", "905550000004");
  assert.match(r2, /Mehmet bu saatte dolu, randevu Ahmet ile oluşturulacak/);
  say("evet", "905550000004");
  assert.equal(appts().find((a) => a.customer_phone === "905550000004").staff_id, ids.Ahmet);
});

test("randevularım ve iptal listesinde personel adı", () => {
  const { say } = setup({ staff: TWO, ask: true });
  say("yarın 14:00 saç kesimi ahmetle");
  say("evet");
  assert.match(say("randevularım"), /14:00 - Saç kesimi · Ahmet/);
});

test("isim eşleşmesi: kısa isim ve sık kelimeler yanlış eşleşmez", () => {
  const staff = [{ id: 1, name: "Ali" }, { id: 2, name: "Kader" }, { id: 3, name: "Ahmet" }];
  assert.equal(nlu.matchStaff(nlu.key("randevu alırım"), staff).staff, undefined);
  assert.equal(nlu.matchStaff(nlu.key("fiyat ne kadar"), staff).staff, undefined);
  assert.equal(nlu.matchStaff(nlu.key("aliye"), staff).staff.id, 1);
  assert.equal(nlu.matchStaff(nlu.key("Kader Hanım"), staff).staff.id, 2);
  assert.equal(nlu.matchStaff(nlu.key("mehmet"), staff).staff, undefined);
  assert.equal(nlu.staffAny(nlu.key("saat farketmez"), { strict: true }), false);
  assert.equal(nlu.staffAny(nlu.key("usta farketmez"), { strict: true }), true);
});

test("hatırlatma ve sahip bildiriminde personel adı unvansız", async () => {
  const { db, business, svc, ids } = setup({ staff: TWO });
  reminders.migrate(db);
  notify.migrate(db);
  const s = localToMs(2026, 12, 22, "14:00");
  const id = db_.bookAppointment(db, { businessId: business.id, serviceId: svc["Saç kesimi"].id, phone: PHONE, name: "Veli", startMs: s, endMs: s + 30 * 60000, nowMs: NOW - 3 * 86400000, staffId: ids.Ahmet });
  const due = reminders.dueReminders(db, s - 23 * 3600000);
  assert.equal(due.length, 1);
  assert.match(reminders.reminderText(due[0], s - 23 * 3600000), /Demo Kuaför · Saç kesimi · Ahmet/);
  assert.equal(reminders.templateParams(due[0], s - 23 * 3600000)[2], "Saç kesimi · Ahmet");
  const appt = db.prepare("SELECT a.*, s.name AS service_name, st.name AS staff_name FROM appointments a JOIN services s ON s.id = a.service_id LEFT JOIN staff st ON st.id = a.staff_id WHERE a.id = ?").get(id);
  assert.equal(notify.eventText("booked", appt, NOW), "📅 Yeni randevu: Veli · Saç kesimi · Ahmet · Yarın 14:00");
  assert.match(notify.summaryText([appt], s), /14:00 Veli · Saç kesimi · Ahmet/);
});

test("veritabanı değişikliği eklemeli: eski şemaya staff_id eklenir, eski randevular korunur", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ds-")), "bot.db");
  const { DatabaseSync } = require("node:sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE businesses (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone_number_id TEXT NOT NULL UNIQUE, hours_json TEXT NOT NULL,
    slot_step_min INTEGER NOT NULL DEFAULT 30, min_lead_min INTEGER NOT NULL DEFAULT 60, booking_days INTEGER NOT NULL DEFAULT 14,
    max_active_per_customer INTEGER NOT NULL DEFAULT 3, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE services (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, name TEXT NOT NULL, duration_min INTEGER NOT NULL, price_text TEXT, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE appointments (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, service_id INTEGER NOT NULL, customer_phone TEXT NOT NULL, customer_name TEXT,
    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed', created_ms INTEGER NOT NULL);
    INSERT INTO businesses (id, name, phone_number_id, hours_json) VALUES (1, 'Eski', '999', '{}');
    INSERT INTO services (id, business_id, name, duration_min) VALUES (1, 1, 'Kesim', 30);
    INSERT INTO appointments (business_id, service_id, customer_phone, start_ms, end_ms, created_ms) VALUES (1, 1, 'x', 1, 2, 0);`);
  old.close();
  const db = db_.openDb(file);
  const row = db.prepare("SELECT * FROM appointments").get();
  assert.equal(row.customer_phone, "x");
  assert.equal(row.staff_id, null);
  db_.openDb(file).close(); // ikinci açılış hata vermez
  db.close();
});
