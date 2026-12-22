// Zamanlama sağlamlığı: tohumlu sözde rastgele özellik testi (yalnızca Node standart kütüphanesi).
// Rastgele işletmeler (saatler, kapalı günler, izinli personel, 15–150 dk hizmetler, bekleme süreli hizmetler,
// saat adımı, en erken süre, aynı anda kaç müşteri, hazırlık süresi) ve rastgele randevu / iptal / zaman ilerletme /
// ayar değişikliği dizileri üretir; her adımdan sonra değişmezleri bağımsız bir "kâhin" (oracle) ile kontrol eder:
//   - hiçbir personel aynı anda iki müşteri almaz; personelsiz işletmede aynı anda kapasiteden fazla müşteri olmaz
//     (bekleme kısmı boş, hazırlık süresi dolu sayılır),
//   - her randevu işletme saatleri ve personelin (işletme saatiyle kırpılmış) saatleri içindedir,
//   - kapalı günde ve personelin izin gününde randevu yoktur,
//   - hiçbir randevu "şimdi + en erken süre"den önce değildir,
//   - botun önerdiği her saat alınabilir ve almak bir kuralı bozmaz (önerilenler = kâhinin bulduğu saatler),
//   - iptal edilen randevunun saati hemen boşa çıkar,
//   - özet gösterildikten sonra ayar değişirse (kapasite, hazırlık, en erken süre, saatler, personel) onay güncel
//     kurallarla yeniden kontrol edilir.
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

// Hizmetin parçaları (dk): bekleme yoksa tek parça
const partsOf = (svc) => (svc.wait ? { before: svc.before, wait: svc.wait, after: svc.after } : { before: svc.duration, wait: 0, after: 0 });
// startMs'te başlayan randevunun meşgul aralıkları (bekleme hariç, hazırlık dahil), ms
function busyIntervals(svc, t, buffer) {
  const p = partsOf(svc);
  const end = t + svc.duration * MIN + buffer * MIN;
  if (!p.wait) return [[t, end]];
  return [[t, t + p.before * MIN], [t + (p.before + p.wait) * MIN, end]].filter(([a, b]) => b > a);
}

// Kaynağı meşgul eden onaylı randevuların aralıkları
function busyFor(world, staff) {
  return world.appts.filter((a) => a.status === "confirmed" && (!staff || a.staffId === staff.id || a.staffId == null)).flatMap((a) => a.intervals);
}
const capacityFor = (world, staff) => (staff ? 1 : activeStaff(world).length ? 1 : world.capacity);

// Dakika dakika sayım: aday aralıkların her dakikasında var olan aralık sayısı kapasiteden az mı
function fitsByMinute(candidate, busy, cap) {
  for (const [s, e] of candidate) {
    for (let m = s; m < e; m += MIN) {
      let n = 0;
      for (const [x, y] of busy) if (x <= m && m < y) n++;
      if (n >= cap) return false;
    }
  }
  return true;
}

// t anında başlayan randevu bu kaynağa kurallara göre alınabilir mi (grid: saat adımı aralık başından sayılır)
function feasible(world, service, staff, t, nowMs, { grid = true } = {}) {
  if (t < nowMs + world.lead * MIN) return false;
  const today = startOfLocalDay(nowMs);
  const day = startOfLocalDay(t);
  if (day < today || day > today + world.bookingDays * DAY + 2 * 3600 * 1000) return false;
  const off = (t - day) / MIN;
  const ranges = effectiveRanges(world, staff, day);
  const inRange = ranges.some(([o, c]) => off >= o && off + service.duration <= c && (!grid || (off - o) % world.step === 0));
  if (!inRange) return false;
  const cand = busyIntervals(service, t, world.buffer);
  const busy = busyFor(world, staff).filter(([x, y]) => cand.some(([a, b]) => x < b && y > a));
  return fitsByMinute(cand, busy, capacityFor(world, staff));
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
    capacity: r.pick([1, 1, 1, 2, 3, 4]),
    buffer: r.pick([0, 0, 0, 5, 10, 15]),
    version: 0,
    services: [],
    staff: [],
    appts: [],
  };
  const nServices = r.int(1, 4);
  for (let i = 0; i < nServices; i++) {
    if (r.chance(0.3)) {
      // bekleme süreli hizmet (toplam 15–150 dk)
      const before = r.int(1, 8) * 5;
      const wait = r.int(1, 10) * 5;
      const after = r.int(0, 4) * 5;
      world.services.push({ duration: before + wait + after, before, wait, after });
    } else world.services.push({ duration: r.int(3, 30) * 5 });
  }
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
  db.prepare(
    "UPDATE businesses SET hours_json = ?, slot_step_min = ?, min_lead_min = ?, booking_days = ?, max_active_per_customer = 1000, parallel_capacity = ?, buffer_min = ? WHERE id = ?"
  ).run(JSON.stringify(world.hours), world.step, world.lead, world.bookingDays, world.capacity, world.buffer, id);
  const ins = db.prepare("INSERT INTO services (business_id, name, duration_min, sort, active_before_min, wait_min, active_after_min) VALUES (?, ?, ?, ?, ?, ?, ?)");
  world.services.forEach((s, i) => {
    const p = partsOf(s);
    s.id = Number(ins.run(id, `Hizmet ${i + 1}`, s.duration, i, p.before, p.wait, p.after).lastInsertRowid);
  });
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
    // eski sürümden kalan kayıt: bekleme ve hazırlık bilgisi yok, tek parça
    const aid = Number(db.prepare("INSERT INTO appointments (business_id, service_id, customer_phone, start_ms, end_ms, created_ms) VALUES (?, ?, 'eski', ?, ?, ?)").run(id, svc.id, start, start + svc.duration * MIN, nowMs).lastInsertRowid);
    world.appts.push({ id: aid, start, end: start + svc.duration * MIN, intervals: [[start, start + svc.duration * MIN]], staffId: null, status: "confirmed", legacy: true, createdNow: nowMs, version: 0 });
  }
  const business = () => db_.getBusinessByPhoneNumberId(db, "900000001");
  return { db, id, business };
}

// ---- Değişmezler
// Ayar değişikliği olmadıysa (tüm randevular aynı kurallarla alındıysa) tüm takvim kurallara uymalı.
function checkInvariants(world, db, label) {
  const rows = db.prepare("SELECT * FROM appointments WHERE status = 'confirmed' ORDER BY start_ms").all();
  const mine = world.appts.filter((a) => a.status === "confirmed");
  assert.equal(rows.length, mine.length, `${label}: veritabanı ile model aynı sayıda onaylı randevu tutmalı`);
  for (const a of rows) {
    const m = world.appts.find((x) => x.id === a.id);
    assert.equal(a.end_ms - a.start_ms, m.end - m.start, `${label}: randevu #${a.id} toplam süre`);
  }
  if (world.appts.some((a) => a.version !== world.version)) return;
  const staffMode = activeStaff(world).length > 0;
  const resources = staffMode ? activeStaff(world) : [null];
  // Kapasite: her kaynak için dakika dakika
  for (const res of resources) {
    const own = mine.filter((a) => !res || a.staffId === res.id || a.staffId == null);
    for (const a of own) {
      const others = own.filter((b) => b !== a).flatMap((b) => b.intervals);
      for (const [s, e] of a.intervals) {
        for (let t = s; t < e; t += MIN) {
          let n = 1;
          for (const [x, y] of others) if (x <= t && t < y) n++;
          assert.ok(n <= capacityFor(world, res), `${label}: ${fmtTime(t)}'de ${res ? res.name : "işletme"} için ${n} müşteri (kapasite ${capacityFor(world, res)})`);
        }
      }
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
  const record = (res, svc, t) =>
    world.appts.push({ id: res.id, start: t, end: t + svc.duration * MIN, intervals: busyIntervals(svc, t, world.buffer), staffId: res.staffId, status: "confirmed", createdNow: nowMs, version: world.version });
  // Rastgele ayar değişikliği (özet gösterildikten sonra işletme ayarı değiştirir gibi)
  const change = () => {
    const k = r.int(0, 4);
    if (k === 0) world.capacity = r.int(1, 4);
    else if (k === 1) world.buffer = r.pick([0, 5, 10, 15]);
    else if (k === 2) world.lead = r.pick([0, 15, 30, 60, 120]);
    else if (k === 3) world.hours[String(r.int(0, 6))] = randomRanges(r);
    else if (world.staff.length) {
      const s = r.pick(world.staff);
      s.active = !s.active;
      staffMod.setStaffActive(db, id, s.id, s.active);
    }
    db.prepare("UPDATE businesses SET parallel_capacity = ?, buffer_min = ?, min_lead_min = ?, hours_json = ? WHERE id = ?").run(world.capacity, world.buffer, world.lead, JSON.stringify(world.hours), id);
    world.version++;
    log.push(`ayar değişti: kapasite ${world.capacity}, hazırlık ${world.buffer}, en erken ${world.lead}, saatler ${JSON.stringify(world.hours)}, aktif personel ${activeStaff(world).map((x) => x.name).join(",")}`);
  };
  const resourcesFor = (svc, staffId) => (activeStaff(world).length ? capable(world, svc.id).filter((s) => staffId == null || s.id === staffId) : [null]);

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
    } else if (op < 0.58) {
      // Rastgele (önerilmemiş olabilir) bir an: kurallara uyuyorsa alınmalı, uymuyorsa reddedilmeli
      const svc = r.pick(world.services);
      const t = startOfLocalDay(nowMs) + r.int(-1, world.bookingDays + 1) * DAY + r.int(0, 1439) * MIN;
      const staffId = staffChoice(svc);
      const ok = resourcesFor(svc, staffId).some((res) => feasible(world, svc, res, t, nowMs, { grid: false }));
      log.push(`dene ${dayInfo(startOfLocalDay(t)).iso} ${fmtTime(t)} hizmet ${svc.duration} dk personel ${staffId} -> kâhin ${ok}`);
      const res = booking.tryBook(db, { business: business(), service: serviceRow(svc), startMs: t, nowMs, phone: `90556${step}`, staffId });
      assert.equal(!!res.id, ok, fail(`rastgele an: kâhin ${ok ? "alınır" : "alınmaz"} dedi, sistem ${res.id ? "aldı" : "reddetti (" + res.error + ")"}`));
      if (res.id) record(res, svc, t);
    } else if (op < 0.64) {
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
    } else if (op < 0.76) {
      // Bayat öneri: saat önerildikten sonra ayar değişir, müşteri sonra onaylar; onay güncel kurallarla kontrol edilir
      const svc = r.pick(world.services);
      const day = randomDay();
      const staffId = staffChoice(svc);
      const offered = compareSlots(svc, day, staffId);
      if (!offered.length) continue;
      const t = r.pick(offered);
      const stale = business(); // özet gösterilirken elde olan işletme bilgisi
      const staleSvc = serviceRow(svc);
      change();
      const ok = resourcesFor(svc, staffId).some((res) => feasible(world, svc, res, t, nowMs, { grid: false }));
      log.push(`bayat onay ${dayInfo(day).iso} ${fmtTime(t)} hizmet ${svc.duration} dk personel ${staffId} -> kâhin ${ok}`);
      const res = booking.tryBook(db, { business: stale, service: staleSvc, startMs: t, nowMs, phone: `90559${step}`, staffId });
      assert.equal(!!res.id, ok, fail(`bayat onay: kâhin ${ok ? "alınır" : "alınmaz"} dedi, sistem ${res.id ? "aldı" : "reddetti (" + res.error + ")"}`));
      if (res.id) record(res, svc, t);
    } else if (op < 0.88) {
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
