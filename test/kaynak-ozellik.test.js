// Cihaz / oda (kaynak) için tohumlu sözde rastgele özellik testi (zamanlama özellik testinin kaynaklı eki).
// Rastgele güzellik merkezleri (1–3 uzman, 1–2 lazer cihazı, isteğe bağlı kabin), bölge seçmeli lazer, odaya bağlı
// cilt bakımı ve kaynaksız manikür üretir; rastgele randevu / iptal dizilerinden sonra kontrol eder:
//   - hiçbir anda bir kaynağı kullanan randevu sayısı kaynağın adedini aşmaz,
//   - hiçbir uzman aynı anda iki müşteri almaz,
//   - botun önerdiği her saat alınabilir (önerilen saat kaynak yüzünden reddedilmez).
// Hata olursa tohum ve tur yazılır; KAYNAK_TOHUM / KAYNAK_TUR ile aynı tur yeniden çalıştırılır.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const yonetim = require("../src/yonetim");
const staffMod = require("../src/staff");
const booking = require("../src/booking");
const g = require("../src/guzellik");
const { freeSlotsForDay } = require("../src/slots");
const { localToMs, startOfLocalDay } = require("../src/time");

const SEED = Number(process.env.KAYNAK_TOHUM || 20261222);
const ITERATIONS = Number(process.env.KAYNAK_TUR_SAYISI || 150);
const ONLY = process.env.KAYNAK_TUR != null ? Number(process.env.KAYNAK_TUR) : null;
const NOW = localToMs(2026, 12, 21, "08:00");

function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  return { int, pick: (arr) => arr[int(0, arr.length - 1)], chance: (p) => next() < p };
}

function maxOverlap(list) {
  const ev = [];
  for (const a of list) {
    ev.push([a.start_ms, 1]);
    ev.push([a.block_end_ms ?? a.end_ms, -1]);
  }
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let n = 0, m = 0;
  for (const [, d] of ev) m = Math.max(m, (n += d));
  return m;
}

function checkInvariants(db, bid) {
  for (const r of g.listResources(db, bid)) {
    const list = db
      .prepare("SELECT a.* FROM appointments a JOIN appointment_resources ar ON ar.appointment_id = a.id WHERE ar.resource_id = ? AND a.status = 'confirmed'")
      .all(r.id);
    assert.ok(maxOverlap(list) <= r.count, `${r.name} adedi (${r.count}) aşıldı`);
  }
  for (const s of staffMod.listStaff(db, bid)) {
    const list = db.prepare("SELECT * FROM appointments WHERE business_id = ? AND staff_id = ? AND status = 'confirmed'").all(bid, s.id);
    assert.ok(maxOverlap(list) <= 1, `${s.name} aynı anda iki müşteri aldı`);
  }
}

function round(i) {
  const r = rng(SEED + i * 7919);
  const db = db_.openDb(":memory:");
  yonetim.migrate(db);
  const bid = yonetim.createBusiness(db, { name: "G", sector: "guzellik", phoneNumberId: `p${i}`, status: "aktif", nowMs: NOW });
  db.prepare("UPDATE businesses SET min_lead_min = 0, slot_step_min = ? WHERE id = ?").run(r.pick([15, 30]), bid);
  const nStaff = r.int(1, 3);
  for (let k = 0; k < nStaff; k++) staffMod.addStaff(db, bid, { name: `Uzman ${k + 1}` }, NOW);
  db.prepare("UPDATE resources SET count = ? WHERE business_id = ?").run(r.int(1, 2), bid);
  const svc = (n) => db.prepare("SELECT * FROM services WHERE business_id = ? AND name = ?").get(bid, n);
  if (r.chance(0.6)) {
    const room = g.addResource(db, bid, { name: "Kabin 1", type: "oda", count: 1 }, NOW);
    g.setServiceResources(db, bid, svc("Cilt bakımı").id, [room]);
  }
  const business = () => db_.getBusinessByPhoneNumberId(db, `p${i}`);
  const laser = svc("Lazer epilasyon");
  const regions = g.listRegions(db, bid, laser.id);
  const staffIds = staffMod.listStaff(db, bid).map((s) => s.id);
  const steps = r.int(10, 30);
  for (let s = 0; s < steps; s++) {
    const b = business();
    if (r.chance(0.15)) {
      const ids = db.prepare("SELECT id FROM appointments WHERE business_id = ? AND status = 'confirmed'").all(bid).map((x) => x.id);
      if (ids.length) db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(r.pick(ids));
      continue;
    }
    const kind = r.pick(["Lazer epilasyon", "Cilt bakımı", "Manikür"]);
    let service = svc(kind);
    let regionPlan = null;
    if (kind === "Lazer epilasyon") {
      const picked = regions.filter(() => r.chance(0.25));
      regionPlan = g.regionPlan(db, b, laser, (picked.length ? picked : [r.pick(regions)]).map((x) => x.id));
      service = g.regionService(laser, regionPlan);
    }
    const day = startOfLocalDay(localToMs(2026, 12, r.int(22, 23), "12:00"));
    const staffId = r.chance(0.5) ? r.pick(staffIds) : null;
    const slots = freeSlotsForDay(db, b, service, day, NOW, staffId);
    if (slots.length && r.chance(0.8)) {
      const t = r.pick(slots);
      const res = booking.tryBook(db, { business: b, service, startMs: t, nowMs: NOW, phone: `9055500${String(s).padStart(5, "0")}`, staffId, regionPlan });
      assert.ok(res.id, `önerilen saat alınamadı (${res.error})`);
    } else {
      // Önerilmeyen rastgele bir saat: alınırsa da kural bozulmamalı
      const t = day + r.int(36, 76) * 15 * 60000;
      booking.tryBook(db, { business: b, service, startMs: t, nowMs: NOW, phone: "905550099999", staffId, regionPlan, owner: r.chance(0.3) });
    }
    checkInvariants(db, bid);
  }
  db.close();
}

test("kaynak özellik testi: cihaz / oda adedi ve uzman çakışması hiçbir dizide bozulmaz", () => {
  const list = ONLY != null ? [ONLY] : Array.from({ length: ITERATIONS }, (_, i) => i);
  for (const i of list) {
    try {
      round(i);
    } catch (e) {
      e.message = `tohum ${SEED}, tur ${i}: ${e.message}`;
      throw e;
    }
  }
});
