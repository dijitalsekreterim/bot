// Konuşma akışı: her gelen mesaja hangi cevap(lar)ın gideceğine karar verir.
// Saf mantık: WhatsApp'a bir şey göndermez, cevap metinlerini döndürür (test edilebilsin diye).
const db_ = require("./db");
const { freeSlotsForDay, availableDays } = require("./slots");
const { fmtTime, fmtDate, fmtDateShort } = require("./time");
const notify = require("./notify");

const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SLOTS_SHOWN = 20;

const S = {
  MENU: "menu",
  SERVICE: "choose_service",
  DAY: "choose_day",
  TIME: "choose_time",
  CONFIRM: "confirm",
  CANCEL_PICK: "cancel_pick",
  CANCEL_CONFIRM: "cancel_confirm",
};

function normalize(text) {
  return (text || "")
    .toLocaleLowerCase("tr")
    .replace(/[.!?,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// "2", "2.", " 2 " -> 2 ; değilse null
function pickNumber(text) {
  const m = normalize(text).match(/^(\d{1,2})$/);
  return m ? Number(m[1]) : null;
}

const has = (t, ...words) => words.some((w) => t.includes(w));

function numbered(items) {
  return items.map((x, i) => `${i + 1}. ${x}`).join("\n");
}

function menuText(business) {
  return (
    `Merhaba! 👋 ${business.name} randevu asistanıyım.\n\n` +
    `1. Randevu al\n2. Randevularım\n3. Randevu iptal\n\n` +
    `Numarayı yazmanız yeterli. İstediğiniz an "menü" yazarak başa dönebilirsiniz.`
  );
}

function handleMessage(db, { business, phone, name, text, nowMs }) {
  const t = normalize(text);
  let session = db_.getSession(db, business.id, phone);
  if (!session || nowMs - session.updatedMs > SESSION_TIMEOUT_MS) session = { state: S.MENU, data: {} };

  const save = (state, data = {}) => db_.saveSession(db, business.id, phone, state, data, nowMs);
  const ctx = { db, business, phone, name, nowMs, save, data: session.data };

  // Her yerden geçerli komutlar
  if (["menü", "menu", "0", "başa dön", "ana menü"].includes(t)) {
    save(S.MENU);
    return [menuText(business)];
  }
  if (["vazgeç", "vazgec"].includes(t)) {
    save(S.MENU);
    return ["Tamam, işlemi bıraktım.\n\n" + menuText(business)];
  }

  switch (session.state) {
    case S.SERVICE: return onService(ctx, t);
    case S.DAY: return onDay(ctx, t);
    case S.TIME: return onTime(ctx, t);
    case S.CONFIRM: return onConfirm(ctx, t);
    case S.CANCEL_PICK: return onCancelPick(ctx, t);
    case S.CANCEL_CONFIRM: return onCancelConfirm(ctx, t);
    default: return onMenu(ctx, t);
  }
}

// ---- Ana menü
function onMenu(ctx, t) {
  const n = pickNumber(t);
  if (n === 1 || (n === null && has(t, "randevu al", "randevu almak", "randevu istiyorum")) || t === "randevu") {
    return startBooking(ctx);
  }
  if (n === 2 || has(t, "randevularım", "randevum")) return listMine(ctx);
  if (n === 3 || has(t, "iptal")) return startCancel(ctx);
  ctx.save(S.MENU);
  return [menuText(ctx.business)];
}

// ---- Randevu alma
function startBooking(ctx) {
  const active = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (active.length >= ctx.business.max_active_per_customer) {
    ctx.save(S.MENU);
    return [
      `Şu an ${active.length} aktif randevunuz var, daha fazla alınamıyor. ` +
        `Birini iptal etmek için "3" yazabilirsiniz.`,
    ];
  }
  const services = db_.getServices(ctx.db, ctx.business.id);
  if (!services.length) {
    ctx.save(S.MENU);
    return ["Şu an online randevu alınamıyor, lütfen işletmeyi arayın."];
  }
  ctx.save(S.SERVICE, { serviceIds: services.map((s) => s.id) });
  const lines = services.map((s) => `${s.name} (${s.duration_min} dk${s.price_text ? ", " + s.price_text : ""})`);
  return [`Hangi hizmet için randevu almak istersiniz?\n\n${numbered(lines)}`];
}

function onService(ctx, t) {
  const ids = ctx.data.serviceIds || [];
  const n = pickNumber(t);
  const service = n && ids[n - 1] ? db_.getService(ctx.db, ctx.business.id, ids[n - 1]) : null;
  if (!service) return [`Lütfen listeden bir numara yazın (1-${ids.length}).`];
  return showDays(ctx, service);
}

function showDays(ctx, service, prefix = "") {
  const days = availableDays(ctx.db, ctx.business, service, ctx.nowMs);
  if (!days.length) {
    ctx.save(S.MENU);
    return [prefix + `Önümüzdeki günlerde ${service.name} için boş saat kalmadı. Lütfen daha sonra tekrar deneyin.`];
  }
  ctx.save(S.DAY, { serviceId: service.id, days });
  return [prefix + `${service.name} için hangi gün uygun?\n\n${numbered(days.map(fmtDateShort))}`];
}

function onDay(ctx, t) {
  const { serviceId, days = [] } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const n = pickNumber(t);
  if (!n || !days[n - 1]) return [`Lütfen listeden bir gün numarası yazın (1-${days.length}).`];
  return showTimes(ctx, service, days[n - 1]);
}

function showTimes(ctx, service, dayStart, prefix = "") {
  const slots = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs).slice(0, MAX_SLOTS_SHOWN);
  if (!slots.length) return showDays(ctx, service, prefix + "O gün boş saat kalmadı. ");
  ctx.save(S.TIME, { serviceId: service.id, dayStart, slots });
  return [prefix + `${fmtDate(dayStart)} için boş saatler:\n\n${numbered(slots.map(fmtTime))}\n\nSaat numarasını yazın.`];
}

function onTime(ctx, t) {
  const { serviceId, dayStart, slots = [] } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const n = pickNumber(t);
  if (!n || !slots[n - 1]) return [`Lütfen listeden bir saat numarası yazın (1-${slots.length}).`];
  const startMs = slots[n - 1];
  ctx.save(S.CONFIRM, { serviceId, dayStart, startMs });
  return [
    `Randevu özeti:\n\n` +
      `📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}\n\n` +
      `1. Onayla\n2. Başka saat seç`,
  ];
}

function onConfirm(ctx, t) {
  const { serviceId, dayStart, startMs } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const n = pickNumber(t);
  const yes = n === 1 || has(t, "onay", "evet", "tamam");
  const no = n === 2 || has(t, "hayır", "başka");
  if (no) return showTimes(ctx, service, dayStart);
  if (!yes) return ['Onaylamak için "1", başka saat için "2" yazın.'];

  if (startMs < ctx.nowMs + ctx.business.min_lead_min * 60000) {
    return showTimes(ctx, service, dayStart, "Bu saat artık geçti. ");
  }
  const id = db_.bookAppointment(ctx.db, {
    businessId: ctx.business.id,
    serviceId,
    phone: ctx.phone,
    name: ctx.name,
    startMs,
    endMs: startMs + service.duration_min * 60000,
    nowMs: ctx.nowMs,
  });
  if (!id) return showTimes(ctx, service, dayStart, "Üzgünüm, bu saat az önce doldu. ");
  notify.emit(ctx.db, { type: "booked", businessId: ctx.business.id, appointmentId: id, source: "bot", nowMs: ctx.nowMs });
  ctx.save(S.MENU);
  return [
    `✅ Randevunuz oluşturuldu!\n\n` +
      `📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}\n📍 ${ctx.business.name}\n\n` +
      `İptal etmek isterseniz "3" yazabilirsiniz.`,
  ];
}

// ---- Randevularım
function listMine(ctx) {
  ctx.save(S.MENU);
  const list = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (!list.length) return ['Yaklaşan randevunuz yok. Randevu almak için "1" yazın.'];
  const lines = list.map((a) => `${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)} - ${a.service_name}`);
  return [`Yaklaşan randevularınız:\n\n${numbered(lines)}`];
}

// ---- İptal
function startCancel(ctx) {
  const list = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (!list.length) {
    ctx.save(S.MENU);
    return ["İptal edilecek yaklaşan randevunuz yok."];
  }
  ctx.save(S.CANCEL_PICK, { ids: list.map((a) => a.id) });
  const lines = list.map((a) => `${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)} - ${a.service_name}`);
  return [`Hangi randevuyu iptal etmek istiyorsunuz?\n\n${numbered(lines)}`];
}

function onCancelPick(ctx, t) {
  const ids = ctx.data.ids || [];
  const n = pickNumber(t);
  if (!n || !ids[n - 1]) return [`Lütfen listeden bir numara yazın (1-${ids.length}).`];
  const appt = db_
    .getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs)
    .find((a) => a.id === ids[n - 1]);
  if (!appt) return startCancel(ctx);
  ctx.save(S.CANCEL_CONFIRM, { id: appt.id });
  return [
    `${fmtDate(appt.start_ms)} ${fmtTime(appt.start_ms)} - ${appt.service_name} randevusu iptal edilsin mi?\n\n1. Evet, iptal et\n2. Hayır`,
  ];
}

function onCancelConfirm(ctx, t) {
  const n = pickNumber(t);
  if (n === 2 || has(t, "hayır")) {
    ctx.save(S.MENU);
    return ["Tamam, randevunuz duruyor. 👍"];
  }
  if (!(n === 1 || has(t, "evet"))) return ['İptal için "1", vazgeçmek için "2" yazın.'];
  const ok = db_.cancelAppointment(ctx.db, ctx.business.id, ctx.phone, ctx.data.id);
  if (ok) notify.emit(ctx.db, { type: "cancelled", businessId: ctx.business.id, appointmentId: ctx.data.id, source: "bot", nowMs: ctx.nowMs });
  ctx.save(S.MENU);
  return [ok ? "❌ Randevunuz iptal edildi." : "Bu randevu bulunamadı ya da zaten iptal edilmiş."];
}

module.exports = { handleMessage, normalize, pickNumber, S };
