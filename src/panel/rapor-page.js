// Panel: müşteri kartı (/panel/musteriler, /panel/musteri), kasa (randevuda "Ödeme al"), gün sonu (/panel/gun-sonu)
// ve istatistik (/panel/istatistik). JavaScript gerekmez. Her sorgu giriş yapan işletmeyle sınırlıdır.
const kasa = require("../kasa");
const katilim = require("../katilim");
const pdb = require("./db");
const staffMod = require("../staff");
const { html, raw, layout, csrfField, takviEmpty } = require("./views");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate } = require("../time");
const { clean, intIn } = require("./forms");

const GUN_KISA = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (ms) => { const p = localParts(ms); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; };
function parseDay(s, t) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return startOfLocalDay(t);
  const ms = localToMs(+m[1], +m[2], +m[3], "12:00");
  if (localParts(ms).day !== +m[3] || Math.abs(ms - t) > 3 * 365 * DAY_MS) return startOfLocalDay(t);
  return startOfLocalDay(ms);
}
const cardHref = (key) => `/panel/musteri?k=${encodeURIComponent(key)}`;

const CSS = html`<style>.chips{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.chip-r{position:relative}.chip-r input{position:absolute;opacity:0}
.chip-r span{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:22px;border:1px solid #0E7490;color:#0E7490;font-weight:600;cursor:pointer}
.chip-r input:checked+span{background:#0E7490;color:#fff}.chip-r input:focus-visible+span{outline:2px solid #F97316}
.kv{display:grid;grid-template-columns:1fr 1fr;gap:8px}.kv div{background:#F4F8F9;border-radius:10px;padding:10px}.kv b{display:block;font-size:18px}
.heat{border-collapse:collapse;font-size:12px;width:100%}.heat td,.heat th{padding:3px;text-align:center}.heat td{border-radius:4px}
.bar{height:10px;border-radius:5px;background:#0E7490}.rows li{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #DCE7EA}
.tabsm{display:flex;gap:6px;margin:8px 0 12px}.tabsm a{padding:8px 14px;border-radius:18px;border:1px solid #BCCCD1;text-decoration:none}.tabsm a.on{background:#0E7490;color:#fff;border-color:#0E7490}</style>`;

// Randevu ayrıntısına eklenen bölüm: müşteri kartı bağlantısı ve (başlamış randevuda) "Ödeme al"
function detailExtra(ctx, { db, appt, nowMs }) {
  const link = html`<p><a href="${cardHref(appt.customer_phone)}">Müşteri kartını aç →</a></p>`;
  if (appt.status !== "confirmed" || appt.start_ms > nowMs) return link;
  const pay = kasa.getPayment(db, ctx.business.id, appt.id);
  const svc = pdb.getServiceAny(db, ctx.business.id, appt.service_id);
  // Bölge seçmeli randevuda (güzellik merkezi) bölge fiyatlarının toplamı
  const regionPrices = require("../guzellik").regionsOf(appt).map((r) => kasa.parsePrice(r.price));
  const regionTotal = regionPrices.length && regionPrices.every((p) => p != null) ? regionPrices.reduce((s, p) => s + p, 0) : null;
  const pre = pay ? pay.amount_kurus : regionTotal != null ? regionTotal : kasa.parsePrice(svc && svc.price_text);
  const amount = pre == null ? "" : String(pre / 100).replace(".", ",");
  const method = pay ? pay.method : "nakit";
  return html`${CSS}${link}<form class="card" method="post" action="/panel/randevular/${appt.id}/odeme">${csrfField(ctx.csrf)}
<b>${pay ? `Ödeme alındı: ${kasa.tl(pay.amount_kurus + pay.extra_kurus)} (değiştirebilirsiniz)` : "Ödeme al"}</b>
<label for="amount">Tutar (TL)</label><input id="amount" type="text" inputmode="decimal" name="amount" value="${amount}" maxlength="12" placeholder="Örn. 400">
<div class="chips" role="radiogroup" aria-label="Ödeme yöntemi">${kasa.METHODS.map(([k, label]) => html`<label class="chip-r"><input type="radio" name="method" value="${k}"${raw(k === method ? " checked" : "")}><span>${label}</span></label>`)}</div>
<label for="extra_text">Ek ürün (isteğe bağlı)</label><input id="extra_text" type="text" name="extra_text" value="${(pay && pay.extra_text) || ""}" maxlength="60" placeholder="Örn. Şampuan">
<label for="extra_amount">Ek ürün tutarı (TL)</label><input id="extra_amount" type="text" inputmode="decimal" name="extra_amount" value="${pay && pay.extra_kurus ? String(pay.extra_kurus / 100).replace(".", ",") : ""}" maxlength="12">
<button class="btn block" type="submit">Kaydet</button></form>`;
}

function customersPage(ctx, { list, q }) {
  const body = html`${CSS}<h1>Müşteriler</h1>
<form class="card" method="get" action="/panel/musteriler"><label for="q">İsimle ara</label><div class="row"><input id="q" type="text" name="q" value="${q}" maxlength="40"><button class="btn" type="submit">Ara</button></div></form>
${list.length
  ? html`<ul class="list">${list.map((c) => html`<li class="appt"><div class="i"><a href="${cardHref(c.key)}"><b>${c.name || "İsimsiz müşteri"}</b></a><div class="muted">${c.n} randevu · son: ${fmtDate(c.last_ms)}</div></div></li>`)}</ul>`
  : takviEmpty(q ? "Bu isimde müşteri bulunamadı." : "Henüz müşteri yok. İlk randevular geldikçe burada listelenir.")}`;
  return layout({ ...ctx, active: "musteriler" }, "Müşteriler", body);
}

function cardPage(ctx, { s, card, error, isKuafor, t, extra = "" }) {
  const last = s.last;
  const again = last
    ? `/panel/randevular/yeni?${new URLSearchParams(Object.entries({ service_id: last.service_id, staff_id: last.staff_id || "", name: s.name === "İsimsiz müşteri" ? "" : s.name, phone: s.phone || "" }).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, String(v)]))}`
    : null;
  const wa = s.phone ? `https://wa.me/${s.phone}?text=${encodeURIComponent(`Merhaba ${s.name === "İsimsiz müşteri" ? "" : s.name}, ${ctx.business.name} olarak yazıyoruz.`.replace(/\s+,/, ","))}` : null;
  const body = html`${CSS}<h1>${s.name}</h1>
${error ? html`<div class="flash err">${error}</div>` : ""}
<div class="card"><p class="muted">${s.phone ? `Telefon: ${kasa.maskPhone(s.phone)}` : "Telefon kayıtlı değil"}</p>
<div class="kv"><div><b>${s.visits}</b>Ziyaret</div><div><b>${s.lastVisit ? fmtDate(s.lastVisit) : "—"}</b>Son ziyaret</div><div><b>${kasa.tl(s.spent)}</b>Toplam harcama</div><div><b>${s.noShows}</b>Gelmedi</div></div>
<div class="actions">${again ? html`<a class="btn accent" href="${again}">Aynısını tekrar ekle</a>` : ""}${wa ? html`<a class="btn ghost" href="${wa}" target="_blank" rel="noopener">WhatsApp'tan yaz</a>` : ""}</div></div>
<form class="card" method="post" action="/panel/musteri">${csrfField(ctx.csrf)}<input type="hidden" name="k" value="${s.key}">
<label for="tags">Etiketler (virgülle, en fazla 5)</label><input id="tags" type="text" name="tags" value="${card.tags}" maxlength="120" placeholder="Örn. VIP, Sadık">
${isKuafor ? html`<label for="formula">Boya / formül notu</label><input id="formula" type="text" name="formula" value="${card.formula}" maxlength="200" placeholder="Örn. 7.1 + %6 oksidan, 35 dk">` : ""}
<label for="notes">Not</label><textarea id="notes" name="notes" maxlength="500" rows="3">${card.notes}</textarea>
<p class="muted">Lütfen buraya sağlık bilgisi (hastalık, ilaç, hamilelik vb.) yazmayın.</p>
<button class="btn block" type="submit">Kaydet</button></form>
${extra}<h2>Randevu geçmişi</h2>
${s.history.length ? html`<ul class="list">${s.history.map((a) => html`<li class="appt"><div class="i"><a href="/panel/randevular/${a.id}">${fmtDate(a.start_ms)} ${fmtTime(a.start_ms)}</a> · ${a.service_name}${a.staff_name ? html` · ${a.staff_name}` : ""}<div class="muted">${a.status === "cancelled" ? "İptal" : a.attendance === "gelmedi" ? "Gelmedi" : a.attendance === "geldi" ? "Geldi" : a.start_ms > t ? "Yaklaşan" : ""}</div></div></li>`)}</ul>` : html`<p class="muted">Randevu yok.</p>`}`;
  return layout({ ...ctx, active: "musteriler" }, s.name, body);
}

function dayEndPage(ctx, { day, rep, staff, t }) {
  const prev = isoDate(day - DAY_MS + 12 * 3600 * 1000), next = isoDate(day + DAY_MS + 12 * 3600 * 1000), iso = isoDate(day + 12 * 3600 * 1000);
  const body = html`${CSS}<h1>Gün sonu</h1>
<div class="nav"><a class="btn ghost sm" href="/panel/gun-sonu?d=${prev}">← Önceki gün</a> <a class="btn ghost sm" href="/panel/gun-sonu">Bugün</a> <a class="btn ghost sm" href="/panel/gun-sonu?d=${next}">Sonraki gün →</a> <b>${fmtDate(day + 12 * 3600 * 1000)}</b></div>
<div class="stats"><div class="stat"><b>${kasa.tl(rep.total)}</b><span>Toplam</span></div><div class="stat"><b>${rep.rows.length}</b><span>Ödeme</span></div></div>
<div class="card"><h2>Ödeme yöntemine göre</h2><ul class="rows" style="list-style:none;padding:0">${rep.byMethod.map((m) => html`<li><span>${m.label}</span><b>${kasa.tl(m.kurus)}</b></li>`)}</ul></div>
${rep.byStaff.length ? html`<div class="card"><h2>Personele göre</h2><ul class="rows" style="list-style:none;padding:0">${rep.byStaff.map((s) => html`<li><span>${s.name}${s.primKurus != null ? html` <small class="muted">(prim %${s.prim}: yaklaşık ${kasa.tl(s.primKurus)})</small>` : ""}</span><b>${kasa.tl(s.kurus)}</b></li>`)}</ul></div>` : ""}
${rep.rows.length ? html`<div class="actions"><a class="btn ghost" href="/panel/gun-sonu.csv?d=${iso}">Excel için indir (CSV)</a></div>` : takviEmpty("Bu gün için kasaya ödeme girilmemiş. Randevuya dokunup “Ödeme al” ile ekleyebilirsiniz.")}
${staff.length ? html`<form class="card" method="post" action="/panel/gun-sonu/prim">${csrfField(ctx.csrf)}<input type="hidden" name="d" value="${iso}"><h2>Personel primi (isteğe bağlı)</h2><p class="muted">Yüzde girerseniz gün sonunda tahmini prim gösterilir. Boş bırakırsanız prim hesaplanmaz.</p>
${staff.map((s) => html`<label for="prim_${s.id}">${s.name} (%)</label><input id="prim_${s.id}" type="number" min="0" max="100" name="prim_${s.id}" value="${s.prim_yuzde == null ? "" : s.prim_yuzde}">`)}
<button class="btn block" type="submit">Kaydet</button></form>` : ""}`;
  return layout({ ...ctx, active: "kasa" }, "Gün sonu", body);
}

const AR = [["gun", "Bugün"], ["hafta", "Bu hafta"], ["ay", "Bu ay"]];
function statsPage(ctx, { kind, st }) {
  const max = Math.max(1, ...st.grid.flat());
  const hours = [];
  for (let h = 8; h <= 21; h++) hours.push(h);
  const order = [1, 2, 3, 4, 5, 6, 0];
  const src = [["Bot (WhatsApp)", st.sources.bot], ["Panel", st.sources.panel], ["Şimdi geldi", st.sources.simdi]];
  const body = html`${CSS}<h1>İstatistik</h1>
<nav class="tabsm">${AR.map(([k, l]) => html`<a href="/panel/istatistik?a=${k}"${raw(k === kind ? ' class="on"' : "")}>${l}</a>`)}</nav>
<div class="kv"><div><b>%${st.occupancy}</b>Doluluk</div><div><b>${st.total}</b>Randevu</div><div><b>${kasa.tl(st.expected)}</b>Beklenen ciro</div><div><b>${kasa.tl(st.realized)}</b>Gerçekleşen (kasa)</div><div><b>${st.noShowRate == null ? "—" : "%" + st.noShowRate}</b>Gelmeme oranı</div></div>
<div class="card"><h2>En yoğun saatler</h2><table class="heat" aria-label="Gün ve saate göre randevu sayısı"><tr><th></th>${hours.map((h) => html`<th>${h}</th>`)}</tr>
${order.map((d) => html`<tr><th>${GUN_KISA[d]}</th>${hours.map((h) => { const n = st.grid[d][h]; return html`<td style="background:rgba(14,116,144,${n ? (0.15 + 0.85 * n / max).toFixed(2) : 0.04})" title="${GUN_KISA[d]} ${h}:00 · ${n} randevu">${n || ""}</td>`; })}</tr>`)}</table></div>
<div class="card"><h2>En çok yapılan hizmetler</h2>${st.topServices.length ? html`<ul class="rows" style="list-style:none;padding:0">${st.topServices.map(([n, c]) => html`<li><span>${n}</span><b>${c}</b></li>`)}</ul>` : html`<p class="muted">Bu aralıkta randevu yok.</p>`}</div>
<div class="card"><h2>Randevu nereden geldi?</h2><ul class="rows" style="list-style:none;padding:0">${src.map(([l, n]) => html`<li><span>${l}</span><b>${n}</b></li>`)}</ul></div>
<div class="card"><h2>Sadık müşteriler</h2>${st.loyal.length ? html`<ul class="rows" style="list-style:none;padding:0">${st.loyal.map((c) => html`<li><a href="${cardHref(c.key)}">${c.name || "İsimsiz müşteri"}</a><b>${c.n} ziyaret</b></li>`)}</ul>` : html`<p class="muted">En az 2 kez gelen müşteri henüz yok.</p>`}</div>
<p class="muted">Beklenen ciro, hizmetlerinize yazdığınız fiyatlardan hesaplanır; gerçekleşen ciro kasaya girilen ödemelerdir.</p>`;
  return layout({ ...ctx, active: "istatistik" }, "İstatistik", body);
}

function handle(r, ctx, { db, path, method, body, url, t }) {
  const b = ctx.business;
  const bid = b.id;
  let mm;
  if (path === "/panel/musteriler" && method === "GET") {
    const q = clean(url.searchParams.get("q"), 40);
    return r.send(200, customersPage(ctx, { list: kasa.listCustomers(db, bid, q), q }));
  }
  if (path === "/panel/musteri") {
    const key = String((method === "GET" ? url.searchParams.get("k") : body.k) || "").slice(0, 120);
    const exists = key && db.prepare("SELECT 1 FROM appointments WHERE business_id = ? AND customer_phone = ? LIMIT 1").get(bid, key);
    if (!exists) return r.send(404, layout({ ...ctx, active: "musteriler" }, "Bulunamadı", html`<div class="card empty">Bu müşteri bulunamadı. <a href="/panel/musteriler">Müşterilere dön</a></div>`));
    const isKuafor = b.sector !== "halisaha"; // boya / formül notu saç ve güzellik işletmeleri için
    if (method === "POST") {
      const card = { notes: clean(body.notes, 500).slice(0, 500), tags: kasa.cleanTags(body.tags), formula: clean(body.formula, 200).slice(0, 200) };
      kasa.saveCard(db, bid, key, card, t);
      return r.redirect(`${cardHref(key)}&m=kart`);
    }
    return r.send(200, cardPage(ctx, { s: kasa.customerSummary(db, bid, key, t), card: kasa.getCard(db, bid, key), isKuafor, t, extra: require("./guzellik-page").cardExtra(ctx, db, key) }));
  }
  if ((mm = /^\/panel\/randevular\/(\d{1,12})\/odeme$/.exec(path)) && method === "POST") {
    const appt = pdb.getAppointment(db, bid, Number(mm[1]));
    if (!appt || appt.status !== "confirmed" || appt.start_ms > t) return r.redirect("/panel/randevular?m=odeme_yok");
    const amount = kasa.parseAmount(body.amount);
    const extra = kasa.parseAmount(body.extra_amount);
    const methodKey = String(body.method || "");
    if (amount == null || extra == null || !kasa.METHOD_KEYS.has(methodKey)) return r.redirect(`/panel/randevular/${appt.id}?m=odeme_hata`);
    kasa.recordPayment(db, bid, appt.id, { amountKurus: amount, method: methodKey, extraText: clean(body.extra_text, 60).slice(0, 60), extraKurus: extra }, t);
    if (!appt.attendance) katilim.mark(db, bid, appt.id, "geldi", t); // ödeme alındıysa müşteri gelmiştir
    return r.redirect(`/panel/randevular/${appt.id}?m=odeme`);
  }
  if (path === "/panel/gun-sonu" && method === "GET") {
    const day = parseDay(url.searchParams.get("d"), t);
    const staff = staffMod.listStaff(db, bid, { activeOnly: true });
    return r.send(200, dayEndPage(ctx, { day, rep: kasa.dayEnd(db, bid, day), staff, t }));
  }
  if (path === "/panel/gun-sonu.csv" && method === "GET") {
    const day = parseDay(url.searchParams.get("d"), t);
    return r.send(200, kasa.dayEndCsv(kasa.dayEnd(db, bid, day), fmtTime), {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="gun-sonu-${isoDate(day + 12 * 3600 * 1000)}.csv"`,
    });
  }
  if (path === "/panel/gun-sonu/prim" && method === "POST") {
    for (const s of staffMod.listStaff(db, bid, { activeOnly: true })) {
      const raw_ = String(body[`prim_${s.id}`] ?? "").trim();
      const v = raw_ === "" ? null : intIn(raw_, 0, 100);
      db.prepare("UPDATE staff SET prim_yuzde = ? WHERE id = ? AND business_id = ?").run(v ?? null, s.id, bid);
    }
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(body.d || "")) ? body.d : "";
    return r.redirect(`/panel/gun-sonu?${d ? `d=${d}&` : ""}m=prim`);
  }
  if (path === "/panel/istatistik" && method === "GET") {
    const kind = ["gun", "hafta", "ay"].includes(url.searchParams.get("a")) ? url.searchParams.get("a") : "hafta";
    return r.send(200, statsPage(ctx, { kind, st: kasa.stats(db, b, kind, t) }));
  }
  return null;
}

const PATHS = /^\/panel\/(musteriler|musteri|gun-sonu|gun-sonu\.csv|gun-sonu\/prim|istatistik|randevular\/\d{1,12}\/odeme)$/;
module.exports = { handle, detailExtra, PATHS };
