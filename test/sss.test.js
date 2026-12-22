// Akıllı cevaplar: yalnızca işletmenin bilgilerinden, uydurmadan
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const sss = require("../src/sss");
const nlu = require("../src/nlu");
const staffMod = require("../src/staff");
const { handleMessage } = require("../src/flow");
const { localToMs } = require("../src/time");

// Pazartesi 21 Aralık 2026, 10:00
const NOW = localToMs(2026, 12, 21, "10:00");
const BIZ = { name: "Örnek Kuaför", hours: { 0: [], 1: [["09:00", "19:00"]], 2: [["09:00", "19:00"]], 3: [["09:00", "19:00"]], 4: [["09:00", "19:00"]], 5: [["09:00", "19:00"]], 6: [["09:00", "18:00"]] } };
const SERVICES = [
  { id: 1, name: "Saç kesimi", duration_min: 30, price_text: "400 TL" },
  { id: 2, name: "Boya", duration_min: 90, price_text: "1.500 TL" },
  { id: 3, name: "Sakal", duration_min: 20, price_text: "" },
];
const FULL = {
  ...sss.emptyExtra(),
  otopark: "Binanın arkasında ücretsiz otopark var.",
  engelli: "Giriş katındayız, rampa var.",
  cocuk: "Çocuk tıraşı yapıyoruz.",
  randevusuz: "Boşluk varsa randevusuz da alıyoruz.",
  iptal: "2 saat öncesine kadar ücretsiz iptal.",
  kampanya: "Salı günleri öğrencilere %10 indirim.",
  odeme: { nakit: true, kart: true, iban: false },
  sss: [{ q: "Wifi var mı?", a: "Evet, şifresi kasada yazıyor." }],
};
const ask = (text, extra = FULL, staff = []) => sss.answer(nlu.key(text), { business: BIZ, services: SERVICES, staff, extra, nowMs: NOW });

test("gün bazında açık mı: cumartesi, pazar, yarın", () => {
  assert.match(ask("Cumartesi açık mısınız?").answers[0], /09:00–18:00/);
  assert.match(ask("pazar acikmisiniz").answers[0], /kapalı|çalışmıyoruz/);
  assert.match(ask("yarın kaçta açılıyorsunuz").answers[0], /09:00–19:00/);
});

test("hizmet fiyatı ve süresi; fiyat girilmemişse uydurmaz", () => {
  assert.match(ask("boya ne kadar").answers[0], /1\.500 TL/);
  assert.match(ask("boya ne kadar sürer").answers[0], /90/);
  assert.match(ask("saç kesimi kaç para").answers[0], /400 TL/);
  const r = ask("sakal kaç para");
  assert.equal(r.answers.length, 0);
  assert.deepEqual(r.missing, ["price"]);
});

test("Türkçe katlama ve yazım hatası", () => {
  assert.match(ask("OTOPARK VAR MI").answers[0], /otopark/);
  assert.match(ask("otoprak var mı").answers[0], /otopark/);
  assert.match(ask("kredi kartı geçiyor mu").answers[0], /kart/);
  assert.match(ask("engeli girişi var mı").answers[0], /rampa/);
});

test("birleşik soru iki cevap birleştirir", () => {
  const r = ask("Cumartesi açık mısınız ve boya ne kadar?");
  assert.equal(r.answers.length, 2);
  assert.match(r.answers.join(" "), /09:00–18:00/);
  assert.match(r.answers.join(" "), /1\.500 TL/);
});

test("diğer konular ve işletmenin kendi soruları", () => {
  assert.match(ask("çocuk kabul ediyor musunuz").answers[0], /Çocuk/);
  assert.match(ask("randevusuz gelebilir miyim").answers[0], /randevusuz/);
  assert.match(ask("iptal ücreti var mı").answers[0], /2 saat/);
  assert.match(ask("indirim var mı").answers[0], /%10/);
  assert.match(ask("wifi var mi").answers[0], /şifresi/);
});

test("bilgi girilmemişse cevap yok, eksik konu bildirilir", () => {
  const r = ask("otopark var mı", sss.emptyExtra());
  assert.equal(r.answers.length, 0);
  assert.deepEqual(r.missing, ["parking"]);
  assert.deepEqual(ask("kartla ödeme olur mu", sss.emptyExtra()).missing, ["payment"]);
});

test("personel sorusu", () => {
  const r = ask("hangi ustalar var", FULL, [{ id: 1, name: "Ahmet", description: "erkek kesim" }, { id: 2, name: "Elif" }]);
  assert.match(r.answers[0], /Ahmet \(erkek kesim\), Elif/);
});

test("soru gibi mi", () => {
  assert.equal(sss.isQuestion("evcil hayvan getirebilir miyim"), true);
  assert.equal(sss.isQuestion("nerede park ederim?"), true);
  assert.equal(sss.isQuestion("tamam"), false);
  assert.equal(sss.isQuestion("ali veli"), false);
});

test("panel formu doğrulama", () => {
  const ok = sss.validateExtra({ otopark: " Var ", odeme_kart: "1", sss_q_0: "Wifi?", sss_a_0: "Var" });
  assert.equal(ok.error, undefined);
  assert.equal(ok.extra.otopark, "Var");
  assert.equal(ok.extra.odeme.kart, true);
  assert.equal(ok.extra.sss.length, 1);
  assert.match(sss.validateExtra({ sss_q_1: "Soru" }).error, /hem soruyu hem cevabı/);
  assert.match(sss.validateExtra({ otopark: "x".repeat(300) }).error, /en fazla/);
});

// ---- Bot akışı
const PNID = "123456";
const PHONE = "905551112233";
function setup() {
  const db = db_.openDb(":memory:");
  require("../src/bizinfo").migrate(db);
  db_.seedDemoBusiness(db, PNID);
  db_.seedDemoBusiness(db, "999", "Başka Kuaför");
  const business = () => ({ ...db_.getBusinessByPhoneNumberId(db, PNID), ...require("../src/bizinfo").getInfo(db, db_.getBusinessByPhoneNumberId(db, PNID).id) });
  const say = (text, o = {}) => handleMessage(db, { business: business(), phone: PHONE, name: "Ali", nowMs: NOW, text, replyId: o.replyId });
  return { db, business, say, bid: business().id };
}

test("bot: otopark sorusuna işletmenin bilgisiyle cevap, randevu düğmeleri ile", () => {
  const { db, bid, say } = setup();
  sss.saveExtra(db, bid, FULL);
  const out = say("otopark var mı?");
  assert.match(String(out[0]), /ücretsiz otopark/);
  assert.equal(out[0].kind, "buttons");
});

test("bot: bilgi yoksa uydurmaz, soru panel listesine yazılır; başka işletmeye karışmaz", () => {
  const { db, bid, say } = setup();
  const out = say("evcil hayvan getirebilir miyim?");
  assert.match(String(out[0]), /Bu konuda bilgim yok, işletmeye iletiyorum/);
  const qs = sss.listQuestions(db, bid);
  assert.equal(qs.length, 1);
  assert.match(qs[0].question, /evcil hayvan/);
  const other = db_.getBusinessByPhoneNumberId(db, "999").id;
  assert.equal(sss.listQuestions(db, other).length, 0);
  // boş alan sorusu da kaydedilir
  say("otopark var mı");
  assert.equal(sss.listQuestions(db, bid).length, 2);
});

test("bot: en fazla 50 soru saklanır", () => {
  const { db, bid } = setup();
  for (let i = 0; i < 55; i++) sss.recordQuestion(db, bid, `soru ${i} var mı`, NOW + i);
  const qs = sss.listQuestions(db, bid);
  assert.equal(qs.length, 50);
  assert.match(qs[0].question, /soru 54/);
});

test("bot: randevu alırken akış önceliklidir; cevap verilince kaldığı yer korunur", () => {
  const { db, bid, say } = setup();
  sss.saveExtra(db, bid, FULL);
  say("randevu almak istiyorum");
  const svc = say("1"); // hizmet seçildi
  assert.ok(svc.length);
  const st = db.prepare("SELECT state FROM sessions WHERE business_id = ?").get(bid).state;
  const a = say("otopark var mı");
  assert.match(String(a[0]), /ücretsiz otopark/);
  assert.match(String(a[0]), /Kaldığımız yerden/);
  assert.equal(db.prepare("SELECT state FROM sessions WHERE business_id = ?").get(bid).state, st);
});

test("bot: genel fiyat sorusu eskisi gibi tüm listeyi verir", () => {
  const { say } = setup();
  assert.match(String(say("fiyatlar ne kadar")[0]), /Hizmetlerimiz ve fiyatlarımız/);
});

test("bot: işletmenin kendi soru-cevabı", () => {
  const { db, bid, say } = setup();
  sss.saveExtra(db, bid, FULL);
  assert.match(String(say("wifi var mı")[0]), /şifresi kasada/);
});

test("cevaplanamayan soru sahibe yalnızca 24 saat penceresindeyse, maskeli numarayla gider", async () => {
  const notify = require("../src/notify");
  const { db, bid, say } = setup();
  const sent = [];
  const logs = [];
  notify.configure({ log: (...a) => logs.push(a.join(" ")), sender: { text: async (p, to, body) => (sent.push(body), true), template: async () => true } });
  try {
    notify.migrate(db);
    notify.saveSettings(db, bid, { notify_phone: "905550009999", notify_new: 1 }, NOW);
    say("evcil hayvan getirebilir miyim?");
    await notify.flush();
    assert.equal(sent.length, 0, "sahip son 24 saatte yazmadı: gönderilmez, panelde bekler");
    db.prepare("INSERT OR REPLACE INTO last_inbound (business_id, customer_phone, last_ms) VALUES (?, ?, ?)").run(bid, "905550009999", NOW - 3600000);
    say("kahve ikram ediyor musunuz?");
    await notify.flush();
    assert.equal(sent.length, 1);
    assert.match(sent[0], /kahve ikram/);
    assert.ok(!sent[0].includes(PHONE), "müşteri numarası açık yazılmaz");
    assert.ok(!logs.join("\n").includes("kahve"), "soru metni kayda yazılmaz");
  } finally {
    notify.reset();
  }
});
