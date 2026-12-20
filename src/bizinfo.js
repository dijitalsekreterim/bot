// İşletme bilgileri (adres, harita bağlantısı, telefon, hakkında): bot SSS cevapları için.
// migrate(db) yalnızca eksik sütunları ekler (PRAGMA table_info ile korumalı).
// Panel sayfası: /panel/bilgiler
const COLUMNS = ["address", "maps_url", "phone_display", "about", "review_url"];
const LIMITS = { address: 200, maps_url: 500, phone_display: 30, about: 300, review_url: 500 };

function migrate(db) {
  const have = new Set(db.prepare("PRAGMA table_info(businesses)").all().map((c) => c.name));
  for (const c of COLUMNS) if (!have.has(c)) db.exec(`ALTER TABLE businesses ADD COLUMN ${c} TEXT`);
}

function getInfo(db, businessId) {
  const row = db.prepare(`SELECT ${COLUMNS.join(", ")} FROM businesses WHERE id = ?`).get(businessId) || {};
  const out = {};
  for (const c of COLUMNS) out[c] = row[c] || "";
  return out;
}

function isHttpsUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !!u.hostname && !/\s/.test(v) && !u.username && !u.password;
  } catch {
    return false;
  }
}

// Google İşletme Profili'nin verdiği yorum bağlantıları: g.page/r/..., search.google.com/local/writereview,
// maps.app.goo.gl, goo.gl, google.com/maps... Başka sitelere yönlendirme kabul edilmez.
function isGoogleReviewUrl(v) {
  if (!isHttpsUrl(v)) return false;
  const h = new URL(v).hostname.toLowerCase();
  return h === "g.page" || h === "goo.gl" || h === "maps.app.goo.gl" || h === "g.co" || h === "share.google" || /(^|\.)google\.(com|com\.tr)$/.test(h);
}

// Form doğrulama. Dönüş: { values, error } ya da { values, info }
function validate(body = {}) {
  const values = {};
  for (const c of COLUMNS) values[c] = String(body[c] ?? "").replace(/\r\n?/g, "\n").trim();
  values.address = values.address.replace(/\s*\n\s*/g, ", ");
  values.phone_display = values.phone_display.replace(/\s+/g, " ");
  for (const c of COLUMNS) {
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(values[c])) return { values, error: "Geçersiz karakter var." };
    if ([...values[c]].length > LIMITS[c]) {
      const label = { address: "Adres", maps_url: "Harita bağlantısı", phone_display: "Telefon", about: "Hakkında", review_url: "Google yorum bağlantısı" }[c];
      return { values, error: `${label} en fazla ${LIMITS[c]} karakter olabilir.` };
    }
  }
  if (values.maps_url && !isHttpsUrl(values.maps_url)) {
    return { values, error: "Harita bağlantısı https:// ile başlayan geçerli bir adres olmalı." };
  }
  if (values.review_url && !isGoogleReviewUrl(values.review_url)) {
    return { values, error: "Google yorum bağlantısı https:// ile başlamalı ve Google'a ait olmalı (ör. https://g.page/r/..., https://share.google/... ya da https://search.google.com/local/writereview?placeid=...)." };
  }
  if (values.phone_display && !/^[0-9+()\-\s]{7,30}$/.test(values.phone_display)) {
    return { values, error: "Telefon yalnızca rakam, boşluk, +, -, ( ) içerebilir." };
  }
  return { values, info: values };
}

function saveInfo(db, businessId, info) {
  db.prepare(`UPDATE businesses SET ${COLUMNS.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(
    ...COLUMNS.map((c) => (info[c] ? info[c] : null)),
    businessId,
  );
}

// ---- Panel sayfası
function page(ctx, { values, error }) {
  const { html, layout, csrfField } = require("./panel/views");
  const body = html`<h1>İşletme bilgileri</h1>
<p class="muted">Müşteriler bota adres, telefon ya da işletmenizi sorduğunda bu bilgiler gönderilir. Boş bıraktığınız alanlar için kibar bir mesaj gider.</p>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="/panel/bilgiler">${csrfField(ctx.csrf)}
<label for="address">Adres</label>
<input id="address" type="text" name="address" value="${values.address || ""}" maxlength="${LIMITS.address}" placeholder="Mahalle, cadde, no, ilçe/il">
<label for="maps_url">Google Maps bağlantısı</label>
<input id="maps_url" type="url" name="maps_url" value="${values.maps_url || ""}" maxlength="${LIMITS.maps_url}" placeholder="https://maps.app.goo.gl/...">
<p class="muted">İsteğe bağlı. Google Haritalar uygulamasında işletmenizi açıp "Paylaş"a basınca çıkan https://maps.app.goo.gl/... bağlantısını yapıştırın. Boş bırakırsanız müşteriye adresinize göre yol tarifi düğmesi gönderilir.</p>
<label for="phone_display">Telefon</label>
<input id="phone_display" type="tel" name="phone_display" value="${values.phone_display || ""}" maxlength="${LIMITS.phone_display}" placeholder="0274 123 45 67">
<label for="review_url">Google yorum bağlantısı</label>
<input id="review_url" type="url" name="review_url" value="${values.review_url || ""}" maxlength="${LIMITS.review_url}" placeholder="https://g.page/r/...">
<p class="muted">Girerseniz randevudan birkaç saat sonra müşteriye Google'da yorum yazması için nazik bir mesaj gönderilir. Bağlantıyı Google İşletme Profili'nizde "Yorum iste" / "Yorum formunu paylaş" bölümünden alabilirsiniz.</p>
<label for="about">Hakkında (en fazla ${LIMITS.about} karakter)</label>
<textarea id="about" name="about" maxlength="${LIMITS.about}" rows="4">${values.about || ""}</textarea>
<button class="btn block" type="submit">Kaydet</button></form>`;
  return layout({ ...ctx, active: "bilgiler" }, "İşletme bilgileri", body);
}

// Router'dan çağrılır (CSRF router'da kontrol edilir)
function handle(r, ctx, { db, method, body, url }) {
  const bid = ctx.business.id;
  if (method === "GET") {
    const flash = url.searchParams.get("m") === "kaydedildi" ? { type: "ok", text: "İşletme bilgileri kaydedildi." } : ctx.flash;
    return r.send(200, page({ ...ctx, flash }, { values: getInfo(db, bid) }));
  }
  const v = validate(body);
  if (v.error) return r.send(400, page({ ...ctx, flash: null }, v));
  saveInfo(db, bid, v.info);
  return r.redirect("/panel/bilgiler?m=kaydedildi");
}

module.exports = { migrate, getInfo, validate, saveInfo, handle, page, isGoogleReviewUrl, COLUMNS, LIMITS };
