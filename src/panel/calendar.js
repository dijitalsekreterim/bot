// Panel: Randevular sayfasının haftalık / günlük takvim görünümü.
// Yalnızca sunucuda üretilen HTML + CSS (panelde JavaScript yok, CSP'ye uygun).
// Tüm sorgular giriş yapan işletmeyle sınırlıdır; çıktılar html`` ile kaçışlanır.
const staffMod = require("../staff");
const occupancy = require("../occupancy");
const pdb = require("./db");
const { html, raw, layout, quickBox } = require("./views");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime } = require("../time");

const ROW_MIN = 5; // ızgaranın en küçük satırı (dk): randevu kutuları dakika hassasiyetiyle yerleşir
const SLOT_MIN = 30; // görünen satır (dk)
const PER_SLOT = SLOT_MIN / ROW_MIN;
const COLORS = 8;
const VIEW_COOKIE = "ds_gorunum";
const VIEWS = new Set(["liste", "hafta", "gun"]);
const GUN_KISA = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
const AY_KISA = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

const pad = (n) => String(n).padStart(2, "0");
const isoOf = (ms) => {
  const p = localParts(ms + 12 * 3600 * 1000);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
};
const hhmm = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

// Görünüm seçimi: ?v=liste|takvim ve ?k=hafta|gun (?g= liste filtresi listeyi açar); yoksa çerezdeki son seçim; o da yoksa haftalık takvim.
// change: çereze yazılacak yeni değer (yalnızca kullanıcı seçim yaptıysa)
function pickView(url, cookieValue) {
  const saved = VIEWS.has(cookieValue) ? cookieValue : "hafta";
  const v = url.searchParams.get("v");
  const k = url.searchParams.get("k");
  let view = saved;
  if (v === "liste" || (!v && url.searchParams.has("g"))) view = "liste"; // liste filtresi (?g=) listede kalır
  else if (v === "takvim") view = k === "gun" || k === "hafta" ? k : saved === "liste" ? "hafta" : saved;
  else if (k === "gun" || k === "hafta") view = k;
  return { view, change: view !== saved ? view : null };
}

// O gün açık aralıklar (dk): personel seçiliyse onun saatleri ve izinleri; değilse işletme + aktif personel saatleri
function openRanges(business, staffList, staff, dayStart) {
  const p = localParts(dayStart + 12 * 3600 * 1000);
  const list = staff
    ? staffMod.staffRangesForDay(staff, business, dayStart)
    : [...(business.hours[String(p.weekday)] || []), ...staffList.filter((s) => s.active).flatMap((s) => staffMod.staffRangesForDay(s, business, dayStart))];
  return list.map(([a, b]) => [toMin(a), toMin(b)]);
}

// Çakışan randevular yan yana: her kutuya şerit (lane) ve kümedeki şerit sayısı
function assignLanes(items) {
  items.sort((a, b) => a.s - b.s || a.e - b.e);
  let cluster = [];
  let clusterEnd = -1;
  const close = () => {
    const n = Math.max(1, ...cluster.map((x) => x.lane + 1));
    for (const x of cluster) x.lanes = n;
    cluster = [];
  };
  for (const it of items) {
    if (cluster.length && it.s >= clusterEnd) close();
    const used = new Set(cluster.filter((x) => x.e > it.s).map((x) => x.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    it.lane = lane;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  if (cluster.length) close();
  return items;
}

// Takvim verisi. view: "hafta" | "gun"; anchorMs: gösterilecek günün herhangi bir anı
function build(db, business, { view, anchorMs, staffId, nowMs }) {
  const staffList = staffMod.listStaff(db, business.id);
  const staff = staffId != null ? staffList.find((s) => s.id === staffId) || null : null;
  const anchorDay = startOfLocalDay(anchorMs);
  const first = view === "gun" ? anchorDay : anchorDay - ((localParts(anchorDay + 12 * 3600 * 1000).weekday + 6) % 7) * DAY_MS;
  const n = view === "gun" ? 1 : 7;
  const days = [];
  for (let i = 0; i < n; i++) {
    const start = startOfLocalDay(first + i * DAY_MS + 12 * 3600 * 1000);
    days.push({ start, ranges: openRanges(business, staffList, staff, start) });
  }
  const end = startOfLocalDay(first + n * DAY_MS + 12 * 3600 * 1000);
  const colorOf = new Map(staffList.map((s, i) => [s.id, i % COLORS]));
  const appts = pdb
    .listAppointments(db, business.id, first, end, false, staff ? staff.id : null)
    .filter((a) => a.status === "confirmed")
    .map((a) => {
      const day = Math.max(0, Math.min(n - 1, days.findIndex((d, i) => a.start_ms >= d.start && a.start_ms < (days[i + 1] ? days[i + 1].start : end))));
      const s = Math.round((a.start_ms - days[day].start) / 60000);
      const e = Math.min(24 * 60, Math.max(s + ROW_MIN, Math.round((a.end_ms - days[day].start) / 60000)));
      // Bekleme süreli hizmet: bekleme kısmı kutunun içinde oranla gösterilir; personel o arada boş sayılır
      const total = a.end_ms - a.start_ms;
      const wait = a.wait_start_ms != null && a.wait_end_ms != null && total > 0
        ? { top: Number((((a.wait_start_ms - a.start_ms) / total) * 100).toFixed(2)), height: Number((((a.wait_end_ms - a.wait_start_ms) / total) * 100).toFixed(2)), ws: Math.round((a.wait_start_ms - days[day].start) / 60000), we: Math.round((a.wait_end_ms - days[day].start) / 60000) }
        : null;
      return { a, day, s, e, wait, color: a.staff_id != null && colorOf.has(a.staff_id) ? colorOf.get(a.staff_id) : null };
    });

  // Satır aralığı: görünen günlerin en erken açılışı – en geç kapanışı (30 dk'ya yuvarlanır), aralık dışı randevular da sığar
  let lo = Infinity;
  let hi = -Infinity;
  for (const d of days) for (const [a, b] of d.ranges) { lo = Math.min(lo, a); hi = Math.max(hi, b); }
  for (const x of appts) { lo = Math.min(lo, x.s); hi = Math.max(hi, x.e); }
  if (!Number.isFinite(lo)) { lo = 9 * 60; hi = 18 * 60; }
  lo = Math.floor(lo / SLOT_MIN) * SLOT_MIN;
  hi = Math.min(24 * 60, Math.ceil(hi / SLOT_MIN) * SLOT_MIN);
  if (hi <= lo) hi = Math.min(24 * 60, lo + SLOT_MIN);

  for (let i = 0; i < n; i++) assignLanes(appts.filter((x) => x.day === i));
  // Tek takvim (personelsiz işletme ya da tek personel filtresi): dolu hücre bağlantı olmaz.
  // "Tümü" görünümünde başka personel boş olabileceği için hücre bağlantılı kalır.
  // Aynı anda birden fazla müşteri alan personelsiz işletmede de hücre dolu sayılmaz (kapasite bot tarafında hesaplanır)
  const singleCalendar = !!staff || (!staffList.some((s) => s.active) && occupancy.capacityOf(business) <= 1);
  return { view, first, days, n, lo, hi, appts, staffList, staff, singleCalendar, today: startOfLocalDay(nowMs), nowMs };
}

const dayLabel = (ms) => {
  const p = localParts(ms + 12 * 3600 * 1000);
  return { name: GUN_KISA[p.weekday], date: `${p.day} ${AY_KISA[p.month - 1]}` };
};

function grid(cal, canAdd) {
  const rows = (cal.hi - cal.lo) / ROW_MIN;
  const slots = (cal.hi - cal.lo) / SLOT_MIN;
  const style = (col, row, span, extra = "") => raw(` style="grid-column:${col};grid-row:${row} / span ${span}${extra}"`);
  const parts = [html`<div class="cal-corner"${style(1, 1, 1)}></div>`];
  cal.days.forEach((d, i) => {
    const l = dayLabel(d.start);
    const cls = `cal-head${d.ranges.length ? "" : " closed"}${d.start === cal.today ? " today" : ""}`;
    parts.push(html`<div class="${cls}"${style(i + 2, 1, 1)}><b>${l.name}</b> ${l.date}${d.ranges.length ? "" : html`<small>Kapalı</small>`}</div>`);
  });
  for (let j = 0; j < slots; j++) {
    const min = cal.lo + j * SLOT_MIN;
    const row = 2 + j * PER_SLOT;
    parts.push(html`<div class="cal-time${min % 60 ? " half" : ""}"${style(1, row, PER_SLOT)}>${hhmm(min)}</div>`);
    cal.days.forEach((d, i) => {
      const startMs = d.start + min * 60000;
      const open = d.ranges.some(([a, b]) => min >= a && min + SLOT_MIN <= b);
      const cls = `cal-cell${open ? "" : " off"}${d.ranges.length ? "" : " closed"}${min % 60 ? " half" : ""}`;
      const inWait = (x) => x.wait && min >= x.wait.ws && min + SLOT_MIN <= x.wait.we;
      const busy = cal.singleCalendar && cal.appts.some((x) => x.day === i && x.s < min + SLOT_MIN && x.e > min && !inWait(x));
      if (canAdd && open && !busy && startMs >= cal.nowMs) {
        const q = `date=${isoOf(d.start)}&time=${hhmm(min)}${cal.staff ? `&staff_id=${cal.staff.id}` : ""}`;
        const l = dayLabel(d.start);
        parts.push(html`<a class="${cls}" href="/panel/randevular/yeni?${q}" aria-label="${l.date} ${hhmm(min)} randevu ekle"${style(i + 2, row, PER_SLOT)}></a>`);
      } else {
        parts.push(html`<div class="${cls}"${style(i + 2, row, PER_SLOT)}></div>`);
      }
    });
  }
  for (const x of cal.appts) {
    const row = 2 + Math.max(0, (x.s - cal.lo) / ROW_MIN);
    const span = Math.max(1, Math.min(rows + 2 - row, Math.ceil((x.e - Math.max(x.s, cal.lo)) / ROW_MIN)));
    const w = `;width:calc(100% / ${x.lanes} - 3px);margin-left:calc(100% * ${x.lane} / ${x.lanes} + 1px)`;
    const a = x.a;
    parts.push(html`<a class="cal-appt ${x.color == null ? "sx" : `s${x.color}`}" href="/panel/randevular/${a.id}"${style(x.day + 2, row, Math.floor(span), w)}>
<b>${fmtTime(a.start_ms)}</b> ${a.customer_name || a.known_name || "İsimsiz müşteri"}<span>${a.service_name}${a.staff_name ? html` · ${a.staff_name}` : ""}</span>${x.wait ? html`<span class="cal-wait" style="top:${x.wait.top}%;height:${x.wait.height}%">Bekleme</span>` : ""}</a>`);
  }
  const cols = cal.n === 1 ? "minmax(220px,1fr)" : "repeat(7,minmax(112px,1fr))";
  return html`<div class="cal-wrap"><div class="cal" style="grid-template-columns:52px ${raw(cols)};grid-template-rows:auto repeat(${rows},8px)">${parts}</div></div>`;
}

const CAL_CSS = html`<style>
.vt{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.vt .sp{flex:1}
.nav{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.nav b{flex:1;min-width:140px}
.cal-wrap{overflow-x:auto;background:#fff;border:1px solid #DCE7EA;border-radius:12px;margin-bottom:12px;-webkit-overflow-scrolling:touch}
.cal{display:grid;position:relative;min-width:min-content}
.cal-corner,.cal-head{position:sticky;top:0;background:#fff;border-bottom:1px solid #DCE7EA;z-index:3}
.cal-corner{left:0;z-index:4}
.cal-head{padding:6px 4px;text-align:center;font-size:13px;border-left:1px solid #EEF2F4}
.cal-head small{display:block;color:#52606D}
.cal-head.closed{background:#EEF2F4;color:#7B8794}
.cal-head.today{color:#0B5D74;box-shadow:inset 0 -3px 0 #F97316}
.cal-time{position:sticky;left:0;background:#fff;z-index:2;font-size:12px;color:#52606D;padding:0 6px;border-top:1px solid #DCE7EA;text-align:right}
.cal-time.half{color:#9AA5B1;border-top-color:#EEF2F4}
.cal-cell{border-top:1px solid #DCE7EA;border-left:1px solid #EEF2F4;display:block}
.cal-cell.half{border-top-color:#F1F5F7}
a.cal-cell:hover,a.cal-cell:focus{background:#E6F4F7;outline:none}
.cal-cell.off{background:#F7F9FA}
.cal-cell.closed{background:#E4E9EC}
.cal-appt{z-index:1;margin-top:1px;margin-bottom:1px;border-radius:6px;padding:2px 5px;font-size:12px;line-height:1.25;overflow:hidden;text-decoration:none;color:#1F2933;border-left:4px solid;justify-self:start;box-sizing:border-box}
.cal-appt span{display:block;color:#3E4C59;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cal-appt{position:relative}
.cal-appt .cal-wait{position:absolute;left:0;right:0;font-size:11px;color:#52606D;text-align:center;background:repeating-linear-gradient(135deg,rgba(255,255,255,.85) 0 6px,rgba(255,255,255,.45) 6px 12px);border-top:1px dashed #9AA5B1;border-bottom:1px dashed #9AA5B1;display:flex;align-items:center;justify-content:center}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px;vertical-align:-1px}
.sx{background:#E6F4F7;border-color:#0E7490}
.s0{background:#DBEAFE;border-color:#2563EB}.s1{background:#FCE7F3;border-color:#DB2777}.s2{background:#DCFCE7;border-color:#16A34A}.s3{background:#FEF3C7;border-color:#D97706}
.s4{background:#EDE9FE;border-color:#7C3AED}.s5{background:#FFE4E6;border-color:#E11D48}.s6{background:#CFFAFE;border-color:#0891B2}.s7{background:#F3F4F6;border-color:#4B5563}
.dot.s0{background:#2563EB}.dot.s1{background:#DB2777}.dot.s2{background:#16A34A}.dot.s3{background:#D97706}.dot.s4{background:#7C3AED}.dot.s5{background:#E11D48}.dot.s6{background:#0891B2}.dot.s7{background:#4B5563}
@media (min-width:900px){main:has(.cal-wrap){max-width:1180px}}
</style>`;

// Liste / Takvim geçişi (her iki görünümde de üstte)
function viewToggle(view, pq) {
  const on = (k) => raw(k ? ' class="on"' : "");
  return html`<div class="filters vt"><a href="/panel/randevular?v=liste${pq}"${on(view === "liste")}>Liste</a><a href="/panel/randevular?v=takvim${pq}"${on(view !== "liste")}>Takvim</a>
${view !== "liste" ? html`<span class="sp"></span><a href="/panel/randevular?v=takvim&k=gun${pq}"${on(view === "gun")}>Gün</a><a href="/panel/randevular?v=takvim&k=hafta${pq}"${on(view === "hafta")}>Hafta</a>` : ""}</div>`;
}

function calendarPage(ctx, cal, { counts, canAdd = true }) {
  const pq = cal.staff ? `&p=${cal.staff.id}` : "";
  const step = cal.view === "gun" ? DAY_MS : 7 * DAY_MS;
  const nav = (ms) => `/panel/randevular?v=takvim&k=${cal.view}&d=${isoOf(ms)}${pq}`;
  const last = cal.first + (cal.n - 1) * DAY_MS;
  const fl = dayLabel(cal.first);
  const ll = dayLabel(last);
  const title = cal.n === 1 ? `${fl.name} ${fl.date}` : `${fl.date} – ${ll.date}`;
  const dq = `&k=${cal.view}&d=${isoOf(cal.first)}`;
  const body = html`${CAL_CSS}<h1>Randevular</h1>
${quickBox(ctx)}<div class="stats"><div class="stat"><b>${counts.today}</b><span>Bugün</span></div><div class="stat"><b>${counts.week}</b><span>Bu hafta</span></div></div>
${viewToggle(cal.view, pq)}
<div class="nav"><a class="btn ghost sm" href="${nav(cal.first - step)}">← ${cal.view === "gun" ? "Önceki gün" : "Önceki hafta"}</a>
<a class="btn ghost sm" href="/panel/randevular?v=takvim&k=${cal.view}${pq}">Bugün</a>
<a class="btn ghost sm" href="${nav(cal.first + step)}">${cal.view === "gun" ? "Sonraki gün" : "Sonraki hafta"} →</a><b>${title}</b></div>
${cal.staffList.length
  ? html`<div class="filters"><a href="/panel/randevular?v=takvim${dq}"${raw(cal.staff ? "" : ' class="on"')}>Tümü</a>${cal.staffList.map(
      (s, i) => html`<a href="/panel/randevular?v=takvim${dq}&p=${s.id}"${raw(cal.staff && cal.staff.id === s.id ? ' class="on"' : "")}><span class="dot s${i % COLORS}"></span>${s.name}</a>`
    )}</div>`
  : ""}
${grid(cal, canAdd)}
<p class="muted">Boş bir saate dokunarak o gün ve saat için randevu ekleyebilirsiniz. Gri günler kapalı.</p>
<div class="actions"><a class="btn accent" href="/panel/randevular/yeni">+ Randevu ekle</a></div>`;
  return layout({ ...ctx, active: "randevular" }, "Randevular", body);
}

module.exports = { build, calendarPage, viewToggle, pickView, assignLanes, VIEW_COOKIE, isoOf };
