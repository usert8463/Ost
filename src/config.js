const env = process.env;
const bool = (v, d = false) => (v === undefined ? d : /^(1|true|yes)$/i.test(v));
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

const encKey = (env.SESSION_ENC_KEY || "").trim();
if (!/^[0-9a-fA-F]{64}$/.test(encKey)) {
  throw new Error(
    "SESSION_ENC_KEY manquante ou invalide (64 caractères hexadécimaux requis). Génère-en une avec : npm run gen-key"
  );
}
if (!env.DATABASE_URL) {
  throw new Error("DATABASE_URL manquante : ne mets plus jamais l'URL de la base dans le code.");
}

export const config = {
  port: int(env.PORT, 8000),
  production: env.NODE_ENV === "production",
  databaseUrl: env.DATABASE_URL,
  dbSslCa: env.DB_SSL_CA || "",
  dbSslInsecure: bool(env.DB_SSL_INSECURE),
  encKey: Buffer.from(encKey, "hex"),
  sessionTtlDays: int(env.SESSION_TTL_DAYS, 7),
  trustProxy: int(env.TRUST_PROXY, 1),
  autoJoin: bool(env.AUTO_JOIN),
  // limites anti-abus
  maxJobs: int(env.MAX_JOBS, 25),
  maxJobsPerIp: int(env.MAX_JOBS_PER_IP, 2),
  jobTtlMs: int(env.JOB_TTL_MS, 4 * 60 * 1000),
  resultTtlMs: 2 * 60 * 1000,
  codeTimeoutMs: int(env.CODE_TIMEOUT_MS, 25000),
  syncDelayPairMs: int(env.SYNC_DELAY_PAIR_MS, 15000),
  syncDelayQrMs: int(env.SYNC_DELAY_QR_MS, 30000)
};
