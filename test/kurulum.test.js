// Kurulum sihirbazı (/panel/kurulum): yönlendirme, ilerleme, adımlar, bitiş ekranı, güvenlik ve QR üretici.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const pdb = require("../src/panel/db");
const auth = require("../src/panel/auth");
const yon = require("../src/yonetim");
const notify = require("../src/notify");
const staffMod = require("../src/staff");
const kurulum = require("../src/kurulum");
const qr = require("../src/qr");
const kp = require("../src/panel/kurulum-page");
const { createPanel } = require("../src/panel/router");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const PASSWORD = "cok-gizli-sifre-123";
const FAKE_BOT = "905550000001"; // sahte numara

async function start() {
  const db = db_.openDb(":memory:");
  const A = db_.seedDemoBusiness(db, "111", "Demo Kuaför");
  const clock = { t: NOW };
  const logs = [];
  const panel = createPanel(db, { now: () => clock.t, log: (...a) => logs.push(a.join(" ")), baseUrl: "https://ornek.test" });
  const server = http.createServer(panel.handle);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { db, A, clock, logs, panel, base, close: () => new Promise((r) => server.close(r)), client: (ip) => new Client(base, ip) };
  // İlk yönetici (eski kurulum bağlantısıyla) Demo Kuaför'ün sahibi olur; kayıt bundan sonra açılır
  const admin = env.client("10.0.0.1");
  const r = await admin.post("/panel/kurulum", { t: panel.setupToken, business_id: String(A), email: "yonetici@ornek.com", password: PASSWORD, password2: PASSWORD });
  assert.equal(r.status, 303);
  env.admin = admin;
  return env;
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

const SIGNUP = { business_name: "Usta Berber", sector: "berber", owner_name: "Mehmet Kaya", email: "mehmet@ornek.com", phone: "0555 000 00 02", password: PASSWORD, sozlesmeler: "1", website: "" };
async function signup(env, form = {}, ip = "20.0.0.1") {
  const c = env.client(ip);
  const r = await c.submit("/panel/kayit", "/panel/kayit", { ...SIGNUP, ...form });
  assert.equal(r.status, 303);
  const u = pdb.getUserByEmail(env.db, (form.email || SIGNUP.email).toLowerCase());
  return { c, r, bid: u.business_id };
}
const biz = (env, id) => pdb.getBusiness(env.db, id);
const st = (env, id) => kurulum.status(env.db, biz(env, id));

// Saat formu: işletmenin şu anki saatleri (sihirbazın beklediği alan adlarıyla)
function hoursForm(env, bid, change = {}) {
  const f = {};
  const h = biz(env, bid).hours;
  for (let d = 0; d < 7; d++) {
    const r = h[String(d)] || [];
    if (r.length) f[`open_${d}`] = "1";
    f[`a1_${d}`] = r[0] ? r[0][0] : "";
    f[`b1_${d}`] = r[0] ? (r[0][1] === "24:00" ? "00:00" : r[0][1]) : "";
    if (r[1]) { f[`a2_${d}`] = r[1][0]; f[`b2_${d}`] = r[1][1]; }
  }
  return { ...f, ...change };
}
// Hizmet formu: işletmenin aktif hizmetleri satır satır
function servicesForm(env, bid, rows) {
  const list = rows || pdb.listServices(env.db, bid).filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, dur: s.duration_min, price: s.price_text ? s.price_text.replace(/ TL$/, "") : "" }));
  const f = { n: String(list.length) };
  list.forEach((r, i) => {
    if (r.id) f[`id_${i}`] = String(r.id);
    f[`name_${i}`] = r.name;
    f[`dur_${i}`] = String(r.dur);
    f[`price_${i}`] = r.price;
  });
  return f;
}
async function finishSteps123(env, c, bid) {
  assert.equal((await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Fatih Mah. Örnek Cad. No:1, Merkez/Kütahya" })).status, 303);
  assert.equal((await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid))).status, 303);
  assert.equal((await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", servicesForm(env, bid))).status, 303);
}

// ---------------------------------------------------------------- QR üretici

test("QR: Reed-Solomon, biçim ve sürüm bitleri bilinen değerlerle aynı", () => {
  // ISO 18004 / "HELLO WORLD" 1-M örneği
  assert.deepEqual(qr.rsEncode([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  assert.equal(qr.formatBits(0).toString(2).padStart(15, "0"), "101010000010010"); // M, maske 0
  assert.equal(qr.versionBits(7), 0x07c94);
});

test("QR: wa.me bağlantısı geçerli matrise dönüşür (başvuru kütüphanesiyle doğrulanmış çıktı), SVG temiz", () => {
  const link = kp.waLink(FAKE_BOT, "Merhaba");
  assert.equal(link, `https://wa.me/${FAKE_BOT}?text=Merhaba`);
  const r = qr.encode(link);
  assert.deepEqual([r.version, r.mask, r.size], [3, 2, 29]);
  const bits = r.modules.map((row) => row.map((c) => (c ? 1 : 0)).join("")).join("\n");
  // Aynı metin, sürüm ve maskeyle python-qrcode kütüphanesinin ürettiği matrisin özeti
  assert.equal(crypto.createHash("sha256").update(bits).digest("hex"), "6fc2ccd200d48ca1222404bd68aa34df586e3e689c95215b950cecc8f372224b");
  // Üç köşede konum deseni
  for (const [x0, y0] of [[0, 0], [r.size - 7, 0], [0, r.size - 7]]) {
    for (let i = 0; i < 7; i++) {
      assert.equal(r.modules[y0][x0 + i], true);
      assert.equal(r.modules[y0 + 6][x0 + i], true);
      assert.equal(r.modules[y0 + i][x0], true);
    }
    assert.equal(r.modules[y0 + 1][x0 + 1], false);
    assert.equal(r.modules[y0 + 3][x0 + 3], true);
  }
  const svg = qr.toSvg(link, { label: "Okut <b>" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 37 37" role="img" aria-label="Okut &lt;b&gt;"/);
  assert.match(svg, /<\/svg>$/);
  assert.doesNotMatch(svg, /<script|on\w+=/i);
  assert.equal((svg.match(/h1v1h-1z/g) || []).length, bits.split("").filter((b) => b === "1").length);
  // Uzun metin: daha büyük sürüm; sığmayan metin hata
  assert.ok(qr.encode("x".repeat(200)).version >= 9);
  assert.throws(() => qr.encode("x".repeat(400)), /çok uzun/);
});

// ---------------------------------------------------------------- yönlendirme ve ilerleme

test("yeni kayıt: sihirbazla başlar (%20), girişte sihirbaza gider, diğer sayfalarda kapatılabilir şerit", async () => {
  const env = await start();
  try {
    const { c, r, bid } = await signup(env);
    assert.equal(r.location, "/panel/kurulum/adres?ok=hesap&d=0");
    assert.equal(biz(env, bid).kurulum_gerekli, 1);
    const s = st(env, bid);
    assert.deepEqual([s.doneCount, s.total, s.percent, s.next, s.complete], [1, 5, 20, "adres", false]);
    // şablondan gelen saat ve hizmetler gözden geçirilmeden tamam sayılmaz
    assert.equal(s.done.saatler, false);
    assert.equal(s.done.hizmetler, false);

    const page = await c.get(r.location);
    assert.equal(page.status, 200);
    assert.match(page.text, /Kurulum %20/);
    assert.match(page.text, /1 \/ 4/);
    assert.match(page.text, /--from:0%;--to:20%/);
    assert.match(page.text, /aria-valuenow="20"/);
    assert.match(page.text, /class="wz-ck a"/); // "Hesap" tiki çizilerek gelir
    assert.match(page.text, /Hesabınız açıldı/);
    assert.match(page.text, /Müşterilerimiz adres sorduğunda bunu göndereceğiz\./);
    assert.equal((await c.get("/panel/kurulum")).location, "/panel/kurulum/adres");

    // giriş: kurulum bitene kadar sihirbaza
    const c2 = env.client("20.0.0.9");
    const login = await c2.login("mehmet@ornek.com");
    assert.equal(login.location, "/panel/kurulum");

    // diğer sayfalarda şerit; oturum boyunca kapatılabilir
    const home = await c2.get("/panel/hizmetler");
    assert.match(home.text, /Kurulum %20 tamamlandı · <a href="\/panel\/kurulum">Devam et →<\/a>/);
    const hide = await c2.submit("/panel/hizmetler", "/panel/kurulum/gizle", { geri: "/panel/hizmetler" });
    assert.equal(hide.status, 303);
    assert.equal(hide.location, "/panel/hizmetler");
    assert.doesNotMatch((await c2.get("/panel/hizmetler")).text, /Devam et →/);
    // açık yönlendirme yok
    for (const geri of ["https://kotu.example", "//kotu.example", "/panel/../x", "/baska"]) {
      assert.equal((await c2.submit("/panel/hizmetler", "/panel/kurulum/gizle", { geri })).location, "/panel/randevular", geri);
    }
    // diğer tarayıcı oturumunda şerit duruyor
    assert.match((await c.get("/panel/randevular")).text, /Kurulum %20 tamamlandı/);
  } finally {
    await env.close();
  }
});

test("eski işletmeler zorla yönlendirilmez; adres + saat + hizmet varsa tamam sayılır", async () => {
  const env = await start();
  try {
    // Demo Kuaför: adres yok, ama sihirbazdan önce açıldı → yönlendirme ve şerit yok
    const login = await env.client().login("yonetici@ornek.com");
    assert.equal(login.location, "/panel/randevular");
    assert.doesNotMatch((await env.admin.get("/panel/randevular")).text, /Kurulum %/);
    let s = st(env, env.A);
    assert.equal(s.required, false);
    assert.equal(s.complete, false);
    assert.equal(s.done.saatler, true); // eskilerde onay işareti aranmaz
    assert.equal(s.done.hizmetler, true);
    env.db.prepare("UPDATE businesses SET address = 'Örnek Mah. 1' WHERE id = ?").run(env.A);
    s = st(env, env.A);
    assert.deepEqual([s.complete, s.percent, s.next], [true, 100, null]);
    assert.equal((await env.admin.get("/panel/kurulum")).location, "/panel/kurulum/tamam");
    // eski kurulum bağlantısı akışı bozulmadı: kullanıcı varken ?t= ile 410
    assert.equal((await env.client().get("/panel/kurulum?t=" + "a".repeat(48))).status, 410);
    // oturumsuz sihirbaz: girişe
    assert.equal((await env.client().get("/panel/kurulum")).location, "/panel/giris");
    assert.equal((await env.client().get("/panel/kurulum/adres")).location, "/panel/giris");
  } finally {
    await env.close();
  }
});

// ---------------------------------------------------------------- adımlar

test("adım 1 adres: boşsa ve uzunsa alan yanında hata, değer korunur; kayıtta teşvik ve sıradaki adım", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const empty = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "  " });
    assert.equal(empty.status, 400);
    assert.match(empty.text, /aria-invalid="true" aria-describedby="e-address"/);
    assert.match(empty.text, /<p class="wz-err" id="e-address">Adresinizi yazın/);
    const long = "Ç".repeat(201);
    const tooLong = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: long });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.text, /en fazla 200 karakter/);
    assert.ok(tooLong.text.includes(`>${long}</textarea>`)); // değer korunur
    const xss = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "<script>x</script>" });
    assert.equal(xss.status, 303);
    assert.equal(xss.location, "/panel/kurulum/saatler?ok=adres&d=20");
    const p = await c.get("/panel/kurulum/adres");
    assert.ok(p.text.includes("&lt;script&gt;x&lt;/script&gt;</textarea>"));
    assert.doesNotMatch(p.text, /<script/);
    const ok = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Fatih Mah.\nÖrnek Cad. No:1" });
    assert.equal(ok.location, "/panel/kurulum/saatler?ok=adres&d=40");
    assert.equal(biz(env, bid).address, "Fatih Mah., Örnek Cad. No:1");
    const next = await c.get(ok.location);
    assert.match(next.text, /Harika! 🎉/);
    assert.match(next.text, /role="status" aria-live="polite"/);
    assert.match(next.text, /2 \/ 4/);
    assert.equal(st(env, bid).percent, 40);
  } finally {
    await env.close();
  }
});

test("adım 2 saatler: sektör şablonu hazır, satır yanında hata, hafta içine uygula, en az bir açık gün, 00:00 gece yarısı", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env, { sector: "dis", email: "dis@ornek.com" });
    const page = await c.get("/panel/kurulum/saatler");
    assert.match(page.text, /name="open_1" value="1" checked/);
    assert.match(page.text, /name="a2_1" value="13:30"/); // öğle arası korunur
    assert.doesNotMatch(page.text, /name="open_0" value="1" checked/); // Pazar kapalı
    assert.match(page.text, /name="a1_0" value="09:00"/); // kapalı günde açınca hazır saat
    assert.match(page.text, /Hafta içi hepsine uygula/);
    assert.match(page.text, /class="wz-def" type="submit" name="islem" value="devam"/); // Enter "Devam" sayılır

    // Çarşamba hatalı: hata o satırda, girilen değerler korunur
    const bad = await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid, { a1_3: "18:00", b1_3: "09:00", a2_3: "", b2_3: "" }));
    assert.equal(bad.status, 400);
    assert.match(bad.text, /<p class="wz-err" id="e-d3">kapanış saati açılıştan sonra olmalı\.<\/p>/);
    assert.match(bad.text, /name="a1_3" value="18:00" aria-label="Çarşamba açılış" aria-invalid="true"/);
    assert.doesNotMatch(bad.text, /id="e-d1"/);
    assert.equal(biz(env, bid).kurulum_saat_ms, null);

    // Hafta içi hepsine uygula: Pazartesi Salı–Cuma'ya kopyalanır, kaydedilmez
    const before = biz(env, bid).hours_json;
    const ap = await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid, { a1_1: "10:00", b1_1: "19:00", a2_1: "", b2_1: "", a1_5: "08:00", islem: "uygula" }));
    assert.equal(ap.status, 200);
    for (const d of [2, 3, 4, 5]) {
      assert.match(ap.text, new RegExp(`name="a1_${d}" value="10:00"`));
      assert.match(ap.text, new RegExp(`name="b1_${d}" value="19:00"`));
      assert.doesNotMatch(ap.text, new RegExp(`name="a2_${d}"`));
    }
    assert.match(ap.text, /name="a1_6" value="09:00"/); // Cumartesi değişmez
    assert.match(ap.text, /Salı–Cuma&#39;ya uygulandı/);
    assert.equal(biz(env, bid).hours_json, before);

    // hepsi kapalı
    const allClosed = {};
    for (let d = 0; d < 7; d++) allClosed[`a1_${d}`] = "09:00";
    const none = await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", allClosed);
    assert.equal(none.status, 400);
    assert.match(none.text, /En az bir gün açık olmalı/);

    // kayıt: 00:00 kapanış gece yarısı (24:00) sayılır
    const ok = await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid, { a1_6: "10:00", b1_6: "00:00" }));
    assert.equal(ok.status, 303);
    assert.equal(ok.location, "/panel/kurulum/adres?ok=saatler&d=20"); // adres hâlâ eksik: en baştaki eksik adım
    const h = biz(env, bid).hours;
    assert.deepEqual(h["6"], [["10:00", "24:00"]]);
    assert.deepEqual(h["1"], [["09:00", "12:30"], ["13:30", "18:00"]]);
    assert.equal(biz(env, bid).kurulum_saat_ms, NOW);
    assert.equal(st(env, bid).done.saatler, true);
    assert.match((await c.get(ok.location)).text, /Çok iyi gidiyorsunuz/);
  } finally {
    await env.close();
  }
});

test("adım 3 hizmetler: şablon satırları, ekle/kaldır, satır yanında hata, en az 1 hizmet, fiyat biçimi, başka işletmenin hizmeti", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const page = await c.get("/panel/kurulum/hizmetler");
    assert.match(page.text, /name="n" value="3"/);
    assert.match(page.text, /name="name_0" value="Saç kesimi"/);
    assert.match(page.text, /<option value="15" selected>15 dk<\/option>/); // berber: Sakal 15 dk
    assert.match(page.text, /inputmode="numeric"/);
    assert.match(page.text, /\+ Hizmet ekle/);

    const base = servicesForm(env, bid);
    const add = await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", { ...base, islem: "ekle" });
    assert.equal(add.status, 200);
    assert.match(add.text, /name="n" value="4"/);
    assert.match(add.text, /name="name_3" value=""/);
    const del = await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", { ...base, sil: "1" });
    assert.equal(del.status, 200);
    assert.match(del.text, /name="n" value="2"/);
    assert.doesNotMatch(del.text, /value="Saç \+ sakal"/);
    assert.equal(pdb.listServices(env.db, bid).filter((s) => s.active).length, 3); // ekle/kaldır kaydetmez

    // fiyatı var ama adı boş satır: o satırda hata, diğer değerler korunur
    const bad = await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", { ...base, name_1: "", price_1: "250" });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /<p class="wz-err" id="e-r1">Hizmet adı boş olamaz\.<\/p>/);
    assert.match(bad.text, /name="price_1" value="250"/);
    assert.match(bad.text, /name="name_0" value="Saç kesimi"/);

    // hepsi kaldırıldı
    const none = await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", { n: "1", name_0: "", price_0: "" });
    assert.equal(none.status, 400);
    assert.match(none.text, /En az bir hizmet ekleyin/);

    // başka işletmenin hizmet kimliği: o hizmete dokunulmaz, yeni hizmet olarak eklenir
    const foreign = pdb.listServices(env.db, env.A)[0];
    const [s0, , s2] = pdb.listServices(env.db, bid).filter((s) => s.active);
    const ok = await c.submit(
      "/panel/kurulum/hizmetler",
      "/panel/kurulum/hizmetler",
      servicesForm(env, bid, [
        { id: s0.id, name: "Saç kesimi", dur: 30, price: "1200" },
        { id: s2.id, name: "Sakal", dur: 20, price: "1.500" },
        { id: foreign.id, name: "Çocuk tıraşı", dur: 45, price: "Ücretsiz" },
        { name: "", dur: 30, price: "" }, // boş yeni satır yok sayılır
      ])
    );
    assert.equal(ok.status, 303);
    assert.equal(ok.location, "/panel/kurulum/adres?ok=hizmetler&d=20");
    const active = pdb.listServices(env.db, bid).filter((s) => s.active).map((s) => [s.name, s.duration_min, s.price_text]);
    assert.deepEqual(active, [["Saç kesimi", 30, "1.200 TL"], ["Sakal", 20, "1.500 TL"], ["Çocuk tıraşı", 45, "Ücretsiz"]]);
    // kaldırılan hizmet silinmez, pasif olur
    assert.deepEqual(pdb.listServices(env.db, bid).filter((s) => !s.active).map((s) => s.name), ["Saç + sakal"]);
    assert.deepEqual(pdb.getServiceAny(env.db, env.A, foreign.id), foreign);
    assert.equal(biz(env, bid).kurulum_hizmet_ms, NOW);
    // fiyat forma "TL"siz gelir; 20 dk gibi listede olmayan süre seçenek olarak eklenir
    const again = await c.get("/panel/kurulum/hizmetler");
    assert.match(again.text, /name="price_0" value="1.200"/);
    assert.match(again.text, /<option value="20" selected>20 dk<\/option>/);
    assert.equal(kp.priceFromForm("75"), "75 TL");
    assert.equal(kp.priceToForm("300 TL"), "300");
  } finally {
    await env.close();
  }
});

test("adım 4 ve bitiş: numara bekliyor / bağlı değişkenleri, maskeli kayıt, özet ve isteğe bağlı liste", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    assert.equal((await c.get("/panel/kurulum/dene")).location, "/panel/kurulum/adres"); // önce 1–3
    assert.equal((await c.submit("/panel/kurulum/adres", "/panel/kurulum/dene", {})).location, "/panel/kurulum/adres");
    await finishSteps123(env, c, bid);
    let s = st(env, bid);
    assert.deepEqual([s.percent, s.next, s.readyToFinish, s.complete], [80, "dene", true, false]);

    // numara bağlı değil (bekliyor:): destek hattına yazma düğmesi; kayıt bir kez, maskeli
    const w = await c.get("/panel/kurulum/dene");
    assert.equal(w.status, 200);
    assert.match(w.text, /Numaranızı birlikte bağlayalım/);
    const support = notify.normalizeOwnerPhone(yon.SUPPORT_PHONE).phone;
    const expected = `https://wa.me/${support}?text=${encodeURIComponent("Merhaba, Usta Berber için WhatsApp numaramı Dijital Sekreterim'e bağlamak istiyorum.")}`;
    assert.ok(w.text.includes(`href="${expected.replace(/'/g, "&#39;")}"`), "destek bağlantısı");
    assert.match(w.text, /Kurulumu bitir/);
    await c.get("/panel/kurulum/dene");
    const notes = env.logs.filter((l) => l.startsWith("Kurulum:"));
    assert.deepEqual(notes, [`Kurulum: işletme #${bid} WhatsApp numarası bağlı değil, destek hattına yönlendirildi`]);
    assert.ok(env.logs.every((l) => !l.includes("Usta Berber") && !l.includes("905550000002") && !l.includes("Mehmet")), "kayıtlarda ad/numara yok");
    assert.equal(biz(env, bid).kurulum_dene_ms, NOW);

    // bağlı, bot numarası girilmemiş
    env.db.prepare("UPDATE businesses SET phone_number_id = '100000000000777' WHERE id = ?").run(bid);
    const w2 = await c.get("/panel/kurulum/dene");
    assert.match(w2.text, /işletmenizin WhatsApp numarasına "Merhaba" yazıp/);
    assert.doesNotMatch(w2.text, /<svg[^>]+role="img"/);
    // bağlı + bot numarası: wa.me düğmesi ve QR
    kurulum.setWaPhone(env.db, bid, FAKE_BOT);
    const w3 = await c.get("/panel/kurulum/dene");
    assert.ok(w3.text.includes(`href="https://wa.me/${FAKE_BOT}?text=Merhaba" target="_blank" rel="noopener">WhatsApp'ta dene</a>`));
    assert.ok(w3.text.includes(qr.toSvg(`https://wa.me/${FAKE_BOT}?text=Merhaba`, { label: "WhatsApp'ta denemek için telefonunuzla okutun" })));
    assert.match(w3.text, /Kendinize bir randevu alın, nasıl çalıştığını görün\./);

    // bitir
    const fin = await c.submit("/panel/kurulum/dene", "/panel/kurulum/dene", {});
    assert.equal(fin.location, "/panel/kurulum/tamam?ok=dene&d=80");
    assert.equal(biz(env, bid).kurulum_bitti_ms, NOW);
    const done = await c.get(fin.location);
    assert.match(done.text, /Hazırsınız! 🚀/);
    assert.match(done.text, /Bitti! Botunuz hazır 🚀/);
    assert.match(done.text, /<li>3 hizmet<\/li><li>Haftada 6 gün açık<\/li><li>Adres kaydedildi<\/li>/);
    assert.match(done.text, /class="wz-conf"/);
    assert.equal((done.text.match(/<i style="--x:/g) || []).length, 12);
    assert.match(done.text, /href="\/panel\/randevular">Takvime git</);
    assert.match(done.text, /Sonraki adımlar \(isteğe bağlı\)/);
    const nextPart = (t) => t.slice(t.indexOf("Sonraki adımlar"));
    assert.equal((nextPart(done.text).match(/\(tamamlandı\)/g) || []).length, 0);
    for (const h of ["/panel/personel", "/panel/bildirimler", "/panel/bilgiler"]) assert.ok(done.text.includes(`href="${h}"`), h);
    // veri gelince kendiliğinden ✅ (Google için yorum ve harita bağlantısı birlikte)
    staffMod.addStaff(env.db, bid, { name: "Ahmet" }, NOW);
    notify.saveSettings(env.db, bid, { notify_phone: "905550000003", notify_new: 1, notify_cancel: 1 }, NOW);
    env.db.prepare("UPDATE businesses SET review_url = 'https://g.page/r/ornek', maps_url = 'https://maps.app.goo.gl/ornek' WHERE id = ?").run(bid);
    const done2 = await c.get("/panel/kurulum/tamam");
    assert.equal((nextPart(done2.text).match(/\(tamamlandı\)/g) || []).length, 3);
    assert.doesNotMatch(done2.text, /class="wz-conf"/); // konfeti yalnızca bitişte bir kez

    // tamamlanınca: şerit yok, giriş takvime
    assert.doesNotMatch((await c.get("/panel/randevular")).text, /Kurulum %/);
    assert.equal((await env.client("20.0.0.8").login("mehmet@ornek.com")).location, "/panel/randevular");
    s = st(env, bid);
    assert.deepEqual([s.complete, s.percent], [true, 100]);
  } finally {
    await env.close();
  }
});

test("tamamlanan adımı düzenleme en baştaki eksik adıma, kurulum bittiyse bitiş ekranına döner", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Eski adres" });
    await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid));
    // adım listesinde tamamlanan adımlar ve sıradaki adım bağlantı, ileri adımlar değil
    const p = await c.get("/panel/kurulum/hizmetler");
    assert.match(p.text, /href="\/panel\/kurulum\/adres"/);
    assert.match(p.text, /href="\/panel\/kurulum\/saatler"/);
    assert.doesNotMatch(p.text, /href="\/panel\/kurulum\/dene"/);
    assert.match(p.text, /aria-current="step"/);
    const edit = await c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Yeni adres" });
    assert.equal(edit.location, "/panel/kurulum/hizmetler?ok=adres&d=60");
    await c.submit("/panel/kurulum/hizmetler", "/panel/kurulum/hizmetler", servicesForm(env, bid));
    await c.submit("/panel/kurulum/dene", "/panel/kurulum/dene", {});
    const after = await c.submit("/panel/kurulum/saatler", "/panel/kurulum/saatler", hoursForm(env, bid));
    assert.equal(after.location, "/panel/kurulum/tamam?ok=kaydedildi&d=100");
    assert.match((await c.get(after.location)).text, /Kaydedildi ✅/);
    // bittikten sonra adres silinse de kurulum tamam kalır
    env.db.prepare("UPDATE businesses SET address = NULL WHERE id = ?").run(bid);
    assert.equal(st(env, bid).complete, true);
  } finally {
    await env.close();
  }
});

// ---------------------------------------------------------------- güvenlik ve erişim

test("askıdaki / süresi biten işletmede sihirbaz salt okunur; CSRF ve işletme sınırı", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const other = await signup(env, { email: "diger@ornek.com", business_name: "Diğer Berber" }, "20.0.0.2");
    // CSRF
    const nocsrf = await c.post("/panel/kurulum/adres", { address: "Saldırı" });
    assert.equal(nocsrf.status, 403);
    const wrong = await c.post("/panel/kurulum/adres", { address: "Saldırı", csrf: await other.c.csrf("/panel/kurulum/adres") });
    assert.equal(wrong.status, 403);
    assert.equal(biz(env, bid).address, null);
    // her kullanıcı yalnızca kendi işletmesini değiştirir
    await other.c.submit("/panel/kurulum/adres", "/panel/kurulum/adres", { address: "Diğerinin adresi" });
    assert.equal(biz(env, bid).address, null);
    assert.equal(biz(env, other.bid).address, "Diğerinin adresi");
    assert.doesNotMatch((await c.get("/panel/kurulum/adres")).text, /Diğerinin adresi/);

    // askıya alındı: sayfalar açılır ama değiştirilemez
    env.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(bid);
    for (const p of ["/panel/kurulum/adres", "/panel/kurulum/saatler", "/panel/kurulum/hizmetler"]) {
      const g = await c.get(p);
      assert.equal(g.status, 200, p);
      assert.match(g.text, /<fieldset disabled>/);
      assert.match(g.text, /görüntüleme modunda/);
      assert.doesNotMatch(g.text, /value="devam">Devam<\/button><\/div>/);
      assert.doesNotMatch(g.text, /Hafta içi hepsine uygula|\+ Hizmet ekle|>Kaldır</);
    }
    const csrf = await c.csrf("/panel/kurulum/adres");
    for (const [p, form] of [["/panel/kurulum/adres", { address: "Yeni" }], ["/panel/kurulum/saatler", hoursForm(env, bid)], ["/panel/kurulum/hizmetler", servicesForm(env, bid)], ["/panel/kurulum/dene", {}]]) {
      const r = await c.post(p, { ...form, csrf });
      assert.equal(r.location, "/panel/abonelik", p);
    }
    const b = biz(env, bid);
    assert.deepEqual([b.address, b.kurulum_saat_ms, b.kurulum_hizmet_ms, b.kurulum_bitti_ms], [null, null, null, null]);
    // deneme süresi biten de aynı
    env.db.prepare("UPDATE businesses SET status = 'deneme', trial_ends_ms = ? WHERE id = ?").run(NOW - 1, bid);
    assert.match((await c.get("/panel/kurulum/adres")).text, /<fieldset disabled>/);
  } finally {
    await env.close();
  }
});

test("sihirbaz sayfaları JavaScript'siz, hareket azaltmaya uyar, görünüm geçişi ve erişilebilirlik işaretleri var", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const pages = [];
    pages.push(await c.get("/panel/kurulum/adres"));
    pages.push(await c.get("/panel/kurulum/saatler"));
    pages.push(await c.get("/panel/kurulum/hizmetler"));
    await finishSteps123(env, c, bid);
    pages.push(await c.get("/panel/kurulum/dene"));
    await c.submit("/panel/kurulum/dene", "/panel/kurulum/dene", {});
    pages.push(await c.get("/panel/kurulum/tamam?ok=dene&d=80"));
    for (const p of pages) {
      assert.equal(p.status, 200);
      assert.doesNotMatch(p.text, /<script/i);
      assert.doesNotMatch(p.text, /\son[a-z]+="/i);
      assert.match(p.text, /<html lang="tr">/);
      assert.match(p.text, /@view-transition\{navigation:auto\}/);
      assert.match(p.text, /@media \(prefers-reduced-motion:reduce\)/);
      assert.match(p.text, /view-transition-name:wz-step/);
      assert.match(p.text, /view-transition-name:wz-bar/);
      assert.match(p.text, /role="progressbar"/);
    }
    // yalnızca transform/opacity (+ ilerleme genişliği ve tik çizimi) canlandırılır; ek CSS küçük
    const keyframes = kp.CSS.match(/@keyframes [^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g);
    for (const k of keyframes) {
      const props = [...k.matchAll(/([a-z-]+):/g)].map((m) => m[1]).filter((p) => p !== "navigation");
      for (const p of props) assert.ok(["opacity", "transform", "width", "stroke-dashoffset"].includes(p), `${k.slice(0, 20)}: ${p}`);
    }
    assert.ok(Buffer.byteLength(kp.CSS) < 6 * 1024, `CSS ${Buffer.byteLength(kp.CSS)} bayt`);
    // diğer panel sayfalarında görünüm geçişi yok
    assert.doesNotMatch((await c.get("/panel/hizmetler")).text, /@view-transition/);
  } finally {
    await env.close();
  }
});

test("yönetici: bot numarası girer ve kurulumu tamamlandı sayar; sahip yapamaz", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const page = `/panel/yonetim/isletmeler/${bid}`;
    const edit = await env.admin.get(page);
    assert.match(edit.text, /Kurulum sihirbazı/);
    assert.match(edit.text, /Kurulum %20 tamamlandı/);
    const bad = await env.admin.submit(page, `${page}/kurulum`, { islem: "numara", wa_phone: "123" });
    assert.equal(bad.location, `${page}?k=hatali`);
    assert.equal(biz(env, bid).wa_phone, null);
    const ok = await env.admin.submit(page, `${page}/kurulum`, { islem: "numara", wa_phone: "0555 000 00 01" });
    assert.equal(ok.location, `${page}?k=numara`);
    assert.equal(biz(env, bid).wa_phone, FAKE_BOT);
    assert.match((await env.admin.get(`${page}?k=numara`)).text, /Bot numarası kaydedildi/);
    // sahip yönetim adresine erişemez
    const own = await c.post(`${page}/kurulum`, { islem: "tamam", csrf: await c.csrf("/panel/kurulum/adres") });
    assert.equal(own.status, 404);
    assert.equal(biz(env, bid).kurulum_bitti_ms, null);
    const done = await env.admin.submit(page, `${page}/kurulum`, { islem: "tamam" });
    assert.equal(done.location, `${page}?k=tamam`);
    assert.equal(st(env, bid).complete, true);
    assert.equal((await c.get("/panel/kurulum")).location, "/panel/kurulum/tamam");
    assert.ok(env.logs.every((l) => !l.includes(FAKE_BOT)));
  } finally {
    await env.close();
  }
});

test("bildirimler sayfası kayıtta verilen cep telefonuyla hazır gelir, kaydetmeden açılmaz", async () => {
  const env = await start();
  try {
    const { c, bid } = await signup(env);
    const p = await c.get("/panel/bildirimler");
    assert.match(p.text, /name="notify_phone" value="0555 000 00 02"/);
    assert.equal(notify.getSettings(env.db, bid).notify_phone, null);
    // bilinçli olarak boş kaydedildiyse bir daha doldurulmaz
    await c.submit("/panel/bildirimler", "/panel/bildirimler", { notify_phone: "" });
    assert.match((await c.get("/panel/bildirimler")).text, /name="notify_phone" value=""/);
  } finally {
    await env.close();
  }
});
