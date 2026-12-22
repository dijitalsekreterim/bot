// Doluluk modeli: bir randevunun personeli / koltuğu hangi aralıklarda meşgul ettiği.
// - Bekleme süreli hizmet (ör. boya: 30 dk sürme, 40 dk bekleme, 20 dk yıkama-fön): müşteri tek randevu ve toplam
//   süre görür; personel yalnızca uygulama ve bitiriş kısmında meşguldür, beklemeye sığan başka randevu verilebilir.
// - Randevular arası hazırlık süresi (businesses.buffer_min): randevunun sonuna eklenir, müşteriye gösterilmez.
// - Aynı anda kaç müşteri (businesses.parallel_capacity): aktif personeli olmayan işletmede koltuk/çalışan sayısı.
//   Personel varsa her personel aynı anda bir müşteri alır (kapasite alanı dikkate alınmaz).
// Randevu satırına alındığı andaki bekleme ve hazırlık bilgisi yazılır (wait_start_ms, wait_end_ms, block_end_ms);
// sonradan hizmet ya da ayar değişse de eski randevuların doluluğu değişmez. Boş sütunlar: eski davranış.
// Veritabanı değişiklikleri yalnızca eklemelidir.
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

function migrate(db) {
  const add = (table, defs) => {
    const have = columns(db, table);
    for (const [name, def] of defs) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  add("businesses", [
    ["parallel_capacity", "INTEGER NOT NULL DEFAULT 1"], // 1–20
    ["buffer_min", "INTEGER NOT NULL DEFAULT 0"], // 0, 5, 10, 15
  ]);
  add("services", [
    ["active_before_min", "INTEGER"], // NULL: süre kadar (bekleme yok)
    ["wait_min", "INTEGER NOT NULL DEFAULT 0"],
    ["active_after_min", "INTEGER NOT NULL DEFAULT 0"],
  ]);
  add("appointments", [
    ["wait_start_ms", "INTEGER"], // NULL: bekleme yok
    ["wait_end_ms", "INTEGER"],
    ["block_end_ms", "INTEGER"], // bitiş + hazırlık; NULL: end_ms
  ]);
}

const MIN = 60000;
const CAPACITY_MAX = 20;
const BUFFER_OPTIONS = [0, 5, 10, 15];

// Hizmetin parçaları (dk). Tutarsız kayıt (parçalar toplamı süreye eşit değil) beklemesiz sayılır.
function parts(service) {
  const total = Number(service.duration_min);
  const wait = Math.max(0, Number(service.wait_min) || 0);
  const after = Math.max(0, Number(service.active_after_min) || 0);
  const before = service.active_before_min == null ? total - wait - after : Number(service.active_before_min);
  if (!wait || before <= 0 || before + wait + after !== total) return { total, before: total, wait: 0, after: 0 };
  return { total, before, wait, after };
}

const capacityOf = (business) => Math.min(CAPACITY_MAX, Math.max(1, Number(business && business.parallel_capacity) || 1));
const bufferOf = (business) => Math.max(0, Number(business && business.buffer_min) || 0);

// startMs'te başlayan randevunun kaydı ve meşgul aralıkları
function plan(startMs, service, bufferMin = 0) {
  const p = parts(service);
  const endMs = startMs + p.total * MIN;
  const blockEndMs = endMs + bufferMin * MIN;
  if (!p.wait) return { endMs, waitStartMs: null, waitEndMs: null, blockEndMs, intervals: [[startMs, blockEndMs]] };
  const waitStartMs = startMs + p.before * MIN;
  const waitEndMs = waitStartMs + p.wait * MIN;
  return { endMs, waitStartMs, waitEndMs, blockEndMs, intervals: [[startMs, waitStartMs], [waitEndMs, blockEndMs]].filter(([s, e]) => e > s) };
}

// Kayıtlı randevunun meşgul aralıkları
function intervalsOf(a) {
  const end = a.block_end_ms != null ? a.block_end_ms : a.end_ms;
  if (a.wait_start_ms == null || a.wait_end_ms == null) return [[a.start_ms, end]];
  return [[a.start_ms, a.wait_start_ms], [a.wait_end_ms, end]].filter(([s, e]) => e > s);
}

// Aday aralıklar, var olan randevularla birlikte hiçbir anda kapasiteyi aşmıyor mu.
// Her aday aralık içinde, var olan aralıkların aynı anda en fazla kaçının üst üste bindiği sayılır.
function fits(candidate, appts, capacity = 1) {
  const existing = appts.flatMap(intervalsOf);
  for (const [s, e] of candidate) {
    const events = [];
    for (const [x, y] of existing) {
      if (x < e && y > s) {
        events.push([Math.max(x, s), 1]);
        events.push([Math.min(y, e), -1]);
      }
    }
    if (events.length / 2 < capacity) continue;
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // aynı anda biten, başlayandan önce sayılır
    let n = 0;
    for (const [, d] of events) {
      n += d;
      if (n >= capacity) return false;
    }
  }
  return true;
}

module.exports = { migrate, parts, plan, intervalsOf, fits, capacityOf, bufferOf, CAPACITY_MAX, BUFFER_OPTIONS, MIN };
