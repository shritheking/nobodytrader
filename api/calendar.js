export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=300");
  try {
    const r = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!r.ok) throw new Error(`Upstream HTTP ${r.status}`);
    const data = await r.json();
    res.status(200).json({
      ok: true,
      source: "forexfactory-free",
      events: Array.isArray(data) ? data : [],
    });
  } catch (err) {
    res.status(200).json({ ok: false, error: String(err), events: [] });
  }
}
