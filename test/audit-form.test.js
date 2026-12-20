// Kalite denetimi: WhatsApp formu (Flows) uç noktası. Meta gibi şifreli istekle gerçek handleRaw çağrılır.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const flows = require("../src/flows");
const flowtoken = require("../src/flowtoken");
const yon = require("../src/yonetim");
const { handleMessage } = require("../src/flow");
const { localToMs, fmtTime } = require("../src/time");

const NOW = localToMs(2026, 12, 21, "08:00"); // Pazartesi
const PNID = "123456789";
const SECRET = "test-app-secret";
const A = "905550000001", B = "905550000002", C = "905550000003";
const KEYS = flows.loadKeys(fs.mkdtempSync(path.join(os.tmpdir(), "audit-form-")));
flowtoken.configure(KEYS.tokenSecret);

function env({ staff = [] } = {}) {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  flows.migrate(db);
  const id = db_.seedDemoBusiness(db, PNID, "Berber A");
  const ids = {};
  for (const s of staff) ids[s.name] = staffMod.addStaff(db, id, s, NOW);
  const clock = { t: NOW };
  const ep = flows.createEndpoint({ db, privateKey: KEYS.privateKey, appSecret: SECRET, now: () => clock.t, isBlocked: yon.isBlocked, send: async () => true });
  const svc = db_.getServices(db, id);
  const call = (key, data, action = "data_exchange", token = flowtoken.makeToken(id, key, clock.t)) => {
    const enc = flows.encryptRequest({ version: "3.0", action, screen: "RANDEVU", flow_token: token, data }, crypto.createPublicKey(KEYS.publicPem));
    const raw = Buffer.from(JSON.stringify(enc.body));
    const r = ep.handleRaw(raw, "sha256=" + crypto.createHmac("sha256", SECRET).update(raw).digest("hex"));
    return flows.decryptResponse(r.body, enc.aesKey, enc.iv);
  };
  const confirm = (key, saat, extra = {}, token) => call(key, { islem: "onayla", hizmet: String(svc[0].id), personel: "any", tarih: "2026-12-22", saat, ad: "Can Test", ...extra }, "data_exchange", token);
  const appts = () => db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY id").all();
  return { db, id, ids, clock, svc, call, confirm, appts };
}

test("form: aynı son saati iki müşteri onaylar -> tek randevu, kaybedene açık hata", () => {
  const e = env();
  assert.equal(e.confirm(A, "10:00").screen, "SUCCESS");
  const r = e.confirm(B, "10:00");
  assert.equal(r.screen, "OZET");
  assert.match(r.data.hata, /az önce doldu/);
  assert.equal(e.appts().length, 1);
});

test("form: aynı onay isteği tekrar gelirse (Meta yeniden denemesi) ikinci randevu oluşmaz, iki usta olsa da", () => {
  const e = env({ staff: [{ name: "Ahmet" }, { name: "Mehmet" }] });
  const tok = flowtoken.makeToken(e.id, A, NOW); // aynı form mesajı
  const r1 = e.confirm(A, "10:00", {}, tok);
  assert.equal(r1.screen, "SUCCESS");
  const r2 = e.confirm(A, "10:00", {}, tok);
  assert.equal(r2.screen, "SUCCESS");
  assert.equal(r2.data.extension_message_response.params.randevu, r1.data.extension_message_response.params.randevu);
  assert.equal(e.appts().length, 1);
  // aynı kişi yeni bir formdan bilerek ikinci randevu alabilir (ör. çocuğu için); iki usta dolunca başkası alamaz
  assert.equal(e.confirm(A, "10:00").screen, "SUCCESS");
  assert.equal(e.appts().length, 2);
  assert.notEqual(e.confirm(B, "10:00").screen, "SUCCESS");
});

test("form: aktif randevu limiti sohbetle aynı (3)", () => {
  const e = env();
  for (const s of ["10:00", "11:00", "12:00"]) assert.equal(e.confirm(A, s).screen, "SUCCESS");
  const r = e.confirm(A, "13:00");
  assert.equal(r.screen, "RANDEVU");
  assert.match(r.data.uyari, /3 aktif randevunuz var/);
  assert.equal(e.appts().length, 3);
  assert.match(handleMessage(e.db, { business: db_.getBusinessByPhoneNumberId(e.db, PNID), phone: A, name: "Can", text: "randevu", nowMs: NOW }).join(), /3 aktif randevunuz var/);
});

test("form: bugün ön süre içindeki ve geçmiş saatler sunulmaz; pencere sohbetle aynı", () => {
  const e = env();
  e.clock.t = localToMs(2026, 12, 22, "10:07");
  const f = e.call(A, { hizmet: String(e.svc[0].id), tarih: "2026-12-22" });
  assert.equal(f.data.saatler[0].id, "11:30");
  assert.equal(f.data.max_tarih, "2027-01-05"); // 22 Ara + 14 gün
  assert.notEqual(e.confirm(A, "10:30").screen, "SUCCESS"); // ön süre içinde: kabul edilmez (özet ekranında hata)
  assert.equal(e.appts().length, 0);
});

test("form: öğleden sonra randevuda izinli usta atanmaz (Farketmez)", () => {
  const e = env({ staff: [{ name: "Ahmet", offWeekdays: [2] }, { name: "Mehmet", offWeekdays: [3] }] });
  assert.equal(e.confirm(A, "15:00").screen, "SUCCESS");
  assert.equal(e.appts()[0].staff_id, e.ids.Mehmet);
  assert.equal(fmtTime(e.appts()[0].start_ms), "15:00");
  // salı 15:00 Mehmet dolu, Ahmet izinli: ikinci müşteriye verilmez
  assert.match(e.confirm(B, "15:00").data.hata || e.confirm(C, "15:00").data.uyari, /doldu|boş değil/);
  assert.equal(e.appts().length, 1);
});
