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
  const id = String(req.query?.id || "");
  if (!kvConfigured()) return notConfigured(res);
  try {
    await ensureSeeded();
    const sessions = await readJson("nt:ws:sessions", []);
    if (!sessions.some((s) => s.id === id)) {
      return res.status(404).json({ ok: false, error: "not_found" });
    }
    const key = `nt:ws:chat:${id}`;
    if (req.method === "GET") {
      const messages = await readJson(key, []);
      return res.status(200).json({ ok: true, messages });
    }
    if (req.method === "POST") {
      const body = await readBody(req);
      const text = String(body.text || "").trim().slice(0, 1000);
      if (!text) return res.status(422).json({ ok: false, error: "empty_chat" });
      const message = {
        id: `sc-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        user: String(body.user || "Trader").slice(0, 80),
        text,
        createdAt: new Date().toISOString(),
      };
      const messages = await readJson(key, []);
      messages.push(message);
      await writeJson(key, messages);
      return res.status(201).json({ ok: true, message });
    }
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  } catch {
    return res.status(502).json({ ok: false, error: "store_unavailable" });
  }
}
