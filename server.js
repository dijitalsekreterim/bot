// Dijital Sekreterim - WhatsApp webhook botu (ilk test sürümü)
// Gizli bilgiler koda yazılmaz; Coolify'da "Environment Variables" olarak girilir.
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "";      // Meta webhook doğrulama kelimesi
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";  // Meta erişim token'ı
const APP_SECRET = process.env.APP_SECRET || "";          // Meta uygulama gizli anahtarı (isteğe bağlı ama önerilir)
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type });
  res.end(body);
}

function validSignature(rawBody, header) {
  if (!APP_SECRET) return true; // anahtar girilmediyse kontrol atlanır (sadece test için)
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", APP_SECRET).update(rawBody).digest("hex");
  const got = header.slice(7);
  if (got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

async function sendText(phoneNumberId, to, text) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  const r = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    }),
  });
  const data = await r.text();
  if (!r.ok) log("Mesaj gönderilemedi:", r.status, data);
  else log("Cevap gönderildi ->", to);
}

function replyFor(text) {
  const t = (text || "").toLocaleLowerCase("tr");
  if (/(merhaba|selam|slm|hey)/.test(t)) {
    return "Merhaba! 👋 Ben Dijital Sekreterim. Randevu almak için \"randevu\" yazabilirsiniz.";
  }
  if (t.includes("randevu")) {
    return "Harika! 📅 Hangi gün ve saat size uygun? (Bu bir test botudur, randevu henüz kaydedilmiyor.)";
  }
  return `Mesajınızı aldım: "${text}"\nBen Dijital Sekreterim test botuyum 🤖`;
}

async function handleWebhook(payload) {
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const phoneNumberId = value.metadata && value.metadata.phone_number_id;
      for (const msg of value.messages || []) {
        const from = msg.from;
        const text = msg.type === "text" ? msg.text.body : `[${msg.type}]`;
        log("Gelen mesaj:", from, "->", text);
        if (phoneNumberId && from) await sendText(phoneNumberId, from, replyFor(text));
      }
    }
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/" || url.pathname === "/health") {
    return send(res, 200, "Dijital Sekreterim bot çalışıyor ✅");
  }

  if (url.pathname === "/webhook" && req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && VERIFY_TOKEN && token === VERIFY_TOKEN) {
      log("Webhook doğrulandı");
      return send(res, 200, challenge || "");
    }
    log("Webhook doğrulama reddedildi");
    return send(res, 403, "Forbidden");
  }

  if (url.pathname === "/webhook" && req.method === "POST") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!validSignature(raw, req.headers["x-hub-signature-256"])) {
        log("İmza geçersiz, istek reddedildi");
        return send(res, 401, "Invalid signature");
      }
      send(res, 200, "OK"); // Meta'ya hemen cevap ver
      let payload;
      try { payload = JSON.parse(raw.toString("utf8")); } catch { return log("JSON okunamadı"); }
      handleWebhook(payload).catch((e) => log("Hata:", e.message));
    });
    return;
  }

  send(res, 404, "Not found");
});

server.listen(PORT, () => log(`Bot ${PORT} portunda çalışıyor`));
