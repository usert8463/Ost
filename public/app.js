"use strict";
/* Aucune insertion HTML : tout passe par textContent / createElement (anti-XSS). */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}
const clear = (el) => el.replaceChildren();

/* ---------- onglets ---------- */
const TABS = ["pair", "qr", "plugins"];
let pluginsLoaded = false;
function selectTab(name, focus) {
  if (!TABS.includes(name)) name = "pair";
  for (const t of TABS) {
    const on = t === name;
    const tab = $("tab-" + t);
    tab.setAttribute("aria-selected", on);
    tab.tabIndex = on ? 0 : -1;
    $("panel-" + t).hidden = !on;
    if (on && focus) tab.focus();
  }
  if (name === "plugins" && !pluginsLoaded) loadPlugins();
  history.replaceState(null, "", "#" + name);
}
TABS.forEach((t, i) => {
  $("tab-" + t).addEventListener("click", () => selectTab(t));
  $("tab-" + t).addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (d) selectTab(TABS[(i + d + TABS.length) % TABS.length], true);
  });
});
addEventListener("hashchange", () => selectTab(location.hash.slice(1)));

/* ---------- API ---------- */
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "Erreur serveur"), { status: r.status });
  return data;
}

let current = { cancel: false };
async function poll(jobId, onUpdate) {
  const run = (current = { cancel: false });
  const end = Date.now() + 5 * 60 * 1000;
  while (Date.now() < end && !run.cancel) {
    await sleep(2000);
    if (run.cancel) return null;
    try {
      const j = await api("/api/jobs/" + encodeURIComponent(jobId));
      onUpdate(j);
      if (j.status === "done" || j.status === "failed") return j;
    } catch (e) {
      if (e.status === 404) throw new Error("La demande a expiré. Recommence.");
    }
  }
  if (!run.cancel) throw new Error("Délai dépassé. Recommence.");
  return null;
}

/* ---------- affichage ---------- */
const status = (text, kind = "live") => h("p", { class: "status" }, h("span", { class: "dot " + kind }), h("span", { text }));

function copyButton(getText) {
  const b = h("button", { class: "ghost", type: "button", text: "Copier" });
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(getText()); b.textContent = "Copié ✓"; }
    catch { b.textContent = "Sélectionne et copie à la main"; }
    setTimeout(() => (b.textContent = "Copier"), 2000);
  });
  return b;
}

function showResult(out, sessionId) {
  clear(out);
  out.append(h("div", { class: "result" },
    h("strong", { text: "Connecté. Voici ta Session ID :" }),
    h("div", { class: "sid", text: sessionId }),
    h("div", { class: "actions" }, copyButton(() => sessionId)),
    h("p", { class: "note", text: "Elle t’a aussi été envoyée sur WhatsApp, dans ta conversation avec toi-même. Ne la partage avec personne." })
  ));
}

function showError(out, msg) {
  clear(out);
  out.append(h("p", { class: "err", role: "alert", text: msg }));
}

/* ---------- code de pairage ---------- */
function ticket(code) {
  const chars = code.replace(/[^A-Z0-9]/gi, "").toUpperCase().split("");
  const tiles = chars.map((c, i) => h("span", { class: "tile" + (i === 3 ? " gap" : ""), text: c }));
  return h("div", { class: "ticket" },
    h("div", { class: "tiles", "aria-label": "Code " + chars.join(" ") }, tiles),
    h("div", { class: "tear" }),
    h("ol", {},
      h("li", {}, "Ouvre WhatsApp, puis ", h("b", { text: "Paramètres → Appareils connectés" }), "."),
      h("li", {}, h("b", { text: "Connecter un appareil" }), ", puis ", h("b", { text: "Lier avec le numéro de téléphone" }), "."),
      h("li", { text: "Saisis les 8 caractères ci-dessus." })
    )
  );
}

$("pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("pair-out"), btn = e.submitter || e.target.querySelector("button");
  const number = $("number").value;
  if (number.replace(/\D/g, "").length < 8) return showError(out, "Entre un numéro valide avec l’indicatif, ex. 22670000000.");
  current.cancel = true;
  btn.disabled = true;
  clear(out);
  out.append(status("Génération du code…"));
  try {
    const job = await api("/api/pair", { number });
    clear(out);
    const live = h("div", {}, status("En attente de ta saisie sur le téléphone…"));
    out.append(ticket(job.code), live);
    const res = await poll(job.jobId, (j) => {
      if (j.status === "connecting") live.replaceChildren(status("Code accepté, synchronisation en cours (environ 20 secondes)…"));
    });
    if (!res) return;
    if (res.status === "done") showResult(out, res.sessionId);
    else showError(out, res.error || "Échec de la connexion.");
  } catch (err) {
    showError(out, err.message);
  } finally {
    btn.disabled = false;
  }
});

/* ---------- QR code ---------- */
$("qr-start").addEventListener("click", async (e) => {
  const out = $("qr-out"), btn = e.currentTarget;
  current.cancel = true;
  btn.disabled = true;
  clear(out);
  out.append(status("Préparation du QR code…"));
  try {
    const { jobId } = await api("/api/qr", {});
    const img = h("img", { alt: "QR code à scanner avec WhatsApp", width: "280", height: "280" });
    const box = h("div", { class: "qrbox" }, h("span", { text: "Chargement…" }));
    const live = h("div", {}, status("En attente du scan…"));
    let shown = false;
    clear(out);
    out.append(box, live);
    const res = await poll(jobId, (j) => {
      if (j.status === "qr" && j.qr && j.qr.startsWith("data:image/png;base64,")) {
        img.src = j.qr;
        if (!shown) { box.replaceChildren(img); shown = true; }
      }
      if (j.status === "connecting") {
        box.remove();
        live.replaceChildren(status("Scan réussi, synchronisation en cours (environ 30 secondes)…"));
      }
    });
    if (!res) return;
    if (res.status === "done") showResult(out, res.sessionId);
    else showError(out, res.error || "Échec de la connexion.");
  } catch (err) {
    showError(out, err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Nouveau QR code";
  }
});

/* ---------- plugins ---------- */
async function loadPlugins() {
  const list = $("plugin-list");
  list.replaceChildren(h("li", { text: "Chargement des plugins…" }));
  try {
    const plugins = await api("/api/plugins");
    pluginsLoaded = true;
    list.replaceChildren(...plugins.map((p) => {
      const verified = p.author.toLowerCase() === "ainz";
      const cmd = p.url;
      const copy = copyButton(() => cmd);
      return h("li", {},
        h("h3", { text: p.name }),
        h("span", { class: "by" }, "par " + (p.author || "inconnu"), verified ? h("img", { src: "/img/badge.png", alt: "Auteur vérifié", width: "15", height: "15" }) : null),
        h("p", { text: p.description || "Aucune description." }),
        h("div", { class: "acts" }, copy, h("a", { href: p.url, target: "_blank", rel: "noopener noreferrer", text: "Voir le code" }))
      );
    }));
    if (!plugins.length) list.replaceChildren(h("li", { text: "Aucun plugin pour le moment." }));
  } catch {
    list.replaceChildren(h("li", { class: "err", text: "Impossible de charger les plugins. Réessaie plus tard." }));
  }
}

selectTab(location.hash.slice(1));
