// Gece yedeği: her gece 03:30 (İstanbul) veritabanının tutarlı bir kopyası alınır:
//   VACUUM INTO '<BACKUP_DIR>/bot-YYYY-MM-DD.db'
// En yeni 14 yedek saklanır, eskileri silinir. Açılışta bugünün yedeği yoksa bir yedek alınır.
// Hiçbir hata süreci düşürmez; :memory: veritabanlarında çalışmaz.
const fs = require("fs");
const path = require("path");
const { localParts } = require("./time");

const KEEP = 14;
const RUN_AT = { hour: 3, minute: 30 };
const FILE_RE = /^bot-\d{4}-\d{2}-\d{2}\.db$/;

const pad = (n) => String(n).padStart(2, "0");
const isoDay = (ms) => {
  const p = localParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
const fileFor = (dir, ms) => path.join(dir, `bot-${isoDay(ms)}.db`);

function defaultDbPath() {
  return process.env.DB_PATH || path.join(__dirname, "..", "data", "bot.db");
}
function resolveDir(dbPath = defaultDbPath(), env = process.env) {
  return env.BACKUP_DIR || path.join(path.dirname(dbPath), "backups");
}

// En yeni `keep` yedek dışındakileri siler; silinen dosya adlarını döndürür
function prune(dir, keep = KEEP) {
  const files = fs.readdirSync(dir).filter((f) => FILE_RE.test(f)).sort().reverse(); // tarih adı: sözlük sırası = zaman sırası
  const removed = [];
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(path.join(dir, f));
      removed.push(f);
    } catch {}
  }
  return removed;
}

// Tek yedek alır. Aynı günün dosyası varsa üzerine yazılır (önce geçici dosyaya, sonra taşınır).
// Döner: { ok, file?, removed?, skipped?, error? }
function runBackup(db, { dbPath = defaultDbPath(), dir, nowMs = Date.now(), keep = KEEP, log = () => {} } = {}) {
  if (!dbPath || dbPath === ":memory:" || String(dbPath).startsWith("file::memory:")) return { ok: false, skipped: "memory" };
  dir = dir || resolveDir(dbPath);
  const file = fileFor(dir, nowMs);
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    try { fs.unlinkSync(tmp); } catch {}
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    fs.renameSync(tmp, file);
    const removed = prune(dir, keep);
    const size = fs.statSync(file).size;
    log(`Yedek alındı: ${path.basename(file)} (${Math.round(size / 1024)} KB)${removed.length ? `, silinen eski yedek: ${removed.length}` : ""}`);
    return { ok: true, file, removed };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    log("Yedek alınamadı:", e && e.message);
    return { ok: false, error: e && e.message };
  }
}

const afterRunTime = (ms) => {
  const p = localParts(ms);
  return p.hour > RUN_AT.hour || (p.hour === RUN_AT.hour && p.minute >= RUN_AT.minute);
};

// Zamanlayıcı. now: test için saat; tick() dışarıdan da çağrılabilir.
function createScheduler(db, { dbPath = defaultDbPath(), dir, now = Date.now, keep = KEEP, log = () => {} } = {}) {
  const memory = !dbPath || dbPath === ":memory:";
  dir = dir || resolveDir(dbPath);
  let doneDay = null; // gece yedeğinin alındığı İstanbul günü

  const backup = (t) => runBackup(db, { dbPath, dir, nowMs: t, keep, log });

  // Açılış: bugünün yedeği yoksa al. 03:30 geçtiyse bugünün gece yedeği sayılır.
  function startup() {
    if (memory) return { ok: false, skipped: "memory" };
    try {
      const t = now();
      let r = { ok: true, skipped: "exists" };
      if (!fs.existsSync(fileFor(dir, t))) r = backup(t);
      if (afterRunTime(t) && fs.existsSync(fileFor(dir, t))) doneDay = isoDay(t);
      return r;
    } catch (e) {
      log("Yedek alınamadı:", e && e.message);
      return { ok: false, error: e && e.message };
    }
  }

  function tick() {
    if (memory) return null;
    try {
      const t = now();
      const day = isoDay(t);
      if (doneDay === day || !afterRunTime(t)) return null;
      doneDay = day; // başarısız olsa da aynı gün her dakika tekrar denenmez
      return backup(t);
    } catch (e) {
      log("Yedek alınamadı:", e && e.message);
      return null;
    }
  }

  return { startup, tick, dir };
}

// server.js: açılış yedeği + dakikalık kontrol
function start(db, opts = {}) {
  const s = createScheduler(db, opts);
  setImmediate(() => s.startup());
  const timer = setInterval(() => s.tick(), opts.intervalMs || 60 * 1000);
  if (timer.unref) timer.unref();
  return s;
}

module.exports = { runBackup, prune, createScheduler, start, resolveDir, fileFor, KEEP };
