// Google Takvim bağlantısı: sahte fetch ile. Gerçek Google'a istek gitmez; sahte numaralar.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const db_ = require("../src/db");
const gt = require("../src/google-takvim");
const notify = require("../src/notify");
const booking = require("../src/booking");
const { freeSlotsForDay } = require("../src/slots");
const { createPanel } = require("../src/panel/router");
const { localToMs, startOfLocalDay } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "09:00");
const ENV = {
  GOOGLE_CLIENT_ID: "istemci.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "sahte-gizli",
  GOOGLE_REDIRECT_URI: "https://ornek.test/panel/google/geri-donus",
  TOKEN_ENC_KEY: crypto.randomBytes(32).toString("hex"),
};

// Sahte Google: istekleri kaydeder, senaryoya göre cevap verir
function fakeGoogle() {
  const calls = [];
  const s = { busy: [], down: false, tokenCount: 0, eventSeq: 0, failEvents: 0 };
  const json = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
  const fetch = async (url, opts = {}) => {
    const body = opts.body ? String(opts.body) : "";
    calls.push({ url: String(url), method: opts.method || "GET", body, headers: opts.headers || {} });
    if (s.down) throw new Error("ağ yok");
    if (url === "https://oauth2.googleapis.com/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "authorization_code" && p.get("code") === "iyi-kod") return json(200, { access_token: `erisim-${++s.tokenCount}`, refresh_token: "yenileme-1", expires_in: 3600 });
      if (p.get("grant_type") === "refresh_token") return p.get("refresh_token") === "iptal" ? json(400, { error: "invalid_grant" }) : json(200, { access_token: `erisim-${++s.tokenCount}`, refresh_token: "yenileme-2", expires_in: 3600 });
      return json(400, { error: "invalid_grant" });
    }
    if (url === "https://oauth2.googleapis.com/revoke") return json(200, {});
    if (String(url).endsWith("/freeBusy")) return json(200, { calendars: { primary: { busy: s.busy } } });
    if (/\/events(\/|$)/.test(url)) {
      if (s.failEvents > 0) { s.failEvents--; return json(503, { error: "geçici" }); }
      if (opts.method === "POST") return json(200, { id: `etk${++s.eventSeq}` });
      if (opts.method === "PATCH") return json(200, { id: String(url).split("/").pop() });
      if (opts.method === "DELETE") return { ok: true, status: 204, json: async () => null };
    }
    return json(404, {});
  };
  return { calls, s, fetch };
}

function setup() {
  const db = db_.openDb(":memory:");
  const bid = db_.seedDemoBusiness(db, "111", "Kuaför A");
  db.prepare("UPDATE businesses SET min_lead_min = 0 WHERE id = ?").run(bid);
  const g = fakeGoogle();
  gt.configure({ env: ENV, fetch: g.fetch });
  const business = () => db_.getBusinessByPhoneNumberId(db, "111");
  return { db, bid, g, business };
}
async function connect(env) {
  const url = new URL(gt.authUrl(env.db, env.bid, NOW));
  const r = await gt.handleCallback(env.db, env.bid, { state: url.searchParams.get("state"), code: "iyi-kod" }, NOW);
  assert.deepEqual(r, { ok: true });
  return url;
}
const at = (hhmm) => localToMs(2026, 12, 22, hhmm);

test("özellik ortam değişkenleri olmadan kapalı; şifreleme anahtarı olmadan da açılmaz", () => {
  gt.configure({ env: {} });
  assert.equal(gt.enabled(), false);
  gt.configure({ env: { ...ENV, TOKEN_ENC_KEY: "" } });
  assert.equal(gt.enabled(), false);
  gt.configure({ env: ENV });
  assert.equal(gt.enabled(), true);
  gt.reset();
});

test("belirteç şifreleme: gidiş-dönüş, başka anahtarla ya da değişmiş veriyle çözülmez", () => {
  gt.configure({ env: ENV });
  const enc = gt.encrypt("gizli-belirtec");
  assert.ok(!enc.includes("gizli-belirtec"));
  assert.equal(gt.decrypt(enc), "gizli-belirtec");
  assert.equal(gt.decrypt(enc.slice(0, -2) + "AA"), null);
  gt.configure({ env: { ...ENV, TOKEN_ENC_KEY: crypto.randomBytes(32).toString("hex") } });
  assert.equal(gt.decrypt(enc), null);
  gt.reset();
});

test("OAuth: PKCE ve state; state uyuşmazsa ya da başka işletmeninse reddedilir; belirteçler şifreli saklanır", async () => {
  const env = setup();
  try {
    const url = new URL(gt.authUrl(env.db, env.bid, NOW));
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.equal(url.searchParams.get("scope"), gt.SCOPES.join(" "));
    const state = url.searchParams.get("state");
    assert.deepEqual(await gt.handleCallback(env.db, env.bid, { state: "uydurma", code: "iyi-kod" }, NOW), { error: "state" });
    assert.deepEqual(await gt.handleCallback(env.db, env.bid + 1, { state, code: "iyi-kod" }, NOW), { error: "state" });
    // state tek kullanımlık: başka işletme denedikten sonra artık geçersiz
    assert.deepEqual(await gt.handleCallback(env.db, env.bid, { state, code: "iyi-kod" }, NOW), { error: "state" });
    const u2 = new URL(gt.authUrl(env.db, env.bid, NOW));
    assert.deepEqual(await gt.handleCallback(env.db, env.bid, { state: u2.searchParams.get("state"), code: "iyi-kod" }, NOW + 11 * 60000), { error: "state" }, "süresi geçmiş");
    await connect(env);
    const tokenCall = env.g.calls.find((c) => c.url.endsWith("/token"));
    assert.ok(new URLSearchParams(tokenCall.body).get("code_verifier"));
    const row = env.db.prepare("SELECT * FROM google_links WHERE business_id = ?").get(env.bid);
    assert.ok(!row.enc_refresh.includes("yenileme-1") && !row.enc_access.includes("erisim"));
    assert.ok(gt.connected(env.db, env.bid));
  } finally { gt.reset(); }
});

test("randevu yaşam döngüsü: oluşunca etkinlik eklenir, iptalde silinir; gövdede telefon yok, ad baş harfle", async () => {
  const env = setup();
  try {
    await connect(env);
    const svc = db_.getServices(env.db, env.bid)[0];
    const r = booking.tryBook(env.db, { business: env.business(), service: svc, startMs: at("11:00"), nowMs: NOW, phone: "905551110001", name: "Ayşe Yılmaz" });
    notify.emit(env.db, { type: "booked", businessId: env.bid, appointmentId: r.id, source: "bot", nowMs: NOW });
    assert.equal(gt.pendingCount(env.db, env.bid), 1);
    await gt.processQueue(env.db, NOW);
    const post = env.g.calls.find((c) => c.method === "POST" && c.url.includes("/events"));
    const body = JSON.parse(post.body);
    assert.equal(body.summary, `${svc.name} – A*** (Dijital Sekreterim)`);
    assert.doesNotMatch(post.body, /905551110001|Yılmaz/);
    assert.equal(env.db.prepare("SELECT google_event_id FROM appointments WHERE id = ?").get(r.id).google_event_id, "etk1");
    assert.equal(gt.pendingCount(env.db, env.bid), 0);
    // Tam ad ayarı
    gt.saveSettings(env.db, env.bid, { calendarId: "", pushOn: true, blockOn: true, fullName: true });
    assert.match(gt.eventBody({ service_name: "X", customer_name: "Ayşe Yılmaz", start_ms: NOW, end_ms: NOW + 1 }, { fullName: true }).summary, /Ayşe Yılmaz/);
    // İptal
    env.db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(r.id);
    notify.emit(env.db, { type: "cancelled", businessId: env.bid, appointmentId: r.id, source: "panel", nowMs: NOW });
    await gt.processQueue(env.db, NOW + 1000);
    assert.ok(env.g.calls.some((c) => c.method === "DELETE" && c.url.endsWith("/events/etk1")));
    assert.equal(env.db.prepare("SELECT google_event_id FROM appointments WHERE id = ?").get(r.id).google_event_id, null);
  } finally { gt.reset(); }
});

test("Google arızası randevuyu engellemez: kuyruk geri çekilerek yeniden dener, 5 denemede durur", async () => {
  const env = setup();
  try {
    await connect(env);
    const svc = db_.getServices(env.db, env.bid)[0];
    env.g.s.down = true;
    const r = booking.tryBook(env.db, { business: env.business(), service: svc, startMs: at("12:00"), nowMs: NOW, phone: "905551110002", name: "Ali" });
    assert.ok(r.id, "randevu Google olmadan da alındı");
    gt.enqueue(env.db, { type: "booked", businessId: env.bid, appointmentId: r.id, nowMs: NOW });
    let t = NOW;
    for (let i = 0; i < 6; i++) {
      await gt.processQueue(env.db, t);
      t += 60 * 60000;
    }
    const q = env.db.prepare("SELECT * FROM google_queue").get();
    assert.equal(q.tries, gt.MAX_TRIES);
    assert.equal(gt.failedCount(env.db, env.bid), 1);
    env.g.s.down = false;
    gt.retryAll(env.db, env.bid, t);
    await gt.processQueue(env.db, t);
    assert.equal(gt.pendingCount(env.db, env.bid), 0);
  } finally { gt.reset(); }
});

test("Google'daki dolu saat boş saatlerden düşer ve kayıtta yeniden kontrol edilir; bizim etkinliğimiz çift saymaz", async () => {
  const env = setup();
  try {
    await connect(env);
    const svc = db_.getServices(env.db, env.bid)[0];
    const day = startOfLocalDay(at("12:00"));
    env.g.s.busy = [{ start: new Date(at("14:00")).toISOString(), end: new Date(at("15:00")).toISOString() }];
    assert.ok(await gt.refreshBusy(env.db, env.business(), NOW));
    let slots = freeSlotsForDay(env.db, env.business(), svc, day, NOW);
    assert.ok(!slots.includes(at("14:00")) && !slots.includes(at("14:30")) && slots.includes(at("15:00")) && slots.includes(at("13:30")));
    assert.equal(booking.tryBook(env.db, { business: env.business(), service: svc, startMs: at("14:30"), nowMs: NOW, phone: "905551110003" }).error, "dolu");
    // Panelden sahip yine de ekleyebilir (kendi takvimi)
    assert.ok(booking.tryBook(env.db, { business: env.business(), service: svc, startMs: at("14:30"), nowMs: NOW, phone: "905551110004", owner: true }).id);
    // Önbellek: 2 dakika içinde yeni istek yok
    const n = env.g.calls.filter((c) => c.url.endsWith("/freeBusy")).length;
    await gt.refreshBusy(env.db, env.business(), NOW + 60000);
    assert.equal(env.g.calls.filter((c) => c.url.endsWith("/freeBusy")).length, n);
    await gt.refreshBusy(env.db, env.business(), NOW + 3 * 60000);
    assert.equal(env.g.calls.filter((c) => c.url.endsWith("/freeBusy")).length, n + 1);
    // Bizim Google'a eklediğimiz randevu (google_event_id) dış dolu sayılmaz
    const own = booking.tryBook(env.db, { business: env.business(), service: svc, startMs: at("16:00"), nowMs: NOW, phone: "905551110005" });
    env.db.prepare("UPDATE appointments SET google_event_id = 'etk9' WHERE id = ?").run(own.id);
    env.g.s.busy.push({ start: new Date(at("16:00")).toISOString(), end: new Date(at("16:30")).toISOString() });
    await gt.refreshBusy(env.db, env.business(), NOW + 10 * 60000);
    assert.deepEqual(gt.externalBusy(env.db, env.business()), [[at("14:00"), at("15:00")]]);
    // Kapatılırsa engellemez
    gt.saveSettings(env.db, env.bid, { calendarId: "", pushOn: true, blockOn: false });
    slots = freeSlotsForDay(env.db, env.business(), svc, day, NOW);
    assert.ok(slots.includes(at("14:00")));
  } finally { gt.reset(); }
});

test("Google'a ulaşılamazsa yalnızca kendi verimiz kullanılır", async () => {
  const env = setup();
  const logs = [];
  try {
    await connect(env);
    gt.configure({ log: (...a) => logs.push(a.join(" ")) });
    env.g.s.busy = [{ start: new Date(at("10:00")).toISOString(), end: new Date(at("18:00")).toISOString() }];
    await gt.refreshBusy(env.db, env.business(), NOW);
    env.g.s.down = true;
    assert.equal(await gt.refreshBusy(env.db, env.business(), NOW + 3 * 60000), false);
    const svc = db_.getServices(env.db, env.bid)[0];
    assert.ok(freeSlotsForDay(env.db, env.business(), svc, startOfLocalDay(at("12:00")), NOW + 3 * 60000).includes(at("12:00")));
    assert.ok(logs.some((l) => /okunamadı/.test(l)));
    assert.ok(!logs.some((l) => /erisim|yenileme|Bearer/.test(l)), "belirteç kayda yazılmaz");
  } finally { gt.reset(); }
});

test("bağlantıyı kaldır: belirteç Google'da iptal edilir, şifreli belirteçler ve kuyruk silinir; geçersiz yenilemede bağlantı düşer", async () => {
  const env = setup();
  try {
    await connect(env);
    gt.enqueue(env.db, { type: "booked", businessId: env.bid, appointmentId: 1, nowMs: NOW });
    assert.ok(await gt.disconnect(env.db, env.bid));
    const rv = env.g.calls.find((c) => c.url.endsWith("/revoke"));
    assert.equal(new URLSearchParams(rv.body).get("token"), "yenileme-1");
    assert.equal(gt.getLink(env.db, env.bid), null);
    assert.equal(gt.pendingCount(env.db, env.bid), 0);
    // Google'da izni kaldırılmış yenileme belirteci
    await connect(env);
    env.db.prepare("UPDATE google_links SET enc_refresh = ?, access_exp_ms = 0 WHERE business_id = ?").run(gt.encrypt("iptal"), env.bid);
    assert.equal(await gt.accessToken(env.db, env.bid, NOW), null);
    assert.equal(gt.connected(env.db, env.bid), false);
    // Yenilemede yeni belirteç gelirse saklanır (döndürme)
    await connect(env);
    env.db.prepare("UPDATE google_links SET access_exp_ms = 0 WHERE business_id = ?").run(env.bid);
    assert.ok(await gt.accessToken(env.db, env.bid, NOW));
    assert.equal(gt.decrypt(gt.getLink(env.db, env.bid).enc_refresh), "yenileme-2");
  } finally { gt.reset(); }
});

test("işletme silinince Google belirteci iptal edilir", async () => {
  const env = setup();
  try {
    await connect(env);
    const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gt-sil-"));
    const res = require("../src/isletme-sil").deleteBusiness(env.db, env.bid, { dir, nowMs: NOW });
    assert.ok(res.ok, res.error);
    assert.ok(res.googleRevoked);
    await new Promise((r) => setImmediate(r));
    assert.ok(env.g.calls.some((c) => c.url.endsWith("/revoke")));
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM google_links").get().n, 0);
  } finally { gt.reset(); }
});

// ---- Panel
async function startPanel(envVars) {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const panel = createPanel(db, { now: () => NOW, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const req = async (method, p, form) => {
    const headers = {};
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const res = await fetch(base + p, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) { const [nv] = c.split(";"); const i = nv.indexOf("="); jar[nv.slice(0, i)] = nv.slice(i + 1); }
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  };
  const r = await req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "sahip@ornek.com", password: "cok-gizli-sifre-123", password2: "cok-gizli-sifre-123" });
  assert.equal(r.status, 303);
  const csrf = async () => /name="csrf" value="([0-9a-f]+)"/.exec((await req("GET", "/panel/ayarlar")).text)[1];
  return { db, A, req, csrf, close: () => new Promise((x) => server.close(x)) };
}

test("panel: ortam değişkenleri yoksa Google bölümü hiç görünmez", async () => {
  gt.configure({ env: {} });
  const p = await startPanel();
  try {
    assert.doesNotMatch((await p.req("GET", "/panel/ayarlar")).text, /Google Takvim/);
    assert.doesNotMatch((await p.req("GET", "/panel/randevular")).text, /Google hesabını bağla/);
    assert.equal((await p.req("GET", "/panel/google/bagla")).status, 404);
  } finally { await p.close(); gt.reset(); }
});

test("panel: davet şeridi, bağlanma, ayarlar ve bağlantıyı kaldırma (CSRF korumalı)", async () => {
  const g = fakeGoogle();
  gt.configure({ env: ENV, fetch: g.fetch });
  const p = await startPanel();
  try {
    let r = await p.req("GET", "/panel/randevular");
    assert.match(r.text, /Randevular Google Takvim&#39;inizde de görünsün mü\?|Randevular Google Takvim'inizde de görünsün mü\?/);
    r = await p.req("GET", "/panel/google/bagla");
    assert.equal(r.status, 303);
    const url = new URL(r.location);
    assert.equal(url.origin, "https://accounts.google.com");
    // Yanlış state
    r = await p.req("GET", "/panel/google/geri-donus?state=yanlis&code=iyi-kod");
    assert.equal(r.location, "/panel/ayarlar?m=google_hata");
    r = await p.req("GET", "/panel/google/bagla");
    const st = new URL(r.location).searchParams.get("state");
    r = await p.req("GET", `/panel/google/geri-donus?state=${st}&code=iyi-kod`);
    assert.equal(r.location, "/panel/randevular?m=google_bagli");
    r = await p.req("GET", "/panel/randevular");
    assert.match(r.text, /Google Takvim bağlı ✓/);
    r = await p.req("GET", "/panel/ayarlar");
    assert.match(r.text, /Randevuları Google Takvim&#39;ime ekle|Randevuları Google Takvim'ime ekle/);
    // CSRF olmadan reddedilir
    r = await p.req("POST", "/panel/google/kaldir", {});
    assert.equal(r.status, 403);
    r = await p.req("POST", "/panel/google/ayar", { csrf: await p.csrf(), calendar_id: "", push_on: "1" });
    assert.equal(r.location, "/panel/ayarlar?m=google_ayar");
    assert.equal(gt.getLink(p.db, p.A).block_on, 0);
    r = await p.req("POST", "/panel/google/kaldir", { csrf: await p.csrf() });
    assert.equal(r.location, "/panel/ayarlar?m=google_kaldirildi");
    assert.ok(g.calls.some((c) => c.url.endsWith("/revoke")));
    // Şeridi kapat
    r = await p.req("POST", "/panel/google/gizle", { csrf: await p.csrf() });
    assert.doesNotMatch((await p.req("GET", "/panel/randevular")).text, /Google hesabını bağla/);
  } finally { await p.close(); gt.reset(); }
});
