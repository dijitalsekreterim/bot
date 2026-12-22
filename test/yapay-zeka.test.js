// Yapay zekâ ile akıcı cevap (deneme): sahte fetch ile; gerçek API'ye istek gitmez. Sahte numaralar.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const yonetim = require("../src/yonetim");
const ai = require("../src/yapay-zeka");
const sss = require("../src/sss");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "10:00");
const KEY = "sk-sahte-anahtar-123";
const ENV = { AI_ENABLED: "1", ANTHROPIC_API_KEY: KEY };
const A = "905551110001";

function setup({ aiOn = true } = {}) {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, "111", "Kuaför A");
  db_.seedDemoBusiness(db, "222", "Kuaför B");
  const biz = (pnid) => db_.getBusinessByPhoneNumberId(db, pnid);
  if (aiOn) ai.setEnabled(db, biz("111").id, true);
  const calls = [];
  const s = { reply: "Evet, kartla ödeme alıyoruz 😊", hang: false, status: 200 };
  const fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    if (s.hang) return new Promise((_, rej) => opts.signal.addEventListener("abort", () => rej(new Error("zaman aşımı"))));
    return { ok: s.status === 200, status: s.status, json: async () => ({ content: [{ type: "text", text: s.reply }] }) };
  };
  const logs = [];
  ai.configure({ env: ENV, fetch, log: (...a) => logs.push(a.join(" ")), timeoutMs: 50 });
  // server.js ile aynı yol
  const send = async (pnid, text, from = A, nowMs = NOW) => {
    const business = biz(pnid);
    const m = { from, name: "Ayşe Yılmaz", text, phoneNumberId: pnid };
    let replies = yonetim.inboundReplies(db, business, m, nowMs, { aiAllowed: ai.enabledFor(business) });
    if (replies.length === 1 && replies[0] && replies[0].ai === true) replies = await ai.resolve(db, business, m, nowMs, () => yonetim.inboundReplies(db, business, m, nowMs, { aiAllowed: false }));
    return replies;
  };
  return { db, biz, calls, s, send, logs };
}
const bodyOf = (r) => String(r && (r.body || r));

test("maskeleme: telefon, e-posta, T.C. kimlik, IBAN ve kart numarası gizlenir; saat, fiyat, kişi sayısı kalır", () => {
  const cases = [
    "Numaram 0532 123 45 67", "+90 532 123 4567 arayın", "05321234567", "beni 532-123-45-67 den ara", "sabit 0274 212 34 56",
    "mail: ayse.yilmaz@ornek.com", "TC 12345678901", "IBAN TR33 0006 1005 1978 6457 8413 26", "kart 4111 1111 1111 1111", "4111-1111-1111-1111",
  ];
  for (const c of cases) {
    const r = ai.redact(c);
    assert.match(r, /\[gizlendi\]/, c);
    assert.doesNotMatch(r, /\d{7,}|532|ornek\.com|4111/, `${c} -> ${r}`);
  }
  assert.equal(ai.redact("Yarın saat 15:30, 2 kişi, 300 TL mi?"), "Yarın saat 15:30, 2 kişi, 300 TL mi?");
  assert.equal(ai.redact("2026 yılında 45 dk"), "2026 yılında 45 dk");
});

test("kapalıyken hiç istek gitmez: ortamda AI_ENABLED yoksa, anahtar yoksa ya da işletme açmadıysa", async () => {
  for (const env of [{}, { AI_ENABLED: "1" }, { ANTHROPIC_API_KEY: KEY }]) {
    const e = setup();
    ai.configure({ env });
    const r = await e.send("111", "Kartla ödeme alıyor musunuz?");
    assert.equal(e.calls.length, 0);
    assert.ok(r.length && !r[0].ai);
    ai.reset();
  }
  const e = setup({ aiOn: false });
  await e.send("111", "Kartla ödeme alıyor musunuz?");
  assert.equal(e.calls.length, 0);
  ai.reset();
});

test("cevap: yalnızca işletme bilgisi ve maskeli mesaj gönderilir; telefon ve ad yok; düğmelerle döner", async () => {
  const e = setup();
  try {
    const r = await e.send("111", "Kartla ödeme var mı? Numaram 0532 123 45 67");
    assert.equal(e.calls.length, 1);
    const c = e.calls[0];
    assert.equal(c.url, ai.API_URL);
    assert.equal(c.opts.headers["x-api-key"], KEY);
    assert.equal(c.body.model, "claude-haiku-5-5");
    assert.equal(c.body.max_tokens, 300);
    assert.ok(c.body.system.some((x) => x.cache_control && x.cache_control.type === "ephemeral"));
    assert.match(c.body.system[0].text, /BILGI_YOK/);
    assert.match(c.body.system[1].text, /Kuaför A/);
    assert.doesNotMatch(c.body.system[1].text, /Kuaför B/);
    const raw = JSON.stringify(c.body);
    assert.doesNotMatch(raw, /905551110001|0532|Ayşe|Yılmaz/);
    assert.match(raw, /\[gizlendi\]/);
    assert.match(bodyOf(r[0]), /kartla ödeme alıyoruz/);
    assert.deepEqual(r[0].options, ["go:book", "go:menu"]);
    assert.equal(ai.usageToday(e.db, e.biz("111").id, NOW), 1);
    assert.ok(!e.logs.some((l) => l.includes(KEY) || /kartla|0532/.test(l)), "anahtar ve metin kayda yazılmaz");
    // Sohbetin önceki turu (maskeli) bir sonraki isteğe eklenir
    await e.send("111", "Peki otopark var mı?");
    assert.equal(e.calls[1].body.messages.length, 3);
    assert.doesNotMatch(JSON.stringify(e.calls[1].body.messages), /0532/);
  } finally { ai.reset(); }
});

test("BILGI_YOK: kural tabanlı akış devreye girer, soru panele yazılır", async () => {
  const e = setup();
  try {
    e.s.reply = "BILGI_YOK";
    const r = await e.send("111", "Köpeğimi getirebilir miyim?");
    assert.equal(e.calls.length, 1);
    assert.match(bodyOf(r[0]), /Bu konuda bilgim yok, işletmeye iletiyorum/);
    assert.equal(sss.listQuestions(e.db, e.biz("111").id).length, 1);
  } finally { ai.reset(); }
});

test("zaman aşımı ve hata: kural tabanlı cevap", async () => {
  const e = setup();
  try {
    e.s.hang = true;
    let r = await e.send("111", "Kartla ödeme alıyor musunuz?");
    assert.ok(r.length && !r[0].ai);
    assert.equal(e.calls.length, 1);
    e.s.hang = false;
    e.s.status = 500;
    r = await e.send("111", "Kartla ödeme alıyor musunuz?", "905551110009");
    assert.ok(r.length && !r[0].ai);
  } finally { ai.reset(); }
});

test("günlük sınır ve müşteri başına saatlik sınır: aşılınca istek gitmez", async () => {
  const e = setup();
  try {
    ai.configure({ env: { ...ENV, AI_DAILY_LIMIT: "2" } });
    await e.send("111", "Kartla ödeme var mı?", "905551110011");
    await e.send("111", "Kartla ödeme var mı?", "905551110012");
    const r = await e.send("111", "Kartla ödeme var mı?", "905551110013");
    assert.equal(e.calls.length, 2);
    assert.ok(r.length && !r[0].ai);
    // Ertesi gün yeniden
    await e.send("111", "Kartla ödeme var mı?", "905551110013", NOW + 24 * 3600 * 1000);
    assert.equal(e.calls.length, 3);
    ai.configure({ env: ENV });
    const before = e.calls.length;
    for (let i = 0; i < 22; i++) await e.send("111", `Kartla ödeme var mı ${i}?`, "905551110020", NOW + 2 * 24 * 3600 * 1000 + i);
    assert.equal(e.calls.length - before, 20);
  } finally { ai.reset(); }
});

test("randevu akışı önceliklidir: randevu isteği ve randevu adımındaki mesaj yapay zekâya gitmez", async () => {
  const e = setup();
  try {
    let r = await e.send("111", "yarın saat 15 saç kesimi randevu");
    assert.equal(e.calls.length, 0);
    assert.match(bodyOf(r[0]), /Randevu özeti|boş saat|hangi/i);
    r = await e.send("111", "kartla ödeme var mı?");
    assert.equal(e.calls.length, 0, "randevu adımındayken kural tabanlı");
  } finally { ai.reset(); }
});

test("işletmeler arası ayrım: açmayan işletmeye istek gitmez; geçmiş işletmeye özel", async () => {
  const e = setup();
  try {
    await e.send("222", "Kartla ödeme var mı?");
    assert.equal(e.calls.length, 0);
    ai.setEnabled(e.db, e.biz("222").id, true);
    await e.send("111", "Kartla ödeme var mı?");
    await e.send("222", "Otopark var mı?");
    assert.equal(e.calls[1].body.messages.length, 1, "B'nin isteğinde A'nın sohbeti yok");
    assert.match(e.calls[1].body.system[1].text, /Kuaför B/);
    assert.doesNotMatch(e.calls[1].body.system[1].text, /Kuaför A/);
  } finally { ai.reset(); }
});

test("panel: açma kutusu yalnızca sunucuda açıksa görünür ve kaydedilir", async () => {
  const http = require("node:http");
  const { createPanel } = require("../src/panel/router");
  const db = db_.openDb(":memory:");
  const bid = db_.seedDemoBusiness(db, "111", "Kuaför A");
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
  try {
    await req("POST", "/panel/kurulum", { t: panel.setupToken, business_id: String(bid), email: "sahip@ornek.com", password: "cok-gizli-sifre-123", password2: "cok-gizli-sifre-123" });
    ai.configure({ env: {} });
    let r = await req("GET", "/panel/sorular");
    assert.doesNotMatch(r.text, /Yapay zekâ ile akıcı cevap/);
    ai.configure({ env: ENV });
    r = await req("GET", "/panel/sorular");
    assert.match(r.text, /Yapay zekâ ile akıcı cevap \(deneme\)/);
    const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(r.text)[1];
    r = await req("POST", "/panel/sorular/yapay-zeka", { csrf, on: "1" });
    assert.equal(r.location, "/panel/sorular?m=yapay_zeka");
    assert.equal(db.prepare("SELECT ai_on FROM businesses WHERE id = ?").get(bid).ai_on, 1);
  } finally {
    await new Promise((r) => server.close(r));
    ai.reset();
  }
});
