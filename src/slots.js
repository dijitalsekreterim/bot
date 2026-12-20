// Boş saat hesaplama
// Aktif personeli olmayan işletmede işletme saatleri ve işletmenin tüm randevuları kullanılır (eskisi gibi).
// Personeli olan işletmede her personelin kendi saatleri, izinleri ve randevuları ayrı ayrı hesaplanır.
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");
const { getAppointmentsBetween } = require("./db");
const staffMod = require("./staff");

function slotsInRanges(p, ranges, durMs, stepMs, earliest, busy) {
  const slots = [];
  for (const [open, close] of ranges) {
    const openMs = localToMs(p.year, p.month, p.day, open);
    const closeMs = localToMs(p.year, p.month, p.day, close);
    for (let t = openMs; t + durMs <= closeMs; t += stepMs) {
      if (t < earliest) continue;
      const end = t + durMs;
      if (!busy.some((a) => a.start_ms < end && a.end_ms > t)) slots.push(t);
    }
  }
  return slots;
}

// Bir personelin o gün bu hizmet için boş başlangıç saatleri
function freeSlotsForStaff(db, business, service, staff, dayStartMs, nowMs) {
  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000);
  const ranges = staffMod.staffRangesForDay(staff, business, dayStartMs);
  if (!ranges.length) return [];
  const busy = getAppointmentsBetween(db, business.id, dayStartMs, dayStartMs + DAY_MS, staff.id);
  return slotsInRanges(p, ranges, service.duration_min * 60000, business.slot_step_min * 60000, nowMs + business.min_lead_min * 60000, busy);
}

// Bir gün için boş başlangıç saatleri (UTC ms listesi).
// staffId: personelli işletmede belirli usta; verilmezse ("Farketmez") hizmeti yapabilen herhangi bir ustanın boş saatleri.
function freeSlotsForDay(db, business, service, dayStartMs, nowMs, staffId = null) {
  if (staffMod.hasActiveStaff(db, business.id)) {
    const capable = staffMod.capableStaff(db, business.id, service.id).filter((s) => staffId == null || s.id === staffId);
    const all = new Set();
    for (const s of capable) for (const t of freeSlotsForStaff(db, business, service, s, dayStartMs, nowMs)) all.add(t);
    return [...all].sort((a, b) => a - b);
  }

  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000); // günün ortası: doğru tarih/gün
  const ranges = business.hours[String(p.weekday)] || [];
  if (!ranges.length) return [];
  const busy = getAppointmentsBetween(db, business.id, dayStartMs, dayStartMs + DAY_MS);
  return slotsInRanges(p, ranges, service.duration_min * 60000, business.slot_step_min * 60000, nowMs + business.min_lead_min * 60000, busy);
}

// "Farketmez" için: bu saatte çalışan ve boş olan uygun personel, en az randevusu olan önce.
// Sıra yalnızca öneridir; kesin atama db.bookAppointment içinde, aynı işlemde yapılır.
// preferId: müşterinin adını yazdığı personel (boşsa önce o denenir).
function staffCandidatesAt(db, business, service, startMs, preferId = null) {
  const endMs = startMs + service.duration_min * 60000;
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
