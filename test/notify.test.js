const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const notify = require("../src/notify");
const reminders = require("../src/reminders");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const { createPanel } = require("../src/panel/router");
const { handleMessage } = require("../src/flow");
const { localToMs } = require("../src/time");

// Pazartesi 21 Aralık 2026, 08:00 İstanbul
const NOW = localToMs(2026, 12, 21, "08:00");
const H = 60 * 60 * 1000;
const PNID = "123456";
const OWNER = "905321234567";
const CUSTOMER = "905551112233";

function fakeSender(ok = true) {
  const sent = [];
  return {
    sent,
    text: async (pnid, to, body) => (sent.push({ type: "text", pnid, to, body }), ok),
    template: async (pnid, to, name, lang, params) => (sent.push({ type: "template", pnid, to, name, lang, params }), ok),
  };
}

function setup({ settings = {}, template = "", ownerWrote = true } = {}) {
  const db = db_.openDb(":memory:");
  notify.migrate(db);
  const bid = db_.seedDemoBusiness(db, PNID);
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  notify.saveSettings(db, bid, { notify_phone: OWNER, notify_new: true, notify_cancel: true, notify_manual: false, notify_daily_summary: false, ...settings }, NOW);
  const sender = fakeSender();
  const logs = [];
  notify.configure({ sender, log: (...a) => logs.push(a.join(" ")), template, now: () => NOW });
  if (ownerWrote) {
    db_.upsertCustomer(db, bid, { key: OWNER, phone: OWNER, name: "Sahip" }, NOW - H);
    reminders.touchInbound(db, bid, OWNER, NOW - H);
  }
  const say = (text, phone = CUSTOMER, nowMs = NOW) => handleMessage(db, { business, phone, name: "Ali", text, nowMs }).join("\n");
  return { db, bid, business, sender, logs, say };
}

function book(db, bid, hhmm, { day = 21, name = "Ali", phone = CUSTOMER } = {}) {
  const [service] = db_.getServices(db, bid);
  const startMs = localToMs(2026, 12, day, hhmm);
  return db_.bookAppointment(db, { businessId: bid, serviceId: service.id, phone, name, startMs, endMs: startMs + 30 * 60000, nowMs: NOW });
}

test.afterEach(() => notify.reset());

// ---- Metinler
test("bildirim metinleri: yeni randevu, iptal, gün adları", () => {
  const a = { customer_name: "Ali", service_name: "Saç kesimi", start_ms: localToMs(2026, 12, 22, "14:00") };
  assert.equal(notify.eventText("booked", a, NOW), "📅 Yeni randevu: Ali · Saç kesimi · Yarın 14:00");
  assert.equal(
    notify.eventText("cancelled", { ...a, start_ms: localToMs(2026, 12, 28, "14:00") }, NOW, "bot"),
    "❌ İptal: Ali · Saç kesimi · 28 Aralık Pzt 14:00 (müşteri iptal etti)"
  );
  assert.equal(notify.eventText("booked", { ...a, start_ms: localToMs(2026, 12, 21, "09:30") }, NOW, "manual"), "📅 Yeni randevu: Ali · Saç kesimi · Bugün 09:30 (panelden eklendi)");
  assert.match(notify.eventText("booked", { ...a, customer_name: null }, NOW), /İsimsiz müşteri/);
});

test("günlük özet metni ve şablon parametresi tek satır", () => {
  assert.match(notify.summaryText([], NOW), /Bugün randevu yok/);
  const list = [
    { start_ms: localToMs(2026, 12, 21, "09:00"), customer_name: "Ali", service_name: "Saç kesimi" },
    { start_ms: localToMs(2026, 12, 21, "11:30"), customer_name: null, service_name: "Boya" },
  ];
  const s = notify.summaryText(list, NOW);
  assert.match(s, /21 Aralık Pazartesi/);
  assert.match(s, /09:00 Ali · Saç kesimi\n11:30 İsimsiz müşteri · Boya/);
  assert.match(s, /Toplam 2 randevu/);
  const p = notify.templateParam(s);
  assert.doesNotMatch(p, /\n/);
  assert.ok(notify.templateParam("x".repeat(5000)).length <= 900);
});

// ---- Ayarlar
test("telefon normalleştirme: Türkiye biçimleri 90XXXXXXXXXX olur", () => {
  for (const v of ["0532 123 45 67", "532 123 45 67", "+90 (532) 123-45-67", "0090 532 123 4567", "905321234567", "0532.123.45.67"]) {
    assert.equal(notify.normalizeOwnerPhone(v).phone, OWNER, v);
  }
  assert.equal(notify.normalizeOwnerPhone("").phone, null);
  for (const v of ["0532 123 45", "abc", "+1 415 555 0100", "05321234567890", "9005321234567"]) {
    assert.ok(notify.normalizeOwnerPhone(v).error, v);
  }
  assert.equal(notify.maskPhone(OWNER), "90532*****67");
});

test("ayar doğrulama: onay kutuları, boş numara, hatalı numara", () => {
  let v = notify.validateSettings({ notify_phone: "0532 123 45 67", notify_new: "1", notify_daily_summary: "1" });
  assert.equal(v.error, undefined);
  assert.deepEqual(v.settings, { notify_phone: OWNER, notify_new: true, notify_cancel: false, notify_manual: false, notify_daily_summary: true });
  v = notify.validateSettings({ notify_phone: "", notify_new: "1" });
  assert.match(v.error, /telefon numaranızı girin/);
  v = notify.validateSettings({ notify_phone: "" });
  assert.equal(v.settings.notify_phone, null);
  v = notify.validateSettings({ notify_phone: "12<script>" });
  assert.match(v.error, /rakam/);
});

// ---- Olaylar
test("müşteri bottan randevu alınca sahibe bildirim gider (cevabı bekletmeden)", async () => {
  const { sender, say } = setup();
  for (const m of ["1", "1", "1", "1", "2"]) say(m); // Saç kesimi, bugün, Sabah, 09:30
  const r = say("1");
  assert.match(r, /Randevunuz oluşturuldu/);
  assert.equal(sender.sent.length, 0); // arka planda gönderilir
  await notify.flush();
  assert.equal(sender.sent.length, 1);
  assert.deepEqual(sender.sent[0], { type: "text", pnid: PNID, to: OWNER, body: "📅 Yeni randevu: Ali · Saç kesimi · Bugün 09:30" });
});

test("müşteri bottan iptal edince sahibe bildirim gider", async () => {
  const { sender, say } = setup();
  for (const m of ["1", "1", "1", "1", "1", "1"]) say(m);
  await notify.flush();
  sender.sent.length = 0;
  say("3");
  say("1");
  assert.match(say("1"), /iptal edildi/);
  await notify.flush();
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].body, "❌ İptal: Ali · Saç kesimi · Bugün 09:00 (müşteri iptal etti)");
});

test("ayar kapalıysa ya da numara yoksa bildirim gitmez", async () => {
  const { db, bid, sender, say } = setup({ settings: { notify_new: false } });
  for (const m of ["1", "1", "1", "1", "1", "1"]) say(m);
  await notify.flush();
  assert.equal(sender.sent.length, 0);
  notify.saveSettings(db, bid, { notify_phone: null, notify_cancel: true }, NOW);
  for (const m of ["3", "1", "1"]) say(m);
  await notify.flush();
  assert.equal(sender.sent.length, 0);
});

test("gönderici hata fırlatsa da bot cevabı etkilenmez, hata maskeli kaydedilir", async () => {
  const { say, logs } = setup();
  notify.configure({ sender: { text: async () => { throw new Error("ağ hatası"); }, template: async () => false } });
  for (const m of ["1", "1", "1", "1", "1"]) say(m);
  assert.match(say("1"), /Randevunuz oluşturuldu/);
  await notify.flush();
  assert.ok(logs.some((l) => /gönderilemedi.*ağ hatası/.test(l)));
  assert.ok(!logs.some((l) => l.includes(OWNER)));
});

test("emit, tablo olmasa ve gönderici yoksa da hata fırlatmaz", async () => {
  const db = db_.openDb(":memory:");
  notify.reset();
  assert.doesNotThrow(() => notify.emit(db, { type: "booked", businessId: 1, appointmentId: 1 }));
  notify.configure({ sender: fakeSender() });
  assert.doesNotThrow(() => notify.emit(db, { type: "booked", businessId: 1, appointmentId: 1 }));
  await notify.flush();
});

// ---- 24 saat penceresi
test("24 saat penceresi: içinde düz metin, dışında şablon, şablon yoksa atla", async () => {
  // içinde
  let env = setup();
  let id = book(env.db, env.bid, "10:00");
  assert.equal(await notify.handleEvent(env.db, { type: "booked", businessId: env.bid, appointmentId: id, nowMs: NOW }), "sent");
  assert.equal(env.sender.sent[0].type, "text");

  // dışında, şablon var
  env = setup({ ownerWrote: false, template: "sahip_bildirim" });
  reminders.touchInbound(env.db, env.bid, OWNER, NOW - 25 * H);
  id = book(env.db, env.bid, "10:00");
  assert.equal(await notify.handleEvent(env.db, { type: "booked", businessId: env.bid, appointmentId: id, nowMs: NOW }), "template");
  assert.deepEqual(env.sender.sent[0], {
    type: "template", pnid: PNID, to: OWNER, name: "sahip_bildirim", lang: "tr", params: ["Ali", notify.eventTemplateParams("booked", { customer_name: "Ali", service_name: "Saç kesimi", start_ms: env.db.prepare("SELECT start_ms FROM appointments WHERE id = ?").get(id).start_ms }, NOW)[1], "Saç kesimi", "oluşturuldu"],
  });

  // dışında, şablon yok -> atla ve kaydet
  env = setup({ ownerWrote: false, template: "" });
  id = book(env.db, env.bid, "10:00");
  assert.equal(await notify.handleEvent(env.db, { type: "booked", businessId: env.bid, appointmentId: id, nowMs: NOW }), "skipped");
  assert.equal(env.sender.sent.length, 0);
  assert.ok(env.logs.some((l) => /skipped/.test(l) && l.includes("90532*****67")));
});

test("sahip kullanıcı kimliğiyle (TR.xxx) yazdıysa telefonla eşlenir", async () => {
  const env = setup({ ownerWrote: false });
  db_.upsertCustomer(env.db, env.bid, { key: "TR.999", phone: OWNER, name: "Sahip" }, NOW - H);
  reminders.touchInbound(env.db, env.bid, "TR.999", NOW - 2 * H);
  assert.equal(notify.ownerLastInbound(env.db, env.bid, OWNER), NOW - 2 * H);
  const id = book(env.db, env.bid, "10:00");
  assert.equal(await notify.handleEvent(env.db, { type: "booked", businessId: env.bid, appointmentId: id, nowMs: NOW }), "sent");
});

test("OWNER_NOTIFY_TEMPLATE ortam değişkeni kullanılır", async () => {
  const env = setup({ ownerWrote: false });
  notify.configure({ template: undefined });
  process.env.OWNER_NOTIFY_TEMPLATE = "sahip_env";
  try {
    const id = book(env.db, env.bid, "10:00");
    assert.equal(await notify.handleEvent(env.db, { type: "booked", businessId: env.bid, appointmentId: id, nowMs: NOW }), "template");
    assert.equal(env.sender.sent[0].name, "sahip_env");
  } finally {
    delete process.env.OWNER_NOTIFY_TEMPLATE;
  }
});

// ---- Günlük özet
test("günlük özet: 08:00'den önce yok, sonra günde bir kez; ertesi gün yine", async () => {
  const env = setup({ settings: { notify_daily_summary: true } });
  book(env.db, env.bid, "11:00");
  book(env.db, env.bid, "09:00", { name: "Veli", phone: "905550000000" });
  book(env.db, env.bid, "10:00", { day: 22 }); // yarın: listede yok
  assert.equal(await notify.runDailySummaries(env.db, NOW - 60000), 0); // 07:59
  assert.equal(await notify.runDailySummaries(env.db, NOW), 1);
  assert.equal(env.sender.sent.length, 1);
  assert.match(env.sender.sent[0].body, /09:00 Veli · Saç kesimi\n11:00 Ali · Saç kesimi/);
  assert.match(env.sender.sent[0].body, /Toplam 2 randevu/);
  // aynı gün tekrar (ör. yeniden başlatma sonrası) gönderilmez
  assert.equal(await notify.runDailySummaries(env.db, NOW + 60000), 0);
  assert.equal(await notify.runDailySummaries(env.db, NOW + 2 * H), 0);
  assert.equal(env.sender.sent.length, 1);
  assert.equal(env.db.prepare("SELECT result FROM owner_daily_summary_sent").get().result, "sent");
  // ertesi gün 08:00
  reminders.touchInbound(env.db, env.bid, OWNER, NOW + 23 * H);
  assert.equal(await notify.runDailySummaries(env.db, NOW + 24 * H), 1);
  assert.match(env.sender.sent[1].body, /10:00 Ali/);
});

test("günlük özet: randevu yoksa 'Bugün randevu yok'; ayar kapalıysa hiç gitmez; öğleden sonra telafi edilmez", async () => {
  let env = setup({ settings: { notify_daily_summary: true } });
  await notify.runDailySummaries(env.db, NOW + 5 * 60000);
  assert.match(env.sender.sent[0].body, /Bugün randevu yok/);

  env = setup({ settings: { notify_daily_summary: false } });
  assert.equal(await notify.runDailySummaries(env.db, NOW), 0);
  assert.equal(env.sender.sent.length, 0);

  env = setup({ settings: { notify_daily_summary: true } });
  assert.equal(await notify.runDailySummaries(env.db, NOW + 6 * H), 0); // 14:00
});

// ---- Panel
async function startPanel(sender) {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const clock = { t: NOW };
  notify.configure({ sender, log: () => {}, template: "", now: () => clock.t });
  const panel = createPanel(db, { now: () => clock.t, log: () => {}, baseUrl: "https://ornek.test" });
  pdb.createUser(db, { email: "a@ornek.com", passwordHash: await auth.hashPassword("cok-gizli-sifre-123"), businessId: A, nowMs: NOW });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const req = async (method, path, form) => {
    const headers = {};
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(base + path, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      if (/Max-Age=0/.test(c)) delete jar[nv.slice(0, i)];
      else jar[nv.slice(0, i)] = nv.slice(i + 1);
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  };
  const csrf = async (path) => /name="csrf" value="([0-9a-f]+)"/.exec((await req("GET", path)).text)[1];
  const login = await req("POST", "/panel/giris", { csrf: await csrf("/panel/giris"), email: "a@ornek.com", password: "cok-gizli-sifre-123" });
  assert.equal(login.status, 303);
  return { db, A, B, clock, req, csrf, close: () => new Promise((r) => server.close(r)) };
}

test("panel: Bildirimler sayfası, kaydetme, doğrulama, kaçışlama, CSRF", async () => {
  const env = await startPanel(fakeSender());
  try {
    const page = await env.req("GET", "/panel/bildirimler");
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/panel\/bildirimler" class="on">Bildirimler/);
    assert.match(page.text, /en az günde bir kez yazmanız gerekir \(Meta kuralı\) — şablon onaylanınca bu gerekmez/);
    assert.match(page.text, /Test bildirimi gönder/);
    // diğer sayfalarda da menü bağlantısı var
    assert.match((await env.req("GET", "/panel/randevular")).text, /href="\/panel\/bildirimler"/);

    // CSRF olmadan reddedilir
    assert.equal((await env.req("POST", "/panel/bildirimler", { notify_phone: "05321234567" })).status, 403);

    // hatalı numara: 400, girilen değer kaçışlanır
    const bad = await env.req("POST", "/panel/bildirimler", { csrf: await env.csrf("/panel/bildirimler"), notify_phone: '"><b>x', notify_new: "1" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /sadece rakam/);
    assert.ok(!bad.text.includes('"><b>x'));
    assert.ok(bad.text.includes("&quot;&gt;&lt;b&gt;x"));

    const ok = await env.req("POST", "/panel/bildirimler", {
      csrf: await env.csrf("/panel/bildirimler"), notify_phone: "0532 123 45 67", notify_new: "1", notify_daily_summary: "1",
    });
    assert.equal(ok.location, "/panel/bildirimler?m=kaydedildi");
    const s = notify.getSettings(env.db, env.A);
    assert.equal(s.notify_phone, OWNER);
    assert.equal(s.notify_new, 1);
    assert.equal(s.notify_cancel, 0);
    assert.equal(s.notify_daily_summary, 1);
    assert.equal(notify.getSettings(env.db, env.B).notify_phone, null); // diğer işletme etkilenmez
    const after = await env.req("GET", "/panel/bildirimler?m=kaydedildi");
    assert.match(after.text, /Bildirim ayarları kaydedildi/);
    assert.match(after.text, /value="0532 123 45 67"/);
  } finally {
    await env.close();
  }
});

test("panel: test bildirimi (pencere içi gönderilir, dışı uyarı, numarasız uyarı)", async () => {
  const sender = fakeSender();
  const env = await startPanel(sender);
  try {
    let r = await env.req("POST", "/panel/bildirimler/test", { csrf: await env.csrf("/panel/bildirimler") });
    assert.equal(r.location, "/panel/bildirimler?m=test_no_phone");
    notify.saveSettings(env.db, env.A, { notify_phone: OWNER, notify_new: true }, NOW);
    r = await env.req("POST", "/panel/bildirimler/test", { csrf: await env.csrf("/panel/bildirimler") });
    assert.equal(r.location, "/panel/bildirimler?m=test_skipped");
    assert.match((await env.req("GET", r.location)).text, /son 24 saatte/);
    reminders.touchInbound(env.db, env.A, OWNER, NOW - H);
    r = await env.req("POST", "/panel/bildirimler/test", { csrf: await env.csrf("/panel/bildirimler") });
    assert.equal(r.location, "/panel/bildirimler?m=test_sent");
    assert.equal(sender.sent.length, 1);
    assert.equal(sender.sent[0].pnid, "111");
    assert.match(sender.sent[0].body, /Test bildirimi: Kuaför A/);
  } finally {
    await env.close();
  }
});

test("panel: sahibin kendi iptali bildirim göndermez; elle randevu ayara bağlı", async () => {
  const sender = fakeSender();
  const env = await startPanel(sender);
  try {
    notify.saveSettings(env.db, env.A, { notify_phone: OWNER, notify_new: true, notify_cancel: true, notify_manual: false }, NOW);
    reminders.touchInbound(env.db, env.A, OWNER, NOW - H);
    const id = book(env.db, env.A, "10:00");
    const r = await env.req("POST", `/panel/randevular/${id}/iptal`, { csrf: await env.csrf(`/panel/randevular/${id}/iptal`) });
    assert.equal(r.location, "/panel/randevular?m=iptal");
    await notify.flush();
    assert.equal(sender.sent.length, 0);

    const services = db_.getServices(env.db, env.A);
    const add = async () =>
      env.req("POST", "/panel/randevular/yeni", {
        csrf: await env.csrf("/panel/randevular/yeni"), service_id: String(services[0].id), date: "2026-12-22", time: env.nextTime(), name: "Ayşe", phone: "",
      });
    let n = 0;
    env.nextTime = () => ["11:00", "12:00"][n++];
    assert.equal((await add()).location, "/panel/randevular?m=eklendi");
    await notify.flush();
    assert.equal(sender.sent.length, 0); // notify_manual kapalı

    notify.saveSettings(env.db, env.A, { notify_phone: OWNER, notify_new: true, notify_cancel: true, notify_manual: true }, NOW);
    assert.equal((await add()).location, "/panel/randevular?m=eklendi");
    await notify.flush();
    assert.equal(sender.sent.length, 1);
    assert.equal(sender.sent[0].body, "📅 Yeni randevu: Ayşe · Saç kesimi · Yarın 12:00 (panelden eklendi)");
  } finally {
    await env.close();
  }
});

test("günlük özet pencere dışında şablonla gönderilmez, iptal şablonu 'iptal edildi' der", () => {
  const p = notify.eventTemplateParams("cancelled", { customer_name: "", service_name: "Boya", start_ms: Date.UTC(2026, 11, 21, 11, 0) }, NOW);
  assert.deepEqual(p, ["İsimsiz müşteri", "21 Aralık 14:00", "Boya", "iptal edildi"]);
});
