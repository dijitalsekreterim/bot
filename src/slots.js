// Boş saat hesaplama
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");
const { getAppointmentsBetween } = require("./db");

// Bir gün için boş başlangıç saatleri (UTC ms listesi)
function freeSlotsForDay(db, business, service, dayStartMs, nowMs) {
  const p = localParts(dayStartMs + 12 * 60 * 60 * 1000); // günün ortası: doğru tarih/gün
  const ranges = business.hours[String(p.weekday)] || [];
  if (!ranges.length) return [];

  const durMs = service.duration_min * 60000;
  const stepMs = business.slot_step_min * 60000;
  const earliest = nowMs + business.min_lead_min * 60000;
  const busy = getAppointmentsBetween(db, business.id, dayStartMs, dayStartMs + DAY_MS);

  const slots = [];
  for (const [open, close] of ranges) {
    const openMs = localToMs(p.year, p.month, p.day, open);
    const closeMs = localToMs(p.year, p.month, p.day, close);
    for (let t = openMs; t + durMs <= closeMs; t += stepMs) {
      if (t < earliest) continue;
      const end = t + durMs;
      const clash = busy.some((a) => a.start_ms < end && a.end_ms > t);
      if (!clash) slots.push(t);
    }
  }
  return slots;
}

// Önümüzdeki günlerden en az bir boş saati olanlar
function availableDays(db, business, service, nowMs, limit = 7) {
  const days = [];
  const first = startOfLocalDay(nowMs);
  for (let i = 0; i <= business.booking_days && days.length < limit; i++) {
    const dayStart = first + i * DAY_MS;
    if (freeSlotsForDay(db, business, service, dayStart, nowMs).length) days.push(dayStart);
  }
  return days;
}

module.exports = { freeSlotsForDay, availableDays };
