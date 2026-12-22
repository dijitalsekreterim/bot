// Panel: botun cevaplayamadığı sorular (/panel/sorular). Sahip cevabı tek adımda "ek soru" olarak ekler;
// bot bir sonraki benzer soruda bu cevabı verir. Her sorgu giriş yapan işletmeyle sınırlıdır.
const sss = require("../sss");
const { html, raw, layout, csrfField, takviEmpty } = require("./views");
const { fmtDate, fmtTime } = require("../time");
const { clean, intIn } = require("./forms");
const ai = require("../yapay-zeka");

// Yapay zekâ açma kutusu: yalnızca sunucuda AI_ENABLED ve anahtar varsa görünür (varsayılan kapalı)
function aiBox(ctx, db, t) {
  if (!ai.globallyEnabled()) return "";
  const on = Number(ctx.business.ai_on) === 1;
  return html`<form class="card" method="post" action="/panel/sorular/yapay-zeka">${csrfField(ctx.csrf)}
<label class="check"><input type="checkbox" name="on" value="1"${raw(on ? " checked" : "")}> Yapay zekâ ile akıcı cevap (deneme)</label>
<p class="muted">Bot, sorulara yalnızca İşletme bilgileri ve bu sayfadaki cevaplarınızla daha doğal cevap verir. Bilgi yoksa uydurmaz, soru yine buraya düşer. Randevu alma, iptal ve değiştirme her zaman eskisi gibi çalışır. Müşterinin telefonu ve adı gönderilmez; mesajdaki telefon, e-posta, kimlik ve kart numaraları gizlenir.${on ? ` Bugün ${ai.usageToday(db, ctx.business.id, t)} / ${ai.dailyLimit()} cevap.` : ""}</p>
<button class="btn sm" type="submit">Kaydet</button></form>`;
}

function listPage(ctx, { questions, extra, error, aiHtml = "" }) {
  const full = extra.sss.length >= sss.MAX_SSS;
  const body = html`<h1>Cevaplanamayan sorular</h1>
<p class="muted">Müşterilerin bota sorduğu ama bilgisini girmediğiniz sorular (en yeni ${sss.MAX_QUESTIONS} tanesi). Cevabı yazıp eklediğinizde bot bir dahakine bilir.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
${aiHtml}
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

function handle(r, ctx, { db, path, method, body, t = Date.now() }) {
  const bid = ctx.business.id;
  const show = (status, error) => r.send(status, listPage(ctx, { questions: sss.listQuestions(db, bid), extra: sss.getExtra(db, bid), error, aiHtml: aiBox(ctx, db, t) }));
  if (path === "/panel/sorular" && method === "GET") return show(200);
  if (method !== "POST") return r.redirect("/panel/sorular");
  if (path === "/panel/sorular/yapay-zeka") {
    if (!ai.globallyEnabled()) return r.redirect("/panel/sorular");
    ai.setEnabled(db, bid, body.on === "1");
    return r.redirect("/panel/sorular?m=yapay_zeka");
  }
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
