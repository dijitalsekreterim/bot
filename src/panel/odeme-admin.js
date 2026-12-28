// Yönetici paneli: Ödemeler (tüm işletmeler, duruma göre süzme, bu ayın toplamları, havale kaydı) ve İndirim kodları.
// Yalnızca yönetici rolü (router.js /panel/yonetim altını yöneticiye sınırlar). Tüm POST'lar router'da CSRF kontrolünden geçer.
// E-arşiv fatura bu sürümde yok: muhasebeci için liste tarih, işletme, net, KDV, toplam ve sipariş numarasını gösterir.
const { html, raw, layout, csrfField } = require("./views");
const yv = require("./yonetim-views");
const yon = require("../yonetim");
const odeme = require("../odeme");
const indirim = require("../indirim");
const { money } = require("./odeme-page");
const { localToMs, localParts, fmtDate, fmtTime } = require("../time");

const MONTH_OPTIONS = ["1", "2", "3", "6", "12", "24", "36", "suresiz"];
const FLASH = { havale: "Havale kaydedildi, işletmenin dönemi uzatıldı.", kod: "İndirim kodu kaydedildi.", kod_durum: "İndirim kodunun durumu güncellendi." };
const fmtDT = (ms) => (ms == null ? "—" : `${fmtDate(ms)} ${fmtTime(ms)}`);
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
const sel = (a, b) => raw(String(a) === String(b) ? " selected" : "");

// "1.234,56" / "1234,5" / "1234.56" / "100" -> kuruş; geçersizse null
function parseTl(v) {
  let s = String(v ?? "").replace(/\s|TL/gi, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}
const intIn = (v, min, max) => {
  const s = String(v ?? "").trim();
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
};

// ---- İndirim kodu formu
function validateCode(body, { isNew }) {
  const values = {
    kod: clean(body.kod, 40),
    tur: String(body.tur || ""),
    deger: clean(body.deger, 20),
    ay: String(body.ay || "1"),
    limit: clean(body.limit, 9),
    son_tarih: clean(body.son_tarih, 10),
    isletme_basina: body.isletme_basina === "1",
  };
  const fail = (error) => ({ values, error });
  const code = indirim.normalize(values.kod);
  if (isNew && !indirim.VALID.test(code)) return fail("Kod 3–32 karakter olmalı; harf, rakam, - ve _ kullanılabilir.");
  if (!Object.hasOwn(indirim.KINDS, values.tur)) return fail("İndirim türünü seçin (yüzde ya da sabit TL).");
  let value;
  if (values.tur === "yuzde") {
    value = intIn(values.deger, 1, 100);
    if (value == null) return fail("Yüzde indirim 1 ile 100 arasında tam sayı olmalı.");
  } else {
    value = parseTl(values.deger);
    if (value == null || value <= 0 || value > 10000000) return fail("Sabit indirim tutarını TL olarak yazın (ör. 50 ya da 49,90).");
  }
  let months = null;
  if (values.ay !== "suresiz") {
    months = intIn(values.ay, 1, 120);
    if (months == null) return fail("Kaç ay geçerli olacağını seçin.");
  }
  let maxUses = null;
  if (values.limit) {
    maxUses = intIn(values.limit, 1, 1000000);
    if (maxUses == null) return fail("Toplam kullanım limiti boş (sınırsız) ya da pozitif bir sayı olmalı.");
  }
  let expiresMs = null;
  if (values.son_tarih) {
    const d = parseDate(values.son_tarih);
    if (!d) return fail("Son kullanma tarihi geçersiz.");
    expiresMs = localToMs(d.y, d.mo, d.d, "23:59");
  }
  return { values, code: { code, kind: values.tur, value, months, maxUses, expiresMs, oncePerBusiness: values.isletme_basina } };
}

const codeValues = (c) => ({
  kod: c.code,
  tur: c.kind,
  deger: c.kind === "yuzde" ? String(c.value) : money(c.value),
  ay: c.months == null ? "suresiz" : String(c.months),
  limit: c.max_uses == null ? "" : String(c.max_uses),
  son_tarih: c.expires_ms == null ? "" : isoDate(c.expires_ms),
  isletme_basina: c.once_per_business === 1,
});

function codeForm(ctx, { id = null, values, error }) {
  const isNew = id == null;
  const months = MONTH_OPTIONS.includes(values.ay) ? MONTH_OPTIONS : [values.ay, ...MONTH_OPTIONS];
  const body = html`${yv.EXTRA_CSS}<h1>${isNew ? "Yeni indirim kodu" : `İndirim kodu: ${values.kod}`}</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="${isNew ? "/panel/yonetim/indirim-kodlari/yeni" : `/panel/yonetim/indirim-kodlari/${id}`}">${csrfField(ctx.csrf)}
${isNew ? html`<label for="kod">Kod</label><input id="kod" type="text" name="kod" value="${values.kod || ""}" maxlength="40" required autocapitalize="characters"><p class="muted">Büyük/küçük harf ve Türkçe İ/ı farkı gözetilmez. Kod sonradan değiştirilemez.</p>` : html`<p class="muted">Kod değiştirilemez (ödeme kayıtlarında bu adla geçer).</p>`}
<label for="tur">Tür</label><select id="tur" name="tur"><option value="yuzde"${sel(values.tur, "yuzde")}>Yüzde (%)</option><option value="sabit"${sel(values.tur, "sabit")}>Sabit TL (KDV hariç fiyattan)</option></select>
<label for="deger">Değer</label><input id="deger" type="text" name="deger" value="${values.deger || ""}" maxlength="20" inputmode="decimal" placeholder="ör. 30 ya da 49,90" required>
<label for="ay">Kaç ödeme boyunca geçerli</label><select id="ay" name="ay">${months.map((m) => html`<option value="${m}"${sel(values.ay, m)}>${m === "suresiz" ? "Süresiz" : m === "1" ? "1 (yalnızca ilk ödeme)" : `${m} ay`}</option>`)}</select>
<label for="limit">Toplam kullanım limiti (kaç işletme; boş = sınırsız)</label><input id="limit" type="number" name="limit" value="${values.limit || ""}" min="1">
<label for="son_tarih">Son kullanma tarihi (boş = yok; bu tarihten sonra yeni işletme kullanamaz)</label><input id="son_tarih" type="date" name="son_tarih" value="${values.son_tarih || ""}">
<label class="check"><input type="checkbox" name="isletme_basina" value="1"${raw(values.isletme_basina ? " checked" : "")}> İşletme başına bir kez</label>
<p class="muted">Kodu kullanan işletme, seçilen ay sayısı boyunca sonraki ödemelerinde indirimi kendiliğinden alır. Kodu pasifleştirmek ya da süresini bitirmek yalnızca yeni kullanımları durdurur.</p>
<div class="actions"><button class="btn" type="submit">Kaydet</button> <a class="btn ghost" href="/panel/yonetim/indirim-kodlari">Vazgeç</a></div></form>`;
  return layout({ ...ctx, active: "yonetim" }, isNew ? "Yeni indirim kodu" : "İndirim kodu", body);
}

function codeList(ctx, { codes, flash, nowMs }) {
  const desc = (c) => (c.kind === "yuzde" ? `%${c.value}` : `${money(c.value)} TL`);
  const body = html`${yv.EXTRA_CSS}<h1>İndirim kodları</h1>${flash ? html`<div class="flash ok">${flash}</div>` : ""}
<p><a href="/panel/yonetim">← Yönetim</a> · <a class="btn accent sm" href="/panel/yonetim/indirim-kodlari/yeni">+ Yeni kod</a></p>
${codes.length
  ? html`<div class="scroll"><table class="adm"><tr><th>Kod</th><th>İndirim</th><th>Geçerlilik</th><th>Kullanım</th><th>Son tarih</th><th>Durum</th><th></th></tr>${codes.map(
      (c) => html`<tr><td><a href="/panel/yonetim/indirim-kodlari/${c.id}"><b>${c.code}</b></a>${c.once_per_business ? html`<div class="muted">İşletme başına bir kez</div>` : ""}</td>
<td>${desc(c)}</td><td>${c.months == null ? "Süresiz" : c.months === 1 ? "Yalnızca ilk ödeme" : `${c.months} ay`}</td>
<td>${c.used_count} / ${c.max_uses == null ? "sınırsız" : c.max_uses}</td>
<td>${c.expires_ms == null ? "—" : fmtDate(c.expires_ms)}${c.expires_ms != null && c.expires_ms < nowMs ? html` <span class="badge no">Doldu</span>` : ""}</td>
<td>${c.active ? html`<span class="badge ok">Aktif</span>` : html`<span class="badge no">Pasif</span>`}</td>
<td><form method="post" action="/panel/yonetim/indirim-kodlari/${c.id}/durum">${csrfField(ctx.csrf)}<input type="hidden" name="aktif" value="${c.active ? "0" : "1"}"><button class="btn ghost sm" type="submit">${c.active ? "Pasifleştir" : "Etkinleştir"}</button></form></td></tr>`
    )}</table></div>`
  : html`<div class="card">Henüz indirim kodu yok. Örneğin kampanya kodunu buradan oluşturabilirsiniz.</div>`}`;
  return layout({ ...ctx, active: "yonetim" }, "İndirim kodları", body);
}

function paymentsPage(ctx, { db, status, flash, error, values = {}, nowMs }) {
  const rows = odeme.listAll(db, { status });
  const m = odeme.monthTotals(db, nowMs);
  const businesses = db.prepare("SELECT id, name FROM businesses ORDER BY name").all();
  const filters = [["", "Tümü"], ...Object.entries(odeme.STATUSES)];
  const body = html`${yv.EXTRA_CSS}<h1>Ödemeler</h1>${flash ? html`<div class="flash ok">${flash}</div>` : ""}
<p><a href="/panel/yonetim">← Yönetim</a></p>
<div class="stats"><div class="stat"><b>${m.n}</b><span>Bu ay ödenen</span></div><div class="stat"><b>${money(m.net)}</b><span>Bu ay net (TL)</span></div>
<div class="stat"><b>${money(m.kdv)}</b><span>Bu ay KDV (TL)</span></div><div class="stat"><b>${money(m.total)}</b><span>Bu ay toplam (TL)</span></div></div>
<p class="muted">Test modundaki ödemeler toplamlara katılmaz. E-arşiv fatura şimdilik elle kesilir; muhasebeci için gereken bilgiler (tarih, işletme, net, KDV, toplam, sipariş no) aşağıda.</p>
<div class="filters">${filters.map(([k, label]) => html`<a href="/panel/yonetim/odemeler${k ? `?durum=${k}` : ""}"${raw((status || "") === k ? ' class="on"' : "")}>${label}</a>`)}</div>
${rows.length
  ? html`<div class="scroll"><table class="adm"><tr><th>Tarih</th><th>İşletme</th><th>Paket</th><th>Net</th><th>KDV</th><th>Toplam</th><th>Yöntem</th><th>Durum</th><th>Sipariş no</th></tr>${rows.map(
      (p) => html`<tr><td>${fmtDT(p.paid_ms || p.created_ms)}</td><td>${p.isletme_adi || `#${p.isletme_id}`}</td>
<td>${yon.PLANS[p.plan] || p.plan}${p.months > 1 ? ` × ${p.months} ay` : ""}${p.discount_code ? html`<div class="muted">${p.discount_code}: −${money(p.discount_kurus)} TL</div>` : ""}</td>
<td>${money(p.net_kurus)}</td><td>${money(p.kdv_kurus)}</td><td><b>${money(p.total_kurus)}</b>${p.paid_total_kurus != null && p.paid_total_kurus !== p.total_kurus ? html`<div class="muted">Tahsil: ${money(p.paid_total_kurus)}</div>` : ""}</td>
<td>${odeme.METHODS[p.method] || p.method}${p.test_mode ? html` <span class="badge pas">Test</span>` : ""}</td>
<td>${odeme.STATUSES[p.status] || p.status}${p.failed_reason ? html`<div class="muted">${p.failed_reason}</div>` : ""}${p.note ? html`<div class="muted">${p.note}</div>` : ""}</td><td><code>${p.merchant_oid}</code></td></tr>`
    )}</table></div>`
  : html`<div class="card">Bu filtrede ödeme yok.</div>`}
<h2>Ödeme kaydet (havale)</h2>
${error ? html`<div class="flash err">${error}</div>` : ""}
<form class="card" method="post" action="/panel/yonetim/odemeler/havale">${csrfField(ctx.csrf)}
<label for="isletme">İşletme</label><select id="isletme" name="isletme" required><option value="">Seçin</option>${businesses.map((b) => html`<option value="${b.id}"${sel(values.isletme, b.id)}>${b.name} (#${b.id})</option>`)}</select>
<div class="row"><div><label for="paket">Paket</label><select id="paket" name="paket">${Object.entries(yon.PLANS).map(([k, l]) => html`<option value="${k}"${sel(values.paket, k)}>${l}</option>`)}</select></div>
<div><label for="ay">Ay</label><input id="ay" type="number" name="ay" value="${values.ay || "1"}" min="1" max="12"></div></div>
<label for="tutar">Alınan toplam, KDV dahil (TL; boş bırakılırsa paket fiyatı + KDV; 12 ayda 10 aylık ücret)</label><input id="tutar" type="text" name="tutar" value="${values.tutar || ""}" inputmode="decimal">
<label for="not">Not (ör. dekont no)</label><input id="not" type="text" name="not" value="${values.not || ""}" maxlength="200">
<p class="muted">Kayıt, işletmenin dönemini PayTR ödemesiyle aynı şekilde uzatır (bitiş gelecekteyse ondan, değilse bugünden).</p>
<button class="btn" type="submit">Havaleyi kaydet</button></form>`;
  return layout({ ...ctx, active: "yonetim" }, "Ödemeler", body);
}

// Eşleşmezse null
function handle(r, ctx, { db, path, url, method, body, t, userId }) {
  let mm;
  const flashOf = () => {
    const k = url.searchParams.get("m");
    return k && Object.hasOwn(FLASH, k) ? FLASH[k] : null;
  };
  if (path === "/panel/yonetim/odemeler" && method === "GET") {
    const status = url.searchParams.get("durum");
    return r.send(200, paymentsPage(ctx, { db, status: Object.hasOwn(odeme.STATUSES, status || "") ? status : null, flash: flashOf(), nowMs: t }));
  }
  if (path === "/panel/yonetim/odemeler/havale" && method === "POST") {
    const values = { isletme: clean(body.isletme, 12), paket: String(body.paket || ""), ay: clean(body.ay, 3), tutar: clean(body.tutar, 20), not: clean(body.not, 200) };
    const fail = (error) => r.send(400, paymentsPage(ctx, { db, status: null, error, values, nowMs: t }));
    const id = intIn(values.isletme, 1, 1e12);
    if (id == null || !db.prepare("SELECT 1 FROM businesses WHERE id = ?").get(id)) return fail("İşletme seçin.");
    if (!Object.hasOwn(yon.PLANS, values.paket)) return fail("Paket seçin.");
    const months = intIn(values.ay, 1, 12);
    if (months == null) return fail("Ay sayısı 1 ile 12 arasında olmalı.");
    let total = null;
    if (values.tutar) {
      total = parseTl(values.tutar);
      if (total == null || total <= 0) return fail("Tutarı TL olarak yazın (ör. 478,80).");
    }
    const p = odeme.recordManual(db, { businessId: id, plan: values.paket, months, totalKurus: total, note: values.not, userId, nowMs: t });
    if (p.error) return fail(p.error);
    return r.redirect("/panel/yonetim/odemeler?m=havale");
  }
  if (path === "/panel/yonetim/indirim-kodlari" && method === "GET") {
    return r.send(200, codeList(ctx, { codes: indirim.list(db), flash: flashOf(), nowMs: t }));
  }
  if (path === "/panel/yonetim/indirim-kodlari/yeni") {
    if (method === "GET") return r.send(200, codeForm(ctx, { values: { tur: "yuzde", ay: "1", isletme_basina: true } }));
    if (method !== "POST") return null;
    const v = validateCode(body, { isNew: true });
    if (v.error) return r.send(400, codeForm(ctx, { values: v.values, error: v.error }));
    if (indirim.findByCode(db, v.code.code)) return r.send(400, codeForm(ctx, { values: v.values, error: "Bu kod zaten var." }));
    indirim.create(db, v.code, t);
    return r.redirect("/panel/yonetim/indirim-kodlari?m=kod");
  }
  if ((mm = /^\/panel\/yonetim\/indirim-kodlari\/(\d{1,12})$/.exec(path))) {
    const c = indirim.get(db, Number(mm[1]));
    if (!c) return r.send(404, require("./views").messagePage("Bulunamadı", "İndirim kodu bulunamadı.", { href: "/panel/yonetim/indirim-kodlari", label: "Kodlara dön" }));
    if (method === "GET") return r.send(200, codeForm(ctx, { id: c.id, values: codeValues(c) }));
    const v = validateCode(body, { isNew: false });
    if (v.error) return r.send(400, codeForm(ctx, { id: c.id, values: { ...v.values, kod: c.code }, error: v.error }));
    indirim.update(db, c.id, v.code, t);
    return r.redirect("/panel/yonetim/indirim-kodlari?m=kod");
  }
  if ((mm = /^\/panel\/yonetim\/indirim-kodlari\/(\d{1,12})\/durum$/.exec(path)) && method === "POST") {
    if (!indirim.setActive(db, Number(mm[1]), body.aktif === "1", t)) return r.redirect("/panel/yonetim/indirim-kodlari");
    return r.redirect("/panel/yonetim/indirim-kodlari?m=kod_durum");
  }
  return null;
}

module.exports = { handle, parseTl, validateCode };
