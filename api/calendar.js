import { allowedOriginFor } from "./_workspace.js";

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Cache-Control", "s-maxage=900, stale-while-revalidate=600");
  try {
    // 1. Primary: ForexFactory weekly JSON feed
    try {
      const ff = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
          Accept: "application/json",
        },
      });
      if (ff.ok) {
        const data = await ff.json();
        if (Array.isArray(data) && data.length) {
          return res.status(200).json({ ok: true, source: "forexfactory", events: data });
        }
      }
    } catch {}

    // 2. Reliable fallback if ForexFactory rate-limits shared cloud IPs (HTTP 429)
    const now = Date.now();
    const from = new Date(now - 864e5).toISOString().slice(0, 10) + "T00:00:00.000Z";
    const to = new Date(now + 6 * 864e5).toISOString().slice(0, 10) + "T23:59:59.000Z";
    const tvUrl = `https://economic-calendar.tradingview.com/events?from=${from}&to=${to}&countries=US,EU,GB,JP,IN,AU,CA,CH,NZ`;
    const r = await fetch(tvUrl, {
      headers: {
        Origin: "https://www.tradingview.com",
        Referer: "https://www.tradingview.com/",
        "User-Agent": "Mozilla/5.0",
      },
    });
    if (!r.ok) throw new Error(`Upstream HTTP ${r.status}`);
    const d = await r.json();
    const impMap = { 1: "High", 0: "Medium", "-1": "Low" };
    const events = (d.result || []).map((e) => ({
      title: e.title || "Economic Release",
      country: (e.currency || e.country || "USD").toUpperCase(),
      date: e.date,
      impact: impMap[e.importance] || "Low",
      actual: e.actual != null ? `${e.actual}${e.unit || ""}` : "",
      forecast: e.forecast != null ? `${e.forecast}${e.unit || ""}` : "-",
      previous: e.previous != null ? `${e.previous}${e.unit || ""}` : "-",
    }));
    return res.status(200).json({ ok: true, source: "tradingview-fallback", events });
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err), events: [] });
  }
}
