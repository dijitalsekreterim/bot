// İşletme bilgileri (adres, harita bağlantısı, telefon, hakkında): bot SSS cevapları için.
// migrate(db) yalnızca eksik sütunları ekler (PRAGMA table_info ile korumalı).
// Panel sayfası: /panel/bilgiler
const COLUMNS = ["address", "maps_url", "phone_display", "about"];
const LIMITS = { address: 200, maps_url: 500, phone_display: 30, about: 300 };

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

// Form doğrulama. Dönüş: { values, error } ya da { values, info }
function validate(body = {}) {
  const values = {};
  for (const c of COLUMNS) values[c] = String(body[c] ?? "").replace(/\r\n?/g, "\n").trim();
  values.address = values.address.replace(/\s*\n\s*/g, ", ");
  values.phone_display = values.phone_display.replace(/\s+/g, " ");
  for (const c of COLUMNS) {
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(values[c])) return { values, error: "Geçersiz karakter var." };
    if ([...values[c]].length > LIMITS[c]) {
      const label = { address: "Adres", maps_url: "Harita bağlantısı", phone_display: "Telefon", about: "Hakkında" }[c];
      return { values, error: `${label} en fazla ${LIMITS[c]} karakter olabilir.` };
    }
  }
  if (values.maps_url) {
    let ok = false;
    try {
      const u = new URL(values.maps_url);
      ok = u.protocol === "https:" && !!u.hostname && !/\s/.test(values.maps_url) && !u.username && !u.password;
    } catch {}
    if (!ok) return { values, error: "Harita bağlantısı https:// ile başlayan geçerli bir adres olmalı." };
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
<label for="phone_display">Telefon</label>
<input id="phone_display" type="tel" name="phone_display" value="${values.phone_display || ""}" maxlength="${LIMITS.phone_display}" placeholder="0274 123 45 67">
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

module.exports = { migrate, getInfo, validate, saveInfo, handle, page, COLUMNS, LIMITS };
