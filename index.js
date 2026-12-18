import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./src/config.js";
import { initStore, purgeExpired } from "./src/store.js";
import { initJobs, shutdownJobs, activeJobs } from "./src/jobs.js";
import { api, getsession, errorHandler } from "./src/routes.js";

const root = path.dirname(fileURLToPath(import.meta.url));

export async function createApp() {
  await initStore();
  await initJobs();

  const app = express();
  app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          manifestSrc: ["'self'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.production ? [] : null
        }
      },
      crossOriginEmbedderPolicy: true,
      referrerPolicy: { policy: "no-referrer" }
    })
  );
  app.use(express.json({ limit: "2kb" }));

  app.get("/healthz", (req, res) => res.json({ ok: true, jobs: activeJobs() }));
  app.use("/api", api);
  app.use("/getsession", getsession);

  // anciennes URLs de pages
  const legacy = { "/pair": "pair", "/qrcode": "qr", "/plugin": "plugins" };
  for (const [from, tab] of Object.entries(legacy)) app.get(from, (req, res) => res.redirect(301, `/#${tab}`));

  app.use(express.static(path.join(root, "public"), { dotfiles: "ignore", maxAge: "1h", index: "index.html" }));
  app.use((req, res) => res.status(404).json({ error: "Introuvable" }));
  app.use(errorHandler);
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e?.message));
  const app = await createApp();
  purgeExpired().catch(() => {});
  setInterval(() => purgeExpired().catch(() => {}), 60 * 60 * 1000).unref();
  const server = app.listen(config.port, () => console.log(`Serveur lancé sur le port ${config.port}`));
  const stop = async () => { await shutdownJobs(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
