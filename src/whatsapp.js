// WhatsApp Cloud API: mesaj gönderme ve imza kontrolü
const crypto = require("crypto");

const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function validSignature(rawBody, header, appSecret) {
  if (!appSecret) return true; // anahtar girilmediyse kontrol atlanır (sadece test için)
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const got = header.slice(7);
  if (got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

async function sendText(token, phoneNumberId, to, text) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) log("Mesaj gönderilemedi:", r.status, await r.text());
    return r.ok;
  } catch (e) {
    log("Mesaj gönderilemedi (bağlantı):", e.message);
    return false;
  }
}

// Webhook gövdesinden gelen mesajları düz bir listeye çevirir
function extractMessages(payload) {
  const out = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const phoneNumberId = v.metadata && v.metadata.phone_number_id;
      const names = {};
      for (const c of v.contacts || []) names[c.wa_id] = c.profile && c.profile.name;
      for (const m of v.messages || []) {
        let text = null;
        if (m.type === "text") text = m.text && m.text.body;
        else if (m.type === "interactive") {
          const i = m.interactive || {};
          text = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || null;
        } else if (m.type === "button") text = m.button && m.button.text;
        out.push({ id: m.id, phoneNumberId, from: m.from, name: names[m.from] || null, type: m.type, text });
      }
    }
  }
  return out;
}

module.exports = { log, validSignature, sendText, extractMessages };
