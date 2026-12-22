// WhatsApp formu yükseltmesi: boş saatler tek seçimli kutucuklarla (ChipsSelector), ilk kutucuk en yakın saat;
// Meta sınırı (20 seçenek) aşılırsa ya da 2'den az seçenek varsa eski açılır liste (Dropdown). Az hizmet varsa
// hizmetler de kutucuk. Tarih ve hizmet değişince saatler aynı ekranda data_exchange ile yenilenir.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const flows = require("../src/flows");
const flowtoken = require("../src/flowtoken");
const yon = require("../src/yonetim");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const PNID = "123456789";
const PHONE = "905551112233";
const KEYS = flows.loadKeys(fs.mkdtempSync(path.join(os.tmpdir(), "kutucuk-")));
flowtoken.configure(KEYS.tokenSecret);

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// Salı (2026-12-22) tam olarak n boş saat: 09:00'dan başlayan 30 dk'lık adımlar, 30 dk'lık hizmet
function env({ tuesdaySlots = 8, services = null } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  flows.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID, "Kuaför A");
  const hours = { 0: [], 1: [], 2: tuesdaySlots ? [["09:00", hhmm(9 * 60 + tuesdaySlots * 30)]] : [], 3: [], 4: [], 5: [], 6: [] };
  db.prepare("UPDATE businesses SET hours_json = ?, booking_days = 3 WHERE id = ?").run(JSON.stringify(hours), id);
  if (services) {
    db.prepare("DELETE FROM services WHERE business_id = ?").run(id);
    const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, sort) VALUES (?, ?, 30, ?)");
    for (let i = 0; i < services; i++) ins.run(id, `Hizmet ${i + 1}`, i);
  }
  const clock = { t: NOW };
  const ep = flows.createEndpoint({ db, privateKey: KEYS.privateKey, appSecret: "s", now: () => clock.t, isBlocked: yon.isBlocked, send: async () => true, log: () => {} });
  const svc = db_.getServices(db, id);
  const call = (data, action = "data_exchange") => {
    const enc = flows.encryptRequest({ version: "3.0", action, screen: "RANDEVU", flow_token: flowtoken.makeToken(id, PHONE, clock.t), data }, crypto.createPublicKey(KEYS.publicPem));
    const raw = Buffer.from(JSON.stringify(enc.body));
    const r = ep.handleRaw(raw, "sha256=" + crypto.createHmac("sha256", "s").update(raw).digest("hex"));
    assert.equal(r.status, 200);
    return flows.decryptResponse(r.body, enc.aesKey, enc.iv);
  };
  const form = (extra = {}) => call({ islem: "tarih", hizmet: String(svc[0].id), personel: "any", tarih: "2026-12-22", ad: "", ...extra }).data;
  return { db, id, svc, call, form };
}

const findAll = (node, pred, out = []) => {
  if (Array.isArray(node)) node.forEach((n) => findAll(n, pred, out));
  else if (node && typeof node === "object") {
    if (pred(node)) out.push(node);
    Object.values(node).forEach((v) => findAll(v, pred, out));
  }
  return out;
};

test("Flow JSON: sürüm 7.3; saat ve hizmet için kutucuk + açılır liste ikilisi, görünürlük veriden", () => {
  const j = flows.buildFlowJson({ sector: "kuafor" });
  assert.equal(j.version, "7.3");
  assert.equal(j.data_api_version, "4.0");
  const screen = j.screens.find((s) => s.id === "RANDEVU");
  const saatChip = findAll(screen.layout, (n) => n.name === "saat_kutucuk")[0];
  assert.equal(saatChip.type, "ChipsSelector");
  assert.equal(saatChip["max-selected-items"], 1);
  assert.equal(saatChip.visible, "${data.saat_kutucuk_gorunur}");
  assert.equal(saatChip.required, "${data.saat_kutucuk_gorunur}");
  assert.equal(saatChip["on-select-action"], undefined, "saat seçmek sunucuya gitmez");
  const saatList = findAll(screen.layout, (n) => n.name === "saat")[0];
  assert.equal(saatList.type, "Dropdown");
  assert.equal(saatList.visible, "${data.saat_liste_gorunur}");
  const hizmetChip = findAll(screen.layout, (n) => n.name === "hizmet_kutucuk")[0];
  assert.equal(hizmetChip.type, "ChipsSelector");
  assert.equal(hizmetChip["max-selected-items"], 1);
  assert.equal(hizmetChip["on-select-action"].name, "data_exchange", "hizmet değişince saatler aynı ekranda yenilenir");
  const cal = findAll(screen.layout, (n) => n.type === "CalendarPicker")[0];
  assert.equal(cal["unavailable-dates"], "${data.kapali_tarihler}");
  assert.equal(cal["on-select-action"].name, "data_exchange");
  // Etiketler Meta sınırları içinde (ChipsSelector 80, Dropdown 20, CalendarPicker 40)
  for (const c of findAll(screen.layout, (n) => n.type === "ChipsSelector")) assert.ok(c.label.length <= 80);
  for (const c of findAll(screen.layout, (n) => n.type === "Dropdown")) assert.ok(c.label.length <= 20);
  // Devam düğmesi iki saat alanını da gönderir
  const footer = findAll(screen.layout, (n) => n.type === "Footer")[0];
  assert.equal(footer["on-click-action"].payload.saat_kutucuk, "${form.saat_kutucuk}");
  assert.equal(footer["on-click-action"].payload.saat, "${form.saat}");
});

test("saatler: tam 20 boş saatte kutucuk (sınır), 21'de açılır liste", () => {
  const at20 = env({ tuesdaySlots: 20 }).form();
  assert.equal(at20.saat_kutucuk_gorunur, true);
  assert.equal(at20.saat_liste_gorunur, false);
  assert.equal(at20.saat_kutucuklari.length, 20);
  const at21 = env({ tuesdaySlots: 21 }).form();
  assert.equal(at21.saat_kutucuk_gorunur, false);
  assert.equal(at21.saat_liste_gorunur, true);
  assert.equal(at21.saatler.length, 21);
});

test("saatler: tek boş saat varsa kutucuk olmaz (Meta en az 2 seçenek ister), açılır liste", () => {
  const d = env({ tuesdaySlots: 1 }).form();
  assert.equal(d.saat_kutucuk_gorunur, false);
  assert.equal(d.saat_liste_gorunur, true);
  assert.deepEqual(d.saatler.map((x) => x.id), ["09:00"]);
});

test("saatler: ilk kutucuk en yakın saat, '⚡ 09:00 (en yakın)' etiketiyle", () => {
  const d = env({ tuesdaySlots: 4 }).form();
  assert.deepEqual(d.saat_kutucuklari[0], { id: "09:00", title: "⚡ 09:00 (en yakın)" });
  assert.deepEqual(d.saat_kutucuklari.slice(1).map((x) => x.title), ["09:30", "10:00", "10:30"]);
  // açılır listede de en yakın saat işaretli
  assert.equal(d.saatler[0].title, "⚡ 09:00 (en yakın)");
});

test("boş gün: hiç boş saat yoksa 'Boş saat yok' açılır liste ve açıklama", () => {
  const d = env({ tuesdaySlots: 0 }).form();
  assert.equal(d.saat_kutucuk_gorunur, false);
  assert.equal(d.saat_liste_gorunur, true);
  assert.equal(d.saatler[0].enabled, false);
  assert.equal(d.saat_yok, true);
  assert.equal(d.saat_kutucuklari.length, 2, "gizli kutucuk bileşeni için geçerli yer tutucu");
});

test("hizmetler: 6 hizmete kadar kutucuk, 7'de açılır liste; tek hizmette açılır liste", () => {
  const six = env({ services: 6 }).form();
  assert.equal(six.hizmet_kutucuk_gorunur, true);
  assert.equal(six.hizmet_kutucuklari.length, 6);
  assert.match(six.hizmet_kutucuklari[0].title, /Hizmet 1 · 30 dk/);
  const seven = env({ services: 7 }).form();
  assert.equal(seven.hizmet_kutucuk_gorunur, false);
  assert.equal(seven.hizmet_liste_gorunur, true);
  const one = env({ services: 1 }).form();
  assert.equal(one.hizmet_kutucuk_gorunur, false);
  assert.equal(one.hizmet_liste_gorunur, true);
});

test("hizmet kutucuğundan seçim (dizi) saatleri yeniler ve seçili kalır", () => {
  const e = env({ services: 3 });
  const d = e.call({ islem: "hizmet", hizmet_kutucuk: [String(e.svc[1].id)], hizmet: "", personel: "any", tarih: "2026-12-22", ad: "" }).data;
  assert.equal(d.secili_hizmet, String(e.svc[1].id));
  assert.deepEqual(d.secili_hizmet_kutucuk, [String(e.svc[1].id)]);
  assert.ok(d.saat_kutucuklari.length > 0);
});

test("kutucuktan seçilen saatle devam ve onay: randevu doğru saate alınır", () => {
  const e = env({ tuesdaySlots: 6 });
  const base = { hizmet: String(e.svc[0].id), personel: "any", tarih: "2026-12-22", ad: "Can Test" };
  const s = e.call({ islem: "devam", ...base, saat_kutucuk: ["10:00"], saat: "" });
  assert.equal(s.screen, "OZET");
  assert.equal(s.data.saat, "10:00");
  const ok = e.call({ islem: "onayla", ...base, saat: "10:00" });
  assert.equal(ok.screen, "SUCCESS");
  const a = e.db.prepare("SELECT start_ms FROM appointments").get();
  assert.equal(a.start_ms, localToMs(2026, 12, 22, "10:00"));
});

test("kurulum yeni form içeriğini taslak olarak yükler, yayınlamaz", async () => {
  const calls = [];
  const fakeFetch = async (url, o) => {
    calls.push({ url, body: o.body });
    if (/\/flows$/.test(url)) return { ok: true, status: 200, json: async () => ({ id: "777" }) };
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
  const res = await flows.setupFlow({
    business: { id: 1, phone_number_id: "1234567", waba_id: "7654321", sector: "kuafor" },
    token: "sahte",
    publicPem: KEYS.publicPem,
    endpointUri: "https://ornek.test/flows",
    fetch: fakeFetch,
  });
  assert.equal(res.ok, true);
  const create = calls.find((c) => /\/flows$/.test(c.url));
  assert.match(JSON.parse(create.body).flow_json, /ChipsSelector/);
  assert.ok(!calls.some((c) => /publish/.test(c.url)), "yayınlama çağrısı yapılmaz");
});
