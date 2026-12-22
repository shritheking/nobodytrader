import {
  TRADES_SEED,
  cors,
  ensureSeeded,
  kvConfigured,
  notConfigured,
  randomUUID,
  readBody,
  readJson,
  writeJson,
} from "../_workspace.js";

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!kvConfigured()) {
    if (req.method === "GET") {
      return res.status(200).json({
        ok: true, simulation: true, persistent: false, trades: TRADES_SEED,
        message: "KV is not configured; returning seed trade history only.",
      });
    }
    return notConfigured(res);
  }
  try {
    await ensureSeeded();
    if (req.method === "GET") {
      const trades = await readJson("nt:ws:trades", TRADES_SEED);
      return res.status(200).json({ ok: true, simulation: true, persistent: true, trades });
    }
    if (req.method === "POST") {
      const body = await readBody(req);
      if (!body.pair || !["BUY", "SELL"].includes(body.direction)) {
        return res.status(422).json({ ok: false, error: "invalid_trade" });
      }
      const trade = { ...body, id: body.id || `trd-${randomUUID().replace(/-/g, "").slice(0, 10)}` };
      const trades = await readJson("nt:ws:trades", TRADES_SEED);
      trades.unshift(trade);
      await writeJson("nt:ws:trades", trades);
      return res.status(201).json({ ok: true, simulation: true, trade });
    }
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  } catch {
    return res.status(502).json({ ok: false, error: "store_unavailable" });
  }
}
