// Paneli "Ana ekrana ekle" ile uygulama gibi açmak için: manifest, hizmet çalışanı (service worker), çevrimdışı sayfa
// ve simgeler. Simgeler paket ya da ikili dosya olmadan, Node'un zlib modülüyle PNG olarak bellekte üretilir.
// Hizmet çalışanı panel sayfalarını önbelleğe almaz (kişisel veri); yalnızca bağlantı yokken çevrimdışı sayfasını gösterir.
// Web Push bu sürümde yok (README).
const zlib = require("zlib");

const THEME = "#0E7490";

// ---- PNG
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Simge: deniz mavisi zemin üzerinde beyaz takvim yaprağı (üst şerit, halkalar, gün kareleri)
function iconPixel(maskable) {
  const T = [14, 116, 144, 255], W = [255, 255, 255, 255], N = [0, 0, 0, 0];
  const inRound = (x, y, x0, y0, x1, y1, r) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const pad = maskable ? 0.12 : 0; // maskelenebilir simgede kenar güvenli alanı
  const s = (v) => pad + v * (1 - 2 * pad);
  return (x, y) => {
    if (!maskable && !inRound(x, y, 0, 0, 1, 1, 0.22)) return N;
    // takvim yaprağı
    const x0 = s(0.2), x1 = s(0.8), y0 = s(0.26), y1 = s(0.8);
    if (inRound(x, y, x0, y0, x1, y1, 0.05)) {
      if (y < s(0.4)) return W; // üst şerit
      // 3x2 gün karesi
      const gx = (x - s(0.27)) / ((s(0.73) - s(0.27)) / 3), gy = (y - s(0.47)) / ((s(0.74) - s(0.47)) / 2);
      if (gx >= 0 && gx < 3 && gy >= 0 && gy < 2 && gx % 1 < 0.6 && gy % 1 < 0.6) return T;
      return W;
    }
    // halkalar
    if ((inRound(x, y, s(0.33), s(0.18), s(0.39), s(0.33), 0.03) || inRound(x, y, s(0.61), s(0.18), s(0.67), s(0.33), 0.03))) return W;
    return T;
  };
}
const ICONS = {};
function icon(name) {
  if (!ICONS[name]) {
    const size = name === "ikon-192.png" ? 192 : name === "apple-touch-icon.png" ? 180 : 512;
    ICONS[name] = encodePng(size, iconPixel(name === "ikon-maskable-512.png"));
  }
  return ICONS[name];
}

const MANIFEST = JSON.stringify({
  name: "Dijital Sekreterim Panel",
  short_name: "Sekreterim",
  description: "Randevularınızı ve takviminizi yönetin.",
  lang: "tr",
  dir: "ltr",
  start_url: "/panel/randevular",
  scope: "/panel/",
  display: "standalone",
  background_color: "#FFFFFF",
  theme_color: THEME,
  icons: [
    { src: "/panel/static/ikon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/panel/static/ikon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/panel/static/ikon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});

const SW = `// Dijital Sekreterim panel hizmet çalışanı: yalnızca çevrimdışı sayfasını saklar; panel sayfaları önbelleğe alınmaz.
const ONBELLEK = "ds-panel-v1";
const CEVRIMDISI = "/panel/cevrimdisi";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(ONBELLEK).then((c) => c.add(CEVRIMDISI)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== ONBELLEK).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return; // yalnızca sayfa geçişleri; diğer istekler olduğu gibi
  e.respondWith(fetch(e.request).catch(() => caches.match(CEVRIMDISI)));
});
`;

const REGISTER = `// Paneli ana ekrana eklenebilir yapan hizmet çalışanını kaydeder (destek yoksa hiçbir şey yapmaz)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("/panel/sw.js", { scope: "/panel/" }).catch(function () {});
  });
}
`;

const OFFLINE = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${THEME}"><title>Bağlantı yok · Dijital Sekreterim</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;padding:32px 20px;color:#0F172A;text-align:center}h1{font-size:22px}a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:10px;background:${THEME};color:#fff;text-decoration:none;font-weight:600}</style></head>
<body><h1>İnternet bağlantısı yok</h1><p>Bağlantınız gelince sayfayı yenileyin. Randevularınız güvende; bot WhatsApp'ta çalışmaya devam ediyor.</p><a href="/panel/randevular">Tekrar dene</a></body></html>`;

// Public adresler: [içerik türü, gövde, ek başlıklar]
function serve(path) {
  if (path === "/panel/manifest.webmanifest") return { type: "application/manifest+json; charset=utf-8", body: MANIFEST, headers: { "Cache-Control": "public, max-age=3600" } };
  if (path === "/panel/sw.js") return { type: "text/javascript; charset=utf-8", body: SW, headers: { "Cache-Control": "no-cache", "Service-Worker-Allowed": "/panel/" } };
  if (path === "/panel/cevrimdisi") return { type: "text/html; charset=utf-8", body: OFFLINE, headers: { "Cache-Control": "no-cache" } };
  if (path === "/panel/static/pwa.js") return { type: "text/javascript; charset=utf-8", body: REGISTER, headers: { "Cache-Control": "public, max-age=3600" } };
  const m = /^\/panel\/static\/(ikon-192\.png|ikon-512\.png|ikon-maskable-512\.png|apple-touch-icon\.png)$/.exec(path);
  if (m) return { type: "image/png", body: icon(m[1]), headers: { "Cache-Control": "public, max-age=86400" } };
  return null;
}

// Her sayfanın <head> bölümüne eklenen satırlar
const HEAD = `<link rel="manifest" href="/panel/manifest.webmanifest"><meta name="theme-color" content="${THEME}"><link rel="apple-touch-icon" href="/panel/static/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Sekreterim">`;

module.exports = { serve, HEAD, encodePng, crc32, icon, MANIFEST };
