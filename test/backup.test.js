const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const db_ = require("../src/db");
const backup = require("../src/backup");
const { localToMs } = require("../src/time");

const DAY = 24 * 60 * 60 * 1000;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-backup-test-"));
  const dbPath = path.join(dir, "bot.db");
  const db = db_.openDb(dbPath);
  db_.seedDemoBusiness(db, "123");
  const out = path.join(dir, "yedek's"); // tırnaklı yol da çalışmalı
  const logs = [];
  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, dbPath, db, out, logs, log: (...a) => logs.push(a.join(" ")), cleanup };
}

test("yedek dosyası oluşur ve okunabilir bir veritabanıdır", () => {
  const e = setup();
  try {
    const now = localToMs(2026, 12, 21, "03:30");
    const r = backup.runBackup(e.db, { dbPath: e.dbPath, dir: e.out, nowMs: now, log: e.log });
    assert.equal(r.ok, true);
    assert.equal(path.basename(r.file), "bot-2026-12-21.db");
    const copy = new DatabaseSync(r.file, { readOnly: true });
    assert.equal(copy.prepare("SELECT name FROM businesses").get().name, "Demo Kuaför");
    copy.close();
    assert.ok(e.logs.some((l) => /Yedek alındı: bot-2026-12-21\.db/.test(l)));
    // aynı gün tekrar: üzerine yazılır, hata olmaz
    assert.equal(backup.runBackup(e.db, { dbPath: e.dbPath, dir: e.out, nowMs: now + 60000 }).ok, true);
    assert.deepEqual(fs.readdirSync(e.out), ["bot-2026-12-21.db"]);
  } finally {
    e.cleanup();
  }
});

test("en yeni 14 yedek saklanır, eskiler silinir; başka dosyalara dokunulmaz", () => {
  const e = setup();
  try {
    fs.mkdirSync(e.out, { recursive: true });
    fs.writeFileSync(path.join(e.out, "notlar.txt"), "x");
    const start = localToMs(2026, 12, 1, "03:30");
    for (let i = 0; i < 20; i++) backup.runBackup(e.db, { dbPath: e.dbPath, dir: e.out, nowMs: start + i * DAY });
    const files = fs.readdirSync(e.out).filter((f) => f.endsWith(".db")).sort();
    assert.equal(files.length, 14);
    assert.equal(files[0], "bot-2026-12-07.db");
    assert.equal(files[13], "bot-2026-12-20.db");
    assert.ok(fs.existsSync(path.join(e.out, "notlar.txt")));
  } finally {
    e.cleanup();
  }
});

test(":memory: veritabanında yedek alınmaz", () => {
  const db = db_.openDb(":memory:");
  assert.deepEqual(backup.runBackup(db, { dbPath: ":memory:", dir: os.tmpdir() }), { ok: false, skipped: "memory" });
  const s = backup.createScheduler(db, { dbPath: ":memory:", dir: path.join(os.tmpdir(), "olmamali-" + process.pid) });
  assert.equal(s.startup().skipped, "memory");
  assert.equal(s.tick(), null);
  assert.equal(fs.existsSync(path.join(os.tmpdir(), "olmamali-" + process.pid)), false);
});

test("hata süreci düşürmez (yazılamayan klasör)", () => {
  const e = setup();
  try {
    const blocker = path.join(e.dir, "dosya");
    fs.writeFileSync(blocker, "x");
    const r = backup.runBackup(e.db, { dbPath: e.dbPath, dir: path.join(blocker, "alt"), nowMs: Date.now(), log: e.log });
    assert.equal(r.ok, false);
    assert.ok(e.logs.some((l) => /Yedek alınamadı/.test(l)));
  } finally {
    e.cleanup();
  }
});

test("zamanlayıcı: açılışta bugünün yedeği yoksa alır, 03:30'da günde bir kez çalışır", () => {
  const e = setup();
  try {
    const clock = { t: localToMs(2026, 12, 21, "01:00") };
    const s = backup.createScheduler(e.db, { dbPath: e.dbPath, dir: e.out, now: () => clock.t, log: e.log });
    assert.equal(s.startup().ok, true); // bugünün yedeği yoktu
    assert.ok(fs.existsSync(path.join(e.out, "bot-2026-12-21.db")));
    assert.equal(s.startup().skipped, "exists"); // yeniden başlatma: tekrar alınmaz

    assert.equal(s.tick(), null); // 01:00: henüz değil
    clock.t = localToMs(2026, 12, 21, "03:29");
    assert.equal(s.tick(), null);
    clock.t = localToMs(2026, 12, 21, "03:30");
    assert.equal(s.tick().ok, true); // gece yedeği (gün içindeki açılış yedeğinin üzerine)
    clock.t = localToMs(2026, 12, 21, "03:31");
    assert.equal(s.tick(), null); // aynı gün tekrar yok
    clock.t = localToMs(2026, 12, 22, "03:30");
    assert.equal(s.tick().ok, true);
    assert.deepEqual(fs.readdirSync(e.out).sort(), ["bot-2026-12-21.db", "bot-2026-12-22.db"]);

    // 03:30'dan sonra açılan yeni süreç, bugünün yedeği varsa o gün tekrar almaz
    const s2 = backup.createScheduler(e.db, { dbPath: e.dbPath, dir: e.out, now: () => localToMs(2026, 12, 22, "10:00") });
    assert.equal(s2.startup().skipped, "exists");
    assert.equal(s2.tick(), null);
  } finally {
    e.cleanup();
  }
});

test("BACKUP_DIR yoksa varsayılan klasör DB_PATH'in yanındaki backups", () => {
  assert.equal(backup.resolveDir("/app/data/bot.db", {}), "/app/data/backups");
  assert.equal(backup.resolveDir("/app/data/bot.db", { BACKUP_DIR: "/yedek" }), "/yedek");
});

test("silme öncesi kopyaları 30 gün saklanır, gece yedeğinde silinir; kayda yalnızca sayı yazılır", () => {
  const e = setup();
  try {
    fs.mkdirSync(e.out, { recursive: true });
    const old = "silme-oncesi-20261101-1015-7.db";
    const fresh = "silme-oncesi-20261215-0900-8.db";
    for (const f of [old, fresh, "silme-oncesi-notlar.txt"]) fs.writeFileSync(path.join(e.out, f), "x");
    backup.runBackup(e.db, { dbPath: e.dbPath, dir: e.out, nowMs: localToMs(2026, 12, 22, "03:30"), log: e.log });
    assert.ok(!fs.existsSync(path.join(e.out, old)));
    assert.ok(fs.existsSync(path.join(e.out, fresh)));
    assert.ok(fs.existsSync(path.join(e.out, "silme-oncesi-notlar.txt")));
    assert.match(e.logs.join("\n"), /silinen eski silme öncesi kopyası: 1/);
    assert.ok(!e.logs.join("\n").includes(old), "dosya adı kayda yazılmaz");
  } finally {
    e.cleanup();
  }
});
