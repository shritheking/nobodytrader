import { USERS_SEED, cors, ensureSeeded, kvConfigured, readJson } from "../_workspace.js";

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!kvConfigured()) {
    return res.status(200).json({ ok: true, persistent: false, users: USERS_SEED });
  }
  try {
    await ensureSeeded();
    const users = await readJson("nt:ws:users", USERS_SEED);
    return res.status(200).json({ ok: true, persistent: true, users });
  } catch {
    return res.status(200).json({ ok: true, persistent: false, users: USERS_SEED });
  }
}
