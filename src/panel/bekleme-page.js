// Panel: bekleyenler (bekleme listesi ve tekrar gelme zamanı gelenler) ve randevu bağlantısı / QR / afiş.
// Müşteriye otomatik mesaj gitmeyen durumlarda sahip, kendi telefonundan hazır metinli wa.me bağlantısıyla yazar.
const bekleme = require("../bekleme");
const qr = require("../qr");
const { html, raw, layout, csrfField, takviEmpty, doc } = require("./views");
const { fmtDate, fmtTime } = require("../time");
const { clean, intIn } = require("./forms");

const phoneOf = (row) => row.known_phone || (/^\d{10,15}$/.test(row.key || row.customer_key || "") ? row.key || row.customer_key : null);
const wa = (phone, text) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;

function listPage(ctx, { waiting, due }) {
  const b = ctx.business;
  const body = html`<h1>Bekleyenler</h1>
<h2>Bekleme listesi</h2>
<p class="muted">Dolu bir güne randevu isteyip "Yer açılırsa haber ver" diyen müşteriler. Bir randevu iptal edilince bot, son 24 saatte yazmış ilk müşteriye kendisi haber verir; diğerlerine buradan siz yazabilirsiniz.</p>
${waiting.length
  ? html`<ul class="list">${waiting.map((w) => { const p = phoneOf(w); return html`<li class="appt"><div class="i"><b>${w.known_name || "İsimsiz müşteri"}</b> · ${w.service_name}<div class="muted">${fmtDate(w.day_start + 12 * 3600 * 1000)}${w.offered_ms ? " · teklif gönderildi" : ""}</div></div>
<div class="s">${p ? html`<a class="btn sm" href="${wa(p, `Merhaba, ${b.name} olarak yazıyoruz. ${fmtDate(w.day_start + 12 * 3600 * 1000)} için ${w.service_name} randevusunda yer açıldı, ister misiniz?`)}" target="_blank" rel="noopener">WhatsApp'tan yaz</a>` : ""}
<form method="post" action="/panel/bekleyenler/sil" style="display:inline">${csrfField(ctx.csrf)}<input type="hidden" name="id" value="${w.id}"><button class="btn ghost sm" type="submit">Sil</button></form></div></li>`; })}</ul>`
  : takviEmpty("Bekleme listesinde kimse yok.", "smile")}
<h2>Tekrar gelme zamanı gelenler</h2>
<p class="muted">Hizmetlerde "tekrar gelme" süresi seçtiyseniz (ör. saç kesimi 4 hafta), süresi dolan ve yeni randevusu olmayan müşteriler burada listelenir.</p>
${due.length
  ? html`<ul class="list">${due.map((d) => { const p = phoneOf(d); return html`<li class="appt"><div class="i"><b>${d.name || "İsimsiz müşteri"}</b> · ${d.service_name}<div class="muted">Son ziyaret: ${fmtDate(d.start_ms)}</div></div>
<div class="s">${p ? html`<a class="btn sm" href="${wa(p, `Merhaba${d.name ? " " + d.name : ""}, ${b.name} olarak yazıyoruz. ${d.service_name} zamanınız geldi; uygun bir gün için randevu ister misiniz?`)}" target="_blank" rel="noopener">WhatsApp'tan yaz</a>` : html`<span class="muted">Telefon yok</span>`}</div></li>`; })}</ul>`
  : html`<p class="muted">Şu an tekrar gelme zamanı gelen müşteri yok.</p>`}`;
  return layout({ ...ctx, active: "bekleyenler" }, "Bekleyenler", body);
}

function linkPage(ctx, { slug, error }) {
  const b = ctx.business;
  const url = `${bekleme.publicBase()}/r/${slug}`;
  const body = html`<h1>Randevu bağlantınız</h1>
<p class="muted">Bu bağlantıyı Google İşletme Profili'nize, Instagram biyografinize ya da web sitenize ekleyin. Açan kişi doğrudan WhatsApp'tan size "randevu almak istiyorum" diye yazar.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${b.wa_phone ? "" : html`<div class="flash err">İşletmenizin WhatsApp numarası henüz bağlanmadı; bağlantı açıldığında "yakında" sayfası görünür.</div>`}
<div class="card"><label for="link">Bağlantınız (dokunup kopyalayın)</label><input id="link" type="text" readonly value="${url}">
<div style="max-width:220px;margin:14px auto">${raw(qr.toSvg(url, { label: "Randevu bağlantısı QR kodu" }))}</div>
<div class="actions"><a class="btn accent" href="/panel/randevu-linki/afis" target="_blank" rel="noopener">Yazdırılabilir afiş (A5)</a></div></div>
<form class="card" method="post" action="/panel/randevu-linki">${csrfField(ctx.csrf)}<label for="slug">Kısa ad</label><input id="slug" type="text" name="slug" value="${slug}" maxlength="40" placeholder="ornek-kuafor">
<p class="muted">Yalnızca harf, rakam ve tire. Değiştirirseniz eski bağlantı çalışmaz; basılı afişleri yenileyin.</p><button class="btn block" type="submit">Kaydet</button></form>`;
  return layout({ ...ctx, active: "link" }, "Randevu bağlantısı", body);
}

function posterPage(ctx, { slug }) {
  const url = `${bekleme.publicBase()}/r/${slug}`;
  const css = `@page{size:A5;margin:12mm}body{font-family:system-ui,sans-serif;text-align:center;color:#12343B}h1{font-size:28px;margin:8mm 0 4mm}p{font-size:16px}.qr{width:90mm;margin:6mm auto}.u{font-size:13px;word-break:break-all;color:#0E7490}@media print{.np{display:none}}`;
  return doc("Afiş", raw(`<style>${css}</style><h1>WhatsApp'tan randevu alın</h1><p><b>${String(ctx.business.name).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";")}</b></p><p>Telefonunuzun kamerasıyla QR kodu okutun, size hemen cevap verelim.</p><div class="qr">${qr.toSvg(url, { label: "Randevu QR kodu" })}</div><p class="u">${url}</p><p class="np">Tarayıcınızın “Yazdır” komutuyla A5 olarak yazdırın.</p>`));
}

function handle(r, ctx, { db, path, method, body, t }) {
  const b = ctx.business;
  if (path === "/panel/bekleyenler" && method === "GET") return r.send(200, listPage(ctx, { waiting: bekleme.listWaiting(db, b.id, t), due: bekleme.rebookDue(db, b.id, t) }));
  if (path === "/panel/bekleyenler/sil" && method === "POST") {
    const id = intIn(body.id, 1, 1e12);
    if (id) bekleme.setStatus(db, b.id, id, "silindi");
    return r.redirect("/panel/bekleyenler");
  }
  if (path === "/panel/randevu-linki") {
    if (method === "POST") {
      const res = bekleme.setSlug(db, b.id, clean(body.slug, 60));
      if (res.error) return r.send(400, linkPage(ctx, { slug: bekleme.ensureSlug(db, b), error: res.error }));
      return r.redirect("/panel/randevu-linki?m=link");
    }
    return r.send(200, linkPage(ctx, { slug: bekleme.ensureSlug(db, b) }));
  }
  if (path === "/panel/randevu-linki/afis" && method === "GET") return r.send(200, posterPage(ctx, { slug: bekleme.ensureSlug(db, b) }));
  return null;
}

const PATHS = /^\/panel\/(bekleyenler|bekleyenler\/sil|randevu-linki|randevu-linki\/afis)$/;
module.exports = { handle, PATHS };
