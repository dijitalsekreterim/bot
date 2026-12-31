// WhatsApp etkileşimli mesajlar: düğme ve liste yardımcıları, gönderim ve düz metne düşme,
// akışın her adımında doğru mesaj tipi, Meta sınırları, id / numara / serbest metinle seçim.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const yon = require("../src/yonetim");
const bizinfo = require("../src/bizinfo");
const { handleMessage } = require("../src/flow");
const ix = require("../src/interactive");
const wa = require("../src/whatsapp");
const { localToMs, fmtTime } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul
const NOW = localToMs(2026, 12, 21, "08:00");
const PNID = "123456";
const PHONE = "905551112233";

function setup({ staff = [], ask = false, nowMs = NOW } = {}) {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, PNID);
  const business = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const b0 = business();
  const svc = Object.fromEntries(db_.getServices(db, b0.id).map((s) => [s.name, s]));
  const ids = {};
  for (const s of staff) ids[s.name] = staffMod.addStaff(db, b0.id, { ...s, serviceIds: [] }, NOW);
  if (ask) staffMod.saveSettings(db, b0.id, { askCustomer: true }, NOW);
  const run = (args) => {
    const out = handleMessage(db, { business: business(), phone: args.phone || PHONE, name: "Ali", nowMs: args.nowMs || nowMs, text: args.text || "", replyId: args.replyId });
    out.forEach(checkLimits);
    return out;
  };
  const say = (text, o = {}) => run({ ...o, text });
  const tap = (replyId, title = "", o = {}) => run({ ...o, replyId, text: title });
  const appts = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY id").all();
  return { db, business, svc, ids, say, tap, appts };
}

// Her cevap Meta sınırlarına uyar; düz metin numaralı liste verir
function checkLimits(r) {
  if (typeof r === "string") return;
  if (r.url) return; // cta_url (yorum / harita düğmesi)
  assert.ok(r.body.length > 0 && r.body.length <= 1024, "gövde");
  if (r.kind === "buttons") {
    assert.ok(r.buttons.length >= 1 && r.buttons.length <= 3, "en fazla 3 düğme");
    for (const b of r.buttons) assert.ok(b.title.length >= 1 && b.title.length <= 20, `düğme yazısı: ${b.title}`);
  } else {
    assert.equal(r.kind, "list");
    assert.ok(r.rows.length >= 1 && r.rows.length <= 10, "en fazla 10 satır");
    assert.ok(r.button.length <= 20, "menü düğmesi");
    for (const row of r.rows) {
      assert.ok(row.title.length >= 1 && row.title.length <= 24, `satır başlığı: ${row.title}`);
      if (row.description != null) assert.ok(row.description.length <= 72, "satır açıklaması");
    }
  }
  assert.equal(new Set(r.options).size, r.options.length, "id'ler benzersiz");
  const text = String(r);
  for (let i = 1; i <= r.options.length; i++) assert.match(text, new RegExp(`(^|\\n)${i}\\. `), "düz metinde numara");
}

const one = (out) => {
  assert.equal(out.length, 1);
  return out[0];
};
const titles = (r) => (r.kind === "list" ? r.rows : r.buttons).map((x) => x.title);

// ---- Yardımcılar
test("clip: sınırı aşmaz, harfi ve emojiyi bölmez", () => {
  assert.equal(ix.clip("Saç kesimi", 24), "Saç kesimi");
  const long = ix.clip("Çok uzun bir hizmet adı: Keratin bakımı ve fön", 24);
  assert.ok(long.length <= 24);
  assert.ok(long.endsWith("…"));
  assert.ok(long.startsWith("Çok uzun bir hizmet"));
  const emo = ix.clip("✅👍🏽👍🏽👍🏽👍🏽👍🏽👍🏽", 10);
  assert.ok(emo.length <= 10);
  assert.ok(!/[\uD800-\uDBFF]…$/.test(emo), "vekil çift bölünmez");
  assert.equal(ix.clip("  çok   boşluklu\nmetin ", 30), "çok boşluklu metin");
});

test("buttonsReply: en fazla 3 düğme, 20 karakter, numaralı düz metin", () => {
  const r = ix.buttonsReply("Seçin", [
    { id: "a", title: "Birinci çok uzun düğme yazısı" },
    { id: "b", title: "İkinci", text: "İkinci seçenek" },
    { id: "b", title: "Tekrar eden id" },
    { id: "c", title: "Üçüncü" },
    { id: "d", title: "Dördüncü" },
  ]);
  assert.equal(r.buttons.length, 3);
  assert.deepEqual(r.options, ["a", "b", "c"]);
  assert.ok(r.buttons.every((b) => b.title.length <= 20));
  assert.equal(String(r), "Seçin\n\n1. Birinci çok uzun düğme yazısı\n2. İkinci seçenek\n3. Üçüncü");
});

test("listReply: en fazla 10 satır, başlık 24 / açıklama 72 / düğme 20 karakter", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, title: `Satır ${i} `.repeat(5), description: "açıklama ".repeat(20) }));
  const r = ix.listReply("Gövde", "Çok uzun menü düğmesi yazısı", rows, { hint: "İpucu" });
  assert.equal(r.rows.length, 10);
  assert.ok(r.button.length <= 20);
  assert.ok(r.rows.every((x) => x.title.length <= 24 && x.description.length <= 72));
  assert.match(String(r), /^Gövde\n\n1\. [\s\S]*\n10\. [\s\S]*\n\nİpucu$/);
});

test("paginate: 10'a sığarsa hepsi, sığmazsa 9 + daha fazla", () => {
  const a = Array.from({ length: 23 }, (_, i) => i);
  assert.deepEqual(ix.paginate(a.slice(0, 10), 0), { items: a.slice(0, 10), more: false });
  assert.deepEqual(ix.paginate(a, 0), { items: a.slice(0, 9), more: true });
  assert.deepEqual(ix.paginate(a, 1), { items: a.slice(9, 18), more: true });
  assert.deepEqual(ix.paginate(a, 2), { items: a.slice(18), more: false });
});

test("Cloud API payload: düğme ve liste biçimi", () => {
  const b = wa.interactivePayload("905551112233", ix.buttonsReply("Gövde", [{ id: "x", title: "Evet" }]));
  assert.equal(b.type, "interactive");
  assert.equal(b.to, "905551112233");
  assert.deepEqual(b.interactive, { type: "button", body: { text: "Gövde" }, action: { buttons: [{ type: "reply", reply: { id: "x", title: "Evet" } }] } });
  const l = wa.interactivePayload("TR.55", ix.listReply("Gövde", "Gün seç", [{ id: "d1", title: "Yarın", description: "8 boş saat" }]));
  assert.equal(l.recipient, "TR.55");
  assert.equal(l.interactive.type, "list");
  assert.equal(l.interactive.action.button, "Gün seç");
  assert.deepEqual(l.interactive.action.sections[0].rows, [{ id: "d1", title: "Yarın", description: "8 boş saat" }]);
});

// ---- Gönderim
async function withFetch(responses, fn) {
  const calls = [];
  const orig = globalThis.fetch;
  const origLog = console.log;
  globalThis.fetch = async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { ok: r, status: r ? 200 : 400, text: async () => "hata" };
  };
  console.log = () => {};
  try {
    return { result: await fn(), calls };
  } finally {
    globalThis.fetch = orig;
    console.log = origLog;
  }
}

test("sendText: liste etkileşimli gönderilir", async () => {
  const r = ix.listReply("Gövde", "Gün seç", [{ id: "d1", title: "Yarın" }]);
  const { result, calls } = await withFetch([true], () => wa.sendText("tok", PNID, "905551112233", r));
  assert.equal(result, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].interactive.type, "list");
});

test("sendText: etkileşimli gönderilemezse düz metne düşer (hata ve bağlantı kopması)", async () => {
  const r = ix.buttonsReply("Randevu özeti", [{ id: "a", title: "✅ Onayla" }, { id: "b", title: "Vazgeç" }]);
  for (const first of [false, new Error("bağlantı")]) {
    const { result, calls } = await withFetch([first, true], () => wa.sendText("tok", PNID, "905551112233", r));
    assert.equal(result, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].type, "text");
    assert.equal(calls[1].text.body, "Randevu özeti\n\n1. ✅ Onayla\n2. Vazgeç");
  }
  const { calls } = await withFetch([true], () => wa.sendText("tok", PNID, "905551112233", "düz"));
  assert.equal(calls[0].type, "text");
});

test("gelen düğme / liste cevabında id ve başlık okunur", () => {
  const mk = (interactive) => ({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: PNID }, contacts: [{ wa_id: "905551112233" }], messages: [{ id: "w1", from: "905551112233", type: "interactive", interactive }] } }] }],
  });
  let [m] = wa.extractMessages(mk({ type: "button_reply", button_reply: { id: "cf:no", title: "Vazgeç" } }));
  assert.equal(m.replyId, "cf:no");
  assert.equal(m.text, "Vazgeç");
  [m] = wa.extractMessages(mk({ type: "list_reply", list_reply: { id: "day:1", title: "Yarın", description: "x" } }));
  assert.equal(m.replyId, "day:1");
  assert.equal(m.text, "Yarın");
  [m] = wa.extractMessages({ entry: [{ changes: [{ value: { metadata: { phone_number_id: PNID }, messages: [{ id: "w2", from: "9055", type: "text", text: { body: "merhaba" } }] } }] }] });
  assert.equal(m.replyId, null);
});

// ---- Akış
test("ana menü: Randevu al / Randevularım / İptal düğmeleri", () => {
  const { say } = setup();
  const r = one(say("merhaba"));
  assert.equal(r.kind, "buttons");
  assert.deepEqual(titles(r), ["Randevu al", "Randevularım", "İptal"]);
  assert.match(String(r), /Demo Kuaför randevu asistanıyım[\s\S]*1\. Randevu al\n2\. Randevularım\n3\. Randevu iptal/);
});

test("baştan sona dokunarak randevu: hizmet listesi, gün listesi, dilim düğmeleri, saat listesi, onay", () => {
  const { tap, svc, appts } = setup();
  const s = one(tap("m:book", "Randevu al"));
  assert.equal(s.kind, "list");
  assert.equal(s.button, "Hizmet seç");
  assert.deepEqual(s.rows[0], { id: `svc:${svc["Saç kesimi"].id}`, title: "Saç kesimi", description: "30 dk · 300 TL" });

  const d = one(tap(`svc:${svc["Saç kesimi"].id}`, "Saç kesimi"));
  assert.equal(d.kind, "list");
  assert.equal(d.button, "Gün seç");
  assert.equal(d.rows[0].title, "Bugün · 21 Ara Pzt");
  assert.equal(d.rows[0].description, "20 boş saat");
  assert.equal(d.rows[1].title, "Yarın · 22 Ara Sal");
  assert.ok(!d.rows.some((x) => /Paz\b/.test(x.title)), "pazar kapalı");

  const b = one(tap(d.rows[1].id, d.rows[1].title));
  assert.equal(b.kind, "buttons");
  assert.deepEqual(titles(b), ["Sabah", "Öğle", "Akşam"]);

  const t = one(tap("per:ogle", "Öğle"));
  assert.equal(t.kind, "list");
  assert.equal(t.button, "Saat seç");
  assert.deepEqual(titles(t), ["12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"]);

  const c = one(tap(t.rows[4].id, "14:00"));
  assert.equal(c.kind, "buttons");
  assert.deepEqual(titles(c), ["✅ Onayla", "Başka saat", "Vazgeç"]);
  assert.match(c.body, /Randevu özeti[\s\S]*22 Aralık Salı[\s\S]*14:00/);
  assert.match(String(tap(c.buttons[0].id, "✅ Onayla")[0]), /Randevunuz oluşturuldu/);
  assert.equal(fmtTime(appts()[0].start_ms), "14:00");
});

test("seçim id ile eşleşir, başlığa güvenilmez", () => {
  const { tap, say, svc } = setup();
  say("randevu");
  // başlık "Boya" yazsa da id Saç kesimi: Saç kesimi seçilir
  assert.match(String(tap(`svc:${svc["Saç kesimi"].id}`, "Boya")[0]), /Saç kesimi için hangi gün/);
  // başlık "menü" olsa da gün id'si gün seçer
  const days = say("x"); // yanlış cevap: liste aynı kalır
  assert.match(String(days[0]), /Lütfen listeden bir gün/);
  const t = one(tap(`day:${localToMs(2026, 12, 22, "00:00")}`, "menü"));
  assert.deepEqual(titles(t), ["Sabah", "Öğle", "Akşam"]);
});

test("numara ile seçim dokunmayla aynı: dilim düğmelerinde '2' Öğle", () => {
  const { say } = setup();
  say("1");
  say("1");
  say("2"); // yarın
  const t = one(say("2"));
  assert.equal(t.kind, "list");
  assert.equal(t.rows[0].title, "12:00");
  assert.match(String(say("3")[0]), /Randevu özeti[\s\S]*13:00/);
  assert.match(String(say("1")[0]), /oluşturuldu/);
});

test("serbest metin her adımda çalışır: gün listesinde 'yarın 15:00', dilimde '15', onayda 'evet'", () => {
  const { say, appts } = setup();
  say("randevu");
  say("saç kesimi");
  assert.match(String(say("yarın 15:00")[0]), /Randevu özeti[\s\S]*22 Aralık Salı[\s\S]*15:00/);
  const env = setup();
  env.say("saç kesimi yarın");
  assert.match(String(env.say("15")[0]), /Randevu özeti[\s\S]*15:00/);
  assert.match(String(env.say("evet")[0]), /oluşturuldu/);
  assert.equal(appts().length, 0);
  assert.equal(env.appts().length, 1);
});

test("yazılan dilim ('yarın akşam') doğrudan o dilimin saat listesini açar", () => {
  const { say } = setup();
  const t = one(say("saç kesimi yarın akşam"));
  assert.equal(t.kind, "list");
  assert.deepEqual(titles(t), ["17:00", "17:30", "18:00", "18:30"]);
});

test("dilim sorusunda 'sabah', 'öğle', 'öğlen', 'akşam' yazmak düğmeye basmakla aynı", () => {
  const cases = {
    sabah: ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"],
    "öğle": ["12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"],
    "Öğlen": ["12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"],
    "akşam": ["17:00", "17:30", "18:00", "18:30"],
  };
  for (const [word, expected] of Object.entries(cases)) {
    const { say, tap } = setup();
    assert.deepEqual(titles(one(say("saç kesimi yarın"))), ["Sabah", "Öğle", "Akşam"]);
    const typed = one(say(word));
    assert.equal(typed.kind, "list", word);
    assert.deepEqual(titles(typed), expected, word);
    // aynı dilimin düğmesi aynı listeyi verir
    say("saç kesimi yarın");
    const band = { sabah: "sabah", "öğle": "ogle", "Öğlen": "ogle", "akşam": "aksam" }[word];
    assert.deepEqual(titles(one(tap(`per:${band}`))), expected, word);
  }
  // liste açıkken de dilim değiştirilebilir; "öğleden sonra" eskisi gibi
  const { say } = setup();
  say("saç kesimi yarın");
  say("sabah");
  assert.equal(titles(one(say("öğlen")))[0], "12:00");
  assert.equal(titles(one(setup().say("saç kesimi yarın öğleden sonra")))[0], "12:00");
});

test("10 veya daha az boş saat: dilim sorulmadan doğrudan saat listesi", () => {
  const { say } = setup({ nowMs: localToMs(2026, 12, 21, "15:00") });
  say("saç kesimi");
  const t = one(say("1")); // bugün, 16:00 sonrası
  assert.equal(t.kind, "list");
  assert.deepEqual(titles(t), ["16:00", "16:30", "17:00", "17:30", "18:00", "18:30"]);
});

test("dilimde 10'dan fazla saat: 9 saat + 'Daha sonraki saatler' sayfası", () => {
  const { db, business, say, tap } = setup();
  db.prepare("UPDATE businesses SET slot_step_min = 15 WHERE id = ?").run(business().id);
  say("saç kesimi yarın");
  const t = one(tap("per:ogle", "Öğle"));
  assert.equal(t.rows.length, 10);
  assert.equal(t.rows[0].title, "12:00");
  assert.equal(t.rows[8].title, "14:00");
  assert.deepEqual(t.rows[9], { id: "t:more", title: "Daha sonraki saatler" });
  const t2 = one(tap("t:more", "Daha sonraki saatler"));
  assert.equal(t2.rows[0].title, "14:15");
  assert.equal(t2.rows[8].title, "16:15");
  assert.equal(t2.rows[9].id, "t:more");
  const t3 = one(tap("t:more", "Daha sonraki saatler"));
  assert.deepEqual(titles(t3), ["16:30", "16:45"]);
  // son sayfada "2" yazmak ikinci satırı seçer
  assert.match(String(say("2")[0]), /Randevu özeti[\s\S]*16:45/);
});

test("tek dilimde 10'dan fazla saat varsa düğme sorulmaz, liste sayfalanır", () => {
  const { db, business, say } = setup();
  const b = business();
  const hours = { ...b.hours, 2: [["09:00", "12:00"]] };
  db.prepare("UPDATE businesses SET hours_json = ?, slot_step_min = 15 WHERE id = ?").run(JSON.stringify(hours), b.id);
  const t = one(say("saç kesimi yarın"));
  assert.equal(t.kind, "list");
  assert.equal(t.rows[0].title, "09:00");
  assert.equal(t.rows[9].id, "t:more");
});

test("sadece boş saati olan dilimler düğme olur", () => {
  const { db, business, say } = setup();
  const b = business();
  const hours = { ...b.hours, 2: [["09:00", "11:00"], ["17:00", "21:00"]] };
  db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(JSON.stringify(hours), b.id);
  const r = one(say("saç kesimi yarın"));
  assert.deepEqual(titles(r), ["Sabah", "Akşam"]);
  assert.match(String(r), /1\. Sabah \(4 boş saat\)\n2\. Akşam \(8 boş saat\)/);
});

test("10'dan fazla hizmet: 9 + 'Diğer hizmetler', sonraki sayfada numara ve dokunma", () => {
  const { db, business, tap } = setup();
  const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, price_text, sort) VALUES (?, ?, ?, ?, ?)");
  for (let i = 1; i <= 9; i++) ins.run(business().id, `Hizmet ${i}`, 30, null, 10 + i);
  const p1 = one(tap("m:book"));
  assert.equal(p1.rows.length, 10);
  assert.deepEqual(p1.rows[9], { id: "svc:more", title: "Diğer hizmetler", description: "Sonraki sayfa" });
  assert.equal(p1.rows[3].description, "30 dk");
  const p2 = one(tap("svc:more"));
  assert.deepEqual(titles(p2), ["Hizmet 7", "Hizmet 8", "Hizmet 9"]);
  const d = handleMessage(db, { business: business(), phone: PHONE, name: "Ali", text: "2", nowMs: NOW });
  assert.match(String(d[0]), /Hizmet 8 için hangi gün/);
});

test("gün listesi: en fazla 10 satır, fazlası 'Sonraki günler'", () => {
  const { tap, svc } = setup();
  tap("m:book");
  const d = one(tap(`svc:${svc["Saç kesimi"].id}`));
  assert.equal(d.rows.length, 10);
  assert.equal(d.rows[9].id, "day:more");
  assert.equal(d.rows[9].title, "Sonraki günler");
  const d2 = one(tap("day:more"));
  assert.ok(d2.rows.length >= 1);
  assert.ok(!d2.rows.some((r) => r.title === d.rows[0].title));
  assert.match(d2.rows[0].title, /^\d+ Ara|^\d+ Oca/);
});

test("eski bir mesajdaki onay düğmesi başka saati onaylamaz", () => {
  const { say, tap, appts } = setup();
  const c1 = one(say("saç kesimi yarın 10:00"));
  const oldYes = c1.buttons[0].id;
  say("başka saat");
  say("11:00"); // yeni özet 11:00
  const r = tap(oldYes, "✅ Onayla");
  assert.match(String(r[0]), /artık geçerli değil/);
  assert.equal(appts().length, 0);
  // listede olmayan uydurma id de kabul edilmez
  assert.match(String(tap("svc:99999", "Saç kesimi")[0]), /artık geçerli değil/);
  // oturum süresi dolduysa menüye döner
  const later = tap("t:123", "10:00", { nowMs: NOW + 31 * 60000 });
  assert.match(String(later[0]), /süresi doldu[\s\S]*Randevu al/);
});

test("onayda Vazgeç ve Başka saat düğmeleri", () => {
  const { say, tap, appts } = setup();
  say("saç kesimi yarın 10:00");
  const other = one(tap("cf:other", "Başka saat"));
  assert.deepEqual(titles(other), ["Sabah", "Öğle", "Akşam"]);
  say("10:00");
  const no = one(tap("cf:no", "Vazgeç"));
  assert.match(no.body, /randevu alma işlemini bıraktım/);
  assert.deepEqual(titles(no), ["Randevu al", "Randevularım", "İptal"]);
  assert.equal(appts().length, 0);
  // düz metin: onay adımında "3" Vazgeç
  say("saç kesimi yarın 10:00");
  assert.match(String(say("3")[0]), /bıraktım/);
  assert.equal(appts().length, 0);
});

test("dolu saat istenince en yakın saatler düğme olur", () => {
  const { say, tap } = setup();
  say("saç kesimi yarın 10:00", { phone: "905550000001" });
  say("evet", { phone: "905550000001" });
  const r = one(say("saç kesimi yarın 10:00"));
  assert.equal(r.kind, "buttons");
  assert.deepEqual(titles(r), ["09:00", "09:30", "10:30"]);
  assert.match(String(tap(r.buttons[2].id, "10:30")[0]), /Randevu özeti[\s\S]*10:30/);
});

test("personel: 2 kişi düğme [Ad1, Ad2, Farketmez], Farketmez dokununca atanır", () => {
  const { tap, say, appts, ids } = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }], ask: true });
  const q = one(say("saç kesimi"));
  assert.equal(q.kind, "buttons");
  assert.deepEqual(titles(q), ["Ahmet", "Mehmet", "Farketmez"]);
  assert.match(String(q), /1\. Ahmet\n2\. Mehmet\n3\. Farketmez/);
  assert.match(String(say("x")[0]), /Lütfen listeden bir numara yazın \(1-3\)/);
  assert.match(String(tap("stf:any", "Farketmez")[0]), /hangi gün/);
  say("yarın 10:00");
  say("evet");
  assert.ok([ids.Ahmet, ids.Mehmet].includes(appts()[0].staff_id));
  // id ile belirli personel
  const env = setup({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }], ask: true });
  env.say("saç kesimi");
  env.tap(`stf:${env.ids.Mehmet}`, "Ahmet"); // başlık yanıltıcı, id Mehmet
  env.say("yarın 10:00");
  assert.match(String(env.say("evet")[0]), /👤 Mehmet/);
});

test("personel: 3 ve üzeri liste, açıklama satırda, son satır Farketmez", () => {
  const { say } = setup({ staff: [{ name: "Ahmet", description: "Erkek saç" }, { name: "Ayşe" }, { name: "Can" }], ask: true });
  const q = one(say("saç kesimi"));
  assert.equal(q.kind, "list");
  assert.equal(q.button, "Personel seç");
  assert.deepEqual(q.rows[0], { id: q.rows[0].id, title: "Ahmet", description: "Erkek saç" });
  assert.equal(q.rows.at(-1).id, "stf:any");
  assert.equal(q.rows.at(-1).title, "Farketmez");
  assert.match(String(q), /1\. Ahmet \(Erkek saç\)\n2\. Ayşe\n3\. Can\n4\. Farketmez/);
  // yazarak ad: eskisi gibi
  assert.match(String(say("ayşe hanım")[0]), /hangi gün/);
});

test("Randevularım: liste → İptal et / Geri → Evet, iptal et / Hayır", () => {
  const { say, tap, appts } = setup();
  say("saç kesimi yarın 10:00");
  say("evet");
  const l = one(tap("m:mine", "Randevularım"));
  assert.equal(l.kind, "list");
  assert.equal(l.rows[0].title, "22 Ara Sal 10:00");
  assert.equal(l.rows[0].description, "Saç kesimi");
  const a = one(tap(l.rows[0].id));
  assert.deepEqual(titles(a), ["İptal et", "Saatini değiştir", "Geri"]);
  assert.equal(one(tap("ax:back", "Geri")).kind, "list");
  tap(l.rows[0].id);
  const c = one(tap(a.buttons[0].id, "İptal et"));
  assert.deepEqual(titles(c), ["Evet, iptal et", "Hayır"]);
  assert.match(String(tap("cc:no", "Hayır")[0]), /randevunuz duruyor/);
  assert.equal(appts().length, 1);
  say("randevularım");
  say("1");
  tap(a.buttons[0].id);
  assert.match(String(tap(c.buttons[0].id, "Evet, iptal et")[0]), /iptal edildi/);
  assert.equal(appts().length, 0);
  const empty = one(tap("m:mine"));
  assert.match(empty.body, /Yaklaşan randevunuz yok/);
  assert.deepEqual(titles(empty), ["Randevu al", "Menü"]);
});

test("menüden İptal: randevu listesi ve onay düğmeleri", () => {
  const { say, tap, appts } = setup();
  say("saç kesimi yarın 10:00");
  say("evet");
  const l = one(tap("m:cancel", "İptal"));
  assert.equal(l.kind, "list");
  assert.match(String(l), /Hangi randevuyu iptal/);
  const c = one(tap(l.rows[0].id));
  assert.equal(c.kind, "buttons");
  assert.match(String(say("1")[0]), /iptal edildi/); // "1" = Evet, iptal et
  assert.equal(appts().length, 0);
});

test("bilinmeyen mesaj ve SSS: Randevu al / Menü düğmeleri; harita düğmesi bozulmaz", () => {
  const { say, tap } = setup();
  const u = one(say("asdf qwe"));
  assert.deepEqual(titles(u), ["Randevu al", "Menü"]);
  assert.equal(one(tap("go:menu", "Menü")).buttons.length, 3);
  const f = one(say("fiyatlar ne kadar"));
  assert.equal(f.kind, "buttons");
  assert.match(f.body, /Saç kesimi: 300 TL/);
  assert.match(String(tap("go:book", "Randevu al")[0]), /Hangi hizmet/);
  // randevu alırken SSS düz metin, seçim listesi geçerli kalır
  const env = setup();
  env.say("saç kesimi");
  const mid = env.say("fiyatlar ne kadar");
  assert.equal(typeof mid[0], "string");
  assert.match(String(env.say("2")[0]), /22 Aralık Salı/);
  // adres: harita cta düğmesi
  const a = setup();
  bizinfo.migrate(a.db);
  bizinfo.saveInfo(a.db, a.business().id, { address: "Test adres", maps_url: "https://maps.app.goo.gl/abc" });
  const out = a.say("adresiniz nerede");
  assert.ok(out.some((r) => wa.isCta(r)), "harita düğmesi");
});

test("dokunulan düğme yazısı komut sayılmaz (Vazgeç / İptal başlıkları)", () => {
  const { say, tap } = setup();
  say("saç kesimi yarın");
  // başlık "Vazgeç" ama id dilim: işlem bırakılmaz
  const t = one(tap("per:sabah", "Vazgeç"));
  assert.equal(t.kind, "list");
  assert.equal(t.rows[0].title, "09:00");
});

test("yönetim: dokunulan id akışa iletilir", () => {
  const { db, business } = setup();
  const msg = { from: PHONE, name: "Ali", text: "Randevu al", replyId: "m:book" };
  const r = yon.inboundReplies(db, business(), msg, NOW);
  assert.equal(r[0].kind, "list");
  assert.match(String(r[0]), /Hangi hizmet/);
  // başlıksız da çalışır
  assert.match(String(yon.inboundReplies(db, business(), { from: PHONE, name: "Ali", text: null, replyId: "go:menu" }, NOW)[0]), /Randevu al/);
});
