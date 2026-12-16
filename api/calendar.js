export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=300");
  try {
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
    if (r.ok) {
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
      if (events.length) {
        return res.status(200).json({ ok: true, source: "tradingview-free", events });
      }
    }
    const r2 = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!r2.ok) throw new Error(`Upstream HTTP ${r2.status}`);
    const data = await r2.json();
    return res.status(200).json({
      ok: true,
      source: "forexfactory-free",
      events: Array.isArray(data) ? data : [],
    });
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err), events: [] });
  }
}
