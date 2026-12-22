import {
  cors,
  ensureSeeded,
  isAdmin,
  kvConfigured,
  notConfigured,
  readBody,
  readJson,
  writeJson,
} from "../_workspace.js";

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const id = String(req.query?.id || "");
  if (!kvConfigured()) return notConfigured(res);
  try {
    await ensureSeeded();
    const sessions = await readJson("nt:ws:sessions", []);
    const session = sessions.find((s) => s.id === id);
    if (!session) return res.status(404).json({ ok: false, error: "not_found" });
    if (req.method === "GET") {
      return res.status(200).json({ ok: true, session });
    }
    if (req.method === "PATCH") {
      if (!isAdmin(req)) return res.status(403).json({ ok: false, error: "forbidden" });
      const body = await readBody(req);
      if (!["DEMO_STREAM", "UPCOMING", "COMPLETED"].includes(body.status)) {
        return res.status(422).json({ ok: false, error: "invalid_status" });
      }
      session.status = body.status;
      await writeJson("nt:ws:sessions", sessions);
      return res.status(200).json({ ok: true, session });
    }
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  } catch {
    return res.status(502).json({ ok: false, error: "store_unavailable" });
  }
}
