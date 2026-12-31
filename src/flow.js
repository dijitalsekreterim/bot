// Konuşma akışı: her gelen mesaja hangi cevap(lar)ın gideceğine karar verir.
// Saf mantık: WhatsApp'a bir şey göndermez, cevap metinlerini döndürür (test edilebilsin diye).
// Serbest Türkçe metin src/nlu.js ile anlaşılır; numaralı seçimler eskisi gibi çalışır.
const db_ = require("./db");
const nlu = require("./nlu");
const { freeSlotsForDay, staffCandidatesAt } = require("./slots");
const staffMod = require("./staff");
const { ctaReply } = require("./whatsapp");
const { buttonsReply, listReply, flowReply, paginate } = require("./interactive");
const flowtoken = require("./flowtoken");
const booking = require("./booking");
const occupancy = require("./occupancy");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate, fmtDateShort } = require("./time");
const notify = require("./notify");
const katilim = require("./katilim");
const sss = require("./sss");
const bekleme = require("./bekleme");
const guzellik = require("./guzellik");
const kapali = require("./kapali");

const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const FAQ_HINT = "Randevu için 'randevu' yazabilirsiniz.";

const S = {
  MENU: "menu",
  SERVICE: "choose_service",
  STAFF: "choose_staff",
  DAY: "choose_day",
  TIME: "choose_time",
  CONFIRM: "confirm",
  CANCEL_PICK: "cancel_pick",
  CANCEL_CONFIRM: "cancel_confirm",
  MINE: "my_appts",
  MINE_ACT: "my_appt_action",
  RESCHEDULE: "reschedule", // hatırlatmadaki "Ertele": yeni saat seçimi
  NOSHOW: "noshow_confirm", // gelmeme geçmişi olan müşteriden ek onay
  REGION: "choose_region", // güzellik merkezi: bölge seçmeli hizmette bölgeler
  GENDER: "choose_gender", // güzellik merkezi: kadın / erkek uzman tercihi
};
const BOOKING_STATES = new Set([S.SERVICE, S.STAFF, S.DAY, S.TIME, S.CONFIRM, S.REGION, S.GENDER]);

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

// ---- Seçenekler (WhatsApp düğme / liste)
// Her seçeneğin bir id'si vardır; gösterilen seçeneklerin id'leri sırasıyla oturuma "opts" olarak yazılır.
// Müşteri dokunursa id gelir, "2" yazarsa opts[1] kullanılır; ikisi de aynı yoldan işlenir.
// Serbest yazı ("yarın 15:00", "Ahmet usta") eskisi gibi src/nlu.js ile anlaşılır.
const MENU_BUTTONS = [
  { id: "m:book", title: "Randevu al" },
  { id: "m:mine", title: "Randevularım" },
  { id: "m:cancel", title: "İptal", text: "Randevu iptal" },
];
const BACK_BUTTONS = [
  { id: "go:book", title: "Randevu al" },
  { id: "go:menu", title: "Menü" },
];
// Her durumda geçerli seçimler (eski bir mesajdaki düğmeye basılsa da çalışır)
const GLOBAL_IDS = new Set(["m:book", "m:mine", "m:cancel", "go:book", "go:menu", "go:again"]);
const MENU_HINT = 'Numarayı yazmanız yeterli. İstediğiniz an "menü" yazarak başa dönebilirsiniz.';

// Saat seçiminde zaman dilimleri (düğmeler)
const BANDS = {
  sabah: { label: "Sabah", from: 0, to: 12 },
  ogle: { label: "Öğle", from: 12, to: 17 },
  aksam: { label: "Akşam", from: 17, to: 24 },
};
const inBand = (ms, b) => {
  const h = localParts(ms).hour;
  return h >= BANDS[b].from && h < BANDS[b].to;
};

// "svc:12" -> 12 ; eşleşmezse null
function idNum(pick, prefix) {
  if (typeof pick !== "string" || !pick.startsWith(prefix)) return null;
  const v = Number(pick.slice(prefix.length));
  return Number.isSafeInteger(v) ? v : null;
}

// Cevabı gönderir ve gösterilen seçenekleri oturuma yazar
function show(ctx, state, data, reply) {
  ctx.save(state, { ...data, opts: reply.options });
  return [reply];
}

function menuReply(ctx, prefix = "", { greet = true } = {}) {
  const body = prefix + (greet ? `Merhaba! 👋 ${ctx.business.name} randevu asistanıyım. Size nasıl yardımcı olabilirim?` : "Başka bir konuda yardımcı olabilir miyim?");
  // Daha önce gelmiş müşteriye selamlamada "Aynısını tekrar al" (son hizmet ve personel, en yakın boş saat)
  const last = greet ? lastVisit(ctx) : null;
  const btns = last ? [{ id: "go:again", title: "🔁 Aynısını tekrar al", text: `Aynısını tekrar al (${last.service_name})` }, MENU_BUTTONS[0], MENU_BUTTONS[1]] : MENU_BUTTONS;
  return show(ctx, S.MENU, {}, buttonsReply(body, btns, { hint: MENU_HINT }));
}

// Müşterinin bu işletmedeki son ziyareti (gelmedi işaretli olanlar sayılmaz; hizmet hâlâ aktif olmalı)
function lastVisit(ctx) {
  return ctx.db
    .prepare(
      `SELECT a.*, s.name AS service_name FROM appointments a JOIN services s ON s.id = a.service_id AND s.active = 1
       WHERE a.business_id = ? AND a.customer_phone = ? AND a.status = 'confirmed' AND a.start_ms <= ? AND COALESCE(a.attendance, '') <> 'gelmedi'
       ORDER BY a.start_ms DESC LIMIT 1`
    )
    .get(ctx.business.id, ctx.phone, ctx.nowMs) || null;
}

// Aynısını tekrar al: aynı hizmet ve (hâlâ yapıyorsa) aynı personelle en yakın boş saat, tek onayla
function bookAgain(ctx) {
  const last = lastVisit(ctx);
  if (!last) return startBooking(ctx);
  const limit = overLimit(ctx);
  if (limit) return limit;
  ctx.rg = null;
  const service = apptService(ctx, last);
  if (!service) return startBooking(ctx);
  if (guzellik.isRegionService(ctx.business, service) && !service.regionPlan) return advance(ctx, service, {});
  const sameStaff = last.staff_id != null && staffMod.capableStaff(ctx.db, ctx.business.id, service.id).some((x) => x.id === last.staff_id) ? last.staff_id : null;
  ctx.st = sameStaff != null ? { staffId: sameStaff } : {};
  const first = startOfLocalDay(ctx.nowMs);
  for (let i = 0; i <= ctx.business.booking_days; i++) {
    const day = first + i * DAY_MS;
    const [slot] = freeSlotsForDay(ctx.db, ctx.business, service, day, ctx.nowMs, sameStaff);
    if (slot != null) return confirmSummary(ctx, service, day, slot, "🔁 Son randevunuzla aynı, en yakın boş saat.\n\n");
  }
  return showDays(ctx, service, "Yakın günlerde aynı randevu için boş saat bulamadım. ");
}

// Bu sürümden önce kaydedilmiş oturumlarda "opts" yok: numaralar eski listelerden çıkarılır
function legacyOpts(state, d) {
  switch (state) {
    case S.SERVICE: return (d.serviceIds || []).map((id) => `svc:${id}`);
    case S.STAFF: return [...(d.staffIds || []).map((id) => `stf:${id}`), "stf:any"];
    case S.DAY: return (d.days || []).map((ms) => `day:${ms}`);
    case S.TIME: return (d.slots || []).map((ms) => `t:${ms}`);
    case S.CONFIRM: return d.startMs ? [`cf:yes:${d.startMs}`, "cf:other"] : [];
    case S.CANCEL_PICK: return (d.ids || []).map((id) => `cx:${id}`);
    case S.CANCEL_CONFIRM: return d.id ? [`cc:yes:${d.id}`, "cc:no"] : [];
    default: return [];
  }
}

const THUMBS = /^[\s\u{1F44D}\u{1F44C}\u{2705}\u{1F64F}\u{2764}\u{FE0F}\u{1F3FB}-\u{1F3FF}]+$/u;

function globalPick(ctx) {
  switch (ctx.pick) {
    case "m:book":
    case "go:book": return startBooking(ctx);
    case "m:mine": return listMine(ctx);
    case "m:cancel": return startCancel(ctx);
    case "go:menu": return menuReply(ctx);
    case "go:again": return bookAgain(ctx);
    default: return null;
  }
}

function handleMessage(db, args) {
  try {
    return handle(db, args);
  } catch (e) {
    console.error(new Date().toISOString(), "Akış hatası:", e.stack || e.message);
    return ['Üzgünüm, bir sorun oluştu. Lütfen tekrar deneyin ya da "menü" yazın.'];
  }
}

// replyId: müşteri bir düğmeye / liste satırına dokunduysa o seçeneğin id'si (başlığa güvenilmez)
function handle(db, { business, phone, name, text, replyId = null, nowMs, aiAllowed = false }) {
  const tapped = replyId != null && String(replyId) !== "";
  const msg = nlu.analyze(tapped ? "" : text);
  let session = db_.getSession(db, business.id, phone);
  const expired = !session || nowMs - session.updatedMs > SESSION_TIMEOUT_MS;
  if (expired) session = { state: S.MENU, data: {} };

  const save = (state, data = {}) => db_.saveSession(db, business.id, phone, state, data, nowMs);
  const data = session.data || {};
  const ctx = { db, business, phone, name, nowMs, save, data, state: session.state, msg, k: msg.key, n: msg.number, I: msg.intents, st: stOf(data), pick: null };
  ctx.opts = Array.isArray(data.opts) ? data.opts : legacyOpts(session.state, data);
  ctx.aiAllowed = !!aiAllowed && !tapped;
  // Bölge seçmeli hizmette seçilen bölgeler (rg) randevu adımları boyunca oturumda taşınır
  ctx.rg = Array.isArray(data.rg) ? data.rg.filter(Number.isSafeInteger).slice(0, 30) : null;
  ctx.save = (state, d = {}) => save(state, ctx.rg && (BOOKING_STATES.has(state) || state === S.NOSHOW) ? { ...d, rg: ctx.rg } : d);

  // Seçim: dokunulan id ya da yazılan numaranın karşılığı
  if (tapped) {
    const id = String(replyId);
    // Hatırlatmadaki Geliyorum / Ertele / İptal (etkileşimli mesaj ya da şablon düğmesi): oturumdan bağımsız
    if (/^rm:(ok|er|ip):\d{1,12}$/.test(id)) return reminderPick(ctx, id);
    if (/^wl:\d{1,12}:\d{10,15}$/.test(id)) return waitlistJoin(ctx, id);
    if (/^wo:(\d{1,12}:\d{10,15}|no:\d{1,12})$/.test(id)) return waitlistOffer(ctx, id);
    if (ctx.opts.includes(id) || GLOBAL_IDS.has(id)) ctx.pick = id;
    else if (expired) return menuReply(ctx, "Bu seçimin süresi doldu, baştan başlayalım.\n\n", { greet: false });
    else return ['Bu seçim artık geçerli değil 🙂 Son mesajdaki seçeneklerden seçebilir ya da "menü" yazabilirsiniz.'];
  } else if (ctx.n != null && ctx.opts[ctx.n - 1]) {
    ctx.pick = ctx.opts[ctx.n - 1];
  }
  // Yalnızca 👍 / 👌 / ✅: onay beklenirken "evet" demektir
  if (!tapped && !ctx.k && THUMBS.test(ctx.msg.text)) {
    if (ctx.state === S.CONFIRM || (ctx.state === S.RESCHEDULE && data.single)) ctx.pick = ctx.opts[0];
    else if (ctx.state === S.MENU) return ["😊 Başka bir konuda yardımcı olabilirsem yazmanız yeterli."];
  }
  const g = globalPick(ctx);
  if (g) return g;

  // Her yerden geçerli komutlar
  if (ctx.I.menuExact) return menuReply(ctx);
  if (ctx.I.vazgecExact) {
    if (session.state === S.CANCEL_CONFIRM || session.state === S.CANCEL_PICK || session.state === S.MINE_ACT) {
      save(S.MENU);
      return ["Tamam, randevunuz duruyor. 👍"];
    }
    return menuReply(ctx, "Tamam, işlemi bıraktım.\n\n", { greet: false });
  }

  switch (session.state) {
    case S.SERVICE: return onService(ctx);
    case S.STAFF: return onStaff(ctx);
    case S.DAY: return onDay(ctx);
    case S.TIME: return onTime(ctx);
    case S.CONFIRM: return onConfirm(ctx);
    case S.CANCEL_PICK: return onCancelPick(ctx);
    case S.CANCEL_CONFIRM: return onCancelConfirm(ctx);
    case S.MINE: return onMine(ctx);
    case S.MINE_ACT: return onMineAct(ctx);
    case S.RESCHEDULE: return onReschedule(ctx);
    case S.NOSHOW: return onNoShow(ctx);
    case S.REGION: return onRegion(ctx);
    case S.GENDER: return onGender(ctx);
    default: return onMenu(ctx);
  }
}

// ---- Her durumda anlaşılan niyetler. Hiçbiri yoksa null (çağıran kendi sorusunu tekrarlar).
function globalIntents(ctx, { allowBookingCues = false } = {}) {
  const { I } = ctx;
  const special = noteToOwner(ctx);
  if (special) return special;
  const smart = smartAnswer(ctx);
  // "İptal ücreti var mı?" gibi kural sorusu mevcut randevunun iptali değildir
  if (I.cancel && !I.existing && sss.isPolicyQuestion(ctx.k)) return aiDivert(ctx) || (smart.answers.length ? smartReply(ctx, smart.answers) : unanswered(ctx));
  if (/(^| )iptal (etme(yin|yiniz)?|edilmesin|olmasin)( |$)/.test(ctx.k)) {
    ctx.save(S.MENU);
    return ["Tamam, bir şey iptal etmedim; varsa randevunuz duruyor. 👍"];
  }
  if (wantsReschedule(ctx)) return startReschedule(ctx);
  if (I.cancel) {
    // Randevu alırken "iptal/vazgeç": işlemi bırak. "Randevumu iptal..." ya da menüden: mevcut randevu iptali.
    if (BOOKING_STATES.has(ctx.state) && !I.existing && !I.reschedule) {
      return menuReply(ctx, "Tamam, randevu alma işlemini bıraktım.\n\n", { greet: false });
    }
    return startCancel(ctx);
  }
  if (I.mine) return listMine(ctx);
  if (guzellik.enabled(ctx.business) && !I.book) {
    if (guzellik.isSessionsQuestion(ctx.k)) return smartReply(ctx, [guzellik.sessionsAnswer(ctx.db, ctx.business, ctx.phone)]);
    if (guzellik.isHealthText(ctx.k)) return smartReply(ctx, [guzellik.HEALTH_REPLY]); // sağlık bilgisi sorulmaz, saklanmaz
    if (guzellik.womenOnly(ctx.business) && /(^| )erkek/.test(ctx.k)) return smartReply(ctx, [guzellik.WOMEN_ONLY_TEXT]);
  }
  // İşletmenin kendi bilgilerinden cevap (akıllı cevaplar); randevu isteği varsa randevu önceliklidir
  if (!I.book && (smart.answers.length || smart.missing.length)) {
    const d = aiDivert(ctx);
    if (d) return d;
    const rest = I.faq.filter((kind) => !smart.covers.has(kind));
    if (smart.answers.length) return rest.length ? faq(ctx, smart.answers) : smartReply(ctx, smart.answers);
    return rest.length ? faq(ctx) : unanswered(ctx);
  }
  if (I.faq.length && !I.book) return aiDivert(ctx) || faq(ctx);
  if (I.book) return bookFromText(ctx);
  if (allowBookingCues) {
    const r = bookFromText(ctx, { onlyIfCue: true });
    if (r) return r;
  }
  if (I.menu) return menuReply(ctx);
  if (I.greet) return menuReply(ctx, I.howareyou ? "İyiyim, teşekkürler 😊 " : "");
  if (I.thanks) {
    return ["Rica ederim 😊 Başka bir konuda yardımcı olabilirsem yazmanız yeterli."];
  }
  return null;
}

// İşletmenin bilmesi gereken mesajlar: gecikme, yetkiliyle görüşme / geri arama / şikâyet, KVKK ve mesaj istememe.
// Panelde "Cevaplanamayan sorular"a yazılır, mümkünse sahibe WhatsApp'tan bildirilir. Hiçbiri değilse null.
const LATE = /(^| )(gecik(?!ir|se)|gec kal(?!ir)|gec gel(ecegim|icem|ecem|iyorum))/;
const HUMAN = /(^| )(yetkili(?! servis)|gercek (kisi|insan)|insanla|insana|temsilci|musteri hizmet|isletme sahib|canli destek|sikayet|(beni|bizi) ara(?!ma))/;
const PRIVACY = /(^| )(kvkk|kisisel veri|(veri|bilgi|numara)\w* (sil|kaldir)|mesaj (atma|gonderme|yazma)(yin|yiniz)?( |$)|mesaj istemiyorum|rahatsiz etme)/;
function noteToOwner(ctx) {
  const { k } = ctx;
  const next = LATE.test(k) ? upcomingOf(ctx)[0] : /(^| )yoldayim/.test(k) ? upcomingOf(ctx).find((a) => a.start_ms - ctx.nowMs < DAY_MS) : null;
  if (/(^| )yoldayim/.test(k) && !LATE.test(k)) return next ? smartReply(ctx, [`Süper, sizi bekliyoruz 😊\n\n${apptLine(next)}`], " ") : null;
  const phone = String(ctx.business.phone_display || "").trim();
  const call = phone ? ` Acilse ${phone} numarasından arayabilirsiniz.` : "";
  let label, reply;
  if (PRIVACY.test(k) || /^(dur|stop)$/.test(k)) {
    label = "KVKK / mesaj talebi";
    reply = `Anladım, talebinizi işletmeye iletiyorum 🙏${call}`;
  } else if (LATE.test(k)) {
    label = next ? `Gecikme (${apptLine(next)})` : "Gecikme";
    reply = `${next ? "Haber verdiğiniz için teşekkürler, notunuzu" : "Yaklaşan randevunuzu bulamadım ama notunuzu"} işletmeye iletiyorum 🙏${call}`;
  } else if (HUMAN.test(k)) {
    label = "Görüşme isteği";
    reply = `Tabii, isteğinizi işletmeye iletiyorum 🙏${call}`;
  } else return null;
  // KVKK: sağlık bilgisi içeren metin kaydedilmez, yalnızca konu iletilir
  const health = guzellik.enabled(ctx.business) && guzellik.isHealthText(k);
  const qid = sss.recordQuestion(ctx.db, ctx.business.id, health ? label : `${label}: ${ctx.msg.text}`, ctx.nowMs);
  const contactPhone = db_.getCustomerPhone(ctx.db, ctx.business.id, ctx.phone) || (/^\d{10,15}$/.test(ctx.phone) ? ctx.phone : null);
  if (qid) notify.emitQuestion(ctx.db, { businessId: ctx.business.id, questionId: qid, customerKey: ctx.phone, contactPhone, note: true, nowMs: ctx.nowMs });
  return smartReply(ctx, [reply]);
}

function smartAnswer(ctx) {
  if (!ctx.k) return { answers: [], covers: new Set(), missing: [] };
  return sss.answer(ctx.k, {
    business: ctx.business,
    services: db_.getServices(ctx.db, ctx.business.id),
    staff: staffMod.listStaff(ctx.db, ctx.business.id, { activeOnly: true }),
    extra: sss.getExtra(ctx.db, ctx.business.id),
    nowMs: ctx.nowMs,
  });
}

// Yapay zekâ açıksa ve müşteri menüdeyken bilgi soruyorsa: oturuma dokunmadan { ai: true } işareti döner.
// Adres ve yorum soruları (harita / yorum düğmesi) ile randevu adımları kural tabanlı kalır.
function aiDivert(ctx) {
  if (!ctx.aiAllowed || (ctx.state && ctx.state !== S.MENU)) return null;
  if (!ctx.msg.text.trim() || ctx.I.faq.some((k) => k === "address" || k === "review")) return null;
  return [{ ai: true }];
}

// Yapay zekânın cevabı: menüdeki gibi "📅 Randevu al" ve "Menü" düğmeleriyle
const AI_BUTTONS = [{ id: "go:book", title: "📅 Randevu al", text: "Randevu al" }, { id: "go:menu", title: "Menü" }];
function aiAnswerReply(db, { business, phone, nowMs }, text) {
  const ctx = { db, business, phone, nowMs, save: (state, data = {}) => db_.saveSession(db, business.id, phone, state, data, nowMs) };
  return show(ctx, S.MENU, {}, buttonsReply(`${text}\n\n${FAQ_HINT}`, AI_BUTTONS));
}

// Akıllı cevap: menüdeyse "Randevu al / Menü" düğmeleriyle; randevu alırken kaldığı yer korunur
function smartReply(ctx, texts, hintOverride = null) {
  const inMenu = ctx.state === S.MENU || !ctx.state;
  const hint = hintOverride || (inMenu ? FAQ_HINT : "Kaldığımız yerden devam etmek için seçiminizi yazabilirsiniz.");
  const body = `${texts.join("\n\n")}\n\n${hint}`.trim();
  if (inMenu) return show(ctx, S.MENU, {}, buttonsReply(body, BACK_BUTTONS));
  ctx.save(ctx.state, ctx.data);
  return [body];
}

// Bilgisi olmayan soru: uydurmaz; soru işletmenin panelindeki listeye yazılır, mümkünse sahibe haber verilir
function unanswered(ctx) {
  // KVKK: sağlık bilgisi içeren mesaj soru listesine yazılmaz (güzellik merkezi)
  if (guzellik.enabled(ctx.business) && guzellik.isHealthText(ctx.k)) return smartReply(ctx, [guzellik.HEALTH_REPLY]);
  const qid = sss.recordQuestion(ctx.db, ctx.business.id, ctx.msg.text, ctx.nowMs);
  if (qid) notify.emitQuestion(ctx.db, { businessId: ctx.business.id, questionId: qid, customerKey: ctx.phone, nowMs: ctx.nowMs });
  return smartReply(ctx, ["Bu konuda bilgim yok, işletmeye iletiyorum 🙏"]);
}

function faq(ctx, extraTexts = []) {
  const services = db_.getServices(ctx.db, ctx.business.id);
  const hint = ctx.state === S.MENU || !ctx.state ? FAQ_HINT : "Kaldığımız yerden devam etmek için seçiminizi yazabilirsiniz.";
  if (ctx.state === S.MENU) ctx.save(S.MENU);
  else ctx.save(ctx.state, ctx.data); // akış bozulmasın, süre yenilensin
  // Harita ve Google yorum bağlantıları uzun adres yerine düğmeyle gönderilir
  // ("🗺️ Yol tarifi al", "⭐ Yorum yaz"). WhatsApp bir mesajda tek düğmeye izin verir.
  const mapsUrl = nlu.mapsUrlOf(ctx.business);
  const reviewUrl = nlu.reviewUrlOf(ctx.business);
  const ctas = [];
  const texts = [...extraTexts];
  const tarif = sss.getExtra(ctx.db, ctx.business.id).tarif;
  for (const kind of ctx.I.faq) {
    if (kind === "address" && mapsUrl) ctas.push({ body: nlu.addressBody(ctx.business) + (tarif ? `\n🧭 ${tarif}` : ""), button: nlu.MAPS_BUTTON, url: mapsUrl });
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
  const body = `${texts.join("\n\n")}\n\n${hint}`;
  // Menüdeyken cevabın altında "Randevu al" / "Menü" düğmeleri; randevu alırken akış bozulmasın diye düz metin
  if (ctx.state === S.MENU) return show(ctx, S.MENU, {}, buttonsReply(body, BACK_BUTTONS));
  return [body];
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

// Anlaşılamayan mesaj: soruysa işletmeye iletilir; değilse ilkinde menü, art arda gelirse kısa ipucu
function unknown(ctx) {
  if (sss.isQuestion(ctx.msg.text)) return aiDivert(ctx) || unanswered(ctx);
  const count = (ctx.state === S.MENU && ctx.data.unk) || 0;
  const body =
    count >= 1
      ? `Anlayamadım 🙂 "randevu", "iptal", "fiyat", "adres" ya da "menü" yazabilirsiniz.`
      : `Bunu tam anlayamadım 🙂\n\nRandevu alabilir, randevularınızı görebilir ya da fiyat, adres, çalışma saatlerini sorabilirsiniz.`;
  return show(ctx, S.MENU, { unk: count + 1 }, buttonsReply(body, BACK_BUTTONS));
}

// ---- Personel (usta)
// ctx.st: { staffId } belirli personel, { staffAny: true } boş olan herhangi biri, { } personelsiz işletme.
// Oturum verisine (data) bu alanlarla yazılır; her adımda taşınır.
// Seçtirme kapalıyken müşteri bir ad yazarsa: { staffAny: true, staffPrefer: id } (o saatte boşsa ona verilir).
function stOf(o) {
  if (!o) return {};
  if (Number.isInteger(o.staffId)) return o.gf === true ? { staffId: o.staffId, gf: true } : { staffId: o.staffId }; // gf: uzman cinsiyetine göre seçildi
  if (o.staffAny === true) return Number.isInteger(o.staffPrefer) ? { staffAny: true, staffPrefer: o.staffPrefer } : { staffAny: true };
  if (Number.isInteger(o.staffPrefer)) return { staffPrefer: o.staffPrefer };
  return {};
}
const staffIdOf = (ctx) => (ctx.st && ctx.st.staffId != null ? ctx.st.staffId : null);

// İşletmenin personel durumu (istek başına bir kez okunur)
function staffInfo(ctx) {
  if (!ctx._staff) {
    const list = staffMod.listStaff(ctx.db, ctx.business.id, { activeOnly: true });
    const ask = list.length >= 2 && staffMod.getSettings(ctx.db, ctx.business.id).askCustomer;
    ctx._staff = { mode: list.length > 0, ask, list };
  }
  return ctx._staff;
}

// Mesajda personel adı / "farketmez" geçiyor mu. Dönüş: { pend, k (adı çıkarılmış metin), hit, candidates }
// Müşteriye personel seçtirilmiyorsa yazılan ad tercih olarak tutulur: o saatte boşsa ona, değilse boş olan birine verilir.
function parseStaff(ctx, k, { inQuestion = false } = {}) {
  const info = staffInfo(ctx);
  if (!info.mode) return { pend: {}, k, hit: false };
  const m = nlu.matchStaff(k, info.list);
  const rest = nlu.withoutTokens(k, m.tokens || []);
  if (!info.ask) return m.staff ? { pend: { staffPrefer: m.staff.id }, k: rest, hit: true, prefer: true } : { pend: {}, k, hit: false };
  if (m.staff) return { pend: { staffId: m.staff.id }, k: rest, hit: true };
  if (m.candidates) return { pend: {}, k, hit: true, candidates: m.candidates };
  if (nlu.staffAny(k, { strict: !inQuestion })) return { pend: { staffAny: true }, k, hit: true };
  return { pend: {}, k, hit: false };
}

const staffName = (ctx, id) => {
  const s = id != null ? staffMod.getStaff(ctx.db, ctx.business.id, id) : null;
  return s ? s.name : null;
};

// Hizmet belli olunca personeli netleştirir. Soru gerekiyorsa { reply } döner.
function resolveStaff(ctx, service, pend, prefix) {
  const info = staffInfo(ctx);
  if (!info.mode) {
    ctx.st = {};
    return { prefix };
  }
  const capable = staffMod.capableStaff(ctx.db, ctx.business.id, service.id);
  if (!capable.length) {
    ctx.save(S.MENU);
    return { reply: [prefix + `Şu an ${service.name} için online randevu verilemiyor, lütfen işletmeyi arayın.`] };
  }
  let st = pend.staffId != null || pend.staffAny || pend.staffPrefer != null ? stOf(pend) : ctx.st;
  if (!info.ask && st.gf && st.staffId != null && capable.some((x) => x.id === st.staffId)) {
    ctx.st = st; // uzman cinsiyetine göre seçilen kişi (seçtirme kapalı olsa da korunur)
    return { prefix };
  }
  if (!info.ask) {
    // Seçtirme kapalı: soru yok, otomatik atama; müşterinin yazdığı ad varsa tercih edilir
    const prefer = st.staffPrefer != null ? st.staffPrefer : null;
    if (prefer != null && !capable.some((x) => x.id === prefer)) {
      prefix += `${staffName(ctx, prefer) || "Seçtiğiniz kişi"} ${service.name} hizmetini vermiyor. `;
      st = { staffAny: true };
    } else st = prefer != null ? { staffAny: true, staffPrefer: prefer } : { staffAny: true };
    if (capable.length === 1) st = { staffId: capable[0].id };
    ctx.st = st;
    return { prefix };
  }
  if (st.staffId != null && !capable.some((x) => x.id === st.staffId)) {
    const nm = staffName(ctx, st.staffId);
    prefix += `${nm || "Seçtiğiniz kişi"} ${service.name} hizmetini vermiyor. `;
    st = {};
  }
  if (st.staffId == null && !st.staffAny) {
    if (capable.length === 1) st = { staffId: capable[0].id };
    else if (info.ask) return { reply: askStaff(ctx, service, capable, pend, prefix) };
    else st = { staffAny: true };
  }
  ctx.st = st;
  return { prefix };
}

function rawPend(p = {}) {
  const o = {};
  if (p.day != null) o.day = p.day;
  if (p.h != null) { o.h = p.h; o.m = p.m || 0; }
  if (p.period) o.period = p.period;
  if (p.gf === true) o.gf = true;
  if (p.asap) o.asap = true;
  return o;
}

// 2 kişi: düğmeler [Ad1, Ad2, Farketmez]; 3 ve üzeri: liste (son satır "Farketmez")
function askStaff(ctx, service, list, pend, prefix = "") {
  const data = { serviceId: service.id, staffIds: list.map((x) => x.id), pend: rawPend(pend) };
  const q = prefix + staffMod.questionFor(ctx.db, ctx.business);
  const hint = "Numarasını ya da adını yazabilirsiniz.";
  const any = { id: "stf:any", title: "Farketmez", text: "Farketmez" };
  if (list.length <= 2) {
    const btns = list.map((x) => ({ id: `stf:${x.id}`, title: x.name, text: staffMod.label(x) }));
    return show(ctx, S.STAFF, data, buttonsReply(q, [...btns, any], { hint }));
  }
  const shown = list.slice(0, 9); // liste en fazla 10 satır; fazlası adıyla yazılabilir
  const rows = shown.map((x) => ({ id: `stf:${x.id}`, title: x.name, description: x.description || "", text: staffMod.label(x) }));
  rows.push({ ...any, description: "Uygun olan herhangi biri" });
  const body = list.length > shown.length ? `${q}\n\nListede olmayan birini adıyla yazabilirsiniz.` : q;
  return show(ctx, S.STAFF, data, listReply(body, "Personel seç", rows, { hint }));
}

function onStaff(ctx) {
  const { serviceId, staffIds = [], pend = {} } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  const { n } = ctx;
  const again = () => [`Lütfen listeden bir numara yazın (1-${ctx.opts.length || staffIds.length + 1}) ya da adını yazın.`];
  if (ctx.pick === "stf:any") return advance(ctx, service, { ...pend, staffAny: true });
  const sid = idNum(ctx.pick, "stf:");
  if (sid != null && staffIds.includes(sid)) return advance(ctx, service, { ...pend, staffId: sid });
  if (n) return again();
  const ps = parseStaff(ctx, ctx.k, { inQuestion: true });
  if (ps.hit) {
    const when = extractWhen(ctx, ps.k);
    if (ps.candidates) {
      const list = ps.candidates.filter((x) => staffIds.includes(x.id));
      if (list.length >= 2) return askStaff(ctx, service, list, { ...pend, ...when }, "Hangisini kastettiniz? ");
      if (list.length === 1) return advance(ctx, service, { ...pend, ...when, staffId: list[0].id });
    } else {
      return advance(ctx, service, { ...pend, ...when, ...ps.pend });
    }
  }
  if (!ctx.I.faq.length) {
    const when = extractWhen(ctx, ctx.k);
    if (when.day != null || when.h != null || when.period) {
      ctx.save(S.STAFF, { serviceId, staffIds, pend: rawPend({ ...pend, ...when }) });
      return [`Not aldım 👍 ${staffMod.questionFor(ctx.db, ctx.business)} Numarasını ya da adını yazın.`];
    }
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return again();
}

// Mesajda farklı bir personel istendiyse (ör. onay adımında "Mehmet olsun") yeni seçimle devam eder
function staffSwitch(ctx, service, base) {
  const ps = parseStaff(ctx, ctx.k);
  if (!ps.hit || ps.candidates) return null;
  const cur = ctx.st || {};
  if (ps.pend.staffId != null && ps.pend.staffId === cur.staffId) return null;
  if (ps.pend.staffPrefer != null && ps.pend.staffPrefer === cur.staffPrefer) return null;
  if (ps.pend.staffAny && cur.staffAny) return null;
  const when = extractWhen(ctx, ps.k);
  return advance(ctx, service, { ...base, ...when, ...ps.pend });
}

// O saatte çalışan ve boş olan uygun personel (tercih edilen önce)
function bookableCandidates(ctx, service, startMs) {
  const pl = occupancy.plan(startMs, service, occupancy.bufferOf(ctx.business));
  return staffCandidatesAt(ctx.db, ctx.business, service, startMs, ctx.st.staffPrefer).filter((id) =>
    occupancy.fits(pl.intervals, db_.getAppointmentsBetween(ctx.db, ctx.business.id, startMs, pl.blockEndMs, id), 1)
  );
}

// O günkü çalışma aralıkları: personelsiz işletmede işletme saatleri; personelde seçilenin (ya da uygun herkesin) saatleri
function rangesFor(ctx, service, dayStart) {
  const info = staffInfo(ctx);
  if (!info.mode) return kapali.ranges(ctx.business, dayStart);
  const id = staffIdOf(ctx);
  const list = staffMod.capableStaff(ctx.db, ctx.business.id, service.id).filter((x) => id == null || x.id === id);
  return list.flatMap((x) => staffMod.staffRangesForDay(x, ctx.business, dayStart));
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

const trimName = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
const cleanName = (v) => Array.from(trimName(v)).slice(0, 80).join("") || null;

const serviceLine = (s) => `${s.name} (${s.duration_min} dk${s.price_text ? ", " + s.price_text : ""})`;

// Hizmet listesi: satır başlığı hizmet adı, açıklama "30 dk · 300 TL". 10'dan fazlaysa 9 + "Diğer hizmetler".
// pool: sayfalanan hizmetlerin id'leri (tüm hizmetler ya da "Hangisini kastettiniz?" adayları)
function showServices(ctx, services, pend = {}, page = 0, { body = "Hangi hizmet için randevu almak istersiniz?", hint = "" } = {}) {
  let pg = paginate(services, page);
  if (!pg.items.length) {
    page = 0;
    pg = paginate(services, 0);
  }
  const rows = pg.items.map((s) => ({
    id: `svc:${s.id}`,
    title: s.name,
    description: `${s.duration_min} dk${s.price_text ? " · " + s.price_text : ""}`,
    text: serviceLine(s),
  }));
  if (pg.more) rows.push({ id: "svc:more", title: "Diğer hizmetler", description: "Sonraki sayfa", text: "Diğer hizmetler" });
  const data = { serviceIds: pg.items.map((s) => s.id), pool: services.map((s) => s.id), page, pend, body, hint };
  return show(ctx, S.SERVICE, data, listReply(body, "Hizmet seç", rows, { hint }));
}

// İşletmenin WhatsApp formu (Flow) kuruluysa formu açan mesaj; yedek olarak düğmeli/listeli akış (fallback).
// Flow yoksa, anahtar hazır değilse null. Oturum yedeğin durumunda kalır: müşteri yazarak da devam edebilir.
const FLOW_STATUSES = new Set(["draft", "published"]);
const flowReady = (b) => !!b.flow_id && FLOW_STATUSES.has(b.flow_status) && flowtoken.ready();
function flowOffer(ctx, fallback) {
  const b = ctx.business;
  if (!flowReady(b)) return null;
  try {
    return flowReply({
      body: `${b.name} randevu formunu açmak için aşağıdaki düğmeye dokunun.\n\nİsterseniz buraya yazarak da devam edebilirsiniz (ör. "yarın 15:00").`,
      button: "📅 Randevu al",
      flowId: b.flow_id,
      token: flowtoken.makeToken(b.id, ctx.phone, ctx.nowMs),
      draft: b.flow_status === "draft",
      fallback,
    });
  } catch {
    return null;
  }
}

function startBooking(ctx, pend = {}) {
  ctx.rg = null; // yeni randevu: önceki bölge seçimi taşınmaz
  const limit = overLimit(ctx);
  if (limit) return limit;
  const services = db_.getServices(ctx.db, ctx.business.id);
  if (!services.length) {
    ctx.save(S.MENU);
    return ["Şu an online randevu alınamıyor, lütfen işletmeyi arayın."];
  }
  // Müşterinin yazdığı gün / saat anlaşıldıysa söylenir; o gün kapalıysa hizmet sormadan önce belirtilir
  let lead = "";
  if (pend.day != null && !kapali.ranges(ctx.business, pend.day).length) {
    lead = `${kapali.closedText(ctx.business, pend.day)} Başka bir gün seçebiliriz.\n\n`;
    pend = { ...pend, day: null };
  } else if (pend.day != null) lead = `${fmtDate(pend.day)}${pend.h != null ? ` ${hhmmOf(pend)}` : ""} için not aldım 👍\n\n`;
  const women = guzellik.womenOnly(ctx.business) ? `${guzellik.WOMEN_ONLY_TEXT}\n\n` : "";
  const normal = showServices(ctx, services, pend, 0, { body: `${women}${lead}Hangi hizmet için randevu almak istersiniz?` });
  const hasPend = lead || pend.asap || pend.day != null || pend.h != null || pend.period || pend.staffId != null || pend.staffAny || pend.staffPrefer != null;
  const offer = hasPend ? null : flowOffer(ctx, normal[0]);
  return offer ? [offer] : normal;
}

const hhmmOf = (p) => `${String(p.h).padStart(2, "0")}:${String(p.m || 0).padStart(2, "0")}`;

// Bugün hâlâ randevu verilebilir mi (çalışma saati açısından)
function todayOpen(ctx) {
  const p = localParts(ctx.nowMs);
  const ranges = kapali.ranges(ctx.business, startOfLocalDay(ctx.nowMs));
  const earliest = ctx.nowMs + ctx.business.min_lead_min * 60000;
  return ranges.some(([, close]) => localToMs(p.year, p.month, p.day, close) > earliest);
}

// Mesajdan gün ve saat çıkarır: { day, h, m, period }
function extractWhen(ctx, k, { bareDay = false, bareTime = false } = {}) {
  const pend = {};
  const rel = relativeTime(k, ctx.nowMs);
  if (rel != null) {
    const p = localParts(rel);
    return { day: startOfLocalDay(rel), h: p.hour, m: p.minute };
  }
  const d = nlu.parseDay(k, ctx.nowMs, { bareNumber: bareDay, isBookable: () => todayOpen(ctx) });
  if (d) pend.day = d.dayStart;
  const t = nlu.parseTime(d ? d.rest : k, { bareNumber: bareTime || !!d });
  if (t && t.h != null) { pend.h = t.h; pend.m = t.m; }
  else if (t && t.period) pend.period = t.period;
  if (pend.day == null && pend.h == null && ASAP.test(k)) pend.asap = true;
  return pend;
}

// "En erken ne zaman", "en yakın boş saat": ilk boş saat
const ASAP = /(^| )(en (erken|yakin)|ilk) (ne zaman|saat|randevu|bos|musait|gun|zaman|uygun)(?!.*(acil|acik|kapan))/;

// "2 saat sonra", "yarım saate", "45 dk sonra" -> bir sonraki yarım saate yuvarlanmış an (ms); yoksa null
const REL_NUM = { yarim: 0.5, bir: 1, iki: 2, uc: 3 };
function relativeTime(k, nowMs) {
  let min = null;
  let m = /(?:^| )(yarim|bir|iki|uc|\d) (?:saate|saat sonra\w*)(?= |$)/.exec(k);
  if (m) min = (REL_NUM[m[1]] ?? Number(m[1])) * 60;
  else if ((m = /(?:^| )(\d{1,2}) (?:dk|dakika) sonra\w*(?= |$)/.exec(k)) || (m = /(?:^| )(\d{1,2}) dakikaya(?= |$)/.exec(k))) min = Number(m[1]);
  if (!min) return null;
  const step = 30 * 60000;
  return Math.ceil((nowMs + min * 60000) / step) * step;
}

// "saç kesimi yarın 15:00" gibi tek mesajla olabildiğince ileri gider.
// onlyIfCue: hizmet/gün/saat ipucu yoksa null döner (menüde bilinmeyen mesaj için).
function bookFromText(ctx, { onlyIfCue = false } = {}) {
  const services = db_.getServices(ctx.db, ctx.business.id);
  const ps = parseStaff(ctx, ctx.k);
  const sm = nlu.matchServices(ps.k, services);
  const pend = { ...extractWhen(ctx, ps.k, { bareTime: !!sm.service }), ...ps.pend };
  const hasWhen = pend.day != null || pend.h != null || pend.asap;
  if (onlyIfCue && !sm.service && !sm.candidates && !hasWhen && !ps.hit) return null;

  const limit = overLimit(ctx);
  if (limit) return limit;
  if (!services.length) return startBooking(ctx);
  // "randevu almak istiyorum" gibi ipuçsuz istek: form kuruluysa form (tek hizmet olsa da)
  if (!sm.service && !sm.candidates && !hasWhen && !ps.hit && services.length === 1 && flowReady(ctx.business)) return startBooking(ctx);
  if (sm.service) return advance(ctx, sm.service, pend);
  if (sm.candidates) return askAmbiguous(ctx, sm.candidates, pend);
  if (services.length === 1) return advance(ctx, services[0], pend);
  return startBooking(ctx, pend);
}

function askAmbiguous(ctx, candidates, pend) {
  return showServices(ctx, candidates, pend, 0, { body: "Hangisini kastettiniz?", hint: "Numarasını yazmanız yeterli." });
}

// Hizmet belli; gün/saat biliniyorsa ileri atla, her durumda onay özetiyle biter
function advance(ctx, service, pend = {}, prefix = "") {
  // Güzellik merkezi: bölge seçmeli hizmette önce bölgeler, sonra (açıksa) uzman cinsiyeti
  if (guzellik.isRegionService(ctx.business, service) && !service.regionPlan) return askRegions(ctx, service, pend, prefix);
  if (!pend.gAsked && pend.staffId == null && pend.staffPrefer == null && !pend.staffAny && ctx.st.staffId == null && !ctx.st.staffAny && staffInfo(ctx).mode) {
    if (guzellik.genderChoice(ctx.business, staffMod.capableStaff(ctx.db, ctx.business.id, service.id))) return askGender(ctx, service, pend, prefix);
  }
  const rs = resolveStaff(ctx, service, pend, prefix);
  if (rs.reply) return rs.reply;
  prefix = rs.prefix;
  if (pend.day != null) {
    const chk = checkDay(ctx, service, pend.day);
    if (!chk.ok) return showDays(ctx, service, prefix + chk.msg + " ", { h: pend.h, m: pend.m, period: pend.period, waitDay: chk.full ? pend.day : null });
    if (pend.h != null) return tryTime(ctx, service, pend.day, pend.h, pend.m, prefix);
    return showTimes(ctx, service, pend.day, prefix, pend.period);
  }
  if (pend.asap && pend.h == null) {
    const [first] = dayList(ctx, service);
    if (first) return confirmSummary(ctx, service, first.day, freeSlotsForDay(ctx.db, ctx.business, service, first.day, ctx.nowMs, staffIdOf(ctx))[0], prefix + "En yakın boş saat:\n\n");
  }
  return showDays(ctx, service, prefix, { h: pend.h, m: pend.m, period: pend.period });
}

function checkDay(ctx, service, dayStart) {
  const today = startOfLocalDay(ctx.nowMs);
  if (dayStart < today) return { ok: false, msg: "Geçmiş bir tarihe randevu verilemiyor." };
  if (dayStart > today + ctx.business.booking_days * DAY_MS) {
    return { ok: false, msg: `En fazla ${ctx.business.booking_days} gün sonrasına randevu verebiliyoruz.` };
  }
  if (kapali.isClosed(ctx.business, dayStart)) return { ok: false, msg: kapali.closedText(ctx.business, dayStart) };
  if (!rangesFor(ctx, service, dayStart).length) {
    const nm = staffName(ctx, staffIdOf(ctx));
    if (nm) return { ok: false, msg: `${nm} ${dayStart === today ? "bugün" : fmtDate(dayStart)} çalışmıyor.` };
    return { ok: false, msg: staffInfo(ctx).mode ? `${fmtDate(dayStart)} için boş saat yok.` : kapali.closedText(ctx.business, dayStart) };
  }
  const slots = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs, staffIdOf(ctx));
  if (!slots.length) return { ok: false, full: true, msg: `${dayStart === today ? "Bugün" : fmtDate(dayStart)} için boş saat kalmadı.` };
  return { ok: true, slots };
}

const cleanPend = (p = {}) => {
  const o = {};
  if (p.h != null) { o.h = p.h; o.m = p.m || 0; }
  if (p.period) o.period = p.period;
  if (p.asap) o.asap = true;
  return o;
};

// Boş saati olan günler ve boş saat sayıları
function dayList(ctx, service) {
  const first = startOfLocalDay(ctx.nowMs);
  const out = [];
  for (let i = 0; i <= ctx.business.booking_days; i++) {
    const day = first + i * DAY_MS;
    const count = freeSlotsForDay(ctx.db, ctx.business, service, day, ctx.nowMs, staffIdOf(ctx)).length;
    if (count) out.push({ day, count });
  }
  return out;
}

// "Yarın · 21 Ara Pzt", "Bugün · 20 Ara Paz", "23 Ara Çar"
function dayTitle(ctx, day) {
  const diff = Math.round((day - startOfLocalDay(ctx.nowMs)) / DAY_MS);
  const s = fmtDateShort(day);
  return diff === 0 ? `Bugün · ${s}` : diff === 1 ? `Yarın · ${s}` : s;
}

function showDays(ctx, service, prefix = "", pend = {}, page = 0) {
  const all = dayList(ctx, service);
  if (!all.length) {
    const nm = staffName(ctx, staffIdOf(ctx));
    if (nm && staffInfo(ctx).ask) {
      // Seçilen kişinin boş günü yok: diğerlerine bakılabilsin diye seçimi aç
      ctx.st = {};
      return advance(ctx, service, {}, prefix + `Önümüzdeki günlerde ${nm} için boş saat kalmadı. `);
    }
    ctx.save(S.MENU);
    return [prefix + `Önümüzdeki günlerde ${service.name} için boş saat kalmadı. Lütfen daha sonra tekrar deneyin.`];
  }
  let pg = paginate(all, page);
  if (!pg.items.length) {
    page = 0;
    pg = paginate(all, 0);
  }
  const rows = pg.items.map(({ day, count }) => ({
    id: `day:${day}`,
    title: dayTitle(ctx, day),
    description: `${count} boş saat`,
    text: `${fmtDateShort(day)} · ${count} boş saat`,
  }));
  // İstenen gün doluysa: "Yer açılırsa haber ver" (bekleme listesi) en üstte
  if (pend.waitDay != null && !service.regionPlan) {
    rows.unshift({ id: `wl:${service.id}:${pend.waitDay}`, title: "🔔 Yer açılırsa haber ver", description: fmtDateShort(pend.waitDay), text: `${fmtDateShort(pend.waitDay)} için yer açılırsa haber ver` });
    if (rows.length > 10) rows.splice(10);
  }
  if (pg.more) rows.push({ id: "day:more", title: "Sonraki günler", text: "Sonraki günler" });
  const data = { serviceId: service.id, days: pg.items.map((x) => x.day), page, pend: cleanPend(pend), ...ctx.st };
  return show(
    ctx,
    S.DAY,
    data,
    listReply(prefix + `${service.name} için hangi gün uygun?`, "Gün seç", rows, {
      hint: `Gün numarasını ya da "yarın", "cuma", "25 aralık" gibi yazabilirsiniz.`,
    })
  );
}

// 10 veya daha az boş saat: doğrudan liste. Fazlaysa önce "Sabah / Öğle / Akşam" düğmeleri (sadece boş saati olan
// dilimler); seçilen dilimde 10'dan fazla saat varsa 9 saat + "Daha sonraki saatler".
// period: müşterinin yazdığı dilim ("akşam", "öğleden sonra"; nlu), band: dokunulan dilim düğmesi.
function showTimes(ctx, service, dayStart, prefix = "", period = null, { band = null, page = 0 } = {}) {
  const all = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs, staffIdOf(ctx));
  if (!all.length) return showDays(ctx, service, prefix + "O gün boş saat kalmadı. ");
  const who = staffName(ctx, staffIdOf(ctx));
  const head = `${fmtDate(dayStart)}${who ? ` ${who}` : ""}`;
  // Yazılan "sabah", "öğle/öğlen", "akşam" düğmeyle aynı dilimi açar (tüm boş saatleriyle)
  if (period && BANDS[period]) {
    band = period;
    period = null;
  }
  let list = all;
  if (period) {
    const f = all.filter((s) => nlu.inPeriod(s, period));
    if (f.length) list = f;
    else {
      prefix += `${nlu.PERIOD_LABEL[period]} için boş saat yok. `;
      period = null;
    }
  } else if (band && BANDS[band]) {
    const f = all.filter((s) => inBand(s, band));
    if (f.length) list = f;
    else {
      prefix += `${BANDS[band].label} için boş saat yok. `;
      band = null;
    }
  } else band = null;
  if (!period && !band && all.length > 10) {
    const bands = Object.keys(BANDS).filter((b) => all.some((s) => inBand(s, b)));
    if (bands.length >= 2) {
      const btns = bands.map((b) => {
        const c = all.filter((s) => inBand(s, b)).length;
        return { id: `per:${b}`, title: BANDS[b].label, text: `${BANDS[b].label} (${c} boş saat)` };
      });
      const data = { serviceId: service.id, dayStart, slots: all, ...ctx.st };
      return show(ctx, S.TIME, data, buttonsReply(prefix + `${head} için ${all.length} boş saat var. Hangi zaman dilimi uygun?`, btns, {
        hint: "Numarasını ya da saati (ör. 14:30) yazabilirsiniz.",
      }));
    }
    band = bands[0] || null;
  }
  let pg = paginate(list, page);
  if (!pg.items.length) {
    page = 0;
    pg = paginate(list, 0);
  }
  const rows = pg.items.map((ms) => ({ id: `t:${ms}`, title: fmtTime(ms) }));
  if (pg.more) rows.push({ id: "t:more", title: "Daha sonraki saatler" });
  const data = { serviceId: service.id, dayStart, slots: pg.items, page, band, period, ...ctx.st };
  return show(ctx, S.TIME, data, listReply(prefix + `${head} için boş saatler:`, "Saat seç", rows, { hint: "Saat numarasını ya da saati (ör. 14:30) yazın." }));
}

// Belirli saat istendi: boşsa onay özeti, değilse en yakın 3 boş saat
function tryTime(ctx, service, dayStart, h, m, prefix = "") {
  const all = freeSlotsForDay(ctx.db, ctx.business, service, dayStart, ctx.nowMs, staffIdOf(ctx));
  if (!all.length) return showDays(ctx, service, prefix + "O gün boş saat kalmadı. ");
  const p = localParts(dayStart + 12 * 3600 * 1000);
  const hhmm = `${String(h).padStart(2, "0")}:${String(m || 0).padStart(2, "0")}`;
  const target = localToMs(p.year, p.month, p.day, hhmm);
  if (all.includes(target)) return confirmSummary(ctx, service, dayStart, target, prefix);

  const ranges = rangesFor(ctx, service, dayStart);
  const durMs = service.duration_min * 60000;
  const inHours = ranges.some(([o, c]) => target >= localToMs(p.year, p.month, p.day, o) && target + durMs <= localToMs(p.year, p.month, p.day, c));
  let why;
  if (target < ctx.nowMs + ctx.business.min_lead_min * 60000) why = `${hhmm} için artık randevu verilemiyor.`;
  else if (!inHours) why = `${hhmm} çalışma saatlerimizin dışında.`;
  else if (staffInfo(ctx).mode || db_.getAppointmentsBetween(ctx.db, ctx.business.id, target, target + durMs).length) why = `${hhmm} dolu.`;
  else why = `${hhmm} için randevu verilemiyor.`;

  const near = nlu.nearestSlots(all, target, 3);
  const btns = near.map((ms) => ({ id: `t:${ms}`, title: fmtTime(ms) }));
  return show(ctx, S.TIME, { serviceId: service.id, dayStart, slots: near, ...ctx.st }, buttonsReply(prefix + `${fmtDate(dayStart)} ${why} En yakın boş saatler:`, btns, {
    hint: "Numarasını yazın ya da başka bir saat yazın.",
  }));
}

function confirmSummary(ctx, service, dayStart, startMs, prefix = "") {
  let who = staffName(ctx, staffIdOf(ctx));
  if (!who && ctx.st.staffPrefer != null) {
    // Adı yazılan personel o saatte boş mu? Değilse kime verileceği önceden söylenir.
    const [first] = bookableCandidates(ctx, service, startMs);
    const preferName = staffName(ctx, ctx.st.staffPrefer);
    who = staffName(ctx, first);
    if (first != null && first !== ctx.st.staffPrefer && preferName) prefix += `${preferName} bu saatte dolu, randevu ${who} ile oluşturulacak. `;
  }
  const rp = service.regionPlan;
  const extra = rp ? `\n⏱️ Yaklaşık ${rp.minutes} dk${rp.priceText ? `\n💳 Toplam ${rp.priceText}` : ""}` : "";
  const body = prefix + `Randevu özeti:\n\n📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}${who ? `\n👤 ${who}` : ""}${extra}`;
  // Onay düğmesinin id'si saati taşır: eski bir özetteki "Onayla" başka bir saati onaylayamaz
  const btns = [
    { id: `cf:yes:${startMs}`, title: "✅ Onayla", text: "Onayla" },
    { id: "cf:other", title: "Başka saat", text: "Başka saat seç" },
    { id: "cf:no", title: "Vazgeç" },
  ];
  return show(ctx, S.CONFIRM, { serviceId: service.id, dayStart, startMs, ...ctx.st }, buttonsReply(body, btns));
}

function onService(ctx) {
  const ids = ctx.data.serviceIds || [];
  const pend = ctx.data.pend || {};
  const { n } = ctx;
  const again = () => [`Lütfen listeden bir numara yazın (1-${ctx.opts.length || ids.length}) ya da hizmet adını yazın.`];
  if (ctx.pick === "svc:more") {
    const pool = (ctx.data.pool || ids).map((id) => db_.getService(ctx.db, ctx.business.id, id)).filter(Boolean);
    if (!pool.length) return startBooking(ctx, pend);
    return showServices(ctx, pool, pend, (ctx.data.page || 0) + 1, { body: ctx.data.body, hint: ctx.data.hint });
  }
  const sid = idNum(ctx.pick, "svc:");
  if (sid != null) {
    const service = db_.getService(ctx.db, ctx.business.id, sid);
    if (service) return advance(ctx, service, pend);
    return startBooking(ctx, pend); // hizmet bu arada kaldırıldıysa
  }
  if (n) return again();
  const services = db_.getServices(ctx.db, ctx.business.id);
  const shown = services.filter((s) => ids.includes(s.id));
  let sm = nlu.matchServices(ctx.k, shown);
  if (!sm.service && !sm.candidates) sm = nlu.matchServices(ctx.k, services);
  const ps = parseStaff(ctx, ctx.k);
  if (ps.hit && !sm.service && !sm.candidates) {
    const sm2 = nlu.matchServices(ps.k, shown);
    if (sm2.service || sm2.candidates) sm = sm2;
  }
  if (sm.service || sm.candidates) {
    const when = extractWhen(ctx, ps.k, { bareTime: !!sm.service });
    const merged = { ...pend, ...when, ...ps.pend };
    if (sm.service) return advance(ctx, sm.service, merged);
    return askAmbiguous(ctx, sm.candidates, merged);
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return again();
}

function onDay(ctx) {
  const { serviceId, days = [], pend = {} } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  if (ctx.pick === "day:more") return showDays(ctx, service, "", pend, (ctx.data.page || 0) + 1);
  const dms = idNum(ctx.pick, "day:");
  if (dms != null && days.includes(dms)) return advance(ctx, service, { ...pend, day: dms });
  const sw = staffSwitch(ctx, service, pend);
  if (sw) return sw;

  const when = extractWhen(ctx, ctx.k, { bareDay: true });
  if (when.day != null) return advance(ctx, service, { ...pend, ...when });
  if (!ctx.I.faq.length && (when.h != null || when.period)) {
    ctx.save(S.DAY, { serviceId, days, pend: cleanPend({ ...pend, ...when }), ...ctx.st });
    const label = when.h != null ? `Saat ${String(when.h).padStart(2, "0")}:${String(when.m).padStart(2, "0")}` : nlu.PERIOD_LABEL[when.period];
    return [`${label} için not aldım 👍 Hangi gün? Listeden numara ya da "yarın", "cuma" gibi yazın.`];
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return [`Lütfen listeden bir gün numarası yazın (1-${ctx.opts.length || days.length}) ya da "yarın", "cuma", "25 aralık" gibi yazın.`];
}

function onTime(ctx) {
  const { serviceId, dayStart, slots = [], band = null, period = null, page = 0 } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  const { n } = ctx;
  // "15" gibi 8-23 arası tek sayı o saatte boş bir yere denk geliyorsa saat olarak okunur
  // (müşteriler çoğunlukla saati yazar); sonuç zaten onay özetinde gösterilir.
  if (n && n >= 8 && n <= 23) {
    const hourSlot = slots.find((ms) => fmtTime(ms) === `${String(n).padStart(2, "0")}:00`);
    if (hourSlot) return confirmSummary(ctx, service, dayStart, hourSlot);
  }
  // Dokunulan ya da numarası yazılan seçenek
  const b = typeof ctx.pick === "string" && ctx.pick.startsWith("per:") ? ctx.pick.slice(4) : null;
  if (b && BANDS[b]) return showTimes(ctx, service, dayStart, "", null, { band: b });
  if (ctx.pick === "t:more") return showTimes(ctx, service, dayStart, "", period, { band, page: page + 1 });
  const t = idNum(ctx.pick, "t:");
  if (t != null && slots.includes(t)) return confirmSummary(ctx, service, dayStart, t);

  const sw = staffSwitch(ctx, service, { day: dayStart });
  if (sw) return sw;
  if (!ctx.I.faq.length) {
    const when = extractWhen(ctx, ctx.k, { bareTime: true });
    if (when.day != null) return advance(ctx, service, when);
    if (when.h != null) return tryTime(ctx, service, dayStart, when.h, when.m);
    if (when.period) return showTimes(ctx, service, dayStart, "", when.period);
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return [`Lütfen listeden bir saat numarası yazın (1-${ctx.opts.length || slots.length}) ya da saati yazın (ör. 14:30).`];
}

function onConfirm(ctx) {
  const { serviceId, dayStart, startMs } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  const { n, k } = ctx;
  if (ctx.pick === `cf:yes:${startMs}`) return book(ctx, service, dayStart, startMs);
  if (ctx.pick === "cf:other") return showTimes(ctx, service, dayStart);
  if (ctx.pick === "cf:no") return menuReply(ctx, "Tamam, randevu alma işlemini bıraktım.\n\n", { greet: false });
  const yn = nlu.yesNo(k);
  const other = /(^| )baska/.test(k);
  if (ctx.I.cancel && yn !== "yes") return globalIntents(ctx); // "vazgeçtim", "iptal": randevu oluşturulmaz
  if (n == null) {
    const sp = localParts(startMs);
    const sw = staffSwitch(ctx, service, { day: dayStart, h: sp.hour, m: sp.minute });
    if (sw) return sw;
  }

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
  // Daha önce randevusuna gelmediği işaretlenen müşteriden kayıttan önce nazik bir ek onay
  if (!ctx.data.nsOk && katilim.noShowCount(ctx.db, ctx.business.id, ctx.phone) >= katilim.NO_SHOW_LIMIT) {
    const body =
      `Önceki birkaç randevunuza gelemediğinizi gördüm, olabilir 🙂 Yerinizi sizin için ayırabilmemiz için bu randevuya gelebileceğinizi onaylar mısınız?\n\n` +
      `📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}`;
    const btns = [{ id: "ns:yes", title: "✅ Evet, geleceğim", text: "Evet, geleceğim" }, { id: "ns:no", title: "Vazgeç" }];
    return show(ctx, S.NOSHOW, { serviceId: service.id, dayStart, startMs, ...ctx.st }, buttonsReply(body, btns));
  }
  // Özet gösterildikten sonra başka kanaldan (form, panel) randevu alınmış olabilir
  const limit = overLimit(ctx);
  if (limit) return limit;
  // Özetten sonra çalışma saatleri, usta (pasif / izin) ya da randevu penceresi değişmiş olabilir: kurallar
  // booking.tryBook içinde yeniden kontrol edilir; doluluk aynı işlemde (çift randevu olmaz).
  const info = staffInfo(ctx);
  const r = booking.tryBook(ctx.db, {
    business: ctx.business,
    service,
    startMs,
    nowMs: ctx.nowMs,
    phone: ctx.phone,
    name: cleanName(ctx.name), // WhatsApp profil adı: kontrol karakteri yok, en fazla 80 karakter (formdaki gibi)
    staffId: info.mode ? staffIdOf(ctx) : null,
    staffPrefer: info.mode ? ctx.st.staffPrefer : null,
    regionPlan: service.regionPlan || null,
  });
  if (r.error === "gecmis") return showTimes(ctx, service, dayStart, "Bu saat artık geçti. ");
  if (r.error === "uygun_degil") {
    const sid = staffIdOf(ctx);
    if (sid != null && !staffMod.capableStaff(ctx.db, ctx.business.id, service.id).some((x) => x.id === sid)) ctx.st = {}; // usta pasif yapıldı
    return advance(ctx, service, { day: dayStart }, "Üzgünüm, bu saat artık uygun değil. ");
  }
  if (r.error) return showTimes(ctx, service, dayStart, "Üzgünüm, bu saat az önce doldu. ");
  const id = r.id;
  notify.emit(ctx.db, { type: "booked", businessId: ctx.business.id, appointmentId: id, source: "bot", nowMs: ctx.nowMs });
  ctx.save(S.MENU);
  const who = info.mode ? staffName(ctx, r.staffId) : null;
  const text = bookedText({ serviceName: service.name, startMs, who, businessName: ctx.business.name });
  // "📅 Takvimime ekle": bağlantıda yalnızca rastgele anahtar var (kişisel veri yok)
  const base = bekleme.publicBase();
  if (/^https:\/\//.test(base)) return [ctaReply(text, "📅 Takvimime ekle", `${base}/ics/${bekleme.icsToken(ctx.db, id)}.ics`)];
  return [text];
}

// Randevu onay mesajı (sohbette ve WhatsApp formunda aynı)
function bookedText({ serviceName, startMs, who, businessName }) {
  return (
    `✅ Randevunuz oluşturuldu!\n\n` +
    `📋 ${serviceName}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}\n${who ? `👤 ${who}\n` : ""}📍 ${businessName}\n\n` +
    `Değiştirmek için "ertele", iptal etmek için "3" yazabilirsiniz.`
  );
}

// ---- Randevularım
// "21 Aralık Pazartesi 14:00 - Saç kesimi · Ahmet" (personel varsa unvansız adıyla)
const apptLine = (a) => `${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)} - ${a.service_name}${a.staff_name ? ` · ${a.staff_name}` : ""}`;

// Liste satırı: başlık "21 Ara Pzt 14:00", açıklama "Saç kesimi · Ahmet"
const apptRow = (a, prefix) => ({
  id: `${prefix}${a.id}`,
  title: `${fmtDateShort(a.start_ms)} ${fmtTime(a.start_ms)}`,
  description: `${a.service_name}${a.staff_name ? ` · ${a.staff_name}` : ""}`,
  text: apptLine(a),
});
// Müşterinin kendi yaklaşan randevuları (işletme ve telefonla sınırlı)
const upcomingOf = (ctx) => db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);

function listMine(ctx, prefix = "") {
  const list = upcomingOf(ctx);
  if (!list.length) return show(ctx, S.MENU, {}, buttonsReply(prefix + "Yaklaşan randevunuz yok.", BACK_BUTTONS));
  const shown = list.slice(0, 10);
  return show(ctx, S.MINE, { ids: shown.map((a) => a.id) }, listReply(prefix + "Yaklaşan randevularınız:", "Randevularım", shown.map((a) => apptRow(a, "ap:")), {
    hint: "İptal etmek için randevunun numarasını yazabilirsiniz.",
  }));
}

// Randevularım listesinden seçilen randevu: "İptal et" / "Geri"
function onMine(ctx) {
  const id = idNum(ctx.pick, "ap:");
  if (id != null) {
    const a = upcomingOf(ctx).find((x) => x.id === id);
    if (!a) return listMine(ctx, "Bu randevu artık listede yok. ");
    const btns = [{ id: `ax:cancel:${a.id}`, title: "İptal et" }, { id: `ax:move:${a.id}`, title: "Saatini değiştir" }, { id: "ax:back", title: "Geri" }];
    return show(ctx, S.MINE_ACT, { id: a.id }, buttonsReply(`${apptLine(a)}\n\nBu randevu için ne yapmak istersiniz?`, btns));
  }
  return onMenu(ctx);
}

function onMineAct(ctx) {
  const id = idNum(ctx.pick, "ax:cancel:");
  if (id != null) {
    const a = upcomingOf(ctx).find((x) => x.id === id);
    if (!a) return listMine(ctx, "Bu randevu artık listede yok. ");
    return askCancelConfirm(ctx, a);
  }
  const mv = idNum(ctx.pick, "ax:move:");
  if (mv != null) {
    const a = upcomingOf(ctx).find((x) => x.id === mv);
    return a ? rescheduleOffer(ctx, a) : listMine(ctx, "Bu randevu artık listede yok. ");
  }
  if (ctx.pick === "ax:back") return listMine(ctx);
  return onMenu(ctx);
}

// Gelmeme geçmişi olan müşterinin ek onayı
function onNoShow(ctx) {
  const { serviceId, dayStart, startMs } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  const yn = ctx.pick === "ns:yes" ? "yes" : ctx.pick === "ns:no" ? "no" : nlu.yesNo(ctx.k);
  if (yn === "yes") {
    ctx.data = { ...ctx.data, nsOk: true };
    return book(ctx, service, dayStart, startMs);
  }
  if (yn === "no") return menuReply(ctx, "Tamam, randevu alma işlemini bıraktım.\n\n", { greet: false });
  const r = globalIntents(ctx);
  if (r) return r;
  return ['Onaylamak için "1" ya da "evet", vazgeçmek için "2" yazın.'];
}

// ---- Güzellik merkezi: bölge seçimi ve uzman cinsiyeti
// Oturumdaki hizmet: bölge seçmeli hizmette seçilen bölgelerle "sanal" hizmet (süre = bölgeler toplamı)
function svcOf(ctx, id) {
  const base = db_.getService(ctx.db, ctx.business.id, id);
  if (!base || !guzellik.isRegionService(ctx.business, base)) return base;
  const plan = Array.isArray(ctx.rg) && ctx.rg.length ? guzellik.regionPlan(ctx.db, ctx.business, base, ctx.rg) : null;
  return plan ? guzellik.regionService(base, plan) : null;
}

// Eski randevunun hizmeti (Aynısını tekrar al, Ertele): bölgeler adlarıyla bugünkü bölgelere eşlenir
function apptService(ctx, a) {
  const base = db_.getService(ctx.db, ctx.business.id, a.service_id);
  if (!base || !guzellik.isRegionService(ctx.business, base)) return base;
  const names = guzellik.regionsOf(a).map((r) => r.name);
  const ids = guzellik.listRegions(ctx.db, ctx.business.id, base.id).filter((r) => names.includes(r.name)).map((r) => r.id);
  const plan = ids.length ? guzellik.regionPlan(ctx.db, ctx.business, base, ids) : null;
  if (!plan) return base;
  ctx.rg = ids;
  return guzellik.regionService(base, plan);
}

// Bölge listesi: seçilenler üstte "✅ Tamam" satırında özetlenir; her dokunuş bir bölge ekler (liste en fazla 10 satır)
function askRegions(ctx, service, pend = {}, prefix = "", page = 0) {
  const regions = guzellik.listRegions(ctx.db, ctx.business.id, service.id);
  if (!regions.length) {
    ctx.save(S.MENU);
    return [prefix + `Şu an ${service.name} için online randevu verilemiyor, lütfen işletmeyi arayın.`];
  }
  ctx.rg = (ctx.rg || []).filter((id) => regions.some((r) => r.id === id));
  const plan = ctx.rg.length ? guzellik.regionPlan(ctx.db, ctx.business, service, ctx.rg) : null;
  const rest = regions.filter((r) => !ctx.rg.includes(r.id));
  const per = plan ? 8 : 9;
  if (page * per >= rest.length) page = 0;
  const slice = rest.slice(page * per, page * per + per);
  const rows = [];
  if (plan) rows.push({ id: "rg:done", title: "✅ Tamam, devam et", description: `${ctx.rg.length} bölge · ${plan.minutes} dk${plan.priceText ? " · " + plan.priceText : ""}`, text: "Tamam, devam et" });
  for (const r of slice) rows.push({ id: `rg:${r.id}`, title: r.name.slice(0, 24), description: `${r.minutes} dk${r.price_text ? " · " + r.price_text : ""}`, text: `${r.name} (${r.minutes} dk${r.price_text ? ", " + r.price_text : ""})` });
  if (rest.length > (page + 1) * per) rows.push({ id: "rg:more", title: "Diğer bölgeler", text: "Diğer bölgeler" });
  const body = plan
    ? `${prefix}Seçtikleriniz: ${plan.label} (yaklaşık ${plan.minutes} dk${plan.priceText ? ", toplam " + plan.priceText : ""}).\n\nBaşka bölge ekleyebilir ya da "Tamam" ile devam edebilirsiniz.`
    : `${prefix}${service.name} için hangi bölge? Birden fazla seçebilirsiniz, her seferinde bir bölgeye dokunun.`;
  if (!rows.length) return advance(ctx, guzellik.regionService(service, plan), pend);
  return show(ctx, S.REGION, { serviceId: service.id, pend: rawPend(pend), page }, listReply(body, "Bölge seç", rows, { hint: "Bölge adlarını virgülle de yazabilirsiniz (ör. koltuk altı, kol)." }));
}

const DONE_RX = /(^| )(tamam|bitti|devam|bu kadar|yeterli|hepsi bu|o kadar)( |$)/;
function onRegion(ctx) {
  const { serviceId, pend = {}, page = 0 } = ctx.data;
  const base = db_.getService(ctx.db, ctx.business.id, serviceId);
  if (!base || !guzellik.isRegionService(ctx.business, base)) return startBooking(ctx, pend);
  const regions = guzellik.listRegions(ctx.db, ctx.business.id, base.id);
  ctx.rg = (ctx.rg || []).filter((id) => regions.some((r) => r.id === id));
  const finish = (prefix = "") => {
    const plan = ctx.rg.length ? guzellik.regionPlan(ctx.db, ctx.business, base, ctx.rg) : null;
    if (!plan) return askRegions(ctx, base, pend, "Önce en az bir bölge seçin. ");
    return advance(ctx, guzellik.regionService(base, plan), pend, prefix);
  };
  if (ctx.pick === "rg:more") return askRegions(ctx, base, pend, "", page + 1);
  if (ctx.pick === "rg:done") return finish();
  const id = idNum(ctx.pick, "rg:");
  if (id != null && regions.some((r) => r.id === id)) {
    if (!ctx.rg.includes(id)) ctx.rg = [...ctx.rg, id];
    return askRegions(ctx, base, pend);
  }
  if (ctx.n != null) return [`Lütfen listeden bir numara yazın (1-${ctx.opts.length}).`];
  const hits = regions.filter((r) => {
    const k = nlu.key(r.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^| )${k}( |$)`).test(ctx.k);
  });
  if (hits.length) {
    for (const r of hits) if (!ctx.rg.includes(r.id)) ctx.rg = [...ctx.rg, r.id];
    return DONE_RX.test(ctx.k) ? finish() : askRegions(ctx, base, pend);
  }
  if (DONE_RX.test(ctx.k) && ctx.rg.length) return finish();
  const r = globalIntents(ctx);
  if (r) return r;
  return ['Listeden bir bölge seçin ya da bölge adını yazın. Seçiminiz bitince "tamam" yazabilirsiniz.'];
}

function askGender(ctx, service, pend = {}, prefix = "") {
  const btns = [
    { id: "gnd:kadin", title: "Kadın uzman", text: "Kadın uzman" },
    { id: "gnd:erkek", title: "Erkek uzman", text: "Erkek uzman" },
    { id: "gnd:any", title: "Farketmez", text: "Farketmez" },
  ];
  return show(ctx, S.GENDER, { serviceId: service.id, pend: rawPend(pend) }, buttonsReply(prefix + "Kadın uzman mı, erkek uzman mı tercih edersiniz?", btns, { hint: "Numarasını yazabilirsiniz." }));
}

function onGender(ctx) {
  const { serviceId, pend = {} } = ctx.data;
  const service = svcOf(ctx, serviceId);
  if (!service) return startBooking(ctx);
  let g = typeof ctx.pick === "string" && ctx.pick.startsWith("gnd:") ? ctx.pick.slice(4) : null;
  if (!g && ctx.n == null) {
    if (/(^| )(kadin|bayan)/.test(ctx.k)) g = "kadin";
    else if (/(^| )(erkek|bay)( |$)/.test(ctx.k)) g = "erkek";
    else if (nlu.staffAny(ctx.k, { strict: false }) || /(^| )(fark|farketmez|onemli degil)/.test(ctx.k)) g = "any";
  }
  if (g === "any") return advance(ctx, service, { ...pend, staffAny: true, gAsked: true });
  if (g === "kadin" || g === "erkek") {
    const list = staffMod.capableStaff(ctx.db, ctx.business.id, service.id).filter((x) => x.gender === g);
    if (list.length === 1) return advance(ctx, service, { ...pend, staffId: list[0].id, gf: true, gAsked: true });
    if (list.length > 1) return askStaff(ctx, service, list, { ...pend, gf: true });
    return advance(ctx, service, { ...pend, staffAny: true, gAsked: true }, "Şu an bu tercihe uygun uzmanımız yok, uygun olan herhangi bir uzmanla devam ediyorum. ");
  }
  const r = globalIntents(ctx);
  if (r) return r;
  return ['Lütfen "kadın", "erkek" ya da "farketmez" yazın.'];
}

// ---- Bekleme listesi
function waitlistJoin(ctx, id) {
  const [, sid, day] = id.split(":");
  const service = db_.getService(ctx.db, ctx.business.id, Number(sid));
  const dayStart = Number(day);
  if (!service || dayStart < startOfLocalDay(ctx.nowMs)) return menuReply(ctx, "Bu seçimin süresi doldu. ", { greet: false });
  const r = bekleme.join(ctx.db, { businessId: ctx.business.id, customerKey: ctx.phone, serviceId: service.id, staffId: staffIdOf(ctx), dayStart, nowMs: ctx.nowMs });
  ctx.save(S.MENU);
  if (r.error) return ["Aynı anda en fazla 3 gün için bekleme listesine yazılabilirsiniz 🙏"];
  return [`Tamam 👍 ${fmtDate(dayStart)} ${service.name} için yer açılırsa size buradan haber vereceğim. İlk onaylayan saati alır.`];
}

function waitlistOffer(ctx, id) {
  const parts = id.split(":");
  if (parts[1] === "no") {
    bekleme.setStatus(ctx.db, ctx.business.id, Number(parts[2]), "silindi");
    ctx.save(S.MENU);
    return ["Tamam, bekleme listesinden çıkardım. Başka bir zaman için yazmanız yeterli 😊"];
  }
  const e = bekleme.getEntry(ctx.db, ctx.business.id, Number(parts[1]));
  if (!e || e.customer_key !== ctx.phone || e.status !== "bekliyor") return ["Bu teklif artık geçerli değil 🙂"];
  const service = db_.getService(ctx.db, ctx.business.id, e.service_id);
  const startMs = Number(parts[2]);
  if (!service || startOfLocalDay(startMs) !== e.day_start) return ["Bu teklif artık geçerli değil 🙂"];
  // Saati ilk onaylayan alır: kurallar ve doluluk booking.tryBook işleminde
  const r = booking.tryBook(ctx.db, { business: ctx.business, service, startMs, nowMs: ctx.nowMs, phone: ctx.phone, name: cleanName(ctx.name), staffId: e.staff_id ?? null });
  ctx.save(S.MENU);
  if (r.error) return ["Üzgünüm, bu saat az önce başka biri tarafından alındı 🙏 Yer açılırsa yine haber vereceğim."];
  bekleme.setStatus(ctx.db, ctx.business.id, e.id, "alindi");
  notify.emit(ctx.db, { type: "booked", businessId: ctx.business.id, appointmentId: r.id, source: "bot", nowMs: ctx.nowMs });
  return [bookedText({ serviceName: service.name, startMs, who: staffInfo(ctx).mode ? staffName(ctx, r.staffId) : null, businessName: ctx.business.name })];
}

// ---- Hatırlatma düğmeleri
const GONE = 'Bu randevu artık geçerli değil (iptal edilmiş ya da saati geçmiş olabilir). Randevularınızı görmek için "randevularım" yazabilirsiniz.';

function reminderPick(ctx, id) {
  const [, act, num] = id.split(":");
  const a = upcomingOf(ctx).find((x) => x.id === Number(num)); // yalnızca bu müşterinin gelecekteki onaylı randevusu
  if (!a) {
    ctx.save(S.MENU);
    return [GONE];
  }
  if (act === "ok") {
    katilim.confirmByCustomer(ctx.db, ctx.business.id, ctx.phone, a.id, ctx.nowMs);
    ctx.save(S.MENU);
    return [`Teşekkürler, sizi bekliyoruz 😊\n\n${apptLine(a)}`];
  }
  if (act === "ip") return askCancelConfirm(ctx, a);
  return rescheduleOffer(ctx, a);
}

// ---- Randevu değiştirme (erteleme)
// "Ertele", "randevumu yarın 16'ya al", "saatini değiştir": yeni saat onaylanınca eski randevu iptal edilir.
function wantsReschedule(ctx) {
  const { I, k } = ctx;
  if (BOOKING_STATES.has(ctx.state) && !I.existing) return false; // alınmakta olan randevunun saati değişiyor
  if (/(^| )(ertele(?!m[ae])|kaydir)/.test(k)) return true;
  if (I.reschedule && I.existing) return true;
  if (!upcomingOf(ctx).length) return false;
  if (afterCannotCome(ctx)) return true;
  if (I.existing && moveMinutes(k) != null) return true;
  if (I.existing && /(^| )(al|alin|alalim|alabilir|alir|cek|cekelim|cekebilir|tasi|tasiyalim|yapalim|olsun)( |$)/.test(k)) {
    const w = extractWhen(ctx, k);
    return w.day != null || w.h != null || !!w.period;
  }
  // "Lastik değiştirmek istiyorum" hizmet, "başka gün randevu" yeni randevu isteğidir
  const sm = I.reschedule && !I.book ? nlu.matchServices(k, db_.getServices(ctx.db, ctx.business.id)) : null;
  return !!sm && !sm.service && !sm.candidates;
}

// "Yarın gelemiyorum, cuma olur mu": "gelemiyorum"dan sonra yazılan yeni gün / saat (yoksa null)
function afterCannotCome(ctx) {
  const m = /(?:^| )gelem\S*(?: (.+))$/.exec(ctx.k);
  if (!m) return null;
  const w = extractWhen(ctx, m[1]);
  return w.day != null || w.h != null ? w : null;
}

// "1 saat sonraya", "yarım saat öne", "15 dk ileri": randevunun kendi saatine göre dakika farkı (yoksa null)
function moveMinutes(k) {
  const m = /(?:^| )(yarim|bir|iki|uc|\d{1,2}) (saat|dk|dakika) (sonra|ileri|gec|once|one|erken|geri)\w*/.exec(k);
  if (!m) return null;
  const n = (REL_NUM[m[1]] ?? Number(m[1])) * (m[2] === "saat" ? 60 : 1);
  return /^(once|one|erken|geri)$/.test(m[3]) ? -n : n;
}

function startReschedule(ctx) {
  let list = upcomingOf(ctx);
  if (!list.length) return show(ctx, S.MENU, {}, buttonsReply("Değiştirilecek yaklaşan randevunuz yok.", BACK_BUTTONS));
  // "Yarınki randevumu cumaya al": "yarınki" hangi randevu olduğunu söyler, yeni günü değil
  let k = ctx.k;
  const src = /(?:^| )(\S+ki) randevu\w*/.exec(k);
  const from = src && nlu.parseDay(src[1], ctx.nowMs);
  if (from) {
    k = k.replace(src[0], " ").trim();
    const hit = list.filter((a) => startOfLocalDay(a.start_ms) === from.dayStart);
    if (hit.length) list = hit;
  }
  const move = moveMinutes(k);
  if (move != null && list.length === 1) {
    const p = localParts(list[0].start_ms + move * 60000);
    return rescheduleTo(ctx, list[0], { day: startOfLocalDay(list[0].start_ms + move * 60000), h: p.hour, m: p.minute });
  }
  const when = afterCannotCome(ctx) || extractWhen(ctx, k);
  if (list.length === 1) return rescheduleTo(ctx, list[0], when);
  const rows = list.slice(0, 10).map((a) => apptRow(a, "rp:"));
  return show(ctx, S.RESCHEDULE, { when }, listReply("Hangi randevunuzu değiştirelim?", "Randevu seç", rows, { hint: "Numarasını yazın." }));
}

const rescheduleStaff = (ctx, a, service) =>
  a.staff_id != null && staffMod.capableStaff(ctx.db, ctx.business.id, service.id).some((x) => x.id === a.staff_id) ? a.staff_id : null;

function showReschedule(ctx, a, service, staffId, slots, text, day = null) {
  const rows = [
    ...slots.map((ms) => ({ id: `rs:${a.id}:${ms}`, title: `${fmtDateShort(ms)} ${fmtTime(ms)}`, description: service.name, text: `${fmtDate(ms)} ${fmtTime(ms)}` })),
    { id: `rs:${a.id}:x`, title: "📅 Başka gün seç", text: "Başka gün seç" },
    { id: "rs:no", title: "Vazgeç", text: "Vazgeç, randevum kalsın" },
  ];
  return show(ctx, S.RESCHEDULE, { id: a.id, staffId, day }, listReply(text, "Saat seç", rows, { hint: 'Numarasını ya da "cuma 14:00" gibi yazabilirsiniz.' }));
}

// Aynı hizmet (ve mümkünse aynı personel) için eski saate en yakın 3 boş saat
function rescheduleOffer(ctx, a, prefix = "") {
  const service = apptService(ctx, a);
  if (!service) return startCancel(ctx, "Bu hizmet artık verilmiyor. ");
  const staffId = rescheduleStaff(ctx, a, service);
  const first = startOfLocalDay(ctx.nowMs);
  let all = [];
  for (let i = 0; i <= ctx.business.booking_days && all.length < 40; i++) {
    all = all.concat(freeSlotsForDay(ctx.db, ctx.business, service, first + i * DAY_MS, ctx.nowMs, staffId));
  }
  const near = nlu.nearestSlots(all.filter((ms) => ms !== a.start_ms), a.start_ms, 3);
  const body = `${prefix}${apptLine(a)}\n\n${near.length ? "Hangi saate erteleyelim? Yeni saat onaylanınca eski randevunuz iptal edilir." : "Yakın günlerde boş saat bulamadım."}`;
  return showReschedule(ctx, a, service, staffId, near, body);
}

// İstenen gün / saat belli: saat boşsa tek onay, değilse o günün en yakın saatleri
function rescheduleTo(ctx, a, when) {
  if (when.day == null && when.h == null && !when.period) return rescheduleOffer(ctx, a);
  const service = apptService(ctx, a);
  if (!service) return startCancel(ctx, "Bu hizmet artık verilmiyor. ");
  const day = when.day ?? startOfLocalDay(a.start_ms);
  const staffId = rescheduleStaff(ctx, a, service);
  ctx.st = staffId != null ? { staffId } : {};
  const chk = checkDay(ctx, service, day);
  if (!chk.ok) return rescheduleOffer(ctx, a, `${chk.msg}\n\n`);
  const slots = chk.slots.filter((ms) => ms !== a.start_ms);
  const old = localParts(a.start_ms);
  const p = localParts(day + 12 * 3600 * 1000);
  const target = localToMs(p.year, p.month, p.day, hhmmOf(when.h != null ? when : { h: old.hour, m: old.minute }));
  if (when.h != null && slots.includes(target)) {
    const btns = [
      { id: `rs:${a.id}:${target}`, title: "✅ Evet, değiştir", text: "Evet, değiştir" },
      { id: `rs:${a.id}:x`, title: "Başka gün" },
      { id: "rs:no", title: "Vazgeç" },
    ];
    const body = `Randevunuzu değiştirelim mi?\n\n📋 ${service.name}\nEski: ${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)}\nYeni: ${fmtDate(target)} ${fmtTime(target)}`;
    return show(ctx, S.RESCHEDULE, { id: a.id, staffId, day, single: true }, buttonsReply(body, btns));
  }
  if (when.h != null && target === a.start_ms) return rescheduleOffer(ctx, a, "Randevunuz zaten bu saatte.\n\n");
  const inPart = when.period ? slots.filter((ms) => nlu.inPeriod(ms, when.period)) : slots;
  const near = nlu.nearestSlots(inPart.length ? inPart : slots, target, when.h != null ? 3 : 8);
  if (!near.length) return rescheduleOffer(ctx, a, `${fmtDate(day)} için başka boş saat yok.\n\n`);
  const why = when.h != null ? `${fmtDate(day)} ${hhmmOf(when)} uygun değil. En yakın boş saatler:` : `${fmtDate(day)} için boş saatler. Hangisine alalım?`;
  return showReschedule(ctx, a, service, staffId, near, `${why}\n\nYeni saat onaylanınca eski randevunuz (${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)}) iptal edilir.`, day);
}

function rescheduleDays(ctx, a) {
  const service = apptService(ctx, a);
  if (!service) return startCancel(ctx, "Bu hizmet artık verilmiyor. ");
  const staffId = rescheduleStaff(ctx, a, service);
  ctx.st = staffId != null ? { staffId } : {};
  const rows = dayList(ctx, service).slice(0, 9).map(({ day, count }) => ({ id: `rd:${a.id}:${day}`, title: dayTitle(ctx, day), description: `${count} boş saat`, text: `${fmtDateShort(day)} · ${count} boş saat` }));
  rows.push({ id: "rs:no", title: "Vazgeç", text: "Vazgeç, randevum kalsın" });
  return show(ctx, S.RESCHEDULE, { id: a.id, staffId }, listReply("Hangi güne alalım? Yeni saat onaylanana kadar randevunuz durur.", "Gün seç", rows, { hint: 'Listede olmayan bir günü "25 aralık" gibi yazabilirsiniz.' }));
}

function onReschedule(ctx) {
  const { id, staffId, single } = ctx.data;
  const mine = (x) => upcomingOf(ctx).find((r) => r.id === x);
  const gone = () => {
    ctx.save(S.MENU);
    return [GONE];
  };
  const chosen = idNum(ctx.pick, "rp:");
  if (chosen != null) return mine(chosen) ? rescheduleTo(ctx, mine(chosen), ctx.data.when || {}) : gone();
  const yn = ctx.pick == null && ctx.n == null ? nlu.yesNo(ctx.k) : null;
  const typed = ctx.pick == null && !ctx.I.faq.length ? extractWhen(ctx, ctx.k, { bareTime: true }) : {};
  const hasWhen = typed.day != null || typed.h != null || !!typed.period;
  if (ctx.pick === "rs:no" || (yn === "no" && !hasWhen)) {
    ctx.save(S.MENU);
    return ["Tamam, randevunuz duruyor. 👍"];
  }
  if (id != null) {
    const wantsOther = ctx.pick === `rs:${id}:x` || (ctx.pick == null && !hasWhen && /(^| )baska/.test(ctx.k));
    if (wantsOther) return mine(id) ? rescheduleDays(ctx, mine(id)) : gone();
    const rd = typeof ctx.pick === "string" ? /^rd:(\d{1,12}):(\d{10,15})$/.exec(ctx.pick) : null;
    if (rd && Number(rd[1]) === id) return mine(id) ? rescheduleTo(ctx, mine(id), { day: Number(rd[2]) }) : gone();
    if (hasWhen && !(ctx.I.cancel && !ctx.I.reschedule)) {
      return mine(id) ? rescheduleTo(ctx, mine(id), { ...typed, day: typed.day ?? ctx.data.day ?? undefined }) : gone();
    }
    if (yn === "yes" && single) ctx.pick = ctx.opts[0];
  }
  const m = typeof ctx.pick === "string" ? /^rs:(\d{1,12}):(\d{10,15})$/.exec(ctx.pick) : null;
  if (m && Number(m[1]) === id) {
    const a = upcomingOf(ctx).find((x) => x.id === id);
    if (!a) {
      ctx.save(S.MENU);
      return [GONE];
    }
    const service = apptService(ctx, a);
    if (!service) return startCancel(ctx, "Bu hizmet artık verilmiyor. ");
    const startMs = Number(m[2]);
    // Önce yeni saat alınır (yer garanti), sonra eski randevu iptal edilir
    const r = booking.tryBook(ctx.db, { business: ctx.business, service, startMs, nowMs: ctx.nowMs, phone: ctx.phone, name: a.customer_name, staffId: staffId ?? null, staffPrefer: staffId == null ? a.staff_id : null, regionPlan: service.regionPlan || null });
    if (r.error) return rescheduleOffer(ctx, a, "Üzgünüm, bu saat az önce doldu. ");
    if (!db_.cancelAppointment(ctx.db, ctx.business.id, ctx.phone, a.id, ctx.nowMs)) {
      db_.cancelAppointment(ctx.db, ctx.business.id, ctx.phone, r.id);
      ctx.save(S.MENU);
      return ["Üzgünüm, randevunuz değiştirilemedi. Lütfen işletmeyi arayın."];
    }
    notify.emit(ctx.db, { type: "cancelled", businessId: ctx.business.id, appointmentId: a.id, source: "bot", nowMs: ctx.nowMs });
    notify.emit(ctx.db, { type: "booked", businessId: ctx.business.id, appointmentId: r.id, source: "bot", nowMs: ctx.nowMs });
    ctx.save(S.MENU);
    return [`🔁 Randevunuz ertelendi.\n\n📋 ${service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}`];
  }
  const g = globalIntents(ctx);
  if (g) return g;
  return ['Listeden yeni saati seçebilir ya da "vazgeç" yazabilirsiniz.'];
}

// ---- İptal
function startCancel(ctx, prefix = "") {
  const list = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs);
  if (!list.length) {
    ctx.save(S.MENU);
    return [prefix + 'İptal edilecek yaklaşan randevunuz yok. Randevu almak için "1" yazabilirsiniz.'];
  }
  const rows = list.slice(0, 10).map((a) => apptRow(a, "cx:"));
  return show(ctx, S.CANCEL_PICK, { ids: list.map((a) => a.id) }, listReply(prefix + "Hangi randevuyu iptal etmek istiyorsunuz?", "Randevu seç", rows, { hint: "Numarasını yazın." }));
}

function askCancelConfirm(ctx, appt) {
  const btns = [{ id: `cc:yes:${appt.id}`, title: "Evet, iptal et" }, { id: "cc:no", title: "Hayır" }];
  return show(ctx, S.CANCEL_CONFIRM, { id: appt.id }, buttonsReply(`${apptLine(appt)} randevusu iptal edilsin mi?`, btns));
}

function onCancelPick(ctx) {
  const ids = ctx.data.ids || [];
  const { n, k } = ctx;
  const upcoming = () => db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.phone, ctx.nowMs).filter((a) => ids.includes(a.id));
  const cid = idNum(ctx.pick, "cx:");
  if (cid != null) {
    const appt = upcoming().find((a) => a.id === cid);
    if (!appt) return startCancel(ctx);
    return askCancelConfirm(ctx, appt);
  }
  if (n) return [`Lütfen listeden bir numara yazın (1-${ctx.opts.length || ids.length}).`];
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
  if (!ctx.I.cancel || wantsReschedule(ctx)) {
    const r = globalIntents(ctx);
    if (r) return r;
  }
  return [`Lütfen listeden iptal etmek istediğiniz randevunun numarasını yazın (1-${ids.length}).`];
}

function onCancelConfirm(ctx) {
  const { k } = ctx;
  // İptal yerine başka zaman istenirse (ertele / "cuma 14:00") aynı randevu ertelenir; sonraki "evet" iptal sayılmaz
  if (ctx.pick == null && ctx.n == null) {
    const when = extractWhen(ctx, k);
    if (/(^| )(ertele|kaydir)/.test(k) || ctx.I.reschedule || (!ctx.I.cancel && !ctx.I.faq.length && (when.day != null || when.h != null))) {
      const a = upcomingOf(ctx).find((x) => x.id === ctx.data.id);
      if (a && !(nlu.yesNo(k) === "yes" && startOfLocalDay(a.start_ms) === when.day && when.h == null)) return rescheduleTo(ctx, a, when);
    }
  }
  const yn = ctx.pick === `cc:yes:${ctx.data.id}` ? "yes" : ctx.pick === "cc:no" ? "no" : nlu.yesNo(k, { cancelContext: true });
  if (yn === "no") {
    ctx.save(S.MENU);
    return ["Tamam, randevunuz duruyor. 👍"];
  }
  if (yn === "mixed") {
    return ['Emin olamadım 🙂 Randevuyu iptal etmek için "1" ya da "evet", vazgeçmek için "2" ya da "hayır" yazın.'];
  }
  if (yn === "yes") {
    const ok = db_.cancelAppointment(ctx.db, ctx.business.id, ctx.phone, ctx.data.id, ctx.nowMs);
    if (ok) notify.emit(ctx.db, { type: "cancelled", businessId: ctx.business.id, appointmentId: ctx.data.id, source: "bot", nowMs: ctx.nowMs });
    ctx.save(S.MENU);
    if (ok) return ["❌ Randevunuz iptal edildi."];
    // Onay beklerken randevunun saati geldiyse iptal edilmez
    const a = ctx.db.prepare("SELECT status, start_ms FROM appointments WHERE id = ? AND business_id = ? AND customer_phone = ?").get(ctx.data.id, ctx.business.id, ctx.phone);
    if (a && a.status === "confirmed" && a.start_ms <= ctx.nowMs) {
      return ["Bu randevunun saati geçtiği için artık iptal edilemiyor. Bir sorun varsa lütfen işletmeyi arayın."];
    }
    return ["Bu randevu bulunamadı ya da zaten iptal edilmiş."];
  }
  if (!ctx.I.cancel) {
    const r = globalIntents(ctx);
    if (r) return r;
  }
  return ['İptal için "1" ya da "evet", vazgeçmek için "2" ya da "hayır" yazın.'];
}

module.exports = { handleMessage, normalize, pickNumber, bookedText, S, aiAnswerReply };
