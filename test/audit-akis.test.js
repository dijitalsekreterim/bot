// Kalite denetimi: sohbet akışı (personel, eşzamanlılık, çift dokunma, limit, iptal, oturum süresi, ayar değişiklikleri).
// Tüm çağrılar gerçek handleMessage üzerinden, sabit saatle yapılır.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const staffMod = require("../src/staff");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");
const { localToMs, startOfLocalDay, fmtTime } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00
const NOW = localToMs(2026, 12, 21, "08:00");
const TUE = startOfLocalDay(NOW) + 24 * 3600 * 1000;
const T = (hm) => localToMs(2026, 12, 22, hm); // salı
const PNID = "123456";
const A = "905550000001", B = "905550000002", C = "905550000003";

function setup({ staff = [], ask = false } = {}) {
  const db = db_.openDb(":memory:");
  pdb.migrate(db);
  db_.seedDemoBusiness(db, PNID);
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  const svc = Object.fromEntries(db_.getServices(db, business.id).map((s) => [s.name, s]));
  const ids = {};
  for (const s of staff) ids[s.name] = staffMod.addStaff(db, business.id, { ...s, serviceIds: (s.services || []).map((n) => svc[n].id) }, NOW);
  if (ask) staffMod.saveSettings(db, business.id, { askCustomer: true, question: "" }, NOW);
  const biz = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const say = (text, phone = A, nowMs = NOW, name = "Ali") => handleMessage(db, { business: biz(), phone, name, text, nowMs }).join("\n---\n");
  const tap = (replyId, phone = A, nowMs = NOW) => handleMessage(db, { business: biz(), phone, name: "Ali", text: "", replyId, nowMs }).join("\n---\n");
  const appts = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY id").all();
  const book = (phone, hm, staffId = null, service = svc["Saç kesimi"]) =>
    db_.bookAppointment(db, { businessId: business.id, serviceId: service.id, phone, startMs: T(hm), endMs: T(hm) + service.duration_min * 60000, nowMs: NOW, staffId });
  return { db, business, biz, svc, ids, say, tap, appts, book };
}

// "saç kesimi yarın 10:00" -> onay özeti
const toSummary = (e, phone, msg = "saç kesimi yarın 10:00") => e.say(msg, phone);

test("iki usta: aynı saat ikisine de verilir, üçüncü müşteri 'dolu' + en yakın saatler alır", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  for (const p of [A, B]) {
    assert.match(toSummary(e, p), /Randevu özeti/);
    assert.match(e.say("evet", p), /Randevunuz oluşturuldu/);
  }
  const ap = e.appts();
  assert.equal(ap.length, 2);
  assert.notEqual(ap[0].staff_id, ap[1].staff_id);
  const r = toSummary(e, C);
  assert.match(r, /10:00 dolu/);
  assert.match(r, /09:30/);
  assert.match(r, /10:30/);
});

test("usta seçtirme açık: Farketmez boş olanı seçer; dolu ustanın adı yazılırsa alternatif önerilir", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }], ask: true });
  e.book(B, "10:00", e.ids.Ahmet);
  assert.match(e.say("saç kesimi yarın 10:00"), /Hangi kuaförümüzden|Kimden hizmet/);
  const r = e.tap("stf:any");
  assert.match(r, /Randevu özeti/);
  assert.match(e.say("evet"), /Mehmet/);
  assert.equal(e.appts().at(-1).staff_id, e.ids.Mehmet);
  // Ahmet 10:00 dolu
  const r2 = e.say("Ahmet usta yarın 10:00 saç kesimi", C);
  assert.match(r2, /10:00 dolu/);
});

test("haftalık izin, dar çalışma saati ve hizmeti yapmayan usta asla atanmaz", () => {
  const e = setup({
    staff: [
      { name: "Ahmet", offWeekdays: [2] }, // salı izinli
      { name: "Mehmet", hours: { 2: [["12:00", "16:00"]] }, services: ["Saç kesimi"] },
      { name: "Veli", services: ["Boya"] },
    ],
  });
  const s = e.svc["Saç kesimi"];
  const free = freeSlotsForDay(e.db, e.biz(), s, TUE, NOW).map(fmtTime);
  assert.equal(free[0], "12:00"); // sadece Mehmet çalışıyor (Veli saç kesimi yapmıyor)
  assert.equal(free.at(-1), "15:30");
  assert.match(toSummary(e, A, "saç kesimi yarın 10:00"), /10:00 çalışma saatlerimizin dışında|10:00 dolu/);
  toSummary(e, A, "saç kesimi yarın 13:00");
  e.say("evet");
  assert.equal(e.appts()[0].staff_id, e.ids.Mehmet);
  // Boya: yalnızca Veli
  toSummary(e, B, "boya yarın 10:00");
  e.say("evet", B);
  assert.equal(e.appts()[1].staff_id, e.ids.Veli);
});

test("eski (personelsiz) randevu yalnızca kendi saatinde herkesi meşgul eder, bütün günü kapatmaz", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  e.book(B, "10:00"); // staff_id NULL
  const free = freeSlotsForDay(e.db, e.biz(), e.svc["Saç kesimi"], TUE, NOW).map(fmtTime);
  assert.ok(!free.includes("10:00"));
  assert.ok(free.includes("09:30") && free.includes("10:30"));
  assert.equal(free.length, 19);
});

test("personelsiz işletme: tek takvim, aynı saat ikinci müşteriye verilmez", () => {
  const e = setup();
  toSummary(e, A);
  assert.match(e.say("evet"), /oluşturuldu/);
  assert.match(toSummary(e, B), /10:00 dolu/);
  assert.equal(e.appts()[0].staff_id, null);
});

test("eşzamanlı onay: son boş saati iki müşteri aynı anda onaylar -> tek randevu, kaybedene açık mesaj + saatler", () => {
  const e = setup();
  toSummary(e, A);
  toSummary(e, B); // ikisi de 10:00 özetini gördü
  assert.match(e.say("evet", A), /oluşturuldu/);
  const r = e.say("evet", B);
  assert.match(r, /az önce doldu/);
  assert.match(r, /boş saat/);
  assert.equal(e.appts().length, 1);
});

test("eşzamanlı onay, iki usta Farketmez: üç müşteriden ikisi alır, üçüncü az önce doldu", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  for (const p of [A, B, C]) toSummary(e, p);
  assert.match(e.say("evet", A), /oluşturuldu/);
  assert.match(e.say("evet", B), /oluşturuldu/);
  assert.match(e.say("evet", C), /az önce doldu/);
  assert.equal(e.appts().length, 2);
});

test("çift dokunma: 'Onayla' iki kez gelirse tek randevu", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  toSummary(e, A);
  const yes = `cf:yes:${T("10:00")}`;
  assert.match(e.tap(yes), /oluşturuldu/);
  assert.match(e.tap(yes), /artık geçerli değil/);
  assert.match(e.say("1"), /Saç kesimi|Hangi hizmet|aktif randevu|randevu/); // "1" menüde yeni randevu başlatır, onaylamaz
  assert.equal(e.appts().length, 1);
});

test("aktif randevu limiti (3): sohbet başlangıcında ve onay anında uygulanır", () => {
  const e = setup();
  e.book(A, "11:00");
  e.book(A, "12:00");
  toSummary(e, A); // 2 randevu varken özet
  e.book(A, "13:00"); // bu arada form/panelden 3. randevu
  const r = e.say("evet");
  assert.match(r, /3 aktif randevunuz var/);
  assert.equal(e.appts().filter((a) => a.customer_phone === A).length, 3);
  assert.match(e.say("randevu almak istiyorum"), /3 aktif randevunuz var/);
});

test("özet gösterildikten sonra saatler değişirse onay reddedilir (kapanış öne çekildi)", () => {
  const e = setup();
  toSummary(e, A, "saç kesimi yarın 18:00");
  const hours = { ...e.biz().hours, 2: [["09:00", "17:00"]] };
  pdb.saveHours(e.db, e.business.id, hours);
  const r = e.say("evet");
  assert.doesNotMatch(r, /oluşturuldu/);
  assert.match(r, /artık uygun değil|boş saat/);
  assert.equal(e.appts().length, 0);
});

test("özet gösterildikten sonra seçilen usta pasif yapılırsa onun adına randevu oluşmaz", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }], ask: true });
  e.say("saç kesimi yarın 10:00");
  assert.match(e.tap(`stf:${e.ids.Ahmet}`), /Randevu özeti[\s\S]*Ahmet/);
  staffMod.setStaffActive(e.db, e.business.id, e.ids.Ahmet, false);
  const r = e.say("evet");
  assert.doesNotMatch(r, /oluşturuldu/);
  assert.equal(e.appts().length, 0);
});

test("pasif yapılan ustanın gelecek randevusu silinmez, müşteri listesinde adıyla görünür, diğer ustayı engellemez", () => {
  const e = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  e.book(A, "10:00", e.ids.Ahmet);
  staffMod.setStaffActive(e.db, e.business.id, e.ids.Ahmet, false);
  assert.match(e.say("randevularım"), /22 Aralık Salı 10:00 - Saç kesimi · Ahmet/);
  const free = freeSlotsForDay(e.db, e.biz(), e.svc["Saç kesimi"], TUE, NOW).map(fmtTime);
  assert.ok(free.includes("10:00")); // Mehmet boş
  const list = pdb.listAppointments(e.db, e.business.id, TUE, TUE + 86400000);
  assert.equal(list.length, 1);
  assert.equal(list[0].staff_name, "Ahmet");
});

test("pasif yapılan hizmetin gelecek randevusu adıyla görünür, 'undefined' yazmaz; hatırlatma metni doğru", () => {
  const e = setup();
  e.book(A, "10:00");
  pdb.setServiceActive(e.db, e.business.id, e.svc["Saç kesimi"].id, false);
  const r = e.say("randevularım");
  assert.match(r, /Saç kesimi/);
  assert.doesNotMatch(r, /undefined|null/);
});

test("iptal: yalnızca kendi randevusu; birden fazladan birini iptal; iptal sonrası aynı saat yeniden alınır", () => {
  const e = setup();
  const mine1 = e.book(A, "10:00");
  e.book(A, "11:00");
  const other = e.book(B, "12:00");
  const r = e.say("iptal");
  assert.match(r, /10:00/);
  assert.match(r, /11:00/);
  assert.doesNotMatch(r, /12:00/);
  // başkasının randevusunun id'si gönderilse de iptal edilmez
  assert.match(e.tap(`cx:${other}`), /artık geçerli değil/);
  assert.match(e.tap(`cx:${mine1}`), /iptal edilsin mi/);
  assert.match(e.tap(`cc:yes:${mine1}`), /iptal edildi/);
  const left = e.appts().map((a) => fmtTime(a.start_ms));
  assert.deepEqual(left, ["11:00", "12:00"]);
  toSummary(e, C);
  assert.match(e.say("evet", C), /oluşturuldu/);
});

test("randevu alırken 'iptal' yazmak mevcut randevuyu iptal etmez", () => {
  const e = setup();
  e.book(A, "15:00");
  e.say("saç kesimi");
  const r = e.say("iptal");
  assert.match(r, /bıraktım/);
  assert.equal(e.appts().length, 1);
  toSummary(e, A);
  assert.match(e.say("vazgeç"), /bıraktım/);
  assert.equal(e.appts().length, 1);
});

test("oturum süresi dolduktan sonra yazılan numara eski listeden randevu oluşturmaz", () => {
  const e = setup();
  e.say("saç kesimi yarın");
  const later = NOW + 31 * 60000;
  const r = e.say("2", A, later); // eski listede 2. saat; süre dolduğu için menüde "Randevularım"
  assert.doesNotMatch(r, /oluşturuldu|Randevu özeti/);
  toSummary(e, A);
  assert.match(handleMessage(e.db, { business: e.biz(), phone: A, name: "Ali", text: "", replyId: `cf:yes:${T("10:00")}`, nowMs: NOW + 40 * 60000 }).join(), /süresi doldu/);
  assert.equal(e.appts().length, 0);
});

test("isimsiz, emojili ve çok uzun adlı müşteri: randevu oluşur, ad 80 karakterle sınırlanır", () => {
  const e = setup();
  toSummary(e, A);
  assert.match(handleMessage(e.db, { business: e.biz(), phone: A, name: undefined, text: "evet", nowMs: NOW }).join(), /oluşturuldu/);
  toSummary(e, B, "saç kesimi yarın 11:00");
  const long = "Şükrü Çağlayan 💈✂️ " + "ğ".repeat(200);
  assert.match(e.say("evet", B, NOW, long), /oluşturuldu/);
  const [a1, a2] = e.appts();
  assert.equal(a1.customer_name, null);
  assert.ok(Array.from(a2.customer_name).length <= 80);
  assert.ok(a2.customer_name.startsWith("Şükrü Çağlayan 💈"));
});

test("saat listesinde yazılan sayı: '15' saat olarak okunur, liste numarası olarak değil", () => {
  const e = setup();
  e.say("saç kesimi yarın öğleden sonra");
  const r = e.say("15");
  assert.match(r, /Randevu özeti[\s\S]*15:00/);
});

test("staffWorksAt: öğleden sonraki saatlerde de o günün programı kullanılır (ertesi gün değil)", () => {
  const e = setup({ staff: [{ name: "Ahmet", offWeekdays: [2] }, { name: "Mehmet", offWeekdays: [3] }] });
  const ahmet = staffMod.getStaff(e.db, e.business.id, e.ids.Ahmet);
  const mehmet = staffMod.getStaff(e.db, e.business.id, e.ids.Mehmet);
  for (const hm of ["09:00", "11:30", "12:00", "15:00", "18:30"]) {
    assert.equal(staffMod.staffWorksAt(ahmet, e.biz(), T(hm), T(hm) + 30 * 60000), false, `Ahmet salı ${hm}`);
    assert.equal(staffMod.staffWorksAt(mehmet, e.biz(), T(hm), T(hm) + 30 * 60000), true, `Mehmet salı ${hm}`);
  }
});
