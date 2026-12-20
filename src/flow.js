// Konuşma akışı: her gelen mesaja hangi cevap(lar)ın gideceğine karar verir.
// Saf mantık: WhatsApp'a bir şey göndermez, cevap metinlerini döndürür (test edilebilsin diye).
// Serbest Türkçe metin src/nlu.js ile anlaşılır; numaralı seçimler eskisi gibi çalışır.
const db_ = require("./db");
const nlu = require("./nlu");
const { freeSlotsForDay, availableDays } = require("./slots");
const { ctaReply } = require("./whatsapp");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate, fmtDateShort } = require("./time");
const notify = require("./notify");

const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SLOTS_SHOWN = 20;
const FAQ_HINT = "Randevu için 'randevu' yazabilirsiniz.";

const S = {
  MENU: "menu",
  SERVICE: "choose_service",
  DAY: "choose_day",
  TIME: "choose_time",
  CONFIRM: "confirm",
  CANCEL_PICK: "cancel_pick",
  CANCEL_CONFIRM: "cancel_confirm",
};
const BOOKING_STATES = new Set([S.SERVICE, S.DAY, S.TIME, S.CONFIRM]);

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

function numbered(items) {
  return items.map((x, i) => `${i + 1}. ${x}`).join("\n");
}

const MENU_LIST = `1. Randevu al\n2. Randevularım\n3. Randevu iptal`;

function menuText(business) {
  return (
    `Merhaba! 👋 ${business.name} randevu asistanıyım.\n\n` +
    `${MENU_LIST}\n\n` +
    `Numarayı yazmanız yeterli. İstediğiniz an "menü" yazarak başa dönebilirsiniz.`
  );
}

function handleMessage(db, args) {
  try {
    return handle(db, args);
  } catch (e) {
    console.error(new Date().toISOString(), "Akış hatası:", e.stack || e.message);
    return ['Üzgünüm, bir sorun oluştu. Lütfen tekrar deneyin ya da "menü" yazın.'];
  }
}

function handle(db, { business, phone, name, text, nowMs }) {
  const msg = nlu.analyze(text);
  let session = db_.getSession(db, business.id, phone);
  if (!session || nowMs - session.updatedMs > SESSION_TIMEOUT_MS) session = { state: S.MENU, data: {} };

  const save = (state, data = {}) => db_.saveSession(db, business.id, phone, state, data, nowMs);
  const ctx = { db, business, phone, name, nowMs, save, data: session.data || {}, state: session.state, msg, k: msg.key, n: msg.number, I: msg.intents };

  // Her yerden geçerli komutlar
  if (ctx.I.menuExact) {
    save(S.MENU);
    return [menuText(business)];
  }
  if (ctx.I.vazgecExact) {
    if (session.state === S.CANCEL_CONFIRM || session.state === S.CANCEL_PICK) {
      save(S.MENU);
      return ["Tamam, randevunuz duruyor. 👍"];
    }
    save(S.MENU);
    return ["Tamam, işlemi bıraktım.\n\n" + menuText(business)];
  }

  switch (session.state) {
    case S.SERVICE: return onService(ctx);
    case S.DAY: return onDay(ctx);
    case S.TIME: return onTime(ctx);
    case S.CONFIRM: return onConfirm(ctx);
    case S.CANCEL_PICK: return onCancelPick(ctx);
    case S.CANCEL_CONFIRM: return onCancelConfirm(ctx);
    default: return onMenu(ctx);
  }
}

// ---- Her durumda anlaşılan niyetler. Hiçbiri yoksa null (çağıran kendi sorusunu tekrarlar).
function globalIntents(ctx, { allowBookingCues = false } = {}) {
  const { I } = ctx;
  if (I.cancel) {
    // Randevu alırken "iptal/vazgeç": işlemi bırak. "Randevumu iptal..." ya da menüden: mevcut randevu iptali.
    if (BOOKING_STATES.has(ctx.state) && !I.existing && !I.reschedule) {
      ctx.save(S.MENU);
      return [`Tamam, randevu alma işlemini bıraktım.\n\n${MENU_LIST}`];
    }
    return startCancel(ctx, I.reschedule ? "Randevunuzu değiştirmek için önce mevcut randevuyu iptal edip yeni randevu alabilirsiniz.\n\n" : "");
  }
  if (I.mine) return listMine(ctx);
  if (I.faq.length && !I.book) return faq(ctx);
  if (I.book) return bookFromText(ctx);
  if (allowBookingCues) {
    const r = bookFromText(ctx, { onlyIfCue: true });
    if (r) return r;
  }
  if (I.menu) {
    ctx.save(S.MENU);
    return [menuText(ctx.business)];
  }
  if (I.greet) {
    ctx.save(S.MENU);
    return [(I.howareyou ? "İyiyim, teşekkürler 😊 " : "") + menuText(ctx.business)];
  }
  if (I.thanks) {
    return ["Rica ederim 😊 Başka bir konuda yardımcı olabilirsem yazmanız yeterli."];
  }
  return null;
}

function faq(ctx) {
  const services = db_.getServices(ctx.db, ctx.business.id);
  const hint = ctx.state === S.MENU || !ctx.state ? FAQ_HINT : "Kaldığımız yerden devam etmek için seçiminizi yazabilirsiniz.";
  if (ctx.state === S.MENU) ctx.save(S.MENU);
  else ctx.save(ctx.state, ctx.data); // akış bozulmasın, süre yenilensin
  // Harita ve Google yorum bağlantıları uzun adres yerine düğmeyle gönderilir
  // ("🗺️ Yol tarifi al", "⭐ Yorum yaz"). WhatsApp bir mesajda tek düğmeye izin verir.
  const mapsUrl = nlu.mapsUrlOf(ctx.business);
  const reviewUrl = nlu.reviewUrlOf(ctx.business);
  const ctas = [];
  const texts = [];
  for (const kind of ctx.I.faq) {
    if (kind === "address" && mapsUrl) ctas.push({ body: nlu.addressBody(ctx.business), button: nlu.MAPS_BUTTON, url: mapsUrl });
    else if (kind === "review" && reviewUrl) ctas.push({ body: nlu.REVIEW_BODY, button: nlu.REVIEW_BUTTON, url: reviewUrl });
    else {
      const a = nlu.faqAnswer(kind, ctx.business, services);
      if (a) texts.push(a);
    }
  }
  if (ctas.length) {
    const out = [];
    if (texts.length) out.push(texts.join("\n\n"));
    ctas.forEach((c, i) => out.push(ctaReply(i === ctas.length - 1 ? `${c.body}\n\n${hint}` : c.body, c.button, c.url)));
    return out;
  }
  const parts = texts;
  return [`${parts.join("\n\n")}\n\n${hint}`];
}

// ---- Ana menü
function onMenu(ctx) {
  const { n, I } = ctx;
  if (n === 1) return startBooking(ctx);
  if (n === 2) return listMine(ctx);
  if (n === 3) return startCancel(ctx);

  const r = globalIntents(ctx, { allowBookingCues: true });
  if (r) return r;

  // Tek başına "tamam", "evet", "hayır": kısa cevap
  const yn = nlu.yesNo(ctx.k);
  if (yn && n === null && ctx.k.split(" ").length <= 3) {
    ctx.save(S.MENU);
    return [`Tamam 👍 ${FAQ_HINT}`];
  }
  return unknown(ctx);
}

// Anlaşılamayan mesaj: ilkinde menü, art arda gelirse kısa ipucu
function unknown(ctx) {
  const count = (ctx.state === S.MENU && ctx.data.unk) || 0;
  ctx.save(S.MENU, { unk: count + 1 });
  if (count >= 1) return [`Anlayamadım 🙂 "randevu", "iptal", "fiyat", "adres" ya da "menü" yazabilirsiniz.`];
  return [`Bunu tam anlayamadım 🙂\n\n${MENU_LIST}\n\nNumarayı yazabilir ya da fiyat, adres, çalışma saatlerini sorabilirsiniz.`];
}

// ---- Randevu alma
function overLimit(ctx) {
  const active = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (active.length >= ctx.business.max_active_per_customer) {
    ctx.save(S.MENU);
    return [`Şu an ${active.length} aktif randevunuz var, daha fazla alınamıyor. ` + `Birini iptal etmek için "3" yazabilirsiniz.`];
  }
  return null;
}

function serviceLines(services) {
  return services.map((s) => `${s.name} (${s.duration_min} dk${s.price_text ? ", " + s.price_text : ""})`);
}

function startBooking(ctx, pend = {}) {
  const limit = overLimit(ctx);
  if (limit) return limit;
  const services = db_.getServices(ctx.db, ctx.business.id);
  if (!services.length) {
    ctx.save(S.MENU);
    return ["Şu an online randevu alınamıyor, lütfen işletmeyi arayın."];
  }
  ctx.save(S.SERVICE, { serviceIds: services.map((s) => s.id), pend });
  return [`Hangi hizmet için randevu almak istersiniz?\n\n${numbered(serviceLines(services))}`];
}

// Bugün hâlâ randevu verilebilir mi (çalışma saati açısından)
function todayOpen(ctx) {
  const p = localParts(ctx.nowMs);
  const ranges = ctx.business.hours[String(p.weekday)] || [];
  const earliest = ctx.nowMs + ctx.business.min_lead_min * 60000;
  return ranges.some(([, close]) => localToMs(p.year, p.month, p.day, close) > earliest);
}

// Mesajdan gün ve saat çıkarır: { day, h, m, period }
function extractWhen(ctx, k, { bareDay = false, bareTime = false } = {}) {
  const pend = {};
  const d = nlu.parseDay(k, ctx.nowMs, { bareNumber: bareDay, isBookable: () => todayOpen(ctx) });
  if (d) pend.day = d.dayStart;
  const t = nlu.parseTime(d ? d.rest : k, { bareNumber: bareTime || !!d });
  if (t && t.h != null) { pend.h = t.h; pend.m = t.m; }
  else if (t && t.period) pend.period = t.period;
  return pend;
}

// "saç kesimi yarın 15:00" gibi tek mesajla olabildiğince ileri gider.
// onlyIfCue: hizmet/gün/saat ipucu yoksa null döner (menüde bilinmeyen mesaj için).
function bookFromText(ctx, { onlyIfCue = false } = {}) {
  const services = db_.getServices(ctx.db, ctx.business.id);
  const sm = nlu.matchServices(ctx.k, services);
  const pend = extractWhen(ctx, ctx.k, { bareTime: !!sm.service });
  const hasWhen = pend.day != null || pend.h != null;
  if (onlyIfCue && !sm.service && !sm.candidates && !hasWhen) return null;

  const limit = overLimit(ctx);
  if (limit) return limit;
  if (!services.length) return startBooking(ctx);
  if (sm.service) return advance(ctx, sm.service, pend);
  if (sm.candidates) return askAmbiguous(ctx, sm.candidates, pend);
  if (services.length === 1) return advance(ctx, services[0], pend);
  return startBooking(ctx, pend);
}

function askAmbiguous(ctx, candidates, pend) {
  ctx.save(S.SERVICE, { serviceIds: candidates.map((s) => s.id), pend });
  return [`Hangisini kastettiniz?\n\n${numbered(serviceLines(candidates))}\n\nNumarasını yazmanız yeterli.`];
}

// Hizmet belli; gün/saat biliniyorsa ileri atla, her durumda onay özetiyle biter
function advance(ctx, service, pend = {}, prefix = "") {
  if (pend.day != null) {
    const chk = checkDay(ctx, service, pend.day);
    if (!chk.ok) return showDays(ctx, service, prefix + chk.msg + " ", { h: pend.h, m: pend.m, period: pend.period });
    if (pend.h != null) return tryTime(ctx, service, pend.day, pend.h, pend.m, prefix);
    return showTimes(ctx, service, pend.day, prefix, pend.period);
  }
  return showDays(ctx, service, prefix, { h: pend.h, m: pend.m, period: pend.period });
}

function checkDay(ctx, service, dayStart) {
  const today = startOfLocalDay(ctx.nowMs);
  const wd = localParts(dayStart + 12 * 3600 * 1000).weekday;
  if (dayStart < today) return { ok: false, msg: "Geçmiş bir tarihe randevu verilemiyor." };
  if (dayStart > today + ctx.business.booking_days * DAY_MS) {
    return { ok: false, msg: `En fazla ${ctx.business.booking_days} gün sonrasına randevu verebiliyoruz.` };
  }
  if (!(ctx.business.hours[String(wd)] || []).length) return { ok: false, msg: `${nlu.GUNLER[wd]} günleri kapalıyız.` };
  const slots = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs);
  if (!slots.length) return { ok: false, msg: `${dayStart === today ? "Bugün" : fmtDate(dayStart)} için boş saat kalmadı.` };
  return { ok: true, slots };
}

const cleanPend = (p = {}) => {
  const o = {};
  if (p.h != null) { o.h = p.h; o.m = p.m || 0; }
  if (p.period) o.period = p.period;
  return o;
};

function showDays(ctx, service, prefix = "", pend = {}) {
  const days = availableDays(ctx.db, ctx.business, service, ctx.nowMs);
  if (!days.length) {
    ctx.save(S.MENU);
    return [prefix + `Önümüzdeki günlerde ${service.name} için boş saat kalmadı. Lütfen daha sonra tekrar deneyin.`];
  }
  ctx.save(S.DAY, { serviceId: service.id, days, pend: cleanPend(pend) });
  return [
    prefix +
      `${service.name} için hangi gün uygun?\n\n${numbered(days.map(fmtDateShort))}\n\n` +
      `Gün numarasını ya da "yarın", "cuma", "25 aralık" gibi yazabilirsiniz.`,
  ];
}

function showTimes(ctx, service, dayStart, prefix = "", period = null) {
  const all = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs);
  if (!all.length) return showDays(ctx, service, prefix + "O gün boş saat kalmadı. ");
  let list = all;
  if (period) {
    const f = all.filter((s) => nlu.inPeriod(s, period));
    if (f.length) list = f;
    else prefix += `${nlu.PERIOD_LABEL[period]} için boş saat yok. `;
  }
  const slots = list.slice(0, MAX_SLOTS_SHOWN);
  ctx.save(S.TIME, { serviceId: service.id, dayStart, slots });
  return [prefix + `${fmtDate(dayStart)} için boş saatler:\n\n${numbered(slots.map(fmtTime))}\n\nSaat numarasını ya da saati (ör. 14:30) yazın.`];
}

// Belirli saat istendi: boşsa onay özeti, değilse en yakın 3 boş saat
function tryTime(ctx, service, dayStart, h, m, prefix = "") {
  const all = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs);
  if (!all.length) return showDays(ctx, service, prefix + "O gün boş saat kalmadı. ");
  const p = localParts(dayStart + 12 * 3600 * 1000);
  const hhmm = `${String(h).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
  const target = localToMs(p.year, p.month, p.day, hhmm);
  if (all.includes(target)) return confirmSummary(ctx, service, dayStart, target, prefix);

  const ranges = ctx.business.hours[String(p.weekday)] || [];
  const durMs = service.duration_min * 60000;
  const inHours = ranges.some(([o, c]) => target >= localToMs(p.year, p.month, p.day, o) && target + durMs <= localToMs(p.year, p.month, p.day, c));
  let why;
  if (target < ctx.nowMs + ctx.business.min_lead_min * 60000) why = `${hhmm} için artık randevu verilemiyor.`;
  else if (!inHours) why = `${hhmm} çalışma saatlerimizin dışında.`;
  else if (db_.getAppointmentsBetween(ctx.db, ctx.business.id, target, target + durMs).length) why = `${hhmm} dolu.`;
  else why = `${hhmm} için randevu verilemiyor.`;

  const near = nlu.nearestSlots(all, target, 3);
  ctx.save(S.TIME, { serviceId: service.id, dayStart, slots: near });
  return [
    prefix + `${fmtDate(dayStart)} ${why} En yakın boş saatler:\n\n${numbered(near.map(fmtTime))}\n\n` +
      `Numarasını yazın ya da başka bir saat yazın.`,
  ];
}

function confirmSummary(ctx, service, dayStart, startMs, prefix = "") {
  ctx.save(S.CONFIRM, { serviceId: service.id, dayStart, startMs });
  return [
    prefix +
      `Randevu özeti:\n\n` +
      `📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}\n\n` +
      `1. Onayla\n2. Başka saat seç`,
  ];
}

function onService(ctx) {
  const ids = ctx.data.serviceIds || [];
  const pend = ctx.data.pend || {};
  const { n } = ctx;
  if (n) {
    const service = ids[n - 1] ? db_.getService(ctx.db, ctx.business.id, ids[n - 1]) : null;
    if (service) return advance(ctx, service, pend);
    return [`Lütfen listeden bir numara yazın (1-${ids.length}) ya da hizmet adını yazın.`];
  }
  const services = db_.getServices(ctx.db, ctx.business.id);
  const shown = services.filter((s) => ids.includes(s.id));
  let sm = nlu.matchServices(ctx.k, shown);
  if (!sm.service && !sm.candidates) sm = nlu.matchServices(ctx.k, services);
  if (sm.service || sm.candidates) {
    const when = extractWhen(ctx, ctx.k, { bareTime: !!sm.service });
    const merged = { ...pend, ...when };
    if (sm.service) return advance(ctx, sm.service, merged);
    return askAmbiguous(ctx, sm.candidates, merged);
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return [`Lütfen listeden bir numara yazın (1-${ids.length}) ya da hizmet adını yazın.`];
}

function onDay(ctx) {
  const { serviceId, days = [], pend = {} } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const { n } = ctx;
  if (n && days[n - 1]) return advance(ctx, service, { ...pend, day: days[n - 1] });

  const when = extractWhen(ctx, ctx.k, { bareDay: true });
  if (when.day != null) return advance(ctx, service, { ...pend, ...when });
  if (!ctx.I.faq.length && (when.h != null || when.period)) {
    ctx.save(S.DAY, { serviceId, days, pend: cleanPend({ ...pend, ...when }) });
    const label = when.h != null ? `Saat ${String(when.h).padStart(2, "0")}:${String(when.m).padStart(2, "0")}` : nlu.PERIOD_LABEL[when.period];
    return [`${label} için not aldım 👍 Hangi gün? Listeden numara ya da "yarın", "cuma" gibi yazın.`];
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return [`Lütfen listeden bir gün numarası yazın (1-${days.length}) ya da "yarın", "cuma", "25 aralık" gibi yazın.`];
}

function onTime(ctx) {
  const { serviceId, dayStart, slots = [] } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const { n } = ctx;
  // "15" gibi 8-23 arası tek sayı o saatte boş bir yere denk geliyorsa saat olarak okunur
  // (müşteriler çoğunlukla saati yazar); sonuç zaten onay özetinde gösterilir.
  if (n && n >= 8 && n <= 23) {
    const hourSlot = slots.find((ms) => fmtTime(ms) === `${String(n).padStart(2, "0")}:00`);
    if (hourSlot) return confirmSummary(ctx, service, dayStart, hourSlot);
  }
  // Liste gösterildi: tek sayı liste seçimi
  if (n && slots[n - 1]) return confirmSummary(ctx, service, dayStart, slots[n - 1]);

  if (!ctx.I.faq.length) {
    const when = extractWhen(ctx, ctx.k, { bareTime: true });
    if (when.day != null) return advance(ctx, service, when);
    if (when.h != null) return tryTime(ctx, service, dayStart, when.h, when.m);
    if (when.period) return showTimes(ctx, service, dayStart, "", when.period);
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return [`Lütfen listeden bir saat numarası yazın (1-${slots.length}) ya da saati yazın (ör. 14:30).`];
}

function onConfirm(ctx) {
  const { serviceId, dayStart, startMs } = ctx.data;
  const service = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!service) return startBooking(ctx);
  const { n, k } = ctx;
  const yn = n === 1 ? "yes" : n === 2 ? "no" : nlu.yesNo(k);
  const other = /(^| )baska/.test(k);
  if (ctx.I.cancel && yn !== "yes") return globalIntents(ctx); // "vazgeçtim", "iptal": randevu oluşturulmaz

  if (other || yn === "no") {
    // "başka saat", "hayır", "yarın olsun", "saat 11" gibi değişiklikler
    const when = extractWhen(ctx, k);
    if (when.day != null || when.h != null) return advance(ctx, service, { day: dayStart, ...when });
    return showTimes(ctx, service, dayStart);
  }
  // "tamam iptal", "ok vazgeçtim": iptal işareti varken randevu oluşturulmaz
  if (yn === "yes" && ctx.I.cancel) return ['Emin olamadım 🙂 Onaylamak için "1" ya da "evet", vazgeçmek için "vazgeç" yazın.'];
  if (yn === "yes" && n == null) {
    // "tamam saat 16 olsun", "evet ama cuma": özetten farklı gün/saat istenirse onaylanmaz, yeni özet gösterilir
    const when = extractWhen(ctx, k);
    const sp = localParts(startMs);
    const dayDiff = when.day != null && when.day !== dayStart;
    const timeDiff = when.h != null && (when.h !== sp.hour || (when.m || 0) !== sp.minute);
    if (timeDiff) return advance(ctx, service, { day: dayStart, ...when });
    if (dayDiff) return advance(ctx, service, when.h == null && !when.period ? { ...when, h: sp.hour, m: sp.minute } : when);
  }
  if (yn === "yes") return book(ctx, service, dayStart, startMs);
  if (yn === "mixed") return ['Emin olamadım 🙂 Onaylamak için "1" ya da "evet", başka saat için "2" yazın.'];
  if (/(^| )emin/.test(k)) {
    ctx.save(S.CONFIRM, ctx.data);
    return [`Evet 🙂 ${service.name}, ${fmtDate(startMs)} ${fmtTime(startMs)} saati şu an boş. Onaylamak için "1" ya da "evet", başka saat için "2" yazın.`];
  }

  if (!ctx.I.faq.length && !ctx.I.cancel) {
    const when = extractWhen(ctx, k);
    if (when.day != null || when.h != null) return advance(ctx, service, { day: dayStart, ...when });
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return ['Onaylamak için "1" ya da "evet", başka saat için "2" yazın.'];
}

function book(ctx, service, dayStart, startMs) {
  if (startMs < ctx.nowMs + ctx.business.min_lead_min * 60000) {
    return showTimes(ctx, service, dayStart, "Bu saat artık geçti. ");
  }
  const id = db_.bookAppointment(ctx.db, {
    businessId: ctx.business.id,
    serviceId: service.id,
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
function startCancel(ctx, prefix = "") {
  const list = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (!list.length) {
    ctx.save(S.MENU);
    return [prefix + 'İptal edilecek yaklaşan randevunuz yok. Randevu almak için "1" yazabilirsiniz.'];
  }
  ctx.save(S.CANCEL_PICK, { ids: list.map((a) => a.id) });
  const lines = list.map((a) => `${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)} - ${a.service_name}`);
  return [prefix + `Hangi randevuyu iptal etmek istiyorsunuz?\n\n${numbered(lines)}\n\nNumarasını yazın.`];
}

function askCancelConfirm(ctx, appt) {
  ctx.save(S.CANCEL_CONFIRM, { id: appt.id });
  return [
    `${fmtDate(appt.start_ms)} ${fmtTime(appt.start_ms)} - ${appt.service_name} randevusu iptal edilsin mi?\n\n1. Evet, iptal et\n2. Hayır`,
  ];
}

function onCancelPick(ctx) {
  const ids = ctx.data.ids || [];
  const { n, k } = ctx;
  const upcoming = () => db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs).filter((a) => ids.includes(a.id));
  if (n) {
    if (!ids[n - 1]) return [`Lütfen listeden bir numara yazın (1-${ids.length}).`];
    const appt = upcoming().find((a) => a.id === ids[n - 1]);
    if (!appt) return startCancel(ctx);
    return askCancelConfirm(ctx, appt);
  }
  const yn = nlu.yesNo(k, { cancelContext: true });
  if (yn === "no") {
    ctx.save(S.MENU);
    return ["Tamam, randevunuz duruyor. 👍"];
  }
  const list = upcoming();
  // Tek randevu varsa "evet / iptal et" onu seçer (iptal yine ayrıca onay ister)
  if (yn === "yes" && list.length === 1) return askCancelConfirm(ctx, list[0]);
  // Gün ya da hizmet adıyla seçim: "yarınki", "cuma", "boya"
  const d = nlu.parseDay(k, ctx.nowMs);
  let hits = d ? list.filter((a) => startOfLocalDay(a.start_ms) === d.dayStart) : [];
  if (!d) {
    const sm = nlu.matchServices(k, list.map((a) => ({ id: a.id, name: a.service_name })));
    if (sm.service) hits = list.filter((a) => a.id === sm.service.id);
  }
  if (hits.length === 1) return askCancelConfirm(ctx, hits[0]);
  if (!ctx.I.cancel) {
    const r = globalIntents(ctx);
    if (r) return r;
  }
  return [`Lütfen listeden iptal etmek istediğiniz randevunun numarasını yazın (1-${ids.length}).`];
}

function onCancelConfirm(ctx) {
  const { n, k } = ctx;
  const yn = n === 1 ? "yes" : n === 2 ? "no" : nlu.yesNo(k, { cancelContext: true });
  if (yn === "no") {
    ctx.save(S.MENU);
    return ["Tamam, randevunuz duruyor. 👍"];
  }
  if (yn === "mixed") {
    return ['Emin olamadım 🙂 Randevuyu iptal etmek için "1" ya da "evet", vazgeçmek için "2" ya da "hayır" yazın.'];
  }
  if (yn === "yes") {
    const ok = db_.cancelAppointment(ctx.db, ctx.business.id, ctx.phone, ctx.data.id);
    if (ok) notify.emit(ctx.db, { type: "cancelled", businessId: ctx.business.id, appointmentId: ctx.data.id, source: "bot", nowMs: ctx.nowMs });
    ctx.save(S.MENU);
    return [ok ? "❌ Randevunuz iptal edildi." : "Bu randevu bulunamadı ya da zaten iptal edilmiş."];
  }
  if (!ctx.I.cancel) {
    const r = globalIntents(ctx);
    if (r) return r;
  }
  return ['İptal için "1" ya da "evet", vazgeçmek için "2" ya da "hayır" yazın.'];
}

module.exports = { handleMessage, normalize, pickNumber, S };
