// WhatsApp Cloud API: mesaj gönderme ve imza kontrolü
const crypto = require("crypto");

const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function validSignature(rawBody, header, appSecret) {
  // Anahtar yoksa istek reddedilir; sadece yerel denemede ALLOW_UNSIGNED_WEBHOOKS=1 ile atlanabilir
  if (!appSecret) return process.env.ALLOW_UNSIGNED_WEBHOOKS === "1";
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const got = header.slice(7);
  if (got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

// Telefon numarası sadece rakamdır. "TR.1433..." gibi kimlikler kullanıcı adı sisteminin
// kullanıcı kimliğidir (BSUID); Meta'ya "to" yerine "recipient" alanıyla gönderilir.
function isUserId(id) {
  return !/^\d+$/.test(String(id || ""));
}

// Test numarası sadece izinli listedeki telefon numaralarına yazabilir; Meta ise müşteriyi bazen
// sadece kullanıcı kimliğiyle (TR.123...) gönderir. TEST_RECIPIENT_MAP ile kimlik -> telefon eşlenir.
// Örnek: TEST_RECIPIENT_MAP="TR.1433048279895260=905301234567,TR.999=905551112233"
function recipientMap() {
  const out = {};
  for (const pair of (process.env.TEST_RECIPIENT_MAP || "").split(",")) {
    const [id, phone] = pair.split("=").map((x) => (x || "").trim());
    if (id && /^\d+$/.test(phone || "")) out[id] = phone;
  }
  return out;
}

function target(to) {
  const mapped = recipientMap()[to];
  if (mapped) return { to: mapped };
  return isUserId(to) ? { recipient: to } : { to };
}

function textPayload(to, text) {
  const t = target(to);
  return { messaging_product: "whatsapp", ...t, type: "text", text: { body: text } };
}

// Onaylı şablon mesajı (24 saat penceresi dışındaki mesajlar için)
function templatePayload(to, name, lang, params) {
  return {
    messaging_product: "whatsapp",
    ...target(to),
    type: "template",
    template: {
      name,
      language: { code: lang },
      components: params.length ? [{ type: "body", parameters: params.map((t) => ({ type: "text", text: String(t) })) }] : [],
    },
  };
}

async function sendTemplate(token, phoneNumberId, to, name, lang, params) {
  return postMessage(token, phoneNumberId, templatePayload(to, name, lang, params));
}

async function sendText(token, phoneNumberId, to, text) {
  return postMessage(token, phoneNumberId, textPayload(to, text));
}

async function postMessage(token, phoneNumberId, payload) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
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
      const contacts = v.contacts || [];
      const nameOf = (id) => {
        const c = contacts.find((x) => x.wa_id === id || x.user_id === id);
        return (c && c.profile && c.profile.name) || null;
      };
      for (const m of v.messages || []) {
        let text = null;
        if (m.type === "text") text = m.text && m.text.body;
        else if (m.type === "interactive") {
          const i = m.interactive || {};
          text = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || null;
        } else if (m.type === "button") text = m.button && m.button.text;
        // Gönderen: Meta bazen telefon (from/wa_id), bazen sadece kullanıcı kimliği (from_user_id/user_id) yollar.
        // Müşteriyi hep aynı anahtarla tanımak için kullanıcı kimliği varsa o, yoksa telefon kullanılır.
        const only = contacts.length === 1 ? contacts[0] : null;
        const phone = m.from || (only && only.wa_id) || null;
        const userId = m.from_user_id || (only && only.user_id) || null;
        const from = userId || phone; // kalıcı müşteri anahtarı
        const sendTo = phone || userId; // cevap: telefon biliniyorsa telefona
        // Sadece alan adları (değerler değil): biçim değişirse kayıtlarda görebilmek için
        const debugShape = `mesaj[${Object.keys(m).join(",")}] kişiler[${contacts.map((c) => Object.keys(c).join("+")).join(";")}]`;
        out.push({ id: m.id, phoneNumberId, from, phone, userId, sendTo, name: nameOf(from) || (only && only.profile && only.profile.name) || null, type: m.type, text, debugShape });
      }
    }
  }
  return out;
}

module.exports = { log, validSignature, sendText, sendTemplate, extractMessages, textPayload, templatePayload };
