// Dijital Sekreterim - WhatsApp randevu botu
// Gizli bilgiler koda yazılmaz; Coolify'da "Environment Variables" olarak girilir.
const http = require("http");
const db_ = require("./src/db");
const { handleMessage } = require("./src/flow");
const { log, validSignature, sendText, extractMessages } = require("./src/whatsapp");

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const APP_SECRET = process.env.APP_SECRET || "";
const DEMO_PHONE_NUMBER_ID = process.env.DEMO_PHONE_NUMBER_ID || "";

const db = db_.openDb();
if (DEMO_PHONE_NUMBER_ID) db_.seedDemoBusiness(db, DEMO_PHONE_NUMBER_ID);

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

async function processWebhook(payload) {
  for (const m of extractMessages(payload)) {
    const now = Date.now();
    if (!db_.markMessageProcessed(db, m.id, now)) continue; // tekrar gelen mesaj
    const business = m.phoneNumberId && db_.getBusinessByPhoneNumberId(db, m.phoneNumberId);
    if (!m.from) {
      log("Gönderen bulunamadı, mesaj atlandı. Alanlar:", m.debugShape || "");
      continue;
    }
    if (!business) {
      log("Kayıtlı olmayan numaraya mesaj geldi:", m.phoneNumberId);
      continue;
    }
    log(`[${business.name}] Gelen:`, m.from, "->", m.text || `[${m.type}]`, m.debugShape);
    const replies = m.text
      ? handleMessage(db, { business, phone: m.from, name: m.name, text: m.text, nowMs: now })
      : ['Şimdilik sadece yazılı mesajları anlayabiliyorum. Başlamak için "menü" yazın.'];
    for (const r of replies) await sendText(WHATSAPP_TOKEN, m.phoneNumberId, m.from, r);
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/" || url.pathname === "/health") {
    return send(res, 200, "Dijital Sekreterim bot çalışıyor ✅");
  }

  if (url.pathname === "/webhook" && req.method === "GET") {
    const ok =
      url.searchParams.get("hub.mode") === "subscribe" &&
      VERIFY_TOKEN &&
      url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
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

server.listen(PORT, () => log(`Bot ${PORT} portunda çalışıyor`));
