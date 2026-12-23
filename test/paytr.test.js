// PayTR iFrame API istemcisi: token özeti, sepet, token isteği, bildirim özeti (ağ yok; fetch taklit edilir).
// Beklenen özetler Python hmac/hashlib ile ayrıca hesaplandı (aynı girdilerle, elle doğrulama vektörü).
const test = require("node:test");
const assert = require("node:assert/strict");
const paytr = require("../src/paytr");

const CFG = { merchantId: "123456", merchantKey: "anahtar-ornek", merchantSalt: "tuz-ornek", testMode: "1", debug: "0" };

test("yapılandırma: PAYTR_MERCHANT_ID yoksa özellik kapalı; varsayılanlar test modu açık, hata ayıklama kapalı", () => {
  assert.equal(paytr.config({}), null);
  assert.equal(paytr.config({ PAYTR_MERCHANT_ID: "1" }), null, "anahtar ve tuz da gerekli");
  const c = paytr.config({ PAYTR_MERCHANT_ID: " 123 ", PAYTR_MERCHANT_KEY: "k", PAYTR_MERCHANT_SALT: "s" });
  assert.deepEqual([c.merchantId, c.testMode, c.debug], ["123", "1", "0"]);
  const live = paytr.config({ PAYTR_MERCHANT_ID: "1", PAYTR_MERCHANT_KEY: "k", PAYTR_MERCHANT_SALT: "s", PAYTR_TEST_MODE: "0", PAYTR_DEBUG: "1" });
  assert.deepEqual([live.testMode, live.debug], ["0", "1"]);
});

test("sepet: [ad, birim fiyat (TL, iki hane), adet] JSON'unun base64'ü", () => {
  assert.equal(paytr.basket([["Profesyonel paket (1 ay)", 47880, 1]]), "W1siUHJvZmVzeW9uZWwgcGFrZXQgKDEgYXkpIiwiNDc4LjgwIiwxXV0=");
  assert.equal(paytr.tl(39900), "399.00");
  assert.equal(paytr.tl(5), "0.05");
});

test("token özeti: elle hesaplanmış vektörle aynı", () => {
  const fields = {
    merchant_id: "123456", user_ip: "203.0.113.5", merchant_oid: "DS7TEST1", email: "sahip@ornek.com", payment_amount: "47880",
    user_basket: "W1siUHJvZmVzeW9uZWwgcGFrZXQgKDEgYXkpIiwiNDc4LjgwIiwxXV0=", no_installment: "1", max_installment: "0", currency: "TL", test_mode: "1",
  };
  assert.equal(paytr.tokenHash(fields, CFG), "DK9Kbj9RToTZ5t29OfF/QWb61Z6EJqBFsdIUniJijcg=");
});

test("bildirim özeti: elle hesaplanmış vektör, yanlış özet ve eksik alan reddedilir", () => {
  const ok = { merchant_oid: "DS7TEST1", status: "success", total_amount: "47880", hash: "uYUDrmV923dDf5+sHqQ/HB0keGsobIGh//TWd539F9w=" };
  assert.equal(paytr.verifyCallback(ok, CFG), true);
  assert.equal(paytr.verifyCallback({ ...ok, total_amount: "100" }, CFG), false);
  assert.equal(paytr.verifyCallback({ ...ok, hash: "kisa" }, CFG), false);
  assert.equal(paytr.verifyCallback({ ...ok, hash: undefined }, CFG), false);
  assert.equal(paytr.verifyCallback({}, CFG), false);
});

test("token isteği: alanlar doğru gönderilir, anahtar ve tuz gönderilmez; başarılıda token döner", async () => {
  let sent;
  const fetch = async (url, init) => {
    sent = { url, init, form: Object.fromEntries(new URLSearchParams(init.body)) };
    return { ok: true, json: async () => ({ status: "success", token: "abc123" }) };
  };
  const r = await paytr.requestToken(
    { userIp: "203.0.113.5", merchantOid: "DS7TEST1", email: "sahip@ornek.com", amountKurus: 47880, items: [["Profesyonel paket (1 ay)", 47880, 1]], userName: "Ayşe Yılmaz", userAddress: "Kütahya", userPhone: "05000000000", okUrl: "https://ornek.test/panel/odeme/sonuc?s=DS7TEST1", failUrl: "https://ornek.test/panel/odeme/hata?s=DS7TEST1" },
    CFG,
    { fetch }
  );
  assert.deepEqual(r, { ok: true, token: "abc123" });
  assert.equal(sent.url, "https://www.paytr.com/odeme/api/get-token");
  assert.equal(sent.init.method, "POST");
  assert.ok(sent.init.signal, "zaman aşımı sinyali var");
  const f = sent.form;
  assert.equal(f.merchant_id, "123456");
  assert.equal(f.payment_amount, "47880");
  assert.equal(f.no_installment, "1");
  assert.equal(f.max_installment, "0");
  assert.equal(f.currency, "TL");
  assert.equal(f.test_mode, "1");
  assert.equal(f.debug_on, "0");
  assert.equal(f.lang, "tr");
  assert.equal(f.timeout_limit, "30");
  assert.equal(f.paytr_token, "DK9Kbj9RToTZ5t29OfF/QWb61Z6EJqBFsdIUniJijcg=");
  assert.equal(f.merchant_ok_url, "https://ornek.test/panel/odeme/sonuc?s=DS7TEST1");
  assert.equal(f.merchant_key, undefined);
  assert.equal(f.merchant_salt, undefined);
});

test("token isteği hatası: failed, HTTP hatası, ağ hatası ve bozuk cevap kibar Türkçe mesaja döner", async () => {
  const p = { userIp: "1.2.3.4", merchantOid: "DSX", email: "a@b.co", amountKurus: 100, items: [["x", 100, 1]], userName: "a", userAddress: "b", userPhone: "c", okUrl: "u", failUrl: "u" };
  const failed = await paytr.requestToken(p, CFG, { fetch: async () => ({ ok: true, json: async () => ({ status: "failed", reason: "merchant_oid hatali" }) }) });
  assert.equal(failed.ok, false);
  assert.match(failed.message, /Ödeme sayfası şu an açılamadı/);
  assert.equal(failed.code, "paytr_failed");
  assert.equal(failed.reason, "merchant_oid hatali");
  const http = await paytr.requestToken(p, CFG, { fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  assert.deepEqual([http.ok, http.code], [false, "http_503"]);
  const net = await paytr.requestToken(p, CFG, { fetch: async () => { throw new Error("zaman aşımı"); } });
  assert.deepEqual([net.ok, net.code], [false, "ag_hatasi"]);
  const bad = await paytr.requestToken(p, CFG, { fetch: async () => ({ ok: true, json: async () => { throw new Error("json"); } }) });
  assert.deepEqual([bad.ok, bad.code], [false, "bozuk_cevap"]);
});

test("sipariş numarası: yalnızca harf/rakam, 64 karakteri geçmez, her seferinde farklı", () => {
  const a = paytr.newOid(7, 1766476800000);
  const b = paytr.newOid(7, 1766476800000);
  assert.match(a, /^DS7[A-Z0-9]+$/);
  assert.ok(a.length <= 64);
  assert.notEqual(a, b);
});

test("iframe adresi", () => {
  assert.equal(paytr.iframeUrl("abc123"), "https://www.paytr.com/odeme/guvenli/abc123");
});
