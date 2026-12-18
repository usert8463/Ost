import express from "express";
import rateLimit from "express-rate-limit";
import { createJob, readJob, HttpError } from "./jobs.js";
import { loadSession } from "./store.js";
import { getPlugins } from "./plugins.js";

const limiter = (windowMs, limit, message, keyGenerator) =>
  rateLimit({ windowMs, limit, standardHeaders: "draft-7", legacyHeaders: false, keyGenerator, message: { error: message } });

const NUMBER_RE = /^\d{8,15}$/;

export const api = express.Router();

// Anti-CSRF : JSON obligatoire + Origin identique à l'hôte si présent
api.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin) {
    let host = "";
    try { host = new URL(origin).host; } catch {}
    if (host !== req.get("host")) return res.status(403).json({ error: "Origine refusée" });
  }
  if (req.method === "POST" && !req.is("application/json")) return res.status(415).json({ error: "JSON requis" });
  res.set("Cache-Control", "no-store");
  next();
});

const createLimit = limiter(10 * 60 * 1000, 6, "Trop de demandes. Réessaie dans quelques minutes.");
const numberLimit = limiter(60 * 60 * 1000, 3, "Trop d'essais pour ce numéro. Réessaie plus tard.", (req) => `n:${req.body?.number}`);
const pollLimit = limiter(60 * 1000, 90, "Trop de requêtes.");

api.post("/pair", (req, res, next) => {
  const number = typeof req.body?.number === "string" ? req.body.number.replace(/[\s+().-]/g, "") : "";
  if (!NUMBER_RE.test(number)) return res.status(400).json({ error: "Numéro invalide. Utilise le format international, ex. 22670000000." });
  req.body.number = number;
  next();
}, createLimit, numberLimit, async (req, res, next) => {
  try {
    const jobId = await createJob({ mode: "pair", number: req.body.number, ip: req.ip });
    res.status(201).json({ jobId, ...readJob(jobId) });
  } catch (e) { next(e); }
});

api.post("/qr", createLimit, async (req, res, next) => {
  try {
    res.status(201).json({ jobId: await createJob({ mode: "qr", ip: req.ip }) });
  } catch (e) { next(e); }
});

api.get("/jobs/:id", pollLimit, (req, res) => {
  const job = /^[A-Za-z0-9_-]{32}$/.test(req.params.id) ? readJob(req.params.id) : null;
  if (!job) return res.status(404).json({ error: "Introuvable ou expiré" });
  res.json(job);
});

api.get("/plugins", limiter(60 * 1000, 30, "Trop de requêtes."), async (req, res) => {
  try { res.set("Cache-Control", "public, max-age=300").json(await getPlugins()); }
  catch { res.status(502).json({ error: "Impossible de récupérer les plugins" }); }
});

// Endpoint consommé par le bot OVL-MD-V2 (compatibilité conservée) — anti brute-force strict
export const getsession = express.Router();
getsession.get("/", limiter(60 * 1000, 20, "Trop de requêtes."), async (req, res, next) => {
  try {
    const data = await loadSession(req.query.id);
    res.set("Cache-Control", "no-store");
    if (!data) return res.status(404).json({ error: "Session introuvable" });
    res.json(data);
  } catch (e) { next(e); }
});

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") return res.status(400).json({ error: "Requête invalide" });
  console.error("[erreur]", err?.message);
  res.status(500).json({ error: "Erreur interne" });
}
