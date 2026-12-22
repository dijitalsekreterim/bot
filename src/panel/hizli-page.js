// Panel: tek cümleyle randevu (/panel/hizli) ve "Şimdi geldi" (/panel/simdi-geldi).
// Cümle önce bir onay kartına dönüşür; kayıt yalnızca "Kaydet" ile, botla aynı booking.tryBook işleminden geçer.
// JavaScript gerekmez: tüm düğmeler sıradan form gönderimidir.
const db_ = require("../db");
const pdb = require("./db");
const booking = require("../booking");
const staffMod = require("../staff");
const occupancy = require("../occupancy");
const notify = require("../notify");
const nlu = require("../nlu");
const { parseQuick, MAX_LEN } = require("../hizli");
const { freeSlotsForDay, staffCandidatesAt } = require("../slots");
const { html, raw, layout, csrfField, quickBox, takviEmpty } = require("./views");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate, fmtDateShort } = require("../time");
const { HHMM, clean, intIn } = require("./forms");
const crypto = require("crypto");

const GUN_KISA = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (ms) => { const p = localParts(ms); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; };
const endOf = (svc, startMs) => startMs + occupancy.parts(svc).total * 60000;

function dayLabel(ms, t) {
  const diff = Math.round((startOfLocalDay(ms) - startOfLocalDay(t)) / DAY_MS);
  const wd = GUN_KISA[localParts(ms).weekday];
  if (diff === 0) return `Bugün ${wd}`;
  if (diff === 1) return `Yarın ${wd}`;
  return fmtDateShort(ms);
}

// İşletme sahibi için boş saatler: en erken randevu süresi uygulanmaz, şu andan sonrası
const ownerFree = (db, b, svc, dayStart, t, staffId = null) => freeSlotsForDay(db, b, svc, dayStart, t - b.min_lead_min * 60000, staffId);

// Hedef saate en yakın n boş saat (o gün yetmezse sonraki 7 güne bakılır)
function nearestFree(db, b, svc, targetMs, t, staffId = null, n = 3) {
  const first = startOfLocalDay(Math.max(targetMs, t));
  let all = [];
  for (let i = 0; i < 8 && all.length < n; i++) all = all.concat(ownerFree(db, b, svc, first + i * DAY_MS, t, staffId));
  return nlu.nearestSlots(all, targetMs, n);
}

// Kaydetmeden önce salt okunur kontrol (kesin kontrol kayıtta, işlem içinde yapılır).
// Dönüş: "ok" | "saat_disi" | "dolu" | "gecmis"
function precheck(db, b, svc, startMs, staffId, t) {
  if (startMs < t - 60000) return "gecmis";
  const endMs = endOf(svc, startMs);
  const plan = occupancy.plan(startMs, svc, occupancy.bufferOf(b));
  const busy = (sid) => db_.getAppointmentsBetween(db, b.id, startMs, plan.blockEndMs, sid);
  if (staffMod.hasActiveStaff(db, b.id)) {
    let ids;
    if (staffId != null) {
      const s = staffMod.capableStaff(db, b.id, svc.id).find((x) => x.id === staffId);
      ids = s && staffMod.staffWorksAt(s, b, startMs, endMs) ? [s.id] : [];
    } else ids = staffCandidatesAt(db, b, svc, startMs);
    if (!ids.length) return "saat_disi";
    return ids.some((sid) => occupancy.fits(plan.intervals, busy(sid), 1)) ? "ok" : "dolu";
  }
  const dayStart = startOfLocalDay(startMs);
  const ranges = b.hours[String(localParts(dayStart + 12 * 3600 * 1000).weekday)] || [];
  if (!booking.fitsRanges(ranges, dayStart, startMs, endMs)) return "saat_disi";
  return occupancy.fits(plan.intervals, busy(null), occupancy.capacityOf(b)) ? "ok" : "dolu";
}

// ---- Görünümler
const CSS = html`<style>.chips{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.chips form{margin:0}.chip{min-height:44px;padding:10px 14px;border-radius:22px;border:1px solid #0E7490;background:#fff;color:#0E7490;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
.chip.big{font-size:18px;padding:14px 18px}.qcard .sum{font-size:18px;font-weight:700;margin:4px 0 10px}.qlist{list-style:none;padding:0;margin:0}.qlist li{padding:10px 0;border-bottom:1px solid #DCE7EA}</style>`;

const page = (ctx, title, body) => layout({ ...ctx, active: "randevular" }, title, html`${CSS}${quickBox(ctx)}${body}`);

function hiddenFields(f) {
  return ["service_id", "date", "time", "staff_id", "name", "phone"].map((k) => html`<input type="hidden" name="${k}" value="${f[k] == null ? "" : String(f[k])}">`);
}

// Kayıt formu alanları (onay kartı ve önerilen saat düğmeleri aynı alanları gönderir)
const fieldsOf = ({ service, startMs, staff, name, phone }) => ({
  service_id: service.id,
  date: isoDate(startMs),
  time: fmtTime(startMs),
  staff_id: staff ? staff.id : "",
  name: name || "",
  phone: phone || "",
});

const kvkkBox = (phone) =>
  phone ? html`<label class="check"><input type="checkbox" name="bilgi" value="1" required> Müşteriye WhatsApp bildirimi için bilgi verildi</label>` : "";

function editHref(f) {
  const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, String(v)]));
  return `/panel/randevular/yeni?${q}`;
}

function summary(p, t) {
  const parts = [p.name || "İsimsiz müşteri", `${dayLabel(p.startMs, t)} ${fmtTime(p.startMs)}–${fmtTime(endOf(p.service, p.startMs))}`, p.service.name];
  if (p.staff) parts.push(p.staff.name);
  return parts.join(" · ");
}

function slotButtons(ctx, p, slots, t) {
  return html`<div class="chips">${slots.map((ms) => html`<form method="post" action="/panel/hizli/kaydet">${csrfField(ctx.csrf)}${hiddenFields(fieldsOf({ ...p, startMs: ms }))}${kvkkBox(p.phone)}<button class="chip" type="submit">${startOfLocalDay(ms) === startOfLocalDay(p.startMs) ? "" : dayLabel(ms, t) + " "}${fmtTime(ms)}</button></form>`)}</div>`;
}

function confirmCard(ctx, p, { t, state, error, db }) {
  const f = fieldsOf(p);
  const problem = {
    dolu: "Bu saat dolu.",
    saat_disi: "Bu saat çalışma saatleri dışında ya da personel o saatte çalışmıyor.",
    gecmis: "Geçmiş bir saate randevu eklenemez.",
  }[state];
  const alt = problem ? nearestFree(db, ctx.business, p.service, p.startMs, t, p.staff ? p.staff.id : null) : [];
  return html`<section class="card qcard"><h1>${problem ? "Bu saate eklenemiyor" : "Randevuyu kaydedelim mi?"}</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<p class="sum">${summary(p, t)}</p>
${problem
  ? html`<div class="flash err">${problem}${alt.length ? " En yakın boş saatler:" : " Yakın günlerde boş saat bulunamadı."}</div>${slotButtons(ctx, p, alt, t)}`
  : html`<form method="post" action="/panel/hizli/kaydet">${csrfField(ctx.csrf)}${hiddenFields(f)}${kvkkBox(p.phone)}
<div class="actions"><button class="btn accent" type="submit">Kaydet</button><a class="btn ghost" href="${editHref(f)}">Düzenle</a></div></form>`}
${problem ? html`<div class="actions"><a class="btn ghost" href="${editHref(f)}">Düzenle</a></div>` : ""}
${p.phone ? html`<p class="muted">Müşteriye otomatik WhatsApp mesajı gönderilmez. Kayıttan sonra onay mesajını kendi telefonunuzdan tek dokunuşla gönderebilirsiniz.</p>` : ""}</section>`;
}

function examples(ctx, services) {
  const s = services[0] ? services[0].name.toLocaleLowerCase("tr") : "saç kesimi";
  return [`Ali yarın 15:00 ${s}`, "şimdi geldi", "yarın kim var", "bugün boşluk var mı"];
}

function helpPage(ctx, services, intro) {
  const ex = examples(ctx, services);
  return page(ctx, "Tek cümleyle randevu", html`<section class="card"><h1>Tam anlayamadım</h1><p>${intro || "Şöyle yazabilirsiniz:"}</p>
${intro ? html`<p>Şöyle yazabilirsiniz:</p>` : ""}
<div class="chips">${ex.map((q) => html`<form method="post" action="/panel/hizli">${csrfField(ctx.csrf)}<input type="hidden" name="q" value="${q}"><button class="chip" type="submit">${q}</button></form>`)}</div>
<p class="muted">Gün (bugün, yarın, cuma, 15 ocak), saat (15:00, üçte, öğleden sonra 3), hizmet ve isterseniz müşteri adı, telefon ve personel adı yazın.</p></section>`);
}

function walkinChips(ctx, services, { name = "", error } = {}) {
  return page(ctx, "Şimdi geldi", html`<section class="card"><h1>Şimdi geldi</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<p>Hangi hizmet? Dokununca randevu şu andan başlayarak takvime yazılır.</p>
<form method="post" action="/panel/simdi-geldi">${csrfField(ctx.csrf)}<input type="hidden" name="name" value="${name}">
<div class="chips">${services.map((s) => html`<button class="chip big" type="submit" name="service_id" value="${s.id}">${s.name}</button>`)}</div></form>
${services.length ? "" : takviEmpty("Önce bir hizmet ekleyin.")}</section>`);
}

function apptLine(a) {
  return html`<li><b>${fmtTime(a.start_ms)}–${fmtTime(a.end_ms)}</b> · ${a.customer_name || a.known_name || "İsimsiz müşteri"} · ${a.service_name}${a.staff_name ? html` · ${a.staff_name}` : ""}</li>`;
}

// ---- İstekler
function createHizliPage({ db, log, normalizePhone }) {
  const services = (bid) => pdb.listServices(db, bid).filter((s) => s.active);
  const staffOf = (bid) => staffMod.listStaff(db, bid, { activeOnly: true });

  function save(r, ctx, p, t, source) {
    const b = ctx.business;
    let key;
    let known = false;
    if (p.phoneIntl) {
      key = pdb.findCustomerKeyByPhone(db, b.id, p.phoneIntl);
      known = !!key;
      key = key || p.phoneIntl;
    } else key = "elle:" + crypto.randomBytes(8).toString("hex");
    const res = booking.tryBook(db, { business: b, service: p.service, startMs: p.startMs, nowMs: t, phone: key, name: p.name || null, staffId: p.staff ? p.staff.id : null, owner: true });
    if (res.error) return res;
    db.prepare("UPDATE appointments SET source = ? WHERE id = ? AND business_id = ?").run(source, res.id, b.id);
    if (p.phoneIntl && !known) db_.upsertCustomer(db, b.id, { key, phone: p.phoneIntl, name: p.name || null }, t);
    if (!p.phoneIntl) pdb.skipReminders(db, res.id, t);
    log(`[${b.name}] Panelden ${source === "simdi" ? "şimdi geldi" : "hızlı"} randevu eklendi: #${res.id}`);
    notify.emit(db, { type: "booked", businessId: b.id, appointmentId: res.id, source: "manual", nowMs: t });
    return res;
  }

  const ERR = {
    gecmis: "Geçmiş bir saate randevu eklenemez.",
    uygun_degil: "Bu saat çalışma saatleri dışında ya da personel o saatte çalışmıyor.",
    kapali: "Hesabınız şu an randevu alamıyor (deneme süresi bitmiş ya da askıda). Abonelik sayfasına bakın.",
  };

  function walkin(r, ctx, { service, staff = null, name = null }, t) {
    const startMs = Math.floor(t / 60000) * 60000;
    const p = { service, staff, name, startMs };
    const res = save(r, ctx, p, t, "simdi");
    if (!res.error) return r.redirect("/panel/randevular?m=simdi_geldi");
    const alt = nearestFree(db, ctx.business, service, startMs, t, staff ? staff.id : null);
    const msg = res.error === "dolu" ? "Şu an boş yer yok." : ERR[res.error] || "Kaydedilemedi.";
    return r.send(res.error === "kapali" ? 403 : 409, page(ctx, "Şimdi geldi", html`<section class="card qcard"><h1>Şimdi geldi</h1><div class="flash err">${msg}${alt.length ? " En yakın boş saatler:" : ""}</div>
<p class="sum">${name || "İsimsiz müşteri"} · ${service.name}</p>${slotButtons(ctx, { ...p, phone: null }, alt, t)}</section>`));
  }

  async function handle(r, ctx, { path, method, body, t }) {
    const b = ctx.business;
    const svcs = services(b.id);

    if (path === "/panel/simdi-geldi") {
      if (method === "GET") return r.send(200, walkinChips(ctx, svcs));
      const sid = intIn(body.service_id, 1, 1e12);
      const service = sid && svcs.find((s) => s.id === sid);
      if (!service) return r.send(400, walkinChips(ctx, svcs, { error: "Lütfen bir hizmet seçin." }));
      return walkin(r, ctx, { service, name: clean(body.name, 80) || null }, t);
    }
    if (method !== "POST") return r.redirect("/panel/randevular");

    if (path === "/panel/hizli") {
      const q = String(body.q || "").slice(0, MAX_LEN);
      const staff = staffOf(b.id);
      const p = parseQuick(q, { services: svcs, staff, nowMs: t });
      // Hizmet kutucuğundan gelindiyse seçilen hizmet (yalnızca bu işletmenin)
      const pick = intIn(body.service_id, 1, 1e12);
      if (pick && svcs.some((s) => s.id === pick) && (p.kind === "book" || p.kind === "walkin")) {
        p.service = svcs.find((s) => s.id === pick);
        if (p.missing) p.missing = p.missing.filter((m) => m !== "hizmet");
      }

      if (p.kind === "walkin") {
        if (!p.service) return r.send(200, walkinChips(ctx, svcs, { name: p.name || "" }));
        return walkin(r, ctx, p, t);
      }
      if (p.kind === "cancel") {
        const day = pdb.listAppointments(db, b.id, p.dayStart, p.dayStart + DAY_MS).filter((a) => a.status === "confirmed" && a.start_ms > t);
        const hits = p.startMs != null ? day.filter((a) => a.start_ms === p.startMs) : day;
        if (hits.length === 1) return r.redirect(`/panel/randevular/${hits[0].id}/iptal`);
        return r.send(200, page(ctx, "Randevu iptali", html`<section class="card"><h1>Hangi randevu iptal edilsin?</h1>
${hits.length
  ? html`<ul class="qlist">${hits.map((a) => html`<li><b>${fmtTime(a.start_ms)}</b> · ${a.customer_name || a.known_name || "İsimsiz müşteri"} · ${a.service_name} <a class="btn danger sm" href="/panel/randevular/${a.id}/iptal">İptal et</a></li>`)}</ul>`
  : html`<p>${dayLabel(p.dayStart + 12 * 3600 * 1000, t)}${p.startMs != null ? " " + fmtTime(p.startMs) : ""} için iptal edilebilecek randevu bulunamadı.</p>`}</section>`));
      }
      if (p.kind === "who") {
        const list = pdb.listAppointments(db, b.id, p.dayStart, p.dayStart + DAY_MS).filter((a) => a.status === "confirmed");
        return r.send(200, page(ctx, "Randevular", html`<section class="card"><h1>${dayLabel(p.dayStart + 12 * 3600 * 1000, t)}: ${list.length} randevu</h1>
${list.length ? html`<ul class="qlist">${list.map(apptLine)}</ul>` : takviEmpty("Bu gün için randevu yok.")}
<div class="actions"><a class="btn ghost" href="/panel/randevular?v=takvim&k=gun&d=${isoDate(p.dayStart + 12 * 3600 * 1000)}">Takvimde gör</a></div></section>`));
      }
      if (p.kind === "free") {
        const rows = svcs.slice(0, 4).map((s) => ({ s, slots: ownerFree(db, b, s, p.dayStart, t) }));
        const iso = isoDate(p.dayStart + 12 * 3600 * 1000);
        return r.send(200, page(ctx, "Boş saatler", html`<section class="card"><h1>${dayLabel(p.dayStart + 12 * 3600 * 1000, t)} boş saatler</h1>
${rows.map(({ s, slots }) => html`<h2>${s.name}</h2>${slots.length
  ? html`<div class="chips">${slots.slice(0, 8).map((ms) => html`<a class="chip" href="/panel/randevular/yeni?service_id=${s.id}&date=${iso}&time=${fmtTime(ms)}">${fmtTime(ms)}</a>`)}</div>`
  : html`<p class="muted">Boş saat yok.</p>`}`)}</section>`));
      }
      if (p.kind === "book") {
        if (p.missing.includes("saat")) return r.send(200, helpPage(ctx, svcs, "Saati anlayamadım. Saati de yazar mısınız? (ör. 15:00, üçte, öğleden sonra 3)"));
        if (!p.service) {
          const opts = p.candidates.length ? p.candidates : svcs;
          return r.send(200, page(ctx, "Hangi hizmet?", html`<section class="card"><h1>Hangi hizmet?</h1><p class="sum">${p.name || "İsimsiz müşteri"} · ${dayLabel(p.startMs, t)} ${fmtTime(p.startMs)}</p>
<form method="post" action="/panel/hizli">${csrfField(ctx.csrf)}<input type="hidden" name="q" value="${q}"><div class="chips">${opts.map((s) => html`<button class="chip" type="submit" name="service_id" value="${s.id}">${s.name}</button>`)}</div></form></section>`));
        }
        const state = precheck(db, b, p.service, p.startMs, p.staff ? p.staff.id : null, t);
        return r.send(200, page(ctx, "Randevuyu onayla", confirmCard(ctx, p, { t, state: state === "ok" ? null : state, db })));
      }
      return r.send(200, helpPage(ctx, svcs));
    }

    if (path === "/panel/hizli/kaydet") {
      const sid = intIn(body.service_id, 1, 1e12);
      const service = sid && svcs.find((s) => s.id === sid);
      const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(body.date || ""));
      const tm = String(body.time || "");
      const bad = (msg) => r.send(400, page(ctx, "Randevu eklenemedi", html`<section class="card"><h1>Randevu eklenemedi</h1><div class="flash err">${msg}</div><div class="actions"><a class="btn ghost" href="/panel/randevular/yeni">Formla ekle</a></div></section>`));
      if (!service) return bad("Lütfen bir hizmet seçin.");
      if (!dm || !HHMM.test(tm)) return bad("Tarih ya da saat geçersiz.");
      let staff = null;
      if (String(body.staff_id || "") !== "") {
        const stid = intIn(body.staff_id, 1, 1e12);
        staff = staffOf(b.id).find((s) => s.id === stid) || null;
        if (!staff) return bad("Lütfen listeden bir personel seçin.");
      }
      const name = clean(body.name, 80) || null;
      const ph = normalizePhone(clean(body.phone, 20));
      if (ph.error) return bad(ph.error);
      const startMs = localToMs(+dm[1], +dm[2], +dm[3], tm);
      if (localParts(startMs).day !== +dm[3]) return bad("Tarih geçersiz.");
      const p = { service, staff, name, phone: clean(body.phone, 20) || null, phoneIntl: ph.phone, startMs };
      if (ph.phone && body.bilgi !== "1") {
        return r.send(400, page(ctx, "Randevuyu onayla", confirmCard(ctx, p, { t, db, error: "Telefon girdiğiniz için müşteriye WhatsApp bildirimi hakkında bilgi verildiğini işaretleyin." })));
      }
      const res = save(r, ctx, p, t, "panel");
      if (res.error === "dolu") return r.send(409, page(ctx, "Randevuyu onayla", confirmCard(ctx, p, { t, db, state: "dolu" })));
      if (res.error) return r.send(res.error === "kapali" ? 403 : 400, page(ctx, "Randevu eklenemedi", html`<section class="card"><h1>Randevu eklenemedi</h1><div class="flash err">${ERR[res.error] || "Kaydedilemedi."}</div></section>`));
      if (!ph.phone) return r.redirect("/panel/randevular?m=eklendi");
      const text = `Merhaba${name ? " " + name : ""}, ${b.name} randevunuz ${fmtDate(startMs)} ${fmtTime(startMs)} için kaydedildi. Görüşmek üzere!`;
      const wa = `https://wa.me/${ph.phone}?text=${encodeURIComponent(text)}`;
      return r.send(200, page(ctx, "Randevu eklendi", html`<section class="card qcard"><h1>Randevu eklendi ✅</h1><p class="sum">${summary(p, t)}</p>
<p>Müşteriye otomatik mesaj gönderilmedi. Onay mesajını kendi telefonunuzdan göndermek için:</p>
<div class="actions"><a class="btn accent" href="${wa}" target="_blank" rel="noopener">Onay mesajını WhatsApp'tan gönder</a><a class="btn ghost" href="/panel/randevular">Randevulara dön</a></div></section>`));
    }
    return r.redirect("/panel/randevular");
  }

  return { handle };
}

module.exports = { createHizliPage, precheck, nearestFree };
