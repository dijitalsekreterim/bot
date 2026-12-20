// Yönetim paneli: WhatsApp formu düğmeleri (yalnızca yönetici, CSRF), sahte Graph API sunucusuna giden istekler, doğrulama hataları, yayınlama onayı.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const yon = require("../src/yonetim");
const { createPanel } = require("../src/panel/router");
const { extractMessages } = require("../src/whatsapp");
const { localToMs, DAY_MS, startOfLocalDay, fmtTime } = require("../src/time");
const staffMod = require("../src/staff");
const { handleMessage } = require("../src/flow");
const { freeSlotsForDay } = require("../src/slots");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const HOUR = 60 * 60 * 1000;
const PASSWORD = "cok-gizli-sifre-123";

async function start(flowsOpts = {}) {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test", flows: flowsOpts });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, A, B, clock, logs, panel, base, close: () => new Promise((r) => server.close(r)), client: (ip) => new Client(base, ip) };
}

class Client {
  constructor(base, ip) {
    this.base = base;
    this.ip = ip;
    this.jar = {};
  }
  async req(method, path, form) {
    const headers = {};
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    if (this.ip) headers["x-forwarded-for"] = this.ip;
    let body;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(this.base + path, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [nv] = c.split(";");
      const i = nv.indexOf("=");
      const k = nv.slice(0, i);
      const v = nv.slice(i + 1);
      if (/Max-Age=0/.test(c) || !v) delete this.jar[k];
      else this.jar[k] = v;
    }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  }
  get(path) { return this.req("GET", path); }
  post(path, form) { return this.req("POST", path, form); }
  async csrf(path) {
    const r = await this.get(path);
    const m = /name="csrf" value="([0-9a-f]+)"/.exec(r.text);
    assert.ok(m, `csrf bulunamadı: ${path} (${r.status})`);
    return m[1];
  }
  async submit(pagePath, actionPath, form) {
    return this.post(actionPath, { ...form, csrf: await this.csrf(pagePath) });
  }
  async login(email, password = PASSWORD) {
    return this.post("/panel/giris", { csrf: await this.csrf("/panel/giris"), email, password });
  }
}

async function setupAdmin(env, email = "yonetici@ornek.com", businessId = env.A) {
  const c = env.client("10.0.0.1");
  const r = await c.post("/panel/kurulum", { t: env.panel.setupToken, business_id: String(businessId), email, password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  return c;
}

async function addOwner(env, email, businessId) {
  pdb.createUser(env.db, { email, passwordHash: await auth.hashPassword(PASSWORD), businessId, nowMs: NOW });
  const c = env.client("10.0.0.2");
  assert.equal((await c.login(email)).status, 303);
  return c;
}
const flows = require("../src/flows");
const fsx = require("node:fs");
const osx = require("node:os");
const pathx = require("node:path");
const KEYS = flows.loadKeys(fsx.mkdtempSync(pathx.join(osx.tmpdir(), "flows-panel-")));

// Sahte Graph API: istekleri kaydeder, senaryoya göre cevap verir
async function fakeGraph(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const call = { method: req.method, path: req.url, auth: req.headers.authorization, type: req.headers["content-type"] || "", raw };
      calls.push(call);
      const [status, body] = handler(call) || [200, { success: true }];
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { calls, base: `http://127.0.0.1:${server.address().port}/v25.0`, close: () => new Promise((r) => server.close(r)) };
}

test("form düğmeleri: sahip göremez ve çağıramaz, yönetici görür; CSRF gerekir", async () => {
  const g = await fakeGraph(() => [200, { success: true }]);
  const env = await start({ publicPem: KEYS.publicPem, graphToken: "sahte-token", graphBase: g.base });
  try {
    const admin = await setupAdmin(env);
    const page = await admin.get(`/panel/yonetim/isletmeler/${env.B}`);
    assert.match(page.text, /WhatsApp formu/);
    assert.match(page.text, /WhatsApp formunu kur/);
    assert.match(page.text, /Kurulmadı/);
    const owner = await addOwner(env, "sahip@ornek.com", env.B);
    assert.equal((await owner.get(`/panel/yonetim/isletmeler/${env.B}`)).status, 404);
    const csrf = await owner.csrf("/panel/randevular");
    for (const a of ["waba", "kur", "yayinla"]) assert.equal((await owner.post(`/panel/yonetim/isletmeler/${env.B}/form/${a}`, { csrf, waba_id: "123456", onay: "1" })).status, 404);
    assert.equal((await admin.post(`/panel/yonetim/isletmeler/${env.B}/form/kur`, {})).status, 403); // CSRF yok
    assert.equal(g.calls.length, 0);
    assert.equal(yon.getBusinessRow(env.db, env.B).waba_id, null);
  } finally {
    await env.close();
    await g.close();
  }
});

test("kurulum: public key yüklenir, Flow oluşturulur (JSON + uç nokta), sonra güncellenir; yayınla onay ister", async () => {
  let createErrors = [];
  const g = await fakeGraph((c) => {
    if (c.path.endsWith("/whatsapp_business_encryption")) return [200, { success: true }];
    if (c.path.endsWith("/flows")) return [200, { id: "555000111", success: true, validation_errors: createErrors }];
    if (c.path.endsWith("/assets")) return [200, { success: true, validation_errors: [] }];
    if (c.path.endsWith("/publish")) return [200, { success: true }];
    return [200, { success: true }];
  });
  const env = await start({ publicPem: KEYS.publicPem, graphToken: "sahte-token", graphBase: g.base });
  try {
    const admin = await setupAdmin(env);
    const B = env.B;
    const pagePath = `/panel/yonetim/isletmeler/${B}`;
    const act = (a, f = {}) => admin.submit(pagePath, `${pagePath}/form/${a}`, f);
    // numara ve WABA yokken Meta'ya gidilmez
    let r = await act("kur");
    assert.equal(r.status, 400);
    assert.match(r.text, /WhatsApp numara kimliği yok/);
    env.db.prepare("UPDATE businesses SET phone_number_id = '100200300400' WHERE id = ?").run(B);
    r = await act("kur");
    assert.match(r.text, /WABA/);
    assert.equal(g.calls.length, 0);
    assert.equal((await act("waba", { waba_id: "12ab" })).status, 400);
    assert.equal((await act("waba", { waba_id: " 9988776655 " })).location, `${pagePath}?f=waba`);
    assert.equal(yon.getBusinessRow(env.db, B).waba_id, "9988776655");

    r = await act("kur");
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /Şifreleme anahtarı yüklendi/);
    assert.match(r.text, /Form oluşturuldu/);
    assert.equal(g.calls.length, 2);
    const [k, c] = g.calls;
    assert.equal(k.method, "POST");
    assert.equal(k.path, "/v25.0/100200300400/whatsapp_business_encryption");
    assert.equal(k.auth, "Bearer sahte-token");
    assert.match(k.type, /application\/x-www-form-urlencoded/);
    assert.equal(new URLSearchParams(k.raw).get("business_public_key"), KEYS.publicPem);
    assert.equal(c.path, "/v25.0/9988776655/flows");
    const body = JSON.parse(c.raw);
    assert.deepEqual(body.categories, ["APPOINTMENT_BOOKING"]);
    assert.equal(body.endpoint_uri, "https://ornek.test/flows");
    const fj = JSON.parse(body.flow_json);
    assert.equal(fj.data_api_version, "4.0");
    assert.equal(fj.screens[0].id, "RANDEVU");
    let b = yon.getBusinessRow(env.db, B);
    assert.deepEqual([b.flow_id, b.flow_status], ["555000111", "draft"]);
    assert.match((await admin.get(pagePath)).text, /Taslak/);
    // token ve özel anahtar sayfada ve kayıtlarda yok
    assert.ok(!r.text.includes("sahte-token") && !env.logs.join("\n").includes("sahte-token"));
    assert.ok(!env.logs.join("\n").includes("PRIVATE KEY"));

    // ikinci kurulum: aynı taslak güncellenir (uç nokta + flow.json dosyası)
    r = await act("kur");
    assert.equal(r.status, 200);
    const [k2, m, a] = g.calls.slice(2);
    assert.match(k2.path, /whatsapp_business_encryption$/);
    assert.equal(m.path, "/v25.0/555000111");
    assert.equal(JSON.parse(m.raw).endpoint_uri, "https://ornek.test/flows");
    assert.equal(a.path, "/v25.0/555000111/assets");
    assert.match(a.type, /multipart\/form-data/);
    assert.match(a.raw, /name="asset_type"\r\n\r\nFLOW_JSON/);
    assert.match(a.raw, /filename="flow.json"/);
    assert.match(a.raw, /"data_api_version":"4.0"/);

    // yayınla: onay kutusu olmadan olmaz
    r = await act("yayinla");
    assert.equal(r.status, 400);
    assert.match(r.text, /geri alınamaz/);
    assert.equal(g.calls.filter((x) => x.path.endsWith("/publish")).length, 0);
    r = await act("yayinla", { onay: "1" });
    assert.equal(r.location, `${pagePath}?f=yayinlandi`);
    assert.equal(g.calls.at(-1).path, "/v25.0/555000111/publish");
    b = yon.getBusinessRow(env.db, B);
    assert.equal(b.flow_status, "published");
    assert.match((await admin.get(pagePath)).text, /Yayında/);
    // yayınlanmış form değiştirilemez: yeniden kurulumda yeni form oluşturulur
    createErrors = [{ error: "INVALID_PROPERTY", error_type: "INVALID_PROPERTY_VALUE", message: "Invalid value <x>", line_start: 12 }];
    r = await act("kur");
    assert.equal(r.status, 400);
    assert.equal(g.calls.at(-1).path, "/v25.0/9988776655/flows");
    assert.match(r.text, /Meta formu doğrulamadı/);
    assert.match(r.text, /INVALID_PROPERTY_VALUE · Invalid value &lt;x&gt; · satır 12/);
    assert.deepEqual([yon.getBusinessRow(env.db, B).flow_id, yon.getBusinessRow(env.db, B).flow_status], ["555000111", "draft"]);
  } finally {
    await env.close();
    await g.close();
  }
});

test("kurulum: Meta hatası Türkçe sayfada gösterilir; token yoksa hiçbir istek gitmez", async () => {
  const g = await fakeGraph(() => [400, { error: { message: "(#100) Invalid parameter", error_user_msg: "Numara bulunamadı" } }]);
  const env = await start({ publicPem: KEYS.publicPem, graphToken: "sahte-token", graphBase: g.base });
  try {
    const admin = await setupAdmin(env);
    env.db.prepare("UPDATE businesses SET phone_number_id = '100200300400', waba_id = '9988776655' WHERE id = ?").run(env.B);
    const p = `/panel/yonetim/isletmeler/${env.B}`;
    const r = await admin.submit(p, `${p}/form/kur`, {});
    assert.equal(r.status, 400);
    assert.match(r.text, /❌ <b>Şifreleme anahtarı yüklendi<\/b><br><span class="muted">Numara bulunamadı/);
    assert.match(r.text, /İşlem tamamlanamadı/);
    assert.equal(g.calls.length, 1);
  } finally {
    await env.close();
    await g.close();
  }
  const g2 = await fakeGraph(() => [200, {}]);
  const env2 = await start({ publicPem: KEYS.publicPem, graphToken: "", graphBase: g2.base });
  try {
    const admin = await setupAdmin(env2);
    env2.db.prepare("UPDATE businesses SET phone_number_id = '100200300400', waba_id = '9988776655' WHERE id = ?").run(env2.B);
    const p = `/panel/yonetim/isletmeler/${env2.B}`;
    assert.match((await admin.get(p)).text, /WhatsApp token'ı ya da form anahtarı yok/);
    const r = await admin.submit(p, `${p}/form/kur`, {});
    assert.match(r.text, /WHATSAPP_TOKEN tanımlı değil/);
    assert.equal(g2.calls.length, 0);
  } finally {
    await env2.close();
    await g2.close();
  }
});

test("uç nokta HTTP: POST gövdesi okunur, düz metin cevap, büyük istek reddedilir", async () => {
  const db = db_.openDb(":memory:");
  const ep = flows.createEndpoint({ db, privateKey: KEYS.privateKey, appSecret: "s", log: () => {} });
  const server = http.createServer((req, res) => ep.handle(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/flows`;
  try {
    const crypto = require("node:crypto");
    const enc = flows.encryptRequest({ version: "3.0", action: "ping" }, require("node:crypto").createPublicKey(KEYS.publicPem));
    const raw = JSON.stringify(enc.body);
    const r = await fetch(url, { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + crypto.createHmac("sha256", "s").update(raw).digest("hex"), "content-type": "application/json" } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /text\/plain/);
    assert.deepEqual(flows.decryptResponse(await r.text(), enc.aesKey, enc.iv), { data: { status: "active" } });
    const big = await fetch(url, { method: "POST", body: "x".repeat(1024 * 1024 + 10) }).catch(() => ({ status: 413 }));
    assert.equal(big.status, 413);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
