// Panel formlarının ortak doğrulama yardımcıları: çalışma saatleri ve hizmetler.
// Hem ayrı sayfalar (Çalışma saatleri, Hizmetler) hem de kurulum sihirbazı aynı kuralları kullanır.
const { GUNLER } = require("./views");

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max + 1);
function intIn(v, min, max) {
  const s = String(v ?? "").trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

function validateService(body) {
  const values = {
    name: clean(body.name, 60),
    duration_min: String(body.duration_min ?? "").trim(),
    price_text: clean(body.price_text, 40),
    sort: String(body.sort ?? "").trim() || "0",
  };
  if (!values.name) return { values, error: "Hizmet adı boş olamaz." };
  if (values.name.length > 60) return { values, error: "Hizmet adı en fazla 60 karakter olabilir." };
  const duration = intIn(values.duration_min, 5, 480);
  if (duration == null) return { values, error: "Süre 5 ile 480 dakika arasında bir tam sayı olmalı." };
  if (values.price_text.length > 40) return { values, error: "Fiyat en fazla 40 karakter olabilir." };
  const sort = intIn(values.sort, 0, 999);
  if (sort == null) return { values, error: "Sıra 0 ile 999 arasında bir tam sayı olmalı." };
  // Bekleme süreli hizmet: uygulama + bekleme + bitiriş; toplam süre (duration_min) bunların toplamı olur
  values.has_wait = body.has_wait === "1";
  values.active_before_min = String(body.active_before_min ?? "").trim();
  values.wait_min = String(body.wait_min ?? "").trim();
  values.active_after_min = String(body.active_after_min ?? "").trim() || "0";
  if (values.has_wait) {
    const before = intIn(values.active_before_min, 5, 240);
    if (before == null) return { values, error: "Uygulama süresi 5 ile 240 dakika arasında olmalı." };
    const wait = intIn(values.wait_min, 5, 240);
    if (wait == null) return { values, error: "Bekleme süresi 5 ile 240 dakika arasında olmalı." };
    const after = intIn(values.active_after_min, 0, 240);
    if (after == null) return { values, error: "Bitiriş süresi 0 ile 240 dakika arasında olmalı." };
    const total = before + wait + after;
    if (total > 480) return { values, error: "Uygulama, bekleme ve bitiriş toplamı en fazla 480 dakika olabilir." };
    values.duration_min = String(total);
    return { values, service: { name: values.name, duration_min: total, price_text: values.price_text || null, sort, active_before_min: before, wait_min: wait, active_after_min: after } };
  }
  return { values, service: { name: values.name, duration_min: duration, price_text: values.price_text || null, sort, active_before_min: duration, wait_min: 0, active_after_min: 0 } };
}

// Gece yarısı kapanışı veride "24:00"; formdaki saat kutusu bunu tutamadığı için "00:00" gösterilir
const closeToForm = (v) => (v === "24:00" ? "00:00" : v);
const closeFromForm = (v) => (v === "00:00" ? "24:00" : v);

function hoursToForm(hours) {
  const form = {};
  for (let d = 0; d < 7; d++) {
    const r = (hours && hours[String(d)]) || [];
    form[d] = { closed: r.length === 0, a1: r[0] ? r[0][0] : "", b1: r[0] ? closeToForm(r[0][1]) : "", a2: r[1] ? r[1][0] : "", b2: r[1] ? closeToForm(r[1][1]) : "" };
  }
  return form;
}

// Formdan {"0":[], "1":[["09:00","18:00"]], ...} üretir; hata varsa ilk hatayı döndürür
function parseHoursForm(body) {
  const form = {};
  const hours = {};
  let error = null;
  for (let d = 0; d < 7; d++) {
    const f = {
      closed: body[`closed_${d}`] === "1",
      a1: String(body[`a1_${d}`] || "").trim().slice(0, 5),
      b1: String(body[`b1_${d}`] || "").trim().slice(0, 5),
      a2: String(body[`a2_${d}`] || "").trim().slice(0, 5),
      b2: String(body[`b2_${d}`] || "").trim().slice(0, 5),
    };
    form[d] = f;
    if (error) continue;
    const day = GUNLER[d];
    if (f.closed) { hours[String(d)] = []; continue; }
    if (!f.a1 || !f.b1) { error = `${day}: açılış ve kapanış saatini girin ya da "Kapalı" seçin.`; continue; }
    if (!HHMM.test(f.a1) || !HHMM.test(f.b1)) { error = `${day}: saatler SS:DD biçiminde olmalı (ör. 09:00).`; continue; }
    const b1 = closeFromForm(f.b1);
    if (f.a1 >= b1) { error = `${day}: kapanış saati açılıştan sonra olmalı.`; continue; }
    const ranges = [[f.a1, b1]];
    if (f.a2 || f.b2) {
      if (!f.a2 || !f.b2) { error = `${day}: ikinci aralığın iki saatini de girin ya da ikisini de boş bırakın.`; continue; }
      if (!HHMM.test(f.a2) || !HHMM.test(f.b2)) { error = `${day}: saatler SS:DD biçiminde olmalı (ör. 13:00).`; continue; }
      const b2 = closeFromForm(f.b2);
      if (b1 === "24:00") { error = `${day}: birinci aralık gece yarısı bitiyorsa ikinci aralık olamaz.`; continue; }
      if (f.a2 >= b2) { error = `${day}: ikinci aralığın bitişi başlangıçtan sonra olmalı.`; continue; }
      if (f.a2 < b1) { error = `${day}: ikinci aralık birinci aralık bittikten sonra başlamalı.`; continue; }
      ranges.push([f.a2, b2]);
    }
    hours[String(d)] = ranges;
  }
  return { form, hours: error ? null : hours, error };
}


module.exports = { HHMM, clean, intIn, validateService, closeToForm, closeFromForm, hoursToForm, parseHoursForm };
