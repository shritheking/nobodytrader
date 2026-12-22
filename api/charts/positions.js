import { cors, ensureSeeded, kvConfigured, readJson } from "../_workspace.js";

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!kvConfigured()) {
    return res.status(200).json({ ok: true, simulation: true, persistent: false, positions: [] });
  }
  try {
    await ensureSeeded();
    const positions = await readJson("nt:ws:positions", []);
    return res.status(200).json({ ok: true, simulation: true, persistent: true, positions });
  } catch {
    return res.status(200).json({ ok: true, simulation: true, persistent: false, positions: [] });
  }
}
