import { DataClient, isJsonArray, isJsonObject } from "../data-client.js";
import { normalizeFlares, normalizeKp, normalizeSolarWind } from "../core.js";

export function fluxToXrayClass(flux) {
  const value = Number(flux);
  if (!Number.isFinite(value) || value <= 0) return { letter: "A", label: "A0.0", code: 0 };
  const code = value >= 1e-4 ? 4 : value >= 1e-5 ? 3 : value >= 1e-6 ? 2 : value >= 1e-7 ? 1 : 0;
  const letters = ["A", "B", "C", "M", "X"];
  const letter = letters[code];
  const minScale = 10 ** (code - 8);
  const magnitude = value / minScale;
  return { letter, label: `${letter}${magnitude.toFixed(1)}`, code };
}

async function fetchJsonTimeout(url, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export class EnvironmentService {
  constructor() {
    this.client = new DataClient({ timeoutMs: 12_000 });
  }

  async loadBundled() {
    const base = document.baseURI;
    const url = (file) => new URL(`./data/${file}`, base).href;
    const [metaRaw, windRaw, kpRaw, flaresRaw] = await Promise.all([
      fetchJsonTimeout(url("snapshot-meta.json")).catch(() => null),
      fetchJsonTimeout(url("solar-wind.json")),
      fetchJsonTimeout(url("planetary-k-index.json")),
      fetchJsonTimeout(url("xray-flares.json")),
    ]);
    return {
      meta: metaRaw,
      wind: normalizeSolarWind(windRaw),
      kp: normalizeKp(kpRaw),
      flares: normalizeFlares(flaresRaw),
      rawFlares: Array.isArray(flaresRaw) ? flaresRaw : [],
    };
  }

  async loadLiveWind() {
    const raw = await fetchJsonTimeout("https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json", 11_000);
    const normalized = normalizeSolarWind(raw);
    if (!normalized.samples.length) throw new Error("Live wind feed returned no samples.");
    const samples = normalized.samples.slice(-360);
    return { samples, latest: samples.at(-1) || null, source: "NOAA RTSW live (DSCOVR/ACE L1)" };
  }

  async loadLiveKp() {
    const raw = await fetchJsonTimeout("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json", 10_000);
    const normalized = normalizeKp(raw);
    if (!normalized.length) throw new Error("Live Kp feed returned no valid rows.");
    return normalized;
  }

  async loadLiveXray(force = false) {
    const result = await this.client.load({
      key: "noaa-xray-6h",
      url: "https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json",
      ttlMs: 10 * 60_000,
      force,
      validate: isJsonArray,
    });
    const rows = result.data
      .filter((row) => row && (row.energy === "0.1-0.8nm" || !row.energy) && Number.isFinite(Number(row.flux)) && Number(row.flux) > 0)
      .map((row) => ({ time: row.time_tag, flux: Number(row.flux) }));
    if (rows.length < 2) throw new Error("X-ray flux payload was incomplete.");
    const step = Math.max(1, Math.ceil(rows.length / 240));
    const sampled = rows.filter((_row, index) => index % step === 0 || index === rows.length - 1);
    const last = sampled.at(-1);
    return {
      samples: sampled,
      latestClass: fluxToXrayClass(last.flux),
      source: result.source,
      savedAt: result.savedAt,
      stale: result.source === "stale-cache",
    };
  }

  async loadEarthEvents(force = false) {
    const [eonet, usgs] = await Promise.allSettled([
      this.client.load({
        key: "nasa-eonet-open",
        url: "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=10",
        ttlMs: 15 * 60_000,
        force,
        validate: (value) => isJsonObject(value) && Array.isArray(value.events),
      }),
      this.client.load({
        key: "usgs-m25-day",
        url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson",
        ttlMs: 10 * 60_000,
        force,
        validate: (value) => isJsonObject(value) && Array.isArray(value.features),
      }),
    ]);

    const eonetOut = eonet.status === "fulfilled"
      ? { items: eonet.value.data.events || [], state: eonet.value.source, savedAt: eonet.value.savedAt }
      : { items: [], error: eonet.reason?.message || "NASA EONET unavailable" };
    const quakeOut = usgs.status === "fulfilled"
      ? { items: (usgs.value.data.features || []).slice(0, 10), state: usgs.value.source, savedAt: usgs.value.savedAt }
      : { items: [], error: usgs.reason?.message || "USGS feed unavailable" };
    return { eonet: eonetOut, quakes: quakeOut };
  }
}
