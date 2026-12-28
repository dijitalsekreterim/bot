// İşletme sahibinin panelinden PayTR ile aylık ya da yıllık abonelik ödemesi ve PayTR bildirim uç noktası.
// - Özellik PAYTR_MERCHANT_ID / KEY / SALT girilmediyse tamamen gizlidir (sayfalar 404, eski "yakında" metni).
// - Tutar sunucuda paket tablosundan hesaplanır; formdan yalnızca paket, ödeme dönemi, indirim kodu ve sözleşme onayı alınır.
// - Abonelik yalnızca doğrulanmış bildirimle değişir; sonuç sayfaları sadece durumu gösterir.
// - Kayıtlara e-posta, ad, telefon, adres, token ya da özet yazılmaz; yalnızca kısa bir kod ve işletme numarası.
const { html, raw, layout, csrfField } = require("./views");
const yv = require("./yonetim-views");
const auth = require("./auth");
const yon = require("../yonetim");
const odeme = require("../odeme");
const paytr = require("../paytr");
const legal = require("../legal");
const { fmtTime, fmtDate, startOfLocalDay, DAY_MS } = require("../time");

const CONTRACT_URL = legal.URLS.mesafeli_satis;
const PREINFO_URL = legal.URLS.on_bilgilendirme;
const MAX_CALLBACK_BODY = 16 * 1024;
const OID_RE = /^[A-Za-z0-9]{1,64}$/;

// Ödeme sayfası: yalnızca burada PayTR'nin iframe'i ve boyutlandırma betiğine izin verilir. frame-src https: olmalı:
// gerçek ödemede iframe 3D Secure için kartın bankasının sayfasına gider ve alan adı her bankada farklıdır
// (yalnızca paytr.com'a izin verilince banka sayfası engelleniyordu; test modunda 3D olmadığı için görünmez).
// Betikler yine yalnızca kendi sitemizden ve PayTR'den yüklenir.
const PAY_CSP =
  "default-src 'self'; script-src 'self' https://www.paytr.com; frame-src 'self' https:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
// Sonuç sayfaları PayTR iframe'inin içinde açılabilir (aynı kökenli üst sayfa)
const RESULT_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'self'; base-uri 'none'; object-src 'none'";

// 107880 -> "1.078,80"
function money(kurus) {
  const n = Math.round(Number(kurus) || 0);
  const lira = String(Math.floor(Math.abs(n) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${n < 0 ? "-" : ""}${lira},${String(Math.abs(n) % 100).padStart(2, "0")}`;
}
const fmtDT = (ms) => (ms == null ? "—" : `${fmtDate(ms)} ${fmtTime(ms)}`);
const PERIOD_MONTHS = { aylik: 1, yillik: odeme.YEARLY_MONTHS };
const periodLabel = (months) => (months === odeme.YEARLY_MONTHS ? "1 yıl" : `${months} ay`);
const canPay = (b) => b.status !== "askida" && b.status !== "iptal";

const STATIC_JS = `// Ödeme sayfası: PayTR iframe boyutlandırma ve sonuç sayfasında ödeme durumunu bekleme (en fazla 60 sn)
(function () {
  if (window.iFrameResize && document.getElementById("paytriframe")) window.iFrameResize({}, "#paytriframe");
  var el = document.querySelector("[data-odeme-durum]");
  if (!el) return;
  var oid = el.getAttribute("data-odeme-durum");
  var msg = document.getElementById("odeme-mesaj");
  var start = Date.now();
  function go(url) { try { window.top.location.href = url; } catch (e) { window.location.href = url; } }
  function tick() {
    fetch("/panel/odeme/durum?s=" + encodeURIComponent(oid), { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var d = j && j.durum;
        if (d === "odendi") return go("/panel/abonelik?m=odeme_tamam");
        if (d === "basarisiz") return go("/panel/odeme/hata?s=" + encodeURIComponent(oid));
        if (Date.now() - start < 60000) return setTimeout(tick, 3000);
        if (msg) msg.textContent = "Ödemenizin onayı beklenenden uzun sürüyor. Birkaç dakika sonra Abonelik sayfasındaki Ödeme geçmişine bakabilirsiniz.";
      })
      .catch(function () { if (Date.now() - start < 60000) setTimeout(tick, 3000); });
  }
  tick();
})();
`;

function createOdemePage({ db, cfg, fetch, base, log = () => {}, now = Date.now, normalizePhone }) {
  const enabled = !!cfg;

  // PayTR telefon (en az 10 rakam) ve adres ister. Hesapta yoksa ödeme formunda sorulur: telefon hesaba kaydedilir,
  // adres yalnızca bu ödemede kullanılır (businesses.address botun müşteriye söylediği adrestir, buradan değişmez).
  const payer = (userId) => db.prepare("SELECT email, name, phone FROM panel_users WHERE id = ?").get(userId) || {};
  const savedPhone = (user) => normalizePhone(user.phone).phone || null;
  const savedAddress = (b) => {
    const a = String(b.address || "").trim();
    return a.length >= 5 ? a : "";
  };

  // ---- Üst uyarı (ödeme açıkken yonetim-views.banner yerine)
  function banner(access, b, nowMs) {
    if (!enabled) return yv.banner(access);
    const payBtn = canPay(b) ? html` <a class="btn sm accent" href="/panel/abonelik">Paketi seç ve öde</a>` : "";
    if (!access.ok) {
      if (!canPay(b)) return yv.banner(access);
      const why = { deneme_bitti: "Deneme süreniz sona erdi.", odeme_gecikti: "Ödeme süreniz doldu.", iptal: "Aboneliğiniz sona erdi." }[access.reason] || "Hesabınız kapalı.";
      return html`<div class="flash err"><b>${why}</b> Panel şu an sadece görüntüleme modunda ve bot yeni randevu almıyor. Devam etmek için ödeme yapabilirsiniz.${payBtn}</div>`;
    }
    if (access.trialMsLeft != null) {
      const days = Math.round((startOfLocalDay(Number(b.trial_ends_ms)) - startOfLocalDay(nowMs)) / DAY_MS);
      if (days <= 0) return html`<div class="flash err"><b>Deneme süreniz bugün ${fmtTime(Number(b.trial_ends_ms))}'de bitiyor.</b> Botunuzun durmaması için paketinizi seçin.${payBtn}</div>`;
      if (days === 1) return html`<div class="flash err"><b>Deneme süreniz yarın bitiyor.</b> Botunuzun durmaması için paketinizi seçin.${payBtn}</div>`;
      return yv.banner(access);
    }
    if (access.graceMsLeft != null) {
      const left = Math.max(1, Math.ceil(access.graceMsLeft / DAY_MS));
      return html`<div class="flash err"><b>Ödenen döneminiz ${fmtDT(Number(b.paid_until_ms))} tarihinde bitti.</b> Hizmetin kesilmemesi için ${left} gün içinde ödeme yapın.${payBtn}</div>`;
    }
    if (access.paidMsLeft != null && access.paidMsLeft <= 3 * DAY_MS && b.cancel_at_ms == null) {
      return html`<div class="flash ok">Ödenen döneminiz ${fmtDT(Number(b.paid_until_ms))} tarihinde bitiyor. Kesinti olmaması için ödemenizi şimdiden yapabilirsiniz.${payBtn}</div>`;
    }
    return "";
  }

  // ---- Abonelik sayfasındaki ödeme bölümü
  function section(ctx, { nowMs, codeText = "", codeError = null, formError = null, contact = {} }) {
    const b = ctx.business;
    const history = odeme.listForBusiness(db, b.id);
    const histHtml = html`<h2>Ödeme geçmişi</h2>${
      history.length
        ? html`<div class="scroll"><table class="adm"><tr><th>Tarih</th><th>Paket</th><th>Tutar</th><th>Durum</th><th>Sipariş no</th></tr>${history.map(
            (p) =>
              html`<tr><td>${fmtDT(p.paid_ms || p.created_ms)}</td><td>${yon.PLANS[p.plan] || p.plan}${p.months > 1 ? ` × ${p.months} ay` : ""}${p.discount_code ? html`<div class="muted">${p.discount_code} indirimi</div>` : ""}</td><td>${money(p.total_kurus)} TL</td><td>${odeme.STATUSES[p.status] || p.status}${p.status === "basarisiz" && p.failed_reason ? html`<div class="muted">${p.failed_reason}</div>` : ""}</td><td><code>${p.merchant_oid}</code></td></tr>`
          )}</table></div>`
        : html`<p class="muted">Henüz ödeme yok.</p>`
    }`;
    if (!canPay(b)) {
      return html`<h2>Paketi seç ve öde</h2><div class="card"><p>Hesabınız askıda ya da kapalı olduğu için online ödeme yapılamıyor. Lütfen bizimle iletişime geçin: <a href="tel:+905309302972">${yon.SUPPORT_PHONE}</a></p></div>${histHtml}`;
    }
    let quotes = Object.keys(yon.PLANS).map((k) => [k, odeme.quote(db, b.id, k, codeError ? "" : codeText, nowMs)]);
    if (quotes.some(([, q]) => q.error)) quotes = Object.keys(yon.PLANS).map((k) => [k, odeme.quote(db, b.id, k, "", nowMs)]);
    const disc = quotes[0][1].discount;
    const discLine = disc
      ? html`<div class="flash ok">${disc.code} indirimi uygulanıyor: ${disc.kind === "yuzde" ? `%${disc.value}` : `${money(disc.value)} TL`}${disc.source === "yeni" ? (disc.months == null ? " (süresiz)" : disc.months === 1 ? " (yalnızca bu ödemede)" : ` (${disc.months} ödeme boyunca)`) : disc.monthsLeft == null ? " (süresiz)" : ` (kalan ${disc.monthsLeft} ödeme)`}</div>`
      : "";
    const yearly = (k) => odeme.quote(db, b.id, k, "", nowMs, odeme.YEARLY_MONTHS);
    const current = Object.hasOwn(yon.PLANS, b.plan) ? b.plan : "baslangic";
    const usedCode = disc && disc.source === "yeni" ? disc.code : "";
    return html`<h2>Paketi seç ve öde</h2>
<form class="card" method="post" action="/panel/abonelik/indirim">${csrfField(ctx.csrf)}
<label for="kod">İndirim kodu</label><div class="row"><input id="kod" type="text" name="kod" value="${codeText}" maxlength="40" autocomplete="off" autocapitalize="characters"><button class="btn ghost" type="submit" style="flex:0 0 auto">Uygula</button></div>
${codeError ? html`<div class="flash err" style="margin-top:8px">${codeError}</div>` : ""}</form>
${discLine}${formError ? html`<div class="flash err">${formError}</div>` : ""}
<form method="post" action="/panel/odeme/baslat">${csrfField(ctx.csrf)}<input type="hidden" name="kod" value="${usedCode}">
<div class="plans">${quotes.map(
      ([k, q]) => html`<label class="card" style="cursor:pointer"><input type="radio" name="paket" value="${k}"${raw(k === current ? " checked" : "")} required> <b>${yon.PLANS[k]}</b>
<div style="font-size:20px;font-weight:800;color:#0E7490">${q.discountKurus ? html`<s>${money(q.listKurus)} TL</s> ` : ""}${money(q.netKurus)} TL<span class="muted">/ay</span></div>
<div class="muted">+ KDV (%${odeme.KDV_RATE}) ${money(q.kdvKurus)} TL</div><div><b>Toplam ${money(q.totalKurus)} TL</b></div>
<div class="muted" style="margin-top:6px">Yıllık ödemede KDV dahil <b>${money(yearly(k).totalKurus)} TL</b> (2 ay bedava)</div></label>`
    )}</div>
<div class="card"><b>Ödeme dönemi</b>
<label class="check"><input type="radio" name="donem" value="aylik" checked required> <span>Aylık</span></label>
<label class="check"><input type="radio" name="donem" value="yillik"> <span>Yıllık: 12 ay kullanım, 10 aylık ücret (2 ay bedava). İndirim kodları yalnızca aylık ödemede geçerlidir.</span></label></div>
${savedPhone(payer(ctx.userId)) ? "" : html`<label for="telefon">Cep telefonunuz</label><input id="telefon" type="tel" name="telefon" value="${contact.phone || ""}" maxlength="20" autocomplete="tel" placeholder="05xx xxx xx xx" required>`}
${savedAddress(b) ? "" : html`<label for="adres">Adresiniz (ödeme kaydı için)</label><input id="adres" type="text" name="adres" value="${contact.address || ""}" maxlength="200" autocomplete="street-address" placeholder="Mahalle, cadde, no, ilçe/il" required>`}
<label class="check" style="align-items:flex-start"><input type="checkbox" name="onay" value="1" required> <span><a href="${CONTRACT_URL}" target="_blank" rel="noopener">Mesafeli Satış Sözleşmesi</a> ve <a href="${PREINFO_URL}" target="_blank" rel="noopener">Ön Bilgilendirme Formu</a>'nu okudum, onaylıyorum.</span></label>
<button class="btn block accent" type="submit">Ödemeye geç</button>
<p class="muted">Her dönemin ödemesi sizin onayınızla yapılır; kartınız kaydedilmez, otomatik çekim yapılmaz. Paket değişikliği ödemeyle birlikte hemen geçerli olur; kalan günler için fark (kısmi iade ya da ek ücret) hesaplanmaz.${cfg.testMode === "1" ? " Ödeme sistemi şu an test modunda; gerçek ücret alınmaz." : ""}</p>
</form>${histHtml}`;
  }

  function subscriptionPage(ctx, { access, nowMs, notice = null, ...opts }) {
    return yv.subscriptionPage(ctx, { access, nowMs, notice, payment: enabled ? html`${yv.EXTRA_CSS}${section(ctx, { nowMs, ...opts })}` : null });
  }

  const notFound = (r) => r.send(404, require("./views").messagePage("Bulunamadı", "Aradığınız sayfa bulunamadı.", { href: "/panel/abonelik", label: "Aboneliğe dön" }));

  // Sahip rotaları (deneme bitse de açık). Eşleşmezse null.
  async function handle(r, ctx, { req, path, method, body, url, t, session }) {
    if (!/^\/panel\/(odeme(\/.*)?|abonelik\/indirim)$/.test(path)) return null;
    if (!enabled) return notFound(r);
    const b = ctx.business;
    const access = yon.businessAccess(b, t);
    if (path === "/panel/abonelik/indirim" && method === "POST") {
      const codeText = String(body.kod || "").trim().slice(0, 40);
      let codeError = null;
      if (!codeText) codeError = "Kod geçersiz";
      else {
        const q = odeme.quote(db, b.id, "baslangic", codeText, t);
        if (q.error) codeError = q.error;
      }
      return r.send(codeError ? 400 : 200, subscriptionPage(ctx, { access, nowMs: t, codeText: codeError ? codeText : require("../indirim").normalize(codeText), codeError }));
    }
    if (path === "/panel/odeme/baslat" && method === "POST") {
      if (!canPay(b)) return r.send(403, subscriptionPage(ctx, { access, nowMs: t, formError: "Hesabınız askıda ya da kapalı olduğu için online ödeme yapılamıyor." }));
      const plan = String(body.paket || "");
      const codeText = String(body.kod || "").trim().slice(0, 40);
      if (!Object.hasOwn(yon.PLANS, plan)) return r.send(400, subscriptionPage(ctx, { access, nowMs: t, codeText, formError: "Lütfen bir paket seçin." }));
      const donem = String(body.donem || "aylik");
      if (!Object.hasOwn(PERIOD_MONTHS, donem)) return r.send(400, subscriptionPage(ctx, { access, nowMs: t, codeText, formError: "Lütfen bir ödeme dönemi seçin." }));
      const months = PERIOD_MONTHS[donem];
      if (body.onay !== "1") return r.send(400, subscriptionPage(ctx, { access, nowMs: t, codeText, formError: "Devam etmek için Mesafeli Satış Sözleşmesi ve Ön Bilgilendirme Formu'nu onaylayın." }));
      const user = payer(session.user_id);
      const contact = { phone: String(body.telefon || "").trim().slice(0, 20), address: String(body.adres || "").replace(/\s+/g, " ").trim().slice(0, 200) };
      const badContact = (formError) => r.send(400, subscriptionPage(ctx, { access, nowMs: t, codeText, formError, contact }));
      let phone = savedPhone(user);
      if (!phone) {
        const ph = normalizePhone(contact.phone);
        if (ph.error || !ph.phone) return badContact(ph.error || "Cep telefonunuzu girin.");
        phone = ph.phone;
      }
      const address = savedAddress(b) || contact.address;
      if (address.length < 5) return badContact("Adresinizi yazın (mahalle, cadde, no, ilçe/il).");
      if (phone !== user.phone) db.prepare("UPDATE panel_users SET phone = ? WHERE id = ?").run(phone, session.user_id);
      const oid = paytr.newOid(b.id, t);
      const p = odeme.createPending(db, { businessId: b.id, plan, codeText, oid, testMode: cfg.testMode === "1", nowMs: t, months });
      if (p.error) return r.send(400, subscriptionPage(ctx, { access, nowMs: t, codeText, codeError: p.error }));
      // Sözleşme onayı: hangi sürümün ne zaman kabul edildiği (legal_acceptances, context "odeme")
      legal.recordAcceptances(db, { businessId: b.id, userId: session.user_id, context: "odeme", nowMs: t, kinds: legal.PAYMENT_KINDS, inform: false });
      if (p.status === "odendi") {
        log(`Abonelik ödemesi (indirimle ücretsiz): işletme #${b.id}`);
        return r.redirect("/panel/abonelik?m=odeme_tamam");
      }
      const ip = String(auth.clientIp(req)).replace(/^::ffff:/i, "");
      const res = await paytr.requestToken(
        {
          userIp: ip,
          merchantOid: oid,
          email: user.email || session.email || "",
          amountKurus: p.total_kurus,
          items: [[`${yon.PLANS[plan]} paket (${periodLabel(months)})`, p.total_kurus, 1]],
          userName: String(user.name || b.name || "").slice(0, 60),
          userAddress: address.slice(0, 400),
          userPhone: phone,
          okUrl: `${base}/panel/odeme/sonuc?s=${oid}`,
          failUrl: `${base}/panel/odeme/hata?s=${oid}`,
        },
        cfg,
        { fetch }
      );
      if (!res.ok) {
        db.prepare("UPDATE abonelik_odemeleri SET status = 'basarisiz', failed_reason = ?, updated_ms = ? WHERE merchant_oid = ? AND status = 'bekliyor'").run("Ödeme sayfası açılamadı", t, oid);
        log(`PayTR token alınamadı: işletme #${b.id}, kod ${res.code}`);
        const detail = cfg.debug === "1" && res.reason ? ` (PayTR: ${res.reason})` : "";
        return r.send(502, subscriptionPage(ctx, { access, nowMs: t, codeText, formError: res.message + detail }));
      }
      log(`PayTR ödeme sayfası açıldı: işletme #${b.id}`);
      const page = layout(
        { ...ctx, active: "abonelik" },
        "Ödeme",
        html`<h1>Ödeme</h1><div class="card"><p><b>${yon.PLANS[plan]}</b> paket, ${periodLabel(months)} · Toplam <b>${money(p.total_kurus)} TL</b> (KDV dahil)${p.discount_code ? html` · ${p.discount_code} indirimi` : ""}</p>
<p class="muted">Kart bilgileriniz PayTR'nin güvenli sayfasına girilir; Dijital Sekreterim kart bilgisi görmez ve saklamaz. Sipariş no: <code>${oid}</code></p></div>
<script src="${paytr.RESIZER_URL}"></script>
<iframe src="${paytr.iframeUrl(res.token)}" id="paytriframe" frameborder="0" scrolling="no" style="width:100%;min-height:600px;border:0" title="PayTR güvenli ödeme"></iframe>
<script src="/panel/static/odeme.js"></script>
<p><a href="/panel/abonelik">Vazgeç ve aboneliğe dön</a></p>`
      );
      return r.send(200, page, { "Content-Security-Policy": PAY_CSP });
    }
    if (method !== "GET") return notFound(r);
    if (path === "/panel/odeme") return r.redirect("/panel/abonelik");
    const oid = String(url.searchParams.get("s") || "");
    const p = OID_RE.test(oid) ? odeme.ownPayment(db, b.id, oid) : null;
    if (!p) return notFound(r);
    if (path === "/panel/odeme/durum") {
      return r.send(200, JSON.stringify({ durum: p.status }), { "Content-Type": "application/json; charset=utf-8" });
    }
    const resultHeaders = { "Content-Security-Policy": RESULT_CSP, "X-Frame-Options": "SAMEORIGIN" };
    if (path === "/panel/odeme/sonuc") {
      const page = layout(
        { ...ctx, active: "abonelik" },
        "Ödemeniz alınıyor",
        html`<h1>Ödemeniz alınıyor…</h1><div class="card" data-odeme-durum="${p.merchant_oid}"><p id="odeme-mesaj">Ödemeniz PayTR'den onaylandığında aboneliğiniz otomatik güncellenecek. Bu sayfa kendiliğinden yenilenir, lütfen kapatmayın.</p>
<p class="muted">Sipariş no: <code>${p.merchant_oid}</code></p><p><a href="/panel/abonelik" target="_top">Aboneliğe dön</a></p></div><script src="/panel/static/odeme.js"></script>`
      );
      return r.send(200, page, resultHeaders);
    }
    if (path === "/panel/odeme/hata") {
      const page = layout(
        { ...ctx, active: "abonelik" },
        "Ödeme tamamlanamadı",
        html`<h1>Ödeme tamamlanamadı</h1><div class="card"><p>Kartınızdan ücret alınmadı ya da ödeme yarıda kaldı. Bilgilerinizi kontrol edip tekrar deneyebilirsiniz.${p.failed_reason ? html` <span class="muted">(${p.failed_reason})</span>` : ""}</p>
<p class="muted">Sipariş no: <code>${p.merchant_oid}</code></p><p><a class="btn" href="/panel/abonelik" target="_top">Tekrar dene</a></p></div>`
      );
      return r.send(200, page, resultHeaders);
    }
    return notFound(r);
  }

  // ---- 2. Adım: PayTR Bildirim URL (oturum ve CSRF yok; özet doğrulaması zorunlu)
  function paytrCallback(req, res) {
    const reply = (status, text) => {
      if (res.headersSent) return;
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end(text);
    };
    if (!enabled) {
      req.resume();
      return reply(404, "Not found");
    }
    if (req.method !== "POST") {
      req.resume();
      return reply(405, "Method not allowed");
    }
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > MAX_CALLBACK_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on("error", () => reply(400, "Gecersiz"));
    req.on("end", () => {
      try {
        if (tooBig) {
          log("PayTR bildirimi reddedildi: istek_buyuk");
          return reply(413, "Gecersiz");
        }
        const body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
        if (!OID_RE.test(String(body.merchant_oid || "")) || !paytr.verifyCallback(body, cfg)) {
          log("PayTR bildirimi reddedildi: ozet_gecersiz");
          return reply(400, "Gecersiz");
        }
        const status = body.status === "success" ? "success" : "failed";
        const result = odeme.applyResult(db, { oid: body.merchant_oid, status, totalAmount: body.total_amount, failedMsg: body.failed_reason_msg, testMode: body.test_mode }, now());
        if (!result.found) {
          log("PayTR bildirimi reddedildi: siparis_yok");
          return reply(400, "Gecersiz");
        }
        if (result.applied) {
          const p = odeme.getByOid(db, body.merchant_oid);
          log(`PayTR bildirimi işlendi: işletme #${p.isletme_id}, durum ${result.status}${body.failed_reason_code ? `, kod ${String(body.failed_reason_code).slice(0, 10)}` : ""}`);
        }
        return reply(200, "OK");
      } catch (e) {
        log("PayTR bildirimi işlenemedi:", e.message);
        return reply(500, "Hata");
      }
    });
  }

  return { enabled, banner, subscriptionPage, handle, paytrCallback, STATIC_JS };
}

module.exports = { createOdemePage, money, STATIC_JS, PAY_CSP, RESULT_CSP, CONTRACT_URL, PREINFO_URL };
