import crypto from "node:crypto";
import { Sequelize, DataTypes, Op } from "sequelize";
import { config } from "./config.js";

const isPg = /^postgres/i.test(config.databaseUrl);

function sslOptions() {
  if (!isPg) return {};
  if (config.dbSslInsecure) return { ssl: { require: true, rejectUnauthorized: false } };
  const ssl = { require: true, rejectUnauthorized: true };
  if (config.dbSslCa) ssl.ca = config.dbSslCa.replace(/\\n/g, "\n");
  return { ssl };
}

export const sequelize = new Sequelize(config.databaseUrl, {
  logging: false,
  dialectOptions: sslOptions(),
  pool: { max: 5, idle: 10000 }
});

const Session = sequelize.define(
  "Session",
  {
    id: { type: DataTypes.STRING, primaryKey: true },
    content: { type: DataTypes.TEXT, allowNull: false },
    keys: { type: DataTypes.TEXT, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false } // date du dernier usage
  },
  { tableName: "sessions", timestamps: false }
);

export async function initStore() {
  await Session.sync();
}

/* ---------- Chiffrement au repos : AES-256-GCM, lié à l'ID de session (AAD) ---------- */
const PREFIX = "v1:";

export function encrypt(plain, id) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", config.encKey, iv);
  c.setAAD(Buffer.from(id));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return PREFIX + [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(":");
}

export function decrypt(blob, id) {
  if (!blob.startsWith(PREFIX)) return blob; // anciennes sessions (avant chiffrement)
  const [iv, tag, ct] = blob.slice(PREFIX.length).split(":").map((s) => Buffer.from(s, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", config.encKey, iv);
  d.setAAD(Buffer.from(id));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

/* ---------- ID de session : CSPRNG, ~143 bits, base62 sans biais ---------- */
const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const SESSION_ID_RE = /^Ovl-MD_[A-Za-z0-9]{8,64}_SESSION-ID$/;

function randomBase62(len) {
  let out = "";
  while (out.length < len) {
    for (const b of crypto.randomBytes(len * 2)) {
      if (b < 248 && out.length < len) out += B62[b % 62]; // 248 = 62*4 → pas de biais modulo
    }
  }
  return out;
}

export async function saveSession(creds, keys) {
  for (let i = 0; i < 5; i++) {
    const id = `Ovl-MD_${randomBase62(24)}_SESSION-ID`;
    if (await Session.findByPk(id)) continue;
    await Session.create({
      id,
      content: encrypt(JSON.stringify(creds), id),
      keys: encrypt(JSON.stringify(keys), id),
      createdAt: new Date()
    });
    return id;
  }
  throw new Error("Impossible de générer un ID unique");
}

export async function loadSession(id) {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) return null;
  const row = await Session.findByPk(id);
  if (!row) return null;
  try {
    const data = { creds: JSON.parse(decrypt(row.content, id)), keys: JSON.parse(decrypt(row.keys, id)) };
    Session.update({ createdAt: new Date() }, { where: { id } }).catch(() => {});
    return data;
  } catch {
    return null; // donnée corrompue ou falsifiée
  }
}

export async function purgeExpired() {
  const limit = new Date(Date.now() - config.sessionTtlDays * 86400000);
  return Session.destroy({ where: { createdAt: { [Op.lt]: limit } } });
}

export async function rawRow(id) {
  return Session.findByPk(id, { raw: true });
}
