// Zamanlama sağlamlığı: tohumlu sözde rastgele özellik testi (yalnızca Node standart kütüphanesi).
// Rastgele işletmeler (saatler, kapalı günler, izinli personel, 15–150 dk hizmetler, saat adımı, en erken süre) ve
// rastgele randevu / iptal / zaman ilerletme dizileri üretir; her adımdan sonra değişmezleri bağımsız bir
// "kâhin" (oracle) ile kontrol eder:
//   - hiçbir personel (personelsiz işletmede takvim) aynı anda iki randevu almaz,
//   - her randevu işletme saatleri ve personelin (işletme saatiyle kırpılmış) saatleri içindedir,
//   - kapalı günde ve personelin izin gününde randevu yoktur,
//   - hiçbir randevu "şimdi + en erken süre"den önce değildir,
//   - botun önerdiği her saat alınabilir ve almak bir kuralı bozmaz (önerilenler = kâhinin bulduğu saatler),
//   - iptal edilen randevunun saati hemen boşa çıkar.
// Hata olursa tohum, tur ve adım listesi yazılır; ZAMANLAMA_TOHUM / ZAMANLAMA_TUR ortam değişkenleriyle aynı tur yeniden çalıştırılır.
const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const staffMod = require("../src/staff");
const booking = require("../src/booking");
const { freeSlotsForDay } = require("../src/slots");
const { localParts, localToMs, startOfLocalDay, fmtTime } = require("../src/time");

const SEED = Number(process.env.ZAMANLAMA_TOHUM || 20261221);
const ITERATIONS = Number(process.env.ZAMANLAMA_TUR_SAYISI || 2000);
const ONLY = process.env.ZAMANLAMA_TUR != null ? Number(process.env.ZAMANLAMA_TUR) : null;
const DAY = 24 * 3600 * 1000;
const MIN = 60000;

// mulberry32: küçük, tohumlu, tekrarlanabilir sözde rastgele üreteç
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
  return { next, int, pick: (arr) => arr[int(0, arr.length - 1)], chance: (p) => next() < p };
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

// Bir günün rastgele aralıkları: kapalı, tek aralık ya da öğle arası olan iki aralık (15 dk katları; 24:00 olabilir)
function randomRanges(r, { closedP = 0.2 } = {}) {
  if (r.chance(closedP)) return [];
  const open = r.int(24, 52) * 15; // 06:00–13:00
  if (r.chance(0.3)) {
    const breakStart = open + r.int(8, 20) * 15;
    const breakEnd = breakStart + r.int(2, 6) * 15;
    const close = Math.min(1440, breakEnd + r.int(8, 32) * 15);
    return close > breakEnd ? [[hhmm(open), hhmm(breakStart)], [hhmm(breakEnd), close === 1440 ? "24:00" : hhmm(close)]] : [[hhmm(open), hhmm(breakStart)]];
  }
  const close = Math.min(1440, open + r.int(8, 56) * 15);
  return [[hhmm(open), close === 1440 ? "24:00" : hhmm(close)]];
}
const randomWeek = (r, opts) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), randomRanges(r, opts)]));

// ---- Kâhin: uygulamadan bağımsız, dakika aritmetiğiyle
function dayInfo(dayStart) {
  const p = localParts(dayStart + 12 * 3600 * 1000);
  return { weekday: p.weekday, iso: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}` };
}
function intersectMin(a, b) {
  const out = [];
  for (const [o1, c1] of a) for (const [o2, c2] of b) {
    const o = Math.max(o1, o2);
    const c = Math.min(c1, c2);
    if (o < c) out.push([o, c]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}
const minRanges = (ranges) => (ranges || []).map(([o, c]) => [toMin(o), toMin(c)]);

// Kaynağın (personel ya da işletme) o günkü etkin aralıkları, dakika cinsinden
function effectiveRanges(world, staff, dayStart) {
  const { weekday, iso } = dayInfo(dayStart);
  const biz = minRanges(world.hours[String(weekday)]);
  if (!staff) return biz;
  if (staff.offWeekdays.includes(weekday) || staff.offDates.includes(iso)) return [];
  return staff.hours ? intersectMin(minRanges(staff.hours[String(weekday)]), biz) : biz;
}

function activeStaff(world) {
  return world.staff.filter((s) => s.active);
}
function capable(world, serviceId) {
  return activeStaff(world).filter((s) => !s.services.length || s.services.includes(serviceId));
}

// Kaynağı meşgul eden onaylı randevular
function busyFor(world, staff) {
  return world.appts.filter((a) => a.status === "confirmed" && (!staff || a.staffId === staff.id || a.staffId == null));
}

// t anında başlayan randevu bu kaynağa kurallara göre alınabilir mi (grid: saat adımı aralık başından sayılır)
function feasible(world, service, staff, t, nowMs, { grid = true } = {}) {
  const dur = service.duration * MIN;
  if (t < nowMs + world.lead * MIN) return false;
  const today = startOfLocalDay(nowMs);
  const day = startOfLocalDay(t);
  if (day < today || day > today + world.bookingDays * DAY + 2 * 3600 * 1000) return false;
  const off = (t - day) / MIN;
  const ranges = effectiveRanges(world, staff, day);
  const inRange = ranges.some(([o, c]) => off >= o && off + service.duration <= c && (!grid || (off - o) % world.step === 0));
  if (!inRange) return false;
  return !busyFor(world, staff).some((a) => a.start < t + dur && a.end > t);
}

function oracleSlots(world, service, dayStart, nowMs, staffId = null) {
  const out = new Set();
  const resources = activeStaff(world).length ? capable(world, service.id).filter((s) => staffId == null || s.id === staffId) : [null];
  for (const res of resources) {
    for (const [o] of effectiveRanges(world, res, dayStart)) {
      for (let m = o; m < 1440; m += world.step) {
        const t = dayStart + m * MIN;
        if (feasible(world, service, res, t, nowMs)) out.add(t);
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

// ---- Rastgele dünya
const BASE_NOW = localToMs(2026, 12, 21, "00:00");
function makeWorld(r) {
  const world = {
    hours: randomWeek(r),
    step: r.pick([10, 15, 15, 20, 30, 30, 60]),
    lead: r.pick([0, 15, 30, 60, 60, 120]),
    bookingDays: r.int(1, 10),
    services: [],
    staff: [],
    appts: [],
  };
  const nServices = r.int(1, 4);
  for (let i = 0; i < nServices; i++) world.services.push({ duration: r.int(3, 30) * 5 });
  const nStaff = r.pick([0, 0, 1, 2, 3]);
  for (let i = 0; i < nStaff; i++) {
    world.staff.push({
      name: `Personel ${i + 1}`,
      hours: r.chance(0.5) ? randomWeek(r, { closedP: 0.15 }) : null, // işletme saatini aşabilir: kırpılmalı
      offWeekdays: [0, 1, 2, 3, 4, 5, 6].filter(() => r.chance(0.12)),
      offDates: [],
      active: !r.chance(0.15),
      serviceIdx: [],
    });
  }
  return world;
}

function materialize(r, world, nowMs) {
  const db = db_.openDb(":memory:");
  const id = db_.seedDemoBusiness(db, "900000001", "Rastgele İşletme");
  db.prepare("DELETE FROM services WHERE business_id = ?").run(id);
  db.prepare("UPDATE businesses SET hours_json = ?, slot_step_min = ?, min_lead_min = ?, booking_days = ?, max_active_per_customer = 1000 WHERE id = ?").run(
    JSON.stringify(world.hours),
    world.step,
    world.lead,
    world.bookingDays,
    id
  );
  const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, sort) VALUES (?, ?, ?, ?)");
  world.services.forEach((s, i) => (s.id = Number(ins.run(id, `Hizmet ${i + 1}`, s.duration, i).lastInsertRowid)));
  for (const s of world.staff) {
    // izinli tarihler: önümüzdeki günlerden rastgele
    for (let d = 0; d <= world.bookingDays; d++) if (r.chance(0.1)) s.offDates.push(dayInfo(startOfLocalDay(nowMs) + d * DAY).iso);
    s.services = world.services.filter(() => r.chance(0.4)).map((x) => x.id);
    s.id = staffMod.addStaff(db, id, { name: s.name, hours: s.hours, offWeekdays: s.offWeekdays, offDates: s.offDates, serviceIds: s.services }, nowMs);
    if (!s.active) staffMod.setStaffActive(db, id, s.id, false);
  }
  // Personelli işletmede ara sıra personel eklenmeden önce alınmış (personelsiz) eski randevu: herkesi meşgul eder
  if (activeStaff(world).length && r.chance(0.3)) {
    const day = startOfLocalDay(nowMs) + r.int(0, world.bookingDays) * DAY;
    const start = day + r.int(36, 80) * 15 * MIN;
    const svc = r.pick(world.services);
    const aid = db_.bookAppointment(db, { businessId: id, serviceId: svc.id, phone: "eski", startMs: start, endMs: start + svc.duration * MIN, nowMs });
    world.appts.push({ id: aid, start, end: start + svc.duration * MIN, staffId: null, status: "confirmed", legacy: true, createdNow: nowMs });
  }
  const business = () => db_.getBusinessByPhoneNumberId(db, "900000001");
  return { db, id, business };
}

// ---- Değişmezler
function checkInvariants(world, db, label) {
  const rows = db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY start_ms").all();
  const mine = world.appts.filter((a) => a.status === "confirmed");
  assert.equal(rows.length, mine.length, `${label}: veritabanı ile model aynı sayıda onaylı randevu tutmalı`);
  const staffMode = activeStaff(world).length > 0;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      if (!(a.start_ms < b.end_ms && b.start_ms < a.end_ms)) continue;
      const clash = !staffMode || a.staff_id == null || b.staff_id == null || a.staff_id === b.staff_id;
      assert.ok(!clash, `${label}: çift randevu #${a.id} ${fmtTime(a.start_ms)} ve #${b.id} ${fmtTime(b.start_ms)} (personel ${a.staff_id}/${b.staff_id})`);
    }
  }
  for (const a of rows) {
    const m = world.appts.find((x) => x.id === a.id);
    if (m.legacy) continue;
    const staff = a.staff_id != null ? world.staff.find((s) => s.id === a.staff_id) : null;
    if (staffMode) assert.ok(staff, `${label}: personelli işletmede randevu #${a.id} bir personele atanmalı`);
    const day = startOfLocalDay(a.start_ms);
    const ranges = effectiveRanges(world, staff, day);
    const off = (a.start_ms - day) / MIN;
    const dur = (a.end_ms - a.start_ms) / MIN;
    assert.ok(
      ranges.some(([o, c]) => off >= o && off + dur <= c),
      `${label}: randevu #${a.id} ${dayInfo(day).iso} ${fmtTime(a.start_ms)} (${dur} dk) çalışma saatleri dışında`
    );
    if (staff) assert.ok(!staff.offWeekdays.includes(dayInfo(day).weekday) && !staff.offDates.includes(dayInfo(day).iso), `${label}: izin gününde randevu #${a.id}`);
    assert.ok(a.start_ms >= m.createdNow + world.lead * MIN, `${label}: randevu #${a.id} en erken süreden önce`);
  }
}

function runIteration(iter) {
  const r = rng(SEED + iter * 7919);
  const world = makeWorld(r);
  let nowMs = BASE_NOW + r.int(0, 6 * 24 * 60) * MIN; // haftanın herhangi bir dakikası
  const { db, id, business } = materialize(r, world, nowMs);
  const log = [`tur ${iter}, tohum ${SEED}, şimdi ${dayInfo(startOfLocalDay(nowMs)).iso} ${fmtTime(nowMs)}`, `dünya ${JSON.stringify({ hours: world.hours, step: world.step, lead: world.lead, bookingDays: world.bookingDays, services: world.services, staff: world.staff })}`];
  const fail = (msg) => `${msg}\n${log.join("\n")}`;
  const serviceRow = (s) => db_.getService(db, id, s.id);
  const randomDay = () => startOfLocalDay(nowMs) + r.int(0, world.bookingDays) * DAY;
  const staffChoice = (svc) => {
    const list = capable(world, svc.id);
    return list.length && r.chance(0.4) ? r.pick(list).id : null;
  };
  // Önerilen saatler kâhinle aynı mı
  const compareSlots = (svc, day, staffId) => {
    const got = freeSlotsForDay(db, business(), serviceRow(svc), day, nowMs, staffId);
    const want = oracleSlots(world, svc, day, nowMs, staffId);
    assert.deepEqual(got.map(fmtTime), want.map(fmtTime), fail(`önerilen saatler kâhinle farklı: ${dayInfo(day).iso}, hizmet ${svc.duration} dk, personel ${staffId}`));
    return got;
  };
  const record = (res, svc, t) => world.appts.push({ id: res.id, start: t, end: t + svc.duration * MIN, staffId: res.staffId, status: "confirmed", createdNow: nowMs });

  const steps = r.int(6, 14);
  for (let step = 0; step < steps; step++) {
    const op = r.next();
    if (op < 0.45) {
      // Önerilen bir saati al
      const svc = r.pick(world.services);
      const day = randomDay();
      const staffId = staffChoice(svc);
      const offered = compareSlots(svc, day, staffId);
      if (!offered.length) continue;
      const t = r.pick(offered);
      log.push(`al ${dayInfo(day).iso} ${fmtTime(t)} hizmet ${svc.duration} dk personel ${staffId}`);
      const res = booking.tryBook(db, { business: business(), service: serviceRow(svc), startMs: t, nowMs, phone: `90555${step}`, staffId });
      assert.ok(res.id, fail(`önerilen saat alınamadı (${res.error})`));
      if (staffId != null) assert.equal(res.staffId, staffId, fail("seçilen personele verilmedi"));
      record(res, svc, t);
    } else if (op < 0.6) {
      // Rastgele (önerilmemiş olabilir) bir an: kurallara uyuyorsa alınmalı, uymuyorsa reddedilmeli
      const svc = r.pick(world.services);
      const t = startOfLocalDay(nowMs) + r.int(-1, world.bookingDays + 1) * DAY + r.int(0, 1439) * MIN;
      const staffId = staffChoice(svc);
      const resources = activeStaff(world).length ? capable(world, svc.id).filter((s) => staffId == null || s.id === staffId) : [null];
      const ok = resources.some((res) => feasible(world, svc, res, t, nowMs, { grid: false }));
      log.push(`dene ${dayInfo(startOfLocalDay(t)).iso} ${fmtTime(t)} hizmet ${svc.duration} dk personel ${staffId} -> kâhin ${ok}`);
      const res = booking.tryBook(db, { business: business(), service: serviceRow(svc), startMs: t, nowMs, phone: `90556${step}`, staffId });
      assert.equal(!!res.id, ok, fail(`rastgele an: kâhin ${ok ? "alınır" : "alınmaz"} dedi, sistem ${res.id ? "aldı" : "reddetti (" + res.error + ")"}`));
      if (res.id) record(res, svc, t);
    } else if (op < 0.68) {
      // Aynı son yeri iki müşteri aynı anda onaylar (sırayla, aynı şimdi): kapasite aşılmaz
      const svc = r.pick(world.services);
      const day = randomDay();
      const offered = compareSlots(svc, day, null);
      if (!offered.length) continue;
      const t = r.pick(offered);
      log.push(`yarış ${dayInfo(day).iso} ${fmtTime(t)} hizmet ${svc.duration} dk`);
      for (const who of ["90557", "90558"]) {
        const res = booking.tryBook(db, { business: business(), service: serviceRow(svc), startMs: t, nowMs, phone: `${who}${step}` });
        if (res.id) record(res, svc, t);
      }
    } else if (op < 0.85) {
      // İptal: başlamamış randevu iptal edilir ve saati hemen boşa çıkar; başlamış olan iptal edilemez
      const list = world.appts.filter((a) => a.status === "confirmed");
      if (!list.length) continue;
      const a = r.pick(list);
      const phone = db.prepare("SELECT customer_phone FROM appointments WHERE id = ?").get(a.id).customer_phone;
      const ok = db_.cancelAppointment(db, id, phone, a.id, nowMs);
      log.push(`iptal #${a.id} ${fmtTime(a.start)} -> ${ok}`);
      assert.equal(ok, a.start > nowMs, fail("iptal sonucu yanlış (geçmiş randevu iptal edilemez, gelecekteki edilir)"));
      if (ok) {
        a.status = "cancelled";
        const svc = world.services[0];
        compareSlots(svc, startOfLocalDay(a.start), null);
      }
    } else {
      // Zaman ilerler (gün dönümü dahil)
      nowMs += r.int(1, 720) * MIN;
      log.push(`zaman -> ${dayInfo(startOfLocalDay(nowMs)).iso} ${fmtTime(nowMs)}`);
    }
    checkInvariants(world, db, fail(`adım ${step}`));
  }
  // Son durumda her gün, her hizmet için önerilenler kâhinle aynı
  for (const svc of world.services) for (let d = 0; d <= world.bookingDays; d++) compareSlots(svc, startOfLocalDay(nowMs) + d * DAY, null);
  db.close();
}

test(`zamanlama özellik testi: ${ITERATIONS} rastgele işletme ve randevu dizisi (tohum ${SEED})`, () => {
  if (ONLY != null) return runIteration(ONLY);
  for (let i = 0; i < ITERATIONS; i++) runIteration(i);
});
