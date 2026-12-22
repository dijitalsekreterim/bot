// WhatsApp Flows: WhatsApp içinde açılan tek ekranlık randevu formu.
// - Anahtar çifti: /app/data altında yoksa üretilir (özel anahtar 600 izinli; repoya ve kayıtlara yazılmaz).
// - POST /flows uç noktası: Meta'nın şifrelemesi (RSA-OAEP SHA-256 + AES-128-GCM), imza (X-Hub-Signature-256),
//   ping / INIT / data_exchange / BACK / hata bildirimi.
// - Randevu, sohbetteki akışla aynı kurallarla (db.bookAppointment: çift randevu korumalı, personel kuralları) kaydedilir.
// - Graph API: public key yükleme, Flow oluşturma/güncelleme, yayınlama (yalnızca yönetici panelinden, düğmeyle).
// Veritabanı değişiklikleri yalnızca eklemelidir.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db_ = require("./db");
const staffMod = require("./staff");
const notify = require("./notify");
const flowtoken = require("./flowtoken");
const { freeSlotsForDay } = require("./slots");
const booking = require("./booking");
const { bookedText } = require("./flow");
const { clip } = require("./interactive");
const { validSignature, GRAPH_VERSION } = require("./whatsapp");
const { DAY_MS, localParts, localToMs, startOfLocalDay, fmtTime, fmtDate } = require("./time");

const FLOW_JSON_VERSION = "7.3";
const DATA_API_VERSION = "4.0";
const MAX_BODY = 1024 * 1024;
const MAX_DAYS = 60; // takvimde en fazla gösterilen gün (booking_days daha büyükse)
// Meta ChipsSelector sınırları (Flow JSON 6.3+; kökte on-select-action 7.1+): en az 2, en fazla 20 seçenek.
// Boş saatler bu aralıktaysa kutucuk, değilse eski açılır liste (Dropdown, en fazla 200 seçenek).
const CHIPS_MIN = 2;
const CHIPS_MAX = 20;
// Hizmetler kutucukta ancak azsa okunaklı kalır (uzun adlar); Meta sınırından küçük, ürün kararı
const SERVICE_CHIPS_MAX = 6;
const NEAREST_PREFIX = "⚡ ";
const nearestLabel = (t) => `${NEAREST_PREFIX}${t} (en yakın)`;
// Gizli kutucuk bileşeni de geçerli bir veri kaynağı ister: devre dışı iki yer tutucu
const CHIP_PLACEHOLDER = [{ id: "_1", title: "-", enabled: false }, { id: "_2", title: "-", enabled: false }];

// ---- Veritabanı (eklemeli)
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
function migrate(db) {
  const have = columns(db, "businesses");
  for (const [name, def] of [["waba_id", "TEXT"], ["flow_id", "TEXT"], ["flow_status", "TEXT"], ["flow_updated_ms", "INTEGER"]]) {
    if (!have.has(name)) db.exec(`ALTER TABLE businesses ADD COLUMN ${name} ${def}`);
  }
  migrateConfirmations(db);
}

// Onaylanan form istekleri: aynı onay tekrar gelirse (Meta yeniden denemesi, çift dokunma, sunucu yeniden başlaması)
// ikinci randevu açılmasın. flow_token düz saklanmaz (sha256 özeti); kayıtlar 24 saat geçerlidir.
const CONFIRM_TTL_MS = 24 * 3600 * 1000;
function migrateConfirmations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS flow_confirmations (
      token_hash TEXT NOT NULL,
      sel_key TEXT NOT NULL,
      business_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      created_ms INTEGER NOT NULL,
      PRIMARY KEY (token_hash, sel_key)
    );
    CREATE INDEX IF NOT EXISTS idx_flow_conf_created ON flow_confirmations(created_ms);
  `);
}
const tokenHash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const setFlow = (db, businessId, { flowId, status, nowMs }) =>
  db.prepare("UPDATE businesses SET flow_id = ?, flow_status = ?, flow_updated_ms = ? WHERE id = ?").run(flowId, status, nowMs, businessId);
const setWaba = (db, businessId, wabaId) => db.prepare("UPDATE businesses SET waba_id = ? WHERE id = ?").run(wabaId || null, businessId);

// ---- Anahtarlar
// Yoksa 2048-bit RSA çifti ve flow_token gizli anahtarı üretir. Dönüş: { privateKey, publicPem, tokenSecret }
function loadKeys(dir, { log = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const privPath = path.join(dir, "flows_private.pem");
  const pubPath = path.join(dir, "flows_public.pem");
  const secretPath = path.join(dir, "flows_token.key");
  if (!fs.existsSync(privPath)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    fs.writeFileSync(privPath, privateKey, { mode: 0o600, flag: "wx" });
    fs.writeFileSync(pubPath, publicKey, { mode: 0o644 });
    log("WhatsApp formu için anahtar çifti oluşturuldu");
  }
  try { fs.chmodSync(privPath, 0o600); } catch { /* izin değiştirilemezse okumaya devam */ }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  let publicPem;
  if (fs.existsSync(pubPath)) publicPem = fs.readFileSync(pubPath, "utf8");
  else {
    publicPem = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" });
    fs.writeFileSync(pubPath, publicPem, { mode: 0o644 });
  }
  if (!fs.existsSync(secretPath)) fs.writeFileSync(secretPath, crypto.randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  try { fs.chmodSync(secretPath, 0o600); } catch { /* yok say */ }
  const tokenSecret = fs.readFileSync(secretPath, "utf8").trim();
  return { privateKey, publicPem, tokenSecret };
}

// ---- Şifreleme (Meta Flows uç noktası)
function decryptRequest(body, privateKey) {
  const { encrypted_aes_key: k, encrypted_flow_data: d, initial_vector: v } = body || {};
  if (typeof k !== "string" || typeof d !== "string" || typeof v !== "string") throw new Error("eksik alan");
  const aesKey = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(k, "base64"));
  if (aesKey.length !== 16) throw new Error("anahtar uzunluğu");
  const iv = Buffer.from(v, "base64");
  const data = Buffer.from(d, "base64");
  if (iv.length !== 16 || data.length < 17) throw new Error("veri uzunluğu");
  const decipher = crypto.createDecipheriv("aes-128-gcm", aesKey, iv);
  decipher.setAuthTag(data.subarray(-16));
  const json = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString("utf8");
  return { payload: JSON.parse(json), aesKey, iv };
}

// Cevap: aynı AES anahtarı, bitleri ters çevrilmiş IV; şifreli metin + etiket, base64
function encryptResponse(obj, aesKey, iv) {
  const flipped = Buffer.from(iv.map((b) => ~b & 0xff));
  const cipher = crypto.createCipheriv("aes-128-gcm", aesKey, flipped);
  return Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

// Testler ve kendi denememiz için: Meta'nın yaptığı gibi istek şifreler
function encryptRequest(payload, publicKey) {
  const aesKey = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-128-gcm", aesKey, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final(), cipher.getAuthTag()]);
  const encKey = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, aesKey);
  return { body: { encrypted_flow_data: enc.toString("base64"), encrypted_aes_key: encKey.toString("base64"), initial_vector: iv.toString("base64") }, aesKey, iv };
}
function decryptResponse(b64, aesKey, iv) {
  const data = Buffer.from(b64, "base64");
  const flipped = Buffer.from(iv.map((b) => ~b & 0xff));
  const d = crypto.createDecipheriv("aes-128-gcm", aesKey, flipped);
  d.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).toString("utf8"));
}

// ---- Flow JSON
const STAFF_LABELS = { kuafor: "Kuaför", berber: "Berber", halisaha: "Saha", dis: "Doktor", veteriner: "Veteriner hekim", pilates: "Eğitmen", guzellik: "Uzman" };
const str = (ex) => ({ type: "string", __example__: ex });
const bool = (ex) => ({ type: "boolean", __example__: ex });
const optArray = (ex) => ({
  type: "array",
  items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, description: { type: "string" }, enabled: { type: "boolean" } } },
  __example__: ex,
});
const strArray = (ex) => ({ type: "array", items: { type: "string" }, __example__: ex });
const exchange = (islem, withTime = false) => ({
  name: "data_exchange",
  payload: {
    islem,
    hizmet: "${form.hizmet}",
    hizmet_kutucuk: "${form.hizmet_kutucuk}",
    personel: "${form.personel}",
    tarih: "${form.tarih}",
    ad: "${form.ad}",
    ...(withTime ? { saat: "${form.saat}", saat_kutucuk: "${form.saat_kutucuk}" } : {}),
  },
});

function buildFlowJson(business = {}) {
  const staffLabel = STAFF_LABELS[business.sector] || "Personel";
  return {
    version: FLOW_JSON_VERSION,
    data_api_version: DATA_API_VERSION,
    routing_model: { RANDEVU: ["OZET"], OZET: [] },
    screens: [
      {
        id: "RANDEVU",
        title: "Randevu",
        data: {
          hizmetler: optArray([{ id: "1", title: "Saç kesimi", description: "30 dk" }]),
          hizmet_kutucuklari: optArray([{ id: "1", title: "Saç kesimi · 30 dk" }, { id: "2", title: "Sakal · 15 dk" }]),
          hizmet_kutucuk_gorunur: bool(true),
          hizmet_liste_gorunur: bool(false),
          secili_hizmet_kutucuk: strArray(["1"]),
          personeller: optArray([{ id: "any", title: "Farketmez" }]),
          personel_gorunur: bool(false),
          min_tarih: str("2026-12-21"),
          max_tarih: str("2027-01-04"),
          kapali_tarihler: { type: "array", items: { type: "string" }, __example__: [] },
          saatler: optArray([{ id: "10:00", title: "10:00" }]),
          saat_kutucuklari: optArray([{ id: "10:00", title: "⚡ 10:00 (en yakın)" }, { id: "10:30", title: "10:30" }]),
          saat_kutucuk_gorunur: bool(true),
          saat_liste_gorunur: bool(false),
          secili_saat_kutucuk: strArray([]),
          saat_yok: bool(false),
          saat_yok_metni: str("-"),
          uyari: str("-"),
          uyari_gorunur: bool(false),
          secili_hizmet: str("1"),
          secili_personel: str("any"),
          secili_tarih: str("2026-12-21"),
          secili_saat: str("10:00"),
          ad: str("Ali Veli"),
        },
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextBody", text: "${data.uyari}", visible: "${data.uyari_gorunur}", "font-weight": "bold" },
            // Az hizmet: tek seçimli kutucuk; çok hizmet: açılır liste (hangisinin görüneceğini sunucu belirler)
            {
              type: "ChipsSelector",
              name: "hizmet_kutucuk",
              label: "Hizmet",
              "data-source": "${data.hizmet_kutucuklari}",
              "max-selected-items": 1,
              required: "${data.hizmet_kutucuk_gorunur}",
              visible: "${data.hizmet_kutucuk_gorunur}",
              "init-value": "${data.secili_hizmet_kutucuk}",
              "on-select-action": exchange("hizmet"),
            },
            {
              type: "Dropdown",
              name: "hizmet",
              label: "Hizmet",
              "data-source": "${data.hizmetler}",
              required: "${data.hizmet_liste_gorunur}",
              visible: "${data.hizmet_liste_gorunur}",
              "init-value": "${data.secili_hizmet}",
              "on-select-action": exchange("hizmet"),
            },
            {
              type: "Dropdown",
              name: "personel",
              label: staffLabel,
              "data-source": "${data.personeller}",
              required: "${data.personel_gorunur}",
              visible: "${data.personel_gorunur}",
              "init-value": "${data.secili_personel}",
              "on-select-action": exchange("personel"),
            },
            {
              type: "CalendarPicker",
              name: "tarih",
              label: "Tarih",
              mode: "single",
              "min-date": "${data.min_tarih}",
              "max-date": "${data.max_tarih}",
              "unavailable-dates": "${data.kapali_tarihler}",
              required: true,
              "init-value": "${data.secili_tarih}",
              "on-select-action": exchange("tarih"),
            },
            // Boş saatler: 2–20 saat tek seçimli kutucuk (ilki en yakın saat), aksi halde açılır liste
            {
              type: "ChipsSelector",
              name: "saat_kutucuk",
              label: "Saat",
              "data-source": "${data.saat_kutucuklari}",
              "max-selected-items": 1,
              required: "${data.saat_kutucuk_gorunur}",
              visible: "${data.saat_kutucuk_gorunur}",
              "init-value": "${data.secili_saat_kutucuk}",
            },
            {
              type: "Dropdown",
              name: "saat",
              label: "Saat",
              "data-source": "${data.saatler}",
              required: "${data.saat_liste_gorunur}",
              visible: "${data.saat_liste_gorunur}",
              "init-value": "${data.secili_saat}",
            },
            { type: "TextBody", text: "${data.saat_yok_metni}", visible: "${data.saat_yok}" },
            { type: "TextInput", name: "ad", label: "Ad Soyad", "input-type": "text", required: true, "init-value": "${data.ad}" },
            { type: "Footer", label: "Devam", "on-click-action": exchange("devam", true) },
          ],
        },
      },
      {
        id: "OZET",
        title: "Özet",
        terminal: true,
        refresh_on_back: true,
        data: {
          ozet: str("📋 Saç kesimi\n📅 21 Aralık Pazartesi\n🕐 10:00"),
          hata: str("-"),
          hata_gorunur: bool(false),
          onay_aktif: bool(true),
          hizmet: str("1"),
          personel: str("any"),
          tarih: str("2026-12-21"),
          saat: str("10:00"),
          ad: str("Ali Veli"),
        },
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextSubheading", text: "Randevu bilgileriniz" },
            { type: "TextBody", text: "${data.ozet}" },
            { type: "TextBody", text: "${data.hata}", visible: "${data.hata_gorunur}", "font-weight": "bold" },
            {
              type: "Footer",
              label: "Randevuyu onayla",
              enabled: "${data.onay_aktif}",
              "on-click-action": {
                name: "data_exchange",
                payload: { islem: "onayla", hizmet: "${data.hizmet}", personel: "${data.personel}", tarih: "${data.tarih}", saat: "${data.saat}", ad: "${data.ad}" },
              },
            },
          ],
        },
      },
    ],
  };
}

// ---- Form verisi
const pad = (n) => String(n).padStart(2, "0");
const isoOf = (dayStart) => {
  const p = localParts(dayStart + 12 * 3600 * 1000);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
function dayFromIso(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const ms = localToMs(+m[1], +m[2], +m[3], "12:00");
  return isoOf(startOfLocalDay(ms)) === s ? startOfLocalDay(ms) : null;
}
const cleanName = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

// Seçimleri doğrular, uygun seçenekleri hesaplar
function resolve(ctx, sel = {}) {
  const { db, business, nowMs } = ctx;
  // Bölge seçmeli hizmet (güzellik merkezi) formda yok: bölgeler sohbette seçilir
  const services = db_.getServices(db, business.id).filter((s) => !require("./guzellik").isRegionService(business, s));
  const service = services.find((s) => String(s.id) === String(sel.hizmet || "")) || (services.length === 1 ? services[0] : null);
  const active = staffMod.listStaff(db, business.id, { activeOnly: true });
  const ask = active.length >= 2 && staffMod.getSettings(db, business.id).askCustomer;
  const pool = service ? staffMod.capableStaff(db, business.id, service.id) : active;
  const chosen = ask && sel.personel && sel.personel !== "any" ? pool.find((s) => String(s.id) === String(sel.personel)) : null;
  const staffId = chosen ? chosen.id : null;
  const today = startOfLocalDay(nowMs);
  const nDays = Math.min(Math.max(0, business.booking_days), MAX_DAYS);
  const days = [];
  for (let i = 0; i <= nDays; i++) days.push(startOfLocalDay(today + i * DAY_MS + 12 * 3600 * 1000));
  const freeOn = (day) => (service ? freeSlotsForDay(db, business, service, day, nowMs, staffId) : []);
  // Hizmet seçilmeden: işletmenin (ya da personelin) çalıştığı günler açık
  const worksOn = (day) => {
    const wd = String(localParts(day + 12 * 3600 * 1000).weekday);
    if (active.length) return active.some((s) => staffMod.staffRangesForDay(s, business, day).length);
    return (business.hours[wd] || []).length > 0;
  };
  const open = days.filter((d) => (service ? freeOn(d).length > 0 : worksOn(d)));
  let day = dayFromIso(sel.tarih);
  if (day == null || !open.includes(day)) day = open[0] ?? null;
  const slots = service && day != null ? freeOn(day) : [];
  const times = slots.map((ms) => fmtTime(ms));
  return { services, service, ask, pool, chosen, staffId, days, open, day, slots, times, name: cleanName(sel.ad) };
}

function customerName(ctx) {
  const r = ctx.db.prepare("SELECT name FROM customers WHERE business_id = ? AND customer_key = ?").get(ctx.business.id, ctx.customerKey);
  return (r && r.name) || "";
}

function overLimit(ctx) {
  const n = db_.getUpcomingForCustomer(ctx.db, ctx.business.id, ctx.customerKey, ctx.nowMs).length;
  return n >= ctx.business.max_active_per_customer ? n : 0;
}

function formScreen(ctx, sel = {}, { warn = "" } = {}) {
  const r = resolve(ctx, sel);
  const limit = overLimit(ctx);
  if (limit && !warn) warn = `Şu an ${limit} aktif randevunuz var, daha fazla alınamıyor. Birini iptal etmek için sohbete "3" yazabilirsiniz.`;
  const personeller = [{ id: "any", title: "Farketmez" }, ...r.pool.map((s) => ({ id: String(s.id), title: clip(s.name, 30), ...(s.description ? { description: clip(s.description, 60) } : {}) }))];
  let saatler;
  let saatYok = false;
  if (!r.service) saatler = [{ id: "yok", title: "Önce hizmet seçin", enabled: false }];
  else if (!r.times.length) {
    saatler = [{ id: "yok", title: "Boş saat yok", enabled: false }];
    saatYok = true;
  } else saatler = r.times.map((t, i) => ({ id: t, title: i === 0 ? nearestLabel(t) : t }));
  // Kutucuk yalnızca Meta sınırları içinde (2–20 seçenek); dışında eski açılır liste
  const saatKutucuk = r.times.length >= CHIPS_MIN && r.times.length <= CHIPS_MAX;
  const hizmetKutucuk = r.services.length >= CHIPS_MIN && r.services.length <= SERVICE_CHIPS_MAX;
  const seciliSaat = r.times.includes(sel.saat) ? sel.saat : "";
  const today = r.days[0];
  const kapali = r.days.filter((d) => !r.open.includes(d)).map(isoOf);
  return {
    screen: "RANDEVU",
    data: {
      hizmetler: r.services.map((s) => ({ id: String(s.id), title: clip(s.name, 30), description: `${s.duration_min} dk${s.price_text ? " · " + s.price_text : ""}` })),
      hizmet_kutucuklari: hizmetKutucuk ? r.services.map((s) => ({ id: String(s.id), title: `${clip(s.name, 30)} · ${s.duration_min} dk` })) : CHIP_PLACEHOLDER,
      hizmet_kutucuk_gorunur: hizmetKutucuk,
      hizmet_liste_gorunur: !hizmetKutucuk,
      secili_hizmet_kutucuk: hizmetKutucuk && r.service ? [String(r.service.id)] : [],
      saat_kutucuklari: saatKutucuk ? r.times.map((t, i) => ({ id: t, title: i === 0 ? nearestLabel(t) : t })) : CHIP_PLACEHOLDER,
      saat_kutucuk_gorunur: saatKutucuk,
      saat_liste_gorunur: !saatKutucuk,
      secili_saat_kutucuk: saatKutucuk && seciliSaat ? [seciliSaat] : [],
      personeller,
      personel_gorunur: r.ask,
      min_tarih: isoOf(today),
      max_tarih: isoOf(r.days[r.days.length - 1]),
      kapali_tarihler: kapali,
      saatler,
      saat_yok: saatYok,
      saat_yok_metni: saatYok ? "Bu gün boş saat yok, başka gün seçin." : "-",
      uyari: warn || "-",
      uyari_gorunur: !!warn,
      secili_hizmet: r.service ? String(r.service.id) : "",
      secili_personel: r.chosen ? String(r.chosen.id) : "any",
      secili_tarih: r.day != null ? isoOf(r.day) : "",
      secili_saat: seciliSaat,
      ad: r.name || customerName(ctx),
    },
  };
}

// Seçilen saat hâlâ boş mu; değilse null
function pickedSlot(r, saat) {
  const i = r.times.indexOf(String(saat || ""));
  return i >= 0 ? r.slots[i] : null;
}

function summaryScreen(ctx, r, startMs, { error = "" } = {}) {
  const who = r.chosen ? r.chosen.name : null;
  const ozet = `📋 ${r.service.name}\n📅 ${fmtDate(startMs)}\n🕐 ${fmtTime(startMs)}${who ? `\n👤 ${who}` : ""}\n🙂 ${r.name}`;
  return {
    screen: "OZET",
    data: {
      ozet,
      hata: error || "-",
      hata_gorunur: !!error,
      onay_aktif: !error,
      hizmet: String(r.service.id),
      personel: r.chosen ? String(r.chosen.id) : "any",
      tarih: isoOf(r.day),
      saat: fmtTime(startMs),
      ad: r.name,
    },
  };
}

// Onay mesajının gideceği yer: bilinen telefon, yoksa müşteri anahtarı (kullanıcı kimliği)
const sendTarget = (ctx) => db_.getCustomerPhone(ctx.db, ctx.business.id, ctx.customerKey) || ctx.customerKey;

function confirm(ctx, sel) {
  const r = resolve(ctx, sel);
  if (!r.service || r.day == null || !r.name) return formScreen(ctx, sel, { warn: "Lütfen tüm alanları doldurun." });
  // Aynı formdan aynı onay isteği tekrar gelirse (Meta yeniden denemesi, çift dokunma) ikinci randevu açılmaz:
  // ilk isteğin randevusu hâlâ duruyorsa başarı olarak döner.
  const doneKey = `${r.service.id}|${sel.personel}|${sel.tarih}|${sel.saat}`;
  const prev = ctx.confirmed && ctx.confirmed(doneKey);
  if (prev && ctx.db.prepare("SELECT 1 FROM appointments WHERE id = ? AND business_id = ? AND status = 'confirmed'").get(prev, ctx.business.id)) {
    return { screen: "SUCCESS", data: { extension_message_response: { params: { flow_token: ctx.flowToken, randevu: String(prev) } } } };
  }
  if (overLimit(ctx)) return formScreen(ctx, sel);
  const startMs = pickedSlot(r, sel.saat);
  const fail = "Üzgünüm, bu saat az önce doldu. Sol üstteki geri okuyla dönüp başka bir saat seçin.";
  if (startMs == null) {
    const s = slotOf(sel);
    if (s == null) return formScreen(ctx, sel, { warn: "Seçtiğiniz saat artık boş değil, lütfen başka bir saat seçin." });
    return summaryScreen(ctx, { ...r, day: startOfLocalDay(s) }, s, { error: fail });
  }
  const { db, business, nowMs } = ctx;
  // Sohbetteki akışla aynı giriş noktası: kurallar onay anında yeniden kontrol edilir, doluluk aynı işlemde
  const b = booking.tryBook(db, { business, service: r.service, startMs, nowMs, phone: ctx.customerKey, name: r.name, staffId: r.staffId });
  if (b.error) return summaryScreen(ctx, r, startMs, { error: fail });
  const id = b.id;
  if (ctx.markConfirmed) ctx.markConfirmed(doneKey, id);
  notify.emit(db, { type: "booked", businessId: business.id, appointmentId: id, source: "bot", nowMs });
  db_.saveSession(db, business.id, ctx.customerKey, "menu", {}, nowMs); // sohbet akışı baştan başlar
  const row = db.prepare("SELECT a.staff_id, s.name AS staff_name FROM appointments a LEFT JOIN staff s ON s.id = a.staff_id AND s.business_id = a.business_id WHERE a.id = ?").get(id);
  const text = bookedText({ serviceName: r.service.name, startMs, who: row && row.staff_name, businessName: business.name });
  if (ctx.send) {
    Promise.resolve()
      .then(() => ctx.send(business.phone_number_id, sendTarget(ctx), text))
      .catch((e) => ctx.log("Form onay mesajı gönderilemedi:", e.message));
  }
  ctx.log(`[${business.name}] WhatsApp formundan randevu: #${id}`);
  return { screen: "SUCCESS", data: { extension_message_response: { params: { flow_token: ctx.flowToken, randevu: String(id) } } } };
}

// Seçimden saat (yalnızca özet metni için; geçersizse null)
function slotOf(sel) {
  const day = dayFromIso(sel.tarih);
  if (day == null || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(sel.saat || ""))) return null;
  const p = localParts(day + 12 * 3600 * 1000);
  return localToMs(p.year, p.month, p.day, sel.saat);
}

// Şifresi çözülmüş istek -> cevap nesnesi
function respond(ctx, payload) {
  const action = payload.action;
  const data = payload.data && typeof payload.data === "object" ? payload.data : {};
  if (data.error) {
    ctx.log(`[${ctx.business.name}] WhatsApp formu hata bildirdi:`, String(data.error).slice(0, 80));
    return { data: { acknowledged: true } };
  }
  if (action === "INIT") return formScreen(ctx, {});
  if (action === "BACK") return formScreen(ctx, ctx.lastSel || {});
  if (action !== "data_exchange") return formScreen(ctx, {});
  // Kutucuk değeri dizi gelir (tek seçim); doluysa açılır listeye göre önceliklidir
  const chip = (v) => (Array.isArray(v) && v.length ? String(v[0]) : "");
  const sel = {
    hizmet: (chip(data.hizmet_kutucuk) || String(data.hizmet ?? "")).slice(0, 20),
    personel: String(data.personel ?? "").slice(0, 20),
    tarih: String(data.tarih ?? "").slice(0, 10),
    saat: (chip(data.saat_kutucuk) || String(data.saat ?? "")).slice(0, 5),
    ad: cleanName(data.ad),
  };
  ctx.remember(sel);
  if (data.islem === "onayla") return confirm(ctx, sel);
  if (data.islem === "devam") {
    const r = resolve(ctx, sel);
    if (!r.service || r.day == null) return formScreen(ctx, sel, { warn: "Lütfen hizmet ve tarih seçin." });
    if (!r.name) {
      const f = formScreen(ctx, sel);
      return { ...f, data: { ...f.data, error_message: "Lütfen adınızı ve soyadınızı yazın." } };
    }
    if (overLimit(ctx)) return formScreen(ctx, sel);
    const startMs = pickedSlot(r, sel.saat);
    if (startMs == null) return formScreen(ctx, sel, { warn: "Seçtiğiniz saat artık boş değil, lütfen başka bir saat seçin." });
    return summaryScreen(ctx, r, startMs);
  }
  return formScreen(ctx, sel); // hizmet / personel / tarih değişti: güncel boş saatler
}

// ---- Uç nokta
// opts: { db, privateKey, appSecret, send(pnid, to, text), log, now, isBlocked }
function createEndpoint(opts) {
  const log = opts.log || (() => {});
  const now = opts.now || Date.now;
  // BACK isteğinde veri gelmez: son seçimler bellekte tutulur (token başına, 1 saat)
  const lastSel = new Map();
  const remember = (token, sel) => {
    if (lastSel.size > 5000) lastSel.delete(lastSel.keys().next().value);
    lastSel.set(token, { sel, t: now() });
  };
  // Onaylanan randevular (token + seçim başına, 24 saat, veritabanında): tekrar gelen onay isteği yeni randevu açmasın
  migrateConfirmations(opts.db);
  const markConfirmed = (token, k, id, businessId) => {
    const t = now();
    opts.db.prepare("DELETE FROM flow_confirmations WHERE created_ms < ?").run(t - CONFIRM_TTL_MS);
    opts.db
      .prepare(
        `INSERT INTO flow_confirmations (token_hash, sel_key, business_id, appointment_id, created_ms) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (token_hash, sel_key) DO UPDATE SET appointment_id = excluded.appointment_id, business_id = excluded.business_id, created_ms = excluded.created_ms`
      )
      .run(tokenHash(token), k, businessId, id, t);
  };
  const confirmedId = (token, k) => {
    const v = opts.db.prepare("SELECT appointment_id, created_ms FROM flow_confirmations WHERE token_hash = ? AND sel_key = ?").get(tokenHash(token), k);
    return v && now() - v.created_ms < CONFIRM_TTL_MS ? v.appointment_id : null;
  };
  const recall = (token) => {
    const v = lastSel.get(token);
    return v && now() - v.t < 3600 * 1000 ? v.sel : null;
  };

  // rawBody: Buffer, signature: X-Hub-Signature-256. Dönüş: { status, body, type }
  function handleRaw(rawBody, signature) {
    const text = (status, body) => ({ status, body, type: "text/plain; charset=utf-8" });
    try {
      if (!validSignature(rawBody, signature, opts.appSecret)) {
        log("Form uç noktası: imza geçersiz");
        return text(432, "Invalid signature");
      }
      let body;
      try { body = JSON.parse(rawBody.toString("utf8")); } catch { return text(400, "Bad request"); }
      let dec;
      try {
        dec = decryptRequest(body, opts.privateKey);
      } catch {
        log("Form uç noktası: şifre çözülemedi");
        return text(421, "Decryption failed");
      }
      const { payload, aesKey, iv } = dec;
      const out = (obj) => text(200, encryptResponse(obj, aesKey, iv));
      if (payload.action === "ping") return out({ data: { status: "active" } });
      const tok = flowtoken.verifyToken(payload.flow_token, now());
      if (!tok) {
        log("Form uç noktası: geçersiz flow_token");
        return text(427, "Invalid flow token");
      }
      const business = require("./panel/db").getBusiness(opts.db, tok.businessId);
      if (!business || !business.active) return text(427, "Invalid flow token");
      const ctx = {
        db: opts.db,
        business,
        nowMs: now(),
        customerKey: tok.customerKey,
        flowToken: payload.flow_token,
        send: opts.send,
        log,
        lastSel: recall(payload.flow_token),
        remember: (sel) => remember(payload.flow_token, sel),
        confirmed: (k) => confirmedId(payload.flow_token, k),
        markConfirmed: (k, id) => markConfirmed(payload.flow_token, k, id, business.id),
      };
      // Askıdaki / denemesi biten işletme: form açılır ama randevu alınmaz
      if (opts.isBlocked && opts.isBlocked(business, ctx.nowMs)) {
        if (payload.data && payload.data.error) return out({ data: { acknowledged: true } });
        const f = formScreen(ctx, {}, { warn: "Şu anda online randevu alınamıyor, lütfen işletmeyi arayın." });
        return out(payload.action === "data_exchange" ? { ...f, data: { ...f.data, error_message: "Şu anda online randevu alınamıyor." } } : f);
      }
      try {
        return out(respond(ctx, payload));
      } catch (e) {
        log("Form uç noktası hatası:", e.message);
        return out({ screen: "RANDEVU", data: { ...formScreen(ctx, {}).data, error_message: "Bir sorun oluştu, lütfen tekrar deneyin." } });
      }
    } catch (e) {
      log("Form uç noktası hatası:", e.message);
      return text(500, "Error");
    }
  }

  function handle(req, res) {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      res.writeHead(r.status, { "Content-Type": r.type });
      res.end(r.body);
    };
    const timer = setTimeout(() => finish({ status: 503, body: "Timeout", type: "text/plain; charset=utf-8" }), 9000);
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        clearTimeout(timer);
        finish({ status: 413, body: "Too large", type: "text/plain; charset=utf-8" });
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      clearTimeout(timer);
      if (!done) finish(handleRaw(Buffer.concat(chunks), req.headers["x-hub-signature-256"]));
    });
    req.on("error", () => {
      clearTimeout(timer);
      finish({ status: 400, body: "Bad request", type: "text/plain; charset=utf-8" });
    });
  }

  return { handle, handleRaw };
}

// ---- Graph API (yalnızca yönetici panelindeki düğmelerden)
// cfg: { token, base (varsayılan https://graph.facebook.com/<sürüm>), fetch }
function graph(cfg) {
  const base = (cfg.base || `https://graph.facebook.com/${GRAPH_VERSION}`).replace(/\/+$/, "");
  const doFetch = cfg.fetch || fetch;
  return async function call(method, pathPart, body) {
    const headers = { Authorization: `Bearer ${cfg.token}` };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body && body.__form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      payload = new URLSearchParams(body.__form).toString();
    } else if (body) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    try {
      const r = await doFetch(`${base}/${pathPart}`, { method, headers, body: payload, signal: AbortSignal.timeout(15000) });
      let j = {};
      try { j = await r.json(); } catch { j = {}; }
      return { ok: r.ok && !j.error, status: r.status, json: j };
    } catch (e) {
      return { ok: false, status: 0, json: { error: { message: e.message } } };
    }
  };
}

const metaError = (res) => (res.json && res.json.error && (res.json.error.error_user_msg || res.json.error.message)) || `HTTP ${res.status}`;
const validationErrors = (j) =>
  (Array.isArray(j && j.validation_errors) ? j.validation_errors : []).slice(0, 20).map((e) => [e.error_type, e.message, e.line_start != null ? `satır ${e.line_start}` : ""].filter(Boolean).join(" · "));

// Public key yükler, Flow'u oluşturur ya da günceller. Dönüş: { ok, flowId, steps: [{ label, ok, detail }], validation: [] }
async function setupFlow({ business, token, publicPem, endpointUri, base, fetch: f }) {
  const call = graph({ token, base, fetch: f });
  const steps = [];
  const validation = [];
  const add = (label, ok, detail = "") => steps.push({ label, ok, detail });
  if (!token) return { ok: false, steps: [{ label: "WhatsApp token'ı", ok: false, detail: "Sunucuda WHATSAPP_TOKEN tanımlı değil." }], validation };
  if (!/^\d{5,30}$/.test(String(business.phone_number_id || ""))) return { ok: false, steps: [{ label: "WhatsApp numarası", ok: false, detail: "İşletmeye bağlı bir WhatsApp numara kimliği yok." }], validation };
  if (!/^\d{5,30}$/.test(String(business.waba_id || ""))) return { ok: false, steps: [{ label: "WABA kimliği", ok: false, detail: "Önce WhatsApp Business hesap kimliğini (WABA ID) kaydedin." }], validation };

  const k = await call("POST", `${business.phone_number_id}/whatsapp_business_encryption`, { __form: { business_public_key: publicPem } });
  add("Şifreleme anahtarı yüklendi", k.ok, k.ok ? "" : metaError(k));
  if (!k.ok) return { ok: false, steps, validation };

  const flowJson = JSON.stringify(buildFlowJson(business));
  let flowId = business.flow_id && business.flow_status !== "published" ? business.flow_id : null; // yayınlanmış Flow değiştirilemez: yenisi oluşturulur
  if (!flowId) {
    const c = await call("POST", `${business.waba_id}/flows`, {
      name: `Dijital Sekreterim randevu ${business.id}${business.flow_id ? " " + Date.now().toString(36) : ""}`,
      categories: ["APPOINTMENT_BOOKING"],
      flow_json: flowJson,
      endpoint_uri: endpointUri,
    });
    validation.push(...validationErrors(c.json));
    add("Form oluşturuldu", c.ok && !!c.json.id, c.ok ? (c.json.id ? `Form kimliği: ${c.json.id}` : "Meta form kimliği döndürmedi.") : metaError(c));
    if (!c.ok || !c.json.id) return { ok: false, steps, validation };
    flowId = String(c.json.id);
  } else {
    const m = await call("POST", flowId, { endpoint_uri: endpointUri });
    add("Uç nokta bağlandı", m.ok, m.ok ? "" : metaError(m));
    if (!m.ok) return { ok: false, flowId, steps, validation };
    const fd = new FormData();
    fd.append("name", "flow.json");
    fd.append("asset_type", "FLOW_JSON");
    fd.append("file", new Blob([flowJson], { type: "application/json" }), "flow.json");
    const a = await call("POST", `${flowId}/assets`, fd);
    validation.push(...validationErrors(a.json));
    add("Form içeriği güncellendi", a.ok, a.ok ? "" : metaError(a));
    if (!a.ok) return { ok: false, flowId, steps, validation };
  }
  return { ok: validation.length === 0, flowId, steps, validation };
}

async function publishFlow({ flowId, token, base, fetch: f }) {
  const call = graph({ token, base, fetch: f });
  if (!token) return { ok: false, detail: "Sunucuda WHATSAPP_TOKEN tanımlı değil." };
  const r = await call("POST", `${flowId}/publish`);
  return { ok: r.ok, detail: r.ok ? "" : metaError(r) };
}

module.exports = {
  migrate,
  setFlow,
  setWaba,
  loadKeys,
  decryptRequest,
  encryptResponse,
  encryptRequest,
  decryptResponse,
  buildFlowJson,
  createEndpoint,
  setupFlow,
  publishFlow,
  respond,
  FLOW_JSON_VERSION,
  DATA_API_VERSION,
  CHIPS_MIN,
  CHIPS_MAX,
  SERVICE_CHIPS_MAX,
};
