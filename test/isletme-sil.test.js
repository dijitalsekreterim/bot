// Güvenli "İşletmeyi sil": yalnızca yönetici, adı birebir yazarak onay, POST + CSRF, önce yedek,
// tek işlemde tüm ilişkili satırlar; diğer işletmeler etkilenmez; yöneticinin kendi işletmesi silinemez.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const staffMod = require("../src/staff");
const reminders = require("../src/reminders");
const notify = require("../src/notify");
const review = require("../src/review");
const bizinfo = require("../src/bizinfo");
const flows = require("../src/flows");
const yon = require("../src/yonetim");
const sil = require("../src/isletme-sil");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00");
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
  async submit(page, action, form) { return this.req("POST", action, { ...form, csrf: await this.csrf(page) }); }
  async login(email) { return this.req("POST", "/panel/giris", { csrf: await this.csrf("/panel/giris"), email, password: PASSWORD }); }
}

// Silinecek işletmeyi her tabloda veriyle doldurur
function fill(db, bid, tag) {
  const svc = db_.getServices(db, bid)[0];
  const st = staffMod.addStaff(db, bid, { name: `Personel ${tag}`, serviceIds: [svc.id] }, NOW);
  staffMod.saveSettings(db, bid, { askCustomer: true, question: "" }, NOW);
  const start = localToMs(2026, 12, 22, "10:00");
  const appt = db_.bookAppointment(db, { businessId: bid, serviceId: svc.id, phone: `9055500000${tag}`, name: "Müşteri", startMs: start, endMs: start + 30 * 60000, nowMs: NOW, staffId: st });
  db_.upsertCustomer(db, bid, { key: `9055500000${tag}`, phone: `9055500000${tag}`, name: "Müşteri" }, NOW);
  db_.saveSession(db, bid, `9055500000${tag}`, "menu", {}, NOW);
  reminders.touchInbound(db, bid, `9055500000${tag}`, NOW);
  db.prepare("INSERT INTO reminders_sent (appointment_id, kind, result, sent_ms) VALUES (?, '24h', 'sent', ?)").run(appt, NOW);
  db.prepare("INSERT INTO review_requests (appointment_id, business_id, customer_key, result, sent_ms) VALUES (?, ?, ?, 'sent', ?)").run(appt, bid, `9055500000${tag}`, NOW);
  db.prepare("INSERT INTO owner_notify_settings (business_id, notify_phone, updated_ms) VALUES (?, '905300000000', ?)").run(bid, NOW);
  db.prepare("INSERT INTO owner_daily_summary_sent (business_id, day, result, sent_ms) VALUES (?, '2026-12-21', 'sent', ?)").run(bid, NOW);
  db.prepare("INSERT INTO flow_confirmations (token_hash, sel_key, business_id, appointment_id, created_ms) VALUES (?, 'k', ?, ?, ?)").run(`h${tag}`, bid, appt, NOW);
  const uid = pdb.createUser(db, { email: `sahip${tag}@ornek.com`, passwordHash: "x", businessId: bid, nowMs: NOW });
  pdb.createSession(db, uid, NOW, 3600 * 1000);
  db.prepare("INSERT INTO panel_tokens (token_hash, kind, business_id, user_id, expires_ms, created_ms) VALUES (?, 'davet', ?, ?, ?, ?)").run(`t${tag}`, bid, uid, NOW + 1, NOW);
  return { appt, uid, st };
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sil-"));
  const dbPath = path.join(dir, "bot.db");
  const db = db_.openDb(dbPath);
  for (const m of [reminders, notify, bizinfo, review, yon, flows]) m.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A"); // yöneticinin işletmesi
  const B = db_.seedDemoBusiness(db, "222", "Berber B'nin Yeri"); // silinecek
  const C = db_.seedDemoBusiness(db, "333", "Kuaför C"); // dokunulmamalı
  const logs = [];
  const panel = createPanel(db, { now: () => NOW, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test", dbPath });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = new Client(base);
  const r = await admin.req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  const fb = fill(db, B, "1");
  const fc = fill(db, C, "2");
  return { dir, db, A, B, C, fb, fc, logs, admin, base, close: () => new Promise((res) => server.close(res)) };
}

// İşletmeye ait satır sayıları (tüm tablolar)
function countsFor(db, bid) {
  const q = (sql, ...a) => db.prepare(sql).get(...a).n;
  return {
    businesses: q("SELECT COUNT(*) AS n FROM businesses WHERE id = ?", bid),
    services: q("SELECT COUNT(*) AS n FROM services WHERE business_id = ?", bid),
    appointments: q("SELECT COUNT(*) AS n FROM appointments WHERE business_id = ?", bid),
    staff: q("SELECT COUNT(*) AS n FROM staff WHERE business_id = ?", bid),
    staff_services: q("SELECT COUNT(*) AS n FROM staff_services WHERE staff_id IN (SELECT id FROM staff WHERE business_id = ?)", bid),
    staff_settings: q("SELECT COUNT(*) AS n FROM staff_settings WHERE business_id = ?", bid),
    customers: q("SELECT COUNT(*) AS n FROM customers WHERE business_id = ?", bid),
    sessions: q("SELECT COUNT(*) AS n FROM sessions WHERE business_id = ?", bid),
    last_inbound: q("SELECT COUNT(*) AS n FROM last_inbound WHERE business_id = ?", bid),
    review_requests: q("SELECT COUNT(*) AS n FROM review_requests WHERE business_id = ?", bid),
    owner_notify_settings: q("SELECT COUNT(*) AS n FROM owner_notify_settings WHERE business_id = ?", bid),
    owner_daily_summary_sent: q("SELECT COUNT(*) AS n FROM owner_daily_summary_sent WHERE business_id = ?", bid),
    flow_confirmations: q("SELECT COUNT(*) AS n FROM flow_confirmations WHERE business_id = ?", bid),
    panel_users: q("SELECT COUNT(*) AS n FROM panel_users WHERE business_id = ?", bid),
    panel_tokens: q("SELECT COUNT(*) AS n FROM panel_tokens WHERE business_id = ?", bid),
  };
}

test("yönetici: adı birebir yazınca işletme ve tüm verisi silinir, önce yedek alınır; diğer işletme aynen kalır", async () => {
  const e = await start();
  try {
    const beforeC = countsFor(e.db, e.C);
    const edit = await e.admin.get(`/panel/yonetim/isletmeler/${e.B}`);
    assert.match(edit.text, new RegExp(`href="/panel/yonetim/isletmeler/${e.B}/sil"`));
    const page = await e.admin.get(`/panel/yonetim/isletmeler/${e.B}/sil`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Bu işlem geri alınamaz/);
    assert.match(page.text, /Berber B&#39;nin Yeri/);
    const r = await e.admin.submit(`/panel/yonetim/isletmeler/${e.B}/sil`, `/panel/yonetim/isletmeler/${e.B}/sil`, { onay_adi: "Berber B'nin Yeri" });
    assert.equal(r.status, 303);
    assert.equal(r.location, "/panel/yonetim?m=silindi");
    assert.match((await e.admin.get("/panel/yonetim?m=silindi")).text, /İşletme ve tüm verileri silindi/);
    for (const [table, n] of Object.entries(countsFor(e.db, e.B))) assert.equal(n, 0, `${table} temizlenmeli`);
    assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM reminders_sent WHERE appointment_id = ?").get(e.fb.appt).n, 0);
    assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM panel_sessions WHERE user_id = ?").get(e.fb.uid).n, 0);
    assert.deepEqual(countsFor(e.db, e.C), beforeC);
    assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM reminders_sent WHERE appointment_id = ?").get(e.fc.appt).n, 1);
    assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM panel_sessions WHERE user_id = ?").get(e.fc.uid).n, 1);
    // Yedek: silme-oncesi-YYYYMMDD-HHMM-<id>.db ve içinde silinen işletme hâlâ var
    const files = fs.readdirSync(path.join(e.dir, "backups"));
    const name = files.find((f) => f === `silme-oncesi-20261221-0800-${e.B}.db`);
    assert.ok(name, `yedek yok: ${files.join(",")}`);
    const bak = db_.openDb(path.join(e.dir, "backups", name));
    assert.equal(bak.prepare("SELECT COUNT(*) AS n FROM businesses WHERE id = ?").get(e.B).n, 1);
    bak.close();
    // Kayıtta yalnızca kimlik
    assert.ok(e.logs.includes(`İşletme silindi: id=${e.B}`));
    assert.ok(!e.logs.join("\n").includes("Berber B"));
  } finally {
    await e.close();
  }
});

test("yanlış ad reddedilir, hiçbir şey silinmez ve yedek alınmaz", async () => {
  const e = await start();
  try {
    for (const wrong of ["berber b'nin yeri", "Berber B'nin Yeri ", "", "Kuaför C"]) {
      const r = await e.admin.submit(`/panel/yonetim/isletmeler/${e.B}/sil`, `/panel/yonetim/isletmeler/${e.B}/sil`, { onay_adi: wrong });
      assert.equal(r.status, 400, JSON.stringify(wrong));
      assert.match(r.text, /İşletme adı eşleşmiyor/);
    }
    assert.equal(countsFor(e.db, e.B).businesses, 1);
    assert.ok(!fs.existsSync(path.join(e.dir, "backups")) || fs.readdirSync(path.join(e.dir, "backups")).every((f) => !f.startsWith("silme-oncesi")));
  } finally {
    await e.close();
  }
});

test("CSRF olmadan ve GET ile silinmez", async () => {
  const e = await start();
  try {
    const r = await e.admin.req("POST", `/panel/yonetim/isletmeler/${e.B}/sil`, { onay_adi: "Berber B'nin Yeri" });
    assert.equal(r.status, 403);
    await e.admin.get(`/panel/yonetim/isletmeler/${e.B}/sil?onay_adi=Berber`);
    assert.equal(countsFor(e.db, e.B).businesses, 1);
  } finally {
    await e.close();
  }
});

test("yönetici olmayan kullanıcı silme sayfasını göremez ve silemez", async () => {
  const e = await start();
  try {
    e.db.prepare("UPDATE panel_users SET password_hash = ? WHERE id = ?").run(await auth.hashPassword(PASSWORD), e.fc.uid);
    const owner = new Client(e.base);
    assert.equal((await owner.login("sahip2@ornek.com")).status, 303);
    assert.equal((await owner.get(`/panel/yonetim/isletmeler/${e.B}/sil`)).status, 404);
    const csrf = await owner.csrf("/panel/randevular");
    const r = await owner.req("POST", `/panel/yonetim/isletmeler/${e.B}/sil`, { csrf, onay_adi: "Berber B'nin Yeri" });
    assert.equal(r.status, 404);
    assert.equal(countsFor(e.db, e.B).businesses, 1);
  } finally {
    await e.close();
  }
});

test("yöneticinin kendi işletmesi silinemez", async () => {
  const e = await start();
  try {
    assert.doesNotMatch((await e.admin.get(`/panel/yonetim/isletmeler/${e.A}`)).text, /\/sil"/);
    const page = await e.admin.get(`/panel/yonetim/isletmeler/${e.A}/sil`);
    assert.equal(page.status, 400);
    assert.match(page.text, /Kendi işletmenizi silemezsiniz/);
    const r = await e.admin.submit("/panel/randevular", `/panel/yonetim/isletmeler/${e.A}/sil`, { onay_adi: "Kuaför A" });
    assert.equal(r.status, 400);
    assert.equal(countsFor(e.db, e.A).businesses, 1);
  } finally {
    await e.close();
  }
});

test("yedek alınamazsa silme yapılmaz", async () => {
  const db = db_.openDb(":memory:");
  for (const m of [reminders, notify, bizinfo, review, yon, flows, pdb]) m.migrate(db);
  const B = db_.seedDemoBusiness(db, "222", "B");
  const r = sil.deleteBusiness(db, B, { dbPath: ":memory:", nowMs: NOW });
  assert.equal(r.ok, false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM businesses").get().n, 1);
});

test("tablo keşfi: business_id, user_id ya da appointment_id sütunu olan yeni bir tablo da temizlenir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sil2-"));
  const db = db_.openDb(path.join(dir, "bot.db"));
  for (const m of [reminders, notify, bizinfo, review, yon, flows, pdb]) m.migrate(db);
  const B = db_.seedDemoBusiness(db, "222", "B");
  const K = db_.seedDemoBusiness(db, "333", "K");
  db.exec("CREATE TABLE gelecek_tablo (business_id INTEGER, x TEXT); CREATE TABLE kullanici_tablo (user_id INTEGER, y TEXT)");
  const ub = pdb.createUser(db, { email: "b@ornek.com", passwordHash: "x", businessId: B, nowMs: NOW });
  const uk = pdb.createUser(db, { email: "k@ornek.com", passwordHash: "x", businessId: K, nowMs: NOW });
  db.prepare("INSERT INTO gelecek_tablo VALUES (?, 'a'), (?, 'b')").run(B, K);
  db.prepare("INSERT INTO kullanici_tablo VALUES (?, 'a'), (?, 'b')").run(ub, uk);
  // Abonelik ödemesi muhasebe kaydıdır: işletme silinse de kalır (isletme_id + işletme adı)
  require("../src/odeme").recordManual(db, { businessId: B, plan: "baslangic", months: 1, note: "", userId: ub, nowMs: NOW });
  const r = sil.deleteBusiness(db, B, { dbPath: path.join(dir, "bot.db"), nowMs: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(db.prepare("SELECT isletme_id, isletme_adi, status FROM abonelik_odemeleri").all().map((x) => ({ ...x })), [{ isletme_id: B, isletme_adi: "B", status: "odendi" }]);
  assert.deepEqual(db.prepare("SELECT business_id FROM gelecek_tablo").all().map((x) => x.business_id), [K]);
  assert.deepEqual(db.prepare("SELECT user_id FROM kullanici_tablo").all().map((x) => x.user_id), [uk]);
  db.close();
});
