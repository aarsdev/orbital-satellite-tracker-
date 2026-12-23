import * as satellite from "satellite.js";
import { OBSERVER_PRESETS } from "../orbit/constants.js";
import { toCsv } from "../orbit/analytics.js";
import { computePasses, currentLookAngles, formatUtcDateTime, formatUtcTime } from "../orbit/pass-service.js";
import { sampleOrbit } from "../orbit/analytics.js";
import { GroundTrackMap } from "./ground-map.js";
import { passGeometrySummaryHtml, renderSkyplotSvg } from "./charts.js";
import { $, downloadFile, esc, showToast } from "./dom.js";
import { readJsonStorage, writeJsonStorage } from "./tracker-controller.js";

const OBSERVER_STORAGE_KEY = "orbital:observer:v2";

export class PassController {
  constructor(app) {
    this.app = app;
    const saved = readJsonStorage(OBSERVER_STORAGE_KEY, null);
    this.observer = saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)
      ? saved
      : { name: "New York, USA", lat: 40.7128, lon: -74.0060, presetId: "nyc" };
    this.app.observer = this.observer;
    this.map = new GroundTrackMap($("groundMapCanvas"));
    this.mapSpan = 2;
    this.passes = [];
    this.selectedPassIndex = 0;
    this.groundCache = null;
    this.groundCacheTime = 0;
    this.alertTimer = null;
    this.alertInfo = null;
    this.lastPassCompute = 0;

    this.#initForm();
    this.#bindEvents();
    this.app.scene?.setObserver(this.observer);
  }

  #initForm() {
    $("observerPreset").innerHTML = `<option value="">Custom coordinates</option>` + OBSERVER_PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
    if (this.observer.presetId) $("observerPreset").value = this.observer.presetId;
    $("observerLat").value = String(Number(this.observer.lat.toFixed(4)));
    $("observerLon").value = String(Number(this.observer.lon.toFixed(4)));
    $("geolocateStatus").textContent = this.observer.presetId
      ? `Preset: ${this.observer.name}. Coordinates stay in this browser.`
      : `Observer: ${this.observer.lat.toFixed(2)}°, ${this.observer.lon.toFixed(2)}°. Saved locally in this browser.`;
  }

  #bindEvents() {
    $("observerPreset").addEventListener("change", (event) => {
      const preset = OBSERVER_PRESETS.find((p) => p.id === event.target.value);
      if (!preset) return;
      this.setObserver({ name: preset.name, lat: preset.lat, lon: preset.lon, presetId: preset.id });
      $("geolocateStatus").textContent = `Preset: ${preset.name}. Coordinates stay in this browser.`;
    });

    const applyManual = () => {
      const lat = Number($("observerLat").value), lon = Number($("observerLon").value);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        $("geolocateStatus").textContent = "Enter a valid latitude (−90 to 90) and longitude (−180 to 180).";
        $("geolocateStatus").style.color = "var(--red)";
        return;
      }
      $("geolocateStatus").style.color = "";
      $("observerPreset").value = "";
      this.setObserver({ name: "Custom coordinates", lat, lon });
      $("geolocateStatus").textContent = `Custom station at ${lat.toFixed(3)}°, ${lon.toFixed(3)}° (saved locally).`;
    };
    $("observerLat").addEventListener("change", applyManual);
    $("observerLon").addEventListener("change", applyManual);

    $("geolocateButton").addEventListener("click", () => {
      const status = $("geolocateStatus");
      if (!navigator.geolocation) {
        status.textContent = "Geolocation is not supported by this browser. Choose a preset or enter coordinates.";
        return;
      }
      $("geolocateButton").disabled = true;
      status.style.color = "";
      status.textContent = "Requesting browser location permission…";
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          $("geolocateButton").disabled = false;
          const lat = Number(pos.coords.latitude.toFixed(4)), lon = Number(pos.coords.longitude.toFixed(4));
          $("observerPreset").value = "";
          $("observerLat").value = String(lat);
          $("observerLon").value = String(lon);
          this.setObserver({ name: "Device location", lat, lon });
          status.textContent = `Using device position (accuracy ~${Math.round(pos.coords.accuracy)} m). Not uploaded.`;
          showToast("Ground station updated", "Using your browser-provided location.", "success");
        },
        (err) => {
          $("geolocateButton").disabled = false;
          status.style.color = "var(--accent)";
          status.textContent = err.code === 1
            ? "Location permission denied. Enter coordinates or pick a preset above."
            : "Could not acquire device location. Presets and manual coordinates remain available.";
        },
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
      );
    });

    $("minElevation").addEventListener("change", () => this.computeAndRender(true));
    $("passHorizon").addEventListener("change", () => this.computeAndRender(true));

    $("passTableBody").addEventListener("click", (event) => {
      const row = event.target.closest("tr[data-pass-index]");
      if (!row) return;
      this.selectPass(Number(row.dataset.passIndex));
    });

    document.querySelectorAll("[data-map-span]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.mapSpan = Number(btn.dataset.mapSpan);
        document.querySelectorAll("[data-map-span]").forEach((b) => b.classList.toggle("is-active", b === btn));
        this.groundCacheTime = 0;
        $("groundTrackMeta").textContent = `Ground track & coverage footprint · ${this.mapSpan} revolution${this.mapSpan > 1 ? "s" : ""}`;
      });
    });

    $("passPresetSelect").addEventListener("change", (event) => {
      const item = this.app.byId.get(event.target.value);
      if (item) this.app.selectSatellite(item, { focusCamera: false });
    });
    $("passChooseButton").addEventListener("click", () => this.app.commandPalette.open("pick", "Choose a satellite for pass prediction…"));
    $("exportPassesButton").addEventListener("click", () => this.exportPassesCsv());
    $("passAlertButton").addEventListener("click", () => this.togglePassAlert());
  }

  setObserver(observer) {
    this.observer = observer;
    this.app.observer = observer;
    writeJsonStorage(OBSERVER_STORAGE_KEY, observer);
    this.app.scene?.setObserver(observer);
    $("observerLat").value = String(Number(observer.lat.toFixed(4)));
    $("observerLon").value = String(Number(observer.lon.toFixed(4)));
    this.computeAndRender(true);
  }

  populateTargetSelect() {
    const preferred = this.app.catalog
      .filter((item) => item.category === "station" || (item.category === "navigation") || (item.category === "weather" && item.name.includes("NOAA")))
      .slice(0, 120);
    const current = this.app.selected;
    const list = current && !preferred.some((p) => p.catalogId === current.catalogId) ? [current, ...preferred] : preferred;
    $("passPresetSelect").innerHTML = `<option value="">Select quick target…</option>` + list.map((item) => `<option value="${esc(item.catalogId)}"${current?.catalogId === item.catalogId ? " selected" : ""}>${esc(item.name)} · ${esc(item.catalogId)}</option>`).join("");
  }

  onTargetChanged() {
    this.populateTargetSelect();
    this.groundCacheTime = 0;
    this.computeAndRender(true);
  }

  computeAndRender(force = false) {
    const item = this.app.selected;
    if (!item) {
      $("passTargetName").textContent = "No object selected";
      $("passSummary").textContent = "Select a target satellite";
      $("passTableBody").innerHTML = `<tr><td colspan="4">No target selected.</td></tr>`;
      $("skyplotSvgWrap").innerHTML = renderSkyplotSvg(null, []);
      $("passDetailBody").textContent = "Select a satellite to compute passes.";
      return;
    }
    const now = performance.now();
    if (!force && now - this.lastPassCompute < 15_000) return;
    this.lastPassCompute = now;

    const minEl = Number($("minElevation").value) || 10;
    const horizonHours = Number($("passHorizon").value) || 24;
    $("passTargetName").textContent = item.name;
    $("passSummary").textContent = "Computing SGP4 visibility windows…";
    $("passPresetSelect").value = item.catalogId;

    // Defer one frame so loading label paints before synchronous SGP4 sampling.
    requestAnimationFrame(() => {
      try {
        this.passes = computePasses(item.satrec, this.app.simClock.getTimeMs(), this.observer, { horizonHours, minElevationDeg: minEl, maxPasses: 10 });
        if (this.selectedPassIndex >= this.passes.length) this.selectedPassIndex = 0;
        $("passSummary").textContent = `${this.passes.length} pass${this.passes.length === 1 ? "" : "es"} · next ${horizonHours}h above ${minEl}°`;

        if (!this.passes.length) {
          const inclDeg = item.metrics?.inclinationDeg ?? 90;
          const maxTrackLat = inclDeg <= 90 ? inclDeg : 180 - inclDeg;
          const outsideEnvelope = Math.abs(this.observer.lat) > maxTrackLat + 0.5;
          const reason = outsideEnvelope
            ? `This station at ${this.observer.lat.toFixed(1)}° latitude lies outside the satellite’s ±${maxTrackLat.toFixed(1)}° ground-track envelope — it never rises above the horizon here. Choose a lower-latitude ground station.`
            : `No passes above ${minEl}° within ${horizonHours} hours at this station. Lower the elevation mask or extend the search window.`;
          $("passTableBody").innerHTML = `<tr><td colspan="4">${esc(reason)}</td></tr>`;
        } else {
          $("passTableBody").innerHTML = this.passes.map((pass, index) => `
            <tr data-pass-index="${index}" class="${index === this.selectedPassIndex ? "is-selected" : ""}" tabindex="0">
              <td>${formatUtcTime(pass.aos)}</td>
              <td>${esc(pass.durationLabel)}</td>
              <td>${pass.maxElevationDeg.toFixed(1)}°</td>
              <td>${pass.aosAzDeg.toFixed(0)}° ${esc(pass.aosCompass)}</td>
            </tr>
          `).join("");
        }
        this.renderSelectedPass();
      } catch (error) {
        $("passSummary").textContent = "Pass computation failed";
        $("passTableBody").innerHTML = `<tr><td colspan="4">Propagation error for this element set: ${esc(error?.message || "unknown")}.</td></tr>`;
      }
    });
  }

  selectPass(index) {
    this.selectedPassIndex = index;
    $("passTableBody").querySelectorAll("tr[data-pass-index]").forEach((row) => {
      row.classList.toggle("is-selected", Number(row.dataset.passIndex) === index);
    });
    this.renderSelectedPass();
  }

  renderSelectedPass() {
    const pass = this.passes[this.selectedPassIndex] || null;
    $("skyplotSvgWrap").innerHTML = renderSkyplotSvg(pass, this.passes);
    $("passDetailBody").innerHTML = passGeometrySummaryHtml(pass, formatUtcDateTime);
    $("skyplotLabel").textContent = pass ? `AOS ${formatUtcTime(pass.aos)} UTC · peak ${pass.maxElevationDeg.toFixed(1)}°` : "Select a pass";
    $("passVisibilityBadge").textContent = pass ? `MAX ${pass.maxElevationDeg.toFixed(0)}°` : "—";
  }

  // Called at ~10 Hz by main loop while Pass Planner is visible.
  renderMapFrame(simTimeMs) {
    const item = this.app.selected;
    if (!item) return;
    const simDate = new Date(simTimeMs);

    if (simTimeMs - this.groundCacheTime > 2500 || this.groundCacheTime === 0 || Math.abs(simTimeMs - this.groundCacheTime) > 120_000) {
      this.groundCacheTime = simTimeMs;
      this.groundCache = sampleOrbit(satellite, item.satrec, simTimeMs, item.metrics?.periodMinutes || 96, this.mapSpan, 150).ground;
    }

    const pv = satellite.propagate(item.satrec, simDate);
    if (!pv?.position || typeof pv.position === "boolean") return;
    const gmst = satellite.gstime(simDate);
    const gd = satellite.eciToGeodetic(pv.position, gmst);
    const currentPos = {
      latDeg: satellite.degreesLat(gd.latitude),
      lonDeg: satellite.degreesLong(gd.longitude),
      name: item.name,
    };
    const look = currentLookAngles(item.satrec, simDate, this.observer);
    this.map.render({
      ground: this.groundCache || [],
      currentPos,
      altKm: gd.height,
      observer: this.observer,
      lookAngles: look,
      simDate,
      spanLabel: `${this.mapSpan} orbit${this.mapSpan > 1 ? "s" : ""}`,
    });
  }

  exportPassesCsv() {
    if (!this.passes.length || !this.app.selected) { showToast("No pass rows to export"); return; }
    const rows = this.passes.map((p) => ({
      satellite: this.app.selected.name,
      norad: this.app.selected.catalogId,
      station: `${this.observer.lat.toFixed(3)},${this.observer.lon.toFixed(3)}`,
      aosUtc: new Date(p.aos).toISOString(),
      losUtc: new Date(p.los || p.aos).toISOString(),
      durationSec: Math.round(p.durationMs / 1000),
      maxElevationDeg: p.maxElevationDeg.toFixed(2),
      peakUtc: new Date(p.peakTime).toISOString(),
      aosAzimuthDeg: p.aosAzDeg.toFixed(1),
      losAzimuthDeg: p.losAzDeg.toFixed(1),
    }));
    const csv = toCsv(rows, [
      { key: "satellite", label: "Satellite" }, { key: "norad", label: "NORAD" }, { key: "station", label: "Observer_Lat_Lon" },
      { key: "aosUtc", label: "AOS_UTC" }, { key: "losUtc", label: "LOS_UTC" }, { key: "durationSec", label: "Duration_s" },
      { key: "maxElevationDeg", label: "Max_Elevation_deg" }, { key: "peakUtc", label: "Peak_UTC" },
      { key: "aosAzimuthDeg", label: "AOS_Azimuth_deg" }, { key: "losAzimuthDeg", label: "LOS_Azimuth_deg" },
    ]);
    downloadFile(`passes-${this.app.selected.catalogId}.csv`, csv, "text/csv;charset=utf-8");
    showToast("Pass table exported", `${rows.length} predicted passes saved as CSV.`, "success");
  }

  async togglePassAlert() {
    const status = $("passAlertStatus");
    if (this.alertTimer) {
      clearTimeout(this.alertTimer);
      this.alertTimer = null;
      this.alertInfo = null;
      $("passAlertButton").textContent = "Arm pass notification";
      status.textContent = "Alert cancelled.";
      return;
    }
    const pass = this.passes[this.selectedPassIndex] || this.passes[0];
    if (!pass || !this.app.selected) { status.textContent = "No predicted pass available to alert on."; return; }

    if ("Notification" in window && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch { /* denied or unsupported */ }
    }

    const now = Date.now();
    const aDelay = pass.aos - 5 * 60_000;
    const fireAt = aDelay > now ? aDelay : Math.max(now + 3000, pass.aos - 60_000);
    const delay = Math.max(2000, fireAt - now);
    const name = this.app.selected.name;
    const maxEl = pass.maxElevationDeg.toFixed(1);

    this.alertInfo = { fireAt, pass };
    this.alertTimer = setTimeout(() => {
      this.alertTimer = null;
      $("passAlertButton").textContent = "Arm pass notification";
      const message = `${name} reaches AOS at ${formatUtcTime(pass.aos)} UTC (peak ${maxEl}° from ${pass.aosAzDeg.toFixed(0)}°).`;
      showToast("Upcoming satellite pass", message, "success");
      if ("Notification" in window && Notification.permission === "granted") {
        try { new Notification(`ORBITAL · ${name} pass approaching`, { body: message }); } catch { /* mobile browsers require SW notifications */ }
      }
    }, delay);

    $("passAlertButton").textContent = "Cancel pass alert";
    status.textContent = `Armed for ${new Date(fireAt).toISOString().slice(11, 16)} UTC${aDelay > now ? " (5 min before AOS)" : " (just before AOS)"}. Keep this tab open; browser notification permission: ${"Notification" in window ? Notification.permission : "unsupported (in-page toast only)"}.`;
  }
}
