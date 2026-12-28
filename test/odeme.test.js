// Abonelik ödemesi (veri katmanı): tutar hesabı (kuruş), indirim kodları, dönem uzatma, bildirimin tek kez işlenmesi,
// havale kaydı ve ödeme süresi geçen pakette ek süre. Ağ yok.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const yon = require("../src/yonetim");
const odeme = require("../src/odeme");
const indirim = require("../src/indirim");
const { localToMs } = require("../src/time");

const NOW = localToMs(2026, 12, 23, "10:00");
const DAY = 24 * 3600 * 1000;

function setup() {
  const db = db_.openDb(":memory:");
  yon.migrate(db);
  const A = db_.seedDemoBusiness(db, "111", "Kuaför A");
  const B = db_.seedDemoBusiness(db, "222", "Kuaför B");
  const C = db_.seedDemoBusiness(db, "333", "Kuaför C");
  for (const id of [A, B, C]) db.prepare("UPDATE businesses SET status = 'deneme', trial_ends_ms = ? WHERE id = ?").run(NOW + DAY, id);
  const row = (id) => db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
  const pay = (oid) => db.prepare("SELECT * FROM abonelik_odemeleri WHERE merchant_oid = ?").get(oid);
  return { db, A, B, C, row, pay };
}

const code = (db, v) =>
  indirim.create(db, { code: "YENI2027", kind: "yuzde", value: 30, months: null, maxUses: null, expiresMs: null, oncePerBusiness: true, ...v }, NOW);

test("kod yazımı: boşluk, büyük/küçük harf ve Türkçe İ/ı farkı yok sayılır", () => {
  for (const s of [" yeni2027 ", "YENİ2027", "yenı2027", "Yeni 2027", "yeni2027\t"]) assert.equal(indirim.normalize(s), "YENI2027", s);
  assert.equal(indirim.normalize("şğüöç-1"), "SGUOC-1");
  assert.equal(indirim.normalize(""), "");
});

test("tutar: liste fiyatı sunucudaki paket tablosundan, KDV %20, kuruş cinsinden", () => {
  const e = setup();
  const q = odeme.quote(e.db, e.A, "profesyonel", "", NOW);
  assert.deepEqual([q.listKurus, q.discountKurus, q.netKurus, q.kdvKurus, q.totalKurus], [89900, 0, 89900, 17980, 107880]);
  assert.equal(odeme.quote(e.db, e.A, "isletme", "", NOW).totalKurus, 227880);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "", NOW).totalKurus, 47880);
  assert.equal(odeme.quote(e.db, e.A, "olmayan", "", NOW).error, "Paket bulunamadı.");
});

test("indirim hesabı: yüzde ve sabit TL, KDV yuvarlaması kuruşta", () => {
  const e = setup();
  code(e.db, { code: "OTUZ", value: 30 });
  let q = odeme.quote(e.db, e.A, "profesyonel", "otuz", NOW);
  assert.deepEqual([q.discountKurus, q.netKurus, q.kdvKurus, q.totalKurus], [26970, 62930, 12586, 75516]);
  code(e.db, { code: "OTUZUC", value: 33 });
  q = odeme.quote(e.db, e.A, "baslangic", "OTUZUC", NOW); // 39900 × %33 = 13167; 26733 × %20 = 5346,6 → 5347
  assert.deepEqual([q.discountKurus, q.netKurus, q.kdvKurus, q.totalKurus], [13167, 26733, 5347, 32080]);
  code(e.db, { code: "YUZTL", kind: "sabit", value: 10000 });
  q = odeme.quote(e.db, e.A, "baslangic", "yuztl", NOW);
  assert.deepEqual([q.discountKurus, q.netKurus, q.kdvKurus, q.totalKurus], [10000, 29900, 5980, 35880]);
  code(e.db, { code: "BEDAVA", kind: "sabit", value: 99900 });
  q = odeme.quote(e.db, e.A, "baslangic", "bedava", NOW); // fiyattan büyük sabit indirim fiyatla sınırlı
  assert.deepEqual([q.discountKurus, q.totalKurus], [39900, 0]);
});

test("geçersiz, pasif, süresi dolmuş kod Türkçe hata verir", () => {
  const e = setup();
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "YOKBOYLE", NOW).error, "Kod geçersiz");
  const id = code(e.db, { code: "PASIF" });
  indirim.setActive(e.db, id, false, NOW);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "pasif", NOW).error, "Kod geçersiz");
  code(e.db, { code: "ESKI", expiresMs: NOW - 1 });
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "eski", NOW).error, "Kodun süresi dolmuş");
});

test("bildirim: başarılı ödeme dönemi uzatır, paketi ayarlar; aynı sipariş ikinci kez işlenmez", () => {
  const e = setup();
  const p = odeme.createPending(e.db, { businessId: e.A, plan: "profesyonel", codeText: "", oid: "DSA1", testMode: 1, nowMs: NOW });
  assert.equal(p.status, "bekliyor");
  assert.equal(p.total_kurus, 107880);
  const r1 = odeme.applyResult(e.db, { oid: "DSA1", status: "success", totalAmount: "107880" }, NOW + 1000);
  assert.deepEqual([r1.found, r1.applied], [true, true]);
  const b = e.row(e.A);
  // Denemedeyken ödenirse yeni dönem deneme bitişinden başlar: 24 Aralık 10:00 + 1 ay
  assert.equal(b.paid_until_ms, localToMs(2027, 1, 24, "10:00"));
  assert.deepEqual([b.status, b.plan, b.odeme_takibi], ["aktif", "profesyonel", 1]);
  const r2 = odeme.applyResult(e.db, { oid: "DSA1", status: "success", totalAmount: "107880" }, NOW + 2000);
  assert.deepEqual([r2.found, r2.applied, r2.already], [true, false, true]);
  assert.equal(e.row(e.A).paid_until_ms, localToMs(2027, 1, 24, "10:00"), "tekrar gelen bildirim süreyi uzatmaz");
  assert.equal(e.pay("DSA1").status, "odendi");
  assert.equal(e.pay("DSA1").paid_total_kurus, 107880);
  assert.equal(odeme.applyResult(e.db, { oid: "YOK", status: "success", totalAmount: "1" }, NOW).found, false);
});

test("bildirim: başarısız ödeme yalnızca kaydı işaretler, abonelik değişmez", () => {
  const e = setup();
  odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "", oid: "DSF1", testMode: 1, nowMs: NOW });
  const r = odeme.applyResult(e.db, { oid: "DSF1", status: "failed", totalAmount: "47880", failedMsg: "Kart limiti yetersiz" }, NOW);
  assert.equal(r.applied, true);
  const p = e.pay("DSF1");
  assert.deepEqual([p.status, p.failed_reason], ["basarisiz", "Kart limiti yetersiz"]);
  const b = e.row(e.A);
  assert.deepEqual([b.status, b.paid_until_ms], ["deneme", null]);
  // Başarısız kayda sonradan "success" gelirse de işlenmez (ilk sonuç geçerli)
  assert.equal(odeme.applyResult(e.db, { oid: "DSF1", status: "success", totalAmount: "47880" }, NOW).already, true);
});

test("bildirim: tahsil edilen tutar beklenenden azsa süre uzatılmaz, kayıt incelemeye düşer", () => {
  const e = setup();
  odeme.createPending(e.db, { businessId: e.A, plan: "isletme", codeText: "", oid: "DSL1", testMode: 1, nowMs: NOW });
  const r = odeme.applyResult(e.db, { oid: "DSL1", status: "success", totalAmount: "100" }, NOW);
  assert.equal(r.applied, true);
  assert.equal(e.pay("DSL1").status, "inceleme");
  assert.equal(e.row(e.A).paid_until_ms, null);
});

test("dönem uzatma: bitiş gelecekteyse ondan, geçmişteyse şimdiden 1 ay; ay sonu taşmaz", () => {
  const future = localToMs(2027, 2, 10, "12:00");
  assert.equal(odeme.newPeriodEnd({ status: "aktif", paid_until_ms: future }, NOW), localToMs(2027, 3, 10, "12:00"));
  const past = localToMs(2026, 11, 1, "12:00");
  assert.equal(odeme.newPeriodEnd({ status: "aktif", paid_until_ms: past }, NOW), localToMs(2027, 1, 23, "10:00"));
  assert.equal(odeme.newPeriodEnd({ status: "aktif", paid_until_ms: null }, NOW), localToMs(2027, 1, 23, "10:00"));
  assert.equal(odeme.addMonths(localToMs(2027, 1, 31, "09:00"), 1), localToMs(2027, 2, 28, "09:00"));
  assert.equal(odeme.addMonths(localToMs(2027, 12, 15, "09:00"), 1), localToMs(2028, 1, 15, "09:00"));
  // Süresi bitmiş deneme: şimdiden
  assert.equal(odeme.newPeriodEnd({ status: "deneme", trial_ends_ms: NOW - DAY, paid_until_ms: null }, NOW), localToMs(2027, 1, 23, "10:00"));
});

test("ödeme, bekleyen iptali kaldırır; askıdaki işletmenin durumu yönetici kararı olarak kalır", () => {
  const e = setup();
  e.db.prepare("UPDATE businesses SET status = 'aktif', cancel_requested_ms = ?, cancel_at_ms = ?, auto_renew = 0 WHERE id = ?").run(NOW - DAY, NOW + DAY, e.A);
  odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "", oid: "DSC1", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSC1", status: "success", totalAmount: "47880" }, NOW);
  const a = e.row(e.A);
  assert.deepEqual([a.cancel_at_ms, a.cancel_requested_ms, a.auto_renew], [null, null, 1]);
  e.db.prepare("UPDATE businesses SET status = 'askida' WHERE id = ?").run(e.B);
  odeme.createPending(e.db, { businessId: e.B, plan: "baslangic", codeText: "", oid: "DSC2", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSC2", status: "success", totalAmount: "47880" }, NOW);
  assert.equal(e.row(e.B).status, "askida");
});

test("indirim kodu sonraki aylarda kendiliğinden uygulanır, süre bitince normal fiyat", () => {
  const e = setup();
  code(e.db, { code: "UCAY", value: 50, months: 3 });
  const total = (oid, codeText) => {
    const p = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText, oid, testMode: 1, nowMs: NOW });
    odeme.applyResult(e.db, { oid, status: "success", totalAmount: String(p.total_kurus) }, NOW);
    return [p.total_kurus, p.discount_code];
  };
  assert.deepEqual(total("DSD1", "ucay"), [23940, "UCAY"]);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "", NOW).discount.source, "devam");
  assert.deepEqual(total("DSD2", ""), [23940, "UCAY"]);
  assert.deepEqual(total("DSD3", ""), [23940, "UCAY"]);
  assert.deepEqual(total("DSD4", ""), [47880, null], "3 ay bitti");
  assert.equal(indirim.get(e.db, indirim.findByCode(e.db, "UCAY").id).used_count, 1, "kullanım sayısı işletme başına bir kez artar");
});

test("1 ay geçerli kod yalnızca ilk ödemede; süresiz kod her ay", () => {
  const e = setup();
  code(e.db, { code: "ILKAY", value: 10, months: 1 });
  code(e.db, { code: "HEP", value: 10, months: null, oncePerBusiness: true });
  const p1 = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "ilkay", oid: "DSI1", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSI1", status: "success", totalAmount: String(p1.total_kurus) }, NOW);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "", NOW).discountKurus, 0);
  const p2 = odeme.createPending(e.db, { businessId: e.B, plan: "baslangic", codeText: "hep", oid: "DSH1", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSH1", status: "success", totalAmount: String(p2.total_kurus) }, NOW);
  for (let i = 0; i < 24; i++) assert.equal(odeme.quote(e.db, e.B, "isletme", "", NOW).discountKurus, 18990);
});

test("işletme başına bir kez: aynı kod ikinci kez kullanılamaz; zaten indirimi olan başka kod giremez", () => {
  const e = setup();
  code(e.db, { code: "BIRKEZ", value: 20, months: 1 });
  code(e.db, { code: "IKINCI", value: 20, months: 2 });
  const p = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "birkez", oid: "DSO1", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSO1", status: "success", totalAmount: String(p.total_kurus) }, NOW);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "BIRKEZ", NOW).error, "Bu kodu daha önce kullandınız");
  const q = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "ikinci", oid: "DSO2", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSO2", status: "success", totalAmount: String(q.total_kurus) }, NOW);
  assert.equal(odeme.quote(e.db, e.A, "baslangic", "BIRKEZ", NOW).error, "Hesabınızda zaten geçerli bir indirim var");
});

test("kullanım limiti: dolunca 'kullanım hakkı bitti'; aynı anda iki işletme sınırı aşamaz", () => {
  const e = setup();
  code(e.db, { code: "TEK", value: 25, maxUses: 1 });
  // A ödeme sayfasını açtı (bekleyen kayıt hakkı ayırır); B aynı anda deniyor
  const a = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "tek", oid: "DSR1", testMode: 1, nowMs: NOW });
  assert.equal(a.discount_code, "TEK");
  const b = odeme.createPending(e.db, { businessId: e.B, plan: "baslangic", codeText: "tek", oid: "DSR2", testMode: 1, nowMs: NOW });
  assert.equal(b.error, "Kodun kullanım hakkı bitti");
  assert.equal(odeme.quote(e.db, e.B, "baslangic", "tek", NOW).error, "Kodun kullanım hakkı bitti");
  // A'nın ödemesi başarısız olursa hak serbest kalır
  odeme.applyResult(e.db, { oid: "DSR1", status: "failed", totalAmount: String(a.total_kurus), failedMsg: "x" }, NOW);
  const b2 = odeme.createPending(e.db, { businessId: e.B, plan: "baslangic", codeText: "tek", oid: "DSR3", testMode: 1, nowMs: NOW });
  assert.equal(b2.discount_code, "TEK");
  odeme.applyResult(e.db, { oid: "DSR3", status: "success", totalAmount: String(b2.total_kurus) }, NOW);
  assert.equal(odeme.quote(e.db, e.C, "baslangic", "tek", NOW).error, "Kodun kullanım hakkı bitti");
  assert.equal(indirim.findByCode(e.db, "TEK").used_count, 1);
  // Yarım kalan (bildirimi gelmeyen) ödemenin ayırdığı hak, ödeme süresi geçince serbest kalır
  code(e.db, { code: "TEK2", value: 25, maxUses: 1 });
  odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "tek2", oid: "DSR4", testMode: 1, nowMs: NOW });
  assert.equal(odeme.quote(e.db, e.C, "baslangic", "tek2", NOW + 10 * 60 * 1000).error, "Kodun kullanım hakkı bitti");
  assert.equal(odeme.quote(e.db, e.C, "baslangic", "tek2", NOW + 60 * 60 * 1000).error, undefined);
});

test("%100 indirim: PayTR'ye gidilmeden ödendi sayılır ve dönem uzar", () => {
  const e = setup();
  code(e.db, { code: "HEDIYE", value: 100, months: 1 });
  const p = odeme.createPending(e.db, { businessId: e.A, plan: "profesyonel", codeText: "hediye", oid: "DSZ1", testMode: 1, nowMs: NOW });
  assert.deepEqual([p.status, p.method, p.total_kurus], ["odendi", "indirim", 0]);
  assert.equal(e.row(e.A).plan, "profesyonel");
  assert.ok(e.row(e.A).paid_until_ms > NOW);
});

test("havale: yönetici kaydı dönemi aynı şekilde uzatır, yöntem 'havale'", () => {
  const e = setup();
  e.db.prepare("UPDATE businesses SET status = 'aktif', trial_ends_ms = NULL WHERE id = ?").run(e.B);
  const r = odeme.recordManual(e.db, { businessId: e.B, plan: "isletme", months: 2, totalKurus: null, note: "Dekont 123", userId: 1, nowMs: NOW });
  assert.equal(r.method, "havale");
  assert.equal(r.status, "odendi");
  assert.deepEqual([r.net_kurus, r.kdv_kurus, r.total_kurus], [379800, 75960, 455760]);
  assert.equal(e.row(e.B).paid_until_ms, localToMs(2027, 2, 23, "10:00"));
  // Elle girilen toplamdan net ve KDV ayrılır
  const r2 = odeme.recordManual(e.db, { businessId: e.B, plan: "baslangic", months: 1, totalKurus: 50000, note: "", userId: 1, nowMs: NOW });
  assert.deepEqual([r2.net_kurus, r2.kdv_kurus, r2.total_kurus], [41667, 8333, 50000]);
  assert.equal(e.row(e.B).paid_until_ms, localToMs(2027, 3, 23, "10:00"));
});

test("ödeme süresi geçen pakette 3 gün ek süre (GRACE_DAYS), sonra erişim durur; eski işletmeler etkilenmez", () => {
  const e = setup();
  const end = localToMs(2027, 1, 10, "10:00");
  e.db.prepare("UPDATE businesses SET status = 'aktif', paid_until_ms = ?, odeme_takibi = 1 WHERE id = ?").run(end, e.A);
  e.db.prepare("UPDATE businesses SET status = 'aktif', paid_until_ms = ?, odeme_takibi = 0 WHERE id = ?").run(end, e.B);
  const acc = (id, t) => yon.businessAccess(e.row(id), t);
  assert.equal(acc(e.A, end - 1).ok, true);
  const g = acc(e.A, end + DAY);
  assert.deepEqual([g.ok, g.graceMsLeft], [true, 2 * DAY]);
  const x = acc(e.A, end + 3 * DAY);
  assert.deepEqual([x.ok, x.reason], [false, "odeme_gecikti"]);
  assert.equal(acc(e.B, end + 30 * DAY).ok, true, "ödeme takibi açık olmayan eski işletme aynen devam eder");
  const old = process.env.GRACE_DAYS;
  process.env.GRACE_DAYS = "5";
  try {
    assert.equal(acc(e.A, end + 4 * DAY).ok, true);
  } finally {
    if (old === undefined) delete process.env.GRACE_DAYS;
    else process.env.GRACE_DAYS = old;
  }
});

test("veritabanı geçişi tekrar çalıştırılabilir ve var olan işletmelerin durumunu değiştirmez", () => {
  const e = setup();
  e.db.prepare("UPDATE businesses SET status = 'aktif', paid_until_ms = 123 WHERE id = ?").run(e.C);
  const before = e.row(e.C);
  yon.migrate(e.db);
  odeme.migrate(e.db);
  indirim.migrate(e.db);
  const after = e.row(e.C);
  assert.deepEqual({ ...after }, { ...before });
});

test("yıllık ödeme: 10 aylık ücret, 12 ay süre; dönem yıllık olarak işaretlenir", () => {
  const e = setup();
  const totals = { baslangic: [399000, 79800, 478800], profesyonel: [899000, 179800, 1078800], isletme: [1899000, 379800, 2278800] };
  for (const [plan, want] of Object.entries(totals)) {
    const q = odeme.quote(e.db, e.A, plan, "", NOW, 12);
    assert.deepEqual([q.netKurus, q.kdvKurus, q.totalKurus], want, plan);
  }
  const p = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "", oid: "DSY1", testMode: 1, nowMs: NOW, months: 12 });
  assert.deepEqual([p.months, p.total_kurus], [12, 478800]);
  assert.equal(odeme.applyResult(e.db, { oid: "DSY1", status: "success", totalAmount: "47880" }, NOW).status, "inceleme", "aylık tutarla yıllık süre verilmez");
  odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "", oid: "DSY2", testMode: 1, nowMs: NOW, months: 12 });
  odeme.applyResult(e.db, { oid: "DSY2", status: "success", totalAmount: "478800" }, NOW);
  assert.deepEqual([e.row(e.A).paid_until_ms, e.row(e.A).billing_period], [localToMs(2027, 12, 24, "10:00"), "yillik"]);
  // Sonraki aylık ödeme dönemi yeniden aylığa çevirir ve bitişin üstüne ekler
  odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "", oid: "DSY3", testMode: 1, nowMs: NOW });
  odeme.applyResult(e.db, { oid: "DSY3", status: "success", totalAmount: "47880" }, NOW);
  assert.deepEqual([e.row(e.A).paid_until_ms, e.row(e.A).billing_period], [localToMs(2028, 1, 24, "10:00"), "aylik"]);
  for (const m of [0, 2, 24, "12"]) assert.ok(odeme.quote(e.db, e.A, "baslangic", "", NOW, m).error, String(m));
});

test("yıllık ödemede indirim kodu uygulanmaz ve hakkı harcanmaz", () => {
  const e = setup();
  const id = code(e.db, { code: "BEDAVA", value: 100, months: 1 });
  const p = odeme.createPending(e.db, { businessId: e.A, plan: "baslangic", codeText: "BEDAVA", oid: "DSY4", testMode: 1, nowMs: NOW, months: 12 });
  assert.deepEqual([p.status, p.total_kurus, p.discount_code_id], ["bekliyor", 478800, null]);
  odeme.applyResult(e.db, { oid: "DSY4", status: "success", totalAmount: "478800" }, NOW);
  assert.equal(indirim.get(e.db, id).used_count, 0);
});

test("havale: 12 ay seçilirse yıllık fiyat (10 aylık ücret), 11 ay seçilirse aylık fiyat", () => {
  const e = setup();
  const m = (months, businessId) => odeme.recordManual(e.db, { businessId, plan: "baslangic", months, nowMs: NOW });
  assert.equal(m(12, e.B).total_kurus, 478800);
  assert.equal(e.row(e.B).billing_period, "yillik");
  assert.equal(m(11, e.C).total_kurus, 11 * 47880);
});
