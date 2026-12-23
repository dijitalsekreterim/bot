// Yönetim, kayıt, davet, şifre sıfırlama ve abonelik sayfaları (sunucuda üretilen HTML).
// Tüm değişkenler `html` etiketiyle kaçışlanır.
const { html, raw, layout, authLayout, csrfField } = require("./views");
const { fmtTime, fmtDate, localParts, DAY_MS } = require("../time");
const yon = require("../yonetim");
const legal = require("../legal");
const abonelik = require("../abonelik");

const KVKK_URL = "https://dijitalsekreterim.com.tr/kvkk.html";
const TERMS_URL = "https://dijitalsekreterim.com.tr/kullanim-kosullari.html";

const EXTRA_CSS = raw(`<style>
table.adm{width:100%;border-collapse:collapse;background:#fff;font-size:14px}
table.adm th,table.adm td{border-bottom:1px solid #EEF2F4;padding:8px 6px;text-align:left;vertical-align:top}
table.adm th{color:#52606D;font-weight:600;font-size:13px}
.scroll{overflow-x:auto;border:1px solid #DCE7EA;border-radius:12px;margin-bottom:12px}
.linkbox{word-break:break-all;background:#F4F8F9;border:1px dashed #0E7490;border-radius:10px;padding:12px;font-family:ui-monospace,monospace;font-size:14px;user-select:all}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.plans{display:flex;gap:10px;flex-wrap:wrap}.plans .card{flex:1;min-width:180px}
</style>`);

const pad = (n) => String(n).padStart(2, "0");
const fmtDateTime = (ms) => (ms == null ? "—" : `${fmtDate(ms)} ${fmtTime(ms)}`);
const isoDate = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
const tl = (n) => n.toLocaleString("tr-TR");
// "15 Ocak 2027 Cuma" (yıl dahil; abonelik tarihleri için)
const longDate = (ms) => {
  const parts = fmtDate(ms).split(" ");
  return `${parts[0]} ${parts[1]} ${localParts(ms).year} ${parts.slice(2).join(" ")}`;
};
const errBox = (error) => (error ? html`<div class="flash err">${error}</div>` : "");
const sel = (a, b) => raw(String(a) === String(b) ? " selected" : "");

function options(map, current) {
  return Object.entries(map).map(([k, label]) => html`<option value="${k}"${sel(current, k)}>${label}</option>`);
}

// ---- Panel üst uyarısı (deneme / askı)
const WHY = {
  deneme_bitti: "Deneme süreniz sona erdi.",
  askida: "Hesabınız askıya alındı.",
  iptal: "Hesabınız iptal edildi.",
  odeme_gecikti: "Ödeme süreniz doldu.",
};
function banner(access) {
  if (!access) return "";
  if (!access.ok) {
    const why = WHY[access.reason] || WHY.iptal;
    return html`<div class="flash err"><b>${why}</b> Panel şu an sadece görüntüleme modunda ve bot yeni randevu almıyor. <a href="/panel/abonelik">Devam etmek için tıklayın</a></div>`;
  }
  if (access.trialMsLeft != null) {
    const days = Math.ceil(access.trialMsLeft / DAY_MS);
    const text = access.trialMsLeft < DAY_MS ? "Deneme süreniz bugün bitiyor." : `Deneme sürenizin bitmesine ${days} gün kaldı.`;
    return html`<div class="flash ok">${text} <a href="/panel/abonelik">Paketleri gör</a></div>`;
  }
  return "";
}

function statusBadge(b, nowMs) {
  const a = yon.businessAccess(b, nowMs);
  if (a.reason === "deneme_bitti") return html`<span class="badge no">Deneme bitti</span>`;
  if (a.reason === "odeme_gecikti") return html`<span class="badge no">Ödeme gecikti</span>`;
  const cls = b.status === "aktif" ? "ok" : b.status === "deneme" ? "pas" : "no";
  return html`<span class="badge ${cls}">${yon.STATUSES[b.status] || b.status}</span>`;
}

// ---- Abonelik / devam sayfası
// İptal bölümü: iptal edilmemişse "Aboneliği iptal et"; iptal edildiyse bitiş tarihi ve (dönem bitmediyse) "İptali geri al"
function cancelSection(ctx, { access, nowMs, canRestart = false }) {
  const b = ctx.business;
  const st = abonelik.state(b, nowMs);
  if (st.canceled && st.pending) {
    return html`<div class="card"><p><b>Aboneliğiniz iptal edildi.</b> Hizmetiniz <b>${longDate(st.effectiveMs)} ${fmtTime(st.effectiveMs)}</b> tarihine kadar devam edecek; bu tarihten sonra yenilenmeyecek ve ücret alınmayacak.</p>
<form method="post" action="/panel/abonelik/iptal-geri-al">${csrfField(ctx.csrf)}<button class="btn" type="submit">İptali geri al</button></form></div>`;
  }
  if (st.canceled) {
    return html`<div class="card"><p>Aboneliğiniz ${longDate(st.effectiveMs)} tarihinde sona erdi. Yeniden başlamak için ${canRestart ? "yukarıdan paketinizi seçip ödeme yapabilir ya da " : ""}bizimle iletişime geçebilirsiniz: <a href="tel:+905309302972">${yon.SUPPORT_PHONE}</a></p></div>`;
  }
  if (!access.ok) return "";
  return html`<div class="card"><p class="muted">Aboneliğinizi dilediğiniz zaman iptal edebilirsiniz. Hizmet, ödediğiniz (ya da deneme) döneminin sonuna kadar devam eder.</p><a class="btn ghost sm" href="/panel/abonelik/iptal">Aboneliği iptal et</a></div>`;
}

// İptal onay sayfası
function cancelConfirmPage(ctx, { effectiveMs }) {
  const body = html`<h1>Aboneliği iptal et</h1>
<div class="card"><p>İptal ederseniz hizmetiniz <b>${longDate(effectiveMs)} ${fmtTime(effectiveMs)}</b> tarihine kadar devam eder. Bu tarihten sonra bot yeni randevu almaz, panel görüntüleme moduna geçer ve sizden ücret alınmaz.</p>
<p>Otomatik yenileme kapanır. Bu tarihe kadar fikrinizi değiştirirseniz bu sayfadan "İptali geri al" diyebilirsiniz.</p>
<p class="muted">İade koşulları için <a href="https://dijitalsekreterim.com.tr/iptal-iade.html" target="_blank" rel="noopener">İptal ve İade Koşulları</a> sayfasına bakın.</p>
<form method="post" action="/panel/abonelik/iptal">${csrfField(ctx.csrf)}
<div class="actions"><button class="btn danger" type="submit">Evet, aboneliği iptal et</button><a class="btn ghost" href="/panel/abonelik">Vazgeç</a></div></form></div>`;
  return layout({ ...ctx, active: "abonelik" }, "Aboneliği iptal et", body);
}

// payment: ödeme açıksa (PAYTR_MERCHANT_ID girildiyse) src/panel/odeme-page.js'in ürettiği bölüm; yoksa eski metin
function subscriptionPage(ctx, { access, nowMs = Date.now(), notice = null, payment = null }) {
  const b = ctx.business;
  const late = access.reason === "deneme_bitti" ? " (süresi doldu)" : access.reason === "odeme_gecikti" ? " (ödeme süresi geçti)" : "";
  const body = html`${EXTRA_CSS}<h1>Abonelik</h1>${notice ? html`<div class="flash ok">${notice}</div>` : ""}
<div class="card"><p><b>Durum:</b> ${yon.STATUSES[b.status] || b.status}${late}<br>
<b>Paket:</b> ${yon.PLANS[b.plan] || b.plan} · ${yon.PERIODS[b.billing_period] || b.billing_period}
${b.trial_ends_ms != null && b.status === "deneme" ? html`<br><b>Deneme bitişi:</b> ${fmtDateTime(b.trial_ends_ms)}` : ""}
${b.paid_until_ms != null && b.status !== "deneme" ? html`<br><b>Ödenen dönemin bitişi:</b> ${fmtDateTime(b.paid_until_ms)}` : ""}</p>
${access.ok ? "" : html`<p>Paneliniz şu an sadece görüntüleme modunda. Randevularınızı görebilirsiniz ancak değişiklik yapılamaz; bot da müşterilerinize işletmeyi aramalarını söyler.</p>`}
${payment ? "" : html`<p><b>Ödeme sistemi yakında.</b> Devam etmek ya da paket değiştirmek için bizimle iletişime geçin: <a href="tel:+905309302972">${yon.SUPPORT_PHONE}</a></p>`}</div>
${
  payment ||
  html`<h2>Paketler</h2>
<div class="plans">${Object.entries(yon.PLANS).map(
    ([k, label]) => html`<div class="card"><b>${label}</b><div style="font-size:22px;font-weight:800;color:#0E7490">${tl(yon.PLAN_PRICES[k])} TL<span class="muted">/ay + KDV</span></div></div>`
  )}</div>
<p class="muted">Yıllık ödemede 2 ay bedava.</p>`
}
<h2>İptal</h2>
${cancelSection(ctx, { access, nowMs, canRestart: !!payment && b.status !== "askida" && b.status !== "iptal" })}`;
  return layout({ ...ctx, active: "abonelik" }, "Abonelik", body);
}

// ---- Kayıt
function signupPage({ csrf, values = {}, error }) {
  return authLayout(
    "Ücretsiz deneyin",
    html`${EXTRA_CSS}<div class="card"><h1>3 gün ücretsiz deneyin</h1>
<p class="muted">Kart bilgisi gerekmez. Hesabınızı açın, 3 dakikada botunuz hazır olsun.</p>
${errBox(error)}
<form method="post" action="/panel/kayit">${csrfField(csrf)}
<label for="business_name">İşletme adı</label><input id="business_name" type="text" name="business_name" value="${values.business_name || ""}" maxlength="80" required>
<label for="sector">Sektör</label><select id="sector" name="sector" required>
<option value="">Seçin</option>${Object.entries(yon.SECTORS).map(([k, s]) => html`<option value="${k}"${sel(values.sector, k)}>${s.label}</option>`)}</select>
<label for="owner_name">Adınız soyadınız</label><input id="owner_name" type="text" name="owner_name" value="${values.owner_name || ""}" maxlength="80" autocomplete="name" required>
<label for="email">E-posta</label><input id="email" type="email" name="email" value="${values.email || ""}" maxlength="120" autocomplete="username" required>
<label for="phone">Cep telefonu</label><input id="phone" type="tel" name="phone" value="${values.phone || ""}" maxlength="20" placeholder="05xx xxx xx xx" inputmode="tel" autocomplete="tel" required>
<label for="password">Şifre (en az 10 karakter)</label><input id="password" type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required>
<div class="hp" aria-hidden="true"><label for="website">Web sitesi</label><input id="website" type="text" name="website" tabindex="-1" autocomplete="off"></div>
${legal.informNotice()}
${legal.acceptanceCheckbox(!!values.sozlesmeler)}
<button class="btn block accent" type="submit">Hesabımı oluştur</button></form>
<p class="muted">Zaten hesabınız var mı? <a href="/panel/giris">Giriş yapın</a></p></div>`
  );
}

// ---- Davet ile hesap açma
// action: kabul formunun adresi (işletme sahibi daveti ya da personel daveti); staffName: personel davetinde gösterilir
function invitePage({ csrf, token, businessName, values = {}, error, action = "/panel/davet", staffName = null }) {
  return authLayout(
    "Hesap oluştur",
    html`<div class="card"><h1>Hesabınızı oluşturun</h1>
<p class="muted"><b>${businessName}</b> paneline ${staffName ? html`<b>${staffName}</b> olarak (yalnızca kendi takviminiz) ` : ""}erişim için davet edildiniz. Bu bağlantı yalnızca bir kez kullanılabilir.</p>
${errBox(error)}
<form method="post" action="${action}">${csrfField(csrf)}<input type="hidden" name="t" value="${token}">
<label for="owner_name">Adınız soyadınız</label><input id="owner_name" type="text" name="owner_name" value="${values.owner_name || ""}" maxlength="80" autocomplete="name" required>
<label for="email">E-posta</label><input id="email" type="email" name="email" value="${values.email || ""}" maxlength="120" autocomplete="username" required>
<label for="password">Şifre (en az 10 karakter)</label><input id="password" type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required>
<label for="password2">Şifre (tekrar)</label><input id="password2" type="password" name="password2" minlength="10" maxlength="200" autocomplete="new-password" required>
<button class="btn block" type="submit">Hesabı oluştur</button></form></div>`
  );
}

// ---- Şifre sıfırlama
function resetPage({ csrf, token, email, error }) {
  return authLayout(
    "Yeni şifre",
    html`<div class="card"><h1>Yeni şifre belirleyin</h1>
<p class="muted">${email} hesabı için. Şifre değişince tüm cihazlardaki oturumlar kapanır.</p>
${errBox(error)}
<form method="post" action="/panel/sifre-sifirla">${csrfField(csrf)}<input type="hidden" name="t" value="${token}">
<label for="password">Yeni şifre (en az 10 karakter)</label><input id="password" type="password" name="password" minlength="10" maxlength="200" autocomplete="new-password" required>
<label for="password2">Yeni şifre (tekrar)</label><input id="password2" type="password" name="password2" minlength="10" maxlength="200" autocomplete="new-password" required>
<button class="btn block" type="submit">Şifreyi kaydet</button></form></div>`
  );
}

function forgotPage() {
  return authLayout(
    "Şifremi unuttum",
    html`<div class="card"><h1>Şifremi unuttum</h1>
<p>Şifre sıfırlama bağlantısı için bizimle iletişime geçin: <a href="tel:+905309302972">${yon.SUPPORT_PHONE}</a> (telefon ya da WhatsApp). Hesabınızın e-posta adresini belirtmeniz yeterli.</p>
<p class="muted">Size tek kullanımlık, 2 saat geçerli bir bağlantı göndereceğiz.</p>
<p><a href="/panel/giris">Girişe dön</a></p></div>`
  );
}

// ---- Yönetim
function adminHome(ctx, { businesses, kurucuLeft, nowMs, flash = null }) {
  const body = html`${EXTRA_CSS}<h1>Yönetim</h1>${flash ? html`<div class="flash ok">${flash}</div>` : ""}
<div class="stats"><div class="stat"><b>${businesses.length}</b><span>İşletme</span></div>
<div class="stat"><b>${kurucuLeft}</b><span>Kalan kurucu kontenjanı (${yon.KURUCU_LIMIT})</span></div></div>
<div class="actions" style="margin:0 0 12px"><a class="btn accent" href="/panel/yonetim/isletmeler/yeni">+ İşletme ekle</a> <a class="btn ghost" href="/panel/yonetim/odemeler">Ödemeler</a> <a class="btn ghost" href="/panel/yonetim/indirim-kodlari">İndirim kodları</a></div>
${businesses.length
  ? html`<div class="scroll"><table class="adm"><thead><tr><th>İşletme</th><th>Durum</th><th>Paket</th><th>Deneme bitişi</th><th>Kayıt</th><th>WhatsApp</th><th>30 gün randevu</th></tr></thead><tbody>
${businesses.map(
  (b) => html`<tr><td><a href="/panel/yonetim/isletmeler/${b.id}">${b.name}</a><div class="muted">${b.emails || "Kullanıcı yok"}</div></td>
<td>${statusBadge(b, nowMs)}</td>
<td>${yon.PLANS[b.plan] || b.plan}<div class="muted">${yon.PERIODS[b.billing_period] || b.billing_period}${b.kurucu ? " · Kurucu" : ""}</div></td>
<td>${b.trial_ends_ms != null ? fmtDateTime(b.trial_ends_ms) : "—"}</td>
<td>${b.created_ms != null ? fmtDate(b.created_ms) : "—"}</td>
<td>${yon.isMetaNumberId(b.phone_number_id) ? html`<span class="badge ok">Bağlı</span>` : html`<span class="badge pas">Hayır</span>`}</td>
<td>${b.appt30}</td></tr>`
)}</tbody></table></div>`
  : html`<div class="card empty">Henüz işletme yok.</div>`}`;
  return layout({ ...ctx, active: "yonetim" }, "Yönetim", body);
}

function businessFields(values, { kurucuLeft, isNew }) {
  return html`<label for="name">İşletme adı</label><input id="name" type="text" name="name" value="${values.name || ""}" maxlength="80" required>
<label for="sector">${isNew ? "Sektör (başlangıç saatleri ve hizmetleri için)" : "Sektör"}</label><select id="sector" name="sector">${Object.entries(yon.SECTORS).map(([k, s]) => html`<option value="${k}"${sel(values.sector, k)}>${s.label}</option>`)}</select>
${isNew ? "" : html`<p class="muted">Sektör değişince personel sorusunun varsayılanı değişir; hizmetler ve saatler aynı kalır.</p>`}
<div class="row"><div><label for="status">Durum</label><select id="status" name="status">${options(yon.STATUSES, values.status)}</select></div>
<div><label for="plan">Paket</label><select id="plan" name="plan">${options(yon.PLANS, values.plan)}</select></div></div>
<label for="billing_period">Ödeme dönemi</label><select id="billing_period" name="billing_period">${options(yon.PERIODS, values.billing_period)}</select>
<label class="check"><input type="checkbox" name="kurucu" value="1"${raw(values.kurucu ? " checked" : "")}> Kurucu müşteri (yalnızca işaret; otomatik indirim uygulanmaz, indirim için kod tanımlayın) · kalan kontenjan: ${kurucuLeft}</label>
<div class="row"><div><label for="trial_date">Deneme bitiş tarihi</label><input id="trial_date" type="date" name="trial_date" value="${values.trial_date || ""}"></div>
<div><label for="trial_time">Saat</label><input id="trial_time" type="time" name="trial_time" value="${values.trial_time || ""}"></div></div>
<p class="muted">Boş bırakılırsa deneme bitişi yok. Saat boşsa 23:59 kabul edilir.</p>
${isNew ? "" : html`<label for="paid_until_date">Ödenen dönemin bitişi (isteğe bağlı)</label><input id="paid_until_date" type="date" name="paid_until_date" value="${values.paid_until_date || ""}">
<p class="muted">Online ödeme gelene kadar elle girilir. Sahip aboneliği panelden iptal ederse erişim bu tarihin sonunda durur; boşsa kayıt tarihine göre dönem sonu kullanılır.</p>`}
<label for="phone_number_id">WhatsApp numara kimliği (Meta "Phone number ID")</label><input id="phone_number_id" type="text" name="phone_number_id" value="${values.phone_number_id || ""}" maxlength="30" inputmode="numeric" placeholder="Boşsa bağlı değil">`;
}

function businessNewPage(ctx, { values = {}, error, kurucuLeft }) {
  const body = html`<h1>İşletme ekle</h1>${errBox(error)}
<form class="card" method="post" action="/panel/yonetim/isletmeler/yeni">${csrfField(ctx.csrf)}
${businessFields(values, { kurucuLeft, isNew: true })}
<div class="actions"><button class="btn" type="submit">Oluştur</button><a class="btn ghost" href="/panel/yonetim">Vazgeç</a></div></form>`;
  return layout({ ...ctx, active: "yonetim" }, "İşletme ekle", body);
}

// WhatsApp formu (Flow) bölümü: WABA kimliği, kurulum ve yayınlama düğmeleri
const FLOW_STATUS = { draft: "Taslak (test için gönderiliyor)", published: "Yayında" };
function flowSection(ctx, id, flow) {
  if (!flow) return "";
  return html`<h2>WhatsApp formu</h2>
<div class="card"><p class="muted">Müşteri sohbet yerine WhatsApp içinde açılan tek bir formdan randevu alır. Form yoksa ya da gönderilemezse düğmeli akış aynen çalışır.</p>
<p>Durum: <b>${flow.flowId ? FLOW_STATUS[flow.status] || flow.status : "Kurulmadı"}</b>${flow.flowId ? html` · <span class="muted">Form kimliği ${flow.flowId}</span>` : ""}</p>
${flow.ready ? "" : html`<div class="flash err">Sunucuda WhatsApp token'ı ya da form anahtarı yok; kurulum yapılamaz.</div>`}
<form method="post" action="/panel/yonetim/isletmeler/${id}/form/waba">${csrfField(ctx.csrf)}
<label for="waba_id">WhatsApp Business hesap kimliği (WABA ID)</label><input id="waba_id" type="text" name="waba_id" value="${flow.wabaId}" maxlength="30" inputmode="numeric" placeholder="Meta'da WhatsApp Manager → Hesap kimliği">
<button class="btn ghost sm" type="submit">Kaydet</button></form>
<form method="post" action="/panel/yonetim/isletmeler/${id}/form/kur">${csrfField(ctx.csrf)}
<p class="muted">Şifreleme anahtarını numaraya yükler, formu oluşturur ya da günceller ve uç noktayı bağlar.</p>
<button class="btn sm" type="submit">WhatsApp formunu kur</button></form>
${flow.flowId && flow.status === "draft"
  ? html`<form method="post" action="/panel/yonetim/isletmeler/${id}/form/yayinla">${csrfField(ctx.csrf)}
<label class="check"><input type="checkbox" name="onay" value="1" required> Yayınlamanın geri alınamadığını biliyorum; yayınlanan form bir daha değiştirilemez (değişiklik için yeni form kurulur).</label>
<button class="btn danger sm" type="submit">Yayınla</button></form>`
  : ""}</div>`;
}

// Kurulum / yayınlama sonucu ve Meta'nın doğrulama hataları
function flowResultPage(ctx, { title, ok, steps, validation, note, backHref }) {
  const body = html`<h1>${title}</h1>
<div class="card">${steps.map((st) => html`<p>${st.ok ? "✅" : "❌"} <b>${st.label}</b>${st.detail ? html`<br><span class="muted">${st.detail}</span>` : ""}</p>`)}
${validation.length
  ? html`<div class="flash err">Meta formu doğrulamadı. Hatalar (Meta'nın kendi metniyle):<ul>${validation.map((v) => html`<li>${v}</li>`)}</ul></div>`
  : ""}
${ok ? html`<div class="flash ok">İşlem tamamlandı.${note ? html` ${note}` : ""}</div>` : html`<p class="muted">İşlem tamamlanamadı. Hata giderildikten sonra tekrar deneyebilirsiniz.</p>`}
<div class="actions"><a class="btn ghost" href="${backHref}">İşletmeye dön</a></div></div>`;
  return layout({ ...ctx, active: "yonetim" }, title, body);
}

function businessEditPage(ctx, { id, values, error, kurucuLeft, users, flash, flow, kurulum, canDelete = false }) {
  const body = html`<h1>${values.name || "İşletme"}</h1>${flash ? html`<div class="flash ok">${flash}</div>` : ""}${errBox(error)}
<form class="card" method="post" action="/panel/yonetim/isletmeler/${id}">${csrfField(ctx.csrf)}
${businessFields(values, { kurucuLeft, isNew: false })}
<div class="actions"><button class="btn" type="submit">Kaydet</button><a class="btn ghost" href="/panel/yonetim">Listeye dön</a></div></form>
<h2>Kullanıcılar</h2>
<div class="card">${users.length
  ? users.map(
      (u) => html`<div class="svc day"><div><b>${u.email}</b> ${u.role === "admin" ? html`<span class="badge ok">Yönetici</span>` : ""}<div class="muted">${u.name || ""}${u.phone ? html` · +${u.phone}` : ""}</div></div>
<form method="post" action="/panel/yonetim/kullanicilar/${u.id}/sifre">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit">Şifre sıfırlama bağlantısı</button></form></div>`
    )
  : html`<p class="muted">Bu işletmenin panel kullanıcısı yok.</p>`}
<form method="post" action="/panel/yonetim/isletmeler/${id}/davet">${csrfField(ctx.csrf)}<button class="btn sm" type="submit">Sahip davet bağlantısı oluştur</button></form>
<p class="muted">Davet bağlantısı 72 saat, şifre sıfırlama bağlantısı 2 saat geçerlidir; ikisi de tek kullanımlıktır.</p></div>
${flowSection(ctx, id, flow)}
${kurulum ? kurulumSection(ctx, id, kurulum) : ""}
${canDelete ? html`<h2>Tehlikeli bölge</h2><div class="card"><p class="muted">İşletmeyi ve tüm verilerini (randevular, müşteriler, personel, hizmetler, panel kullanıcıları, ayarlar) kalıcı olarak siler. Silmeden önce veritabanının yedeği alınır.</p><a class="btn danger sm" href="/panel/yonetim/isletmeler/${id}/sil">İşletmeyi sil</a></div>` : ""}`;
  return layout({ ...ctx, active: "yonetim" }, values.name || "İşletme", body);
}

// İşletmeyi sil: onay sayfası (adı birebir yazılır)
function deletePage(ctx, { business, error }) {
  const blocked = error && /Kendi işletmenizi|Yönetici hesabı/.test(error);
  const body = html`<h1>İşletmeyi sil</h1>${errBox(error)}
<div class="card"><p><b>${business.name}</b> ve ona ait tüm veriler kalıcı olarak silinecek: randevular, müşteriler, personel, hizmetler, panel kullanıcıları, bildirim ve form ayarları.</p>
<p><b>Bu işlem geri alınamaz.</b> Silmeden önce veritabanının tamamının yedeği sunucuda <code>backups</code> klasörüne alınır.</p>
${blocked
  ? html`<div class="actions"><a class="btn ghost" href="/panel/yonetim/isletmeler/${business.id}">İşletmeye dön</a></div>`
  : html`<form method="post" action="/panel/yonetim/isletmeler/${business.id}/sil">${csrfField(ctx.csrf)}
<label for="onay_adi">Onaylamak için işletmenin adını aynen yazın: <b>${business.name}</b></label>
<input id="onay_adi" type="text" name="onay_adi" maxlength="120" autocomplete="off" required>
<div class="actions"><button class="btn danger" type="submit">İşletmeyi kalıcı olarak sil</button><a class="btn ghost" href="/panel/yonetim/isletmeler/${business.id}">Vazgeç</a></div></form>`}</div>`;
  return layout({ ...ctx, active: "yonetim" }, "İşletmeyi sil", body);
}

// Kurulum sihirbazı: ilerleme, botun WhatsApp numarası (wa.me düğmesi için) ve "tamamlandı say"
function kurulumSection(ctx, id, k) {
  return html`<h2>Kurulum sihirbazı</h2>
<div class="card"><p>${k.complete ? "Kurulum tamamlandı." : `Kurulum %${k.percent} tamamlandı.`}${k.required ? "" : html` <span class="muted">(Sihirbazdan önce açılmış işletme; zorunlu yönlendirme yok.)</span>`}</p>
<form method="post" action="/panel/yonetim/isletmeler/${id}/kurulum">${csrfField(ctx.csrf)}
<label for="wa_phone">Botun WhatsApp numarası</label><input id="wa_phone" type="tel" name="wa_phone" value="${k.waPhone}" maxlength="20" inputmode="tel" placeholder="0532 123 45 67">
<p class="muted">Sihirbazın son adımındaki "WhatsApp'ta dene" düğmesi ve QR kod bu numaraya açılır. Numara kimliği bağlı değilse kullanılmaz.</p>
<button class="btn sm" type="submit" name="islem" value="numara">Numarayı kaydet</button></form>
${k.complete ? "" : html`<form method="post" action="/panel/yonetim/isletmeler/${id}/kurulum" style="margin-top:10px">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit" name="islem" value="tamam">Kurulumu tamamlandı say</button></form>`}</div>`;
}

function linkPage(ctx, { title, link, expiresMs, note, backHref }) {
  const body = html`${EXTRA_CSS}<h1>${title}</h1>
<div class="card"><p>Bu bağlantıyı kopyalayıp kişiye WhatsApp ya da e-postayla gönderin. Sayfadan çıkınca tekrar gösterilmez.</p>
<div class="linkbox">${link}</div>
<p class="muted">Son geçerlilik: ${fmtDateTime(expiresMs)} · Tek kullanımlık.${note ? html` ${note}` : ""}</p>
<div class="actions"><a class="btn ghost" href="${backHref}">Geri dön</a></div></div>`;
  return layout({ ...ctx, active: "yonetim" }, title, body);
}

module.exports = {
  EXTRA_CSS,
  fmtDateTime,
  tl,
  longDate,
  deletePage,
  cancelConfirmPage,
  banner,
  subscriptionPage,
  signupPage,
  invitePage,
  resetPage,
  forgotPage,
  adminHome,
  businessNewPage,
  businessEditPage,
  flowResultPage,
  linkPage,
  isoDate,
  fmtDateTime,
  KVKK_URL,
  TERMS_URL,
};
