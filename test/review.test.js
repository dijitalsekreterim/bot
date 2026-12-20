const test = require("node:test");
const assert = require("node:assert/strict");
const db_ = require("../src/db");
const reminders = require("../src/reminders");
const bizinfo = require("../src/bizinfo");
const review = require("../src/review");
const { localToMs } = require("../src/time");

const H = review.HOUR_MS;
const PNID = "123456";
const PHONE = "905551112233";
const URL_ = "https://g.page/r/abc123/review";
const START = localToMs(2026, 12, 22, "14:00");
const END = START + 30 * 60 * 1000;

function setup({ reviewUrl = URL_, phone = PHONE, start = START } = {}) {
  const db = db_.openDb(":memory:");
  reminders.migrate(db);
  bizinfo.migrate(db);
  review.migrate(db);
  db_.seedDemoBusiness(db, PNID);
  const business = db_.getBusinessByPhoneNumberId(db, PNID);
  if (reviewUrl) db.prepare("UPDATE businesses SET review_url = ? WHERE id = ?").run(reviewUrl, business.id);
  const [service] = db_.getServices(db, business.id);
  const book = (startMs, key = phone) =>
    db_.bookAppointment(db, { businessId: business.id, serviceId: service.id, phone: key, name: "Ali Yılmaz", startMs, endMs: startMs + 30 * 60 * 1000, nowMs: startMs - 2 * 24 * H });
  const id = book(start);
  return { db, business, service, id, book };
}

function fakeSender(ok = true) {
  const sent = [];
  return {
    sent,
    text: async (pnid, to, body) => (sent.push({ type: "text", pnid, to, body }), ok),
    template: async (pnid, to, name, lang, params) => (sent.push({ type: "template", pnid, to, name, lang, params }), ok),
  };
}

test("bitişten 3 saat önce gönderilmez, sonra pencere içindeyse düz metin bir kez gider", async () => {
  const { db, business } = setup();
  reminders.touchInbound(db, business.id, PHONE, END);
  const s = fakeSender();
  await review.runReviewRequests(db, END + 2 * H, s, { template: "" });
  assert.equal(s.sent.length, 0);
  await review.runReviewRequests(db, END + 3 * H, s, { template: "" });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].type, "text");
  assert.equal(s.sent[0].to, PHONE);
  assert.match(s.sent[0].body.body, /Merhaba Ali!/);
  assert.equal(s.sent[0].body.url, URL_);
  assert.equal(s.sent[0].body.button, "⭐ Yorum yaz");
  assert.ok(!s.sent[0].body.body.includes(URL_), "uzun bağlantı metinde görünmez, düğmede");
  assert.ok(String(s.sent[0].body).includes(URL_), "düz metne düşerse bağlantı eklenir");
  await review.runReviewRequests(db, END + 4 * H, s, { template: "" });
  assert.equal(s.sent.length, 1, "ikinci kez gitmez");
});

test("pencere dışı: şablon varsa şablon, yoksa atlanır", async () => {
  let env = setup();
  let s = fakeSender();
  await review.runReviewRequests(env.db, END + 3 * H, s, { template: "google_yorum" });
  assert.deepEqual(s.sent[0].params, ["Demo Kuaför", "Saç kesimi", URL_]);

  env = setup();
  s = fakeSender();
  await review.runReviewRequests(env.db, END + 3 * H, s, { template: "" });
  assert.equal(s.sent.length, 0);
  assert.equal(env.db.prepare("SELECT result FROM review_requests").get().result, "skipped");
});

test("bağlantı yoksa, iptal edilmişse, elle randevuysa ya da 48 saatten eskiyse gönderilmez", async () => {
  let env = setup({ reviewUrl: "" });
  assert.equal(review.dueRequests(env.db, END + 3 * H).length, 0);

  env = setup();
  env.db.prepare("UPDATE appointments SET status = 'cancelled' WHERE id = ?").run(env.id);
  assert.equal(review.dueRequests(env.db, END + 3 * H).length, 0);

  env = setup({ phone: "elle:abcd" });
  assert.equal(review.dueRequests(env.db, END + 3 * H).length, 0);

  env = setup();
  assert.equal(review.dueRequests(env.db, END + 49 * H).length, 0);
});

test("aynı müşteriye 30 gün içinde ikinci istek gitmez", async () => {
  const env = setup();
  reminders.touchInbound(env.db, env.business.id, PHONE, END);
  const s = fakeSender();
  await review.runReviewRequests(env.db, END + 3 * H, s, { template: "" });
  const start2 = START + 7 * 24 * H;
  env.book(start2);
  reminders.touchInbound(env.db, env.business.id, PHONE, start2);
  await review.runReviewRequests(env.db, start2 + 30 * 60 * 1000 + 3 * H, s, { template: "" });
  assert.equal(s.sent.length, 1);
});

test("gönderici hata atarsa çökmez, failed kaydedilir", async () => {
  const env = setup();
  reminders.touchInbound(env.db, env.business.id, PHONE, END);
  const bad = { text: async () => { throw new Error("ağ"); }, template: async () => false };
  await review.runReviewRequests(env.db, END + 3 * H, bad, { template: "" });
  assert.equal(env.db.prepare("SELECT result FROM review_requests").get().result, "failed");
});

test("Google yorum bağlantısı doğrulaması", () => {
  for (const ok of [URL_, "https://search.google.com/local/writereview?placeid=ChIJ123", "https://maps.app.goo.gl/xyz", "https://www.google.com/maps/place/x", "https://share.google/BY5FGDEUpfBQYQk7X"]) {
    assert.ok(bizinfo.isGoogleReviewUrl(ok), ok);
  }
  for (const bad of ["http://g.page/r/abc", "https://evil.com/g.page", "https://google.com.evil.com/x", "https://share.google.evil.com/x", "javascript:alert(1)", "g.page/r/abc"]) {
    assert.ok(!bizinfo.isGoogleReviewUrl(bad), bad);
  }
  assert.match(bizinfo.validate({ review_url: "https://evil.com" }).error, /Google/);
  assert.equal(bizinfo.validate({ review_url: URL_ }).info.review_url, URL_);
});

test("WhatsApp düğmeli mesaj yükü", () => {
  const { ctaPayload, ctaReply, isCta } = require("../src/whatsapp");
  const r = ctaReply("Gövde", "⭐ Yorum yaz", URL_);
  assert.ok(isCta(r));
  assert.ok(!isCta("düz metin"));
  const p = ctaPayload("905551112233", r);
  assert.equal(p.type, "interactive");
  assert.equal(p.interactive.type, "cta_url");
  assert.equal(p.interactive.action.parameters.url, URL_);
  assert.equal(p.interactive.action.parameters.display_text, "⭐ Yorum yaz");
});
