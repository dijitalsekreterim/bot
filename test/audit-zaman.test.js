// Kalite denetimi: saat, boş saat hesabı, gün/saat ayrıştırma ve saat dilimi bağımsızlığı.
// Sabit saat kullanılır; işletme demo kuaför (Pzt-Cum 09-19, Cmt 10-17, Pazar kapalı, 30 dk adım, 60 dk ön süre).
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const db_ = require("../src/db");
const nlu = require("../src/nlu");
const { freeSlotsForDay, availableDays } = require("../src/slots");
const { DAY_MS, localToMs, startOfLocalDay, fmtTime, fmtDate } = require("../src/time");

const PNID = "123456";
const at = (y, mo, d, hm) => localToMs(y, mo, d, hm);

function setup(over = {}) {
  const db = db_.openDb(":memory:");
  db_.seedDemoBusiness(db, PNID);
  const business = { ...db_.getBusinessByPhoneNumberId(db, PNID), ...over };
  const svc = Object.fromEntries(db_.getServices(db, business.id).map((s) => [s.name, s]));
  const slots = (service, dayMs, nowMs) => freeSlotsForDay(db, business, service, startOfLocalDay(dayMs), nowMs).map(fmtTime);
  return { db, business, svc, slots };
}

// Pazartesi 21 Aralık 2026, 08:00
const NOW = at(2026, 12, 21, "08:00");
const TUE = at(2026, 12, 22, "12:00");

test("hizmet kapanışa kadar bitmeli: 90 dk boya en son 17:30, 18:00 sunulmaz", () => {
  const { svc, slots } = setup();
  const s = slots(svc["Boya"], TUE, NOW);
  assert.equal(s[0], "09:00");
  assert.equal(s.at(-1), "17:30");
  assert.ok(!s.includes("18:00"));
  const kes = slots(svc["Saç kesimi"], TUE, NOW);
  assert.equal(kes.at(-1), "18:30"); // 18:30 + 30 = 19:00
});

test("kapanış 24:00 (gece yarısı): son saat 23:30, ertesi güne taşmaz", () => {
  const { svc, slots } = setup({ hours: { 2: [["20:00", "24:00"]] } });
  const s = slots(svc["Saç kesimi"], TUE, NOW);
  assert.deepEqual(s, ["20:00", "20:30", "21:00", "21:30", "22:00", "22:30", "23:00", "23:30"]);
  assert.deepEqual(slots(svc["Boya"], TUE, NOW).at(-1), "22:30");
});

test("açılış = kapanış ve kapalı gün: boş saat yok", () => {
  const { svc, slots } = setup({ hours: { 2: [["10:00", "10:00"]], 0: [] } });
  assert.deepEqual(slots(svc["Saç kesimi"], TUE, NOW), []);
  assert.deepEqual(slots(svc["Saç kesimi"], at(2026, 12, 27, "12:00"), NOW), []); // Pazar
});

test("45 dk hizmet, 30 dk ızgara: çakışma yok, randevu sonrası ilk ızgara saati sunulur", () => {
  const { db, business, svc, slots } = setup();
  const s = svc["Saç + sakal"];
  const id = db_.bookAppointment(db, { businessId: business.id, serviceId: s.id, phone: "905550000001", startMs: at(2026, 12, 22, "09:00"), endMs: at(2026, 12, 22, "09:45"), nowMs: NOW });
  assert.ok(id);
  const free = slots(s, TUE, NOW);
  assert.ok(!free.includes("09:00") && !free.includes("09:30"));
  assert.equal(free[0], "10:00");
  // 30 dk kesim de 09:30'da çakışır (09:30-10:00 ile 09:00-09:45)
  assert.equal(slots(svc["Saç kesimi"], TUE, NOW)[0], "10:00");
});

test("15 dk adım: 45 dk hizmet her 15 dakikada sunulur ve randevunun içine düşen hiçbir saat sunulmaz", () => {
  const { db, business, svc, slots } = setup({ slot_step_min: 15 });
  const s = svc["Saç + sakal"];
  db_.bookAppointment(db, { businessId: business.id, serviceId: s.id, phone: "905550000001", startMs: at(2026, 12, 22, "10:00"), endMs: at(2026, 12, 22, "10:45"), nowMs: NOW });
  const free = slots(s, TUE, NOW);
  for (const bad of ["09:30", "09:45", "10:00", "10:15", "10:30"]) assert.ok(!free.includes(bad), bad);
  assert.ok(free.includes("09:15") && free.includes("10:45"));
  assert.equal(free.at(-1), "18:15");
});

test("bugün: geçmiş saat ve ön süre (60 dk) içindeki saat sunulmaz", () => {
  const { svc, slots } = setup();
  const now = at(2026, 12, 22, "10:07");
  const s = slots(svc["Saç kesimi"], now, now);
  assert.equal(s[0], "11:30"); // 10:07 + 60 = 11:07 -> ilk ızgara 11:30
  const { slots: slots0 } = setup({ min_lead_min: 0 });
  assert.equal(slots0(svc["Saç kesimi"], now, now)[0], "10:30"); // ön süre 0 olsa da geçmiş saat yok
});

test("gece 23:50: bugün boş saat yok, ilk gün yarın; ay ve yıl sınırı (31 Ara -> 1 Oca) doğru", () => {
  const { db, business, svc } = setup();
  const now = at(2026, 12, 30, "23:50"); // Çarşamba
  const days = availableDays(db, business, svc["Saç kesimi"], now, 4);
  assert.deepEqual(days.map(fmtDate), ["31 Aralık Perşembe", "1 Ocak Cuma", "2 Ocak Cumartesi", "4 Ocak Pazartesi"]);
  assert.equal(fmtTime(freeSlotsForDay(db, business, svc["Saç kesimi"], days[0], now)[0]), "09:00");
});

test("randevu penceresi: booking_days sınırının ötesi listelenmez", () => {
  const { db, business, svc } = setup({ booking_days: 3 });
  const days = availableDays(db, business, svc["Saç kesimi"], NOW, 30);
  assert.equal(days.at(-1), startOfLocalDay(NOW) + 3 * DAY_MS);
});

test("gün ayrıştırma: yarın 23:59 ve 00:01, haftaya salı, geçmiş tarih gelecek yıla, 29 şubat", () => {
  const d = (k, now) => {
    const r = nlu.parseDay(nlu.key(k), now);
    return r ? fmtDate(r.dayStart) : null;
  };
  assert.equal(d("yarın", at(2026, 12, 21, "23:59")), "22 Aralık Salı");
  assert.equal(d("yarın", at(2026, 12, 22, "00:01")), "23 Aralık Çarşamba");
  assert.equal(d("yarın", at(2026, 12, 31, "23:59")), "1 Ocak Cuma");
  assert.equal(d("haftaya salı", NOW), "29 Aralık Salı");
  assert.equal(d("salı", NOW), "22 Aralık Salı");
  assert.equal(d("25 aralık", at(2026, 12, 26, "10:00")), "25 Aralık Cumartesi"); // 2027
  assert.equal(nlu.parseDay(nlu.key("25 aralık"), at(2026, 12, 26, "10:00")).dayStart, at(2027, 12, 25, "00:00"));
  assert.equal(d("3 ocak", at(2026, 12, 26, "10:00")), "3 Ocak Pazar");
  assert.equal(d("29 şubat", NOW), null); // 2027 artık yıl değil
  assert.equal(d("29 şubat", at(2027, 12, 20, "10:00")), "29 Şubat Salı"); // 2028 artık yıl
});

test("saat ayrıştırma: kuaför için makul (3 -> 15:00, 9 -> 09:00, öğleden sonra 3, 9.30, saat 3)", () => {
  const t = (k, bare = true) => {
    const r = nlu.parseTime(nlu.key(k), { bareNumber: bare });
    return r && r.h != null ? `${String(r.h).padStart(2, "0")}:${String(r.m).padStart(2, "0")}` : r && r.period ? r.period : null;
  };
  assert.equal(t("3"), "15:00");
  assert.equal(t("saat 3", false), "15:00");
  assert.equal(t("15"), "15:00");
  assert.equal(t("öğleden sonra 3", false), "15:00");
  assert.equal(t("sabah 9", false), "09:00");
  assert.equal(t("9"), "09:00");
  assert.equal(t("9:30", false), "09:30");
  assert.equal(t("9.30", false), "09:30");
  assert.equal(t("akşam 7", false), "19:00");
  assert.equal(t("3 buçuk", false), "15:30");
  assert.equal(t("dokuz buçuk", false), "09:30");
  assert.equal(t("öğlen 1", false), "13:00");
  assert.equal(t("saat üçte", false), "15:00");
  assert.equal(t("beşte", false), "17:00");
  assert.equal(t("akşam yedi", false), "19:00");
  assert.equal(t("sabah on", false), "10:00");
  assert.equal(t("on bir buçuk", false), "11:30");
  // saat bağlamı olmayan sayı sözcükleri saat sayılmaz
  assert.equal(t("bir randevu istiyorum"), null);
  assert.equal(t("iki kişi için"), null);
  assert.equal(t("bir de sakal"), null);
});

test("saat dilimi bağımsızlığı: TZ=UTC ve TZ=America/New_York aynı sonucu verir", () => {
  const script = `
    const db_ = require(${JSON.stringify(path.join(__dirname, "..", "src", "db"))});
    const { freeSlotsForDay, availableDays } = require(${JSON.stringify(path.join(__dirname, "..", "src", "slots"))});
    const nlu = require(${JSON.stringify(path.join(__dirname, "..", "src", "nlu"))});
    const { localToMs, fmtTime, fmtDate } = require(${JSON.stringify(path.join(__dirname, "..", "src", "time"))});
    const db = db_.openDb(":memory:"); db_.seedDemoBusiness(db, "1");
    const b = db_.getBusinessByPhoneNumberId(db, "1"); const s = db_.getServices(db, b.id)[2];
    const now = localToMs(2026, 12, 31, "23:30");
    const days = availableDays(db, b, s, now, 3);
    const out = days.map((d) => fmtDate(d) + ":" + freeSlotsForDay(db, b, s, d, now).map(fmtTime).join(","));
    out.push(fmtDate(nlu.parseDay("yarin", now).dayStart));
    process.stdout.write(JSON.stringify(out));`;
  const run = (tz) => execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ: tz } }).toString();
  const utc = run("UTC");
  assert.equal(run("America/New_York"), utc);
  assert.equal(run("Asia/Tokyo"), utc);
  assert.match(utc, /1 Ocak Cuma:09:00/);
});
