// Panel: /panel/personel — personel ekleme/düzenleme, aktif/pasif, yapabildiği hizmetler,
// kendi çalışma saatleri, izin günleri ve "Müşteriye personel seçtir" ayarı.
// Her sorgu giriş yapan işletmeyle sınırlıdır; POST'larda CSRF router'da kontrol edilir; çıktılar html`` ile kaçışlanır.
const staffMod = require("../staff");
const pdb = require("./db");
const nlu = require("../nlu");
const { html, raw, layout, csrfField, GUNLER, DAY_ORDER, takviEmpty } = require("./views");
const { localParts, startOfLocalDay } = require("../time");

const NAME_MAX = 40;
const DESC_MAX = 40;
const MAX_DATES = 100;
const FLASH = {
  personel_eklendi: "Personel eklendi.",
  personel_guncellendi: "Personel güncellendi.",
  personel_durum: "Personel durumu güncellendi.",
  personel_pasif_randevulu:
    "Personel pasif yapıldı, ancak gelecekte randevuları var. Bu randevular iptal edilmedi ve takvimde görünmeye devam ediyor; gerekirse müşterileri arayıp randevuları iptal edin ya da yeniden planlayın.",
  personel_ayar: "Personel ayarları kaydedildi.",
  personel_giris_kaldirildi: "Personelin panel girişi kaldırıldı, açık oturumları kapatıldı.",
};
const personelGiris = require("./personel-giris");

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max + 1);
const pad = (n) => String(n).padStart(2, "0");
const isoOf = (y, mo, d) => `${y}-${pad(mo)}-${pad(d)}`;
const displayDate = (iso) => {
  const [y, mo, d] = iso.split("-");
  return `${d}.${mo}.${y}`;
};
function validYmd(y, mo, d) {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// "24.12.2026", "24/12/2026", "2026-12-24" -> "2026-12-24"; geçmiş tarihler atılır
function parseDates(text, nowMs) {
  const todayIso = (() => {
    const p = localParts(startOfLocalDay(nowMs) + 12 * 3600 * 1000);
    return isoOf(p.year, p.month, p.day);
  })();
  const out = new Set();
  for (const tok of String(text || "").split(/[\s,;]+/).filter(Boolean)) {
    let m, y, mo, d;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(tok))) [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(tok))) [d, mo, y] = [+m[1], +m[2], +m[3]];
    else return { error: `"${tok.slice(0, 20)}" geçerli bir tarih değil. Örnek: 24.12.2026` };
    if (!validYmd(y, mo, d)) return { error: `"${tok.slice(0, 20)}" geçerli bir tarih değil. Örnek: 24.12.2026` };
    const iso = isoOf(y, mo, d);
    if (iso >= todayIso) out.add(iso);
  }
  if (out.size > MAX_DATES) return { error: `En fazla ${MAX_DATES} izin tarihi girilebilir.` };
  return { dates: [...out].sort() };
}

// Personelin kendi saatleri işletmenin o günkü saatlerinin içinde mi? Değilse ilk hatayı döndürür.
// Her personel aralığı işletmenin tek bir aralığına sığmalı (öğle arası gibi boşluklara taşamaz).
const showClose = (v) => (v === "24:00" ? "24:00" : v);
function hoursOutsideBusiness(staffHours, businessHours) {
  for (const d of DAY_ORDER) {
    const mine = (staffHours && staffHours[String(d)]) || [];
    if (!mine.length) continue;
    const biz = (businessHours && businessHours[String(d)]) || [];
    if (!biz.length) return `${GUNLER[d]}: işletme bu gün kapalı. Personelin bu günkü saatini "Kapalı" yapın ya da önce işletmenin çalışma saatlerini değiştirin.`;
    const fits = mine.every(([o, c]) => biz.some(([bo, bc]) => o >= bo && c <= bc));
    if (!fits) {
      const list = biz.map(([bo, bc]) => `${bo}–${showClose(bc)}`).join(", ");
      return `${GUNLER[d]}: personelin saatleri işletmenin çalışma saatleri içinde olmalı (${list}).`;
    }
  }
  return null;
}

function validate(db, business, body, { currentId = null, nowMs, parseHoursForm }) {
  const services = pdb.listServices(db, business.id);
  const values = {
    name: clean(body.name, NAME_MAX),
    description: clean(body.description, DESC_MAX),
    sort: String(body.sort ?? "").trim() || "0",
    own_hours: body.own_hours === "1",
    serviceIds: services.filter((s) => body[`svc_${s.id}`] === "1").map((s) => s.id),
    offWeekdays: [0, 1, 2, 3, 4, 5, 6].filter((d) => body[`off_${d}`] === "1"),
    off_dates: String(body.off_dates ?? "").slice(0, 2000),
    gender: body.gender === "kadin" || body.gender === "erkek" ? body.gender : "",
  };
  const hp = parseHoursForm(body);
  values.hoursForm = hp.form;
  const fail = (error) => ({ values, error });
  if (!values.name) return fail("Personel adı boş olamaz.");
  if (values.name.length > NAME_MAX) return fail(`Personel adı en fazla ${NAME_MAX} karakter olabilir.`);
  const key = nlu.key(values.name);
  const dup = staffMod.listStaff(db, business.id).some((s) => s.id !== currentId && nlu.key(s.name) === key);
  if (dup) return fail("Bu isimde bir personel zaten var. Karışmaması için farklı bir isim yazın (ör. soyadının baş harfiyle).");
  if (values.description.length > DESC_MAX) return fail(`Açıklama en fazla ${DESC_MAX} karakter olabilir.`);
  if (!/^\d{1,3}$/.test(values.sort)) return fail("Sıra 0 ile 999 arasında bir tam sayı olmalı.");
  if (values.own_hours && hp.error) return fail(hp.error);
  if (values.own_hours) {
    const outside = hoursOutsideBusiness(hp.hours, business.hours);
    if (outside) return fail(outside);
  }
  const pd = parseDates(values.off_dates, nowMs);
  if (pd.error) return fail(pd.error);
  return {
    values,
    staff: {
      name: values.name,
      description: values.description || null,
      sort: Number(values.sort),
      hours: values.own_hours ? hp.hours : null,
      offWeekdays: values.offWeekdays,
      offDates: pd.dates,
      serviceIds: values.serviceIds,
    },
  };
}

// ---- Sayfalar
function listPage(ctx, { db, settingsValues, settingsError }) {
  const b = ctx.business;
  const list = staffMod.listStaff(db, b.id);
  const services = pdb.listServices(db, b.id);
  const svcName = new Map(services.map((s) => [s.id, s.name]));
  const st = settingsValues || staffMod.getSettings(db, b.id);
  const def = staffMod.defaultQuestion(b.sector);
  const activeCount = list.filter((s) => s.active).length;
  const body = html`<h1>Personel</h1>
<p class="muted">Personel eklerseniz her personelin takvimi ayrı tutulur: aynı saatte farklı personele ayrı randevu alınabilir. Personel eklemezseniz tek takvim kullanılır.</p>
${b.sector === "halisaha" ? html`<p class="muted">Halı saha: her sahanızı buraya ayrı kayıt olarak ekleyin (ör. Saha 1, Kapalı saha). Bot müşteriye hangi sahayı istediğini sorar.</p>` : ""}
${list.length
  ? html`<ul class="list">${list.map((s) => {
      const ids = staffMod.serviceIdsOf(db, s.id);
      const svc = ids.length ? ids.map((id) => svcName.get(id)).filter(Boolean).join(", ") : "Tüm hizmetler";
      const offs = [
        s.hours ? "Kendi çalışma saatleri" : "İşletme saatleri",
        ...(s.offWeekdays.length ? [`Haftalık izin: ${DAY_ORDER.filter((d) => s.offWeekdays.includes(d)).map((d) => GUNLER[d]).join(", ")}`] : []),
        ...(s.offDates.length ? [`${s.offDates.length} izin tarihi`] : []),
      ].join(" · ");
      const acc = personelGiris.accountOf(db, ctx.business.id, s.id);
      const login = acc
        ? html`<div class="muted">Panel girişi: ${acc.email} <form method="post" action="/panel/personel/${s.id}/giris-kaldir" style="display:inline">${csrfField(ctx.csrf)}<button class="linkbtn" type="submit">Girişi kaldır</button></form></div>`
        : s.active ? html`<div><form method="post" action="/panel/personel/${s.id}/davet" style="display:inline">${csrfField(ctx.csrf)}<button class="linkbtn" type="submit">Panel girişi daveti oluştur</button></form></div>` : "";
      return html`<li class="card svc"><div><b>${s.name}</b>${s.description ? html` <span class="muted">(${s.description})</span>` : ""} ${s.active ? "" : html`<span class="badge pas">Pasif</span>`}<div class="muted">${svc}</div><div class="muted">${offs}</div>${login}</div>
<div class="row" style="flex:0 0 auto"><a class="btn ghost sm" href="/panel/personel/${s.id}">Düzenle</a>
<form method="post" action="/panel/personel/${s.id}/durum">${csrfField(ctx.csrf)}<input type="hidden" name="active" value="${s.active ? "0" : "1"}"><button class="btn sm${raw(s.active ? " ghost" : "")}" type="submit">${s.active ? "Pasif yap" : "Aktif yap"}</button></form></div></li>`;
    })}</ul>`
  : takviEmpty("Henüz personel yok. Ekibiniz varsa aşağıdaki düğmeyle Personel ekleyin; tek başınıza çalışıyorsanız gerekmez.")}
<div class="actions"><a class="btn accent" href="/panel/personel/yeni" data-takvi="personel-ekle">+ Personel ekle</a></div>
<h2>Müşteriye personel seçtirme</h2>
${settingsError ? html`<div class="flash err">${settingsError}</div>` : ""}
<form class="card" method="post" action="/panel/personel/ayarlar">${csrfField(ctx.csrf)}
<label class="check"><input type="checkbox" name="ask_customer" value="1"${raw(st.askCustomer ? " checked" : "")}> Müşteriye personel seçtir</label>
<p class="muted">Kapalıyken bot personel sormaz; randevu o saatte boş olan ve o hizmeti yapan bir personele otomatik verilir. Açıkken bot müşteriye sorar (en az 2 aktif personel varsa). Şu an ${activeCount} aktif personel var.</p>
<label for="question">Botun soracağı soru (boş bırakırsanız varsayılan kullanılır)</label>
<input id="question" type="text" name="question" value="${st.question || ""}" maxlength="${staffMod.QUESTION_MAX}" placeholder="${def}">
<p class="muted">Varsayılan: ${def} Altında personel listesi ve "Farketmez" seçeneği gösterilir.</p>
<button class="btn block" type="submit">Kaydet</button></form>`;
  return layout({ ...ctx, active: "personel" }, "Personel", body);
}

function formPage(ctx, { db, id, values, error, hoursToForm }) {
  const b = ctx.business;
  const services = pdb.listServices(db, b.id).filter((s) => s.active || values.serviceIds.includes(s.id));
  const form = values.hoursForm || hoursToForm(b.hours);
  const action = id ? `/panel/personel/${id}` : "/panel/personel/yeni";
  const title = id ? "Personeli düzenle" : "Personel ekle";
  const body = html`<h1>${title}</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="${action}">${csrfField(ctx.csrf)}
<label for="name">Ad</label><input id="name" type="text" name="name" value="${values.name || ""}" maxlength="${NAME_MAX}" required placeholder="ör. Ahmet">
<p class="muted">Müşteriye bu ad gösterilir. Unvan yazmanıza gerek yok.</p>
<label for="description">Kısa açıklama (isteğe bağlı, ör. Kadın saç, Ortodonti)</label><input id="description" type="text" name="description" value="${values.description || ""}" maxlength="${DESC_MAX}">
<label for="sort">Sıra</label><input id="sort" type="number" name="sort" value="${values.sort ?? 0}" min="0" max="999">
${require("../guzellik").enabled(b) ? html`<label for="gender">Uzman cinsiyeti (isteğe bağlı)</label><select id="gender" name="gender"><option value="">Belirtilmedi</option><option value="kadin"${raw(values.gender === "kadin" ? " selected" : "")}>Kadın</option><option value="erkek"${raw(values.gender === "erkek" ? " selected" : "")}>Erkek</option></select>
<p class="muted">"Uzman cinsiyeti tercihi" açıksa müşteri kadın ya da erkek uzman seçebilir.</p>` : ""}
<h2>Yapabildiği hizmetler</h2>
<p class="muted">Hiçbirini işaretlemezseniz tüm hizmetleri yapar.</p>
${services.length
  ? services.map((s) => html`<label class="check"><input type="checkbox" name="svc_${s.id}" value="1"${raw(values.serviceIds.includes(s.id) ? " checked" : "")}> ${s.name}</label>`)
  : html`<p class="muted">Henüz hizmet yok.</p>`}
<h2>Çalışma saatleri</h2>
<label class="check"><input type="checkbox" name="own_hours" value="1"${raw(values.own_hours ? " checked" : "")}> Bu personelin kendi çalışma saatleri var</label>
<p class="muted">İşaretlemezseniz işletmenin çalışma saatleri geçerli olur ve aşağıdaki saatler kullanılmaz.</p>
${DAY_ORDER.map((d) => {
  const f = form[d];
  return html`<div class="day"><div class="svc"><b>${GUNLER[d]}</b><label class="check" style="margin:0"><input type="checkbox" name="closed_${d}" value="1"${raw(f.closed ? " checked" : "")}> Kapalı</label></div>
<div class="r"><input type="time" name="a1_${d}" value="${f.a1}" aria-label="${GUNLER[d]} başlangıç"> – <input type="time" name="b1_${d}" value="${f.b1}" aria-label="${GUNLER[d]} bitiş"></div>
<div class="r"><input type="time" name="a2_${d}" value="${f.a2}" aria-label="${GUNLER[d]} 2. aralık başlangıç"> – <input type="time" name="b2_${d}" value="${f.b2}" aria-label="${GUNLER[d]} 2. aralık bitiş"></div></div>`;
})}
<h2>İzin günleri</h2>
<p class="muted">Haftalık izin günü:</p>
${DAY_ORDER.map((d) => html`<label class="check"><input type="checkbox" name="off_${d}" value="1"${raw(values.offWeekdays.includes(d) ? " checked" : "")}> ${GUNLER[d]}</label>`)}
<label for="off_dates">İzinli olduğu tarihler (her satıra bir tarih, ör. 24.12.2026)</label>
<textarea id="off_dates" name="off_dates" rows="4">${values.off_dates || ""}</textarea>
<div class="actions"><button class="btn" type="submit">Kaydet</button><a class="btn ghost" href="/panel/personel">Vazgeç</a></div></form>`;
  return layout({ ...ctx, active: "personel" }, title, body);
}

function valuesFromStaff(db, s, hoursToForm) {
  return {
    name: s.name,
    description: s.description || "",
    sort: String(s.sort),
    own_hours: !!s.hours,
    hoursForm: s.hours ? hoursToForm(s.hours) : null,
    serviceIds: staffMod.serviceIdsOf(db, s.id),
    offWeekdays: s.offWeekdays,
    off_dates: s.offDates.map(displayDate).join("\n"),
    gender: s.gender || "",
  };
}

const notFound = (r, views) =>
  r.send(404, views.messagePage("Bulunamadı", "Personel bulunamadı.", { href: "/panel/personel", label: "Personele dön" }));

// Router'dan çağrılır. helpers: { parseHoursForm, hoursToForm, views }
function handle(r, ctx, { db, path, method, body, t, helpers }) {
  const b = ctx.business;
  const { parseHoursForm, hoursToForm, views } = helpers;
  let mm;
  if (path === "/panel/personel" && method === "GET") return r.send(200, listPage(ctx, { db }));

  if (path === "/panel/personel/ayarlar" && method === "POST") {
    const question = clean(body.question, staffMod.QUESTION_MAX);
    const askCustomer = body.ask_customer === "1";
    if (question.length > staffMod.QUESTION_MAX) {
      return r.send(400, listPage(ctx, { db, settingsValues: { askCustomer, question }, settingsError: `Soru en fazla ${staffMod.QUESTION_MAX} karakter olabilir.` }));
    }
    staffMod.saveSettings(db, b.id, { askCustomer, question }, t);
    return r.redirect("/panel/personel?m=personel_ayar");
  }

  if (path === "/panel/personel/yeni") {
    const empty = { name: "", description: "", sort: "0", own_hours: false, serviceIds: [], offWeekdays: [], off_dates: "" };
    if (method === "GET") return r.send(200, formPage(ctx, { db, values: empty, hoursToForm }));
    const v = validate(db, b, body, { nowMs: t, parseHoursForm });
    if (v.error) return r.send(400, formPage(ctx, { db, values: v.values, error: v.error, hoursToForm }));
    const newId = staffMod.addStaff(db, b.id, v.staff, t);
    if (require("../guzellik").enabled(b)) require("../guzellik").setStaffGender(db, b.id, newId, v.values.gender);
    return r.redirect("/panel/personel?m=personel_eklendi");
  }

  if ((mm = /^\/panel\/personel\/(\d{1,12})$/.exec(path))) {
    const s = staffMod.getStaff(db, b.id, Number(mm[1]));
    if (!s) return notFound(r, views);
    if (method === "GET") return r.send(200, formPage(ctx, { db, id: s.id, values: valuesFromStaff(db, s, hoursToForm), hoursToForm }));
    const v = validate(db, b, body, { currentId: s.id, nowMs: t, parseHoursForm });
    if (v.error) return r.send(400, formPage(ctx, { db, id: s.id, values: v.values, error: v.error, hoursToForm }));
    staffMod.updateStaff(db, b.id, s.id, v.staff);
    if (require("../guzellik").enabled(b)) require("../guzellik").setStaffGender(db, b.id, s.id, v.values.gender);
    return r.redirect("/panel/personel?m=personel_guncellendi");
  }

  // Personel girişi daveti: tek kullanımlık bağlantı (72 saat); personel yalnızca kendi takvimini görür
  if ((mm = /^\/panel\/personel\/(\d{1,12})\/davet$/.exec(path)) && method === "POST") {
    const s = staffMod.getStaff(db, b.id, Number(mm[1]));
    if (!s || !s.active) return notFound(r, views);
    const { token, expiresMs } = personelGiris.issueInvite(db, b.id, s.id, t);
    const link = `${helpers.base || ""}/panel/personel-davet?t=${token}`;
    const wa = `https://wa.me/?text=${encodeURIComponent(`Merhaba ${s.name}, ${b.name} randevu paneline giriş için bağlantın: ${link}`)}`;
    const body2 = html`<h1>${s.name} · panel girişi daveti</h1>
<div class="card"><p>Bu bağlantıyı ${s.name} ile paylaşın. ${s.name} bağlantıyı açıp e-posta ve şifresini belirleyince yalnızca kendi takvimini görür; ayarları, diğer personelin randevularını ve telefon numaralarını göremez.</p>
<div class="linkbox" style="word-break:break-all;background:#F4F8F9;border-radius:10px;padding:10px">${link}</div>
<p class="muted">72 saat geçerli, tek kullanımlık. Sayfadan çıkınca tekrar gösterilmez; gerekirse yeni davet oluşturun.</p>
<div class="actions"><a class="btn" href="${wa}" target="_blank" rel="noopener">WhatsApp'tan gönder</a><a class="btn ghost" href="/panel/personel">Personele dön</a></div></div>`;
    return r.send(200, layout({ ...ctx, active: "personel" }, "Panel girişi daveti", body2));
  }
  if ((mm = /^\/panel\/personel\/(\d{1,12})\/giris-kaldir$/.exec(path)) && method === "POST") {
    const s = staffMod.getStaff(db, b.id, Number(mm[1]));
    if (!s) return notFound(r, views);
    personelGiris.removeAccount(db, b.id, s.id);
    return r.redirect("/panel/personel?m=personel_giris_kaldirildi");
  }

  if ((mm = /^\/panel\/personel\/(\d{1,12})\/durum$/.exec(path)) && method === "POST") {
    const s = staffMod.getStaff(db, b.id, Number(mm[1]));
    if (!s) return notFound(r, views);
    const active = body.active === "1";
    staffMod.setStaffActive(db, b.id, s.id, active);
    // Pasif yapılan personelin gelecek randevuları sessizce sahipsiz kalmasın: işletme uyarılır
    const future = !active && db.prepare("SELECT 1 FROM appointments WHERE business_id = ? AND staff_id = ? AND status = 'confirmed' AND start_ms > ? LIMIT 1").get(b.id, s.id, t);
    return r.redirect(`/panel/personel?m=${future ? "personel_pasif_randevulu" : "personel_durum"}`);
  }

  return r.send(404, views.messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/personel", label: "Personele dön" }));
}

module.exports = { handle, FLASH, parseDates, hoursOutsideBusiness };
