import { USERS_SEED, cors, ensureSeeded, kvConfigured, readJson } from "../../_workspace.js";

async function livePeers(code) {
  if (!code || !kvConfigured()) return [];
  const all = await kvSafe(["HGETALL", `nt:meet:presence:${code}`]);
  const now = Date.now();
  const list = [];
  if (Array.isArray(all)) {
    for (let i = 0; i < all.length; i += 2) {
      try {
        const peer = JSON.parse(all[i + 1]);
        if (now - (peer.ts || 0) < 20000) {
          const { ts, ...rest } = peer;
          list.push(rest);
        }
      } catch { /* ignore */ }
    }
  }
  return list;
}

async function kvSafe(command) {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const data = await r.json().catch(() => ({}));
  return data.result;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  const id = String(req.query?.id || "");
  if (!kvConfigured()) {
    return res.status(200).json({ ok: true, persistent: false, users: USERS_SEED, live: [], meetCode: null });
  }
  try {
    await ensureSeeded();
    const sessions = await readJson("nt:ws:sessions", []);
    const session = sessions.find((s) => s.id === id);
    if (!session) return res.status(404).json({ ok: false, error: "not_found" });
    const users = await readJson("nt:ws:users", USERS_SEED);
    return res.status(200).json({
      ok: true,
      users,
      live: await livePeers(session.meetCode),
      meetCode: session.meetCode,
    });
  } catch {
    return res.status(200).json({ ok: true, persistent: false, users: USERS_SEED, live: [], meetCode: null });
  }
}
