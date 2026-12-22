// Müşteri kartı, kasa, gün sonu ve istatistik
const test = require("node:test");
const assert = require("node:assert/strict");
const kasa = require("../src/kasa");
const db_ = require("../src/db");
const { localToMs } = require("../src/time");

test("fiyat ve tutar ayrıştırma", () => {
  assert.equal(kasa.parsePrice("1.200 TL"), 120000);
  assert.equal(kasa.parsePrice("300 TL"), 30000);
  assert.equal(kasa.parsePrice("400–500 TL"), 40000);
  assert.equal(kasa.parsePrice(""), null);
  assert.equal(kasa.parseAmount("450,50"), 45050);
  assert.equal(kasa.parseAmount("1.200"), 120000);
  assert.equal(kasa.parseAmount(""), 0);
  assert.equal(kasa.parseAmount("abc"), null);
  assert.equal(kasa.parseAmount("-5"), null);
  assert.equal(kasa.tl(45050), "450,50 TL");
  assert.equal(kasa.tl(120000), "1.200 TL");
});

test("CSV hücreleri formül enjeksiyonuna karşı kaçışlanır", () => {
  assert.equal(kasa.csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(kasa.csvCell("a;b"), '"a;b"');
});

test("telefon maskesi ve etiket temizliği", () => {
  assert.equal(kasa.maskPhone("905551112233"), "90555*****33");
  assert.equal(kasa.cleanTags("VIP, vip ,<b>Sadık</b>,a,b,c,d"), "VIP, vip, bSadıkb, a, b");
});

test("istatistik: doluluk, beklenen ciro, kaynak, gelmeme oranı", () => {
  const db = db_.openDb(":memory:");
  const bid = db_.seedDemoBusiness(db, "111", "A");
  const b = { ...db.prepare("SELECT * FROM businesses WHERE id = ?").get(bid), hours: db_.DEFAULT_HOURS };
  const [s] = db_.getServices(db, bid); // Saç kesimi 30 dk 300 TL
  const at = (h) => localToMs(2026, 12, 21, h);
  const a1 = db_.bookAppointment(db, { businessId: bid, serviceId: s.id, phone: "905550000001", name: "X", startMs: at("09:00"), endMs: at("09:30"), nowMs: at("08:00") });
  const a2 = db_.bookAppointment(db, { businessId: bid, serviceId: s.id, phone: "905550000002", name: "Y", startMs: at("10:00"), endMs: at("10:30"), nowMs: at("08:00") });
  db.prepare("UPDATE appointments SET source = 'panel', attendance = 'geldi' WHERE id = ?").run(a1);
  db.prepare("UPDATE appointments SET attendance = 'gelmedi' WHERE id = ?").run(a2);
  kasa.recordPayment(db, bid, a1, { amountKurus: 30000, method: "nakit", extraKurus: 5000, extraText: "Şampuan" }, at("12:00"));
  const st = kasa.stats(db, b, "gun", at("12:00"));
  assert.equal(st.total, 2);
  assert.equal(st.expected, 60000);
  assert.equal(st.realized, 35000);
  assert.equal(st.occupancy, Math.round((60 / 600) * 100));
  assert.deepEqual(st.sources, { bot: 1, panel: 1, simdi: 0 });
  assert.equal(st.noShowRate, 50);
  assert.equal(st.grid[1][9], 1);
  const rep = kasa.dayEnd(db, bid, localToMs(2026, 12, 21, "00:00"));
  assert.equal(rep.total, 35000);
  assert.equal(rep.byMethod.find((m) => m.key === "nakit").kurus, 35000);
  const csv = kasa.dayEndCsv(rep, require("../src/time").fmtTime);
  assert.match(csv, /09:00;X;Saç kesimi;;300,00;nakit;Şampuan;50,00/);
  assert.ok(!csv.includes("905550000001"), "CSV'de telefon yok");
});
