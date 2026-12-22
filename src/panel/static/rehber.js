// Takvi kurulum turu: spot ışıklı adım adım rehber. Panelden ayrı dosya olarak sunulur (CSP: satır içi betik yok).
// Yapılandırma sunucunun ürettiği <div id="takvi-rehber" data-config="..."> öğesinden okunur.
// JavaScript kapalıysa panel aynen çalışır; "Takvi'ye sor" kutusu ve kurulum kartı JS gerektirmez.
(function () {
  "use strict";
  var holder = document.getElementById("takvi-rehber");
  var tpl = document.getElementById("takvi-svg");
  if (!holder || !tpl) return;
  var cfg;
  try { cfg = JSON.parse(holder.getAttribute("data-config") || "{}"); } catch (e) { return; }
  if (!cfg.steps || !cfg.steps.length) return;
  var csrfInput = document.querySelector('input[name="csrf"]');
  var csrf = csrfInput ? csrfInput.value : "";
  var L = cfg.labels || {};
  var total = cfg.steps.length;
  var tour = null, spot = null, guide = null, bubble = null, live = null, mascot = null, lastFocus = null, current = 0, greeted = false;

  function save(islem, adim) {
    if (!csrf || !window.fetch) return;
    var body = "csrf=" + encodeURIComponent(csrf) + "&islem=" + encodeURIComponent(islem) + "&adim=" + encodeURIComponent(String(adim));
    fetch("/panel/rehber", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Takvi": "1" }, body: body }).catch(function () {});
  }

  function findTarget(step) {
    var list = step.target || [];
    for (var i = 0; i < list.length; i++) {
      var el = document.querySelector(list[i]);
      if (el && el.getClientRects().length) return el;
    }
    return null;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, cls, fn) {
    var b = el("button", cls, label);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  }

  function setPose(pose) {
    var svg = mascot && mascot.querySelector("svg");
    if (!svg) return;
    var keep = [];
    svg.getAttribute("class").split(/\s+/).forEach(function (c) { if (c.indexOf("takvi--") !== 0 || c === "takvi--eller") keep.push(c); });
    keep.push("takvi--" + pose);
    svg.setAttribute("class", keep.join(" "));
  }

  function build() {
    tour = el("div", "tk-tour");
    tour.setAttribute("role", "dialog");
    tour.setAttribute("aria-modal", "true");
    tour.setAttribute("aria-labelledby", "tk-title");
    spot = el("div", "tk-spot");
    guide = el("div", "tk-guide");
    mascot = el("div", "tk-mascot");
    mascot.appendChild(document.importNode(tpl.content, true));
    bubble = el("div", "tk-bubble");
    bubble.tabIndex = -1;
    live = el("div", "hp");
    live.setAttribute("aria-live", "polite");
    guide.appendChild(mascot);
    guide.appendChild(bubble);
    tour.appendChild(spot);
    tour.appendChild(guide);
    tour.appendChild(live);
    tour.addEventListener("keydown", onKey);
    document.body.appendChild(tour);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { passive: true });
  }

  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); skip(); return; }
    if (e.key !== "Tab") return;
    var f = bubble.querySelectorAll("button, a[href]");
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  // Balonu ve Takvi'yi hedefin yanına yerleştirir; hedef sağdaysa Takvi solda durup sağı gösterir (yön kendiliğinden değişir)
  function place() {
    if (!tour) return;
    var target = findTarget(cfg.steps[current]);
    var vw = window.innerWidth, vh = window.innerHeight;
    var gw = Math.min(420, vw - 16);
    var gh = guide.offsetHeight || 200;
    if (!target) {
      spot.classList.add("tk-none");
      guide.classList.remove("tk-flip");
      guide.style.left = Math.max(8, (vw - gw) / 2) + "px";
      guide.style.top = Math.max(8, (vh - gh) / 2) + "px";
      setPose(current === 0 && !greeted ? "wave" : "smile");
      return;
    }
    var r = target.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh) { target.scrollIntoView({ block: "center" }); r = target.getBoundingClientRect(); }
    spot.classList.remove("tk-none");
    spot.style.left = r.left - 6 + "px";
    spot.style.top = r.top - 6 + "px";
    spot.style.width = r.width + 12 + "px";
    spot.style.height = r.height + 12 + "px";
    var below = r.bottom + gh + 16 < vh;
    var top = below ? r.bottom + 12 : Math.max(8, r.top - gh - 12);
    var center = r.left + r.width / 2;
    var onRight = center > vw / 2;
    var left = onRight ? Math.max(8, Math.min(r.right - gw, vw - gw - 8)) : Math.min(Math.max(8, r.left), vw - gw - 8);
    guide.style.left = left + "px";
    guide.style.top = top + "px";
    // Takvi hedefe yakın tarafta durur; hedef üstteyse yukarıyı, sağdaysa sağı gösterir
    guide.classList.toggle("tk-flip", onRight);
    setPose(below ? "point-up" : "point-down");
  }

  function render() {
    var step = cfg.steps[current];
    var target = findTarget(step);
    bubble.textContent = "";
    var h = el("h2", null, step.title);
    h.id = "tk-title";
    bubble.appendChild(h);
    if (current === 0 && !greeted && cfg.greeting) bubble.appendChild(el("p", null, cfg.greeting));
    bubble.appendChild(el("p", null, step.done ? step.text + " ✓" : step.text));
    if (!target && step.href) {
      var a = el("a", "btn sm", L.go || "Sayfaya git");
      a.href = step.href + "?rehber=" + (current + 1);
      bubble.appendChild(a);
    }
    var row = el("div", "tk-row");
    var prog = el("div", "tk-prog");
    for (var i = 0; i < total; i++) prog.appendChild(el("i", i === current ? "on" : null));
    prog.appendChild(el("span", null, current + 1 + " / " + total));
    row.appendChild(prog);
    var btns = el("div", "tk-btns");
    if (current > 0) btns.appendChild(button(L.back || "Geri", "btn ghost sm", back));
    btns.appendChild(button(current === total - 1 ? L.finish || "Bitir" : L.next || "İleri", "btn sm", next));
    row.appendChild(btns);
    bubble.appendChild(row);
    bubble.appendChild(button(L.skip || "Şimdilik geç", "tk-skip", skip));
    live.textContent = current + 1 + " / " + total + ": " + step.title;
    place();
    bubble.focus();
  }

  function open(step) {
    if (tour) return;
    lastFocus = document.activeElement;
    current = Math.max(0, Math.min(total - 1, step || 0));
    build();
    render();
    greeted = true;
    save("ilerle", current);
  }

  function close() {
    if (!tour) return;
    window.removeEventListener("resize", place);
    window.removeEventListener("scroll", place);
    tour.parentNode.removeChild(tour);
    tour = null;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function next() {
    if (current === total - 1) {
      save("bitir", current);
      setPose("celebrate");
      bubble.textContent = "";
      bubble.appendChild(el("h2", null, cfg.final || ""));
      live.textContent = cfg.final || "";
      var ok = button(L.close || "Kapat", "btn sm", close);
      bubble.appendChild(ok);
      ok.focus();
      return;
    }
    current++;
    save("ilerle", current);
    render();
  }
  function back() { if (current > 0) { current--; save("geri", current); render(); } }
  function skip() { save("gec", current); close(); }

  // ?rehber=N (1'den başlar): "Rehberi tekrar başlat" ya da "Sayfaya git" sonrası
  var m = /[?&]rehber=(\d{1,2})(?:&|$)/.exec(location.search);
  if (m) open(Number(m[1]) - 1);
  else if (cfg.auto) open(cfg.step || 0);

  // "Takvi'ye sor" içindeki düğme JavaScript açıkken sayfayı yenilemeden turu başlatır
  var restart = document.querySelector("[data-takvi-restart]");
  if (restart) restart.addEventListener("submit", function (e) {
    e.preventDefault();
    var d = restart.closest("details");
    if (d) d.open = false;
    save("sifirla", 0);
    greeted = false;
    open(0);
  });
})();
