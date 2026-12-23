import { formatAge } from "../core.js";
import { kpToStormScale } from "../orbit/analytics.js";
import { EnvironmentService, fluxToXrayClass } from "../data/environment-service.js";
import { $, esc, showToast } from "./dom.js";
import { renderDualLineChart, renderKpChart, renderLogXrayChart } from "./charts.js";

export class EnvironmentController {
  constructor() {
    this.service = new EnvironmentService();
    this.bundled = null;
    this.liveWind = null;
    this.xray = null;
    this.kp = [];
    this.flares = { events: [], latest: null };
    this.rawFlares = [];
    this.loadedOnce = false;
    this.loading = false;

    $("refreshEnvironmentButton").addEventListener("click", () => this.loadAll(true));
  }

  async loadAll(force = false) {
    if (this.loading) return;
    this.loading = true;
    const btn = $("refreshEnvironmentButton");
    btn.disabled = true;
    btn.textContent = "Refreshing…";

    try {
      this.bundled = await this.service.loadBundled();
      this.kp = this.bundled.kp;
      this.flares = this.bundled.flares;
      this.rawFlares = this.bundled.rawFlares;
      this.wind = this.bundled.wind;
      this.renderAll();

      // Upgrade in parallel from live NOAA feeds where CORS allows; bundled snapshots stay as honest fallback.
      const [liveWindRes, kpRes, xrayRes, earthRes] = await Promise.allSettled([
        this.service.loadLiveWind(),
        this.service.loadLiveKp(),
        this.service.loadLiveXray(force),
        this.service.loadEarthEvents(force),
      ]);

      if (liveWindRes.status === "fulfilled") this.liveWind = liveWindRes.value;
      if (kpRes.status === "fulfilled") {
        const liveLast = Date.parse(kpRes.value.at(-1).time);
        const bundledLast = Date.parse(this.kp.at(-1)?.time || 0);
        if (liveLast >= bundledLast) { this.kp = kpRes.value; this.kpLive = true; }
      }
      if (xrayRes.status === "fulfilled") this.xray = xrayRes.value;
      else this.xrayError = xrayRes.reason?.message || "Live X-ray flux unavailable";
      if (earthRes.status === "fulfilled") this.earthEvents = earthRes.value;

      this.renderAll();
      if (force) showToast("Space environment refreshed", "Latest available NOAA and Earth observation feeds loaded.", "success");
    } catch (error) {
      $("envSnapshotMeta").textContent = `Snapshot load failed: ${error?.message || "network error"}`;
      showToast("Could not load space weather snapshots", error?.message || "", "error");
    } finally {
      this.loading = false;
      btn.disabled = false;
      btn.textContent = "Refresh feeds";
      this.loadedOnce = true;
    }
  }

  renderAll() {
    if (!this.bundled) return;
    const wind = this.liveWind || this.wind || this.bundled.wind;
    const metaTime = this.bundled.meta?.retrievedAt ? new Date(this.bundled.meta.retrievedAt).getTime() : null;
    $("envSnapshotMeta").textContent = `Bundled snapshots: ${metaTime ? formatAge(metaTime, Date.now()) : "time unknown"} · live feeds attempted on refresh`;

    // Solar wind KPIs.
    const latestWind = wind.latest;
    $("envWindSpeed").textContent = Number.isFinite(latestWind?.speed) ? Math.round(latestWind.speed) : "—";
    $("envDensity").textContent = Number.isFinite(latestWind?.density) ? latestWind.density.toFixed(2) : "—";
    $("envWindNote").textContent = latestWind ? `Sample ${formatAge(latestWind.time, Date.now())} · ${this.liveWind ? "Live NOAA feed" : "Bundled snapshot"}` : "No wind sample";
    $("envDensityNote").textContent = latestWind?.source ? `Source plasma monitor ${latestWind.source}` : "Proton number density";
    $("windSourceLabel").textContent = `${this.liveWind ? "NOAA live RTSW" : "NOAA scheduled snapshot"} · last ${wind.samples.length} active 1-min samples`;

    // Kp KPI and chart.
    const latestKp = this.kp.at(-1);
    const storm = kpToStormScale(latestKp?.value ?? 0);
    $("envKpValue").textContent = latestKp ? latestKp.value.toFixed(2) : "—";
    const badge = $("envStormScale");
    badge.textContent = `${storm.code} · ${storm.label}`;
    badge.classList.toggle("is-storm", storm.isStorm);
    $("envKpNote").textContent = latestKp ? `${this.kpLive ? "Live NOAA" : "Snapshot"} · ${String(latestKp.time).slice(11, 16)} UTC · ${formatAge(latestKp.time, Date.now())}` : "—";
    renderKpChart($("kpChart"), this.kp);

    // Flare KPIs & list.
    const latestFlare = this.flares.latest;
    const fluxClass = this.xray?.latestClass;
    $("envFlareClass").textContent = fluxClass ? fluxClass.label : (latestFlare?.className || "—");
    $("envFlareBadge").textContent = fluxClass ? "LIVE X-RAY" : latestFlare?.className?.[0] ? `CLASS ${latestFlare.className[0]}` : "FLUX";
    $("envFlareAge").textContent = fluxClass
      ? `Real-time GOES flux ${this.xray.stale ? "from cache" : "live"} · peak flare ${latestFlare ? formatAge(latestFlare.time, Date.now()) : "—"}`
      : latestFlare ? `Peak ${latestFlare.time ? formatAge(latestFlare.time, Date.now()) : ""}` : "No flare event reported";

    // Solar wind dual chart.
    const displaySamples = wind.samples.slice(-180);
    renderDualLineChart($("solarWindChart"), {
      primary: displaySamples.map((s) => ({ time: s.time, speed: s.speed })),
      secondary: displaySamples.map((s) => ({ time: s.time, density: s.density })),
      primaryLabel: "Speed", secondaryLabel: "Density",
      primaryUnit: "km/s", secondaryUnit: "p/cm³",
      readoutEl: $("windChartReadout"),
    });

    // X-ray flux chart and flare classes.
    if (this.xray) {
      renderLogXrayChart($("xrayChart"), this.xray.samples);
      $("xraySourceLabel").textContent = `GOES ${this.xray.samples.length > 0 ? "0.1–0.8 nm" : ""} · ${this.xray.stale ? "last-good cache" : "live NOAA feed"} · logarithmic A–X bands`;
      $("xrayStatus").textContent = this.xray.stale ? "CACHE" : "LIVE";
    } else {
      $("xrayStatus").textContent = "SNAPSHOT";
      $("xraySourceLabel").textContent = this.xrayError ? `Live flux unavailable (${this.xrayError}) — showing flare summary` : "Loading flux…";
      // Fallback chart: peak flux of recorded flares if max_xrlong exists.
      const flarePeaks = this.rawFlares
        .filter((r) => r?.max_time && Number(r.max_xrlong) > 0)
        .map((r) => ({ time: r.max_time, flux: Number(r.max_xrlong) }));
      if (flarePeaks.length) renderLogXrayChart($("xrayChart"), flarePeaks);
      else $("xrayChart").innerHTML = `<div class="loading-line">Live X-ray curve unavailable and no peak flux values in snapshot.</div>`;
    }

    const buckets = { A: 0, B: 0, C: 0, M: 0, X: 0 };
    for (const f of this.flares.events) {
      const first = String(f.className || "A")[0].toUpperCase();
      buckets[first] = (buckets[first] || 0) + 1;
    }
    $("flareCounts").innerHTML = Object.entries(buckets).map(([k, count]) => `<span class="tag flare-badge--${k}">${k}-class · ${count}</span>`).join("");

    $("flareList").innerHTML = this.flares.events.slice(0, 14).map((f) => {
      const bucket = String(f.className || "A")[0].toUpperCase();
      return `<div class="event-item">
        <div class="event-item-main"><div class="event-item-title">GOES-${esc(f.satellite || "—")} flare peak</div><div class="event-item-sub">${esc(new Date(f.time).toISOString().replace("T", " ").slice(0, 16))} UTC</div></div>
        <span class="status-tag flare-badge--${bucket}">${esc(f.className)}</span>
      </div>`;
    }).join("") || `<div class="loading-line">No flare events reported in the 7-day snapshot.</div>`;

    this.renderEarthEvents();
  }

  renderEarthEvents() {
    const data = this.earthEvents;
    if (!data) return;

    const eonet = data.eonet;
    $("eonetStatus").textContent = eonet.error ? "UNAVAILABLE" : eonet.state === "network" ? "LIVE" : eonet.state === "stale-cache" ? "STALE CACHE" : "UPDATED";
    $("eonetList").innerHTML = eonet.items.length ? eonet.items.slice(0, 8).map((ev) => {
      const cat = ev.categories?.[0]?.title || ev.category || "Event";
      const lastGeo = Array.isArray(ev.geometry) ? ev.geometry.at(-1) : null;
      const coords = lastGeo?.coordinates ? `${Number(lastGeo.coordinates[1]).toFixed(2)}°, ${Number(lastGeo.coordinates[0]).toFixed(2)}°` : "";
      return `<div class="event-item">
        <div class="event-item-main"><div class="event-item-title">${esc(ev.title)}</div><div class="event-item-sub">${esc(cat)}${coords ? ` · ${coords}` : ""}</div></div>
        <span class="mono-sub">${esc(String(lastGeo?.date || ev.geometry?.[0]?.date || ev.date || "").slice(0, 10))}</span>
      </div>`;
    }).join("") : `<div class="loading-line">${esc(eonet.error ? `NASA EONET unavailable: ${eonet.error}` : "No open events reported.")}</div>`;

    const quakes = data.quakes;
    $("quakeStatus").textContent = quakes.error ? "UNAVAILABLE" : quakes.state === "network" ? "LIVE" : quakes.state === "stale-cache" ? "STALE CACHE" : "UPDATED";
    $("quakeList").innerHTML = quakes.items.length ? quakes.items.slice(0, 8).map((feature) => {
      const p = feature.properties || {};
      const mag = Number(p.mag);
      const time = p.time ? new Date(p.time).toISOString().slice(5, 16).replace("T", " ") : "";
      return `<div class="event-item">
        <div class="event-item-main"><div class="event-item-title">${esc(p.place || "Epicenter reported")}</div><div class="event-item-sub">${esc(time)} UTC${p.tsunami ? " · tsunami flag" : ""}</div></div>
        <span class="status-tag ${mag >= 5 ? "flare-badge--X" : mag >= 4 ? "flare-badge--M" : ""}">M${Number.isFinite(mag) ? mag.toFixed(1) : "—"}</span>
      </div>`;
    }).join("") : `<div class="loading-line">${esc(quakes.error ? `USGS unavailable: ${quakes.error}` : "No M2.5+ earthquakes in the past 24 hours.")}</div>`;
  }
}
