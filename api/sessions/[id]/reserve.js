import {
  cors,
  ensureSeeded,
  kvConfigured,
  notConfigured,
  randomUUID,
  readBody,
  readJson,
  writeJson,
} from "../../_workspace.js";

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "method_not_allowed" });
  const id = String(req.query?.id || "");
  if (!kvConfigured()) return notConfigured(res);
  try {
    await ensureSeeded();
    const sessions = await readJson("nt:ws:sessions", []);
    if (!sessions.some((s) => s.id === id)) {
      return res.status(404).json({ ok: false, error: "not_found" });
    }
    const body = await readBody(req);
    const reservation = {
      id: `rsv-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      sessionId: id,
      user: String(body.user || "Trader").slice(0, 80),
      createdAt: new Date().toISOString(),
    };
    const key = `nt:ws:reserve:${id}`;
    const rows = await readJson(key, []);
    rows.push(reservation);
    await writeJson(key, rows);
    return res.status(201).json({ ok: true, reservation });
  } catch {
    return res.status(502).json({ ok: false, error: "store_unavailable" });
  }
}
