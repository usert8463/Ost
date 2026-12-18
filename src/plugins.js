const SOURCE = "https://pastebin.com/raw/5UA0CYYR";
const MAX_BYTES = 200 * 1024;
let cache = { at: 0, data: [] };

const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

function safeUrl(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === "https:" ? u.href.slice(0, 500) : "";
  } catch {
    return "";
  }
}

/** Ne garde que des champs texte bornés et des URLs https : la source externe n'est jamais de confiance. */
export function sanitizePlugins(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 300)
    .map((p) => ({
      name: str(p?.name, 80),
      author: str(p?.author, 60),
      description: str(p?.description, 300),
      url: safeUrl(p?.url)
    }))
    .filter((p) => p.name && p.url);
}

export async function getPlugins() {
  if (Date.now() - cache.at < 5 * 60 * 1000) return cache.data;
  try {
    const r = await fetch(SOURCE, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (text.length > MAX_BYTES) throw new Error("réponse trop volumineuse");
    cache = { at: Date.now(), data: sanitizePlugins(JSON.parse(text)) };
  } catch {
    if (!cache.data.length) throw new Error("source indisponible");
    cache.at = Date.now() - 4 * 60 * 1000; // garde l'ancien cache, réessaie dans 1 min
  }
  return cache.data;
}
