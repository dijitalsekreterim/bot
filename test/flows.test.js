// WhatsApp Flows: şifreleme, imza, flow_token, INIT / data_exchange / BACK cevapları, onayda çift randevu koruması,
// Flow'u olmayan işletmede eski akış, yönetim düğmeleri (yalnız yönetici) ve sahte Graph API sunucusuna giden istekler.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const staffMod = require("../src/staff");
const flows = require("../src/flows");
const flowtoken = require("../src/flowtoken");
const yon = require("../src/yonetim");
const wa = require("../src/whatsapp");
const { handleMessage } = require("../src/flow");
const { isFlow, flowObject } = require("../src/interactive");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const PNID = "123456789";
const APP_SECRET = "test-app-secret";
const PASSWORD = "cok-gizli-sifre-123";
const PHONE = "905551112233";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "flows-test-"));
const KEYS = flows.loadKeys(DIR);
flowtoken.configure(KEYS.tokenSecret);

function env({ staff = [], ask = false } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  flows.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID, "Kuaför A");
  const ids = {};
  for (const name of staff) ids[name] = staffMod.addStaff(db, id, { name }, NOW);
  if (ask) staffMod.saveSettings(db, id, { askCustomer: true, question: "" }, NOW);
  const sent = [];
  const logs = [];
  const clock = { t: NOW };
  const ep = flows.createEndpoint({ db, privateKey: KEYS.privateKey, appSecret: APP_SECRET, log: (...a) => logs.push(a.join(" ")), now: () => clock.t, isBlocked: yon.isBlocked, send: async (pnid, to, text) => { sent.push({ pnid, to, text }); return true; } });
  const token = (key = PHONE, t = clock.t) => flowtoken.makeToken(id, key, t);
  const svc = db_.getServices(db, id);
  // Meta gibi: şifrele, imzala, gönder; cevabı çöz
  const call = (payload, { secret = APP_SECRET, tamper = false } = {}) => {
    const enc = flows.encryptRequest(payload, crypto.createPublicKey(KEYS.publicPem));
    if (tamper) enc.body.encrypted_flow_data = Buffer.from("bozuk veri bozuk veri").toString("base64");
    const raw = Buffer.from(JSON.stringify(enc.body));
    const sig = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
    const r = ep.handleRaw(raw, sig);
    return { ...r, json: r.status === 200 ? flows.decryptResponse(r.body, enc.aesKey, enc.iv) : null };
  };
  const appts = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY id").all();
  return { db, id, ids, sent, logs, clock, ep, token, svc, call, appts };
}

test("anahtar çifti: yoksa üretilir, özel anahtar 600 izinli, ikinci çalıştırmada aynısı kullanılır", () => {
  const priv = path.join(DIR, "flows_private.pem");
  assert.equal(fs.statSync(priv).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(DIR, "flows_token.key")).mode & 0o777, 0o600);
  assert.match(KEYS.publicPem, /^-----BEGIN PUBLIC KEY-----/);
  const again = flows.loadKeys(DIR);
  assert.equal(again.publicPem, KEYS.publicPem);
  assert.equal(again.tokenSecret, KEYS.tokenSecret);
  assert.equal(crypto.createPublicKey(KEYS.publicPem).asymmetricKeyDetails.modulusLength, 2048);
  // kayıtlara anahtar yazılmaz
  const logs = [];
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), "flows-test2-"));
  const k2 = flows.loadKeys(d2, { log: (...a) => logs.push(a.join(" ")) });
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("PRIVATE") && !logs[0].includes(k2.tokenSecret));
});

test("şifreleme: gidiş-dönüş, ters IV ile cevap, bozuk veri 421, imza 432, ping", () => {
  const e = env();
  const enc = flows.encryptRequest({ hello: "dünya" }, crypto.createPublicKey(KEYS.publicPem));
  const dec = flows.decryptRequest(enc.body, KEYS.privateKey);
  assert.deepEqual(dec.payload, { hello: "dünya" });
  const out = flows.encryptResponse({ ok: 1 }, dec.aesKey, dec.iv);
  assert.deepEqual(flows.decryptResponse(out, enc.aesKey, enc.iv), { ok: 1 });
  // cevap düz IV ile çözülemez (ters çevrilmiş IV kullanılır)
  assert.throws(() => {
    const d = crypto.createDecipheriv("aes-128-gcm", enc.aesKey, enc.iv);
    const b = Buffer.from(out, "base64");
    d.setAuthTag(b.subarray(-16));
    Buffer.concat([d.update(b.subarray(0, -16)), d.final()]);
  });
  const ping = e.call({ version: "3.0", action: "ping" });
  assert.equal(ping.status, 200);
  assert.equal(ping.type, "text/plain; charset=utf-8");
  assert.deepEqual(ping.json, { data: { status: "active" } });
  assert.equal(e.call({ version: "3.0", action: "ping" }, { tamper: true }).status, 421);
  assert.equal(e.call({ version: "3.0", action: "ping" }, { secret: "yanlis" }).status, 432);
  const raw = Buffer.from("{}");
  assert.equal(e.ep.handleRaw(raw, "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(raw).digest("hex")).status, 421);
  assert.equal(e.ep.handleRaw(Buffer.from("x"), undefined).status, 432);
  // başka bir anahtarla şifrelenmiş istek
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const enc2 = flows.encryptRequest({ action: "ping" }, other.publicKey);
  const raw2 = Buffer.from(JSON.stringify(enc2.body));
  assert.equal(e.ep.handleRaw(raw2, "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(raw2).digest("hex")).status, 421);
});

test("flow_token: sadece kendi imzalı, süresi geçmemiş token'lar kabul edilir", () => {
  const e = env();
  const t = e.token();
  assert.deepEqual(flowtoken.verifyToken(t, NOW), { businessId: e.id, customerKey: PHONE, expMs: NOW + flowtoken.TTL_MS });
  assert.equal(flowtoken.verifyToken(t, NOW + flowtoken.TTL_MS + 1), null);
  assert.equal(flowtoken.verifyToken(t.slice(0, -2) + "xx", NOW), null);
  const parts = t.split(".");
  parts[1] = "999";
  assert.equal(flowtoken.verifyToken(parts.join("."), NOW), null); // başka işletme kimliği: imza tutmaz
  assert.equal(flowtoken.verifyToken(flowtoken.makeToken(e.id, PHONE, NOW, "baska-anahtar"), NOW), null);
  assert.equal(flowtoken.verifyToken("rastgele", NOW), null);
  assert.equal(e.call({ version: "3.0", action: "INIT", flow_token: "uydurma" }).status, 427);
  assert.equal(e.call({ version: "3.0", action: "INIT", flow_token: flowtoken.makeToken(e.id, PHONE, NOW, "baska") }).status, 427);
  assert.equal(e.call({ version: "3.0", action: "INIT", flow_token: flowtoken.makeToken(99999, PHONE, NOW) }).status, 427); // olmayan işletme
  assert.equal(e.call({ version: "3.0", action: "INIT", flow_token: t }).status, 200);
});

test("INIT: hizmetler, kapalı günler, randevu penceresi, personel gizli, kayıtlı ad dolu", () => {
  const e = env();
  db_.upsertCustomer(e.db, e.id, { key: PHONE, phone: PHONE, name: "Ali Veli" }, NOW);
  const r = e.call({ version: "3.0", action: "INIT", flow_token: e.token() });
  assert.equal(r.json.screen, "RANDEVU");
  const d = r.json.data;
  assert.deepEqual(d.hizmetler.map((h) => h.title), ["Saç kesimi", "Saç + sakal", "Boya"]);
  assert.equal(d.hizmetler[0].description, "30 dk · 300 TL");
  assert.equal(d.personel_gorunur, false);
  assert.equal(d.min_tarih, "2026-12-21");
  assert.equal(d.max_tarih, "2027-01-04"); // 14 gün
  assert.ok(d.kapali_tarihler.includes("2026-12-27")); // pazar kapalı
  assert.ok(d.kapali_tarihler.includes("2027-01-03"));
  assert.ok(!d.kapali_tarihler.includes("2026-12-22"));
  assert.equal(d.secili_hizmet, "");
  assert.equal(d.saatler[0].enabled, false); // önce hizmet
  assert.equal(d.ad, "Ali Veli");
  assert.equal(d.uyari_gorunur, false);
});

test("data_exchange: hizmet + gün seçilince boş saatler; dolu ve kapalı gün; boş saat yoksa uyarı", () => {
  const e = env();
  const t = e.token();
  const svc = e.svc[0];
  const r = e.call({ version: "3.0", action: "data_exchange", screen: "RANDEVU", flow_token: t, data: { islem: "hizmet", hizmet: String(svc.id), tarih: "2026-12-22", personel: "", ad: "" } });
  const d = r.json.data;
  assert.equal(d.secili_hizmet, String(svc.id));
  assert.equal(d.secili_tarih, "2026-12-22");
  assert.equal(d.saatler[0].id, "09:00");
  assert.equal(d.saatler.at(-1).id, "18:30");
  // bugün: en erken 1 saat sonrası (08:00 + 60 dk) ve çalışma saati 09:00
  const today = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "tarih", hizmet: String(svc.id), tarih: "2026-12-21" } }).json.data;
  assert.equal(today.saatler[0].id, "09:00");
  // 23 Aralık'ı tamamen doldur: o gün kapalı tarihlere girer, seçilirse ilk uygun güne geçer
  for (let m = 9 * 60; m < 19 * 60; m += 30) {
    const s = localToMs(2026, 12, 23, `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
    db_.bookAppointment(e.db, { businessId: e.id, serviceId: svc.id, phone: "90555" + m, name: "X", startMs: s, endMs: s + 30 * 60000, nowMs: NOW });
  }
  const full = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "tarih", hizmet: String(svc.id), tarih: "2026-12-23" } }).json.data;
  assert.ok(full.kapali_tarihler.includes("2026-12-23"));
  assert.notEqual(full.secili_tarih, "2026-12-23");
  // boş saat hiç yoksa: uyarı metni görünür
  e.db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(JSON.stringify({ 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }), e.id);
  const none = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "hizmet", hizmet: String(svc.id), tarih: "2026-12-22" } }).json.data;
  assert.equal(none.saat_yok, true);
  assert.equal(none.saat_yok_metni, "Bu gün boş saat yok, başka gün seçin.");
  assert.equal(none.saatler[0].enabled, false);
});

test("personel: seçtirme açık ve 2+ personel varsa görünür (ilk seçenek Farketmez); personelin izin günü kapalı", () => {
  const e = env({ staff: ["Ahmet", "Mehmet"], ask: true });
  staffMod.updateStaff(e.db, e.id, e.ids.Mehmet, { name: "Mehmet", offWeekdays: [2] }, NOW);
  const t = e.token();
  const init = e.call({ version: "3.0", action: "INIT", flow_token: t }).json.data;
  assert.equal(init.personel_gorunur, true);
  assert.deepEqual(init.personeller.map((p) => p.title), ["Farketmez", "Ahmet", "Mehmet"]);
  const svc = e.svc[0];
  const m = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "personel", hizmet: String(svc.id), personel: String(e.ids.Mehmet), tarih: "2026-12-22" } }).json.data;
  assert.ok(m.kapali_tarihler.includes("2026-12-22")); // Mehmet salı izinli
  assert.equal(m.secili_personel, String(e.ids.Mehmet));
  // seçtirme kapalıysa görünmez
  const e2 = env({ staff: ["Ahmet", "Mehmet"] });
  assert.equal(e2.call({ version: "3.0", action: "INIT", flow_token: e2.token() }).json.data.personel_gorunur, false);
  // başka işletmenin personel kimliği yok sayılır
  const other = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "personel", hizmet: String(svc.id), personel: "99999", tarih: "2026-12-22" } }).json.data;
  assert.equal(other.secili_personel, "any");
});

test("devam -> özet -> onay: randevu kaydedilir, onay mesajı sohbete gider, form kapanır; BACK son seçimleri hatırlar", async () => {
  const e = env({ staff: ["Ahmet", "Mehmet"], ask: true });
  const t = e.token();
  const svc = e.svc[0];
  const sel = { hizmet: String(svc.id), personel: String(e.ids.Ahmet), tarih: "2026-12-22", saat: "14:00", ad: "Ayşe Kaya" };
  const oz = e.call({ version: "3.0", action: "data_exchange", screen: "RANDEVU", flow_token: t, data: { islem: "devam", ...sel } }).json;
  assert.equal(oz.screen, "OZET");
  assert.match(oz.data.ozet, /Saç kesimi/);
  assert.match(oz.data.ozet, /22 Aralık Salı/);
  assert.match(oz.data.ozet, /14:00/);
  assert.match(oz.data.ozet, /👤 Ahmet/);
  assert.equal(oz.data.onay_aktif, true);
  const back = e.call({ version: "3.0", action: "BACK", screen: "OZET", flow_token: t }).json;
  assert.equal(back.screen, "RANDEVU");
  assert.equal(back.data.secili_saat, "14:00");
  assert.equal(back.data.ad, "Ayşe Kaya");
  const ok = e.call({ version: "3.0", action: "data_exchange", screen: "OZET", flow_token: t, data: { islem: "onayla", ...oz.data } }).json;
  assert.equal(ok.screen, "SUCCESS");
  assert.equal(ok.data.extension_message_response.params.flow_token, t);
  const [a] = e.appts();
  assert.equal(a.staff_id, e.ids.Ahmet);
  assert.equal(a.customer_phone, PHONE);
  assert.equal(a.customer_name, "Ayşe Kaya");
  assert.equal(a.start_ms, localToMs(2026, 12, 22, "14:00"));
  await new Promise((r) => setImmediate(r));
  assert.equal(e.sent.length, 1);
  assert.equal(e.sent[0].pnid, PNID);
  assert.equal(e.sent[0].to, PHONE);
  assert.match(e.sent[0].text, /✅ Randevunuz oluşturuldu!/);
  assert.match(e.sent[0].text, /👤 Ahmet/);
  assert.equal(db_.getSession(e.db, e.id, PHONE).state, "menu");
  assert.ok(e.logs.every((l) => !l.includes(PHONE))); // telefon kayda yazılmaz
});

test("onayda çift randevu koruması: saat bu arada dolduysa özette hata, onay kapalı; Farketmez boş personele verir", () => {
  const e = env();
  const svc = e.svc[0];
  const sel = { islem: "onayla", hizmet: String(svc.id), personel: "any", tarih: "2026-12-22", saat: "10:00", ad: "Can" };
  assert.equal(e.call({ version: "3.0", action: "data_exchange", flow_token: e.token("905550000001"), data: sel }).json.screen, "SUCCESS");
  const second = e.call({ version: "3.0", action: "data_exchange", flow_token: e.token("905550000002"), data: sel }).json;
  assert.equal(second.screen, "OZET");
  assert.equal(second.data.hata_gorunur, true);
  assert.match(second.data.hata, /az önce doldu/);
  assert.equal(second.data.onay_aktif, false);
  assert.equal(e.appts().length, 1);
  // devamda dolu saat: ilk ekranda uyarı
  const dv = e.call({ version: "3.0", action: "data_exchange", flow_token: e.token("905550000003"), data: { ...sel, islem: "devam" } }).json;
  assert.equal(dv.screen, "RANDEVU");
  assert.equal(dv.data.uyari_gorunur, true);
  assert.ok(!dv.data.saatler.some((s) => s.id === "10:00"));

  // personelli: aynı saate iki farklı personel (Farketmez), üçüncüsü olmaz
  const p = env({ staff: ["Ahmet", "Mehmet"] });
  const ps = { islem: "onayla", hizmet: String(p.svc[0].id), personel: "any", tarih: "2026-12-22", saat: "10:00", ad: "Can" };
  assert.equal(p.call({ version: "3.0", action: "data_exchange", flow_token: p.token("905550000001"), data: ps }).json.screen, "SUCCESS");
  assert.equal(p.call({ version: "3.0", action: "data_exchange", flow_token: p.token("905550000002"), data: ps }).json.screen, "SUCCESS");
  assert.equal(p.call({ version: "3.0", action: "data_exchange", flow_token: p.token("905550000003"), data: ps }).json.screen, "OZET");
  assert.deepEqual(p.appts().map((a) => a.staff_id).sort(), [p.ids.Ahmet, p.ids.Mehmet].sort());
});

test("form: aktif randevu sınırı, askıdaki işletme, hata bildirimi, eksik ad", () => {
  const e = env();
  const svc = e.svc[0];
  for (const [i, h] of ["10:00", "11:00", "12:00"].entries()) {
    const s = localToMs(2026, 12, 22, h);
    db_.bookAppointment(e.db, { businessId: e.id, serviceId: svc.id, phone: PHONE, name: "A", startMs: s, endMs: s + 30 * 60000, nowMs: NOW + i });
  }
  const t = e.token();
  const init = e.call({ version: "3.0", action: "INIT", flow_token: t }).json.data;
  assert.equal(init.uyari_gorunur, true);
  assert.match(init.uyari, /3 aktif randevunuz var/);
  const c = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { islem: "onayla", hizmet: String(svc.id), tarih: "2026-12-23", saat: "10:00", ad: "A" } }).json;
  assert.equal(c.screen, "RANDEVU");
  assert.equal(e.appts().length, 3);
  const ack = e.call({ version: "3.0", action: "data_exchange", flow_token: t, data: { error: "INVALID_SCREEN", error_message: "x" } }).json;
  assert.deepEqual(ack, { data: { acknowledged: true } });
  const noName = e.call({ version: "3.0", action: "data_exchange", flow_token: e.token("905550000009"), data: { islem: "devam", hizmet: String(svc.id), tarih: "2026-12-23", saat: "10:00", ad: "  " } }).json;
  assert.equal(noName.screen, "RANDEVU");
  assert.match(noName.data.error_message, /adınızı/);
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  const blocked = e.call({ version: "3.0", action: "data_exchange", flow_token: e.token("905550000010"), data: { islem: "onayla", hizmet: String(svc.id), tarih: "2026-12-23", saat: "11:00", ad: "B" } }).json;
  assert.equal(blocked.screen, "RANDEVU");
  assert.match(blocked.data.uyari, /online randevu alınamıyor/);
  assert.equal(e.appts().length, 3);
});

test("Flow JSON: sürüm, data_api_version 4.0, ekranlar, yönlendirme, sektöre göre personel etiketi", () => {
  const j = flows.buildFlowJson({ sector: "halisaha" });
  assert.equal(j.version, flows.FLOW_JSON_VERSION);
  assert.equal(j.data_api_version, "4.0");
  assert.deepEqual(j.routing_model, { RANDEVU: ["OZET"], OZET: [] });
  const [s1, s2] = j.screens;
  const kinds = s1.layout.children.map((c) => c.type);
  assert.deepEqual(kinds, ["TextBody", "ChipsSelector", "Dropdown", "Dropdown", "CalendarPicker", "ChipsSelector", "Dropdown", "TextBody", "TextInput", "Footer"]); // hizmet ve saat: kutucuk + açılır liste
  assert.equal(s1.layout.children[3].label, "Saha");
  assert.equal(s1.layout.children[4]["unavailable-dates"], "${data.kapali_tarihler}");
  assert.equal(s2.terminal, true);
  assert.equal(s2.refresh_on_back, true);
  assert.equal(s2.layout.children.at(-1).label, "Randevuyu onayla");
  for (const sc of j.screens) for (const [k, v] of Object.entries(sc.data)) assert.ok("__example__" in v, `${sc.id}.${k}`);
  assert.equal(flows.buildFlowJson({}).screens[0].layout.children[3].label, "Personel");
});

test("bot: Flow'u olan işletmede 'Randevu al' formu açar (taslakta mode draft), yoksa eski akış; nfm_reply cevapsız", async () => {
  const e = env();
  const business = () => db_.getBusinessByPhoneNumberId(e.db, PNID);
  const say = (text, replyId = null) => handleMessage(e.db, { business: business(), phone: PHONE, name: "Ali", text, replyId, nowMs: NOW });
  // Flow yok: eski liste
  say("merhaba");
  const plain = say("", "m:book");
  assert.equal(plain[0].kind, "list");
  // taslak Flow
  flows.setFlow(e.db, e.id, { flowId: "777000111", status: "draft", nowMs: NOW });
  say("menü");
  const [f] = say("", "m:book");
  assert.ok(isFlow(f));
  assert.equal(f.button, "📅 Randevu al");
  assert.equal(f.fallback.kind, "list");
  assert.match(String(f), /Saç kesimi/); // yedek düz metin
  const obj = flowObject(f);
  assert.equal(obj.type, "flow");
  assert.equal(obj.action.parameters.flow_id, "777000111");
  assert.equal(obj.action.parameters.mode, "draft");
  assert.equal(obj.action.parameters.flow_action, "data_exchange");
  assert.ok(flowtoken.verifyToken(obj.action.parameters.flow_token, NOW).customerKey === PHONE);
  // form gönderildikten sonra müşteri yazarak devam edebilir (düğmeli akış)
  assert.match(String(say("saç kesimi")), /Hangi gün|gün/i);
  // "randevu almak istiyorum" da formu açar; gün/saat ipucu varsa eski akış
  say("menü");
  assert.ok(isFlow(say("randevu almak istiyorum")[0]));
  say("menü");
  assert.ok(!isFlow(say("yarın 15:00 saç kesimi")[0]));
  // yayınlanmış Flow: mode yok
  flows.setFlow(e.db, e.id, { flowId: "777000111", status: "published", nowMs: NOW });
  say("menü");
  assert.equal(flowObject(say("", "m:book")[0]).action.parameters.mode, undefined);
  // Flow tamamlandı mesajı (nfm_reply) cevapsız kalır
  const msgs = wa.extractMessages({ entry: [{ changes: [{ value: { metadata: { phone_number_id: PNID }, messages: [{ id: "w1", from: PHONE, type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: "{}" } } }] } }] }] });
  assert.equal(msgs[0].flowReply, true);
  assert.deepEqual(yon.inboundReplies(e.db, business(), msgs[0], NOW), []);
});

test("gönderim: Flow mesajı gönderilemezse düğmeli/listeli yedek gider", async () => {
  const e = env();
  flows.setFlow(e.db, e.id, { flowId: "777000111", status: "draft", nowMs: NOW });
  const [f] = handleMessage(e.db, { business: db_.getBusinessByPhoneNumberId(e.db, PNID), phone: PHONE, name: "Ali", text: "", replyId: "m:book", nowMs: NOW });
  const bodies = [];
  const orig = global.fetch;
  global.fetch = async (url, o) => {
    const b = JSON.parse(o.body);
    bodies.push(b);
    return { ok: b.interactive.type !== "flow", status: b.interactive.type === "flow" ? 400 : 200, text: async () => "hata" };
  };
  try {
    assert.equal(await wa.sendText("tok", PNID, PHONE, f), true);
  } finally {
    global.fetch = orig;
  }
  assert.deepEqual(bodies.map((b) => b.interactive.type), ["flow", "list"]);
});
