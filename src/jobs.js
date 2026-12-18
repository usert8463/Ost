import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import QRCode from "qrcode";
import {
  makeWASocket,
  delay,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  Browsers,
  jidDecode
} from "@whiskeysockets/baileys";
import { config } from "./config.js";
import { saveSession } from "./store.js";
import { WELCOME, WELCOME_IMAGE } from "./messages.js";

const AUTH_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "auth");
const logger = pino({ level: "silent" });
const log = pino({ level: process.env.LOG_LEVEL || "info", redact: ["number", "sessionId"] });

const jobs = new Map(); // jobId (secret, 192 bits) -> job
const perIp = new Map();
const RETRY = [DisconnectReason.connectionLost, DisconnectReason.connectionClosed, DisconnectReason.restartRequired];

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function initJobs() {
  await fs.rm(AUTH_DIR, { recursive: true, force: true }); // purge des restes d'un crash
  await fs.mkdir(AUTH_DIR, { recursive: true, mode: 0o700 });
  setInterval(sweep, 15000).unref();
}

export const activeJobs = () => jobs.size;

const decodeJid = (jid) => {
  const d = jid && jidDecode(jid);
  return d?.user && d?.server ? `${d.user}@${d.server}` : jid;
};

async function release(job) {
  if (job.released) return;
  job.released = true;
  perIp.set(job.ip, Math.max(0, (perIp.get(job.ip) || 1) - 1));
  try { job.sock?.end(undefined); } catch {}
  await fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
}

async function finish(job, status, extra = {}) {
  if (job.status === "done" || job.status === "failed") return;
  Object.assign(job, extra, { status, deadline: Date.now() + config.resultTtlMs });
  job.resolveCode?.(null);
  await release(job);
}

const fail = (job, error) => finish(job, "failed", { error });

function sweep() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now < job.deadline) continue;
    if (job.status !== "done" && job.status !== "failed") {
      fail(job, "Délai dépassé, recommence.");
    } else {
      job.sessionId = undefined;
      jobs.delete(id);
    }
  }
}

export async function shutdownJobs() {
  await Promise.all([...jobs.values()].map(release));
  jobs.clear();
}

/** mode: "pair" (numéro requis) ou "qr" */
export async function createJob({ mode, number, ip }) {
  if (jobs.size >= config.maxJobs) throw new HttpError(503, "Le service est très sollicité, réessaie dans une minute.");
  if ((perIp.get(ip) || 0) >= config.maxJobsPerIp) throw new HttpError(429, "Une connexion est déjà en cours depuis ton adresse.");

  const id = crypto.randomBytes(24).toString("base64url");
  const job = {
    id, mode, number, ip,
    dir: path.join(AUTH_DIR, crypto.randomUUID()),
    status: "starting",
    deadline: Date.now() + config.jobTtlMs,
    attempts: 0
  };
  jobs.set(id, job);
  perIp.set(ip, (perIp.get(ip) || 0) + 1);
  await fs.mkdir(job.dir, { recursive: true, mode: 0o700 });

  const codeReady = new Promise((res) => (job.resolveCode = res));
  connect(job).catch((e) => { log.error({ err: e.message }, "connect"); fail(job, "Erreur de connexion à WhatsApp."); });

  if (mode === "pair") {
    const code = await Promise.race([codeReady, delay(config.codeTimeoutMs).then(() => null)]);
    if (!code) {
      await fail(job, job.error || "Impossible de générer le code. Vérifie le numéro (format international).");
      jobs.delete(id);
      throw new HttpError(502, job.error);
    }
  }
  return id;
}

/** Vue publique d'un job. Le résultat final n'est lisible qu'UNE fois. */
export function readJob(id) {
  const job = typeof id === "string" ? jobs.get(id) : null;
  if (!job) return null;
  const out = { status: job.status };
  if (job.status === "pairing") out.code = job.code;
  if (job.status === "qr") out.qr = job.qr;
  if (job.status === "failed") { out.error = job.error; jobs.delete(id); }
  if (job.status === "done") { out.sessionId = job.sessionId; job.sessionId = undefined; jobs.delete(id); }
  return out;
}

async function connect(job) {
  const { state, saveCreds } = await useMultiFileAuthState(job.dir);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    logger,
    browser: Browsers.ubuntu("Chrome"),
    markOnlineOnConnect: true
  });
  job.sock = sock;

  sock.ev.on("creds.update", () => { if (!job.released) saveCreds().catch(() => {}); });

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (job.released) return;
    try {
      if (qr && job.mode === "qr" && !job.opened) {
        job.qr = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
        job.status = "qr";
      }
      if (connection === "open" && !job.opened) await onOpen(job, sock);
      if (connection === "close" && !job.opened) {
        const reason = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
        if (RETRY.includes(reason) && job.attempts++ < 5) {
          try { sock.end(undefined); } catch {}
          await connect(job);
        } else {
          await fail(job, "Connexion interrompue ou délai dépassé. Recommence.");
        }
      }
    } catch (e) {
      log.error({ err: e.message }, "connection.update");
      await fail(job, "Une erreur est survenue. Recommence.");
    }
  });

  if (job.mode === "pair" && !sock.authState.creds.registered && !job.codeRequested) {
    job.codeRequested = true;
    await delay(1500);
    job.code = await sock.requestPairingCode(job.number);
    job.status = "pairing";
    job.resolveCode(job.code);
  }
}

async function readAuthDir(dir) {
  let creds = {};
  const keys = {};
  for (const file of await fs.readdir(dir)) {
    if (!file.endsWith(".json")) continue;
    let json;
    try {
      const raw = await fs.readFile(path.join(dir, file), "utf8");
      if (!raw.trim()) continue;
      json = JSON.parse(raw);
    } catch { continue; }
    const name = file.slice(0, -5);
    if (name === "creds") creds = json;
    else if (!name.startsWith("pre-key-") && !name.startsWith("session-")) keys[name] = json;
  }
  return { creds, keys };
}

async function onOpen(job, sock) {
  job.opened = true;
  job.status = "connecting";
  await delay(job.mode === "pair" ? config.syncDelayPairMs : config.syncDelayQrMs); // laisse WhatsApp finir la synchro des clés

  const { creds, keys } = await readAuthDir(job.dir);
  if (!creds.registered) throw new Error("creds incomplètes");
  const sessionId = await saveSession(creds, keys);

  const me = decodeJid(sock.user.id);
  try {
    await sock.sendMessage(me, { image: { url: WELCOME_IMAGE }, caption: WELCOME });
  } catch {
    await sock.sendMessage(me, { text: WELCOME }).catch(() => {});
  }
  await delay(3000);
  await sock.sendMessage(me, { text: sessionId }).catch(() => {});
  await delay(3000);

  if (config.autoJoin) {
    try {
      try { await sock.groupAcceptInvite("HzhikAmOuYhFXGLmcyMo62"); }
      catch { await sock.groupAcceptInvite("BP1oOMh0QvR7H3vvO9bRYK"); }
      await delay(3000);
      await sock.groupAcceptInvite("FsZA4uEnjhk1jW58190utI");
      await delay(3000);
      await sock.newsletterFollow("120363371282577847@newsletter");
    } catch {}
  }
  await finish(job, "done", { sessionId });
}
