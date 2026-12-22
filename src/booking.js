// Randevu kaydı için tek giriş noktası (sohbet akışı ve WhatsApp formu aynı kuralları kullanır).
// Onay anında kurallar yeniden kontrol edilir: en erken randevu süresi, randevu penceresi, çalışma saatleri,
// personelin aktifliği / hizmeti yapabilmesi / izni. Doluluk db.bookAppointment içinde, aynı işlemde kontrol edilir.
const db_ = require("./db");
const staffMod = require("./staff");
const { staffCandidatesAt } = require("./slots");
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");

// [startMs, endMs) aralıklardan birine tamamen sığıyor mu (aralıklar o günün "SS:DD" çiftleri)
function fitsRanges(ranges, dayStartMs, startMs, endMs) {
  const p = localParts(dayStartMs + 12 * 3600 * 1000);
  return ranges.some(([o, c]) => startMs >= localToMs(p.year, p.month, p.day, o) && endMs <= localToMs(p.year, p.month, p.day, c));
}

// Dönüş: { id, staffId } ya da { error: "gecmis" | "uygun_degil" | "dolu" }
// staffId: müşterinin seçtiği personel; verilmezse ("Farketmez") uygun ve boş biri atanır (staffPrefer önce denenir).
function tryBook(db, { business, service, startMs, nowMs, phone, name = null, staffId = null, staffPrefer = null }) {
  if (startMs < nowMs + business.min_lead_min * 60000) return { error: "gecmis" };
  if (startMs >= startOfLocalDay(nowMs) + (business.booking_days + 1) * DAY_MS) return { error: "uygun_degil" };
  const endMs = startMs + service.duration_min * 60000;
  const dayStart = startOfLocalDay(startMs);
  let staffPart = {};
  if (staffMod.hasActiveStaff(db, business.id)) {
    if (staffId != null) {
      const s = staffMod.capableStaff(db, business.id, service.id).find((x) => x.id === staffId);
      if (!s || !staffMod.staffWorksAt(s, business, startMs, endMs)) return { error: "uygun_degil" };
      staffPart = { staffId };
    } else {
      const candidates = staffCandidatesAt(db, business, service, startMs, staffPrefer);
      if (!candidates.length) return { error: "uygun_degil" };
      staffPart = { staffCandidates: candidates };
    }
  } else if (!fitsRanges(business.hours[String(localParts(dayStart + 12 * 3600 * 1000).weekday)] || [], dayStart, startMs, endMs)) {
    return { error: "uygun_degil" };
  }
  const id = db_.bookAppointment(db, { businessId: business.id, serviceId: service.id, phone, name, startMs, endMs, nowMs, ...staffPart });
  if (!id) return { error: "dolu" };
  const row = db.prepare("SELECT staff_id FROM appointments WHERE id = ?").get(id);
  return { id, staffId: row ? row.staff_id : null };
}

module.exports = { tryBook, fitsRanges };
