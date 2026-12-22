// Güzellik merkezi şablonu: cihaz / oda, bölge seçmeli hizmet, seans paketi, bilgilendirme metinleri, atış kaydı,
// sadece kadın müşteri, uzman cinsiyeti, KVKK (sağlık sorusu yok, sağlık bilgisi saklanmaz), işletmeler arası ayrım.
// Testlerde sahte numaralar kullanılır.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const yonetim = require("../src/yonetim");
const staffMod = require("../src/staff");
const booking = require("../src/booking");
const katilim = require("../src/katilim");
const nlu = require("../src/nlu");
const g = require("../src/guzellik");
const { freeSlotsForDay } = require("../src/slots");
const { handleMessage } = require("../src/flow");
const { localToMs, startOfLocalDay } = require("../src/time");

const H = 3600000;
const DAY = 24 * H;
const NOW = localToMs(2026, 12, 21, "09:00"); // Pazartesi
const A = "905551110001", B = "905551110002";

function setup(sector = "guzellik", pnid = "111111") {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  yonetim.migrate(db);
  const id = yonetim.createBusiness(db, { name: "Örnek Güzellik", sector, phoneNumberId: pnid, status: "aktif", nowMs: NOW - DAY });
  db.prepare("UPDATE businesses SET min_lead_min = 0 WHERE id = ?").run(id);
  const business = () => db_.getBusinessByPhoneNumberId(db, pnid);
  const svc = (name) => db.prepare("SELECT * FROM services WHERE business_id = ? AND name = ?").get(id, name);
  const run = (phone, args) => handleMessage(db, { business: business(), phone, name: "Ayla", nowMs: args.nowMs || NOW, text: args.text || "", replyId: args.replyId });
  const region = (name) => g.listRegions(db, id, svc("Lazer epilasyon").id).find((r) => r.name === name);
  return { db, id, business, svc, run, region };
}
const addStaff = (env, name, gender = null) => {
  const sid = staffMod.addStaff(env.db, env.id, { name }, NOW);
  if (gender) g.setStaffGender(env.db, env.id, sid, gender);
  return sid;
};
const day22 = startOfLocalDay(localToMs(2026, 12, 22, "12:00"));
const at = (hhmm, d = 22) => localToMs(2026, 12, d, hhmm);
const rowIds = (r) => (r.rows || r.options || []).map((x) => x.id || x);

test("Güzellik merkezi şablonu: lazer bölge seçmeli, 12 bölge, Lazer cihazı ×1, taslak bilgiler; kuaför etkilenmez", () => {
  const env = setup();
  const b = env.business();
  assert.equal(b.guzellik_on, 1);
  assert.equal(b.sector, "guzellik");
  const laser = env.svc("Lazer epilasyon");
  assert.equal(laser.region_select, 1);
  assert.equal(g.listRegions(env.db, env.id, laser.id).length, 12);
  const res = g.listResources(env.db, env.id);
  assert.deepEqual(res.map((r) => [r.name, r.type, r.count]), [["Lazer cihazı", "cihaz", 1]]);
  assert.deepEqual(g.serviceResourceIds(env.db, env.id, laser.id), [res[0].id]);
  assert.ok(laser.before_info.includes("taslak") && laser.after_info.includes("SPF 30+"));
  for (const n of ["Cilt bakımı", "Kaş ve kirpik", "Manikür"]) assert.ok(env.svc(n), n);

  const k = setup("kuafor", "222222");
  assert.equal(k.business().guzellik_on, 0);
  assert.equal(g.listResources(k.db, k.id).length, 0);
  assert.equal(staffMod.questionFor(env.db, b), "Hangi uzmanımızdan hizmet almak istersiniz?");
});

test("cihaz çakışması personeller arasında: tek lazer cihazı aynı anda iki uzmana verilmez; adet 2 olunca verilir", () => {
  const env = setup();
  const ayse = addStaff(env, "Ayşe"), fatma = addStaff(env, "Fatma");
  const b = env.business();
  const laser = env.svc("Lazer epilasyon");
  const plan = g.regionPlan(env.db, b, laser, [env.region("Koltuk altı").id]); // 15 + 10 hazırlık
  assert.equal(plan.minutes, 25);
  const vs = g.regionService(laser, plan);
  const r1 = booking.tryBook(env.db, { business: b, service: vs, startMs: at("11:00"), nowMs: NOW, phone: A, staffId: ayse, regionPlan: plan });
  assert.ok(r1.id);
  assert.equal(g.appointmentResources(env.db, env.id, r1.id).length, 1);
  // Fatma boş ama cihaz dolu: önerilmez, alınamaz
  const fatmaSlots = freeSlotsForDay(env.db, b, vs, day22, NOW, fatma);
  assert.ok(!fatmaSlots.includes(at("11:00")) && !fatmaSlots.includes(at("10:45")) && fatmaSlots.includes(at("11:30")));
  assert.equal(booking.tryBook(env.db, { business: b, service: vs, startMs: at("11:00"), nowMs: NOW, phone: B, staffId: fatma, regionPlan: plan }).error, "dolu");
  // Cihaz gerektirmeyen hizmet etkilenmez
  assert.ok(booking.tryBook(env.db, { business: b, service: env.svc("Cilt bakımı"), startMs: at("11:00"), nowMs: NOW, phone: B, staffId: fatma }).id);
  // Panelden (sahip) girilen randevu da aynı kuralla kontrol edilir
  assert.equal(booking.tryBook(env.db, { business: b, service: vs, startMs: at("11:10"), nowMs: NOW, phone: B, staffId: null, owner: true, regionPlan: plan }).error, "dolu");
  // İkinci cihaz
  env.db.prepare("UPDATE resources SET count = 2 WHERE business_id = ?").run(env.id);
  const env2 = env.business();
  const thirdStaff = addStaff(env, "Zehra");
  assert.ok(booking.tryBook(env.db, { business: env2, service: vs, startMs: at("11:00"), nowMs: NOW, phone: B, staffId: thirdStaff, regionPlan: plan }).id);
  // Özellik kapatılırsa kaynak kontrolü yapılmaz (kuaför gibi)
  g.saveSettings(env.db, env.id, { on: false });
  const off = env.business();
  assert.ok(freeSlotsForDay(env.db, off, env.svc("Cilt bakımı"), day22, NOW, fatma).length > 0);
});

test("oda (kabin) kaynağı: hizmet odaya bağlıysa oda dolunca başka uzmana da verilmez", () => {
  const env = setup();
  const ayse = addStaff(env, "Ayşe"), fatma = addStaff(env, "Fatma");
  const room = g.addResource(env.db, env.id, { name: "Kabin 1", type: "oda", count: 1 }, NOW);
  const cilt = env.svc("Cilt bakımı");
  g.setServiceResources(env.db, env.id, cilt.id, [room]);
  const b = env.business();
  assert.ok(booking.tryBook(env.db, { business: b, service: cilt, startMs: at("14:00"), nowMs: NOW, phone: A, staffId: ayse }).id);
  assert.equal(booking.tryBook(env.db, { business: b, service: cilt, startMs: at("14:30"), nowMs: NOW, phone: B, staffId: fatma }).error, "dolu");
  assert.ok(booking.tryBook(env.db, { business: b, service: cilt, startMs: at("15:00"), nowMs: NOW, phone: B, staffId: fatma }).id);
});

test("bölge seçimi sohbette: birden fazla bölge, süre toplamı + hazırlık, toplam fiyat, randevuya yazılır", () => {
  const env = setup();
  const laser = env.svc("Lazer epilasyon");
  env.db.prepare("UPDATE service_regions SET price_text = '400 TL' WHERE service_id = ? AND name = 'Koltuk altı'").run(laser.id);
  env.db.prepare("UPDATE service_regions SET price_text = '1.200 TL' WHERE service_id = ? AND name = 'Kol'").run(laser.id);
  let out = env.run(A, { text: "yarın 11:00 lazer epilasyon" });
  assert.match(out[0].body, /hangi bölge/i);
  assert.ok(rowIds(out[0]).length <= 10);
  out = env.run(A, { replyId: `rg:${env.region("Koltuk altı").id}` });
  assert.ok(rowIds(out[0]).includes("rg:done"));
  assert.ok(!rowIds(out[0]).includes(`rg:${env.region("Koltuk altı").id}`), "seçilen bölge listeden çıkar");
  out = env.run(A, { text: "kol" });
  assert.match(out[0].body, /Koltuk altı \+ Kol/);
  out = env.run(A, { replyId: "rg:done" });
  // yazılan gün ve saat korunur: doğrudan özet
  assert.match(out[0].body, /Randevu özeti/);
  assert.match(out[0].body, /Yaklaşık 55 dk/);
  assert.match(out[0].body, /Toplam 1\.600 TL/);
  const yes = rowIds(out[0]).find((x) => x.startsWith("cf:yes:"));
  out = env.run(A, { replyId: yes });
  assert.match(String(out[0]), /Randevunuz oluşturuldu/);
  const a = env.db.prepare("SELECT * FROM appointments WHERE customer_phone = ?").get(A);
  assert.equal(a.end_ms - a.start_ms, 55 * 60000);
  assert.deepEqual(g.regionsOf(a).map((r) => r.name), ["Koltuk altı", "Kol"]);
  assert.equal(g.appointmentResources(env.db, env.id, a.id).length, 1);
});

test("bölge listesi 10 satırı aşmaz; 'Diğer bölgeler' ile kalanlar gelir", () => {
  const env = setup();
  let out = env.run(A, { text: "lazer" });
  const ids = rowIds(out[0]);
  assert.equal(ids.length, 10);
  assert.ok(ids.includes("rg:more"));
  out = env.run(A, { replyId: "rg:more" });
  assert.equal(rowIds(out[0]).filter((x) => /^rg:\d+$/.test(x)).length, 3);
});

test("seans paketi: Geldi'de bir seans düşer, Gelmedi'de geri alınır; bot yalnızca sorana kalan seansı söyler", () => {
  const env = setup();
  const laser = env.svc("Lazer epilasyon");
  const pid = g.sellPackage(env.db, env.id, { customerKey: A, customerName: "Ayla", serviceId: laser.id, total: 8, interval_weeks: 6, price_text: "6.000 TL", note: null }, NOW - 30 * DAY);
  const start = NOW - 20 * DAY;
  const apptId = db_.bookAppointment(env.db, { businessId: env.id, serviceId: laser.id, phone: A, name: "Ayla", startMs: start, endMs: start + 30 * 60000, nowMs: start - DAY });
  assert.ok(katilim.mark(env.db, env.id, apptId, "geldi", NOW));
  let p = g.listPackages(env.db, env.id, { customerKey: A })[0];
  assert.equal(p.id, pid);
  assert.equal(g.remainingText(p), "8 seanstan 7 kaldı");
  katilim.mark(env.db, env.id, apptId, "gelmedi", NOW);
  assert.equal(g.listPackages(env.db, env.id, { customerKey: A })[0].remaining, 8);
  katilim.mark(env.db, env.id, apptId, "geldi", NOW);
  katilim.mark(env.db, env.id, apptId, "geldi", NOW); // ikinci kez düşmez
  assert.equal(g.listPackages(env.db, env.id, { customerKey: A })[0].remaining, 7);

  let out = env.run(A, { text: "kaç seansım kaldı" });
  assert.match(String(out[0].body || out[0]), /8 seanstan 7 kaldı/);
  out = env.run(B, { text: "kaç seansım kaldı?" });
  assert.match(String(out[0].body || out[0]), /seans paketi göremedim/);
  assert.doesNotMatch(String(out[0].body || out[0]), /7 kaldı/);
});

test("seansı gelen paket: pencere içindeyse bir kez mesaj; dışındaysa şablon yoksa gönderilmez, panel listesinde kalır", async () => {
  const env = setup();
  const laser = env.svc("Lazer epilasyon");
  g.sellPackage(env.db, env.id, { customerKey: A, serviceId: laser.id, total: 6, interval_weeks: 4 }, NOW - 60 * DAY);
  const start = NOW - 28 * DAY - 2 * H;
  const apptId = db_.bookAppointment(env.db, { businessId: env.id, serviceId: laser.id, phone: A, name: "Ayla", startMs: start, endMs: start + 30 * 60000, nowMs: start - DAY });
  katilim.mark(env.db, env.id, apptId, "geldi", NOW);
  assert.equal(g.packagesDue(env.db, env.id, NOW).length, 1);
  const sent = [];
  const send = { text: async (p, to, body) => (sent.push({ to, body }), true), template: async (p, to, name, lang, params) => (sent.push({ to, name, params }), true) };
  // Pencere dışı, şablon yok: gönderilmez
  assert.equal(await g.runPackageDue(env.db, NOW, send, { template: "" }), 0);
  assert.equal(sent.length, 0);
  assert.equal(g.packagesDue(env.db, env.id, NOW).length, 1);
  // Pencere içi: bir kez
  reminders.touchInbound(env.db, env.id, A, NOW - H);
  assert.equal(await g.runPackageDue(env.db, NOW, send, { template: "" }), 1);
  assert.equal(sent.length, 1);
  assert.match(String(sent[0].body), /5 seans kaldı/);
  assert.equal(await g.runPackageDue(env.db, NOW + H, send, { template: "" }), 0);
  // Gelecekte aynı hizmet için randevusu olan listeye girmez
  const env2 = setup("guzellik", "333333");
  const l2 = env2.svc("Lazer epilasyon");
  g.sellPackage(env2.db, env2.id, { customerKey: B, serviceId: l2.id, total: 6, interval_weeks: 4 }, NOW - 60 * DAY);
  const id2 = db_.bookAppointment(env2.db, { businessId: env2.id, serviceId: l2.id, phone: B, name: "B", startMs: start, endMs: start + 30 * 60000, nowMs: start - DAY });
  katilim.mark(env2.db, env2.id, id2, "geldi", NOW);
  db_.bookAppointment(env2.db, { businessId: env2.id, serviceId: l2.id, phone: B, name: "B", startMs: NOW + 3 * DAY, endMs: NOW + 3 * DAY + 30 * 60000, nowMs: NOW });
  assert.equal(g.packagesDue(env2.db, env2.id, NOW).length, 0);
});

test("randevu öncesi bilgi hatırlatmayla, sonrası bilgi bitişten 2 saat sonra yalnızca pencere içinde ve bir kez gider", async () => {
  const env = setup();
  const laser = env.svc("Lazer epilasyon");
  const s = at("10:00", 21);
  const id = db_.bookAppointment(env.db, { businessId: env.id, serviceId: laser.id, phone: A, name: "Ayla", startMs: s, endMs: s + 30 * 60000, nowMs: s - 2 * DAY });
  const appt = env.db.prepare("SELECT * FROM appointments WHERE id = ?").get(id);
  const msg = reminders.reminderMessage({ ...appt, business_name: "Örnek", service_name: "Lazer epilasyon" }, s - 3 * H, g.beforeInfoFor(env.db, appt));
  assert.match(msg.body, /ağda ve cımbız kullanmayın/);
  // Kuaförde hatırlatma eskisi gibi
  const k = setup("kuafor", "444444");
  const ks = k.db.prepare("SELECT * FROM services WHERE business_id = ?").get(k.id);
  assert.equal(g.beforeInfoFor(k.db, { service_id: ks.id, business_id: k.id }), null);

  const sent = [];
  const send = { text: async (p, to, body) => (sent.push(body), true) };
  const after = s + 30 * 60000 + 2 * H;
  assert.equal(g.afterCareDue(env.db, after - 60000).length, 0, "2 saat dolmadan gitmez");
  reminders.touchInbound(env.db, env.id, A, s - H);
  await g.runAfterCare(env.db, after, send);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /SPF 30\+/);
  await g.runAfterCare(env.db, after + H, send);
  assert.equal(sent.length, 1, "bir kez");
  // Pencere dışındaki müşteriye gönderilmez
  const id2 = db_.bookAppointment(env.db, { businessId: env.id, serviceId: laser.id, phone: B, name: "B", startMs: s + H, endMs: s + H + 30 * 60000, nowMs: s - 2 * DAY });
  await g.runAfterCare(env.db, after + H + 1, send);
  assert.equal(sent.length, 1);
  assert.ok(env.db.prepare("SELECT after_info_sent_ms FROM appointments WHERE id = ?").get(id2).after_info_sent_ms != null);
});

test("cihaz atış kaydı: aylık toplam, bakım uyarısı, bakım yapıldı; başka işletmenin randevusuna yazılamaz", () => {
  const env = setup();
  const laser = env.svc("Lazer epilasyon");
  const b = env.business();
  const plan = g.regionPlan(env.db, b, laser, [env.region("Kol").id]);
  const r = booking.tryBook(env.db, { business: b, service: g.regionService(laser, plan), startMs: at("10:00"), nowMs: NOW, phone: A, regionPlan: plan });
  const appt = env.db.prepare("SELECT * FROM appointments WHERE id = ?").get(r.id);
  const dev = g.listResources(env.db, env.id)[0];
  g.setMaintenance(env.db, env.id, dev.id, 1000);
  assert.ok(g.logSession(env.db, env.id, appt, dev.id, { shots: 1200, region: "Kol", note: "12 J" }, NOW));
  let st = g.deviceStats(env.db, env.id, g.getResource(env.db, env.id, dev.id), at("12:00"));
  assert.equal(st.month, 1200);
  assert.ok(st.maintDue);
  g.markMaintained(env.db, env.id, dev.id);
  st = g.deviceStats(env.db, env.id, g.getResource(env.db, env.id, dev.id), at("12:00"));
  assert.equal(st.since, 0);
  assert.ok(!st.maintDue);
  const hist = g.sessionsForCustomer(env.db, env.id, A);
  assert.equal(hist.length, 1);
  assert.deepEqual(Object.keys(hist[0]).filter((k) => /saglik|health|hamile|ilac/.test(k)), []);
  // Başka işletme
  const other = setup("guzellik", "555555");
  assert.equal(g.logSession(other.db, other.id, appt, dev.id, { shots: 5 }, NOW), false);
});

test("sadece kadın müşteri: bot randevu başında ve 'erkek' sorusunda nazikçe belirtir; kapalıyken belirtmez", () => {
  const env = setup();
  let out = env.run(A, { text: "randevu almak istiyorum" });
  assert.doesNotMatch(out[0].body, /yalnızca kadın/);
  g.saveSettings(env.db, env.id, { on: true, womenOnly: true });
  out = env.run(B, { text: "randevu almak istiyorum" });
  assert.match(out[0].body, /yalnızca kadın müşterilerimize/);
  out = env.run("905551110003", { text: "erkekler de gelebilir mi" });
  assert.match(String(out[0].body || out[0]), /yalnızca kadın müşterilerimize/);
});

test("uzman cinsiyeti tercihi: açık ve iki cinsiyet de varsa sorulur; seçilen cinsiyetten uzmana verilir", () => {
  const env = setup();
  addStaff(env, "Ayşe", "kadin");
  const mehmet = addStaff(env, "Mehmet", "erkek");
  let out = env.run(A, { text: "cilt bakımı randevu" });
  assert.doesNotMatch(JSON.stringify(out), /erkek uzman/i, "ayar kapalıyken sorulmaz");
  g.saveSettings(env.db, env.id, { on: true, genderPref: true });
  out = env.run(B, { text: "cilt bakımı randevu" });
  assert.deepEqual(rowIds(out[0]), ["gnd:kadin", "gnd:erkek", "gnd:any"]);
  out = env.run(B, { replyId: "gnd:erkek" });
  assert.match(out[0].body, /hangi gün/i);
  out = env.run(B, { text: "yarın 15:00" });
  assert.match(out[0].body, /Mehmet/);
  const yes = rowIds(out[0]).find((x) => x.startsWith("cf:yes:"));
  env.run(B, { replyId: yes });
  assert.equal(env.db.prepare("SELECT staff_id FROM appointments WHERE customer_phone = ?").get(B).staff_id, mehmet);
});

test("KVKK: varsayılan metinler sağlık sorusu sormaz; müşterinin yazdığı sağlık bilgisi saklanmaz", () => {
  const env = setup();
  const texts = [g.LASER_BEFORE, g.LASER_AFTER, g.WOMEN_ONLY_TEXT, g.HEALTH_REPLY, g.MEDICAL_NOTE, ...g.LASER_REGIONS.map(([n]) => n)];
  for (const t of texts) assert.ok(!g.HEALTH_RX.test(nlu.key(t)), `sağlık ifadesi: ${t}`);
  // Botun lazer randevusundaki tüm soruları
  const out = [...env.run(A, { text: "lazer" }), ...env.run(A, { replyId: `rg:${env.region("Kol").id}` }), ...env.run(A, { replyId: "rg:done" })];
  for (const m of out) assert.ok(!g.HEALTH_RX.test(nlu.key(JSON.stringify(m))), "akışta sağlık sorusu yok");
  // Müşteri yazarsa: kibar cevap, soru listesine / nota yazılmaz
  const r = env.run(B, { text: "Hamileyim, ilaç kullanıyorum, lazer olur mu?" });
  assert.match(String(r[0].body || r[0]), /yüz yüze/);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM sss_sorular").get().n, 0);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM customer_cards").get().n, 0);
});

test("işletmeler arası ayrım: başka işletmenin cihazı hizmete bağlanamaz, paketi ve seansı görünmez", () => {
  const a = setup("guzellik", "666666");
  const b = setup("guzellik", "777777");
  const resA = g.listResources(a.db, a.id)[0];
  // Aynı veritabanında iki işletme
  const id2 = yonetim.createBusiness(a.db, { name: "Diğer", sector: "guzellik", phoneNumberId: "888888", status: "aktif", nowMs: NOW });
  const svc2 = a.db.prepare("SELECT * FROM services WHERE business_id = ? AND name = 'Cilt bakımı'").get(id2);
  g.setServiceResources(a.db, id2, svc2.id, [resA.id]);
  assert.deepEqual(g.serviceResourceIds(a.db, id2, svc2.id), []);
  g.sellPackage(a.db, a.id, { customerKey: A, serviceId: a.svc("Lazer epilasyon").id, total: 4, interval_weeks: 6 }, NOW);
  assert.equal(g.listPackages(a.db, id2, { customerKey: A }).length, 0);
  assert.match(g.sessionsAnswer(a.db, { id: id2 }, A), /göremedim/);
  assert.equal(g.getResource(a.db, id2, resA.id), null);
  assert.ok(b);
});
