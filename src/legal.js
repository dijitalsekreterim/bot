// Hukuki metin onayları. Kayıtta (ve ileride ödeme adımında) iki ayrı şey var:
// 1) KVKK Aydınlatma Metni: bilgilendirmedir, onay değildir. Formda bağlantı olarak gösterilir; gösterildiği an ve
//    metnin sürümü "bilgilendirme" olarak saklanır.
// 2) Kullanım Koşulları + Mesafeli Satış Sözleşmesi + Ön Bilgilendirme Formu: ayrı, zorunlu onay kutusu. Kabul edilen
//    her metnin sürümü ve anı "kabul" olarak saklanır.
// Metin değişince ilgili sürümü güncelleyin (site sayfasındaki "son güncelleme" tarihiyle aynı tutun).
const { html } = require("./panel/views");

const SITE = "https://dijitalsekreterim.com.tr";
const URLS = {
  aydinlatma: `${SITE}/kvkk.html`,
  kullanim_kosullari: `${SITE}/kullanim-kosullari.html`,
  mesafeli_satis: `${SITE}/mesafeli-satis.html`,
  on_bilgilendirme: `${SITE}/on-bilgilendirme.html`,
};
const VERSIONS = {
  aydinlatma: "2026-12-21",
  // 28 Aralık: "aynı karttan otomatik yenilenir" yerine her dönem elle ödeme (site PR'ı "odeme-elle-yenileme")
  kullanim_kosullari: "2026-12-28",
  mesafeli_satis: "2026-12-28",
  on_bilgilendirme: "2026-12-28",
};
const ACCEPT_KINDS = ["kullanim_kosullari", "mesafeli_satis", "on_bilgilendirme"];
const FIELD = "sozlesmeler";
const REQUIRED_MSG = "Devam etmek için Kullanım Koşulları, Mesafeli Satış Sözleşmesi ve Ön Bilgilendirme Formu'nu kabul etmeniz gerekiyor.";

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS legal_acceptances (
      id INTEGER PRIMARY KEY,
      business_id INTEGER,
      user_id INTEGER,
      kind TEXT NOT NULL,        -- aydinlatma | kullanim_kosullari | mesafeli_satis | on_bilgilendirme
      version TEXT NOT NULL,     -- metnin sürümü (tarih)
      action TEXT NOT NULL,      -- bilgilendirme | kabul
      context TEXT NOT NULL,     -- kayit | odeme
      created_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_legal_user ON legal_acceptances(user_id);
  `);
}

// Form gövdesinde zorunlu kutu işaretli mi; değilse hata metni
const checkAcceptance = (body) => (body && body[FIELD] === "1" ? null : REQUIRED_MSG);

// Kayıt anında: Aydınlatma bilgilendirmesi + üç metnin kabulü. Ödeme adımında (src/panel/odeme-page.js) yalnızca
// gösterilen iki metin kaydedilir: kinds = PAYMENT_KINDS, inform = false.
const PAYMENT_KINDS = ["mesafeli_satis", "on_bilgilendirme"];
function recordAcceptances(db, { businessId, userId, context, nowMs, kinds = ACCEPT_KINDS, inform = true }) {
  const ins = db.prepare("INSERT INTO legal_acceptances (business_id, user_id, kind, version, action, context, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?)");
  if (inform) ins.run(businessId, userId, "aydinlatma", VERSIONS.aydinlatma, "bilgilendirme", context, nowMs);
  for (const k of kinds) ins.run(businessId, userId, k, VERSIONS[k], "kabul", context, nowMs);
}

// Form parçaları (kayıt formunda ve ileride ödeme adımında aynısı)
const informNotice = () =>
  html`<p class="muted" style="margin-top:12px">Kişisel verilerinizin nasıl işlendiğini <a href="${URLS.aydinlatma}" target="_blank" rel="noopener">KVKK Aydınlatma Metni</a>'nde anlatıyoruz. Bu bir onay değildir; hesabınızı oluşturarak metni okuduğunuzu belirtmiş olursunuz (okudum, bilgilendirildim).</p>`;
const acceptanceCheckbox = (checked = false) =>
  html`<label class="check"><input type="checkbox" name="${FIELD}" value="1"${checked ? html` checked` : ""} required> <span><a href="${URLS.kullanim_kosullari}" target="_blank" rel="noopener">Kullanım Koşulları</a>'nı, <a href="${URLS.mesafeli_satis}" target="_blank" rel="noopener">Mesafeli Satış Sözleşmesi</a>'ni ve <a href="${URLS.on_bilgilendirme}" target="_blank" rel="noopener">Ön Bilgilendirme Formu</a>'nu okudum, kabul ediyorum.</span></label>`;

module.exports = { migrate, checkAcceptance, recordAcceptances, PAYMENT_KINDS, informNotice, acceptanceCheckbox, VERSIONS, URLS, ACCEPT_KINDS, FIELD, REQUIRED_MSG };
