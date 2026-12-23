// server.js uçtan uca: geçersiz istek adresi süreci düşürmemeli; /health ve panel çalışmalı.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function raw(port, target) {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.end(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let out = "";
    sock.on("data", (d) => (out += d));
    sock.on("end", () => resolve(out));
    sock.on("error", (e) => resolve("ERR " + e.code));
  });
}

test("server.js: geçersiz istek adresi süreci düşürmez", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-server-test-"));
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(port), DB_PATH: path.join(dir, "t.db"), DEMO_PHONE_NUMBER_ID: "123", WHATSAPP_TOKEN: "", PAYTR_MERCHANT_ID: "", PAYTR_MERCHANT_KEY: "", PAYTR_MERCHANT_SALT: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let exited = false;
  child.on("exit", () => (exited = true));
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("sunucu başlamadı")), 10000);
      child.stdout.on("data", (d) => { if (String(d).includes("portunda")) { clearTimeout(t); resolve(); } });
    });
    for (const target of ["//a:99999/", "//a:99999/panel/giris", "//[", "//%"]) {
      const r = await raw(port, target);
      assert.ok(!r.startsWith("HTTP/1.1 5"), `${target}: ${r.slice(0, 40)}`);
    }
    assert.match(await raw(port, "/health"), /^HTTP\/1\.1 200/);
    assert.match(await raw(port, "/panel/giris"), /^HTTP\/1\.1 200/);
    assert.match(await raw(port, "/odeme/paytr/bildirim"), /^HTTP\/1\.1 404/); // PAYTR_* yokken özellik kapalı
    assert.equal(exited, false);
  } finally {
    child.kill();
    await new Promise((r) => (exited ? r() : child.on("exit", r)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
