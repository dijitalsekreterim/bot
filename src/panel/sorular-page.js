// Panel: botun cevaplayamadığı sorular (/panel/sorular). Sahip cevabı tek adımda "ek soru" olarak ekler;
// bot bir sonraki benzer soruda bu cevabı verir. Her sorgu giriş yapan işletmeyle sınırlıdır.
const sss = require("../sss");
const { html, layout, csrfField, takviEmpty } = require("./views");
const { fmtDate, fmtTime } = require("../time");
const { clean, intIn } = require("./forms");

function listPage(ctx, { questions, extra, error }) {
  const full = extra.sss.length >= sss.MAX_SSS;
  const body = html`<h1>Cevaplanamayan sorular</h1>
<p class="muted">Müşterilerin bota sorduğu ama bilgisini girmediğiniz sorular (en yeni ${sss.MAX_QUESTIONS} tanesi). Cevabı yazıp eklediğinizde bot bir dahakine bilir.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${full ? html`<div class="flash err">Ek soru sınırı (${sss.MAX_SSS}) doldu. Yeni cevap eklemek için <a href="/panel/bilgiler">İşletme bilgileri</a> sayfasından eski bir soruyu silin.</div>` : ""}
${questions.length
  ? questions.map((q) => html`<div class="card"><p><b>"${q.question}"</b><br><span class="muted">${fmtDate(q.created_ms)} ${fmtTime(q.created_ms)}</span></p>
${full ? "" : html`<form method="post" action="/panel/sorular/cevapla">${csrfField(ctx.csrf)}<input type="hidden" name="id" value="${q.id}">
<label for="a${q.id}">Cevap</label><input id="a${q.id}" type="text" name="a" maxlength="${sss.LIMITS.a}" required placeholder="Örn. Evet, kartla ödeme alıyoruz.">
<div class="actions"><button class="btn" type="submit">Cevabı ekle</button></div></form>`}
<form method="post" action="/panel/sorular/sil">${csrfField(ctx.csrf)}<input type="hidden" name="id" value="${q.id}"><button class="btn ghost sm" type="submit">Sil</button></form></div>`)
  : takviEmpty("Şu an cevaplanamayan soru yok. Bot her soruyu bildiği bilgilerle cevaplıyor.", "smile")}
<p><a href="/panel/bilgiler">İşletme bilgilerini düzenle →</a></p>`;
  return layout({ ...ctx, active: "sorular" }, "Cevaplanamayan sorular", body);
}

function handle(r, ctx, { db, path, method, body }) {
  const bid = ctx.business.id;
  const show = (status, error) => r.send(status, listPage(ctx, { questions: sss.listQuestions(db, bid), extra: sss.getExtra(db, bid), error }));
  if (path === "/panel/sorular" && method === "GET") return show(200);
  if (method !== "POST") return r.redirect("/panel/sorular");
  const id = intIn(body.id, 1, 1e12);
  const q = id && sss.getQuestion(db, bid, id);
  if (!q) return r.redirect("/panel/sorular");
  if (path === "/panel/sorular/sil") {
    sss.deleteQuestion(db, bid, id);
    return r.redirect("/panel/sorular?m=soru_silindi");
  }
  if (path === "/panel/sorular/cevapla") {
    const a = clean(body.a, sss.LIMITS.a + 1);
    if (!a) return show(400, "Cevabı yazın.");
    if ([...a].length > sss.LIMITS.a) return show(400, `Cevap en fazla ${sss.LIMITS.a} karakter olabilir.`);
    const extra = sss.getExtra(db, bid);
    if (extra.sss.length >= sss.MAX_SSS) return show(400, `Ek soru sınırı (${sss.MAX_SSS}) doldu.`);
    extra.sss.push({ q: q.question.slice(0, sss.LIMITS.q), a });
    sss.saveExtra(db, bid, extra);
    sss.deleteQuestion(db, bid, id);
    return r.redirect("/panel/sorular?m=soru_cevaplandi");
  }
  return r.redirect("/panel/sorular");
}

module.exports = { handle };
