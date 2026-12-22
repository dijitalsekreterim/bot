// Panel: güzellik merkezi özellikleri. /panel/guzellik (aç / kapat, sadece kadın müşteri, uzman cinsiyeti tercihi),
// /panel/kaynaklar (cihaz / oda, bakım, atış sayıları, kaynağa göre haftalık randevular),
// /panel/hizmetler/:id/bolgeler (bölge seçmeli hizmetin bölgeleri), /panel/paketler (seans paketi sat, seansı yaklaşanlar),
// randevu ayrıntısında cihaz atış kaydı, müşteri kartında paket ve seans geçmişi.
// JavaScript gerekmez; her sorgu giriş yapan işletmeyle sınırlıdır. Sağlık bilgisi alanı yoktur.
const g = require("../guzellik");
const pdb = require("./db");
const kasa = require("../kasa");
const { html, raw, layout, csrfField, takviEmpty } = require("./views");
const { DAY_MS, startOfLocalDay, fmtTime, fmtDate } = require("../time");
const { clean, intIn } = require("./forms");

const PATHS = /^\/panel\/(guzellik|kaynaklar(\/\d{1,12}(\/(sil|bakim|ayar))?|\/ekle)?|paketler(\/ekle|\/\d{1,12}\/sil)?|hizmetler\/\d{1,12}\/bolgeler(\/ekle|\/sablon|\/\d{1,12}\/sil)?|randevular\/\d{1,12}\/atis)$/;

const FLASH = {
  g_guzellik: "Güzellik merkezi ayarları kaydedildi.",
  g_kaynak_eklendi: "Kaynak eklendi.",
  g_kaynak_silindi: "Kaynak kaldırıldı. Eski randevular korunur.",
  g_bakim: "Bakım kaydedildi, atış sayacı sıfırlandı.",
  g_bakim_ayar: "Bakım aralığı kaydedildi.",
  g_bolge_eklendi: "Bölge eklendi.",
  g_bolge_silindi: "Bölge kaldırıldı.",
  g_sablon: "Lazer bölgeleri eklendi. Süre ve fiyatları kendinize göre düzenleyebilirsiniz.",
  g_paket_eklendi: "Paket kaydedildi.",
  g_paket_silindi: "Paket kaldırıldı.",
  g_atis: "Seans kaydı kaydedildi.",
  g_hata: "Bilgiler geçersiz, lütfen kontrol edin.",
};

const CSS = html`<style>.rows{list-style:none;padding:0;margin:0}.rows li{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid #DCE7EA}
.rows form{margin:0}.warn{background:#FFF4E5;border:1px solid #F5B971;border-radius:10px;padding:10px;margin:8px 0}</style>`;

const offPage = (ctx) =>
  layout({ ...ctx, active: "ayarlar" }, "Güzellik merkezi", html`<div class="card"><p>Bu özellik kapalı.</p><a class="btn" href="/panel/guzellik">Güzellik merkezi özelliklerini aç</a></div>`);

function settingsPage(ctx) {
  const b = ctx.business;
  const chk = (v) => raw(Number(v) === 1 ? " checked" : "");
  const body = html`${CSS}<h1>Güzellik merkezi özellikleri</h1>
<form class="card" method="post" action="/panel/guzellik">${csrfField(ctx.csrf)}
<label class="check"><input type="checkbox" name="on" value="1"${chk(b.guzellik_on)}> Güzellik merkezi özelliklerini kullan</label>
<p class="muted">Cihaz / oda, bölge seçmeli hizmet (ör. lazer), seans paketleri, randevu öncesi ve sonrası bilgi, cihaz atış kaydı. Kapalıyken bot ve panel bugünkü gibi çalışır.</p>
<label class="check"><input type="checkbox" name="kadin" value="1"${chk(b.sadece_kadin)}> Sadece kadın müşteri kabul ediyoruz</label>
<p class="muted">Bot randevu başında ve sorulduğunda bunu nazikçe belirtir.</p>
<label class="check"><input type="checkbox" name="cinsiyet" value="1"${chk(b.uzman_cinsiyet)}> Müşteri kadın ya da erkek uzman seçebilsin</label>
<p class="muted">Personel sayfasında uzmanların cinsiyetini işaretleyin. İki cinsiyetten de uzman varsa bot sorar.</p>
<button class="btn block" type="submit">Kaydet</button></form>
${Number(b.guzellik_on) === 1 ? html`<div class="actions"><a class="btn ghost" href="/panel/kaynaklar">Cihaz / oda</a><a class="btn ghost" href="/panel/paketler">Paketler</a><a class="btn ghost" href="/panel/hizmetler">Hizmetler ve bölgeler</a></div>` : ""}`;
  return layout({ ...ctx, active: "ayarlar" }, "Güzellik merkezi", body);
}

function resourcesPage(ctx, { db, t, error }) {
  const list = g.listResources(db, ctx.business.id);
  const body = html`${CSS}<h1>Cihaz / oda</h1>
<p class="muted">Bir hizmet cihaz ya da oda gerektiriyorsa, uzman boş olsa bile o cihaz / oda doluyken randevu verilmez. Hizmete bağlamak için hizmeti düzenleyin.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${list.length
  ? html`<ul class="list">${list.map((r) => {
      const st = r.type === "cihaz" ? g.deviceStats(db, ctx.business.id, r, t) : null;
      return html`<li class="card"><div><b><a href="/panel/kaynaklar/${r.id}">${r.name}</a></b> <span class="muted">${g.RESOURCE_TYPES[r.type]} · ${r.count} adet</span>
${st ? html`<div class="muted">Bu ay ${st.month.toLocaleString("tr-TR")} atış · son bakımdan beri ${st.since.toLocaleString("tr-TR")}</div>` : ""}
${st && st.maintDue ? html`<div class="warn" role="status">Bakım zamanı: her ${r.maint_every.toLocaleString("tr-TR")} atışta bir bakım ayarlı.</div>` : ""}</div></li>`;
    })}</ul>`
  : takviEmpty("Henüz cihaz ya da oda eklenmemiş.")}
<form class="card" method="post" action="/panel/kaynaklar/ekle">${csrfField(ctx.csrf)}<h2>Ekle</h2>
<label for="name">Ad</label><input id="name" type="text" name="name" maxlength="40" placeholder="Örn. Lazer cihazı, Kabin 1" required>
<div class="row"><div><label for="type">Tür</label><select id="type" name="type"><option value="cihaz">Cihaz</option><option value="oda">Oda / kabin</option></select></div>
<div><label for="count">Adet</label><input id="count" type="number" name="count" min="1" max="10" value="1"></div></div>
<button class="btn block" type="submit">Ekle</button></form>`;
  return layout({ ...ctx, active: "kaynaklar" }, "Cihaz / oda", body);
}

function resourcePage(ctx, { db, r, t }) {
  const st = r.type === "cihaz" ? g.deviceStats(db, ctx.business.id, r, t) : null;
  const today = startOfLocalDay(t);
  const appts = db
    .prepare(
      `SELECT a.*, s.name AS service_name, st.name AS staff_name FROM appointments a JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.resource_id = ?
       JOIN services s ON s.id = a.service_id LEFT JOIN staff st ON st.id = a.staff_id AND st.business_id = a.business_id
       WHERE a.business_id = ? AND a.status = 'confirmed' AND a.start_ms >= ? AND a.start_ms < ? ORDER BY a.start_ms`
    )
    .all(r.id, ctx.business.id, today, today + 7 * DAY_MS);
  const days = [];
  for (const a of appts) {
    const d = startOfLocalDay(a.start_ms);
    if (!days.length || days[days.length - 1].d !== d) days.push({ d, items: [] });
    days[days.length - 1].items.push(a);
  }
  const body = html`${CSS}<h1>${r.name}</h1><p class="muted">${g.RESOURCE_TYPES[r.type]} · ${r.count} adet</p>
${st ? html`<div class="card"><p>Bu ay <b>${st.month.toLocaleString("tr-TR")}</b> atış · toplam ${st.total.toLocaleString("tr-TR")} · son bakımdan beri ${st.since.toLocaleString("tr-TR")}</p>
${st.maintDue ? html`<div class="warn" role="status">Bakım zamanı geldi.</div>` : ""}
<form method="post" action="/panel/kaynaklar/${r.id}/ayar">${csrfField(ctx.csrf)}<label for="every">Bakım aralığı (atış, boş: yok)</label><div class="row"><input id="every" type="number" name="every" min="1000" max="10000000" step="1000" value="${r.maint_every ?? ""}" placeholder="Örn. 100000"><button class="btn" type="submit">Kaydet</button></div></form>
<form method="post" action="/panel/kaynaklar/${r.id}/bakim">${csrfField(ctx.csrf)}<button class="btn ghost" type="submit">Bakım yapıldı (sayacı sıfırla)</button></form>
<p class="muted">Bu uyarı yalnızca panelde size görünür.</p></div>` : ""}
<h2>Önümüzdeki 7 gün</h2>
${days.length ? days.map((x) => html`<div class="card"><b>${fmtDate(x.d + 12 * 3600 * 1000)}</b><ul class="rows">${x.items.map((a) => html`<li><a href="/panel/randevular/${a.id}">${fmtTime(a.start_ms)}–${fmtTime(a.end_ms)}</a><span>${a.service_name}${a.staff_name ? ` · ${a.staff_name}` : ""}</span></li>`)}</ul></div>`) : html`<p class="muted">Bu kaynakla randevu yok.</p>`}
<form method="post" action="/panel/kaynaklar/${r.id}/sil">${csrfField(ctx.csrf)}<button class="btn ghost" type="submit">Bu kaynağı kaldır</button></form>
<p><a href="/panel/kaynaklar">← Cihaz / oda</a></p>`;
  return layout({ ...ctx, active: "kaynaklar" }, r.name, body);
}

function regionsPage(ctx, { db, svc, error }) {
  const list = g.listRegions(db, ctx.business.id, svc.id);
  const body = html`${CSS}<h1>${svc.name}: bölgeler</h1>
<p class="muted">Müşteri birden fazla bölge seçebilir; süre bölgelerin toplamı${Number(svc.setup_min) ? ` + ${svc.setup_min} dk hazırlık` : ""}, fiyat toplamı gösterilir.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${list.length
  ? html`<ul class="rows card">${list.map((r) => html`<li><span><b>${r.name}</b> <span class="muted">${r.minutes} dk${r.price_text ? ` · ${r.price_text}` : ""}</span></span><form method="post" action="/panel/hizmetler/${svc.id}/bolgeler/${r.id}/sil">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit">Kaldır</button></form></li>`)}</ul>`
  : takviEmpty("Henüz bölge yok. Lazer için hazır listeyi ekleyebilirsiniz.")}
<form class="card" method="post" action="/panel/hizmetler/${svc.id}/bolgeler/ekle">${csrfField(ctx.csrf)}<h2>Bölge ekle</h2>
<label for="name">Bölge adı</label><input id="name" type="text" name="name" maxlength="30" required>
<div class="row"><div><label for="minutes">Süre (dk)</label><input id="minutes" type="number" name="minutes" min="5" max="240" value="15"></div>
<div><label for="price_text">Fiyat (isteğe bağlı)</label><input id="price_text" type="text" name="price_text" maxlength="30" placeholder="Örn. 400 TL"></div></div>
<button class="btn block" type="submit">Ekle</button></form>
<form method="post" action="/panel/hizmetler/${svc.id}/bolgeler/sablon">${csrfField(ctx.csrf)}<button class="btn ghost" type="submit">Lazer bölgelerini ekle (Dudak üstü, Koltuk altı, Tüm bacak…)</button></form>
<p><a href="/panel/hizmetler/${svc.id}">← Hizmete dön</a></p>`;
  return layout({ ...ctx, active: "hizmetler" }, "Bölgeler", body);
}

function packagesPage(ctx, { db, t, error, values = {} }) {
  const bid = ctx.business.id;
  const services = pdb.listServices(db, bid).filter((s) => s.active);
  const list = g.listPackages(db, bid);
  const due = g.packagesDue(db, bid, t);
  const waFor = (p) => {
    const to = /^\d{10,15}$/.test(p.customer_key) ? p.customer_key : null;
    return to ? `https://wa.me/${to}?text=${encodeURIComponent(g.dueMessage(ctx.business.name, p))}` : null;
  };
  const body = html`${CSS}<h1>Seans paketleri</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<div class="card"><h2>Seansı yaklaşanlar</h2>
${due.length
  ? html`<ul class="rows">${due.map((p) => { const wa = waFor(p); return html`<li><span><b>${p.customer_name || "Müşteri"}</b> · ${p.service_name}<br><span class="muted">${g.remainingText(p)} · sıradaki: ${fmtDate(p.due_ms)}${g.dueSent(db, p) ? " · mesaj gönderildi" : ""}</span></span>${wa ? html`<a class="btn ghost sm" href="${wa}" target="_blank" rel="noopener">WhatsApp'tan yaz</a>` : ""}</li>`; })}</ul>`
  : html`<p class="muted">Şu an seansı yaklaşan paket yok.</p>`}
<p class="muted">Müşteri son 24 saatte yazdıysa bot bir kez hatırlatır; yazmadıysa onaylı şablon girilmeden mesaj gönderilmez, bu listeden siz yazabilirsiniz.</p></div>
<form class="card" method="post" action="/panel/paketler/ekle">${csrfField(ctx.csrf)}<h2>Paket sat</h2>
<label for="phone">Müşteri telefonu</label><input id="phone" type="tel" name="phone" value="${values.phone || ""}" maxlength="20" placeholder="05XX XXX XX XX" required>
<label for="name">Müşteri adı</label><input id="name" type="text" name="name" value="${values.name || ""}" maxlength="60">
<label for="service_id">Hizmet</label><select id="service_id" name="service_id">${services.map((s) => html`<option value="${s.id}"${raw(String(values.service_id) === String(s.id) ? " selected" : "")}>${s.name}</option>`)}</select>
<div class="row"><div><label for="total">Seans sayısı</label><input id="total" type="number" name="total" min="1" max="50" value="${values.total || 8}"></div>
<div><label for="interval_weeks">Seans aralığı (hafta)</label><input id="interval_weeks" type="number" name="interval_weeks" min="1" max="26" value="${values.interval_weeks || 6}"></div></div>
<label for="price_text">Fiyat (isteğe bağlı)</label><input id="price_text" type="text" name="price_text" value="${values.price_text || ""}" maxlength="30">
<label for="note">Not (isteğe bağlı)</label><input id="note" type="text" name="note" value="${values.note || ""}" maxlength="200">
<p class="muted">Lütfen nota sağlık bilgisi yazmayın. Randevu "Geldi" işaretlenince bir seans düşer.</p>
<button class="btn block" type="submit">Kaydet</button></form>
<h2>Paketler</h2>
${list.length
  ? html`<ul class="rows card">${list.map((p) => html`<li><span><a href="/panel/musteri?k=${encodeURIComponent(p.customer_key)}"><b>${p.customer_name || "Müşteri"}</b></a> · ${p.service_name}<br><span class="muted">${g.remainingText(p)}${p.price_text ? ` · ${p.price_text}` : ""} · ${p.interval_weeks} haftada bir</span></span><form method="post" action="/panel/paketler/${p.id}/sil">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit">Kaldır</button></form></li>`)}</ul>`
  : takviEmpty("Henüz paket yok.")}`;
  return layout({ ...ctx, active: "paketler" }, "Paketler", body);
}

// Hizmet formuna eklenen alanlar (özellik açıkken)
function serviceExtra(ctx, db, serviceId, values = {}) {
  if (!g.enabled(ctx.business)) return "";
  const resources = g.listResources(db, ctx.business.id);
  const chosen = new Set(serviceId ? g.serviceResourceIds(db, ctx.business.id, serviceId) : []);
  const regionCount = serviceId ? g.listRegions(db, ctx.business.id, serviceId).length : 0;
  return html`<fieldset class="card" style="margin:12px 0"><legend><b>Güzellik merkezi</b></legend>
${resources.length
  ? html`<p class="muted">Bu hizmet için gereken cihaz / oda:</p>${resources.map((r) => html`<label class="check"><input type="checkbox" name="res_${r.id}" value="1"${raw(chosen.has(r.id) ? " checked" : "")}> ${r.name} <span class="muted">(${g.RESOURCE_TYPES[r.type]})</span></label>`)}`
  : html`<p class="muted"><a href="/panel/kaynaklar">Cihaz / oda ekleyin</a>; sonra burada hizmete bağlayabilirsiniz.</p>`}
<label class="check"><input type="checkbox" name="region_select" value="1"${raw(Number(values.region_select) === 1 ? " checked" : "")}> Bölge seçmeli (müşteri bölgeleri seçer, süre bölgelerden hesaplanır)</label>
<label for="setup_min">Bölgelere eklenecek hazırlık (dk)</label><input id="setup_min" type="number" name="setup_min" min="0" max="60" value="${values.setup_min ?? 0}">
${serviceId ? html`<p><a href="/panel/hizmetler/${serviceId}/bolgeler">Bölgeleri düzenle (${regionCount})</a></p>` : html`<p class="muted">Kaydettikten sonra bölgeleri ekleyebilirsiniz.</p>`}
<label for="before_info">Randevu öncesi bilgi (hatırlatmayla gider)</label><textarea id="before_info" name="before_info" rows="3" maxlength="600">${values.before_info || ""}</textarea>
<label for="after_info">Randevu sonrası bilgi (bitişten 2 saat sonra, müşteri son 24 saatte yazdıysa)</label><textarea id="after_info" name="after_info" rows="3" maxlength="600">${values.after_info || ""}</textarea>
<p class="muted">${g.MEDICAL_NOTE} Müşteriye sağlık sorusu sormayın.</p>
${!values.before_info && !values.after_info ? html`<details><summary>Lazer için örnek metinler (taslak)</summary><p class="muted">${g.LASER_BEFORE}</p><p class="muted">${g.LASER_AFTER}</p></details>` : ""}
</fieldset>`;
}

function saveServiceExtras(ctx, db, serviceId, body) {
  if (!g.enabled(ctx.business)) return;
  const bid = ctx.business.id;
  const ids = g.listResources(db, bid).filter((r) => body[`res_${r.id}`] === "1").map((r) => r.id);
  g.setServiceResources(db, bid, serviceId, ids);
  const setup = intIn(body.setup_min, 0, 60) || 0;
  db.prepare("UPDATE services SET region_select = ?, setup_min = ?, before_info = ?, after_info = ? WHERE id = ? AND business_id = ?").run(
    body.region_select === "1" ? 1 : 0,
    setup,
    g.multi(body.before_info, 600) || null,
    g.multi(body.after_info, 600) || null,
    serviceId,
    bid
  );
}

// Randevu ayrıntısı: cihaz kullanan, başlamış randevuda atış kaydı
function detailExtra(ctx, { db, appt, nowMs }) {
  if (!g.enabled(ctx.business)) return "";
  const regions = g.regionsOf(appt);
  const regLine = regions.length ? html`<p><b>Bölgeler:</b> ${regions.map((r) => r.name).join(", ")}</p>` : "";
  const devices = g.appointmentResources(db, ctx.business.id, appt.id).filter((r) => r.type === "cihaz" && r.active);
  if (!devices.length || appt.status !== "confirmed" || appt.start_ms > nowMs) return regLine;
  return html`${regLine}${devices.map((d) => {
    const s = g.sessionFor(db, ctx.business.id, appt.id, d.id) || {};
    return html`<form class="card" method="post" action="/panel/randevular/${appt.id}/atis">${csrfField(ctx.csrf)}<input type="hidden" name="resource_id" value="${d.id}">
<b>${d.name}: seans kaydı</b>
<div class="row"><div><label for="shots_${d.id}">Atış sayısı</label><input id="shots_${d.id}" type="number" inputmode="numeric" name="shots" min="0" max="100000" value="${s.shots ?? ""}" required></div>
<div><label for="region_${d.id}">Bölge</label><input id="region_${d.id}" type="text" name="region" maxlength="80" value="${s.region || regions.map((r) => r.name).join(", ")}"></div></div>
<label for="note_${d.id}">Cihaz ayarı notu (isteğe bağlı)</label><input id="note_${d.id}" type="text" name="note" maxlength="80" value="${s.setting_note || ""}" placeholder="Örn. 12 J, 20 ms">
<p class="muted">Sağlık bilgisi yazmayın.</p>
<button class="btn block" type="submit">Kaydet</button></form>`;
  })}`;
}

// Müşteri kartı: paketler ve seans geçmişi (sağlık alanı yok)
function cardExtra(ctx, db, key) {
  if (!g.enabled(ctx.business)) return "";
  const pk = g.listPackages(db, ctx.business.id, { customerKey: key });
  const ss = g.sessionsForCustomer(db, ctx.business.id, key);
  return html`<h2>Paketler</h2>${pk.length ? html`<ul class="rows card">${pk.map((p) => html`<li><span>${p.service_name}</span><b>${g.remainingText(p)}</b></li>`)}</ul>` : html`<p class="muted">Paket yok. <a href="/panel/paketler">Paket sat</a></p>`}
${ss.length ? html`<h2>Seans geçmişi</h2><ul class="rows card">${ss.map((s) => html`<li><span>${fmtDate(s.start_ms)} · ${s.region || "—"}<br><span class="muted">${s.resource_name}${s.staff_name ? ` · ${s.staff_name}` : ""}${s.setting_note ? ` · ${s.setting_note}` : ""}</span></span><b>${s.shots.toLocaleString("tr-TR")} atış</b></li>`)}</ul>` : ""}`;
}

function handle(r, ctx, { db, path, method, body, t, normalizePhone }) {
  const b = ctx.business;
  const bid = b.id;
  let mm;
  if (path === "/panel/guzellik") {
    if (method === "POST") {
      g.saveSettings(db, bid, { on: body.on === "1", womenOnly: body.kadin === "1", genderPref: body.cinsiyet === "1" });
      return r.redirect("/panel/guzellik?m=g_guzellik");
    }
    return r.send(200, settingsPage(ctx));
  }
  if (!g.enabled(b)) return r.send(200, offPage(ctx));

  if (path === "/panel/kaynaklar" && method === "GET") return r.send(200, resourcesPage(ctx, { db, t }));
  if (path === "/panel/kaynaklar/ekle" && method === "POST") {
    const v = g.validateResource(body);
    if (v.error) return r.send(400, resourcesPage(ctx, { db, t, error: v.error }));
    g.addResource(db, bid, v.value, t);
    return r.redirect("/panel/kaynaklar?m=g_kaynak_eklendi");
  }
  if ((mm = /^\/panel\/kaynaklar\/(\d{1,12})(?:\/(sil|bakim|ayar))?$/.exec(path))) {
    const res = g.getResource(db, bid, Number(mm[1]));
    if (!res) return r.send(404, layout({ ...ctx, active: "kaynaklar" }, "Bulunamadı", html`<div class="card">Kaynak bulunamadı. <a href="/panel/kaynaklar">Geri dön</a></div>`));
    if (!mm[2] && method === "GET") return r.send(200, resourcePage(ctx, { db, r: res, t }));
    if (method !== "POST") return null;
    if (mm[2] === "sil") {
      g.removeResource(db, bid, res.id);
      return r.redirect("/panel/kaynaklar?m=g_kaynak_silindi");
    }
    if (mm[2] === "bakim") {
      g.markMaintained(db, bid, res.id);
      return r.redirect(`/panel/kaynaklar/${res.id}?m=g_bakim`);
    }
    if (mm[2] === "ayar") {
      const ok = g.setMaintenance(db, bid, res.id, String(body.every || "").trim() === "" ? null : body.every);
      return r.redirect(`/panel/kaynaklar/${res.id}?m=${ok ? "g_bakim_ayar" : "g_hata"}`);
    }
  }

  if ((mm = /^\/panel\/hizmetler\/(\d{1,12})\/bolgeler(?:\/(ekle|sablon)|\/(\d{1,12})\/sil)?$/.exec(path))) {
    const svc = pdb.getServiceAny(db, bid, Number(mm[1]));
    if (!svc) return r.send(404, layout({ ...ctx, active: "hizmetler" }, "Bulunamadı", html`<div class="card">Hizmet bulunamadı. <a href="/panel/hizmetler">Geri dön</a></div>`));
    const back = `/panel/hizmetler/${svc.id}/bolgeler`;
    if (!mm[2] && !mm[3] && method === "GET") return r.send(200, regionsPage(ctx, { db, svc }));
    if (method !== "POST") return null;
    if (mm[2] === "ekle") {
      const v = g.validateRegion(body);
      if (v.error) return r.send(400, regionsPage(ctx, { db, svc, error: v.error }));
      if (!g.addRegion(db, bid, svc.id, v.value)) return r.send(400, regionsPage(ctx, { db, svc, error: "En fazla 30 bölge eklenebilir." }));
      return r.redirect(`${back}?m=g_bolge_eklendi`);
    }
    if (mm[2] === "sablon") {
      g.addLaserTemplate(db, bid, svc.id);
      return r.redirect(`${back}?m=g_sablon`);
    }
    g.removeRegion(db, bid, Number(mm[3]));
    return r.redirect(`${back}?m=g_bolge_silindi`);
  }

  if (path === "/panel/paketler" && method === "GET") return r.send(200, packagesPage(ctx, { db, t }));
  if (path === "/panel/paketler/ekle" && method === "POST") {
    const values = { phone: clean(body.phone, 20), name: clean(body.name, 60), service_id: body.service_id, total: body.total, interval_weeks: body.interval_weeks, price_text: clean(body.price_text, 30), note: clean(body.note, 200) };
    const fail = (error) => r.send(400, packagesPage(ctx, { db, t, error, values }));
    const ph = normalizePhone ? normalizePhone(values.phone) : {};
    const phone = ph && ph.phone;
    if (!phone) return fail("Telefon numarası geçersiz. Örn. 0555 123 45 67");
    const svc = pdb.getServiceAny(db, bid, Number(body.service_id));
    if (!svc || !svc.active) return fail("Hizmet seçin.");
    const v = g.validatePackage(body);
    if (v.error) return fail(v.error);
    const key = (pdb.findCustomerKeyByPhone && pdb.findCustomerKeyByPhone(db, bid, phone)) || phone;
    g.sellPackage(db, bid, { customerKey: key, customerName: values.name || null, serviceId: svc.id, ...v.value }, t);
    return r.redirect("/panel/paketler?m=g_paket_eklendi");
  }
  if ((mm = /^\/panel\/paketler\/(\d{1,12})\/sil$/.exec(path)) && method === "POST") {
    g.removePackage(db, bid, Number(mm[1]));
    return r.redirect("/panel/paketler?m=g_paket_silindi");
  }

  if ((mm = /^\/panel\/randevular\/(\d{1,12})\/atis$/.exec(path)) && method === "POST") {
    const appt = pdb.getAppointment(db, bid, Number(mm[1]));
    const shots = intIn(body.shots, 0, 100000);
    if (!appt || appt.status !== "confirmed" || appt.start_ms > t || shots == null) return r.redirect(`/panel/randevular/${mm[1]}?m=g_hata`);
    const ok = g.logSession(db, bid, appt, Number(body.resource_id), { shots, region: clean(body.region, 80), note: clean(body.note, 80) }, t);
    return r.redirect(`/panel/randevular/${appt.id}?m=${ok ? "g_atis" : "g_hata"}`);
  }
  return null;
}

module.exports = { PATHS, FLASH, handle, serviceExtra, saveServiceExtras, detailExtra, cardExtra, kasa };
