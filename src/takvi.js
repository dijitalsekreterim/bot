// Maskot "Takvi": elle yazılmış tek satır içi SVG (kütüphane ve resim dosyası yok).
// Gövde: konuşma balonu biçiminde bir takvim; iki büyük göz, küçük ağız, anten ve durum ışığı.
// Logo sürümünde el yok; rehber sürümünde iki küçük kol var. Pozlar kök öğedeki sınıfla seçilir
// (takvi--idle, takvi--wave ...) ve yalnızca CSS transform/opacity animasyonlarıyla oynatılır.
// Hareket azaltma tercihinde tüm animasyonlar durur, maskot durağan görünür.

const NAME = "Takvi"; // Maskotun adı yalnızca burada
const PETROL = "#0E7490";
const CORAL = "#F97316";
const INK = "#12343B";

const POSES = ["idle", "point-left", "point-right", "point-up", "point-down", "wave", "thumbs-up", "check", "smile", "thinking", "celebrate"];

// Kol: omuzda (0,0) döner; aşağı sarkan çizgi ve el. Sağ kolda başparmak (yalnızca thumbs-up'ta görünür).
const arm = (side) =>
  `<g transform="translate(${side === "l" ? 19 : 101} 66)"><g class="tk-arm tk-arm-${side}">` +
  `<path d="M0 0V17" stroke="${PETROL}" stroke-width="5" stroke-linecap="round"/>` +
  `<circle cy="21" r="5.5" fill="#fff" stroke="${PETROL}" stroke-width="3"/>` +
  (side === "r" ? `<path class="tk-thumb" opacity="0" d="M0 21V29" stroke="${PETROL}" stroke-width="4" stroke-linecap="round"/>` : "") +
  `</g></g>`;

const CONFETTI = [
  [30, 18, CORAL], [52, 8, PETROL], [72, 12, "#FACC15"], [92, 20, CORAL], [16, 40, "#FACC15"], [104, 44, PETROL],
]
  .map(([x, y, c], i) => `<rect class="tk-c tk-c${i + 1}" x="${x}" y="${y}" width="5" height="5" rx="1" fill="${c}"/>`)
  .join("");

// svg({ pose, hands, size, label }) -> SVG metni. label verilirse role="img", yoksa süs olarak gizlenir.
function svg({ pose = "idle", hands = false, size = 96, label = null } = {}) {
  if (!POSES.includes(pose)) throw new Error(`bilinmeyen Takvi pozu: ${pose}`);
  const a11y = label ? `role="img" aria-label="${String(label).replace(/[&<>"']/g, "")}"` : `aria-hidden="true" focusable="false"`;
  return (
    `<svg class="takvi takvi--${pose}${hands ? " takvi--eller" : ""}" viewBox="0 0 120 120" width="${size}" height="${size}" ${a11y}>` +
    `<g class="tk-body">` +
    // anten ve durum ışığı
    `<path d="M60 22V9" stroke="${PETROL}" stroke-width="3" stroke-linecap="round"/>` +
    `<circle class="tk-light" cx="60" cy="7" r="4.5" fill="${CORAL}"/>` +
    // takvim-balon gövde
    `<path d="M34 22H86Q102 22 102 38V76Q102 92 86 92H54L34 106L38 92H34Q18 92 18 76V38Q18 22 34 22Z" fill="#fff" stroke="${PETROL}" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M34 24H86Q100 24 100 38V42H20V38Q20 24 34 24Z" fill="${PETROL}"/>` +
    // takvim halkaları
    `<rect x="38" y="16" width="6" height="14" rx="3" fill="${CORAL}"/><rect x="76" y="16" width="6" height="14" rx="3" fill="${CORAL}"/>` +
    // gözler
    `<g class="tk-eyes"><ellipse cx="46" cy="60" rx="8" ry="9.5" fill="${INK}"/><ellipse cx="74" cy="60" rx="8" ry="9.5" fill="${INK}"/>` +
    `<circle cx="49" cy="56" r="2.6" fill="#fff"/><circle cx="77" cy="56" r="2.6" fill="#fff"/></g>` +
    // yanaklar ve ağız
    `<circle cx="34" cy="74" r="4" fill="${CORAL}" opacity=".35"/><circle cx="86" cy="74" r="4" fill="${CORAL}" opacity=".35"/>` +
    `<path class="tk-mouth" d="M54 76Q60 80 66 76" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>` +
    `<path class="tk-smile" opacity="0" d="M50 74Q60 86 70 74Z" fill="${INK}"/>` +
    // düşünme noktaları ve tik
    `<g class="tk-dots" opacity="0"><circle cx="96" cy="14" r="3" fill="${PETROL}"/><circle cx="105" cy="8" r="3" fill="${PETROL}"/><circle cx="114" cy="3" r="3" fill="${PETROL}"/></g>` +
    (hands ? `<path class="tk-check" opacity="0" d="M98 96L105 103L117 88" fill="none" stroke="${PETROL}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` + arm("l") + arm("r") : "") +
    `</g>` +
    `<g class="tk-confetti" opacity="0">${CONFETTI}</g>` +
    `</svg>`
  );
}

// Gizli parçalar (gülüş, düşünme noktaları, tik, başparmak, konfeti) opacity="0" ile başlar; CSS pozu açar.
// Böylece stil yüklenmese de (ör. sitede logo, favicon) Takvi sade ve düzgün görünür.

// Maskot, tur ve "Takvi'ye sor" stilleri: /panel/static/takvi.css olarak sunulur.
// Animasyonlarda yalnızca transform ve opacity kullanılır (akıcı, düzen kaydırmaz).
const CSS = `.takvi{display:inline-block;flex:none;overflow:visible;vertical-align:middle}
.takvi *{transform-box:fill-box}
.takvi .tk-body{transform-origin:center bottom}
.takvi .tk-eyes{transform-origin:center}
.takvi .tk-arm{transform-box:view-box;transform-origin:0 0;transition:transform .35s ease}
.takvi .tk-smile,.takvi .tk-dots,.takvi .tk-check,.takvi .tk-thumb,.takvi .tk-confetti{opacity:0}
.takvi .tk-check{transform-origin:left center}
.takvi--idle .tk-body{animation:tk-float 3s ease-in-out infinite}
.takvi .tk-eyes{animation:tk-blink 4s infinite}
.takvi .tk-light{animation:tk-pulse 2s ease-in-out infinite}
.takvi--point-left .tk-arm-l{transform:rotate(90deg)}
.takvi--point-right .tk-arm-r{transform:rotate(-90deg)}
.takvi--point-up .tk-arm-r{transform:rotate(-160deg)}
.takvi--point-down .tk-arm-r{transform:rotate(-35deg)}
.takvi--point-left .tk-body,.takvi--point-right .tk-body,.takvi--point-up .tk-body,.takvi--point-down .tk-body{animation:tk-nod 1.6s ease-in-out infinite}
.takvi--wave .tk-arm-r{animation:tk-wave 1.2s ease-in-out infinite}
.takvi--thumbs-up .tk-arm-r{transform:rotate(-150deg)}
.takvi--thumbs-up .tk-thumb{opacity:1}
.takvi--thumbs-up .tk-body{animation:tk-hop .6s ease-out 1}
.takvi--check .tk-arm-r{animation:tk-write .9s ease-in-out 1 both}
.takvi--check .tk-check{animation:tk-pop .5s ease-out .5s 1 both}
.takvi--thumbs-up .tk-check,.takvi--celebrate .tk-check{opacity:1}
.takvi--smile .tk-mouth,.takvi--thumbs-up .tk-mouth,.takvi--check .tk-mouth,.takvi--celebrate .tk-mouth,.takvi--wave .tk-mouth{opacity:0}
.takvi--smile .tk-smile,.takvi--thumbs-up .tk-smile,.takvi--check .tk-smile,.takvi--celebrate .tk-smile,.takvi--wave .tk-smile{opacity:1}
.takvi--thinking .tk-dots{opacity:1}
.takvi--thinking .tk-dots circle{animation:tk-dot 1.2s ease-in-out infinite}
.takvi--thinking .tk-dots circle:nth-child(2){animation-delay:.2s}.takvi--thinking .tk-dots circle:nth-child(3){animation-delay:.4s}
.takvi--thinking .tk-eyes{transform:translateY(-3px)}
.takvi--thinking .tk-arm-r{transform:rotate(-200deg)}
.takvi--celebrate .tk-arm-l{transform:rotate(150deg)}.takvi--celebrate .tk-arm-r{transform:rotate(-150deg)}
.takvi--celebrate .tk-body{animation:tk-hop .7s ease-out 2}
.takvi--celebrate .tk-confetti{opacity:1}
.takvi--celebrate .tk-c{animation:tk-conf 1.4s ease-out both}
.takvi--celebrate .tk-c2,.takvi--celebrate .tk-c5{animation-delay:.15s}.takvi--celebrate .tk-c3,.takvi--celebrate .tk-c6{animation-delay:.3s}
@keyframes tk-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@keyframes tk-blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
@keyframes tk-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes tk-nod{0%,100%{transform:rotate(0)}50%{transform:rotate(-3deg)}}
@keyframes tk-wave{0%,100%{transform:rotate(-140deg)}50%{transform:rotate(-170deg)}}
@keyframes tk-hop{0%,100%{transform:translateY(0)}40%{transform:translateY(-8px)}}
@keyframes tk-write{0%{transform:rotate(-30deg)}50%{transform:rotate(-60deg)}100%{transform:rotate(-45deg)}}
@keyframes tk-pop{0%{opacity:0;transform:scale(.2)}70%{opacity:1;transform:scale(1.15)}100%{opacity:1;transform:scale(1)}}
@keyframes tk-dot{0%,100%{opacity:.25}50%{opacity:1}}
@keyframes tk-conf{0%{opacity:0;transform:translateY(16px)}20%{opacity:1}100%{opacity:0;transform:translateY(-14px) rotate(160deg)}}
@keyframes tk-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
/* Kurulum kartı, boş sayfa ipuçları, kutlama mesajı */
.tk-card{display:flex;gap:12px;align-items:flex-start;background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:14px;margin-bottom:12px}
.tk-card h2{margin:0 0 6px}
.tk-card ul{list-style:none;margin:6px 0 0;padding:0}
.tk-card li a{display:flex;align-items:center;min-height:44px;gap:8px}
.tk-bar{height:8px;background:#DCE7EA;border-radius:99px;overflow:hidden}
.tk-bar i{display:block;height:100%;background:#0E7490;border-radius:inherit}
.tk-empty{display:flex;gap:12px;align-items:center;background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:14px;margin-bottom:12px;color:#1F2933}
.tk-empty p{margin:0}
.tk-yay{display:flex;gap:10px;align-items:center;background:#E6F4F7;border:1px solid #9FD3DF;color:#0B5D74;border-radius:12px;padding:8px 12px;margin-bottom:12px;font-weight:600;animation:tk-in .3s ease-out both}
.tk-yay p{margin:0}
/* Takvi'ye sor (JavaScript'siz çalışır: details/summary) */
.tk-help{position:fixed;right:12px;bottom:12px;z-index:40;max-width:min(320px,calc(100vw - 24px))}
.tk-help summary{list-style:none;display:flex;align-items:center;gap:6px;min-height:44px;padding:4px 12px 4px 4px;margin-left:auto;width:max-content;background:#fff;border:1px solid #9FD3DF;border-radius:99px;box-shadow:0 2px 8px rgba(15,50,60,.15);cursor:pointer;font-weight:600;color:#0B5D74}
.tk-help summary::-webkit-details-marker{display:none}
.tk-help[open] summary{margin-bottom:8px}
.tk-help .tk-tips{background:#fff;border:1px solid #DCE7EA;border-radius:12px;padding:12px;box-shadow:0 4px 16px rgba(15,50,60,.18)}
.tk-help .tk-tips p{margin:0 0 8px}
.tk-help form{margin:0}
.tk-help button,.tk-bubble button,.tk-bubble a{min-height:44px;min-width:44px}
.tk-help summary:focus-visible,.tk-help button:focus-visible,.tk-bubble button:focus-visible,.tk-bubble a:focus-visible{outline:3px solid #F97316;outline-offset:2px}
/* Spot ışıklı tur (rehber.js ekler) */
.tk-tour{position:fixed;inset:0;z-index:50}
.tk-spot{position:fixed;border-radius:12px;box-shadow:0 0 0 9999px rgba(10,30,36,.62);pointer-events:none;transition:transform .3s ease,opacity .3s ease}
.tk-spot.tk-none{opacity:0}
.tk-tour .tk-dim{position:fixed;inset:0;background:rgba(10,30,36,.62)}
.tk-guide{position:fixed;display:flex;gap:8px;align-items:flex-end;max-width:min(420px,calc(100vw - 16px));animation:tk-in .25s ease-out both}
.tk-guide.tk-flip{flex-direction:row-reverse}
.tk-bubble{background:#fff;color:#1F2933;border-radius:16px;padding:14px;box-shadow:0 6px 24px rgba(0,0,0,.25);flex:1;min-width:0}
.tk-bubble h2{margin:0 0 6px;font-size:17px;color:#0B5D74}
.tk-bubble p{margin:0 0 10px}
.tk-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between}
.tk-prog{display:flex;gap:4px;align-items:center;font-size:13px;color:#52606D}
.tk-prog i{width:8px;height:8px;border-radius:50%;background:#BCCCD1}
.tk-prog i.on{background:#0E7490}
.tk-btns{display:flex;gap:6px;flex-wrap:wrap}
.tk-bubble .btn{padding:10px 14px}
.tk-skip{background:none;border:0;color:#0E7490;text-decoration:underline;font:inherit;cursor:pointer}
@media (max-width:520px){.tk-guide{left:8px!important;right:8px!important;max-width:none}}
@media (prefers-reduced-motion: reduce){.takvi *,.tk-yay,.tk-guide,.tk-spot{animation:none!important;transition:none!important}.takvi--check .tk-check{opacity:1}.takvi--celebrate .tk-confetti{opacity:0}}`;

module.exports = { NAME, POSES, svg, CSS, PETROL, CORAL };
