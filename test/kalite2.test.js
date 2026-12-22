// Hata düzeltmeleri (kalite 2): personel saatleri işletme saatlerine sığar, askıdaki işletmenin hatırlatmaları
// "başarısız" kalmaz, form çift onay koruması SQLite'ta, geçmiş randevu iptal edilemez, kayıtlarda kişisel veri yok.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const reminders = require("../src/reminders");
const flows = require("../src/flows");
const flowtoken = require("../src/flowtoken");
const yon = require("../src/yonetim");
const wa = require("../src/whatsapp");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");
const { createPanel } = require("../src/panel/router");
const auth = require("../src/panel/auth");
const { localToMs, startOfLocalDay, fmtTime } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const DAY = 24 * 3600 * 1000;
const TOMORROW = startOfLocalDay(NOW) + DAY; // Salı
const PNID = "123456";
const PHONE = "905551112233";
const PASSWORD = "cok-gizli-sifre-123";

function base({ hours } = {}) {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  yon.migrate(db);
  flows.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID, "Kuaför A");
  if (hours) db.prepare("UPDATE businesses SET hours_json = ? WHERE id = ?").run(JSON.stringify(hours), id);
  const business = () => db_.getBusinessByPhoneNumberId(db, PNID);
  const svc = db_.getServices(db, id);
  return { db, id, business, svc };
}

// ---- a) Personel saatleri işletme saatlerinin dışına çıkamaz
test("a) personelin kayıtlı saati işletme saatini aşsa da boş saatler işletme saatleriyle kırpılır", () => {
  const { db, id, business, svc } = base();
  // Eski kayıt ya da sonradan daralan işletme saati: personel 07:00-22:00, işletme Salı 09:00-19:00
  const wide = { 0: [["07:00", "22:00"]], 1: [["07:00", "22:00"]], 2: [["07:00", "22:00"]], 3: [], 4: [], 5: [], 6: [] };
  staffMod.addStaff(db, id, { name: "Ahmet", hours: wide }, NOW);
  const slots = freeSlotsForDay(db, business(), svc[0], TOMORROW, NOW);
  assert.ok(slots.length > 0);
  assert.equal(fmtTime(slots[0]), "09:00");
  assert.equal(fmtTime(slots[slots.length - 1]), "18:30"); // 30 dk hizmet 19:00'da biter
  // İşletme Pazar kapalı: personelin Pazar saatleri olsa da randevu yok
  const sunday = startOfLocalDay(NOW) + 6 * DAY;
  assert.deepEqual(freeSlotsForDay(db, business(), svc[0], sunday, NOW), []);
});

test("a) iki aralıklı işletme saati: personel saati her aralıkla ayrı ayrı kesişir", () => {
  const hours = { 0: [], 1: [], 2: [["09:00", "12:00"], ["14:00", "18:00"]], 3: [], 4: [], 5: [], 6: [] };
  const { db, id, business, svc } = base({ hours });
  staffMod.addStaff(db, id, { name: "Ahmet", hours: { 2: [["10:00", "15:00"]] } }, NOW);
  const r = staffMod.staffRangesForDay(staffMod.listStaff(db, id)[0], business(), TOMORROW);
  assert.deepEqual(r, [["10:00", "12:00"], ["14:00", "15:00"]]);
  const times = freeSlotsForDay(db, business(), svc[0], TOMORROW, NOW).map(fmtTime);
  assert.ok(!times.includes("12:00") && !times.includes("13:30"));
  assert.ok(times.includes("11:30") && times.includes("14:30"));
});

test("a) gece yarısı kapanışı (24:00) kırpmada korunur", () => {
  const hours = { 0: [], 1: [], 2: [["10:00", "24:00"]], 3: [], 4: [], 5: [], 6: [] };
  const { db, id, business } = base({ hours });
  staffMod.addStaff(db, id, { name: "Saha 1", hours: { 2: [["18:00", "24:00"]] } }, NOW);
  assert.deepEqual(staffMod.staffRangesForDay(staffMod.listStaff(db, id)[0], business(), TOMORROW), [["18:00", "24:00"]]);
});

// ---- b) Askıdaki işletmenin hatırlatmaları
function remindersEnv() {
  const e = base();
  const START = localToMs(2026, 12, 22, "14:00");
  const apptId = db_.bookAppointment(e.db, { businessId: e.id, serviceId: e.svc[0].id, phone: PHONE, name: "Ali", startMs: START, endMs: START + 30 * 60000, nowMs: START - 3 * DAY });
  reminders.touchInbound(e.db, e.id, PHONE, START - 23 * 3600 * 1000);
  const sent = [];
  const sender = { text: async (...a) => (sent.push(a), true), template: async (...a) => (sent.push(a), true) };
  const row = (kind) => e.db.prepare("SELECT result FROM reminders_sent WHERE appointment_id = ? AND kind = ?").get(apptId, kind);
  const run = (t) => reminders.runReminders(e.db, t, sender, { template: "sablon", isBlocked: yon.isBlocked });
  return { ...e, START, apptId, sent, row, run };
}

test("b) askıdaki işletme: hatırlatma gönderilmez ve 'failed' kalmaz; işletme açılınca gelecekteki randevuya gider", async () => {
  const e = remindersEnv();
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  await e.run(e.START - 23 * 3600 * 1000);
  assert.equal(e.sent.length, 0);
  assert.equal(e.row("24h").result, "paused");
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  await e.run(e.START - 22 * 3600 * 1000);
  assert.equal(e.sent.length, 1);
  assert.equal(e.row("24h").result, "sent");
});

test("b) işletme açıldığında randevu saati geçmişse bekleyen hatırlatma 'skipped' olur, gönderilmez", async () => {
  const e = remindersEnv();
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  await e.run(e.START - 23 * 3600 * 1000);
  await e.run(e.START - 3600 * 1000); // 2 saatlik de askıda
  assert.equal(e.row("2h").result, "paused");
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  await e.run(e.START + 3600 * 1000);
  assert.equal(e.sent.length, 0);
  assert.equal(e.row("24h").result, "skipped");
  assert.equal(e.row("2h").result, "skipped");
});

test("b) 24 saatlik hatırlatmanın zamanı geçtiyse açılışta atlanır, 2 saatlik zamanında gider", async () => {
  const e = remindersEnv();
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  await e.run(e.START - 23 * 3600 * 1000);
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  await e.run(e.START - 90 * 60000); // 2 saatten az kaldı: 24 saatlik artık anlamsız
  assert.equal(e.row("24h").result, "skipped");
  assert.equal(e.row("2h").result, "sent");
  assert.equal(e.sent.length, 1);
});

test("b) eski sürümde askı yüzünden 'failed' yazılmış hatırlatma da açılınca yeniden denenir", async () => {
  const e = remindersEnv();
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.id);
  e.db.prepare("INSERT INTO reminders_sent (appointment_id, kind, result, sent_ms) VALUES (?, '24h', 'failed', ?)").run(e.apptId, e.START - 23 * 3600 * 1000);
  await e.run(e.START - 22 * 3600 * 1000); // hâlâ askıda: 'paused' olarak işaretlenir
  assert.equal(e.row("24h").result, "paused");
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  await e.run(e.START - 21 * 3600 * 1000);
  assert.equal(e.row("24h").result, "sent");
});

test("b) denemesi biten işletme de askı gibi davranır; iptal edilen randevunun bekleyeni atlanır", async () => {
  const e = remindersEnv();
  e.db.prepare("UPDATE businesses SET status = 'deneme', trial_ends_ms = ? WHERE id = ?").run(NOW, e.id);
  await e.run(e.START - 23 * 3600 * 1000);
  assert.equal(e.row("24h").result, "paused");
  e.db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(e.apptId);
  e.db.prepare("UPDATE businesses SET status = 'aktif' WHERE id = ?").run(e.id);
  await e.run(e.START - 22 * 3600 * 1000);
  assert.equal(e.row("24h").result, "skipped");
  assert.equal(e.sent.length, 0);
});

// ---- c) Form çift onay koruması SQLite'ta
const KEYS = flows.loadKeys(fs.mkdtempSync(path.join(os.tmpdir(), "kalite2-")));
flowtoken.configure(KEYS.tokenSecret);

function formEnv() {
  const e = base();
  const clock = { t: NOW };
  const make = () => flows.createEndpoint({ db: e.db, privateKey: KEYS.privateKey, appSecret: "s", now: () => clock.t, isBlocked: yon.isBlocked, send: async () => true, log: () => {} });
  let ep = make();
  const token = flowtoken.makeToken(e.id, PHONE, NOW);
  const call = (data) => {
    const enc = flows.encryptRequest({ version: "3.0", action: "data_exchange", screen: "OZET", flow_token: token, data }, crypto.createPublicKey(KEYS.publicPem));
    const raw = Buffer.from(JSON.stringify(enc.body));
    const r = ep.handleRaw(raw, "sha256=" + crypto.createHmac("sha256", "s").update(raw).digest("hex"));
    return flows.decryptResponse(r.body, enc.aesKey, enc.iv);
  };
  const confirm = () => call({ islem: "onayla", hizmet: String(e.svc[0].id), personel: "any", tarih: "2026-12-22", saat: "10:00", ad: "Can Test" });
  const appts = () => e.db.prepare("SELECT * FROM appointments WHERE status = 'confirmed'").all();
  return { ...e, clock, confirm, appts, restart: () => (ep = make()), token };
}

test("c) aynı onay, süreç yeniden başlasa da ikinci randevu açmaz (koruma veritabanında)", () => {
  const e = formEnv();
  const r1 = e.confirm();
  assert.equal(r1.screen, "SUCCESS");
  e.restart();
  const r2 = e.confirm();
  assert.equal(r2.screen, "SUCCESS");
  assert.equal(r2.data.extension_message_response.params.randevu, r1.data.extension_message_response.params.randevu);
  assert.equal(e.appts().length, 1);
  const row = e.db.prepare("SELECT * FROM flow_confirmations").get();
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes(e.token), "flow_token düz hali saklanmaz");
});

test("c) koruma 23 saat sonra da geçerli; 24 saati geçen kayıtlar yeni onayda silinir", () => {
  const e = formEnv();
  const r1 = e.confirm();
  e.clock.t = NOW + 23 * 3600 * 1000;
  const again = e.confirm(); // aynı token hâlâ geçerli: önceki randevu döner
  assert.equal(again.data.extension_message_response.params.randevu, r1.data.extension_message_response.params.randevu);
  // 24 saati geçmiş eski bir kayıt (başka bir formdan) yeni onayda temizlenir
  e.db.prepare("INSERT INTO flow_confirmations (token_hash, sel_key, business_id, appointment_id, created_ms) VALUES ('eski', 'x', ?, 999, ?)").run(e.id, NOW - 25 * 3600 * 1000);
  e.db.prepare("UPDATE appointments SET status = 'cancelled'").run();
  assert.equal(e.confirm().screen, "SUCCESS");
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM flow_confirmations WHERE token_hash = 'eski'").get().n, 0);
});

test("c) önceki randevu iptal edildiyse aynı onay yeni randevu açabilir", () => {
  const e = formEnv();
  const r1 = e.confirm();
  e.db.prepare("UPDATE appointments SET status = 'cancelled'").run();
  const r2 = e.confirm();
  assert.equal(r2.screen, "SUCCESS");
  assert.notEqual(r2.data.extension_message_response.params.randevu, r1.data.extension_message_response.params.randevu);
});

// ---- d) Başlama saati geçmiş randevu iptal edilemez
test("d) bot: onay beklerken randevu saati geçerse iptal edilmez, nazik mesaj", () => {
  const { db, id, svc } = base();
  const start = localToMs(2026, 12, 21, "08:20"); // panelden elle eklenmiş yakın randevu
  db_.bookAppointment(db, { businessId: id, serviceId: svc[0].id, phone: PHONE, name: "Ali", startMs: start, endMs: start + 30 * 60000, nowMs: NOW });
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  const say = (text, t) => handleMessage(db, { business, phone: PHONE, name: "Ali", text, nowMs: t }).join("\n");
  say("iptal", NOW);
  assert.match(say("1", NOW), /iptal edilsin mi/);
  const r = say("evet", start + 5 * 60000); // müşteri randevu başladıktan sonra onayladı
  assert.match(r, /saati geçtiği için/);
  assert.equal(db.prepare("SELECT status FROM appointments").get().status, "confirmed");
});

test("d) db.cancelAppointment geçmiş randevuyu iptal etmez", () => {
  const { db, id, svc } = base();
  const start = localToMs(2026, 12, 21, "10:00");
  const a = db_.bookAppointment(db, { businessId: id, serviceId: svc[0].id, phone: PHONE, startMs: start, endMs: start + 30 * 60000, nowMs: NOW });
  assert.equal(db_.cancelAppointment(db, id, PHONE, a, start), false);
  assert.equal(db_.cancelAppointment(db, id, PHONE, a, start - 1), true);
});

// ---- Panel yardımcıları
class Client {
  constructor(baseUrl) { this.base = baseUrl; this.jar = {}; }
  async req(method, p, form) {
    const headers = {};
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const res = await fetch(this.base + p, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/Max-Age=0/.test(c) || !nv.slice(i + 1)) delete this.jar[nv.slice(0, i)];
      else this.jar[nv.slice(0, i)] = nv.slice(i + 1);
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  }
  get(p) { return this.req("GET", p); }
  async submit(page, action, form) {
    const m = /name="csrf" value="([0-9a-f]+)"/.exec((await this.get(page)).text);
    assert.ok(m, `csrf yok: ${page}`);
    return this.req("POST", action, { ...form, csrf: m[1] });
  }
}

async function panelEnv() {
  const e = base();
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(e.db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const c = new Client(`http://127.0.0.1:${server.address().port}`);
  const r = await c.req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(e.id), email: "sahip@ornek.com", password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return { ...e, clock, logs, panel, c, close: () => new Promise((res) => server.close(res)) };
}

function staffForm(extra = {}) {
  const f = { name: "Ahmet", description: "", sort: "0", own_hours: "1", off_dates: "" };
  for (let d = 0; d < 7; d++) Object.assign(f, { [`closed_${d}`]: "1" });
  return { ...f, ...extra };
}

test("a) panel: personel saati işletme saatinin dışına taşarsa Türkçe hata, kayıt yapılmaz", async () => {
  const env = await panelEnv();
  try {
    // İşletme Salı 09:00-19:00 (demo); personel 08:00-19:00 isteniyor
    const bad = staffForm({ closed_2: "", a1_2: "08:00", b1_2: "19:00" });
    const r = await env.c.submit("/panel/personel/yeni", "/panel/personel/yeni", bad);
    assert.equal(r.status, 400);
    assert.match(r.text, /Salı: personelin saatleri işletmenin çalışma saatleri içinde olmalı \(09:00–19:00\)/);
    assert.equal(staffMod.listStaff(env.db, env.id).length, 0);
    // İşletmenin kapalı olduğu gün (Pazar) personel çalışamaz
    const sun = await env.c.submit("/panel/personel/yeni", "/panel/personel/yeni", staffForm({ closed_0: "", a1_0: "10:00", b1_0: "14:00" }));
    assert.equal(sun.status, 400);
    assert.match(sun.text, /Pazar: işletme bu gün kapalı/);
    // İçeride kalan saat kabul edilir
    const ok = await env.c.submit("/panel/personel/yeni", "/panel/personel/yeni", staffForm({ closed_2: "", a1_2: "10:00", b1_2: "18:00" }));
    assert.equal(ok.status, 303);
    assert.equal(staffMod.listStaff(env.db, env.id).length, 1);
  } finally {
    await env.close();
  }
});

test("d) panel: başlamış randevu iptal edilemez, bağlantı gösterilmez", async () => {
  const env = await panelEnv();
  try {
    const start = localToMs(2026, 12, 21, "10:00");
    const a = db_.bookAppointment(env.db, { businessId: env.id, serviceId: env.svc[0].id, phone: PHONE, name: "Ali", startMs: start, endMs: start + 30 * 60000, nowMs: NOW });
    env.clock.t = start + 10 * 60000; // randevu devam ediyor
    const g = await env.c.get(`/panel/randevular/${a}/iptal`);
    assert.equal(g.status, 303);
    assert.equal(g.location, "/panel/randevular?m=iptal_gecmis");
    const detail = await env.c.get(`/panel/randevular/${a}`);
    assert.doesNotMatch(detail.text, /\/iptal"/);
    const flash = await env.c.get("/panel/randevular?m=iptal_gecmis&v=liste");
    assert.match(flash.text, /Başlama saati geçmiş randevular iptal edilemez/);
    assert.equal(env.db.prepare("SELECT status FROM appointments WHERE id = ?").get(a).status, "confirmed");
  } finally {
    await env.close();
  }
});

// ---- e) Kayıtlar (KVKK)
test("e) panel kurulum bağlantısının anahtarı kayda yazılmaz; bağlantı 600 izinli dosyaya yazılır", () => {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, PNID);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kurulum-"));
  const logs = [];
  const panel = createPanel(db, { log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test", setupLinkDir: dir });
  assert.ok(panel.setupToken);
  assert.ok(!logs.join("\n").includes(panel.setupToken));
  assert.ok(logs.some((l) => /Panel kurulum bağlantısı oluşturuldu/.test(l)));
  const file = path.join(dir, "panel-kurulum-baglantisi.txt");
  assert.ok(fs.readFileSync(file, "utf8").includes(panel.setupToken));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("e) Meta hata gövdesinden yalnızca kod ve mesaj kayda yazılır", () => {
  const body = JSON.stringify({ error: { message: "Recipient phone number not in allowed list", type: "OAuthException", code: 131030, error_data: { details: "+905551112233 numarası" }, fbtrace_id: "Abc" } });
  const s = wa.metaErrorSummary(400, body);
  assert.match(s, /131030/);
  assert.match(s, /Recipient phone number not in allowed list/);
  assert.ok(!s.includes("905551112233") && !s.includes("fbtrace"));
  assert.equal(wa.metaErrorSummary(502, "<html>gateway</html>"), "HTTP 502");
});

test("e) gelen mesaj kaydı: yalnızca tür, uzunluk ve maskeli gönderen", () => {
  const line = wa.inboundLogLine({ type: "text", text: "Yarın 15:00 saç kesimi lütfen", from: PHONE });
  assert.ok(!line.includes("saç kesimi"));
  assert.match(line, /text/);
  assert.match(line, /29 karakter/);
  assert.ok(line.includes(require("../src/notify").maskPhone(PHONE)));
  assert.ok(!line.includes(PHONE));
});

test("e) hız sınırı kayıtlarında IP kısaltılır", () => {
  assert.equal(auth.maskIp("203.0.113.57"), "203.0.113.x");
  assert.equal(auth.maskIp("::ffff:203.0.113.57"), "203.0.113.x");
  assert.equal(auth.maskIp("2001:db8:85a3:8d3:1319:8a2e:370:7348"), "2001:db8:85a3:x");
  assert.equal(auth.maskIp("2001:db8::1"), "2001:db8:0:x");
  assert.equal(auth.maskIp(""), "bilinmiyor");
});

test("e) giriş sınırı kaydında tam IP yok", async () => {
  const env = await panelEnv();
  try {
    const ip = "198.51.100.23";
    for (let i = 0; i < 7; i++) {
      const c = new Client(env.c.base);
      const g = await c.req("GET", "/panel/giris");
      const m = /name="csrf" value="([0-9a-f]+)"/.exec(g.text);
      await fetch(env.c.base + "/panel/giris", {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, cookie: Object.entries(c.jar).map(([k, v]) => `${k}=${v}`).join("; ") },
        body: new URLSearchParams({ csrf: m[1], email: "sahip@ornek.com", password: "yanlis-sifre-123" }).toString(),
      });
    }
    const all = env.logs.join("\n");
    assert.match(all, /198\.51\.100\.x/);
    assert.ok(!all.includes(ip));
  } finally {
    await env.close();
  }
});
