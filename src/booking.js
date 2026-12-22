// Randevu kaydı için tek giriş noktası (sohbet akışı ve WhatsApp formu aynı kuralları kullanır).
// Onay anında, kayıtla aynı veritabanı işleminin (BEGIN IMMEDIATE) içinde kurallar güncel değerlerle yeniden
// kontrol edilir: işletme açık mı (askı / deneme), hizmet aktif mi, en erken randevu süresi, randevu penceresi,
// çalışma saatleri, personelin aktifliği / hizmeti yapabilmesi / izni, kapasite, bekleme ve hazırlık süresi.
// Böylece iki müşteri son yeri aynı anda onaylasa da, özet gösterildikten sonra ayarlar değişse de kural bozulmaz.
const db_ = require("./db");
const staffMod = require("./staff");
const occupancy = require("./occupancy");
const { staffCandidatesAt } = require("./slots");
const { DAY_MS, localParts, localToMs, startOfLocalDay } = require("./time");

// [startMs, endMs) aralıklardan birine tamamen sığıyor mu (aralıklar o günün "SS:DD" çiftleri)
function fitsRanges(ranges, dayStartMs, startMs, endMs) {
  const p = localParts(dayStartMs + 12 * 3600 * 1000);
  return ranges.some(([o, c]) => startMs >= localToMs(p.year, p.month, p.day, o) && endMs <= localToMs(p.year, p.month, p.day, c));
}

// İşletmenin güncel hali (işlem içinde okunur)
function freshBusiness(db, id) {
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
  if (!b) return null;
  let hours = {};
  try { hours = JSON.parse(b.hours_json) || {}; } catch { hours = {}; }
  return { ...b, hours };
}

// Dönüş: { id, staffId } ya da { error: "gecmis" | "uygun_degil" | "dolu" | "kapali" }
// staffId: müşterinin seçtiği personel; verilmezse ("Farketmez") uygun ve boş biri atanır (staffPrefer önce denenir).
// business: çağıranın elindeki işletme (yalnızca kimliği kullanılır; kurallar işlem içinde veritabanından okunur).
// owner: randevuyu işletme sahibi panelden giriyor. En erken randevu süresi ve randevu penceresi müşteriler içindir;
// sahip için yalnızca geçmiş saat (1 dakika tolerans, "şimdi geldi" için) ve en fazla bir yıl sonrası sınırı uygulanır.
// regionPlan: bölge seçmeli hizmette guzellik.regionPlan çıktısı (süre = bölgeler toplamı, bölgeler randevuya yazılır).
function tryBook(db, { business, service, startMs, nowMs, phone, name = null, staffId = null, staffPrefer = null, owner = false, regionPlan = null }) {
  const validate = () => {
    const b = freshBusiness(db, business.id);
    if (!b || !b.active || require("./yonetim").isBlocked(b, nowMs)) return { error: "kapali" };
    const base = db.prepare("SELECT * FROM services WHERE id = ? AND business_id = ? AND active = 1").get(service.id, b.id);
    if (!base) return { error: "uygun_degil" };
    const svc = regionPlan ? { ...base, duration_min: regionPlan.minutes, wait_min: 0, active_before_min: null, active_after_min: 0 } : base;
    if (owner) {
      if (startMs < nowMs - 60000) return { error: "gecmis" };
      if (startMs > nowMs + 365 * DAY_MS) return { error: "uygun_degil" };
    } else {
      if (startMs < nowMs + b.min_lead_min * 60000) return { error: "gecmis" };
      if (startMs >= startOfLocalDay(nowMs) + (b.booking_days + 1) * DAY_MS) return { error: "uygun_degil" };
    }
    const endMs = startMs + occupancy.parts(svc).total * 60000;
    const dayStart = startOfLocalDay(startMs);
    if (!staffMod.hasActiveStaff(db, b.id)) {
      const ranges = b.hours[String(localParts(dayStart + 12 * 3600 * 1000).weekday)] || [];
      return fitsRanges(ranges, dayStart, startMs, endMs) ? { staffId: null, staffCandidates: null } : { error: "uygun_degil" };
    }
    if (staffId != null) {
      const s = staffMod.capableStaff(db, b.id, svc.id).find((x) => x.id === staffId);
      if (!s || !staffMod.staffWorksAt(s, b, startMs, endMs)) return { error: "uygun_degil" };
      return { staffId, staffCandidates: null };
    }
    const candidates = staffCandidatesAt(db, b, svc, startMs, staffPrefer);
    return candidates.length ? { staffId: null, staffCandidates: candidates } : { error: "uygun_degil" };
  };
  return db_.bookChecked(db, {
    businessId: business.id,
    serviceId: service.id,
    phone,
    name,
    startMs,
    endMs: startMs + occupancy.parts(service).total * 60000,
    nowMs,
    validate,
    durationMin: regionPlan ? regionPlan.minutes : null,
    regionsJson: regionPlan ? regionPlan.json : null,
    checkGoogle: !owner,
  });
}

module.exports = { tryBook, fitsRanges };
