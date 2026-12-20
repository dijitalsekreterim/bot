const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const nlu = require("../src/nlu");
const bizinfo = require("../src/bizinfo");
const { handleMessage } = require("../src/flow");
const { localToMs, startOfLocalDay, fmtDate, fmtTime, DAY_MS } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul (flow testleriyle aynı)
const NOW = localToMs(2026, 12, 21, "08:00");
const TODAY = startOfLocalDay(NOW);
const day = (d, mo = 12, y = 2026) => localToMs(y, mo, d, "00:00");

function setup(info) {
  const db = db_.openDb(":memory:");
  bizinfo.migrate(db);
  bizinfo.migrate(db); // iki kez çalışması sorun değil
  const id = db_.seedDemoBusiness(db, "123456");
  if (info) bizinfo.saveInfo(db, id, info);
  const business = db_.getBusinessByPhoneNumberId(db, "123456");
  const say = (text, phone = "905551112233", nowMs = NOW) => handleMessage(db, { business, phone, name: "Ali", text, nowMs }).join("\n---\n");
  return { db, business, say };
}
const upcoming = (env, phone = "905551112233") => db_.getUpcomingForCustomer(env.db, env.business.id, phone, NOW);

test("normalleştirme ve katlama", () => {
  const cases = [
    ["İPTAL", "iptal"],
    ["IŞIK", "ışık"],
    ["  Selam!!!  👋 ", "selam"],
    ["Saat 15:00'te?", "saat 15:00te"],
    ["25.12", "25.12"],
    ["25 / 12", "25/12"],
    ["Saç   kesimi...", "saç kesimi"],
  ];
  for (const [inp, out] of cases) assert.equal(nlu.normalize(inp), out, inp);
  assert.equal(nlu.key("Çarşamba ÖĞLEDEN sonra İyi Günler"), "carsamba ogleden sonra iyi gunler");
  assert.equal(nlu.key("Selaaaam"), "selam");
});

test("yazım hatası mesafesi", () => {
  assert.equal(nlu.editDistance("boyq", "boya"), 1);
  assert.equal(nlu.editDistance("ipatl", "iptal"), 1); // yer değiştirme
  assert.ok(nlu.fuzzyEq("boyq", "boya"));
  assert.ok(nlu.fuzzyEq("kesmi", "kesimi"));
  assert.ok(!nlu.fuzzyEq("koya", "boya"));
});

test("niyetler", () => {
  const cases = [
    ["Selam", "greet"], ["Naber", "greet"], ["merhabalar", "greet"], ["slm", "greet"],
    ["Randevu almak istiyorum", "book"], ["randevu", "book"], ["yarın boş yer var mı", "book"],
    ["Randevularım", "mine"], ["randevum var mı", "mine"],
    ["Randevu iptal", "cancel"], ["gelemeyeceğim", "cancel"], ["ipatl", "cancel"],
    ["menü", "menuExact"], ["0", "menuExact"], ["başa dön", "menuExact"], ["yardım", "menu"],
    ["teşekkürler", "thanks"], ["sağol", "thanks"],
  ];
  for (const [t, kind] of cases) assert.ok(nlu.intents(nlu.key(t))[kind], `${t} -> ${kind}`);
  assert.deepEqual(nlu.intents(nlu.key("fiyatlar ne kadar")).faq, ["price"]);
  assert.deepEqual(nlu.intents(nlu.key("adresiniz nerede")).faq, ["address"]);
  assert.deepEqual(nlu.intents(nlu.key("kaçta açılıyorsunuz")).faq, ["hours"]);
  assert.deepEqual(nlu.intents(nlu.key("telefon numaranız")).faq, ["phone"]);
  assert.deepEqual(nlu.intents(nlu.key("sizin hakkınızda bilgi")).faq, ["about"]);
  assert.ok(!nlu.intents(nlu.key("Saç kesimi")).cancel);
});

test("evet / hayır", () => {
  const cases = [
    ["Evet", "yes"], ["tamam", "yes"], ["onaylıyorum", "yes"], ["hayır", "no"], ["istemiyorum", "no"],
    ["iptal et onaylama", "mixed", true], ["iptal et", "yes", true], ["iptal etme", "no", true],
    ["Emin misin", null],
  ];
  for (const [t, exp, cc] of cases) assert.equal(nlu.yesNo(nlu.key(t), { cancelContext: !!cc }), exp, t);
});

test("hizmet eşleştirme: yazım hatası, ek, belirsizlik", () => {
  const services = [{ id: 1, name: "Saç kesimi" }, { id: 2, name: "Saç + sakal" }, { id: 3, name: "Boya" }];
  const m = (t) => nlu.matchServices(nlu.key(t), services);
  assert.equal(m("Saç kesimi").service.id, 1);
  assert.equal(m("Boyq").service.id, 3);
  assert.equal(m("boyası").service.id, 3);
  assert.equal(m("sakal").service.id, 2);
  assert.equal(m("sac kesim yarin").service.id, 1);
  assert.deepEqual(m("saç").candidates.map((s) => s.id), [1, 2]);
  assert.deepEqual(m("merhaba"), {});
});

test("gün ayrıştırma", () => {
  const P = (t, o) => { const r = nlu.parseDay(nlu.key(t), NOW, o); return r && r.dayStart; };
  const cases = [
    ["bugün", TODAY], ["yarın", TODAY + DAY_MS], ["yarına", TODAY + DAY_MS], ["öbür gün", TODAY + 2 * DAY_MS],
    ["cuma", day(25)], ["cmt", day(26)], ["pazartesi", TODAY], ["salı", day(22)], ["haftaya salı", day(29)],
    ["25 aralık", day(25)], ["25.12", day(25)], ["25/12", day(25)], ["3 ocak", day(3, 1, 2027)],
    ["ayın 25i", day(25)], ["saç kesimi", null],
  ];
  for (const [t, exp] of cases) assert.equal(P(t), exp, t);
  assert.equal(P("25"), null); // tek sayı yalnızca gün sorulurken gün sayılır
  assert.equal(P("25", { bareNumber: true }), day(25));
  assert.equal(P("pazartesi", { isBookable: () => false }), day(28)); // bugün dolmuşsa gelecek hafta
});

test("saat ayrıştırma", () => {
  const T = (t, o) => { const r = nlu.parseTime(nlu.key(t), o); return r ? (r.h != null ? `${r.h}:${String(r.m).padStart(2, "0")}` : r.period) : null; };
  const cases = [
    ["15:00", "15:00"], ["15.00", "15:00"], ["saat 15", "15:00"], ["saat 3", "15:00"], ["3 gibi", "15:00"],
    ["öğleden sonra 3", "15:00"], ["sabah 10", "10:00"], ["akşam 6", "18:00"], ["10 buçuk", "10:30"], ["3te", "15:00"],
    ["sabah", "sabah"], ["öğleden sonra", "ogleden_sonra"], ["merhaba", null],
  ];
  for (const [t, exp] of cases) assert.equal(T(t), exp, t);
  assert.equal(T("15"), null);
  assert.equal(T("15", { bareNumber: true }), "15:00");
});

test("çalışma saatleri okunur metin", () => {
  const t = nlu.hoursText({ 0: [], 1: [["09:00", "19:00"]], 2: [["09:00", "19:00"]], 3: [["09:00", "19:00"]], 4: [["09:00", "19:00"]], 5: [["09:00", "19:00"]], 6: [["10:00", "17:00"]] });
  assert.equal(t, "Pazartesi–Cuma: 09:00–19:00\nCumartesi: 10:00–17:00\nPazar: kapalı");
  assert.equal(nlu.hoursText({}), null);
});

// ---- Akış: gerçek müşteri mesajları
test("gerçek mesajlar: selam, naber, teşekkür", () => {
  const { say } = setup();
  assert.match(say("Selam"), /1\. Randevu al/);
  const r = say("Naber");
  assert.match(r, /İyiyim/);
  assert.match(r, /Randevu al/);
  assert.match(say("teşekkürler"), /Rica ederim/);
});

test("gerçek mesajlar: randevu almak istiyorum → saç kesimi → 25 → 15 → evet", () => {
  const env = setup();
  assert.match(env.say("Randevu almak istiyorum"), /Hangi hizmet/);
  assert.match(env.say("Saç kesimi"), /Saç kesimi için hangi gün/);
  assert.match(env.say("25"), /25 Aralık Cuma için 20 boş saat var/); // gün listesinde 25 yok: tarih olarak anlaşılır
  assert.match(env.say("15"), /Randevu özeti[\s\S]*15:00/); // 8-23 arası tek sayı boş bir saate denk geliyorsa saat olarak okunur
  assert.match(env.say("Emin misin"), /Evet 🙂.*boş/);
  assert.match(env.say("Evet"), /Randevunuz oluşturuldu/);
  assert.equal(upcoming(env).length, 1);
  assert.equal(fmtTime(upcoming(env)[0].start_ms), "15:00");
});

test("gerçek mesajlar: Boyq yazım hatası", () => {
  const { say } = setup();
  assert.match(say("Boyq"), /Boya için hangi gün/);
});

test("tek mesajla randevu onay özetine gider", () => {
  const env = setup();
  const r = env.say("saç kesimi yarın 15:00");
  assert.match(r, /Randevu özeti/);
  assert.match(r, /22 Aralık Salı/);
  assert.match(r, /15:00/);
  assert.equal(upcoming(env).length, 0); // onaysız randevu oluşmaz
  assert.match(env.say("evet"), /oluşturuldu/);
  assert.match(setup().say("sakal öğleden sonra 3 cuma"), /Saç \+ sakal[\s\S]*25 Aralık Cuma[\s\S]*15:00/);
  assert.match(setup().say("saç kesimi haftaya salı 10 buçuk"), /29 Aralık Salı[\s\S]*10:30/);
  assert.match(setup().say("boya yarın"), /22 Aralık Salı için 18 boş saat var/);
});

test("belirsiz hizmet numaralı seçenek sunar ve gün/saat korunur", () => {
  const { say } = setup();
  assert.match(say("saç yarın saat 11"), /Hangisini kastettiniz\?[\s\S]*1\. Saç kesimi[\s\S]*2\. Saç \+ sakal/);
  assert.match(say("2"), /Saç \+ sakal[\s\S]*22 Aralık Salı[\s\S]*11:00/);
});

test("kapalı gün ve randevu penceresi dışı açık mesaj + alternatif", () => {
  assert.match(setup().say("boya pazar"), /Pazar günleri kapalıyız[\s\S]*1\. 21 Ara Pzt/);
  assert.match(setup().say("saç kesimi 15 ocak"), /En fazla 14 gün/);
});

test("dolu saat istenince en yakın 3 boş saat", () => {
  const env = setup();
  env.say("saç kesimi yarın 10:00", "905550000001");
  env.say("evet", "905550000001");
  const r = env.say("saç kesimi yarın 10:00");
  assert.match(r, /10:00 dolu/);
  assert.match(r, /1\. 09:00\n2\. 09:30\n3\. 10:30/);
  assert.match(env.say("3"), /Randevu özeti[\s\S]*10:30/);
  assert.match(setup().say("saç kesimi yarın 21:00"), /çalışma saatlerimizin dışında/);
});

test("iptal: açık onay ister, 'iptal et onaylama' iptal etmez", () => {
  const env = setup();
  env.say("saç kesimi yarın 15:00");
  env.say("evet");
  assert.match(env.say("Randevu iptal"), /Hangi randevuyu/);
  assert.match(env.say("1"), /iptal edilsin mi/);
  assert.match(env.say("İptal et onaylama"), /Emin olamadım/);
  assert.equal(upcoming(env).length, 1);
  assert.match(env.say("hayır"), /randevunuz duruyor/);
  assert.equal(upcoming(env).length, 1);
  env.say("randevumu iptal etmek istiyorum");
  env.say("1");
  assert.match(env.say("evet"), /iptal edildi/);
  assert.equal(upcoming(env).length, 0);
});

test("numaralı eski yol çalışmaya devam eder", () => {
  const env = setup();
  env.say("merhaba");
  assert.match(env.say("1"), /Hangi hizmet/);
  assert.match(env.say("3"), /Boya için hangi gün/);
  assert.match(env.say("2"), /22 Aralık Salı için 18 boş saat var[\s\S]*1\. Sabah/);
  assert.match(env.say("1"), /22 Aralık Salı için boş saatler:\n\n1\. 09:00/);
  assert.match(env.say("1"), /Randevu özeti[\s\S]*09:00/);
  assert.match(env.say("1"), /oluşturuldu/);
  assert.match(env.say("2"), /Yaklaşan randevularınız/);
  env.say("3");
  env.say("1");
  assert.match(env.say("1"), /iptal edildi/);
});

test("SSS: bilgi yokken kibar mesaj, varken bilgi + randevu ipucu", () => {
  const empty = setup();
  assert.match(empty.say("adres"), /yakında paylaşacak[\s\S]*Randevu için 'randevu' yazabilirsiniz/);
  assert.match(empty.say("telefon"), /yakında paylaşacak/);
  assert.match(empty.say("hakkında"), /yakında paylaşacak/);
  const r = empty.say("fiyatlar ne kadar");
  assert.match(r, /Saç kesimi: 300 TL, 30 dk/);
  assert.match(r, /Boya: 1\.200 TL, 90 dk/);
  assert.match(empty.say("çalışma saatleriniz"), /Pazartesi–Cuma: 09:00–19:00[\s\S]*Pazar: kapalı/);

  const full = setup({ address: "Fatih Mah. Cumhuriyet Cad. No 5, Kütahya", maps_url: "https://maps.app.goo.gl/abc", phone_display: "0274 123 45 67", about: "2005'ten beri hizmetinizdeyiz." });
  const a = full.say("Konum atar mısınız");
  assert.match(a, /Cumhuriyet Cad/);
  assert.match(a, /https:\/\/maps\.app\.goo\.gl\/abc/);
  assert.match(full.say("iletişim"), /0274 123 45 67/);
  assert.match(full.say("hakkınızda"), /2005'ten beri/);
});

test("SSS randevu alırken akışı bozmaz", () => {
  const { say } = setup({ address: "Test adres" });
  say("saç kesimi");
  assert.match(say("adresiniz neresi"), /Test adres[\s\S]*Kaldığımız yerden/);
  assert.match(say("yarın"), /22 Aralık Salı için 20 boş saat var/);
});

test("bilinmeyen mesaj: ilkinde menü, tekrarda kısa ipucu", () => {
  const { say } = setup();
  const first = say("asdf qwe");
  assert.match(first, /anlayamadım[\s\S]*1\. Randevu al/i);
  const second = say("zzz");
  assert.match(second, /^Anlayamadım 🙂 "randevu"/); // tekrarda kısa ipucu (altında yine düğmeler)
  assert.match(second, /1\. Randevu al\n2\. Menü/);
  assert.doesNotMatch(second, /çalışma saatlerini/);
  assert.match(say("menü"), /1\. Randevu al/);
});

test("bizinfo doğrulama", () => {
  assert.ok(bizinfo.validate({ maps_url: "javascript:alert(1)" }).error);
  assert.ok(bizinfo.validate({ maps_url: "http://maps.google.com" }).error);
  assert.ok(bizinfo.validate({ about: "x".repeat(301) }).error);
  assert.ok(bizinfo.validate({ phone_display: "ara beni" }).error);
  const ok = bizinfo.validate({ address: " A\nB ", maps_url: "https://maps.google.com/?q=1", phone_display: "0274 123 45 67", about: "ç".repeat(300) });
  assert.equal(ok.error, undefined);
  assert.equal(ok.info.address, "A, B");
});

test("onay adımı: farklı saat/gün ya da iptal işareti varsa randevu oluşmaz", () => {
  let env = setup();
  env.say("saç kesimi yarın 15:00");
  const r = env.say("tamam saat 16 olsun");
  assert.match(r, /Randevu özeti[\s\S]*16:00/);
  assert.equal(upcoming(env).length, 0);
  assert.match(env.say("evet"), /oluşturuldu[\s\S]*16:00/);

  env = setup();
  env.say("saç kesimi yarın 15:00");
  assert.match(env.say("evet ama cuma"), /Randevu özeti[\s\S]*25 Aralık Cuma/);
  assert.equal(upcoming(env).length, 0);

  for (const msg of ["tamam iptal", "ok iptal et"]) {
    env = setup();
    env.say("saç kesimi yarın 15:00");
    assert.match(env.say(msg), /Emin olamadım/);
    assert.equal(upcoming(env).length, 0);
  }

  env = setup();
  env.say("saç kesimi yarın 15:00");
  assert.match(env.say("evet 15:00 uygun"), /oluşturuldu/);
});

test("SSS: yorum / değerlendirme bağlantısı", () => {
  const nlu = require("../src/nlu");
  for (const m of ["Değerlendirme linki", "Google yorum", "yorum yapmak istiyorum", "puan vermek istiyorum"]) {
    assert.ok(nlu.analyze(m).intents.faq.includes("review"), m);
  }
  assert.match(nlu.faqAnswer("review", { review_url: "https://share.google/abc" }, []), /share\.google\/abc/);
  assert.match(nlu.faqAnswer("review", {}, []), /yakında/);
});

test("SSS: yorum bağlantısı varken düğmeli cevap döner", () => {
  const env = setup({ review_url: "https://g.page/r/abc/review" });
  const out = handleMessage(env.db, { business: env.business, phone: "905551112233", name: "Ali", text: "Değerlendirme linki", nowMs: NOW });
  assert.equal(out.length, 1);
  assert.equal(out[0].button, "⭐ Yorum yaz");
  assert.equal(out[0].url, "https://g.page/r/abc/review");
  assert.ok(!out[0].body.includes("g.page"));
});

test("SSS: adres + harita bağlantısı düğmeli, adres ve yorum birlikte iki mesaj", () => {
  const env = setup({ address: "Fatih Mah. Kütahya", maps_url: "https://share.google/abc", review_url: "https://g.page/r/x/review" });
  const say = (t) => handleMessage(env.db, { business: env.business, phone: "905551112233", name: "Ali", text: t, nowMs: NOW });
  let out = say("Adresi alabilir miyim");
  assert.equal(out.length, 1);
  assert.equal(out[0].button, "🗺️ Yol tarifi al");
  assert.match(out[0].url, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/); // share.google arama sayfasına gider, yerine Haritalar yol tarifi
  assert.ok(decodeURIComponent(out[0].url).includes("Fatih Mah. Kütahya"));
  assert.match(out[0].body, /Fatih Mah\. Kütahya/);
  assert.ok(!out[0].body.includes("share.google"));
  out = say("adres ve google yorum");
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((o) => o.button), ["🗺️ Yol tarifi al", "⭐ Yorum yaz"]);
  out = say("fiyat ve adres");
  assert.equal(typeof out[0], "string");
  assert.match(out[0], /Hizmetlerimiz/);
  assert.equal(out[1].button, "🗺️ Yol tarifi al");
});

test("harita bağlantısı: uygulamayı açan bağlantı aynen kullanılır", () => {
  const nlu = require("../src/nlu");
  assert.equal(nlu.mapsUrlOf({ maps_url: "https://maps.app.goo.gl/xyz", address: "X" }), "https://maps.app.goo.gl/xyz");
  assert.equal(nlu.mapsUrlOf({ maps_url: "https://www.google.com/maps/place/abc", address: "" }), "https://www.google.com/maps/place/abc");
  assert.equal(nlu.mapsUrlOf({ maps_url: "https://share.google/abc", address: "" }), "https://share.google/abc");
  assert.equal(nlu.mapsUrlOf({ maps_url: "", address: "" }), "");
  assert.match(nlu.mapsUrlOf({ name: "Santana Kuaför", maps_url: "", address: "Fatih Mah." }), /destination=Santana%20Kuaf%C3%B6r%2C%20Fatih%20Mah\./);
});
