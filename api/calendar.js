import { allowedOriginFor } from "./_workspace.js";

const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_IMPACTS = new Set(["High", "Medium", "Low"]);

let memCache = {
  key: "",
  events: [],
  source: "",
  fetchedAt: 0,
};

function sanitizeStr(v, max = 140) {
  return String(v ?? "").replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, max);
}

function normalizeImpact(raw) {
  const s = sanitizeStr(raw, 20).toLowerCase();
  if (s === "high" || s === "3" || s === "1") return "High";
  if (s === "medium" || s === "med" || s === "2" || s === "0") return "Medium";
  return "Low";
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const ts = Date.parse(raw.date);
  if (!Number.isFinite(ts)) return null;
  const iso = new Date(ts).toISOString();
  const title = sanitizeStr(raw.title || "Economic Release", 120);
  const country = sanitizeStr(raw.country || raw.currency || "USD", 12).toUpperCase();
  const impact = VALID_IMPACTS.has(raw.impact) ? raw.impact : normalizeImpact(raw.impact);
  return {
    title,
    country,
    date: iso,
    impact,
    actual: sanitizeStr(raw.actual, 32),
    forecast: sanitizeStr(raw.forecast, 32) || "-",
    previous: sanitizeStr(raw.previous, 32) || "-",
  };
}

function dedupeAndSort(events) {
  const seen = new Set();
  const out = [];
  for (const raw of events) {
    const ev = normalizeEvent(raw);
    if (!ev) continue;
    const key = `${ev.title.toLowerCase()}|${ev.country}|${ev.date.slice(0, 16)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ev);
  }
  out.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  return out;
}

async function fetchForexFactory() {
  const ff = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!ff.ok) throw new Error(`FF HTTP ${ff.status}`);
  const data = await ff.json();
  if (!Array.isArray(data) || !data.length) throw new Error("FF empty payload");
  return dedupeAndSort(data);
}

async function fetchTradingView(fromIso, toIso) {
  const tvUrl = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US,EU,GB,JP,IN,AU,CA,CH,NZ`;
  const r = await fetch(tvUrl, {
    headers: {
      Origin: "https://www.tradingview.com",
      Referer: "https://www.tradingview.com/",
      "User-Agent": "Mozilla/5.0",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`TV HTTP ${r.status}`);
  const d = await r.json();
  const impMap = { 1: "High", 0: "Medium", "-1": "Low" };
  const mapped = (Array.isArray(d?.result) ? d.result : []).map((e) => ({
    title: e.title || "Economic Release",
    country: (e.currency || e.country || "USD").toUpperCase(),
    date: e.date,
    impact: impMap[e.importance] || "Low",
    actual: e.actual != null ? `${e.actual}${e.unit || ""}` : "",
    forecast: e.forecast != null ? `${e.forecast}${e.unit || ""}` : "-",
    previous: e.previous != null ? `${e.previous}${e.unit || ""}` : "-",
  }));
  if (!mapped.length) throw new Error("TV empty payload");
  return dedupeAndSort(mapped);
}

export function __resetCalendarCacheForTests() {
  memCache = { key: "", events: [], source: "", fetchedAt: 0 };
}

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const origin = allowedOriginFor(req);
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method && req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "method_not_allowed", message: "Only GET is supported." });
  }

  const url = new URL(req.url || "/api/calendar", "http://localhost");
  const rawFrom = sanitizeStr(url.searchParams.get("from") || "", 16);
  const rawTo = sanitizeStr(url.searchParams.get("to") || "", 16);
  const forceRefresh = url.searchParams.get("refresh") === "1";

  if ((rawFrom && !DATE_RE.test(rawFrom)) || (rawTo && !DATE_RE.test(rawTo))) {
    return res.status(400).json({ ok: false, error: "invalid_date", message: "Dates must use YYYY-MM-DD format." });
  }
  if (rawFrom && rawTo && rawFrom > rawTo) {
    return res.status(400).json({ ok: false, error: "invalid_range", message: "'from' date must not be after 'to' date." });
  }

  const now = Date.now();
  const fromIso = rawFrom ? `${rawFrom}T00:00:00.000Z` : new Date(now - 864e5).toISOString().slice(0, 10) + "T00:00:00.000Z";
  const toIso = rawTo ? `${rawTo}T23:59:59.000Z` : new Date(now + 6 * 864e5).toISOString().slice(0, 10) + "T23:59:59.000Z";
  const cacheKey = `${fromIso.slice(0, 10)}:${toIso.slice(0, 10)}`;

  // Serve warm cache if fresh and not explicitly refreshed
  if (!forceRefresh && memCache.key === cacheKey && memCache.events.length && now - memCache.fetchedAt < CACHE_TTL_MS) {
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    res.setHeader("X-Calendar-Cache", "HIT");
    return res.status(200).json({
      ok: true,
      source: memCache.source,
      stale: false,
      fetchedAt: new Date(memCache.fetchedAt).toISOString(),
      events: memCache.events,
    });
  }

  try {
    let events = [];
    let source = "";
    try {
      events = await fetchForexFactory();
      source = "forexfactory";
    } catch {
      events = await fetchTradingView(fromIso, toIso);
      source = "tradingview-fallback";
    }

    memCache = { key: cacheKey, events, source, fetchedAt: now };
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    res.setHeader("X-Calendar-Cache", "MISS");
    return res.status(200).json({
      ok: true,
      source,
      stale: false,
      fetchedAt: new Date(now).toISOString(),
      events,
    });
  } catch (err) {
    // Explicit stale fallback if we have cached events (never masquerade as fresh)
    if (memCache.events.length) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Calendar-Cache", "STALE");
      return res.status(200).json({
        ok: true,
        source: memCache.source,
        stale: true,
        fetchedAt: new Date(memCache.fetchedAt).toISOString(),
        warning: "Live calendar provider temporarily unavailable. Showing last cached events.",
        events: memCache.events,
      });
    }
    const reqId = sanitizeStr(req.headers?.["x-request-id"] || "", 48);
    console.warn("[calendar:error]", JSON.stringify({ reqId, code: "provider_unavailable" }));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Calendar-Cache", "ERROR");
    return res.status(503).json({
      ok: false,
      error: "provider_unavailable",
      message: "Economic calendar provider is temporarily unavailable. Please try again shortly.",
      stale: false,
      events: [],
    });
  }
}
