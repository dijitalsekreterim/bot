// WhatsApp etkileşimli mesajlar: düğme (en fazla 3) ve liste (en fazla 10 satır).
// Akış (src/flow.js) bu nesneleri döndürür; src/whatsapp.js etkileşimli mesaj olarak gönderir,
// gönderilemezse toString() ile düz metne düşer. toString() her zaman numaralı düz liste verir
// (testler, kayıtlar ve yedek için); numaralar seçeneklerin sırasıyla aynıdır, böylece müşteri
// dokunmak yerine "2" de yazabilir.

// Cloud API sınırları
const LIMITS = { buttons: 3, buttonTitle: 20, rows: 10, rowTitle: 24, rowDesc: 72, listButton: 20, sectionTitle: 24, body: 1024, id: 200 };

const segmenter = new Intl.Segmenter("tr", { granularity: "grapheme" });

// Metni en fazla `max` karaktere kısaltır. Harf (emoji dahil) ortasından bölmez; UTF-16 uzunluğuna
// göre ölçer, böylece Meta karakteri nasıl sayarsa saysın sınır aşılmaz. Kısaltılırsa sonuna "…" konur.
function clip(text, max, { singleLine = true } = {}) {
  let s = String(text == null ? "" : text);
  s = singleLine ? s.replace(/\s+/g, " ").trim() : s.trim();
  if (s.length <= max) return s;
  let out = "";
  for (const { segment } of segmenter.segment(s)) {
    if (out.length + segment.length > max - 1) break;
    out += segment;
  }
  return out.trimEnd() + "…";
}

const numbered = (items) => items.map((x, i) => `${i + 1}. ${x}`).join("\n");

function fallbackText(body, lines, hint) {
  return [String(body).trim(), numbered(lines), hint].filter(Boolean).join("\n\n");
}

// Aynı id iki kez gelirse ikincisi atılır (Meta benzersiz id ister)
function uniqueById(items) {
  const seen = new Set();
  return items.filter((x) => x && x.id && !seen.has(x.id) && seen.add(x.id));
}

// buttons: [{ id, title, text? }] (text: düz metindeki satır; yoksa başlık)
// opts.hint: sadece düz metinde listenin altına yazılır
function buttonsReply(body, buttons, { hint = "" } = {}) {
  const items = uniqueById(buttons).slice(0, LIMITS.buttons);
  const btns = items.map((b) => ({ id: String(b.id).slice(0, LIMITS.id), title: clip(b.title, LIMITS.buttonTitle) }));
  const text = fallbackText(body, items.map((b) => b.text || b.title), hint);
  return {
    kind: "buttons",
    body: String(body).trim(),
    buttons: btns,
    options: btns.map((b) => b.id),
    toString: () => text,
  };
}

// rows: [{ id, title, description?, text? }] (en fazla 10; fazlası atılır, sayfalamayı çağıran yapar)
function listReply(body, buttonText, rows, { hint = "" } = {}) {
  const items = uniqueById(rows).slice(0, LIMITS.rows);
  const out = items.map((r) => {
    const row = { id: String(r.id).slice(0, LIMITS.id), title: clip(r.title, LIMITS.rowTitle) };
    if (r.description) row.description = clip(r.description, LIMITS.rowDesc);
    return row;
  });
  const text = fallbackText(body, items.map((r) => r.text || (r.description ? `${r.title} (${r.description})` : r.title)), hint);
  return {
    kind: "list",
    body: String(body).trim(),
    button: clip(buttonText, LIMITS.listButton),
    rows: out,
    options: out.map((r) => r.id),
    toString: () => text,
  };
}

const isButtons = (r) => !!r && typeof r === "object" && r.kind === "buttons" && Array.isArray(r.buttons) && r.buttons.length > 0;
const isList = (r) => !!r && typeof r === "object" && r.kind === "list" && Array.isArray(r.rows) && r.rows.length > 0;
const isInteractive = (r) => isButtons(r) || isList(r);

// WhatsApp Flows mesajı (formu açan düğme). fallback: Flow gönderilemezse giden düğmeli/listeli cevap.
// toString() yedeğin düz metnidir (kayıtlar ve testler için).
function flowReply({ body, button, flowId, token, draft = false, fallback }) {
  return {
    kind: "flow",
    body: String(body).trim(),
    button: clip(button, LIMITS.buttonTitle),
    flowId: String(flowId),
    token: String(token),
    draft: !!draft,
    fallback,
    options: fallback && fallback.options ? fallback.options : [],
    toString: () => String(fallback == null ? body : fallback),
  };
}
const isFlow = (r) => !!r && typeof r === "object" && r.kind === "flow" && typeof r.flowId === "string" && r.flowId !== "" && typeof r.token === "string";

// Cloud API "interactive" nesnesi: Flow mesajı (flow_action data_exchange: ilk ekran sunucudan gelir)
function flowObject(reply) {
  const parameters = {
    flow_message_version: "3",
    flow_token: reply.token,
    flow_id: reply.flowId,
    flow_cta: reply.button,
    flow_action: "data_exchange",
  };
  if (reply.draft) parameters.mode = "draft";
  return { type: "flow", body: { text: clip(reply.body, LIMITS.body, { singleLine: false }) || "Randevu" }, action: { name: "flow", parameters } };
}

// Cloud API "interactive" nesnesi
function interactiveObject(reply) {
  const body = { text: clip(reply.body, LIMITS.body, { singleLine: false }) || "Seçiniz" };
  if (isButtons(reply)) {
    return { type: "button", body, action: { buttons: reply.buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title } })) } };
  }
  return {
    type: "list",
    body,
    action: { button: reply.button || "Seç", sections: [{ title: clip(reply.button || "Seçenekler", LIMITS.sectionTitle), rows: reply.rows }] },
  };
}

// 10 seçeneğe sığıyorsa hepsi, sığmıyorsa 9 tane + "daha fazla" satırı.
// Sayfa p, 9*p'den başlar. { items, more }
function paginate(items, page = 0) {
  const start = Math.max(0, page) * (LIMITS.rows - 1);
  const rest = items.slice(start);
  return rest.length <= LIMITS.rows ? { items: rest, more: false } : { items: rest.slice(0, LIMITS.rows - 1), more: true };
}

module.exports = { LIMITS, clip, numbered, buttonsReply, listReply, flowReply, isButtons, isList, isInteractive, isFlow, interactiveObject, flowObject, paginate };
