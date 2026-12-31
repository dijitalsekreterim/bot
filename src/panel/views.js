// Panel sayfaları: sunucuda üretilen HTML. Tüm değişkenler `html` etiketiyle otomatik kaçışlanır;
// kaçışsız ekleme yalnızca raw() ile, sadece kendi ürettiğimiz HTML için yapılır.
const { fmtTime, fmtDate } = require("../time");
const kapali = require("../kapali");
const takvi = require("../takvi");

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const raw = (s) => new Raw(String(s));
function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  if (v == null || v === false) return "";
  return esc(v);
}
function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += render(vals[i]) + strings[i + 1];
  return raw(out);
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#F4F8F9;color:#1F2933;font-size:16px;line-height:1.45}
a{color:#0E7490}
.top{background:#fff;border-bottom:1px solid #DCE7EA;padding:10px 14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px;color:#1F2933;text-decoration:none;letter-spacing:-.3px}
.brand span{color:#0E7490}
.biz{color:#52606D;font-size:14px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.top form{margin:0}
.linkbtn{background:none;border:0;color:#0E7490;font:inherit;font-size:14px;cursor:pointer;padding:6px 4px;text-decoration:underline}
nav.tabs{display:flex;overflow-x:auto;background:#0E7490;padding:0 6px}
nav.tabs a{color:#E6F4F7;text-decoration:none;padding:11px 12px;white-space:nowrap;font-size:15px;border-bottom:3px solid transparent}
nav.tabs a.on{color:#fff;font-weight:700;border-bottom-color:#F97316}
main{max-width:760px;margin:0 auto;padding:14px}
h1{font-size:22px;margin:6px 0 14px}
h2{font-size:17px;margin:20px 0 8px;color:#0B5D74}
.card{background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:14px;margin-bottom:12px}
.flash{padding:11px 13px;border-radius:10px;margin-bottom:12px;font-size:15px}
.flash.ok{background:#E6F4F7;border:1px solid #9FD3DF;color:#0B5D74}
.flash.err{background:#FFF1E8;border:1px solid #FDBA8C;color:#9A3412}
label{display:block;font-weight:600;font-size:14px;margin:12px 0 4px}
input[type=text],input[type=email],input[type=password],input[type=number],input[type=date],input[type=time],input[type=tel],input[type=url],textarea,select{width:100%;padding:11px 12px;border:1px solid #BCCCD1;border-radius:10px;font:inherit;background:#fff}
input:focus,textarea:focus,select:focus{outline:2px solid #0E7490;border-color:#0E7490}
.check{display:flex;gap:8px;align-items:center;font-weight:500;margin:12px 0}
.check input{width:20px;height:20px}
.btn{display:inline-block;background:#0E7490;color:#fff;border:0;border-radius:10px;padding:12px 18px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;text-align:center}
.btn:hover{background:#0B5D74}
.btn.accent{background:#F97316}
.btn.danger{background:#DC2626}
.btn.ghost{background:#fff;color:#0E7490;border:1px solid #0E7490}
.btn.sm{padding:7px 12px;font-size:14px;border-radius:8px}
.btn.block{display:block;width:100%;margin-top:16px}
.row{display:flex;gap:10px}.row>*{flex:1}
.stats{display:flex;gap:10px;margin-bottom:12px}
.stat{flex:1;background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:12px;text-align:center}
.stat b{display:block;font-size:28px;color:#0E7490}
.stat span{font-size:13px;color:#52606D}
.filters{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.filters a{padding:7px 12px;border-radius:999px;background:#fff;border:1px solid #BCCCD1;text-decoration:none;color:#1F2933;font-size:14px}
.filters a.on{background:#0E7490;border-color:#0E7490;color:#fff}
ul.list{list-style:none;margin:0;padding:0}
.appt{display:flex;gap:12px;align-items:flex-start;background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:12px;margin-bottom:8px}
.appt .t{font-weight:800;font-size:18px;min-width:58px;color:#0B5D74}
.appt .t small{display:block;font-weight:400;font-size:13px;color:#52606D}
.appt .i{flex:1;min-width:0}
.appt .i div{overflow-wrap:anywhere}
.appt .s{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
.appt.off{opacity:.6}
.muted{color:#52606D;font-size:14px}
.badge{display:inline-block;font-size:12px;font-weight:700;padding:3px 8px;border-radius:999px;white-space:nowrap}
.badge.ok{background:#E6F4F7;color:#0B5D74}
.badge.no{background:#FEE2E2;color:#991B1B}
.badge.done{background:#EEF2F4;color:#52606D}
.badge.pas{background:#FFF1E8;color:#9A3412}
.svc{display:flex;justify-content:space-between;align-items:center;gap:10px}
.svc form{margin:0}
.day{border-top:1px solid #EEF2F4;padding:10px 0}
.day:first-of-type{border-top:0}
.day .r{display:flex;gap:6px;align-items:center;margin-top:6px}
.day .r input{flex:1}
.empty{text-align:center;color:#52606D;padding:24px 10px}
.auth{max-width:420px;margin:30px auto}
.auth .brand{display:block;text-align:center;font-size:26px;margin-bottom:16px}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
@media (min-width:640px){main{padding:20px}}
.quick .qrow{display:flex;gap:8px}.quick .qrow input{flex:1;min-width:0}.quick .qrow .btn{min-height:44px}
.quick .hint{margin:6px 0 0;font-size:14px}.quick .walkin{margin-top:12px;min-height:48px;font-size:17px}
`;

const TABS = [
  ["randevular", "/panel/randevular", "Randevular"],
  ["yeni", "/panel/randevular/yeni", "+ Randevu ekle"],
  ["hizmetler", "/panel/hizmetler", "Hizmetler"],
  ["personel", "/panel/personel", "Personel"],
  ["saatler", "/panel/saatler", "Çalışma saatleri"],
  ["bildirimler", "/panel/bildirimler", "Bildirimler"],
  ["bilgiler", "/panel/bilgiler", "İşletme bilgileri"],
  ["sorular", "/panel/sorular", "Sorular"],
  ["musteriler", "/panel/musteriler", "Müşteriler"],
  ["kasa", "/panel/gun-sonu", "Gün sonu"],
  ["istatistik", "/panel/istatistik", "İstatistik"],
  ["bekleyenler", "/panel/bekleyenler", "Bekleyenler"],
  ["link", "/panel/randevu-linki", "Randevu linki"],
  ["ayarlar", "/panel/ayarlar", "Ayarlar"],
];

// head: yalnızca kendi ürettiğimiz ek <style> (ör. kurulum sihirbazının görünüm geçişleri)
function doc(title, body, head = "") {
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Dijital Sekreterim</title><style>${CSS}</style>${require("./pwa").HEAD}${render(head)}</head><body>${render(body)}</body></html>`;
}

function flashBox(flash) {
  if (!flash) return "";
  return html`<div class="flash ${flash.type === "err" ? "err" : "ok"}">${flash.text}</div>`;
}

const csrfField = (csrf) => html`<input type="hidden" name="csrf" value="${csrf}">`;

// ---- Takvi (maskot) parçaları
const TAKVI_HEAD = raw('<link rel="stylesheet" href="/panel/static/takvi.css">');
const takviSvg = (opts) => raw(takvi.svg(opts));

// Boş sayfalarda Takvi doğru düğmeyi gösterir (düğme hemen altta durur)
const takviEmpty = (text, pose = "point-down") => html`<div class="tk-empty">${takviSvg({ pose, hands: true, size: 64 })}<p>${text}</p></div>`;

// Adım bitince bir kez gösterilen kutlama (ekran okuyucuya duyurulur)
const takviCheer = (cheer) =>
  cheer ? html`<div class="tk-yay" role="status">${takviSvg({ pose: cheer.pose, hands: true, size: 56 })}<p>${cheer.text}</p></div>` : "";

// Panel ana sayfasındaki "Kurulum %X" kartı; tüm zorunlu adımlar bitince hiç gösterilmez
function setupCard(cl) {
  if (!cl || cl.complete) return "";
  const open = cl.items.filter((i) => !i.done);
  const first = open.find((i) => !i.optional) || open[0];
  return html`<section class="tk-card" aria-labelledby="tk-card-h">${takviSvg({ pose: "point-right", hands: true, size: 64 })}<div style="flex:1;min-width:0">
<h2 id="tk-card-h">Kurulum %${cl.percent}</h2>
<div class="tk-bar" role="progressbar" aria-label="Kurulum ilerlemesi" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${cl.percent}"><i style="width:${cl.percent}%"></i></div>
<ul>${open.map((i) => html`<li><a href="${i.href}">${i.title}</a></li>`)}</ul>
${first ? html`<a class="btn sm" href="${first.href}?rehber=${first.step + 1}">Rehberle devam et</a>` : ""}</div></section>`;
}

// Sağ alt köşedeki "Takvi'ye sor" kutusu: JavaScript'siz açılır (details), sayfaya özel sabit ipuçları
function takviHelp(ctx) {
  const r = ctx.rehber;
  return html`<details class="tk-help"><summary>${takviSvg({ pose: "smile", size: 36 })}<span>${takvi.NAME + "'ye sor"}</span></summary>
<div class="tk-tips">${r.tips.map((t) => html`<p>${t}</p>`)}
<form method="post" action="/panel/rehber" data-takvi-restart>${csrfField(ctx.csrf)}<input type="hidden" name="islem" value="sifirla"><input type="hidden" name="geri" value="${r.path}"><button class="btn ghost sm" type="submit">Rehberi tekrar başlat</button></form></div></details>`;
}

// Tur yapılandırması (veri olarak), maskot şablonu ve betik
const takviTour = (r) =>
  html`<div id="takvi-rehber" hidden data-config="${JSON.stringify(r.config)}"></div><template id="takvi-svg">${takviSvg({ pose: "wave", hands: true, size: 88 })}</template><script src="/panel/static/rehber.js" defer></script>`;

// Randevular sayfasının üstünde: tek cümleyle randevu kutusu ve "Şimdi geldi" düğmesi (JavaScript gerekmez)
function quickBox(ctx) {
  if (ctx.staffSelf) return ""; // personel girişi: tek cümleyle ekleme yok, "+ Randevu ekle" formu var
  return html`<form class="card quick" method="post" action="/panel/hizli">${csrfField(ctx.csrf)}
<label for="hizli-q">Tek cümleyle randevu</label>
<div class="qrow"><input id="hizli-q" type="text" name="q" maxlength="200" placeholder="Örn. Ali yarın 15:00 saç kesimi Ahmet" autocomplete="off" enterkeyhint="send" aria-describedby="hizli-ipucu"><button class="btn" type="submit">Ekle</button></div>
<p class="muted hint" id="hizli-ipucu">🎤 Klavyedeki mikrofonla söyleyebilirsiniz. Kaydetmeden önce size gösteririm.</p>
<a class="btn accent block walkin" href="/panel/simdi-geldi">＋ Şimdi geldi</a></form>`;
}

// Giriş yapmış kullanıcı sayfası
function layout(ctx, title, body) {
  const r = ctx.rehber;
  return doc(
    title,
    html`<header class="top"><a class="brand" href="/panel/randevular">dijital<span>sekreterim</span></a>
<span class="biz">${ctx.business.name}</span>
<form method="post" action="/panel/cikis">${csrfField(ctx.csrf)}<button class="linkbtn" type="submit">Çıkış</button></form></header>
<nav class="tabs">${[...(ctx.tabs || TABS), ...(ctx.extraTabs || [])].map(([k, href, label]) => html`<a href="${href}"${raw(k === ctx.active ? ' class="on"' : "")}>${label}</a>`)}</nav>
<main>${ctx.banner || ""}${flashBox(ctx.flash)}${r ? takviCheer(r.cheer) : ""}${r && ctx.showSetupCard ? setupCard(r.checklist) : ""}${body}</main>
${r ? [takviHelp({ ...ctx, rehber: { ...r, tips: r.tipsFor(ctx.active) } }), takviTour(r)] : ""}`,
    r ? TAKVI_HEAD : ""
  );
}

function authLayout(title, body) {
  return doc(title, html`<main class="auth"><span class="brand">dijital<span>sekreterim</span></span>${body}</main>`);
}

function messagePage(title, text, link) {
  return authLayout(title, html`<div class="card"><h1>${title}</h1><p>${text}</p>${link ? html`<p><a href="${link.href}">${link.label}</a></p>` : ""}</div>`);
}

function loginPage({ csrf, email = "", error, notice }) {
  return authLayout(
    "Giriş",
    html`<div class="card"><h1>Panele giriş</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}${notice ? html`<div class="flash ok">${notice}</div>` : ""}
<form method="post" action="/panel/giris">${csrfField(csrf)}
<label for="email">E-posta</label><input id="email" type="email" name="email" value="${email}" maxlength="120" autocomplete="username" required>
<label for="password">Şifre</label><input id="password" type="password" name="password" maxlength="200" autocomplete="current-password" required>
<button class="btn block" type="submit">Giriş yap</button></form>
<p class="muted"><a href="/panel/sifremi-unuttum">Şifremi unuttum</a> · Hesabınız yok mu? <a href="/panel/kayit">3 gün ücretsiz deneyin</a></p></div>`
  );
}

function setupPage({ token, businesses, values = {}, error }) {
  return authLayout(
    "Kurulum",
    html`<div class="card"><h1>Panel kurulumu</h1>
<p class="muted">Panel hesabınızı oluşturun. Bu bağlantı yalnızca bir kez kullanılabilir.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form method="post" action="/panel/kurulum"><input type="hidden" name="t" value="${token}">
<label for="business_id">İşletme</label><select id="business_id" name="business_id" required>
${businesses.map((b) => html`<option value="${b.id}"${raw(String(values.business_id) === String(b.id) ? " selected" : "")}>${b.name}</option>`)}
</select>
<label for="email">E-posta</label><input id="email" type="email" name="email" value="${values.email || ""}" maxlength="120" autocomplete="username" required>
<label for="password">Şifre (en az 10 karakter)</label><input id="password" type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required>
<label for="password2">Şifre (tekrar)</label><input id="password2" type="password" name="password2" minlength="10" maxlength="200" autocomplete="new-password" required>
<button class="btn block" type="submit">Hesabı oluştur</button></form></div>`
  );
}

// ---- Randevular
const FILTERS = [
  ["bugun", "Bugün"],
  ["hafta", "Bu hafta"],
  ["tumu", "Tümü (30 gün)"],
  ["gecmis", "Geçmiş"],
];

function phoneLabel(a) {
  if (a.known_phone) return html`<a href="tel:+${a.known_phone}">+${a.known_phone}</a>`;
  if (/^\d+$/.test(a.customer_phone)) return html`<a href="tel:+${a.customer_phone}">+${a.customer_phone}</a>`;
  if (String(a.customer_phone).startsWith("elle:")) return "Telefon yok";
  return "WhatsApp kullanıcısı";
}

function statusBadge(a, nowMs) {
  if (a.status === "cancelled") return html`<span class="badge no">İptal</span>`;
  if (a.end_ms <= nowMs) return html`<span class="badge done">Tamamlandı</span>`;
  if (a.start_ms <= nowMs) return html`<span class="badge ok">Sürüyor</span>`;
  return html`<span class="badge ok">Onaylı</span>`;
}

// Başlamış randevuda tek dokunuşla Geldi / Gelmedi; seçili olan dolu görünür
function attendanceButtons(a, nowMs, csrf, geri = "") {
  if (a.status !== "confirmed" || a.start_ms > nowMs || !csrf) return "";
  const btn = (v, label) =>
    html`<form method="post" action="/panel/randevular/${a.id}/${v}" style="display:inline">${csrfField(csrf)}${geri ? html`<input type="hidden" name="geri" value="${geri}">` : ""}<button class="btn sm${raw(a.attendance === v ? "" : " ghost")}" type="submit" aria-pressed="${a.attendance === v ? "true" : "false"}">${label}</button></form>`;
  return html`<span class="att">${btn("geldi", "✓ Geldi")} ${btn("gelmedi", "✗ Gelmedi")}</span>`;
}

const confirmedBadge = (a) => (a.customer_confirmed_ms && a.status === "confirmed" ? html` <span class="badge ok" title="Müşteri hatırlatmada Geliyorum dedi">✓ Geliyorum dedi</span>` : "");

function apptItem(a, nowMs, csrf = null) {
  const canCancel = a.status === "confirmed" && a.start_ms > nowMs;
  return html`<li class="appt${raw(a.status === "cancelled" ? " off" : "")}">
<div class="t">${fmtTime(a.start_ms)}<small>${fmtTime(a.end_ms)}</small></div>
<div class="i"><div><b>${a.service_name}</b>${a.staff_name ? html` · ${a.staff_name}` : ""}</div><div>${a.customer_name || a.known_name || "İsimsiz müşteri"}</div><div class="muted">${phoneLabel(a)}</div></div>
<div class="s">${statusBadge(a, nowMs)}${confirmedBadge(a)}${canCancel ? html`<a class="btn ghost sm" href="/panel/randevular/${a.id}/iptal">İptal et</a>` : ""}${attendanceButtons(a, nowMs, csrf, "liste")}</div></li>`;
}

function appointmentsPage(ctx, { filter, groups, counts, nowMs, staff = [], staffId = null, toggle = "" }) {
  const pq = staffId != null ? `&p=${staffId}` : "";
  const body = html`<h1>Randevular</h1>
${quickBox(ctx)}<div class="stats"><div class="stat"><b>${counts.today}</b><span>Bugün</span></div><div class="stat"><b>${counts.week}</b><span>Bu hafta</span></div></div>
${toggle}<div class="filters">${FILTERS.map(([k, label]) => html`<a href="/panel/randevular?g=${k}${pq}"${raw(k === filter ? ' class="on"' : "")}>${label}</a>`)}</div>
${staff.length
  ? html`<div class="filters"><a href="/panel/randevular?g=${filter}"${raw(staffId == null ? ' class="on"' : "")}>Tüm personel</a>${staff.map(
      (s) => html`<a href="/panel/randevular?g=${filter}&p=${s.id}"${raw(s.id === staffId ? ' class="on"' : "")}>${s.name}</a>`
    )}</div>`
  : ""}
${groups.length
  ? groups.map((g) => html`<h2>${g.label}</h2><ul class="list">${g.items.map((a) => apptItem(a, nowMs, ctx.csrf))}</ul>`)
  : filter === "gecmis"
    ? html`<div class="card empty">Son 30 günde randevu yok.</div>`
    : takviEmpty("Bu aralıkta randevu yok. Telefonla ya da yüz yüze aldığınız randevuyu aşağıdaki düğmeyle ekleyebilirsiniz.")}
<div class="actions"><a class="btn accent" href="/panel/randevular/yeni">+ Randevu ekle</a></div>`;
  return layout({ ...ctx, active: "randevular" }, "Randevular", body);
}

// Randevu ayrıntısı (takvimde kutuya dokununca); iptal edilebiliyorsa mevcut iptal ekranına bağlantı
function detailPage(ctx, { appt, nowMs, noShows = 0, extra = "" }) {
  const canCancel = !ctx.staffSelf && appt.status === "confirmed" && appt.start_ms > nowMs; // personel iptal edemez
  const att = attendanceButtons(appt, nowMs, ctx.csrf);
  const body = html`<h1>Randevu</h1>
<div class="card"><p><b>${appt.service_name}</b>${appt.staff_name ? html` · ${appt.staff_name}` : ""} ${statusBadge(appt, nowMs)}${confirmedBadge(appt)}<br>${fmtDate(appt.start_ms)}, ${fmtTime(appt.start_ms)}–${fmtTime(appt.end_ms)}<br>
${appt.customer_name || appt.known_name || "İsimsiz müşteri"} · <span class="muted">${phoneLabel(appt)}</span></p>
${noShows > 0 ? html`<p class="muted">Bu müşteri ${noShows} randevuya gelmedi olarak işaretli.${noShows >= 2 ? " Yeni randevusunda bot ek onay ister." : ""}</p>` : ""}
${att ? html`<p><b>Müşteri geldi mi?</b><br>${att}</p>` : ""}
${extra}
<div class="actions">${canCancel ? html`<a class="btn danger" href="/panel/randevular/${appt.id}/iptal">İptal et</a>` : ""}<a class="btn ghost" href="/panel/randevular">Randevulara dön</a></div></div>`;
  return layout({ ...ctx, active: "randevular" }, "Randevu", body);
}

function cancelPage(ctx, { appt, canNotify }) {
  const body = html`<h1>Randevu iptali</h1>
<div class="card"><p><b>${appt.service_name}</b>${appt.staff_name ? html` · ${appt.staff_name}` : ""}<br>${fmtDate(appt.start_ms)}, ${fmtTime(appt.start_ms)}–${fmtTime(appt.end_ms)}<br>
${appt.customer_name || appt.known_name || "İsimsiz müşteri"} · <span class="muted">${phoneLabel(appt)}</span></p>
<p>Bu randevu iptal edilsin mi? Saat tekrar boşa çıkar ve bot başka müşterilere önerebilir.</p>
<form method="post" action="/panel/randevular/${appt.id}/iptal">${csrfField(ctx.csrf)}
${canNotify
  ? html`<label class="check"><input type="checkbox" name="notify" value="1" checked> Müşteriye WhatsApp ile bildir</label>`
  : html`<p class="muted">Müşterinin telefonu kayıtlı olmadığı için WhatsApp bildirimi gönderilemez.</p>`}
<div class="actions"><button class="btn danger" type="submit">Evet, iptal et</button><a class="btn ghost" href="/panel/randevular">Vazgeç</a></div></form></div>`;
  return layout({ ...ctx, active: "randevular" }, "Randevu iptali", body);
}

function newAppointmentPage(ctx, { services, values = {}, error, freeSlots, minDate, staff = [] }) {
  const active = services.filter((s) => s.active);
  const body = html`<h1>Randevu ekle</h1>
<p class="muted">Telefonla ya da yüz yüze alınan randevular için. Çakışan saat kabul edilmez.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${freeSlots && freeSlots.length ? html`<div class="card"><b>O gün için boş saatler:</b> ${freeSlots.join(", ")}</div>` : ""}
${active.length
  ? html`<form class="card" method="post" action="/panel/randevular/yeni">${csrfField(ctx.csrf)}
<label for="service_id">Hizmet</label><select id="service_id" name="service_id" required>
${active.map((s) => html`<option value="${s.id}"${raw(String(values.service_id) === String(s.id) ? " selected" : "")}>${s.name} (${s.duration_min} dk)</option>`)}
</select>
${staff.length
  ? html`<label for="staff_id">Personel</label><select id="staff_id" name="staff_id">
<option value="">Farketmez (o saatte boş olan)</option>
${staff.map((s) => html`<option value="${s.id}"${raw(String(values.staff_id) === String(s.id) ? " selected" : "")}>${s.description ? `${s.name} (${s.description})` : s.name}</option>`)}
</select>`
  : ""}
<div class="row"><div><label for="date">Tarih</label><input id="date" type="date" name="date" value="${values.date || minDate}" min="${minDate}" required></div>
<div><label for="time">Saat</label><input id="time" type="time" name="time" value="${values.time || ""}" step="300" required></div></div>
<label for="name">Müşteri adı</label><input id="name" type="text" name="name" value="${values.name || ""}" maxlength="80" required>
<label for="phone">Telefon (isteğe bağlı)</label><input id="phone" type="tel" name="phone" value="${values.phone || ""}" maxlength="20" placeholder="05xx xxx xx xx" inputmode="tel">
<label class="check"><input type="checkbox" name="outside" value="1"${raw(values.outside ? " checked" : "")}> Çalışma saatleri dışında olsa da ekle</label>
<button class="btn block accent" type="submit">Randevuyu kaydet</button></form>`
  : html`<div class="card empty">Önce <a href="/panel/hizmetler/yeni">bir hizmet ekleyin</a>.</div>`}`;
  return layout({ ...ctx, active: "yeni" }, "Randevu ekle", body);
}

// ---- Hizmetler
// Süre metni: bekleme süreli hizmette parçalar da yazılır ("90 dk (30 + 40 bekleme + 20)")
function durationText(s) {
  const wait = Number(s.wait_min) || 0;
  if (!wait || s.active_before_min == null) return `${s.duration_min} dk`;
  return `${s.duration_min} dk (${s.active_before_min} + ${wait} bekleme + ${Number(s.active_after_min) || 0})`;
}

// Hizmet süresi randevu saat aralığına tam bölünmüyorsa öneri (ör. 45 dk, 30 dk aralık)
function stepHint(services, step) {
  const odd = (services || []).filter((s) => s.active !== 0 && Number(s.duration_min) % Number(step) !== 0);
  if (!odd.length || Number(step) <= 15) return "";
  const names = odd.slice(0, 3).map((s) => `${s.name} (${s.duration_min} dk)`).join(", ");
  return html`<div class="flash ok">${names} süresi ${step} dakikalık randevu aralığına tam bölünmüyor; bu yüzden bazı boşluklar müşteriye önerilemeyebilir. <a href="/panel/ayarlar">Ayarlar</a>'dan randevu saat aralığını 15 dakika yapmanızı öneririz.</div>`;
}

function servicesPage(ctx, { services, step = 30 }) {
  const body = html`<h1>Hizmetler</h1>
${stepHint(services, step)}
${services.length
  ? html`<ul class="list">${services.map(
      (s) => html`<li class="card svc"><div><b>${s.name}</b> ${s.active ? "" : html`<span class="badge pas">Pasif</span>`}<div class="muted">${durationText(s)}${s.price_text ? html` · ${s.price_text}` : ""} · Sıra ${s.sort}</div></div>
<div class="row" style="flex:0 0 auto"><a class="btn ghost sm" href="/panel/hizmetler/${s.id}">Düzenle</a>
<form method="post" action="/panel/hizmetler/${s.id}/durum">${csrfField(ctx.csrf)}<input type="hidden" name="active" value="${s.active ? "0" : "1"}"><button class="btn sm${raw(s.active ? " ghost" : "")}" type="submit">${s.active ? "Pasif yap" : "Aktif yap"}</button></form></div></li>`
    )}</ul>`
  : takviEmpty("Henüz hizmet yok. Aşağıdaki düğmeyle ilk hizmetinizi ekleyin; bot müşterilere bu listeyi gösterir.")}
<p class="muted">Pasif hizmetler botta görünmez; eski randevular korunur.</p>
<div class="actions"><a class="btn accent" href="/panel/hizmetler/yeni" data-takvi="hizmet-ekle">+ Hizmet ekle</a></div>`;
  return layout({ ...ctx, active: "hizmetler" }, "Hizmetler", body);
}

// Bekleme alanları JavaScript olmadan çalışır: kutu işaretli değilken CSS (:has) ile gizlenir;
// :has desteklemeyen eski tarayıcılarda alanlar hep görünür, kutu işaretli değilse kullanılmaz.
const WAIT_CSS = html`<style>.waitbox{border:1px dashed #9FD3DF;border-radius:10px;padding:8px 10px;margin:8px 0}
form:has(#has_wait:not(:checked)) .waitbox{display:none}</style>`;

function serviceFormPage(ctx, { id, values = {}, error, extra = "" }) {
  const action = id ? `/panel/hizmetler/${id}` : "/panel/hizmetler/yeni";
  const hasWait = values.has_wait != null ? !!values.has_wait : Number(values.wait_min) > 0;
  const body = html`${WAIT_CSS}<h1>${id ? "Hizmeti düzenle" : "Hizmet ekle"}</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="${action}">${csrfField(ctx.csrf)}
<label for="name">Hizmet adı</label><input id="name" type="text" name="name" value="${values.name || ""}" maxlength="60" required>
<div class="row"><div><label for="duration_min">Süre (dakika)</label><input id="duration_min" type="number" name="duration_min" value="${values.duration_min ?? 30}" min="5" max="480" required></div>
<div><label for="sort">Sıra</label><input id="sort" type="number" name="sort" value="${values.sort ?? 0}" min="0" max="999"></div></div>
<label for="price_text">Fiyat (isteğe bağlı, ör. 300 TL)</label><input id="price_text" type="text" name="price_text" value="${values.price_text || ""}" maxlength="40">
<label class="check"><input type="checkbox" id="has_wait" name="has_wait" value="1"${raw(hasWait ? " checked" : "")}> Bu hizmette bekleme süresi var</label>
<div class="waitbox"><p class="muted" style="margin:0 0 6px">Örn. boya: 30 dk sürme, 40 dk bekleme, 20 dk yıkama-fön. Bekleme sırasında bu süreye sığan başka bir randevu aynı personele verilebilir. Müşteri tek randevu ve toplam süreyi görür; işaretliyse yukarıdaki süre yerine üçünün toplamı kullanılır.</p>
<div class="row"><div><label for="active_before_min">Uygulama (dk)</label><input id="active_before_min" type="number" name="active_before_min" value="${values.active_before_min ?? ""}" min="5" max="240"></div>
<div><label for="wait_min">Bekleme (dk)</label><input id="wait_min" type="number" name="wait_min" value="${Number(values.wait_min) > 0 ? values.wait_min : ""}" min="5" max="240"></div>
<div><label for="active_after_min">Bitiriş (dk)</label><input id="active_after_min" type="number" name="active_after_min" value="${hasWait ? values.active_after_min ?? 0 : ""}" min="0" max="240"></div></div></div>
<label for="rebook_weeks">Tekrar gelme hatırlatması</label><select id="rebook_weeks" name="rebook_weeks"><option value="">Yok</option>${[2, 3, 4, 5, 6, 8, 10, 12].map((w) => html`<option value="${w}"${raw(Number(values.rebook_weeks) === w ? " selected" : "")}>${w} hafta sonra</option>`)}</select>
<p class="muted">Seçerseniz bu süre dolan ve yeni randevusu olmayan müşteriler "Bekleyenler" sayfasında listelenir.</p>
${extra || ""}<div class="actions"><button class="btn" type="submit">Kaydet</button><a class="btn ghost" href="/panel/hizmetler">Vazgeç</a></div></form>`;
  return layout({ ...ctx, active: "hizmetler" }, id ? "Hizmeti düzenle" : "Hizmet ekle", body);
}

// ---- Çalışma saatleri
const GUNLER = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function hoursPage(ctx, { form, error, closed = [], closedError }) {
  const body = html`<h1>Çalışma saatleri</h1>
<p class="muted">Her gün için kapalı seçin ya da bir veya iki zaman aralığı girin (ör. öğle arası için 09:00–12:00 ve 13:00–19:00). Gece yarısına kadar açıksanız kapanışa 00:00 yazın.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="/panel/saatler">${csrfField(ctx.csrf)}
${DAY_ORDER.map((d) => {
  const f = form[d];
  return html`<div class="day"><div class="svc"><b>${GUNLER[d]}</b><label class="check" style="margin:0"><input type="checkbox" name="closed_${d}" value="1"${raw(f.closed ? " checked" : "")}> Kapalı</label></div>
<div class="r"><input type="time" name="a1_${d}" value="${f.a1}" aria-label="${GUNLER[d]} açılış"> – <input type="time" name="b1_${d}" value="${f.b1}" aria-label="${GUNLER[d]} kapanış"></div>
<div class="r"><input type="time" name="a2_${d}" value="${f.a2}" aria-label="${GUNLER[d]} 2. aralık başlangıç"> – <input type="time" name="b2_${d}" value="${f.b2}" aria-label="${GUNLER[d]} 2. aralık bitiş"></div></div>`;
})}
<button class="btn block" type="submit">Kaydet</button></form>
<h2 id="kapali">Kapalı günler</h2>
<p class="muted">Bayram, resmi tatil ya da izin günlerinizi ekleyin. Bot o günlerde randevu vermez ve soran müşteriye kapalı olduğunuzu söyler. Resmi tatiller kendiliğinden eklenmez.</p>
${closedError ? html`<div class="flash err">${closedError}</div>` : ""}
<form class="card" method="post" action="/panel/saatler/kapali">${csrfField(ctx.csrf)}
<label for="kfrom">Tarih</label><input id="kfrom" type="date" name="from" required>
<label for="kto">Bitiş tarihi (birden fazla günse)</label><input id="kto" type="date" name="to">
<button class="btn block" type="submit">Kapalı gün ekle</button></form>
${closed.length ? html`<ul class="list">${closed.map((d) => html`<li class="appt"><div class="i"><b>${fmtDate(kapali.dayOf(d))}</b> <span class="muted">${d.slice(0, 4)}</span></div><div class="s"><form method="post" action="/panel/saatler/kapali-sil">${csrfField(ctx.csrf)}<input type="hidden" name="d" value="${d}"><button class="btn ghost sm" type="submit" aria-label="${fmtDate(kapali.dayOf(d))} kapalı gününü kaldır">Kaldır</button></form></div></li>`)}</ul>` : html`<p class="muted">Eklenmiş kapalı gün yok.</p>`}`;
  return layout({ ...ctx, active: "saatler" }, "Çalışma saatleri", body);
}

// ---- Ayarlar
const STEPS = [10, 15, 20, 30, 60];
const LEAD_OPTIONS = [15, 30, 60, 120];
const BUFFER_LABELS = [[0, "Yok"], [5, "5 dk"], [10, "10 dk"], [15, "15 dk"]];
function settingsPage(ctx, { values, error, email, services = [], hasStaff = false, extra = "" }) {
  const sel = (a, b) => raw(String(a) === String(b) ? " selected" : "");
  // Listede olmayan eski değer (ör. 45) kaybolmasın: "(mevcut)" olarak eklenir
  const leads = LEAD_OPTIONS.includes(Number(values.min_lead_min)) || values.min_lead_min === "" ? LEAD_OPTIONS : [...LEAD_OPTIONS, Number(values.min_lead_min)].sort((a, b) => a - b);
  const body = html`<h1>Ayarlar</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
${stepHint(services, values.slot_step_min)}
<form class="card" method="post" action="/panel/ayarlar">${csrfField(ctx.csrf)}
<label for="name">İşletme adı</label><input id="name" type="text" name="name" value="${values.name}" maxlength="80" required>
<label for="slot_step_min">Randevu saat aralığı</label><select id="slot_step_min" name="slot_step_min">
${STEPS.map((s) => html`<option value="${s}"${sel(values.slot_step_min, s)}>${s} dakikada bir</option>`)}</select>
<label for="parallel_capacity">Aynı anda kaç müşteri alabilirsiniz?</label><input id="parallel_capacity" type="number" name="parallel_capacity" value="${values.parallel_capacity ?? 1}" min="1" max="20" required>
<p class="muted" style="margin-top:4px">Koltuk ya da çalışan sayınız. Personel eklediyseniz her personel aynı anda bir müşteri alır.</p>
${hasStaff ? html`<p class="muted"><b>Not:</b> Personel eklediğiniz için bu alan dikkate alınmıyor; her personel aynı anda bir müşteri alır.</p>` : ""}
<label for="buffer_min">Randevular arası hazırlık süresi</label><select id="buffer_min" name="buffer_min">
${BUFFER_LABELS.map(([v, l]) => html`<option value="${v}"${sel(values.buffer_min ?? 0, v)}>${l}</option>`)}</select>
<p class="muted" style="margin-top:4px">Her randevudan sonra o personel ya da koltuk için eklenir; müşteriye gösterilmez.</p>
<label for="min_lead_min">Müşteri en erken kaç dakika sonrasına randevu alabilir?</label><select id="min_lead_min" name="min_lead_min">
${leads.map((v) => html`<option value="${v}"${sel(values.min_lead_min, v)}>${v} dakika${LEAD_OPTIONS.includes(v) ? "" : " (mevcut)"}</option>`)}</select>
<label for="booking_days">Kaç gün ilerisine randevu alınabilsin (1–60)</label><input id="booking_days" type="number" name="booking_days" value="${values.booking_days}" min="1" max="60" required>
<label for="max_active_per_customer">Müşteri başına en fazla aktif randevu (1–10)</label><input id="max_active_per_customer" type="number" name="max_active_per_customer" value="${values.max_active_per_customer}" min="1" max="10" required>
<button class="btn block" type="submit">Kaydet</button></form>
${extra}<div class="card"><b>Güzellik merkezi özellikleri</b><div class="muted">Cihaz / oda, bölge seçmeli hizmet (lazer), seans paketleri ve bilgilendirme metinleri. Kuaför ve berberler için gerekmez.</div><div class="actions"><a class="btn ghost sm" href="/panel/guzellik">${Number(ctx.business.guzellik_on) === 1 ? "Açık · Düzenle" : "Kapalı · Aç"}</a></div></div>
<div class="card"><b>Hesap</b><div class="muted">${email}</div><div class="actions"><a class="btn ghost sm" href="/panel/sifre">Şifremi değiştir</a></div></div>`;
  return layout({ ...ctx, active: "ayarlar" }, "Ayarlar", body);
}

function passwordPage(ctx, { error }) {
  const body = html`<h1>Şifremi değiştir</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="/panel/sifre">${csrfField(ctx.csrf)}
<label for="current">Mevcut şifre</label><input id="current" type="password" name="current" maxlength="200" autocomplete="current-password" required>
<label for="password">Yeni şifre (en az 10 karakter)</label><input id="password" type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required>
<label for="password2">Yeni şifre (tekrar)</label><input id="password2" type="password" name="password2" minlength="10" maxlength="200" autocomplete="new-password" required>
<div class="actions"><button class="btn" type="submit">Şifreyi değiştir</button><a class="btn ghost" href="/panel/ayarlar">Vazgeç</a></div></form>`;
  return layout({ ...ctx, active: "ayarlar" }, "Şifremi değiştir", body);
}

module.exports = {
  takviSvg,
  takviEmpty,
  TAKVI_HEAD,
  esc,
  html,
  raw,
  doc,
  layout,
  authLayout,
  csrfField,
  quickBox,
  GUNLER,
  DAY_ORDER,
  messagePage,
  loginPage,
  setupPage,
  appointmentsPage,
  cancelPage,
  detailPage,
  newAppointmentPage,
  servicesPage,
  stepHint,
  durationText,
  LEAD_OPTIONS,
  serviceFormPage,
  hoursPage,
  settingsPage,
  passwordPage,
};
