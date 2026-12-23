// Dijital Sekreterim - WhatsApp randevu botu
// Gizli bilgiler koda yazılmaz; Coolify'da "Environment Variables" olarak girilir.
const http = require("http");
const crypto = require("crypto");

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const db_ = require("./src/db");
const { handleMessage } = require("./src/flow");
const { log, validSignature, sendText, sendTemplate, extractMessages, inboundLogLine } = require("./src/whatsapp");
const reminders = require("./src/reminders");
const notify = require("./src/notify");
const backup = require("./src/backup");
const yonetim = require("./src/yonetim");
const { createPanel, isPanelPath, requestUrl } = require("./src/panel/router");
const path = require("path");
const flows = require("./src/flows");
const googleTakvim = require("./src/google-takvim");
const yapayZeka = require("./src/yapay-zeka");
yapayZeka.configure({ log }); // anahtar, istek ve cevap metni kayda yazılmaz
googleTakvim.configure({ log }); // belirteç ve içerik kayda yazılmaz; yalnızca işletme numarası ve durum
const flowtoken = require("./src/flowtoken");

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "";
// Yapıştırırken gelen boşluk, satır sonu ve tırnakları temizle
const WHATSAPP_TOKEN = (process.env.WHATSAPP_TOKEN || "").trim().replace(/^["']|["']$/g, "").trim();
const APP_SECRET = process.env.APP_SECRET || "";
const DEMO_PHONE_NUMBER_ID = process.env.DEMO_PHONE_NUMBER_ID || "";

const db = db_.openDb();
reminders.migrate(db);
notify.migrate(db);
require("./src/bizinfo").migrate(db);
require("./src/review").migrate(db); // Google yorum istekleri
yonetim.migrate(db); // işletme durumu/paketi/deneme süresi (panel rolleri createPanel içinde)
flows.migrate(db); // WhatsApp formu (Flow) alanları
// WhatsApp formu anahtarları: veritabanıyla aynı kalıcı klasörde (/app/data); yoksa üretilir. Anahtar kayda yazılmaz.
let flowKeys = null;
try {
  flowKeys = flows.loadKeys(path.dirname(process.env.DB_PATH || path.join(__dirname, "data", "bot.db")), { log });
  flowtoken.configure(flowKeys.tokenSecret);
} catch (e) {
  log("UYARI: WhatsApp formu anahtarları hazırlanamadı, form kapalı:", e.message);
}
if (DEMO_PHONE_NUMBER_ID) db_.seedDemoBusiness(db, DEMO_PHONE_NUMBER_ID);
// İşletme sahibine WhatsApp bildirimleri (yeni randevu, iptal, günlük özet)
notify.configure({
  log,
  sender: WHATSAPP_TOKEN
    ? {
        // askıdaki / süresi biten / numarası bağlanmamış işletmenin sahibine bildirim gitmez
        text: (pnid, to, body) => (yonetim.ownerNotifyAllowed(db, pnid, Date.now()) ? sendText(WHATSAPP_TOKEN, pnid, to, body) : Promise.resolve(false)),
        template: (pnid, to, name, lang, params) =>
          yonetim.ownerNotifyAllowed(db, pnid, Date.now()) ? sendTemplate(WHATSAPP_TOKEN, pnid, to, name, lang, params) : Promise.resolve(false),
      }
    : null,
});
// İşletme sahibi paneli (/panel). Kullanıcı yoksa kayıtlara tek kullanımlık kurulum bağlantısı yazılır.
// Meta numarası bağlanmamış işletmelere ("bekliyor:..." yer tutucusu) mesaj gönderilmeye çalışılmaz
const sendIfConnected = (pnid, fn) => (yonetim.isMetaNumberId(pnid) ? fn() : Promise.resolve(false));
const panel = createPanel(db, {
  log,
  setupLinkDir: path.dirname(process.env.DB_PATH || path.join(__dirname, "data", "bot.db")), // kurulum bağlantısı kayda değil dosyaya
  dbPath: process.env.DB_PATH || path.join(__dirname, "data", "bot.db"), // işletme silmeden önceki yedek için
  sendText: WHATSAPP_TOKEN ? (pnid, to, body) => sendIfConnected(pnid, () => sendText(WHATSAPP_TOKEN, pnid, to, body)) : null,
  flows: { publicPem: flowKeys && flowKeys.publicPem, graphToken: WHATSAPP_TOKEN },
});
// POST /flows: WhatsApp formunun veri uç noktası (şifreli). Onay mesajı sohbete normal yoldan gider.
const flowEndpoint = flowKeys
  ? flows.createEndpoint({
      db,
      privateKey: flowKeys.privateKey,
      appSecret: APP_SECRET,
      log,
      isBlocked: yonetim.isBlocked,
      send: WHATSAPP_TOKEN ? (pnid, to, body) => sendIfConnected(pnid, () => sendText(WHATSAPP_TOKEN, pnid, to, body)) : null,
    })
  : null;

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

async function processWebhook(payload) {
  for (const m of extractMessages(payload)) {
    const now = Date.now();
    if (!db_.markMessageProcessed(db, m.id, now)) continue; // tekrar gelen mesaj
    const business = yonetim.isMetaNumberId(m.phoneNumberId) && db_.getBusinessByPhoneNumberId(db, m.phoneNumberId); // "bekliyor:..." yer tutucuları asla eşleşmez
    if (!m.from) {
      log("Gönderen bulunamadı, mesaj atlandı. Alanlar:", m.debugShape || "");
      continue;
    }
    if (!business) {
      log("Kayıtlı olmayan numaraya mesaj geldi:", m.phoneNumberId);
      continue;
    }
    db_.upsertCustomer(db, business.id, { key: m.from, phone: m.phone, name: m.name }, now);
    reminders.touchInbound(db, business.id, m.from, now);
    await googleTakvim.refreshBusy(db, business, now); // Google Takvim bağlıysa dolu saatler (2 dk önbellek, hata olursa yok sayılır)
    log(`[${business.name}] Gelen:`, inboundLogLine(m), m.debugShape); // mesaj metni kayda yazılmaz (KVKK)
    // Deneme süresi biten / askıdaki işletmede kibar bir "işletmeyi arayın" cevabı gider
    let replies = yonetim.inboundReplies(db, business, m, now, { aiAllowed: yapayZeka.enabledFor(business) });
    // Yapay zekâ (açıksa): bilgi sorusu modelle cevaplanır; bilgi yoksa, hata ya da sınırda kural tabanlı cevap
    if (replies.length === 1 && replies[0] && replies[0].ai === true) {
      replies = await yapayZeka.resolve(db, business, m, now, () => yonetim.inboundReplies(db, business, m, now, { aiAllowed: false }));
    }
    for (const r of replies) await sendText(WHATSAPP_TOKEN, m.phoneNumberId, m.sendTo || m.from, r);
  }
}

const server = http.createServer((req, res) => {
  const url = requestUrl(req.url);
  if (!url) return send(res, 400, "Bad request"); // geçersiz adres süreci düşürmesin
  // PayTR Bildirim URL: oturumsuz, özet doğrulamalı (PAYTR_* girilmediyse 404)
  if (url.pathname === "/odeme/paytr/bildirim") return panel.paytrCallback(req, res);
  if (isPanelPath(url.pathname)) {
    return panel.handle(req, res).catch((e) => {
      log("Panel hatası:", e.stack || e.message);
      if (!res.headersSent) send(res, 500, "Hata");
    });
  }

  if (url.pathname === "/" || url.pathname === "/health") {
    return send(res, 200, "Dijital Sekreterim bot çalışıyor ✅");
  }

  // "Takvimime ekle": /ics/<rastgele anahtar>.ics (kişisel veri yok)
  let m;
  if (req.method === "GET" && (m = /^\/ics\/([0-9a-f]{32})\.ics$/.exec(url.pathname))) {
    const ics = require("./src/bekleme").icsFor(db, m[1], Date.now());
    if (!ics) return send(res, 404, "Bulunamadı");
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="randevu.ics"', "Cache-Control": "no-store" });
    return res.end(ics);
  }
  // İşletmenin randevu bağlantısı: /r/<kısa ad> -> wa.me
  if (req.method === "GET" && (m = /^\/r\/([a-z0-9-]{3,40})$/.exec(url.pathname))) {
    const r = require("./src/bekleme").redirectFor(db, m[1]);
    if (!r) return send(res, 404, "Bulunamadı");
    if (!r.url) return send(res, 200, "Bu işletmenin WhatsApp randevu hattı yakında açılacak.");
    res.writeHead(302, { Location: r.url, "Cache-Control": "no-store" });
    return res.end();
  }

  if (url.pathname === "/flows" && req.method === "POST") {
    if (!flowEndpoint) return send(res, 503, "Form kapalı");
    return flowEndpoint.handle(req, res);
  }

  if (url.pathname === "/webhook" && req.method === "GET") {
    const ok =
      url.searchParams.get("hub.mode") === "subscribe" &&
      VERIFY_TOKEN &&
      safeEqual(url.searchParams.get("hub.verify_token") || "", VERIFY_TOKEN);
    log(ok ? "Webhook doğrulandı" : "Webhook doğrulama reddedildi");
    return ok ? send(res, 200, url.searchParams.get("hub.challenge") || "") : send(res, 403, "Forbidden");
  }

  if (url.pathname === "/webhook" && req.method === "POST") {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1024 * 1024) req.destroy(); // 1 MB üstü istekleri reddet
      else chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!validSignature(raw, req.headers["x-hub-signature-256"], APP_SECRET)) {
        log("İmza geçersiz, istek reddedildi");
        return send(res, 401, "Invalid signature");
      }
      send(res, 200, "OK"); // Meta'ya hemen cevap ver
      let payload;
      try { payload = JSON.parse(raw.toString("utf8")); } catch { return log("JSON okunamadı"); }
      processWebhook(payload).catch((e) => log("Hata:", e.stack || e.message));
    });
    return;
  }

  send(res, 404, "Not found");
});

// Açılışta token'ı Meta'ya sorarak kontrol et; token'ın kendisi kayda yazılmaz
async function checkToken() {
  if (!WHATSAPP_TOKEN) return log("UYARI: WHATSAPP_TOKEN girilmemiş");
  const hint = `uzunluk ${WHATSAPP_TOKEN.length}, başı ${WHATSAPP_TOKEN.slice(0, 4)}…`;
  try {
    const r = await fetch(`https://graph.facebook.com/v25.0/debug_token?input_token=${encodeURIComponent(WHATSAPP_TOKEN)}&access_token=${encodeURIComponent(WHATSAPP_TOKEN)}`, {
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json();
    const d = j.data || {};
    if (d.is_valid) {
      const exp = d.expires_at ? new Date(d.expires_at * 1000).toISOString() : "süresiz";
      log(`Token geçerli (${hint}), uygulama ${d.app_id}, bitiş ${exp}`);
    } else {
      log(`UYARI: Token geçersiz (${hint}):`, (d.error && d.error.message) || (j.error && j.error.message) || "bilinmiyor");
    }
  } catch (e) {
    log(`Token kontrol edilemedi (${hint}):`, e.message);
  }
}

// Hatırlatmalar: her dakika kontrol et (bir tur bitmeden yenisi başlamaz)
let reminderBusy = false;
async function reminderTick() {
  if (reminderBusy || !WHATSAPP_TOKEN) return;
  reminderBusy = true;
  try {
    const reminderSender = {
        // askıdaki / süresi biten işletmenin müşterilerine hatırlatma gitmez
        text: (pnid, to, body) =>
          yonetim.ownerNotifyAllowed(db, pnid, Date.now()) ? sendIfConnected(pnid, () => sendText(WHATSAPP_TOKEN, pnid, to, body)) : Promise.resolve(false),
        template: (pnid, to, name, lang, params, buttons) =>
          yonetim.ownerNotifyAllowed(db, pnid, Date.now())
            ? sendIfConnected(pnid, () => sendTemplate(WHATSAPP_TOKEN, pnid, to, name, lang, params, buttons))
            : Promise.resolve(false),
    };
    await reminders.runReminders(
      db,
      Date.now(),
      reminderSender,
      { log }
    );
    await require("./src/review").runReviewRequests(db, Date.now(), reminderSender, { log });
    // Tekrar gelme hatırlatması: yalnızca REBOOK_TEMPLATE girildiyse (şablon); yoksa liste panelde kalır
    await require("./src/bekleme").runRebook(db, Date.now(), reminderSender, { log });
    // Google Takvim: eşitleme kuyruğu ve bağlı işletmelerin dolu saatleri (2 dk önbellek)
    await googleTakvim.processQueue(db, Date.now());
    for (const b of db.prepare("SELECT b.* FROM businesses b JOIN google_links g ON g.business_id = b.id WHERE b.active = 1 AND g.enc_refresh IS NOT NULL").all()) {
      await googleTakvim.refreshBusy(db, b, Date.now());
    }
    // Güzellik merkezi: randevu sonrası bilgi (yalnızca pencere içinde) ve seansı gelen paket hatırlatması
    const guzellik = require("./src/guzellik");
    await guzellik.runAfterCare(db, Date.now(), reminderSender, { log });
    await guzellik.runPackageDue(db, Date.now(), reminderSender, { log, buttonsReply: require("./src/interactive").buttonsReply });
  } catch (e) {
    log("Hatırlatma hatası:", e.stack || e.message);
  } finally {
    reminderBusy = false;
  }
}

server.listen(PORT, () => {
  log(`Bot ${PORT} portunda çalışıyor`);
  checkToken();
  setInterval(reminderTick, 60 * 1000);
  notify.startDailySummary(db); // her sabah 08:00 sahibe günün randevuları
  backup.start(db, { log }); // her gece 03:30 veritabanı yedeği (en yeni 14)
});
