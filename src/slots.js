// Boş saat hesaplama
// Aktif personeli olmayan işletmede işletme saatleri ve işletmenin tüm randevuları kullanılır (eskisi gibi).
// Personeli olan işletmede her personelin kendi saatleri, izinleri ve randevuları ayrı ayrı hesaplanır.
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");
const { getAppointmentsBetween } = require("./db");
const staffMod = require("./staff");
const occupancy = require("./occupancy");
const guzellik = require("./guzellik");
const google = require("./google-takvim");
const kapali = require("./kapali");

// Ek kontroller: güzellik merkezinde cihaz / oda, Google Takvim bağlıysa dış dolu saatler (ikisi de yoksa null)
function extraChecker(db, business, serviceId, dayStartMs) {
  const fns = [guzellik.resourceChecker(db, business, serviceId, dayStartMs), google.busyChecker(db, business)].filter(Boolean);
  if (!fns.length) return null;
  return (iv) => fns.every((f) => f(iv));
}

// Aralıklarda adım adım aday saatler. Randevunun tamamı (bekleme dahil) çalışma aralığına sığmalı;
// hazırlık süresi kapanıştan sonraya taşabilir. Doluluk: bekleme hariç meşgul kısımlar + hazırlık, kapasiteyle.
// resourceFit: güzellik merkezinde hizmetin gerektirdiği cihaz / odalar için ek kontrol (yoksa null)
function slotsInRanges(p, ranges, service, stepMs, earliest, busy, { capacity = 1, buffer = 0, resourceFit = null } = {}) {
  const slots = [];
  const durMs = occupancy.parts(service).total * 60000;
  for (const [open, close] of ranges) {
    const openMs = localToMs(p.year, p.month, p.day, open);
    const closeMs = localToMs(p.year, p.month, p.day, close);
    for (let t = openMs; t + durMs <= closeMs; t += stepMs) {
      if (t < earliest) continue;
      const iv = occupancy.plan(t, service, buffer).intervals;
      if (occupancy.fits(iv, busy, capacity) && (!resourceFit || resourceFit(iv))) slots.push(t);
    }
  }
  return slots;
}

// Günün randevuları ve komşu günlerden taşanlar (hazırlık süresi gece yarısını geçebilir)
const busyAround = (db, business, dayStartMs, staffId = null) => getAppointmentsBetween(db, business.id, dayStartMs - DAY_MS, dayStartMs + 2 * DAY_MS, staffId);

// Bir personelin o gün bu hizmet için boş başlangıç saatleri (personel aynı anda bir müşteri)
function freeSlotsForStaff(db, business, service, staff, dayStartMs, nowMs, resourceFit = extraChecker(db, business, service.id, dayStartMs)) {
  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000);
  const ranges = staffMod.staffRangesForDay(staff, business, dayStartMs);
  if (!ranges.length) return [];
  const busy = busyAround(db, business, dayStartMs, staff.id);
  return slotsInRanges(p, ranges, service, business.slot_step_min * 60000, nowMs + business.min_lead_min * 60000, busy, { capacity: 1, buffer: occupancy.bufferOf(business), resourceFit });
}

// Bir gün için boş başlangıç saatleri (UTC ms listesi).
// staffId: personelli işletmede belirli usta; verilmezse ("Farketmez") hizmeti yapabilen herhangi bir ustanın boş saatleri.
// Personelsiz işletmede aynı anda en fazla parallel_capacity randevu.
function freeSlotsForDay(db, business, service, dayStartMs, nowMs, staffId = null) {
  if (staffMod.hasActiveStaff(db, business.id)) {
    const capable = staffMod.capableStaff(db, business.id, service.id).filter((s) => staffId == null || s.id === staffId);
    const all = new Set();
    const resourceFit = extraChecker(db, business, service.id, dayStartMs);
    for (const s of capable) for (const t of freeSlotsForStaff(db, business, service, s, dayStartMs, nowMs, resourceFit)) all.add(t);
    return [...all].sort((a, b) => a - b);
  }

  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000); // günün ortası: doğru tarih/gün
  const ranges = kapali.ranges(business, dayStartMs);
  if (!ranges.length) return [];
  const busy = busyAround(db, business, dayStartMs);
  return slotsInRanges(p, ranges, service, business.slot_step_min * 60000, nowMs + business.min_lead_min * 60000, busy, {
    capacity: occupancy.capacityOf(business),
    buffer: occupancy.bufferOf(business),
    resourceFit: extraChecker(db, business, service.id, dayStartMs),
  });
}

// "Farketmez" için: bu saatte çalışan ve boş olan uygun personel, en az randevusu olan önce.
// Sıra yalnızca öneridir; kesin atama db.bookAppointment içinde, aynı işlemde yapılır.
// preferId: müşterinin adını yazdığı personel (boşsa önce o denenir).
function staffCandidatesAt(db, business, service, startMs, preferId = null) {
  const endMs = startMs + occupancy.parts(service).total * 60000;
  const dayStart = startOfLocalDay(startMs);
  const load = db.prepare(
    "SELECT COUNT(*) AS n FROM appointments WHERE business_id = ? AND staff_id = ? AND status = 'confirmed' AND start_ms >= ? AND start_ms < ?"
  );
  return staffMod
    .capableStaff(db, business.id, service.id)
    .filter((s) => staffMod.staffWorksAt(s, business, startMs, endMs))
    .map((s, i) => ({ id: s.id, i, n: load.get(business.id, s.id, dayStart, dayStart + DAY_MS).n }))
    .sort((a, b) => (b.id === preferId) - (a.id === preferId) || a.n - b.n || a.i - b.i)
    .map((x) => x.id);
}

// Önümüzdeki günlerden en az bir boş saati olanlar
function availableDays(db, business, service, nowMs, limit = 7, staffId = null) {
  const days = [];
  const first = startOfLocalDay(nowMs);
  for (let i = 0; i <= business.booking_days && days.length < limit; i++) {
    const dayStart = first + i * DAY_MS;
    if (freeSlotsForDay(db, business, service, dayStart, nowMs, staffId).length) days.push(dayStart);
  }
  return days;
}

module.exports = { freeSlotsForDay, freeSlotsForStaff, staffCandidatesAt, availableDays };
