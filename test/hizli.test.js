// Panelde tek cümleyle randevu: ayrıştırıcı testleri (saf fonksiyon)
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseQuick } = require("../src/hizli");
const { localToMs, fmtTime, localParts } = require("../src/time");

// Pazartesi 21 Aralık 2026, 10:00 İstanbul
const NOW = localToMs(2026, 12, 21, "10:00");
const SERVICES = [
  { id: 1, name: "Saç kesimi", duration_min: 30, active: 1 },
  { id: 2, name: "Sakal", duration_min: 20, active: 1 },
  { id: 3, name: "Saç + sakal", duration_min: 45, active: 1 },
  { id: 4, name: "Boya", duration_min: 90, active: 1 },
];
const STAFF = [{ id: 7, name: "Ahmet" }, { id: 8, name: "Elif" }];
const p = (text, opts = {}) => parseQuick(text, { services: SERVICES, staff: STAFF, nowMs: NOW, ...opts });
const day = (r) => { const x = localParts(r.startMs); return `${x.day}.${x.month}`; };

test("tam cümle: ad, yarın, saat, hizmet, personel", () => {
  const r = p("Ali yarın 15:00 saç kesimi Ahmet");
  assert.equal(r.kind, "book");
  assert.equal(r.service.id, 1);
  assert.equal(r.staff.id, 7);
  assert.equal(r.name, "Ali");
  assert.equal(day(r), "22.12");
  assert.equal(fmtTime(r.startMs), "15:00");
});

test("yazıyla ve göreli saatler", () => {
  assert.equal(fmtTime(p("Mehmet cuma üçte sakal").startMs), "15:00");
  assert.equal(day(p("Mehmet cuma üçte sakal")), "25.12");
  assert.equal(fmtTime(p("yarın öğleden sonra 3 boya Ayşe").startMs), "15:00");
  assert.equal(fmtTime(p("yarın 4 buçuk saç kesimi").startMs), "16:30");
  assert.equal(day(p("15 ocak 11:00 saç kesimi Veli")), "15.1");
});

test("yazım hatalı hizmet ve personel adı", () => {
  const r = p("Can yarın 14:00 sac kesmi ahmetle");
  assert.equal(r.service.id, 1);
  assert.equal(r.staff.id, 7);
  assert.equal(r.name, "Can");
  assert.equal(p("yarın 14 boyq").service.id, 4);
});

test("saç + sakal tek hizmet olarak eşleşir", () => {
  assert.equal(p("Ali yarın 15:00 saç sakal").service.id, 3);
});

test("telefon numarası ayrılır, ad bozulmaz", () => {
  const r = p("Zeynep Kaya 0555 111 22 33 yarın 11:00 boya");
  assert.equal(r.phone, "05551112233");
  assert.equal(r.name, "Zeynep Kaya");
  assert.equal(r.service.id, 4);
});

test("gün yoksa bugün; saati geçmişse yarın", () => {
  assert.equal(day(p("Ali 15:00 sakal")), "21.12");
  assert.equal(day(p("Ali 09:00 sakal")), "22.12");
});

test("eksik bilgiler belirtilir", () => {
  const r = p("Ali yarın sakal");
  assert.equal(r.kind, "book");
  assert.deepEqual(r.missing, ["saat"]);
  const r2 = p("Ali yarın 15:00");
  assert.deepEqual(r2.missing, ["hizmet"]);
  assert.equal(r2.service, null);
});

test("şimdi geldi: hizmetli ve hizmetsiz", () => {
  const r = p("şimdi geldi sakal");
  assert.equal(r.kind, "walkin");
  assert.equal(r.service.id, 2);
  assert.equal(p("Şimdi geldi").kind, "walkin");
  assert.equal(p("şimdi geldi").service, null);
  assert.equal(p("ali şu an geldi saç kesimi elif").staff.id, 8);
});

test("iptal komutu gün ve saatle", () => {
  const r = p("cuma 14:00'ü iptal et");
  assert.equal(r.kind, "cancel");
  assert.equal(day(r), "25.12");
  assert.equal(fmtTime(r.startMs), "14:00");
  assert.equal(p("yarın 3'teki randevuyu sil").kind, "cancel");
});

test("kim var ve boşluk soruları", () => {
  const w = p("yarın kim var");
  assert.equal(w.kind, "who");
  assert.equal(localParts(w.dayStart).day, 22);
  assert.equal(p("bugün kimler var?").kind, "who");
  const f = p("bugün boşluk var mı");
  assert.equal(f.kind, "free");
  assert.equal(localParts(f.dayStart).day, 21);
  assert.equal(p("cumartesi boş saat var mı").kind, "free");
});

test("anlaşılmayan cümle", () => {
  assert.equal(p("merhaba").kind, "unknown");
  assert.equal(p("").kind, "unknown");
  assert.equal(p("   ").kind, "unknown");
});

test("başka işletmenin adları eşleşmez (yalnızca verilen liste)", () => {
  const r = parseQuick("Ali yarın 15:00 saç kesimi Ahmet", { services: [{ id: 9, name: "Manikür", duration_min: 30 }], staff: [], nowMs: NOW });
  assert.equal(r.service, null);
  assert.equal(r.staff, null);
});

test("çok uzun metin kırpılır, hata vermez", () => {
  const r = p("a".repeat(5000));
  assert.equal(r.kind, "unknown");
});
