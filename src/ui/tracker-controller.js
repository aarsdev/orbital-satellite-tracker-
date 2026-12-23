import * as satellite from "satellite.js";
import { classifyTimestamp, formatAge, sunlitFraction } from "../core.js";
import { CATEGORIES, CATEGORY_ORDER, DEFAULT_ACTIVE_CATEGORIES, GROUPS, REGIMES } from "../orbit/constants.js";
import { coverageFootprint, filterCatalog, formatDurationShort, formatPeriodShort, regimeForAltitude } from "../orbit/analytics.js";
import { computePasses, currentLookAngles, formatUtcTime } from "../orbit/pass-service.js";
import { parseImportedTle } from "../data/catalog-service.js";
import { $, closeModal, copyText, debounce, downloadFile, esc, openModal, showToast } from "./dom.js";
import { sparklineMarkup } from "./charts.js";

const STORAGE_KEYS = {
  favorites: "orbital:favorites:v2",
  recents: "orbital:recents:v2",
  settings: "orbital:settings:v2",
};

export function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export class TrackerController {
  constructor(app) {
    this.app = app;
    this.query = "";
    this.listMode = "all";
    this.sortBy = "priority";
    this.visibleLimit = 90;
    this.filtered = [];
    this.altHistory = [];
    this.lastHistoryPush = 0;
    this.lastNextPassCompute = -Infinity;
    this.nextPassCache = null;
    this.favorites = new Set(readJsonStorage(STORAGE_KEYS.favorites, []).map(String));
    this.recents = readJsonStorage(STORAGE_KEYS.recents, []).map(String);
    const savedSettings = readJsonStorage(STORAGE_KEYS.settings, {});
    this.markerScale = Number(savedSettings.markerScale) || 1.0;
    this.stationLabels = savedSettings.stationLabels !== false;
    this.lastListSignature = "";

    this.#bindEvents();
  }

  #bindEvents() {
    const search = $("catalogSearch");
    search.addEventListener("input", debounce(() => {
      this.query = search.value;
      this.visibleLimit = 90;
      this.renderList();
    }, 80));
    search.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this.focusAdjacentRow(1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (this.filtered.length) this.app.selectSatellite(this.filtered[0], { focusCamera: true });
      }
    });

    $("catalogSort").addEventListener("change", (event) => {
      this.sortBy = event.target.value;
      this.renderList();
    });

    document.querySelectorAll("[data-list-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.listMode = btn.dataset.listMode;
        // Switching list scope clears an active search term so Saved/Recent never hide their own rows.
        this.query = "";
        $("catalogSearch").value = "";
        document.querySelectorAll("[data-list-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
        this.visibleLimit = 90;
        this.renderList();
      });
    });

    $("presetCore").addEventListener("click", () => this.applyPreset(DEFAULT_ACTIVE_CATEGORIES, "presetCore"));
    $("presetAll").addEventListener("click", () => this.applyPreset(CATEGORY_ORDER, "presetAll"));
    $("presetStations").addEventListener("click", () => this.applyPreset(["station"], "presetStations"));
    $("presetStarlink").addEventListener("click", () => this.applyPreset(["starlink"], "presetStarlink"));

    $("categoryFilters").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-category]");
      if (!btn) return;
      const cat = btn.dataset.category;
      const set = this.app.activeCategories;
      if (set.has(cat)) {
        if (set.size === 1) { showToast("Keep at least one category active"); return; }
        set.delete(cat);
      } else set.add(cat);
      this.clearPresetHighlight();
      this.onFiltersChanged();
    });

    $("catalogList").addEventListener("click", (event) => {
      const star = event.target.closest("[data-star-id]");
      if (star) {
        event.stopPropagation();
        this.toggleFavorite(star.dataset.starId);
        return;
      }
      const more = event.target.closest("#loadMoreRowsBtn");
      if (more) {
        this.visibleLimit += 120;
        this.renderList(false);
        return;
      }
      const row = event.target.closest(".cat-row");
      if (row) {
        const item = this.app.byId.get(String(row.dataset.catalogId));
        if (item) this.app.selectSatellite(item, { focusCamera: true, fromCatalog: true });
      }
    });

    let listScrollQueued = false;
    $("catalogList").addEventListener("scroll", () => {
      if (listScrollQueued) return;
      listScrollQueued = true;
      requestAnimationFrame(() => {
        listScrollQueued = false;
        const list = $("catalogList");
        if (list.scrollTop + list.clientHeight > list.scrollHeight - 220 && this.visibleLimit < this.filtered.length) {
          this.visibleLimit += 120;
          this.renderList(false);
        }
      });
    });

    $("catalogList").addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.focusAdjacentRow(event.key === "ArrowDown" ? 1 : -1);
      }
    });

    // Profile actions.
    $("profileFavoriteButton").addEventListener("click", () => {
      if (this.app.selected) this.toggleFavorite(this.app.selected.catalogId);
    });
    $("trackButton").addEventListener("click", () => this.app.toggleTrackMode());
    $("addCompareButton").addEventListener("click", () => {
      if (!this.app.selected) return;
      const result = this.app.compare.toggle(this.app.selected);
      if (result === "full") showToast("Comparison holds up to 4 satellites", "Remove one to add another.");
      this.syncProfileButtons();
    });
    $("exportSatButton").addEventListener("click", () => this.exportSelectedJson());
    $("exportTleButton").addEventListener("click", () => this.exportSelectedTle());
    $("copyTleButton").addEventListener("click", async () => {
      if (!this.app.selected) return;
      try {
        await copyText(`${this.app.selected.name}\n${this.app.selected.l1}\n${this.app.selected.l2}`);
        showToast("TLE copied to clipboard", this.app.selected.name, "success");
      } catch {
        showToast("Clipboard unavailable", "Copy the element lines directly below.", "error");
      }
    });
    $("openPassPlanner").addEventListener("click", () => this.app.switchView("passes"));

    // Layers popover.
    const layersButton = $("layersButton");
    const layersPopover = $("layersPopover");
    layersButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = layersPopover.hidden;
      layersPopover.hidden = !open;
      layersButton.setAttribute("aria-expanded", String(open));
    });
    document.addEventListener("click", (event) => {
      if (!layersPopover.hidden && !event.target.closest(".layers-anchor")) {
        layersPopover.hidden = true;
        layersButton.setAttribute("aria-expanded", "false");
      }
    });

    const layerMap = {
      layerOrbit: "orbit", layerGroundTrack: "groundTrack", layerCoverage: "coverage",
      layerNight: "night", layerAtmosphere: "atmosphere", layerGraticule: "graticule",
      layerStations: "stations", layerLabels: "labels", layerClouds: "clouds",
    };
    for (const [id, key] of Object.entries(layerMap)) {
      $(id).addEventListener("change", (event) => {
        this.app.scene?.setLayers({ [key]: event.target.checked });
      });
    }
    $("markerSizeRange").value = String(this.markerScale);
    $("markerSizeValue").textContent = `${this.markerScale.toFixed(1)}×`;
    $("markerSizeRange").addEventListener("input", (event) => {
      this.markerScale = Number(event.target.value);
      $("markerSizeValue").textContent = `${this.markerScale.toFixed(1)}×`;
      this.app.scene?.setMarkerScale(this.markerScale);
      this.persistSettings();
    });

    // Camera controls.
    $("camReset").addEventListener("click", () => { this.app.setTrackMode(false); this.app.scene?.resetView(); });
    $("camZoomIn").addEventListener("click", () => this.app.scene?.zoomBy(0.78));
    $("camZoomOut").addEventListener("click", () => this.app.scene?.zoomBy(1.28));
    $("autoRotateToggle").addEventListener("click", () => this.toggleAutoRotate());
    $("snapshotButton").addEventListener("click", () => {
      const url = this.app.scene?.snapshotDataUrl();
      if (!url) { showToast("Globe snapshot unavailable", "WebGL is not active in this browser.", "error"); return; }
      const a = document.createElement("a");
      a.href = url;
      a.download = `orbital-globe-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast("Globe snapshot saved", "PNG downloaded to your device.", "success");
    });

    // Simulation time dock.
    $("simPlayButton").addEventListener("click", () => { this.app.simClock.togglePlay(); this.updateTimeHud(); });
    $("liveButton").addEventListener("click", () => this.app.resetLiveTime());
    document.querySelectorAll("[data-time-rate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.app.simClock.setRate(Number(btn.dataset.timeRate));
        this.updateTimeHud();
      });
    });
    $("timeScrub").addEventListener("input", (event) => {
      this.app.simClock.setOffsetMinutes(Number(event.target.value));
      this.updateTimeHud();
    });

    // Mobile pane switch.
    document.querySelectorAll("[data-mobile-pane]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pane = btn.dataset.mobilePane;
        document.querySelectorAll("[data-mobile-pane]").forEach((b) => b.classList.toggle("is-active", b === btn));
        $("view-tracker").dataset.activePane = pane;
        if (pane === "globe") setTimeout(() => this.app.scene?.resize(), 60);
      });
    });

    // TLE modal.
    $("importTleButton").addEventListener("click", () => openModal($("tleModal"), $("tleInput")));
    $("closeTleButton").addEventListener("click", () => closeModal($("tleModal")));
    $("tleFileInput").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      $("tleInput").value = await file.text();
      $("tleImportStatus").textContent = `Loaded ${file.name} (${file.size.toLocaleString()} bytes). Ready to validate.`;
    });
    $("confirmTleImport").addEventListener("click", () => this.importTleText());
  }

  initSettingsUI() {
    this.app.scene?.setMarkerScale(this.markerScale);
    this.app.scene?.setStationLabels(this.stationLabels);
    $("settingStationLabels").checked = this.stationLabels;
    $("settingAutoRotate").checked = Boolean(this.app.scene?.controls?.autoRotate);
    $("reducedMotionState").textContent = this.app.reducedMotion ? "Active" : "Motion enabled";
    $("settingAutoRotate").addEventListener("change", (e) => {
      this.app.scene?.setAutoRotate(e.target.checked);
      this.syncAutoRotateButton(e.target.checked);
    });
    $("settingStationLabels").addEventListener("change", (e) => {
      this.stationLabels = e.target.checked;
      this.app.scene?.setStationLabels(this.stationLabels);
      this.persistSettings();
    });
  }

  persistSettings() {
    writeJsonStorage(STORAGE_KEYS.settings, { markerScale: this.markerScale, stationLabels: this.stationLabels });
  }

  toggleAutoRotate() {
    const next = !Boolean(this.app.scene?.controls?.autoRotate);
    this.app.scene?.setAutoRotate(next);
    $("settingAutoRotate").checked = next;
    this.syncAutoRotateButton(next);
  }

  syncAutoRotateButton(active) {
    $("autoRotateToggle").classList.toggle("is-active", active);
    $("autoRotateToggle").setAttribute("aria-pressed", String(active));
  }

  applyPreset(categories, activeButtonId) {
    this.app.activeCategories = new Set(categories);
    this.query = "";
    $("catalogSearch").value = "";
    this.listMode = "all";
    document.querySelectorAll("[data-list-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.listMode === "all"));
    document.querySelectorAll(".quick-filter-row .chip").forEach((chip) => chip.classList.toggle("is-active", chip.id === activeButtonId));
    this.onFiltersChanged();
  }

  clearPresetHighlight() {
    document.querySelectorAll(".quick-filter-row .chip").forEach((chip) => chip.classList.remove("is-active"));
  }

  onFiltersChanged() {
    this.visibleLimit = 90;
    this.renderCategoryFilters();
    this.applyFilterToScene();
    this.renderList();
  }

  applyFilterToScene() {
    const activeCats = this.app.activeCategories;
    const shownCount = this.app.catalog.filter((item) => activeCats.has(item.category)).length;
    $("regimeRenderedLabel").textContent = `${shownCount.toLocaleString()} shown`;
    if (!this.app.scene?.ok || !this.app.catalog.length) return;
    const active = new Set();
    this.app.catalog.forEach((item, index) => {
      if (activeCats.has(item.category)) active.add(index);
    });
    this.app.scene.setActiveFilter(active);
  }

  refreshCatalogUI() {
    const catalog = this.app.catalog;
    $("catalogTotalBadge").textContent = catalog.length.toLocaleString();
    $("favoritesCount").textContent = String(this.favorites.size);
    this.renderCategoryFilters();
    this.renderLegend();
    this.renderRegimeBars();
    this.applyFilterToScene();
    this.renderList(true);

    $("catalogProvenance").textContent = `${catalog.length.toLocaleString()} unique catalog objects from ${this.app.groupStats.length} public CelesTrak element groups, loaded locally from scheduled repository snapshots. Positions are propagated in your browser with SGP4/SDP4 (satellite.js).`;
    $("sourceStatusList").innerHTML = this.app.groupStats.map((group) => `
      <div><span>${esc(group.label)}</span><span style="color:${group.ok ? "var(--green)" : "var(--accent)"}">${group.ok ? `${group.count.toLocaleString()} records` : "Unavailable"}</span></div>
    `).join("") + GROUPS.filter((g) => !this.app.groupStats.find((s) => s.key === g.key)).map((g) => `<div><span>${esc(g.label)}</span><span>—</span></div>`).join("");
  }

  renderCategoryFilters() {
    const container = $("categoryFilters");
    const counts = {};
    for (const item of this.app.catalog) counts[item.category] = (counts[item.category] || 0) + 1;
    container.innerHTML = CATEGORY_ORDER.map((key) => {
      const cat = CATEGORIES[key];
      const active = this.app.activeCategories.has(key);
      return `<button type="button" class="chip${active ? " is-active" : ""}" data-category="${key}" aria-pressed="${active}" title="Toggle ${esc(cat.label)}">
        <i class="cat-dot" style="background:${cat.color}"></i><span>${esc(cat.short)}</span><span class="chip-count">${(counts[key] || 0).toLocaleString()}</span>
      </button>`;
    }).join("");
  }

  renderLegend() {
    $("orbitLegend").innerHTML = CATEGORY_ORDER.map((key) => `<span><i class="cat-dot" style="background:${CATEGORIES[key].color}"></i>${esc(CATEGORIES[key].short)}</span>`).join("");
  }

  renderRegimeBars() {
    const counts = { LEO: 0, MEO: 0, GEO: 0, HEO: 0 };
    for (const item of this.app.catalog) {
      if (!this.app.activeCategories.has(item.category)) continue;
      const h = item.metrics?.apogeeKm ?? 400;
      counts[regimeForAltitude(h)] += 1;
    }
    const total = Math.max(1, Object.values(counts).reduce((a, b) => a + b, 0));
    $("regimeBars").innerHTML = Object.keys(REGIMES).map((key) => `
      <div class="regime-line"><span title="${REGIMES[key].title}">${key}</span>
        <div class="regime-track"><div class="regime-fill" style="width:${(counts[key] / total * 100).toFixed(1)}%;background:${REGIMES[key].color}"></div></div>
        <span style="text-align:right">${counts[key].toLocaleString()}</span>
      </div>
    `).join("");
  }

  renderList(force = false) {
    const altitudes = new Map();
    const enginePositions = this.app.engine?.positions || [];
    this.app.catalog.forEach((item, i) => altitudes.set(String(item.catalogId), enginePositions[i] ?? Number.NaN));

    this.filtered = filterCatalog(this.app.catalog, {
      query: this.query,
      activeCategories: this.app.activeCategories,
      mode: this.listMode,
      favoriteIds: this.favorites,
      recentIds: this.recents,
      positionAltitudes: altitudes,
      sortBy: this.sortBy,
    });

    const searchingAll = this.query.trim().length > 0;
    $("catalogResultCount").textContent = searchingAll
      ? `Searching all groups · ${this.filtered.length.toLocaleString()} found`
      : `${this.filtered.length.toLocaleString()} objects`;

    const slice = this.filtered.slice(0, this.visibleLimit);
    // Render only the bounded visible slice; row altitudes are refreshed in place between renders.
    void force;

    const html = slice.map((item) => {
      const cat = CATEGORIES[item.category] || CATEGORIES.other;
      const selected = this.app.selected?.catalogId === item.catalogId;
      const fav = this.favorites.has(String(item.catalogId));
      const alt = altitudes.get(String(item.catalogId));
      const altText = Number.isFinite(alt) ? `${alt < 1000 ? alt.toFixed(0) : alt.toFixed(0)} km` : item.imported ? "IMPORT" : "—";
      return `<div class="cat-row${selected ? " is-selected" : ""}" role="option" aria-selected="${selected}" tabindex="0" data-catalog-id="${esc(item.catalogId)}">
        <span class="cat-dot" style="background:${cat.color}"></span>
        <span style="min-width:0"><span class="cat-name">${esc(item.name)}</span><span class="cat-sub">#${esc(item.catalogId)}${item.imported ? " · session" : ""}</span></span>
        <span class="cat-right"><span class="cat-alt">${altText}</span><button type="button" class="cat-star${fav ? " is-saved" : ""}" data-star-id="${esc(item.catalogId)}" aria-label="${fav ? "Remove from saved" : "Save satellite"}" aria-pressed="${fav}">${fav ? "★" : "☆"}</button></span>
      </div>`;
    }).join("");

    const moreRow = this.filtered.length > this.visibleLimit
      ? `<div class="list-sentinel"><button type="button" class="btn btn--sm" id="loadMoreRowsBtn">Show more (${(this.filtered.length - this.visibleLimit).toLocaleString()} remaining)</button></div>`
      : `<div class="list-sentinel mono-sub">${slice.length ? "End of results" : "No matching objects — try clearing filters or importing a TLE."}</div>`;

    const listEl = $("catalogList");
    const prevScroll = listEl.scrollTop;
    listEl.innerHTML = html + moreRow;
    listEl.scrollTop = prevScroll;
  }

  updateRowAltitudes() {
    const enginePositions = this.app.engine?.positions || [];
    if (!enginePositions.length) return;
    $("catalogList").querySelectorAll(".cat-row").forEach((row) => {
      const item = this.app.byId.get(String(row.dataset.catalogId));
      if (!item) return;
      const idx = this.app.catalog.indexOf(item);
      const alt = enginePositions[idx];
      const el = row.querySelector(".cat-alt");
      if (el && Number.isFinite(alt)) el.textContent = `${Math.round(alt).toLocaleString()} km`;
    });
  }

  focusAdjacentRow(delta) {
    const rows = [...$("catalogList").querySelectorAll(".cat-row")];
    if (!rows.length) return;
    const current = rows.indexOf(document.activeElement.closest?.(".cat-row") || document.activeElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, current + delta))];
    next?.focus();
  }

  syncSelectionHighlight() {
    const selectedId = this.app.selected?.catalogId;
    $("catalogList").querySelectorAll(".cat-row").forEach((row) => {
      const active = String(row.dataset.catalogId) === String(selectedId);
      row.classList.toggle("is-selected", active);
      row.setAttribute("aria-selected", String(active));
    });
  }

  updateProfile(item) {
    this.altHistory = [];
    this.lastHistoryPush = 0;
    $("altRangeLabel").textContent = "Sampling…";
    this.lastNextPassCompute = -Infinity;
    this.nextPassCache = null;
    $("profileEmpty").hidden = true;
    $("profileContent").hidden = false;
    $("profileName").textContent = item.name;
    $("profileNorad").textContent = `NORAD ${item.catalogId} · ${item.groupLabel.toUpperCase()}`;
    const cat = CATEGORIES[item.category] || CATEGORIES.other;
    const badge = $("profileCategory");
    badge.textContent = cat.short;
    badge.style.color = cat.color;
    badge.style.borderColor = cat.color;
    $("profileTle").textContent = `${item.l1}\n${item.l2}`;
    $("mIncl").textContent = `${item.metrics?.inclinationDeg?.toFixed(3) ?? "—"}°`;
    $("mPeriod").textContent = formatPeriodShort(item.metrics?.periodMinutes);
    $("mApogeePerigee").textContent = `${Math.round(item.metrics?.apogeeKm ?? 0).toLocaleString()} / ${Math.round(item.metrics?.perigeeKm ?? 0).toLocaleString()} km`;
    $("mEcc").textContent = item.metrics?.eccentricity?.toFixed(6) ?? "—";
    $("mMeanMotion").textContent = item.metrics?.meanMotionRevPerDay ? `${item.metrics.meanMotionRevPerDay.toFixed(4)} rev/d` : "—";

    const epochState = classifyTimestamp(item.epochMs, Date.now(), { freshMs: 36 * 3600_000, staleMs: 7 * 86400_000 });
    const stateClass = epochState.state === "current" ? "tag--good" : epochState.state === "delayed" ? "tag--warn" : "";
    const stateLabel = epochState.state === "future" ? "FUTURE EPOCH" : epochState.state === "stale" ? "STALE ELEMENT SET" : epochState.state === "delayed" ? "EPOCH >36H" : "EPOCH CURRENT";
    $("epochFreshness").innerHTML = `<span class="tag ${stateClass}">${stateLabel}</span>${item.imported ? `<span class="tag tag--warn">SESSION IMPORT</span>` : `<span class="tag">SGP4/SDP4 PROPAGATION</span>`}`;
    $("mEpoch").textContent = item.epochMs ? new Date(item.epochMs).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—";

    this.updateTrackButton();
    this.syncProfileButtons();
    this.syncSelectionHighlight();
    this.updateTelemetry();
  }

  updateTrackButton() {
    const active = this.app.trackMode;
    $("trackButton").classList.toggle("is-active", active);
    $("trackButton").querySelector("span").textContent = active ? "Tracking" : "Track";
    $("trackButton").setAttribute("aria-pressed", String(active));
  }

  syncProfileButtons() {
    const item = this.app.selected;
    if (!item) return;
    const fav = this.favorites.has(String(item.catalogId));
    $("profileFavoriteButton").classList.toggle("is-saved", fav);
    $("profileFavoriteButton").setAttribute("aria-pressed", String(fav));
    $("profileFavoriteButton").setAttribute("aria-label", fav ? "Remove from favorites" : "Save to favorites");
    $("addCompareButton").textContent = this.app.compare.has(item.catalogId) ? "In compare ✓" : "+ Compare";
  }

  toggleFavorite(id) {
    const key = String(id);
    if (this.favorites.has(key)) {
      this.favorites.delete(key);
      showToast("Removed from saved objects");
    } else {
      this.favorites.add(key);
      showToast("Saved to favorites", "Stored in this browser.", "success");
    }
    writeJsonStorage(STORAGE_KEYS.favorites, [...this.favorites]);
    $("favoritesCount").textContent = String(this.favorites.size);
    this.syncProfileButtons();
    if (this.listMode === "favorites") this.renderList();
    else {
      const star = $("catalogList").querySelector(`[data-star-id="${key}"]`);
      if (star) {
        const saved = this.favorites.has(key);
        star.classList.toggle("is-saved", saved);
        star.textContent = saved ? "★" : "☆";
        star.setAttribute("aria-pressed", String(saved));
      }
    }
  }

  recordRecent(item) {
    const id = String(item.catalogId);
    this.recents = [id, ...this.recents.filter((r) => r !== id)].slice(0, 30);
    writeJsonStorage(STORAGE_KEYS.recents, this.recents);
  }

  updateTelemetry() {
    const item = this.app.selected;
    if (!item) return;
    const simDate = new Date(this.app.simClock.getTimeMs());
    const pv = satellite.propagate(item.satrec, simDate);
    if (!pv?.position || typeof pv.position === "boolean") return;
    const gmst = satellite.gstime(simDate);
    const gd = satellite.eciToGeodetic(pv.position, gmst);
    const altKm = gd.height;
    const speed = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
    const latDeg = satellite.degreesLat(gd.latitude);
    const lonDeg = satellite.degreesLong(gd.longitude);

    $("mAlt").textContent = altKm.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    $("mVel").textContent = speed.toFixed(2);
    $("mLat").textContent = `${Math.abs(latDeg).toFixed(2)}° ${latDeg >= 0 ? "N" : "S"}`;
    $("mLon").textContent = `${Math.abs(lonDeg).toFixed(2)}° ${lonDeg >= 0 ? "E" : "W"}`;
    $("mRegime").textContent = `${regimeForAltitude(altKm)} · ${REGIMES[regimeForAltitude(altKm)].title}`;
    const footprint = coverageFootprint(altKm, 5);
    $("mFootprint").textContent = `${Math.round(footprint.diameterKm).toLocaleString()} km (5° mask)`;
    $("mEpochAge").textContent = item.epochMs ? `Epoch ${formatAge(item.epochMs, Date.now())}` : "";

    const lit = sunlitFraction(satellite, item.satrec, simDate);
    $("mSunlit").textContent = lit == null ? "—" : lit > 0.95 ? "Sunlit · direct solar" : lit < 0.05 ? "In Earth eclipse" : `Penumbra · ${Math.round(lit * 100)}% lit`;

    const now = performance.now();
    if (now - this.lastHistoryPush > 1200) {
      this.lastHistoryPush = now;
      this.altHistory.push(altKm);
      if (this.altHistory.length > 90) this.altHistory.shift();
      $("orbitSparkline").innerHTML = sparklineMarkup(this.altHistory, 300, 50);
      if (this.altHistory.length > 1) {
        const min = Math.min(...this.altHistory), max = Math.max(...this.altHistory);
        $("altRangeLabel").textContent = `${min.toFixed(0)}–${max.toFixed(0)} km`;
      } else $("altRangeLabel").textContent = "Sampling…";
    }

    // Selected scene position for globe labels etc.
    item._lastAltKm = altKm;

    const wallNow = Date.now();
    if (wallNow - this.lastNextPassCompute > 25_000) {
      this.lastNextPassCompute = wallNow;
      const observer = this.app.observer;
      const passes = computePasses(item.satrec, this.app.simClock.getTimeMs(), observer, { horizonHours: 24, minElevationDeg: 10, maxPasses: 2 });
      this.nextPassCache = passes[0] || null;
      this.renderNextPassMini(this.nextPassCache, observer);
    } else if (this.nextPassCache) {
      // Keep countdown ticking without recomputing SGP4 passes.
      this.renderNextPassMini(this.nextPassCache, this.app.observer, true);
    }

  }

  renderNextPassMini(pass, observer, countdownOnly = false) {
    const container = $("nextPassMini");
    if (!pass) {
      container.innerHTML = `No pass above ${observer ? "the ground station" : "observer"} above 10° within 24h. <button type="button" class="text-btn" id="miniChangeObserver">Adjust station</button>`;
      $("miniChangeObserver")?.addEventListener("click", () => this.app.switchView("passes"));
      return;
    }
    const nowMs = this.app.simClock.getTimeMs();
    const activeNow = pass.aos <= nowMs && (pass.los || pass.aos) >= nowMs;
    const until = pass.aos - nowMs;
    if (!countdownOnly || !container.dataset.rendered || nowMs - Number(container.dataset.rendered) > 4000) {
      container.dataset.rendered = String(nowMs);
    }
    const status = activeNow
      ? `<span class="tag tag--good">ABOVE HORIZON NOW</span>`
      : `AOS in <strong>${esc(formatDurationShort(until))}</strong>`;
    container.innerHTML = `${status} · peak <strong>${pass.maxElevationDeg.toFixed(1)}°</strong><br><span class="mono-sub">${formatUtcTime(pass.aos)} UTC · ${esc(pass.aosCompass)} ${pass.aosAzDeg.toFixed(0)}° · station preset</span>`;
  }

  updateTimeHud() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    $("utcDate").textContent = now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).toUpperCase();
    $("utcClock").textContent = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;

    const simDate = new Date(this.app.simClock.getTimeMs());
    $("simTimeHud").textContent = `${simDate.toISOString().slice(0, 10)} ${simDate.toISOString().slice(11, 19)} UTC`;
    const offsetMin = Math.round(this.app.simClock.offsetMs / 60_000);
    const sign = offsetMin >= 0 ? "+" : "−";
    const abs = Math.abs(offsetMin);
    const offsetLabel = offsetMin === 0 ? "±00:00" : `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
    $("simOffsetLabel").textContent = offsetLabel;

    const isLive = this.app.simClock.isLive() && this.app.simClock.playing;
    $("simBadgeLabel").textContent = !this.app.simClock.playing
      ? "CLOCK PAUSED · SGP4 HELD"
      : this.app.simClock.isLive() ? "LIVE PROPAGATION" : `TIME OFFSET ${offsetLabel} · ${this.app.simClock.rate}×`;
    $("simBadgeDot").className = `status-dot ${isLive ? "status-dot--live" : "status-dot--warn"}`;
    $("liveButton").classList.toggle("is-live", this.app.simClock.isLive());
    $("liveButton").textContent = this.app.simClock.isLive() ? "LIVE" : "GO LIVE";

    document.querySelectorAll("[data-time-rate]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.timeRate) === this.app.simClock.rate);
    });
    $("simPlayIcon").innerHTML = this.app.simClock.playing ? '<path d="M8 5v14M16 5v14"/>' : '<path d="m7 4 13 8-13 8z"/>';
    $("simPlayButton").setAttribute("aria-label", this.app.simClock.playing ? "Pause propagation" : "Resume propagation");

    const scrubValue = Math.max(-720, Math.min(720, Math.round(this.app.simClock.offsetMs / 60_000)));
    if (document.activeElement !== $("timeScrub")) $("timeScrub").value = String(scrubValue);
  }

  exportSelectedJson() {
    const item = this.app.selected;
    if (!item) return;
    const date = new Date(this.app.simClock.getTimeMs());
    const pv = satellite.propagate(item.satrec, date);
    const gmst = satellite.gstime(date);
    const gd = pv?.position && typeof pv.position !== "boolean" ? satellite.eciToGeodetic(pv.position, gmst) : null;
    const payload = {
      disclaimer: "Position propagated with SGP4/SDP4 from TLE; not a direct observation. Not for navigation.",
      exportedAt: new Date().toISOString(),
      simulationTimeUtc: date.toISOString(),
      name: item.name,
      noradCatalogId: item.catalogId,
      category: item.category,
      sourceGroup: item.groupLabel,
      tle: { line1: item.l1, line2: item.l2, epochMs: item.epochMs, epochUtc: item.epochMs ? new Date(item.epochMs).toISOString() : null },
      orbitalElements: item.metrics,
      positionAtSimTime: gd ? {
        altitudeKm: Number(gd.height.toFixed(3)),
        latitudeDeg: Number(satellite.degreesLat(gd.latitude).toFixed(5)),
        longitudeDeg: Number(satellite.degreesLong(gd.longitude).toFixed(5)),
        velocityKmPerSec: Number(Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z).toFixed(4)),
      } : null,
    };
    downloadFile(`orbital-${item.catalogId}.json`, JSON.stringify(payload, null, 2), "application/json");
    showToast("Telemetry exported", `orbital-${item.catalogId}.json`, "success");
  }

  exportSelectedTle() {
    const item = this.app.selected;
    if (!item) return;
    downloadFile(`norad-${item.catalogId}.tle`, `${item.name}\n${item.l1}\n${item.l2}\n`);
    showToast("Element set exported", `norad-${item.catalogId}.tle`, "success");
  }

  importTleText() {
    const status = $("tleImportStatus");
    try {
      const records = parseImportedTle($("tleInput").value);
      let added = 0, replaced = 0;
      for (const rec of records) {
        const existing = this.app.byId.get(rec.catalogId);
        if (existing) {
          Object.assign(existing, rec, { category: existing.category });
          replaced += 1;
        } else {
          this.app.catalog.push(rec);
          this.app.byId.set(rec.catalogId, rec);
          added += 1;
        }
      }
      this.app.rebuildCatalogSystems();
      this.app.activeCategories.add("station");
      this.app.activeCategories.add("other");
      this.onFiltersChanged();
      this.app.selectSatellite(records[0], { focusCamera: true });
      closeModal($("tleModal"));
      status.textContent = "";
      showToast("Element set imported", `${added} added${replaced ? `, ${replaced} updated` : ""} for this session.`, "success");
    } catch (error) {
      status.textContent = error.message || "Invalid TLE text.";
      status.style.color = "var(--red)";
    }
  }

  getLiveForItem(item) {
    const date = new Date(this.app.simClock.getTimeMs());
    const pv = satellite.propagate(item.satrec, date);
    if (!pv?.position || typeof pv.position === "boolean") return null;
    const gd = satellite.eciToGeodetic(pv.position, satellite.gstime(date));
    return {
      altitudeKm: gd.height,
      velocityKmS: Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z),
      latDeg: satellite.degreesLat(gd.latitude),
      lonDeg: satellite.degreesLong(gd.longitude),
      look: this.app.observer ? currentLookAngles(item.satrec, date, this.app.observer) : null,
    };
  }
}
