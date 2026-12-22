// Panel: /panel/kurulum — yeni işletme için 4 adımlı kurulum sihirbazı ve bitiş ekranı.
// JavaScript yok (panelin CSP'si sıkı): geçişler CSS görünüm geçişleri (View Transitions) ve
// anahtar kare animasyonlarıyla yapılır. Tüm değişkenler `html` ile kaçışlanır.
// POST'larda CSRF router'da kontrol edilir; tüm sorgular giriş yapan işletmeyle sınırlıdır.
const { html, raw, doc, csrfField, GUNLER, DAY_ORDER, takviSvg, TAKVI_HEAD } = require("./views");
const rehber = require("../rehber");
const { intIn, clean, validateService, hoursToForm, parseHoursForm } = require("./forms");
const pdb = require("./db");
const bizinfo = require("../bizinfo");
const kurulum = require("../kurulum");
const yon = require("../yonetim");
const notify = require("../notify");
const qr = require("../qr");

const DURATIONS = [15, 30, 45, 60, 90, 120];
const MAX_ROWS = 30;
const SHORT = { hesap: "Hesap", adres: "Adres", saatler: "Saatler", hizmetler: "Hizmetler", dene: "Deneme" };
// Adım kaydedilince gösterilen kısa teşvik cümlesi
const TOAST = {
  hesap: "Hesabınız açıldı, 3 günlük denemeniz başladı ✅",
  adres: "Harika! 🎉 Adresiniz kaydedildi.",
  saatler: "Çok iyi gidiyorsunuz 👏",
  hizmetler: "Az kaldı, son adım!",
  dene: "Bitti! Botunuz hazır 🚀",
  kaydedildi: "Kaydedildi ✅",
};
const PERCENTS = new Set(["0", "20", "40", "60", "80", "100"]);

const CSS = `@view-transition{navigation:auto}
.wz{max-width:520px;margin:0 auto;padding:14px 14px 40px}
.wz a:focus-visible,.wz button:focus-visible,.wz-sw:focus-visible{outline:3px solid #F97316;outline-offset:2px}
.wz .btn{min-height:48px}.wz .linkbtn{min-height:44px}
.wz-meta{display:flex;justify-content:space-between;font-size:14px;font-weight:600;color:#52606D}
.wz-bar{height:8px;background:#DCE7EA;border-radius:99px;overflow:hidden;margin-top:6px;view-transition-name:wz-bar}
.wz-bar i{display:block;height:100%;width:var(--to);background:#0E7490;border-radius:inherit;animation:wzbar .4s cubic-bezier(.2,.8,.2,1) both}
.wz-tb{position:relative;height:40px}
.wz-toast{position:absolute;left:50%;top:6px;margin:0;transform:translateX(-50%);white-space:nowrap;background:#0B5D74;color:#fff;font-size:14px;font-weight:600;padding:6px 14px;border-radius:99px;animation:wztoast 2.5s ease both;pointer-events:none}
.wz-steps{list-style:none;display:flex;gap:2px;margin:0 0 12px;padding:0}
.wz-steps li{flex:1;font-size:12px;color:#52606D}
.wz-steps a,.wz-steps .s{display:flex;flex-direction:column;align-items:center;gap:3px;min-height:44px;color:inherit;text-decoration:none}
.wz-steps li.on{color:#1F2933;font-weight:700}
.wz-dot{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;border:2px solid #BCCCD1;background:#fff;font-weight:700}
.wz-steps li.on .wz-dot{border-color:#F97316;color:#9A3412}
.wz-ck{width:28px;height:28px;display:block}
.wz-ck circle{fill:#E6F4F7;stroke:#0E7490;stroke-width:4;stroke-dasharray:151}
.wz-ck path{fill:none;stroke:#0E7490;stroke-width:5;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:32}
.wz-ck.a{animation:wzpop .2s ease-out .45s both}
.wz-ck.a circle{animation:wzdraw1 .3s ease-out both}
.wz-ck.a path{animation:wzdraw2 .25s ease-out .2s both}
.wz-card{background:#fff;border:1px solid #DCE7EA;border-radius:16px;padding:18px;view-transition-name:wz-step}
.wz-card h1{margin:0 0 4px}
.wz-card fieldset{border:0;margin:0;padding:0;min-width:0}
.wz-err{color:#B42318;font-size:14px;margin:4px 0 0}
.wz [aria-invalid=true]{border-color:#B42318}
.wz-cta{margin-top:18px}.wz-cta .btn{display:block;width:100%;font-size:17px}
.wz-def,.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.wz-day{display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 8px;padding:6px 0;border-top:1px solid #EEF2F4}
.wz-swl{display:flex;align-items:center;min-height:44px;margin:0}
.wz-sw{appearance:none;width:46px;height:28px;border-radius:99px;background:#BCCCD1;position:relative;margin:0;cursor:pointer}
.wz-sw::before{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:transform .2s}
.wz-sw:checked{background:#0E7490}.wz-sw:checked::before{transform:translateX(18px)}
.wz-day:has(.wz-sw:not(:checked)) .wz-tm{opacity:.4}
.wz-tm{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.wz-tm input{flex:1;min-width:6em;width:auto;padding:9px 4px;min-height:44px}
.wz-day .wz-err{grid-column:1/-1}.wz-br{flex-basis:100%}
.wz-svc{border-top:1px solid #EEF2F4;padding:8px 0}
.wz-svc .r{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.wz-svc label{margin:6px 0 2px;font-size:13px}
.wz-svc .x{text-align:right}
.btn.wa{background:#11803F;display:block;font-size:18px;margin-top:14px}
.wz-qr{display:none}
.wz-done{position:relative;text-align:center}
.wz-big{width:96px;height:96px;margin:4px auto 8px}
.wz-conf{position:absolute;left:50%;top:52px}
.wz-conf i{position:absolute;width:8px;height:8px;border-radius:2px;background:#F97316;opacity:0;animation:wzc .9s ease-out .3s both}
.wz-conf i:nth-child(3n){background:#0E7490}.wz-conf i:nth-child(3n+1){background:#FACC15}
.wz-sum{list-style:none;padding:0;margin:10px 0;font-size:17px}
.wz-takvi{display:flex;gap:10px;align-items:center;margin:0 0 10px}
.wz-takvi p{margin:0;background:#fff;border:1px solid #DCE7EA;border-radius:14px;padding:8px 12px;font-weight:600;color:#0B5D74}
.wz-next{list-style:none;padding:0;margin:0}
.wz-next li{border-top:1px solid #EEF2F4}
.wz-next a{display:flex;gap:10px;align-items:center;min-height:52px;padding:6px 0;text-decoration:none;color:#1F2933}
.wz-next .o{width:28px;height:28px;border-radius:50%;border:2px solid #BCCCD1;flex:none}
.wz-next small{display:block;color:#52606D}
::view-transition-old(wz-step){animation:wzout .2s ease both}
::view-transition-new(wz-step){animation:wzin .28s ease both}
@keyframes wzbar{from{width:var(--from)}to{width:var(--to)}}
@keyframes wztoast{0%{opacity:0;transform:translate(-50%,-6px)}10%,85%{opacity:1;transform:translate(-50%,0)}100%{opacity:0;transform:translate(-50%,0)}}
@keyframes wzdraw1{from{stroke-dashoffset:151}}
@keyframes wzdraw2{from{stroke-dashoffset:32}}
@keyframes wzpop{50%{transform:scale(1.08)}}
@keyframes wzc{0%{opacity:1;transform:none}100%{opacity:0;transform:translate(var(--x),var(--y)) rotate(var(--r))}}
@keyframes wzout{to{opacity:0;transform:translateX(-16px)}}
@keyframes wzin{from{opacity:0;transform:translateX(16px)}}
@media (min-width:480px){.wz-day{grid-template-columns:6em 52px 1fr}.wz-tm{grid-column:auto}}
@media (min-width:640px){.wz-qr{display:block;width:180px;margin:14px auto 0}}
@media (max-width:639px){.wz-cta{position:sticky;bottom:0;margin:18px -18px -18px;padding:12px 18px;background:#fff;border-top:1px solid #DCE7EA;border-radius:0 0 16px 16px}}
@media (prefers-reduced-motion:reduce){.wz *,.wz *::before{animation:none!important;transition:none!important}::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation:none!important}.wz-conf{display:none}}`;

// Daire + tik; yalnızca az önce tamamlanan adımda çizilerek gelir
const check = (cls, animate) =>
  raw(`<svg class="${cls}${animate ? " a" : ""}" viewBox="0 0 52 52" aria-hidden="true" focusable="false"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-15"/></svg>`);

// Bilgisayardan bakan için konfeti: 12 küçük parça, bir kez
const CONFETTI = raw(
  `<div class="wz-conf" aria-hidden="true">${[
    [-90, -50, 140], [-60, -80, -90], [-30, -95, 200], [0, -100, 80], [30, -90, -160], [60, -75, 110],
    [90, -45, -70], [-75, 10, 60], [-40, 30, -120], [40, 25, 170], [75, 5, -40], [0, 40, 90],
  ].map(([x, y, r]) => `<i style="--x:${x}px;--y:${y}px;--r:${r}deg"></i>`).join("")}</div>`
);

// wa.me bağlantısı: numara sadece rakam, metin kodlanmış
const waLink = (digits, text) => `https://wa.me/${String(digits).replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
const SUPPORT_DIGITS = () => notify.normalizeOwnerPhone(yon.SUPPORT_PHONE).phone;

// "300 TL" -> "300" (forma); "1200" -> "1.200 TL" (kayda)
const priceToForm = (p) => {
  const s = String(p || "");
  const m = /^([\d.]+) ?TL$/i.exec(s);
  return m ? m[1] : s;
};
function priceFromForm(v) {
  const s = clean(v, 40);
  if (/^\d{1,9}$/.test(s)) return `${Number(s).toLocaleString("tr-TR")} TL`;
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return `${s} TL`;
  return s;
}

function wizardDoc(ctx, st, { current, body, toast, from, justDone }) {
  const stepNo = current === "tamam" ? null : kurulum.STEP_KEYS.indexOf(current) + 1;
  const items = [{ key: "hesap", done: true }, ...kurulum.STEP_KEYS.map((k) => ({ key: k, done: st.done[k] }))];
  const firstOpen = st.next;
  const list = items.map((it) => {
    const on = it.key === current;
    const icon = it.done ? check("wz-ck", it.key === justDone) : html`<span class="wz-dot">${kurulum.STEP_KEYS.indexOf(it.key) + 1}</span>`;
    const state = it.done ? "tamamlandı" : on ? "şu anki adım" : "sırada";
    const label = html`${icon}<span>${SHORT[it.key]}</span><span class="hp"> (${state})</span>`;
    // Tamamlanan adım ve sıradaki adım tıklanabilir; ileri adımlar sırayla açılır
    const linkable = it.key !== "hesap" && !on && (it.done || it.key === firstOpen);
    return html`<li${raw(on ? ' class="on" aria-current="step"' : "")}>${
      linkable ? html`<a href="/panel/kurulum/${it.key}">${label}</a>` : html`<span class="s">${label}</span>`
    }</li>`;
  });
  const fromPct = from != null ? from : st.percent;
  const blocked = ctx.access && !ctx.access.ok;
  const page = html`<header class="top"><a class="brand" href="/panel/randevular">dijital<span>sekreterim</span></a>
<span class="biz">${ctx.business.name}</span>
<a class="linkbtn" href="/panel/randevular">Panele geç</a>
<form method="post" action="/panel/cikis">${csrfField(ctx.csrf)}<button class="linkbtn" type="submit">Çıkış</button></form></header>
<main class="wz">${ctx.banner || ""}
<div class="wz-meta"><span>Kurulum %${st.percent}</span><span>${stepNo ? `${stepNo} / ${kurulum.STEP_KEYS.length}` : "Tamamlandı"}</span></div>
<div class="wz-bar" role="progressbar" aria-label="Kurulum ilerlemesi" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${st.percent}"><i style="--from:${fromPct}%;--to:${st.percent}%"></i></div>
<div class="wz-tb" role="status" aria-live="polite">${toast ? html`<p class="wz-toast">${toast}</p>` : ""}</div>
<ol class="wz-steps">${list}</ol>
${takviLine(current, toast)}
${blocked ? html`<div class="flash err">Hesabınız şu an görüntüleme modunda; kurulumda değişiklik yapılamaz.</div>` : ""}
${body}</main>`;
  return doc(current === "tamam" ? "Hazırsınız" : "Kurulum", page, [TAKVI_HEAD, raw(`<style>${CSS}</style>`)]);
}

// Takvi sihirbazda: 1. adımda el sallar, kaydedilen adımda başparmak + tik, bitişte kutlar
function takviLine(current, toast) {
  if (current === "tamam") return html`<div class="wz-takvi">${takviSvg({ pose: "celebrate", hands: true, size: 72 })}<p>${rehber.FINAL}</p></div>`;
  if (current === "adres") return html`<div class="wz-takvi">${takviSvg({ pose: "wave", hands: true, size: 72 })}<p>${rehber.GREETING}</p></div>`;
  if (toast) return html`<div class="wz-takvi">${takviSvg({ pose: "thumbs-up", hands: true, size: 64 })}${takviSvg({ pose: "check", hands: true, size: 40 })}</div>`;
  return "";
}

const errFor = (errors, key) => (errors && errors[key] ? html`<p class="wz-err" id="e-${key}">${errors[key]}</p>` : "");
const invalid = (errors, key) => raw(errors && errors[key] ? ` aria-invalid="true" aria-describedby="e-${key}"` : "");
const cta = (label, blocked) => (blocked ? "" : html`<div class="wz-cta"><button class="btn accent" type="submit" name="islem" value="devam">${label}</button></div>`);
const defaultSubmit = html`<button class="wz-def" type="submit" name="islem" value="devam" tabindex="-1" aria-hidden="true">Devam</button>`;

// ---- Adım 1: adres
function addressBody(ctx, { value, errors, blocked }) {
  return html`<form class="wz-card" method="post" action="/panel/kurulum/adres">${csrfField(ctx.csrf)}<fieldset${raw(blocked ? " disabled" : "")}>
<h1>Adresiniz</h1>
<label for="address">Adres</label>
<textarea id="address" name="address" rows="2" maxlength="${bizinfo.LIMITS.address}" autocomplete="street-address" placeholder="Mahalle, cadde, no, ilçe/il"${invalid(errors, "address")}>${value}</textarea>
${errFor(errors, "address")}
<p class="muted">Müşterilerimiz adres sorduğunda bunu göndereceğiz.</p>
${cta("Devam", blocked)}</fieldset></form>`;
}

// ---- Adım 2: çalışma saatleri (tek satırda gün, açık/kapalı, açılış, kapanış)
function hoursBody(ctx, { form, errors, blocked, notice }) {
  const rows = DAY_ORDER.map((d) => {
    const f = form[d];
    const second = f.a2 || f.b2;
    return html`<div class="wz-day"><b>${GUNLER[d]}</b>
<label class="wz-swl"><input class="wz-sw" type="checkbox" name="open_${d}" value="1"${raw(f.closed ? "" : " checked")} aria-label="${GUNLER[d]} açık"></label>
<div class="wz-tm"><input type="time" name="a1_${d}" value="${f.a1}" aria-label="${GUNLER[d]} açılış"${invalid(errors, `d${d}`)}><span aria-hidden="true">–</span><input type="time" name="b1_${d}" value="${f.b1}" aria-label="${GUNLER[d]} kapanış"${invalid(errors, `d${d}`)}>${
      second
        ? html`<span class="wz-br" aria-hidden="true"></span><input type="time" name="a2_${d}" value="${f.a2}" aria-label="${GUNLER[d]} ikinci aralık açılış"><span aria-hidden="true">–</span><input type="time" name="b2_${d}" value="${f.b2}" aria-label="${GUNLER[d]} ikinci aralık kapanış">`
        : ""
    }</div>${errFor(errors, `d${d}`)}</div>`;
  });
  return html`<form class="wz-card" method="post" action="/panel/kurulum/saatler">${csrfField(ctx.csrf)}<fieldset${raw(blocked ? " disabled" : "")}>${defaultSubmit}
<h1>Çalışma saatleri</h1>
<p class="muted">Kapalı günlerin anahtarını kapatın; gece yarısına kadar açıksanız kapanışa 00:00 yazın.</p>
${notice ? html`<div class="flash ok">${notice}</div>` : ""}${errFor(errors, "all")}
${rows}
${blocked ? "" : html`<button class="linkbtn" type="submit" name="islem" value="uygula">Hafta içi hepsine uygula</button>`}
${cta("Devam", blocked)}</fieldset></form>`;
}

// ---- Adım 3: hizmetler ve fiyatlar
function servicesBody(ctx, { rows, errors, blocked }) {
  const list = rows.map((row, i) => {
    const durs = DURATIONS.includes(Number(row.duration_min)) || !row.duration_min ? DURATIONS : [...DURATIONS, Number(row.duration_min)].sort((a, b) => a - b);
    return html`<div class="wz-svc">${row.id ? html`<input type="hidden" name="id_${i}" value="${row.id}">` : ""}
<label for="n${i}">Hizmet adı</label><input id="n${i}" type="text" name="name_${i}" value="${row.name}" maxlength="60"${invalid(errors, `r${i}`)}>
<div class="r"><div><label for="d${i}">Süre</label><select id="d${i}" name="dur_${i}">${durs.map((m) => html`<option value="${m}"${raw(Number(row.duration_min || 30) === m ? " selected" : "")}>${m} dk</option>`)}</select></div>
<div><label for="p${i}">Fiyat (TL)</label><input id="p${i}" type="text" name="price_${i}" value="${row.price}" maxlength="40" inputmode="numeric" placeholder="ör. 300"></div></div>
${errFor(errors, `r${i}`)}${blocked ? "" : html`<div class="x"><button class="linkbtn" type="submit" name="sil" value="${i}" aria-label="${row.name || "Bu hizmeti"} kaldır">Kaldır</button></div>`}</div>`;
  });
  return html`<form class="wz-card" method="post" action="/panel/kurulum/hizmetler">${csrfField(ctx.csrf)}<fieldset${raw(blocked ? " disabled" : "")}>${defaultSubmit}
<input type="hidden" name="n" value="${rows.length}">
<h1>Hizmetler ve fiyatlar</h1>
<p class="muted">Bot müşterilere bu listeyi ve fiyatları gösterir.</p>
${errFor(errors, "all")}
${list}
${blocked || rows.length >= MAX_ROWS ? "" : html`<button class="linkbtn" type="submit" name="islem" value="ekle">+ Hizmet ekle</button>`}
${cta("Devam", blocked)}</fieldset></form>`;
}

// ---- Adım 4: botu dene
function tryBody(ctx, { blocked }) {
  const b = ctx.business;
  const connected = yon.isMetaNumberId(b.phone_number_id);
  let main;
  if (connected && /^\d{10,15}$/.test(String(b.wa_phone || ""))) {
    const link = waLink(b.wa_phone, "Merhaba");
    main = html`<h1>Botunuzu deneyin</h1>
<p>Kendinize bir randevu alın, nasıl çalıştığını görün.</p>
<a class="btn wa" href="${link}" target="_blank" rel="noopener">WhatsApp'ta dene</a>
<div class="wz-qr">${raw(qr.toSvg(link, { label: "WhatsApp'ta denemek için telefonunuzla okutun" }))}</div>`;
  } else if (connected) {
    main = html`<h1>Botunuzu deneyin</h1>
<p>Kendi telefonunuzdan işletmenizin WhatsApp numarasına "Merhaba" yazıp kendinize bir randevu alın.</p>`;
  } else {
    const link = waLink(SUPPORT_DIGITS(), `Merhaba, ${b.name} için WhatsApp numaramı Dijital Sekreterim'e bağlamak istiyorum.`);
    main = html`<h1>Numaranızı birlikte bağlayalım</h1>
<p>Bize WhatsApp'tan yazın, botunuzu numaranıza birlikte bağlayalım.</p>
<a class="btn wa" href="${link}" target="_blank" rel="noopener">WhatsApp'tan bize yazın</a>`;
  }
  return html`<form class="wz-card" method="post" action="/panel/kurulum/dene">${csrfField(ctx.csrf)}<fieldset${raw(blocked ? " disabled" : "")}>
${main}
${cta("Kurulumu bitir", blocked)}</fieldset></form>`;
}

// ---- Bitiş ekranı
function doneBody(ctx, { st, items, animate }) {
  const s = st.summary;
  return html`<section class="wz-card wz-done">${animate ? CONFETTI : ""}${check("wz-ck wz-big", animate)}
<h1>Hazırsınız! 🚀</h1>
<ul class="wz-sum"><li>${s.services} hizmet</li><li>Haftada ${s.openDays} gün açık</li><li>${s.address ? "Adres kaydedildi" : "Adres eksik"}</li></ul>
<a class="btn accent" style="display:block" href="/panel/randevular">Takvime git</a>
</section>
<section class="wz-card" style="margin-top:12px;view-transition-name:none"><h2 style="margin-top:0">Sonraki adımlar (isteğe bağlı)</h2>
<ul class="wz-next">${items.map(
    (it) => html`<li><a href="${it.href}">${it.done ? check("wz-ck", false) : html`<span class="o" aria-hidden="true"></span>`}<span>${it.label}${it.done ? html` <span class="hp">(tamamlandı)</span>` : ""}<small>${it.hint}</small></span></a></li>`
  )}</ul></section>`;
}

// Kayıtlı hizmetler -> form satırları (yalnızca aktifler)
const rowsOf = (db, bid) =>
  pdb.listServices(db, bid).filter((s) => s.active).map((s) => ({ id: String(s.id), name: s.name, duration_min: String(s.duration_min), price: priceToForm(s.price_text) }));

function rowsFromBody(body) {
  const n = intIn(body.n, 0, MAX_ROWS) || 0;
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      id: /^\d{1,12}$/.test(String(body[`id_${i}`] || "")) ? String(body[`id_${i}`]) : "",
      name: clean(body[`name_${i}`], 60),
      duration_min: String(body[`dur_${i}`] || "30").trim().slice(0, 4),
      price: clean(body[`price_${i}`], 40),
    });
  }
  return rows;
}

// Sihirbaz formu (open_d) -> mevcut çalışma saati doğrulayıcısının beklediği biçim (closed_d)
function hoursBodyToForm(body) {
  const out = {};
  for (let d = 0; d < 7; d++) {
    out[`closed_${d}`] = body[`open_${d}`] === "1" ? "" : "1";
    for (const k of ["a1", "b1", "a2", "b2"]) out[`${k}_${d}`] = String(body[`${k}_${d}`] || "").trim().slice(0, 5);
  }
  return out;
}
// Kapalı günlerde saat kutuları boş kalmasın: açılınca ilk açık günün saatleri hazır gelsin
function fillClosed(form) {
  const ref = DAY_ORDER.map((d) => form[d]).find((f) => !f.closed && f.a1 && f.b1);
  if (!ref) return form;
  for (let d = 0; d < 7; d++) if (form[d].closed && !form[d].a1 && !form[d].b1) form[d] = { ...form[d], a1: ref.a1, b1: ref.b1 };
  return form;
}
// Her gün için ayrı hata (satırın yanında gösterilir), mevcut doğrulayıcıyla
function hoursErrors(pbody) {
  const errors = {};
  for (let d = 0; d < 7; d++) {
    const one = { ...pbody };
    for (let o = 0; o < 7; o++) if (o !== d) one[`closed_${o}`] = "1";
    const e = parseHoursForm(one).error;
    if (e) errors[`d${d}`] = e.replace(/^[^:]+:\s*/, "");
  }
  return errors;
}

// Router'dan çağrılır. ctx.access: deneme/askı durumu (görüntüleme modunda yalnızca okunur)
function handle(r, ctx, { db, path, method, body, url, t, log }) {
  const bid = ctx.business.id;
  const blocked = !!(ctx.access && !ctx.access.ok);
  const fresh = () => pdb.getBusiness(db, bid);
  const st = kurulum.status(db, ctx.business);
  const stepUrl = (s) => (s.complete ? "/panel/kurulum/tamam" : `/panel/kurulum/${s.next}`);
  const okKey = url.searchParams.get("ok");
  const toastKey = okKey && Object.hasOwn(TOAST, okKey) ? okKey : null;
  const fromQ = url.searchParams.get("d");
  const from = fromQ && PERCENTS.has(fromQ) ? Number(fromQ) : null;
  const send = (status, current, body, s = st) =>
    r.send(status, wizardDoc(ctx, s, { current, body, toast: status === 200 && method === "GET" && toastKey ? TOAST[toastKey] : null, from: method === "GET" ? from : null, justDone: method === "GET" && toastKey }));
  // Kayıttan sonra: sıradaki eksik adıma (tamamsa bitiş ekranına) teşvik mesajıyla
  const advance = (savedKey) => {
    const after = kurulum.status(db, fresh());
    const key = st.complete ? "kaydedildi" : savedKey;
    return r.redirect(`${stepUrl(after)}?ok=${key}&d=${st.percent}`);
  };

  if (method === "POST" && blocked) return r.redirect("/panel/abonelik");
  if (path === "/panel/kurulum") return r.redirect(stepUrl(st));

  const step = path.slice("/panel/kurulum/".length);
  if (step === "adres") {
    if (method === "GET") return send(200, "adres", addressBody(ctx, { value: bizinfo.getInfo(db, bid).address, blocked }));
    const value = String(body.address ?? "").replace(/\r\n?/g, "\n").trim();
    const fail = (msg) => send(400, "adres", addressBody(ctx, { value, errors: { address: msg }, blocked }));
    if (!value) return fail("Adresinizi yazın; müşteriler sorduğunda bunu göndereceğiz.");
    const v = bizinfo.validate({ ...bizinfo.getInfo(db, bid), address: value });
    if (v.error) return fail(v.error);
    bizinfo.saveInfo(db, bid, v.info);
    return advance("adres");
  }

  if (step === "saatler") {
    if (method === "GET") return send(200, "saatler", hoursBody(ctx, { form: fillClosed(hoursToForm(ctx.business.hours)), blocked }));
    const pbody = hoursBodyToForm(body);
    if (body.islem === "uygula") {
      for (const d of [2, 3, 4, 5]) for (const k of ["closed", "a1", "b1", "a2", "b2"]) pbody[`${k}_${d}`] = pbody[`${k}_1`];
      return send(200, "saatler", hoursBody(ctx, { form: parseHoursForm(pbody).form, notice: "Pazartesi saatleri Salı–Cuma'ya uygulandı. Kaydetmek için Devam'a basın.", blocked }));
    }
    const p = parseHoursForm(pbody);
    if (p.error) return send(400, "saatler", hoursBody(ctx, { form: p.form, errors: hoursErrors(pbody), blocked }));
    if (!kurulum.hoursValid(p.hours)) return send(400, "saatler", hoursBody(ctx, { form: p.form, errors: { all: "En az bir gün açık olmalı." }, blocked }));
    pdb.saveHours(db, bid, p.hours);
    kurulum.stamp(db, bid, "kurulum_saat_ms", t);
    return advance("saatler");
  }

  if (step === "hizmetler") {
    if (method === "GET") return send(200, "hizmetler", servicesBody(ctx, { rows: rowsOf(db, bid), blocked }));
    let rows = rowsFromBody(body);
    if (body.islem === "ekle") {
      if (rows.length < MAX_ROWS) rows.push({ id: "", name: "", duration_min: "30", price: "" });
      return send(200, "hizmetler", servicesBody(ctx, { rows, blocked }));
    }
    const del = intIn(body.sil, 0, MAX_ROWS - 1);
    if (body.sil != null && del != null && del < rows.length) {
      rows = rows.filter((_, i) => i !== del);
      return send(200, "hizmetler", servicesBody(ctx, { rows, blocked }));
    }
    const errors = {};
    const valid = [];
    rows.forEach((row, i) => {
      if (!row.name && !row.price) return; // boş bırakılan yeni satır yok sayılır
      const v = validateService({ name: row.name, duration_min: row.duration_min, price_text: priceFromForm(row.price), sort: String(valid.length + 1) });
      if (v.error) errors[`r${i}`] = v.error;
      else valid.push({ id: row.id ? Number(row.id) : null, ...v.service });
    });
    if (!Object.keys(errors).length && !valid.length) errors.all = "En az bir hizmet ekleyin.";
    if (Object.keys(errors).length) return send(400, "hizmetler", servicesBody(ctx, { rows, errors, blocked }));
    db.exec("BEGIN IMMEDIATE");
    try {
      const keep = new Set();
      for (const s of valid) {
        const own = s.id && pdb.getServiceAny(db, bid, s.id); // yalnızca bu işletmenin hizmeti güncellenir
        if (own) {
          pdb.updateService(db, bid, own.id, s);
          pdb.setServiceActive(db, bid, own.id, true);
          keep.add(own.id);
        } else keep.add(pdb.addService(db, bid, s));
      }
      // Listeden kaldırılanlar silinmez, pasif olur (geçmiş randevular bozulmasın)
      for (const s of pdb.listServices(db, bid)) if (s.active && !keep.has(s.id)) pdb.setServiceActive(db, bid, s.id, false);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    kurulum.stamp(db, bid, "kurulum_hizmet_ms", t);
    return advance("hizmetler");
  }

  if (step === "dene") {
    if (!st.readyToFinish) return r.redirect(stepUrl(st));
    if (method === "GET") {
      if (!blocked && kurulum.stamp(db, bid, "kurulum_dene_ms", t) && !yon.isMetaNumberId(ctx.business.phone_number_id)) {
        log(`Kurulum: işletme #${bid} WhatsApp numarası bağlı değil, destek hattına yönlendirildi`);
      }
      return send(200, "dene", tryBody(ctx, { blocked }));
    }
    kurulum.stamp(db, bid, "kurulum_bitti_ms", t);
    log(`Kurulum tamamlandı: işletme #${bid}`);
    return r.redirect(`/panel/kurulum/tamam?ok=dene&d=${st.percent}`);
  }

  if (step === "tamam" && method === "GET") {
    if (!st.complete) return r.redirect(stepUrl(st));
    return send(200, "tamam", doneBody(ctx, { st, items: kurulum.checklist(db, bid), animate: toastKey === "dene" }));
  }

  return r.send(404, doc("Bulunamadı", html`<main class="auth"><div class="card"><h1>Bulunamadı</h1><p><a href="/panel/kurulum">Kuruluma dön</a></p></div></main>`));
}

// Diğer panel sayfalarında ince hatırlatma şeridi (oturum boyunca kapatılabilir)
function banner(ctx, st, returnPath) {
  return html`<div class="flash ok" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 12px"><span style="flex:1">Kurulum %${st.percent} tamamlandı · <a href="/panel/kurulum">Devam et →</a></span>
<form method="post" action="/panel/kurulum/gizle" style="margin:0">${csrfField(ctx.csrf)}<input type="hidden" name="geri" value="${returnPath}"><button class="linkbtn" type="submit" aria-label="Kurulum hatırlatmasını kapat">Kapat</button></form></div>`;
}

module.exports = { handle, banner, waLink, priceFromForm, priceToForm, CSS };
