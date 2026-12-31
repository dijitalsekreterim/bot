// Müşterilerin sık yazdığı ama botun yanlış anladığı mesajlar: erteleme, gecikme, yetkiliye ulaşma, göreli saat, KVKK.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const flows = require("../src/flows");
const yon = require("../src/yonetim");
const nlu = require("../src/nlu");
const sss = require("../src/sss");
const notify = require("../src/notify");
const { handleMessage } = require("../src/flow");
const { localToMs, fmtDateShort, fmtTime } = require("../src/time");

const NOW = localToMs(2026, 12, 28, "10:07"); // Pazartesi
const PHONE = "905550000001";
const say = (r) => r.map((x) => (typeof x === "string" ? x : x.text || x.body || JSON.stringify(x))).join("\n");

function env() {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  yon.migrate(db);
  flows.migrate(db);
  notify.migrate(db);
  const id = db_.seedDemoBusiness(db, "1", "Kuaför A");
  let t = NOW;
  const send = (text, replyId = null) => handleMessage(db, { business: db_.getBusinessByPhoneNumberId(db, "1"), phone: PHONE, name: "Ali", text, replyId, nowMs: (t += 1000) });
  const talk = (...m) => m.map((x) => say(send(x))).pop();
  const appts = () => db_.getUpcomingForCustomer(db, id, PHONE, NOW).map((a) => `${fmtDateShort(a.start_ms)} ${fmtTime(a.start_ms)}`);
  return { db, id, send, talk, appts };
}

test("'randevumu yarın 16ya al': tek onayla değişir, eski randevu iptal olur", () => {
  const { talk, appts } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("randevumu yarın 16 ya al"), /16:00/);
  assert.deepEqual(appts(), ["29 Ara Sal 15:00"]); // onaydan önce bir şey değişmez
  assert.match(talk("evet"), /ertelendi|değiştirildi/);
  assert.deepEqual(appts(), ["29 Ara Sal 16:00"]);
});

test("'randevumu değiştirmek istiyorum' sonra 'çarşamba 14:00' yazınca aynı randevu taşınır", () => {
  const { talk, appts } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("randevumu değiştirmek istiyorum"), /Hangi saate/);
  assert.match(talk("çarşamba 14:00"), /30 Aralık.*14:00/s);
  talk("evet");
  assert.deepEqual(appts(), ["30 Ara Çar 14:00"]);
});

test("ertelemede yalnızca gün yazılırsa o günün saatleri gelir; 'başka gün seç' eskiyi ortada bırakmaz", () => {
  const { talk, appts, db } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("randevumu çarşambaya alabilir miyiz"), /30 Aralık/);
  talk("1");
  assert.equal(appts().length, 1);
  assert.match(appts()[0], /30 Ara/);
  talk("randevumu ertelemek istiyorum");
  const id = db_.getUpcomingForCustomer(db, 1, PHONE, NOW)[0].id;
  assert.match(say(handleMessage(db, { business: db_.getBusinessByPhoneNumberId(db, "1"), phone: PHONE, name: "Ali", text: "", replyId: `rs:${id}:x`, nowMs: NOW + 60000 })), /Hangi gün/);
});

test("birden fazla randevuda hangisinin değişeceği sorulur ve istenen saat unutulmaz", () => {
  const { talk, appts } = env();
  talk("yarın 15:00 saç kesimi", "evet", "çarşamba 11:00 boya", "evet");
  assert.match(talk("randevumu perşembe 16:00 ya al"), /Hangi randevu/);
  assert.match(talk("1"), /31 Aralık.*16:00/s);
  talk("evet");
  assert.deepEqual(appts(), ["30 Ara Çar 11:00", "31 Ara Per 16:00"]);
});

test("ertelemeden vazgeçilirse randevu durur; randevusu olmayana söylenir", () => {
  const { talk, appts } = env();
  assert.match(talk("randevumu ertelemek istiyorum"), /yaklaşan randevunuz yok/i);
  talk("yarın 15:00 saç kesimi", "evet", "randevumu yarın 16:00 ya al");
  assert.match(talk("hayır"), /duruyor/);
  assert.deepEqual(appts(), ["29 Ara Sal 15:00"]);
});

test("'lastik değiştirmek istiyorum' hizmet isteğidir, erteleme değil", () => {
  const { db, id, talk } = env();
  db.prepare("INSERT INTO services (business_id, name, duration_min, sort) VALUES (?, 'Lastik değişimi', 30, 9)").run(id);
  assert.match(talk("lastik değiştirmek istiyorum"), /Lastik değişimi için hangi gün/);
});

test("gecikme haberi işletmeye iletilir, randevu bozulmaz", async () => {
  const { db, id, talk, appts } = env();
  notify.saveSettings(db, id, { notify_phone: "905550000099", notify_new: 1 }, NOW);
  reminders.touchInbound(db, id, "905550000099", NOW);
  const sent = [];
  notify.configure({ sender: { text: async (...a) => (sent.push(a[2]), true), template: async () => true }, now: () => NOW });
  talk("bugün 15:00 saç kesimi", "evet");
  assert.match(talk("10 dk gecikeceğim"), /işletmeye iletiyorum/);
  await notify.flush();
  notify.reset();
  const m = sent.find((x) => /gecik/i.test(x));
  assert.ok(m && /15:00/.test(m) && /10 dk/.test(m));
  assert.equal(appts().length, 1);
  assert.equal(sss.listQuestions(db, id).length, 1); // sahip pencere dışındaysa panelde görür
});

test("yetkili / geri arama isteği: telefon verilir ve işletmeye iletilir", () => {
  const { db, id, talk } = env();
  db.prepare("UPDATE businesses SET phone_display = '0274 000 00 00' WHERE id = ?").run(id);
  for (const m of ["yetkili biriyle konuşabilir miyim", "insanla görüşmek istiyorum", "beni arar mısınız", "şikayetim var"]) {
    const r = talk(m);
    assert.match(r, /0274 000 00 00/, m);
    assert.match(r, /iletiyorum/, m);
  }
});

test("KVKK ve mesaj istememe talebi iptal akışına girmez, işletmeye iletilir", () => {
  const { db, id, talk } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  for (const m of ["verilerimi silin", "kvkk", "bana mesaj atmayın"]) assert.match(talk(m), /talebinizi işletmeye iletiyorum/, m);
  assert.equal(sss.listQuestions(db, id).length, 3);
});

test("'2 saat sonra', 'yarım saate', 'en erken ne zaman' anlaşılır", () => {
  assert.match(env().talk("2 saat sonra saç kesimi"), /28 Aralık.*12:30/s);
  assert.match(env().talk("en erken ne zaman saç kesimi"), /Randevu özeti[^]*28 Aralık/);
  assert.match(env().talk("en yakın boş saat", "saç kesimi"), /Randevu özeti[^]*28 Aralık/);
  assert.match(env().talk("2 saat sonra gelebilir miyim", "saç kesimi"), /28 Aralık.*12:30/s);
});

test("'18 30 olsun' saat olarak okunur; '15 30 dk' okunmaz", () => {
  assert.deepEqual(nlu.parseTime(nlu.key("18 30 olsun")), { h: 18, m: 30 });
  assert.equal(nlu.parseTime(nlu.key("15 30 dk")), null);
});

test("'kaça kadar açıksınız' fiyat listesi getirmez; tek hizmet fiyatı sorulunca tüm liste gelmez", () => {
  const { talk } = env();
  const a = talk("kaça kadar açıksınız");
  assert.match(a, /Çalışma saat/);
  assert.doesNotMatch(a, /TL/);
  const b = talk("boya ne kadar");
  assert.match(b, /1\.200 TL/);
  assert.doesNotMatch(b, /450 TL/);
  assert.match(talk("saç kesimi kaça"), /300 TL/);
});

test("gün ve saat söylenip hizmet söylenmediyse not alındığı belirtilir", () => {
  const { talk } = env();
  assert.match(talk("yarın 17:00 de gelsem olur mu"), /29 Aralık Salı 17:00[^]*Hangi hizmet/);
});

test("onay ekranında 👍 evet sayılır; menüde 'anlayamadım' denmez", () => {
  const { talk, appts } = env();
  assert.doesNotMatch(talk("👍"), /anlayamadım/i);
  assert.match(talk("yarın 15:00 saç kesimi", "👍"), /oluşturuldu/);
  assert.equal(appts().length, 1);
});

test("iptal onayı beklenirken 'ertele' ya da yeni gün yazılırsa randevu iptal edilmez, ertelenir", () => {
  const { talk, appts } = env();
  talk("yarın 15:00 saç kesimi", "evet", "iptal", "1");
  assert.match(talk("ertele"), /Hangi saate/);
  talk("perşembe 11:00");
  assert.match(talk("evet"), /ertelendi/);
  assert.deepEqual(appts(), ["31 Ara Per 11:00"]);
});

test("'iptal etmeyin' iptal akışını başlatmaz", () => {
  const { talk, appts } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("randevumu iptal etmeyin"), /duruyor/);
  assert.equal(appts().length, 1);
});

test("'yarın gelemiyorum cuma olur mu' erteleme olarak anlaşılır; yalnız 'yarın gelemiyorum' iptal sorar", () => {
  const { talk } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("yarın gelemiyorum cuma olur mu"), /1 Ocak Cuma için boş saatler/);
  talk("vazgeç");
  assert.match(talk("yarın gelemiyorum"), /iptal/);
});

test("'randevumu 1 saat sonraya alalım' randevu saatine göre hesaplanır", () => {
  const { talk } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("randevumu 1 saat sonraya alalım"), /Yeni: 29 Aralık Salı 16:00/);
  talk("vazgeç");
  assert.match(talk("randevumu yarım saat öne alabilir miyiz"), /Yeni: 29 Aralık Salı 14:30/);
});

test("yarınki randevu için gecikme haberinde de randevu bulunur; 'gecikirsem iptal olur mu' iptal başlatmaz", () => {
  const { talk } = env();
  talk("yarın 15:00 saç kesimi", "evet");
  assert.match(talk("yarın biraz geç geleceğim"), /Haber verdiğiniz için/);
  assert.doesNotMatch(talk("gecikirsem iptal olur mu"), /Hangi randevuyu/);
});
