// Panel: Google Takvim bağlantısı. Ortam değişkenleri yoksa hiçbir şey gösterilmez.
// GET /panel/google/bagla (Google'a yönlendirir; form değil bağlantı, çünkü sayfa güvenlik kuralı formun başka siteye gitmesine izin vermez),
// GET /panel/google/geri-donus (state ve PKCE ile), POST /panel/google/kaldir | ayar | gizle | yeniden (CSRF korumalı).
const gt = require("../google-takvim");
const { html, raw, csrfField } = require("./views");
const { fmtDate, fmtTime } = require("../time");

const PATHS = /^\/panel\/google\/(bagla|geri-donus|kaldir|ayar|gizle|yeniden)$/;
const FLASH = {
  google_bagli: "Google Takvim bağlandı ✓",
  google_kaldirildi: "Google Takvim bağlantısı kaldırıldı.",
  google_ayar: "Google Takvim ayarları kaydedildi.",
  google_hata: "Google Takvim bağlanamadı. Lütfen tekrar deneyin.",
  google_iptal: "Google Takvim bağlantısı yapılmadı.",
  google_yeniden: "Bekleyen randevular yeniden gönderilecek.",
};
const WARN = new Set(["google_hata"]);

// Randevular sayfasının üstünde: bağlı değilse kapatılabilir davet şeridi, bağlıysa küçük bir işaret
function bar(ctx, db) {
  if (!gt.enabled()) return "";
  const b = ctx.business;
  if (gt.connected(db, b.id)) {
    const failed = gt.failedCount(db, b.id);
    return html`<p class="muted" style="margin:0 0 8px"><a href="/panel/ayarlar#google">Google Takvim bağlı ✓</a>${failed ? html` · <b>Senkronizasyon bekliyor</b>` : ""}</p>`;
  }
  if (Number(b.google_bar_hidden) === 1) return "";
  return html`<div class="card" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:200px">📅 Randevular Google Takvim'inizde de görünsün mü?</span>
<a class="btn sm" href="/panel/google/bagla">Google hesabını bağla</a>
<form method="post" action="/panel/google/gizle" style="margin:0">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit" aria-label="Bu öneriyi kapat">✕</button></form></div>`;
}

// Ayarlar sayfasındaki kart
function card(ctx, db, nowMs) {
  if (!gt.enabled()) return "";
  const l = gt.getLink(db, ctx.business.id);
  const on = !!(l && l.enc_refresh);
  if (!on) {
    return html`<div class="card" id="google"><b>Google Takvim bağlantısı</b>
<p class="muted">Randevularınız kendi Google Takvim'inizde de görünür; Google Takvim'inizdeki dolu saatlerde bot randevu vermez. Müşterileriniz bunu görmez.</p>
${l && l.last_error === "yetki_kaldirildi" ? html`<p class="muted">Google'da izin kaldırılmış, yeniden bağlayabilirsiniz.</p>` : ""}
<div class="actions"><a class="btn" href="/panel/google/bagla">Google hesabımı bağla</a></div></div>`;
  }
  const chk = (v) => raw(v ? " checked" : "");
  const pending = gt.pendingCount(db, ctx.business.id);
  const failed = gt.failedCount(db, ctx.business.id);
  return html`<div class="card" id="google"><b>Google Takvim bağlantısı</b>
<p>Bağlı ✓ ${l.last_sync_ms ? html`<span class="muted">· son eşitleme ${fmtDate(l.last_sync_ms)} ${fmtTime(l.last_sync_ms)}</span>` : ""}</p>
${failed ? html`<p><b>Senkronizasyon bekliyor</b> <span class="muted">(${pending} randevu Google'a gönderilemedi, otomatik yeniden denenecek)</span></p>
<form method="post" action="/panel/google/yeniden">${csrfField(ctx.csrf)}<button class="btn ghost sm" type="submit">Şimdi yeniden dene</button></form>` : ""}
<form method="post" action="/panel/google/ayar">${csrfField(ctx.csrf)}
<label for="calendar_id">Hangi takvim (boş: ana takvim)</label><input id="calendar_id" type="text" name="calendar_id" value="${l.calendar_id === "primary" ? "" : l.calendar_id}" maxlength="200" placeholder="Ana takvim">
<label class="check"><input type="checkbox" name="push_on" value="1"${chk(l.push_on)}> Randevuları Google Takvim'ime ekle</label>
<label class="check"><input type="checkbox" name="block_on" value="1"${chk(l.block_on)}> Google Takvim'imdeki dolu saatlerde randevu verme</label>
<label class="check"><input type="checkbox" name="full_name" value="1"${chk(l.full_name)}> Etkinlikte müşterinin tam adı görünsün (kapalıyken yalnızca baş harfi)</label>
<p class="muted">Etkinliğe telefon numarası yazılmaz.</p>
<button class="btn block" type="submit">Kaydet</button></form>
<form method="post" action="/panel/google/kaldir">${csrfField(ctx.csrf)}<button class="btn ghost" type="submit">Bağlantıyı kaldır</button></form></div>`;
}

async function handle(r, ctx, { db, path, method, body, url, t }) {
  if (!gt.enabled()) return null; // özellik kapalı: sayfa yokmuş gibi
  const bid = ctx.business.id;
  if (path === "/panel/google/bagla" && method === "GET") return r.redirect(gt.authUrl(db, bid, t));
  if (path === "/panel/google/geri-donus" && method === "GET") {
    const res = await gt.handleCallback(db, bid, { state: url.searchParams.get("state"), code: url.searchParams.get("code"), error: url.searchParams.get("error") }, t);
    if (res.ok) return r.redirect("/panel/randevular?m=google_bagli");
    return r.redirect(`/panel/ayarlar?m=${res.error === "iptal" ? "google_iptal" : "google_hata"}`);
  }
  if (method !== "POST") return null;
  if (path === "/panel/google/kaldir") {
    await gt.disconnect(db, bid);
    return r.redirect("/panel/ayarlar?m=google_kaldirildi");
  }
  if (path === "/panel/google/ayar") {
    const ok = gt.saveSettings(db, bid, { calendarId: body.calendar_id, pushOn: body.push_on === "1", blockOn: body.block_on === "1", fullName: body.full_name === "1" });
    return r.redirect(`/panel/ayarlar?m=${ok ? "google_ayar" : "google_hata"}`);
  }
  if (path === "/panel/google/gizle") {
    db.prepare("UPDATE businesses SET google_bar_hidden = 1 WHERE id = ?").run(bid);
    return r.redirect("/panel/randevular");
  }
  if (path === "/panel/google/yeniden") {
    gt.retryAll(db, bid, t);
    return r.redirect("/panel/ayarlar?m=google_yeniden");
  }
  return null;
}

module.exports = { PATHS, FLASH, WARN, bar, card, handle };
