// Panel: /panel/bildirimler — işletme sahibine WhatsApp bildirim ayarları ve test bildirimi.
const notify = require("../notify");
const rehber = require("../rehber");
const { html, raw, layout, csrfField } = require("./views");

const FLASH = {
  kaydedildi: ["ok", "Bildirim ayarları kaydedildi."],
  test_sent: ["ok", "Test bildirimi gönderildi. WhatsApp'ınızı kontrol edin."],
  test_template: ["ok", "Test bildirimi onaylı şablonla gönderildi. WhatsApp'ınızı kontrol edin."],
  test_skipped: [
    "err",
    "Test bildirimi gönderilemedi: bu numaradan son 24 saatte işletme numaranıza yazılmamış. İşletme numaranıza bir mesaj (ör. \"merhaba\") atıp tekrar deneyin.",
  ],
  test_failed: ["err", "Test bildirimi gönderilemedi. Numarayı kontrol edip biraz sonra tekrar deneyin."],
  test_no_phone: ["err", "Önce bildirim numaranızı girip kaydedin."],
  test_no_sender: ["err", "WhatsApp bağlantısı ayarlı değil, bildirim gönderilemiyor."],
};

const HINT =
  "Bildirimlerin gelmesi için bu numaradan işletme numaranıza en az günde bir kez yazmanız gerekir (Meta kuralı) — şablon onaylanınca bu gerekmez.";

// Ekranda gösterim: 905321234567 -> 0532 123 45 67
function displayPhone(p) {
  const s = String(p || "");
  return /^90\d{10}$/.test(s) ? `0${s.slice(2, 5)} ${s.slice(5, 8)} ${s.slice(8, 10)} ${s.slice(10)}` : s;
}

function page(ctx, { values, error }) {
  const box = (name, label, help) =>
    html`<label class="check"><input type="checkbox" name="${name}" value="1"${raw(values[name] ? " checked" : "")}> ${label}</label>${help ? html`<p class="muted" style="margin:-8px 0 8px 28px">${help}</p>` : ""}`;
  const body = html`<h1>Bildirimler</h1>
<p class="muted">Yeni randevu ve iptallerde işletme numaranızdan size WhatsApp mesajı gelir.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="/panel/bildirimler">${csrfField(ctx.csrf)}
<label for="notify_phone">Bildirim gelecek telefon numaranız</label>
<input id="notify_phone" type="tel" name="notify_phone" value="${values.notify_phone || ""}" maxlength="25" placeholder="05xx xxx xx xx" inputmode="tel" autocomplete="tel">
${box("notify_new", "Müşteri bottan randevu aldığında bildir")}
${box("notify_cancel", "Müşteri randevusunu iptal ettiğinde bildir")}
${box("notify_manual", "Panelden elle eklediğim randevuları da bildir")}
${box("notify_daily_summary", "Her sabah 08:00'de günün randevu listesini gönder")}
<p class="muted">Panelden kendi yaptığınız iptaller için bildirim gönderilmez.</p>
<button class="btn block" type="submit">Kaydet</button></form>
<div class="card"><p><b>Önemli:</b> ${HINT}</p>
<form method="post" action="/panel/bildirimler/test">${csrfField(ctx.csrf)}<button class="btn ghost" type="submit" data-takvi="test">Test bildirimi gönder</button></form></div>`;
  return layout({ ...ctx, active: "bildirimler" }, "Bildirimler", body);
}

// Router'dan çağrılır; path /panel/bildirimler ya da /panel/bildirimler/test
async function handle(r, ctx, { db, path, method, body, url, t }) {
  const bid = ctx.business.id;
  const m = url.searchParams.get("m");
  const flash = m && Object.hasOwn(FLASH, m) ? { type: FLASH[m][0], text: FLASH[m][1] } : ctx.flash;
  const c = { ...ctx, flash };

  if (path === "/panel/bildirimler/test") {
    if (method !== "POST") return r.redirect("/panel/bildirimler");
    const result = await notify.sendTest(db, bid, t);
    if (result === "sent" || result === "template") rehber.markTest(db, bid, t); // kurulum rehberinin 6. adımı
    const key = FLASH[`test_${result}`] ? `test_${result}` : "test_failed";
    return r.redirect(`/panel/bildirimler?m=${key}`);
  }

  if (method === "GET") {
    const s = notify.getSettings(db, bid);
    // Hiç kaydedilmemişse kayıtta verilen cep telefonu hazır gelir (tekrar sorulmasın); kaydetmeden açılmaz
    let phone = s.notify_phone;
    if (!phone && s.updated_ms == null) {
      const u = db.prepare("SELECT phone FROM panel_users WHERE business_id = ? AND phone IS NOT NULL ORDER BY id LIMIT 1").get(bid);
      if (u && notify.normalizeOwnerPhone(u.phone).phone) phone = u.phone;
    }
    const values = {
      notify_phone: displayPhone(phone),
      notify_new: !!s.notify_new,
      notify_cancel: !!s.notify_cancel,
      notify_manual: !!s.notify_manual,
      notify_daily_summary: !!s.notify_daily_summary,
    };
    return r.send(200, page(c, { values }));
  }
  const v = notify.validateSettings(body);
  if (v.error) return r.send(400, page({ ...ctx, flash: null }, { values: v.values, error: v.error }));
  notify.saveSettings(db, bid, v.settings, t);
  return r.redirect("/panel/bildirimler?m=kaydedildi");
}

module.exports = { handle, page, displayPhone, HINT };
