// Abonelik iptali (panelden) ve kayıtta ayrılmış onaylar (Aydınlatma bilgilendirme, sözleşmeler kabul).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const yon = require("../src/yonetim");
const abonelik = require("../src/abonelik");
const legal = require("../src/legal");
const odeme = require("../src/odeme");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00");
const DAY = 24 * 3600 * 1000;
const PASSWORD = "cok-gizli-sifre-123";

class Client {
  constructor(base) { this.base = base; this.jar = {}; }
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
  async csrf(p) {
    const m = /name="csrf" value="([0-9a-f]+)"/.exec((await this.get(p)).text);
    assert.ok(m, `csrf yok: ${p}`);
    return m[1];
  }
  async submit(page, action, form = {}) { return this.req("POST", action, { ...form, csrf: await this.csrf(page) }); }
}

async function start({ status = "aktif", paidUntil = localToMs(2027, 1, 15, "23:59"), trialEnds = null, created = localToMs(2026, 11, 5, "10:00") } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  db.prepare("UPDATE businesses SET status = ?, paid_until_ms = ?, trial_ends_ms = ?, created_ms = ? WHERE id = ?").run(status, paidUntil, trialEnds, created, B);
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = new Client(base);
  await admin.req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  // B'nin sahibi kayıt formuyla değil doğrudan (giriş için şifre)
  const auth = require("../src/panel/auth");
  yon.createOwner(db, { email: "sahip@ornek.com", passwordHash: await auth.hashPassword(PASSWORD), businessId: B, nowMs: NOW });
  const owner = new Client(base);
  const r = await owner.req("POST", "/panel/giris", { csrf: await owner.csrf("/panel/giris"), email: "sahip@ornek.com", password: PASSWORD });
  assert.equal(r.status, 303);
  const row = () => db.prepare("SELECT * FROM businesses WHERE id = ?").get(B);
  return { db, A, B, clock, logs, owner, admin, base, row, close: () => new Promise((res) => server.close(res)) };
}

test("iptal: onay adımı, dönem sonuna kadar erişim sürer, yenileme kapanır; sonra erişim durur", async () => {
  const calls = [];
  const orig = odeme.hooks.cancelRecurring;
  odeme.hooks.cancelRecurring = async (b) => (calls.push(b.id), { ok: true, skipped: "paytr_yok" });
  const e = await start();
  try {
    const page = await e.owner.get("/panel/abonelik");
    assert.match(page.text, /href="\/panel\/abonelik\/iptal"/);
    const confirm = await e.owner.get("/panel/abonelik/iptal");
    assert.match(confirm.text, /15 Ocak 2027/);
    assert.match(confirm.text, /otomatik yenileme kapanır/i);
    const r = await e.owner.submit("/panel/abonelik/iptal", "/panel/abonelik/iptal");
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/abonelik?m=abonelik_iptal");
    const b = e.row();
    assert.equal(b.cancel_requested_ms, NOW);
    assert.equal(b.cancel_at_ms, localToMs(2027, 1, 15, "23:59"));
    assert.equal(b.auto_renew, 0);
    assert.deepEqual(calls, [e.B]);
    const after = await e.owner.get("/panel/abonelik?m=abonelik_iptal");
    assert.match(after.text, /Aboneliğiniz iptal edildi/);
    assert.match(after.text, /İptali geri al/);
    // Dönem sonuna kadar erişim sürer
    assert.equal(yon.businessAccess(e.row(), localToMs(2027, 1, 15, "23:58")).ok, true);
    assert.equal((await e.owner.get("/panel/hizmetler")).status, 200);
    // Dönem bitince erişim durur, bot müşteriye işletmeyi aramasını söyler
    e.clock.t = localToMs(2027, 1, 16, "00:00");
    const acc = yon.businessAccess(e.row(), e.clock.t);
    assert.deepEqual([acc.ok, acc.reason], [false, "iptal"]);
    assert.equal((await e.owner.get("/panel/randevular/yeni")).location, "/panel/abonelik"); // salt okunur mod
    const ab = await e.owner.get("/panel/abonelik");
    assert.doesNotMatch(ab.text, /İptali geri al/);
    assert.match(ab.text, /Aboneliğiniz 15 Ocak 2027/);
    const bot = yon.inboundReplies(e.db, db_.getBusinessByPhoneNumberId(e.db, "222"), { from: "905550000001", text: "merhaba" }, e.clock.t);
    assert.match(bot.join("\n"), /lütfen işletmeyi arayın/);
    assert.ok(e.logs.some((l) => l === `Abonelik iptal edildi: işletme #${e.B}`));
  } finally {
    odeme.hooks.cancelRecurring = orig;
    await e.close();
  }
});

test("iptali geri al: dönem bitmeden geri alınırsa abonelik devam eder", async () => {
  const resumed = [];
  const orig = odeme.hooks.resumeRecurring;
  odeme.hooks.resumeRecurring = async (b) => (resumed.push(b.id), { ok: true, skipped: "paytr_yok" });
  const e = await start();
  try {
    await e.owner.submit("/panel/abonelik/iptal", "/panel/abonelik/iptal");
    const r = await e.owner.submit("/panel/abonelik", "/panel/abonelik/iptal-geri-al");
    assert.equal(r.location, "/panel/abonelik?m=abonelik_geri");
    assert.match((await e.owner.get("/panel/abonelik?m=abonelik_geri")).text, /İptal geri alındı/);
    const b = e.row();
    assert.equal(b.cancel_at_ms, null);
    assert.equal(b.auto_renew, 1);
    assert.deepEqual(resumed, [e.B]);
    assert.equal(yon.businessAccess(e.row(), localToMs(2027, 2, 1, "10:00")).ok, true);
  } finally {
    odeme.hooks.resumeRecurring = orig;
    await e.close();
  }
});

test("dönem bittikten sonra iptal geri alınamaz", async () => {
  const e = await start();
  try {
    await e.owner.submit("/panel/abonelik/iptal", "/panel/abonelik/iptal");
    const csrf = await e.owner.csrf("/panel/abonelik");
    e.clock.t = localToMs(2027, 1, 16, "08:00");
    const r = await e.owner.req("POST", "/panel/abonelik/iptal-geri-al", { csrf });
    assert.equal(r.location, "/panel/abonelik");
    assert.notEqual(e.row().cancel_at_ms, null);
  } finally {
    await e.close();
  }
});

test("deneme süresindeki işletme: iptal deneme bitişinde geçerli olur", async () => {
  const trialEnds = NOW + 2 * DAY;
  const e = await start({ status: "deneme", trialEnds, paidUntil: null });
  try {
    await e.owner.submit("/panel/abonelik/iptal", "/panel/abonelik/iptal");
    assert.equal(e.row().cancel_at_ms, trialEnds);
  } finally {
    await e.close();
  }
});

test("ödenen dönem bilinmiyorsa iptal, kayıt tarihine göre bu aylık dönemin sonunda geçerli olur", () => {
  const b = { status: "aktif", billing_period: "aylik", paid_until_ms: null, created_ms: localToMs(2026, 11, 5, "10:00") };
  assert.equal(abonelik.periodEnd(b, NOW), localToMs(2027, 1, 5, "10:00"));
  const y = { status: "aktif", billing_period: "yillik", paid_until_ms: null, created_ms: localToMs(2026, 3, 1, "09:00") };
  assert.equal(abonelik.periodEnd(y, NOW), localToMs(2027, 3, 1, "09:00"));
  assert.equal(abonelik.periodEnd({ status: "aktif", paid_until_ms: NOW + DAY }, NOW), NOW + DAY);
});

test("iptal CSRF ister; askıdaki işletme iptal sayfasına giremez", async () => {
  const e = await start();
  try {
    const r = await e.owner.req("POST", "/panel/abonelik/iptal", {});
    assert.equal(r.status, 403);
    assert.equal(e.row().cancel_at_ms, null);
    e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.B);
    assert.equal((await e.owner.get("/panel/abonelik/iptal")).location, "/panel/abonelik");
    assert.doesNotMatch((await e.owner.get("/panel/abonelik")).text, /href="\/panel\/abonelik\/iptal"/);
  } finally {
    await e.close();
  }
});

test("yönetici ödenen dönemin bitişini girebilir", async () => {
  const e = await start({ paidUntil: null });
  try {
    const form = { name: "Kuaför B", sector: "kuafor", status: "aktif", plan: "baslangic", billing_period: "aylik", trial_date: "", trial_time: "", phone_number_id: "222000", paid_until_date: "2027-02-10" };
    const r = await e.admin.submit(`/panel/yonetim/isletmeler/${e.B}`, `/panel/yonetim/isletmeler/${e.B}`, form);
    assert.equal(r.status, 303);
    assert.equal(e.row().paid_until_ms, localToMs(2027, 2, 10, "23:59"));
    assert.match((await e.admin.get(`/panel/yonetim/isletmeler/${e.B}`)).text, /value="2027-02-10"/);
  } finally {
    await e.close();
  }
});

// ---- Kayıt onayları
async function signupEnv() {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const panel = createPanel(db, { now: () => NOW, log: () => {}, baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await new Client(base).req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  return { db, base, close: () => new Promise((res) => server.close(res)) };
}
const signupForm = (extra = {}) => ({ business_name: "Yeni Kuaför", sector: "kuafor", owner_name: "Ayşe Yılmaz", email: "ayse@ornek.com", phone: "0532 111 22 33", password: PASSWORD, website: "", ...extra });

test("kayıt: Aydınlatma Metni bilgilendirme (onay kutusu değil), sözleşmeler ayrı zorunlu kutu", async () => {
  const e = await signupEnv();
  try {
    const c = new Client(e.base);
    const page = await c.get("/panel/kayit");
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/kvkk\.html"[^>]*>KVKK Aydınlatma Metni<\/a>/);
    assert.match(page.text, /okudum, bilgilendirildim/);
    assert.doesNotMatch(page.text, /name="kvkk"/);
    assert.match(page.text, /<input type="checkbox" name="sozlesmeler" value="1"/);
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/kullanim-kosullari\.html"/);
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/mesafeli-satis\.html"/);
    assert.match(page.text, /href="https:\/\/dijitalsekreterim\.com\.tr\/on-bilgilendirme\.html"/);
    const no = await c.submit("/panel/kayit", "/panel/kayit", signupForm());
    assert.equal(no.status, 400);
    assert.match(no.text, /Kullanım Koşulları, Mesafeli Satış Sözleşmesi ve Ön Bilgilendirme Formu&#39;nu kabul etmeniz gerekiyor/);
    const ok = await c.submit("/panel/kayit", "/panel/kayit", signupForm({ sozlesmeler: "1" }));
    assert.equal(ok.status, 303);
    const user = pdb.getUserByEmail(e.db, "ayse@ornek.com");
    const rows = e.db.prepare("SELECT kind, version, action, context, created_ms, business_id FROM legal_acceptances WHERE user_id = ? ORDER BY kind").all(user.id);
    assert.deepEqual(rows.map((r) => [r.kind, r.action, r.context]), [
      ["aydinlatma", "bilgilendirme", "kayit"],
      ["kullanim_kosullari", "kabul", "kayit"],
      ["mesafeli_satis", "kabul", "kayit"],
      ["on_bilgilendirme", "kabul", "kayit"],
    ]);
    for (const r of rows) {
      assert.equal(r.version, legal.VERSIONS[r.kind]);
      assert.equal(r.created_ms, NOW);
      assert.equal(r.business_id, user.business_id);
    }
  } finally {
    await e.close();
  }
});

test("ödeme adımı için aynı kontrol: kutu yoksa hata, varsa 'odeme' bağlamıyla kaydedilir", () => {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  assert.match(legal.checkAcceptance({}), /kabul etmeniz gerekiyor/);
  assert.equal(legal.checkAcceptance({ sozlesmeler: "1" }), null);
  legal.recordAcceptances(db, { businessId: 5, userId: 9, context: "odeme", nowMs: NOW });
  assert.deepEqual(db.prepare("SELECT kind FROM legal_acceptances WHERE context = 'odeme' AND action = 'kabul' ORDER BY kind").all().map((r) => r.kind), ["kullanim_kosullari", "mesafeli_satis", "on_bilgilendirme"]);
  assert.match(String(legal.acceptanceCheckbox()), /on-bilgilendirme\.html/);
});
