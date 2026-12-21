// Abonelik iptali (panelden). Online ödeme henüz yok; iptal, ödenen ya da deneme döneminin sonunda geçerli olur:
// - cancel_requested_ms: iptalin istendiği an
// - cancel_at_ms: erişimin duracağı an (dönem sonu). Bu andan sonra yonetim.businessAccess "iptal" döner:
//   panel görüntüleme moduna geçer, bot yeni randevu almaz, hatırlatmalar beklemeye alınır.
// - auto_renew: 0 ise dönem sonunda yenilenmez (PayTR entegrasyonunda tekrarlayan ödeme iptal edilir: src/odeme.js)
// Dönem bitmeden "İptali geri al" ile her şey eski haline döner.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const { localParts, localToMs } = require("./time");

const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
function migrate(db) {
  const have = columns(db, "businesses");
  for (const [name, def] of [
    ["paid_until_ms", "INTEGER"], // ödenen dönemin bitişi (yönetici girer; PayTR gelince otomatik)
    ["cancel_requested_ms", "INTEGER"],
    ["cancel_at_ms", "INTEGER"],
    ["auto_renew", "INTEGER NOT NULL DEFAULT 1"],
  ]) {
    if (!have.has(name)) db.exec(`ALTER TABLE businesses ADD COLUMN ${name} ${def}`);
  }
}

const pad = (n) => String(n).padStart(2, "0");
// Kayıt tarihinden itibaren aylık / yıllık dönemlerin şimdiden sonraki ilk bitişi (İstanbul saatiyle aynı gün ve saat)
function nextAnniversary(createdMs, nowMs, yearly) {
  const c = localParts(createdMs);
  const hhmm = `${pad(c.hour)}:${pad(c.minute)}`;
  let y = c.year;
  let m = c.month;
  for (let i = 0; i < 1200; i++) {
    if (yearly) y += 1;
    else if (++m > 12) { m = 1; y += 1; }
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); // 31 Ocak + 1 ay → 28/29 Şubat
    const t = localToMs(y, m, Math.min(c.day, last), hhmm);
    if (t > nowMs) return t;
  }
  return null;
}

// İptalin geçerli olacağı an: deneme bitişi, girilmiş ödeme dönemi bitişi, yoksa kayıt tarihine göre dönem sonu
function periodEnd(b, nowMs) {
  if (b.status === "deneme" && b.trial_ends_ms != null) return Math.max(Number(b.trial_ends_ms), nowMs);
  if (b.paid_until_ms != null && Number(b.paid_until_ms) > nowMs) return Number(b.paid_until_ms);
  if (b.created_ms != null) return nextAnniversary(Number(b.created_ms), nowMs, b.billing_period === "yillik") || nowMs;
  return nowMs;
}

// { canceled, effectiveMs, pending (dönem henüz bitmedi), canCancel }
function state(b, nowMs) {
  const at = b.cancel_at_ms != null ? Number(b.cancel_at_ms) : null;
  return { canceled: at != null, effectiveMs: at, pending: at != null && nowMs < at, requestedMs: b.cancel_requested_ms };
}

function cancel(db, businessId, nowMs) {
  const b = db.prepare("SELECT * FROM businesses WHERE id = ?").get(businessId);
  if (!b || b.cancel_at_ms != null) return null;
  const at = periodEnd(b, nowMs);
  db.prepare("UPDATE businesses SET cancel_requested_ms = ?, cancel_at_ms = ?, auto_renew = 0 WHERE id = ? AND cancel_at_ms IS NULL").run(nowMs, at, businessId);
  return at;
}

// Yalnızca dönem bitmeden
function undo(db, businessId, nowMs) {
  return (
    db.prepare("UPDATE businesses SET cancel_requested_ms = NULL, cancel_at_ms = NULL, auto_renew = 1 WHERE id = ? AND cancel_at_ms IS NOT NULL AND cancel_at_ms > ?").run(businessId, nowMs)
      .changes > 0
  );
}

module.exports = { migrate, periodEnd, state, cancel, undo, nextAnniversary };
