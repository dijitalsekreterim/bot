// WhatsApp Cloud API: mesaj gönderme ve imza kontrolü
const crypto = require("crypto");
const { isInteractive, interactiveObject, isFlow, flowObject } = require("./interactive");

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

// Onaylı şablon mesajı (24 saat penceresi dışındaki mesajlar için).
// buttons: şablondaki hızlı cevap düğmelerinin sırayla dönüş değerleri (ör. ["rm:ok:5", ...]); müşteri dokununca
// bu değer "button" mesajının payload alanında geri gelir.
function templatePayload(to, name, lang, params, buttons = []) {
  const components = params.length ? [{ type: "body", parameters: params.map((t) => ({ type: "text", text: String(t) })) }] : [];
  (buttons || []).forEach((payload, i) =>
    components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: String(payload) }] })
  );
  return { messaging_product: "whatsapp", ...target(to), type: "template", template: { name, language: { code: lang }, components } };
}

async function sendTemplate(token, phoneNumberId, to, name, lang, params, buttons = []) {
  return postMessage(token, phoneNumberId, templatePayload(to, name, lang, params, buttons));
}

// Düğmeli mesaj (bağlantı uzun adres yerine "⭐ Yorum yaz" gibi bir düğme olarak görünür).
// reply: { body, button (≤20 karakter), url (https) }
function ctaPayload(to, reply) {
  return {
    messaging_product: "whatsapp",
    ...target(to),
    type: "interactive",
    interactive: {
      type: "cta_url",
      body: { text: String(reply.body).slice(0, 1024) },
      action: { name: "cta_url", parameters: { display_text: String(reply.button).slice(0, 20), url: reply.url } },
    },
  };
}

// Düğmeli cevap nesnesi; metne çevrilince (kayıt, test) gövde + bağlantı olur
function ctaReply(body, button, url) {
  return { body, button, url, toString: () => `${body}\n${url}` };
}

const isCta = (r) => r && typeof r === "object" && typeof r.url === "string" && /^https:\/\//.test(r.url) && r.button;

// Liste / cevap düğmeli mesaj (src/interactive.js buttonsReply, listReply)
function interactivePayload(to, reply) {
  return { messaging_product: "whatsapp", ...target(to), type: "interactive", interactive: interactiveObject(reply) };
}

// WhatsApp Flows mesajı (src/interactive.js flowReply)
function flowPayload(to, reply) {
  return { messaging_product: "whatsapp", ...target(to), type: "interactive", interactive: flowObject(reply) };
}

// text: düz metin, ctaReply, buttonsReply/listReply ya da flowReply nesnesi.
// Flow gönderilemezse yedeği (mevcut düğmeli/listeli akış) gönderilir.
// Düğme/liste gönderilemezse (eski istemci, Meta hatası vb.) toString() ile düz metne düşer.
async function sendText(token, phoneNumberId, to, text) {
  if (isFlow(text)) {
    const ok = await postMessage(token, phoneNumberId, flowPayload(to, text));
    if (ok) return ok;
    log("Flow mesajı gönderilemedi, düğmeli akışa geçiliyor");
    return sendText(token, phoneNumberId, to, text.fallback != null ? text.fallback : String(text));
  }
  if (isInteractive(text)) {
    const ok = await postMessage(token, phoneNumberId, interactivePayload(to, text));
    if (ok) return ok;
    return postMessage(token, phoneNumberId, textPayload(to, String(text)));
  }
  if (isCta(text)) {
    const ok = await postMessage(token, phoneNumberId, ctaPayload(to, text));
    if (ok) return ok;
    return postMessage(token, phoneNumberId, textPayload(to, String(text)));
  }
  return postMessage(token, phoneNumberId, textPayload(to, String(text)));
}

// Meta hata gövdesinden yalnızca kod ve mesaj (KVKK: gövdenin geri kalanı, ayrıntılar ve izleme kimliği kayda yazılmaz).
// Mesajda olası uzun rakam dizileri (telefon) maskelenir.
function metaErrorSummary(status, bodyText) {
  let err = null;
  try { err = JSON.parse(String(bodyText || "")).error || null; } catch { err = null; }
  if (!err || typeof err !== "object") return `HTTP ${status}`;
  const msg = String(err.message || "").replace(/\+?\d[\d\s-]{8,}\d/g, "***").slice(0, 200);
  return `HTTP ${status} · kod ${err.code != null ? err.code : "?"}${msg ? ` · ${msg}` : ""}`;
}

// Gelen mesaj kaydı (KVKK): mesaj metni yazılmaz; yalnızca tür, metin uzunluğu ve maskeli gönderen
function inboundLogLine(m) {
  const { maskPhone } = require("./notify");
  const len = m.text ? Array.from(String(m.text)).length : 0;
  return `tür ${m.type || "?"}, ${len} karakter, gönderen ${maskPhone(m.from)}`;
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
    if (!r.ok) log("Mesaj gönderilemedi:", metaErrorSummary(r.status, await r.text()));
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
        let replyId = null;
        let flowReply = false;
        if (m.type === "text") text = m.text && m.text.body;
        else if (m.type === "interactive" && m.interactive && m.interactive.type === "nfm_reply") {
          flowReply = true; // Flow formu tamamlandı: randevu uç noktada kaydedildi, onay mesajı oradan gitti
        } else if (m.type === "interactive") {
          const i = m.interactive || {};
          const r = i.button_reply || i.list_reply || null;
          text = (r && r.title) || null;
          replyId = (r && r.id) || null; // akış seçimi id ile eşleştirir (başlığa güvenmez)
        } else if (m.type === "button") {
          // Şablondaki hızlı cevap düğmesi: başlık metin, dönüş değeri (payload) seçim kimliği
          text = m.button && m.button.text;
          replyId = (m.button && m.button.payload) || null;
        }
        // Gönderen: Meta bazen telefon (from/wa_id), bazen sadece kullanıcı kimliği (from_user_id/user_id) yollar.
        // Müşteriyi hep aynı anahtarla tanımak için kullanıcı kimliği varsa o, yoksa telefon kullanılır.
        const only = contacts.length === 1 ? contacts[0] : null;
        const phone = m.from || (only && only.wa_id) || null;
        const userId = m.from_user_id || (only && only.user_id) || null;
        const from = userId || phone; // kalıcı müşteri anahtarı
        const sendTo = phone || userId; // cevap: telefon biliniyorsa telefona
        // Sadece alan adları (değerler değil): biçim değişirse kayıtlarda görebilmek için
        const debugShape = `mesaj[${Object.keys(m).join(",")}] kişiler[${contacts.map((c) => Object.keys(c).join("+")).join(";")}]`;
        out.push({ id: m.id, phoneNumberId, from, phone, userId, sendTo, name: nameOf(from) || (only && only.profile && only.profile.name) || null, type: m.type, text, replyId, flowReply, debugShape });
      }
    }
  }
  return out;
}

module.exports = { log, metaErrorSummary, inboundLogLine, validSignature, sendText, sendTemplate, extractMessages, textPayload, templatePayload, ctaPayload, ctaReply, isCta, interactivePayload, flowPayload, postMessage, GRAPH_VERSION };
