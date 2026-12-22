// Gece yedeği: her gece 03:30 (İstanbul) veritabanının tutarlı bir kopyası alınır:
//   VACUUM INTO '<BACKUP_DIR>/bot-YYYY-MM-DD.db'
// En yeni 14 yedek saklanır, eskileri silinir. Açılışta bugünün yedeği yoksa bir yedek alınır.
// Hiçbir hata süreci düşürmez; :memory: veritabanlarında çalışmaz.
const fs = require("fs");
const path = require("path");
const { localParts, localToMs } = require("./time");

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

// İşletme silme öncesi alınan kopyalar 30 gün saklanır, sonra gece yedeği sırasında silinir (KVKK: gereğinden uzun tutulmaz).
const DELETION_KEEP_DAYS = 30;
const DELETION_RE = /^silme-oncesi-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-[0-9A-Za-z-]+\.db$/;
function pruneDeletionBackups(dir, nowMs, days = DELETION_KEEP_DAYS) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const removed = [];
  for (const f of names) {
    const m = DELETION_RE.exec(f);
    if (!m) continue;
    const at = localToMs(+m[1], +m[2], +m[3], `${m[4]}:${m[5]}`);
    if (!(nowMs - at > days * 24 * 60 * 60 * 1000)) continue;
    try {
      fs.unlinkSync(path.join(dir, f));
      removed.push(f);
    } catch {}
  }
  return removed;
}

// Adlandırılmış anlık kopya (ör. silme öncesi): <dir>/<label>-YYYYMMDD-HHMM-<suffix>.db, İstanbul saatiyle.
// Eski yedek temizliği (prune) yalnızca gece yedeklerine dokunur; silme öncesi kopyaları pruneDeletionBackups 30 gün sonra siler.
function snapshot(db, { dbPath = defaultDbPath(), dir, nowMs = Date.now(), label, suffix }) {
  if (!dbPath || dbPath === ":memory:" || String(dbPath).startsWith("file::memory:")) return { ok: false, skipped: "memory" };
  if (!/^[a-z0-9-]+$/.test(label) || !/^[0-9A-Za-z-]+$/.test(String(suffix))) return { ok: false, error: "geçersiz ad" };
  dir = dir || resolveDir(dbPath);
  const p = localParts(nowMs);
  const file = path.join(dir, `${label}-${p.year}${pad(p.month)}${pad(p.day)}-${pad(p.hour)}${pad(p.minute)}-${suffix}.db`);
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    try { fs.unlinkSync(tmp); } catch {}
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    fs.renameSync(tmp, file);
    return { ok: true, file };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    return { ok: false, error: e && e.message };
  }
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
    const removedDeletion = pruneDeletionBackups(dir, nowMs);
    const size = fs.statSync(file).size;
    log(`Yedek alındı: ${path.basename(file)} (${Math.round(size / 1024)} KB)${removed.length ? `, silinen eski yedek: ${removed.length}` : ""}${removedDeletion.length ? `, silinen eski silme öncesi kopyası: ${removedDeletion.length}` : ""}`);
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

module.exports = { snapshot, runBackup, prune, pruneDeletionBackups, DELETION_KEEP_DAYS, createScheduler, start, resolveDir, fileFor, KEEP };
