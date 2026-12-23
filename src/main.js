
import * as THREE from "three";
import * as satellite from "satellite.js";
import { DEFAULT_ACTIVE_CATEGORIES } from "./orbit/constants.js";
import { SimulationClock } from "./orbit/simulation-clock.js";
import { PropagationEngine } from "./orbit/propagation-engine.js";
import { loadCatalog } from "./data/catalog-service.js";
import { currentLookAngles } from "./orbit/pass-service.js";
import { EarthScene } from "./scene/EarthScene.js";
import { FallbackStage } from "./ui/fallback-stage.js";
import { TrackerController } from "./ui/tracker-controller.js";
import { PassController } from "./ui/pass-controller.js";
import { EnvironmentController } from "./ui/environment-controller.js";
import { CompareDrawer } from "./components/compare-drawer.js";
import { CommandPalette } from "./components/command-palette.js";
import { $, closeModal, initModalDismissal, openModal, showToast } from "./ui/dom.js";

const VIEWS = ["tracker", "passes", "environment"];

const app = {
  catalog: [],
  byId: new Map(),
  groupStats: [],
  activeCategories: new Set(DEFAULT_ACTIVE_CATEGORIES),
  selected: null,
  selectedIndex: -1,
  trackMode: false,
  observer: null,
  activeView: "tracker",
  reducedMotion: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || false,
  simClock: new SimulationClock(),
  scene: null,
  engine: null,
  tracker: null,
  passController: null,
  environment: null,
  compare: null,
  commandPalette: null,
  selectSatellite,
  switchView,
  setTrackMode,
  toggleTrackMode,
  resetLiveTime,
  rebuildCatalogSystems,
};

let bootDismissed = false;
let passRafLast = 0;
const tmpPosArr = new Float32Array(3);
const tmpSelectedVec = new THREE.Vector3();

function dismissBoot() {
  if (bootDismissed) return;
  bootDismissed = true;
  const screen = $("bootScreen");
  if (!screen) return;
  screen.classList.add("is-dismissing");
  setTimeout(() => { screen.hidden = true; }, app.reducedMotion ? 10 : 460);
}

function initChrome() {
  // Workspace tabs with roving tabindex and arrow-key support.
  const tabButtons = VIEWS.map((view) => $(`tab-${view}`));
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
    btn.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const idx = tabButtons.indexOf(btn);
      const next = tabButtons[(idx + (event.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length];
      next.focus();
      switchView(next.dataset.view);
    });
  });
  document.querySelectorAll("[data-nav]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      switchView(link.dataset.nav);
    });
  });

  // Modals and settings.
  initModalDismissal();
  $("bootDismiss").addEventListener("click", dismissBoot);
  const openSettings = () => {
    $("reducedMotionState").textContent = app.reducedMotion ? "Active" : "Motion enabled";
    openModal($("settingsModal"), $("closeSettingsButton"));
  };
  $("settingsButton").addEventListener("click", openSettings);
  $("dataHealthButton").addEventListener("click", openSettings);
  $("closeSettingsButton").addEventListener("click", () => closeModal($("settingsModal")));

  $("clearLocalDataButton").addEventListener("click", () => {
    try {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith("orbital:"));
      keys.forEach((key) => localStorage.removeItem(key));
    } catch { /* storage unavailable */ }
    app.tracker?.favorites.clear();
    if (app.tracker) {
      app.tracker.recents = [];
      app.tracker.markerScale = 1.0;
      app.scene?.setMarkerScale(1);
      $("markerSizeRange").value = "1";
      $("markerSizeValue").textContent = "1.0×";
      app.tracker.refreshCatalogUI();
      app.tracker.syncProfileButtons();
    }
    showToast("Local browser data cleared", "Saved satellites, settings, and provider caches removed.", "success");
  });

  $("refreshCatalogButton").addEventListener("click", async () => {
    closeModal($("settingsModal"));
    showToast("Reloading element sets…", "Fetching the latest bundled TLE snapshots.");
    try {
      const fresh = await loadCatalog();
      const selectedId = app.selected?.catalogId;
      app.catalog = fresh.catalog;
      app.byId = fresh.byId;
      app.groupStats = fresh.groupStats;
      rebuildCatalogSystems();
      const stillThere = app.byId.get(selectedId) || app.catalog.find((i) => i.name.startsWith("ISS")) || app.catalog[0];
      if (stillThere) selectSatellite(stillThere, { focusCamera: false });
      app.tracker.refreshCatalogUI();
      app.passController.populateTargetSelect();
      app.passController.computeAndRender(true);
      showToast("Element sets reloaded", `${fresh.catalog.length.toLocaleString()} catalog objects updated.`, "success");
    } catch (error) {
      showToast("Catalog reload failed", error?.message || "Check network connection.", "error");
    }
  });

  // Command palette.
  app.commandPalette = new CommandPalette({
    getCatalog: () => app.catalog,
    commands: [
      { title: "Return simulation to live time", hint: "Shortcut: L", keywords: "live now reset clock", run: () => resetLiveTime() },
      { title: "Reset globe camera view", hint: "Fit whole Earth", keywords: "camera globe zoom reset", run: () => { setTrackMode(false); app.scene?.resetView(); switchView("tracker"); } },
      { title: "Toggle tracking selected object", hint: "Shortcut: T", keywords: "follow lock camera", run: () => toggleTrackMode() },
      { title: "Toggle Starlink constellation", hint: "Enable or hide Starlink markers", keywords: "starlink shell filter", run: () => {
        switchView("tracker");
        const active = app.activeCategories.has("starlink");
        if (active) app.activeCategories.delete("starlink"); else app.activeCategories.add("starlink");
        app.tracker.clearPresetHighlight();
        app.tracker.onFiltersChanged();
      } },
      { title: "Open Pass Planner", hint: "Visibility windows and skyplot", keywords: "passes visibility skyplot aos los", run: () => switchView("passes") },
      { title: "Open Space Environment", hint: "NOAA solar wind, Kp, X-ray flares", keywords: "space weather kp solar storm xray", run: () => switchView("environment") },
      { title: "Open settings and data sources", hint: "Layers, provenance, keyboard shortcuts", keywords: "settings help sources preferences", run: () => openModal($("settingsModal"), $("closeSettingsButton")) },
    ],
    onSelectSatellite: (item) => {
      if (!item) return;
      selectSatellite(item, { focusCamera: true });
      switchView("tracker");
    },
  });
  $("commandButton").addEventListener("click", () => app.commandPalette.isOpen ? app.commandPalette.close() : app.commandPalette.open());
  $("closeCommandButton").addEventListener("click", () => app.commandPalette.close());

  // Compare drawer.
  app.compare = new CompareDrawer({
    onSelectSatellite: (item) => selectSatellite(item, { focusCamera: true }),
  });
  $("compareButton").addEventListener("click", () => {
    if ($("compareDrawer").hidden) {
      if (!app.compare.items.length && app.selected) app.compare.add(app.selected);
      else app.compare.open();
    } else app.compare.close();
  });

  // Keyboard shortcuts.
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      app.commandPalette.isOpen ? app.commandPalette.close() : app.commandPalette.open();
      return;
    }
    const target = event.target;
    const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector(".modal-backdrop:not([hidden])")) return;

    if (event.key === "/") {
      event.preventDefault();
      switchView("tracker");
      if (window.innerWidth <= 1020) setMobilePane("catalog");
      $("catalogSearch").focus();
    } else if (event.key === "1") switchView("tracker");
    else if (event.key === "2") switchView("passes");
    else if (event.key === "3") switchView("environment");
    else if (event.key.toLowerCase() === "t") toggleTrackMode();
    else if (event.key.toLowerCase() === "l") resetLiveTime();
    else if (event.code === "Space" && target?.tagName !== "BUTTON") {
      event.preventDefault();
      app.simClock.togglePlay();
      app.tracker?.updateTimeHud();
    }
  });

  // Media query change updates reduced-motion behavior live.
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.addEventListener("change", (event) => {
    app.reducedMotion = event.matches;
    if (app.scene) app.scene.reducedMotion = event.matches;
  });

  window.addEventListener("hashchange", handleHashNavigation);
}

function setMobilePane(pane) {
  document.querySelectorAll("[data-mobile-pane]").forEach((b) => b.classList.toggle("is-active", b.dataset.mobilePane === pane));
  $("view-tracker").dataset.activePane = pane;
  if (pane === "globe") setTimeout(() => app.scene?.resize(), 60);
}

function handleHashNavigation() {
  const hash = location.hash.replace(/^#/, "");
  if (VIEWS.includes(hash)) { switchView(hash); return; }
  const match = hash.match(/sat=(\w+)/);
  if (match && app.byId.size) {
    const item = app.byId.get(match[1]);
    if (item) {
      switchView("tracker");
      selectSatellite(item, { focusCamera: true });
    }
  }
}

function switchView(name) {
  if (!VIEWS.includes(name)) name = "tracker";
  app.activeView = name;
  for (const view of VIEWS) {
    const panel = $(`view-${view}`);
    const active = view === name;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
    const tab = $(`tab-${view}`);
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  if (name === "tracker") {
    setTimeout(() => app.scene?.resize(), 30);
  } else if (name === "passes" && app.passController) {
    app.passController.populateTargetSelect();
    app.passController.computeAndRender(true);
    setTimeout(() => app.passController.renderMapFrame(app.simClock.getTimeMs()), 50);
  } else if (name === "environment" && app.environment) {
    app.environment.loadAll(false);
  }

  try {
    const nextHash = name === "tracker" && app.selected ? `#sat=${app.selected.catalogId}` : `#${name}`;
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  } catch { /* sandboxed history restrictions */ }
}

function selectSatellite(item, { focusCamera = false, recordRecent = true, fromCatalog = false } = {}) {
  if (!item || !app.catalog.length) return;
  const canonical = app.byId.get(String(item.catalogId)) || item;
  const index = app.catalog.findIndex((entry) => entry.catalogId === canonical.catalogId);
  const changed = app.selected?.catalogId !== canonical.catalogId;
  app.selected = canonical;
  app.selectedIndex = index >= 0 ? index : 0;

  app.scene?.setSelected(canonical, app.selectedIndex);
  app.scene?.setTrackMode(app.trackMode);
  app.tracker?.applyFilterToScene();
  app.tracker?.updateProfile(canonical);
  if (recordRecent) app.tracker?.recordRecent(canonical);
  app.passController?.onTargetChanged();

  if (focusCamera && app.activeView === "tracker") {
    setTimeout(() => app.scene?.focusOnSelected(), 60);
  } else if (app.trackMode && changed) {
    setTimeout(() => app.scene?.focusOnSelected(), 60);
  }

  if (fromCatalog && window.innerWidth <= 1020) setMobilePane("telemetry");

  try {
    if (app.activeView === "tracker") history.replaceState(null, "", `#sat=${canonical.catalogId}`);
  } catch { /* ignore */ }
}

function setTrackMode(enabled) {
  if (enabled && !app.selected) { showToast("Select a satellite first", "Choose an object to lock tracking."); return; }
  app.trackMode = Boolean(enabled);
  app.scene?.setTrackMode(app.trackMode);
  app.tracker?.updateTrackButton();
  if (app.trackMode) {
    setTimeout(() => app.scene?.focusOnSelected(), 40);
    showToast("Tracking engaged", `${app.selected.name} locked at screen center. Camera orbit remains interactive.`, "success");
  }
}

function toggleTrackMode() {
  setTrackMode(!app.trackMode);
  if (!app.trackMode) app.scene?.flyTo(app.cameraSafePosition(), new THREE.Vector3(0, 0, 0), 650);
}

// Smoothly pull camera target back toward Earth's center when disengaging tracking.
app.cameraSafePosition = () => {
  if (!app.scene?.ok) return new THREE.Vector3(-1.4, 1.05, 2.45);
  const cam = app.scene.camera.position.clone();
  if (cam.length() < 1.5) cam.setLength(2.45);
  else if (cam.length() > 4) cam.setLength(2.85);
  return cam;
};

function resetLiveTime() {
  app.simClock.resetLive();
  app.engine?.propagate(app.simClock.getTimeMs());
  app.tracker?.updateTimeHud();
  app.tracker?.updateTelemetry();
}

function rebuildCatalogSystems() {
  // Rebuild index mapping so imported/replaced records propagate in worker and scene.
  app.byId = new Map(app.catalog.map((item) => [String(item.catalogId), item]));
  app.engine?.init(app.catalog);
  app.scene?.setCatalog(app.catalog);
  app.scene?.setObserver(app.observer);
  app.engine?.propagate(app.simClock.getTimeMs());
  app.tracker?.refreshCatalogUI();
  if (app.selected) {
    const updated = app.byId.get(app.selected.catalogId) || app.selected;
    selectSatellite(updated, { focusCamera: false, recordRecent: false });
  }
}

function setupScene() {
  app.scene = new EarthScene({
    mount: $("globeMount"),
    labelsEl: $("globeLabels"),
    tooltipEl: $("hoverTooltip"),
    reducedMotion: app.reducedMotion,
    onSelect: (item) => {
      selectSatellite(item, { focusCamera: false });
      if (window.innerWidth <= 1020) showToast(item.name, "Open Telemetry in the pane switcher to inspect details.");
    },
  });
  if (!app.scene.ok) {
    $("globePoster").hidden = true;
    setTimeout(() => { app.fallbackStage = new FallbackStage(app, $("globeStage")); }, 50);
    showToast("3D WebGL unavailable", "Interactive 2D orbital map active. Pass planning and telemetry remain functional.");
  } else {
    // Remove poster once the first GPU frame renders.
    const checkReady = setInterval(() => {
      if (window.__SCENE_READY__) {
        $("globePoster").hidden = true;
        clearInterval(checkReady);
      }
    }, 120);
    setTimeout(() => clearInterval(checkReady), 12_000);
  }

  app.scene.positionProvider = (index, simTimeMs, out) => {
    const coords = app.engine?.getScenePosition(index, simTimeMs, tmpPosArr);
    if (coords) out.set(coords[0], coords[1], coords[2]);
    else out.set(0, 0, 0);
  };

  app.scene.selectedWorldPositionProvider = (index, simTimeMs) => {
    const item = app.catalog[index];
    if (!item) return null;
    const pv = satellite.propagate(item.satrec, new Date(simTimeMs));
    if (!pv?.position || typeof pv.position === "boolean") return null;
    tmpSelectedVec.set(pv.position.x / 6378.135, pv.position.z / 6378.135, -pv.position.y / 6378.135);
    return tmpSelectedVec;
  };

  app.scene.currentLookProvider = () => {
    if (!app.selected || !app.observer) return null;
    return currentLookAngles(app.selected.satrec, new Date(app.simClock.getTimeMs()), app.observer);
  };

  app.scene.timeProvider = () => new Date(app.simClock.getTimeMs());
  app.scene.simTimeMsProvider = () => app.simClock.getTimeMs();
  app.scene.start();
}

async function bootstrap() {
  initChrome();
  setupScene();
  app.simTimeMsProviderInit = true;

  // Load initial catalog and show progress.
  let initial;
  try {
    initial = await loadCatalog({
      onProgress: (fraction, label) => {
        $("bootProgress").style.width = `${Math.max(8, Math.round(fraction * 95))}%`;
        $("bootStatus").textContent = label;
      },
    });
  } catch (error) {
    $("bootStatus").textContent = "Catalog load failed. Check connection and reload.";
    $("appState").textContent = "DATA ERROR";
    showToast("Failed to load satellite catalog", error?.message || "Network error", "error");
    setTimeout(dismissBoot, 2600);
    return;
  }

  app.catalog = initial.catalog;
  app.byId = initial.byId;
  app.groupStats = initial.groupStats;
  $("bootStatus").textContent = `Propagating ${app.catalog.length.toLocaleString()} orbital element sets…`;
  $("bootProgress").style.width = "96%";

  app.engine = new PropagationEngine();
  app.tracker = new TrackerController(app);
  app.passController = new PassController(app);
  app.environment = new EnvironmentController();

  app.compare.liveProvider = (item) => app.tracker.getLiveForItem(item);

  app.engine.onBatch = () => {
    app.tracker.updateRowAltitudes();
    if (app.tracker.sortBy === "altitude") app.tracker.renderList();
    $("appState").textContent = "SGP4 LIVE";
    $("appStateLight").className = "status-dot status-dot--live";
    if (app.compare) app.compare.updateLive();
  };

  app.engine.init(app.catalog);
  app.scene.setCatalog(app.catalog);
  app.scene.setObserver(app.observer);
  app.engine.propagate(app.simClock.getTimeMs());

  app.tracker.initSettingsUI();
  app.tracker.refreshCatalogUI();

  // Choose initial object: deep link or ISS by default.
  const hashMatch = location.hash.match(/sat=(\w+)/);
  const initialHashView = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "tracker";
  const defaultItem = (hashMatch && app.byId.get(hashMatch[1]))
    || app.byId.get("25544")
    || app.catalog.find((item) => item.category === "station")
    || app.catalog[0];

  if (defaultItem) selectSatellite(defaultItem, { focusCamera: false, recordRecent: false });
  app.passController.populateTargetSelect();
  app.passController.computeAndRender(false);
  app.tracker.updateTimeHud();

  switchView(initialHashView);
  if (app.activeView === "tracker" && defaultItem) {
    try { history.replaceState(null, "", `#sat=${defaultItem.catalogId}`); } catch { /* ignore */ }
  }

  // Ensure initial positions are propagated before dismissing loading panel.
  setTimeout(dismissBoot, app.reducedMotion ? 100 : 650);

  // Periodic engine and UI updates.
  setInterval(() => app.engine?.propagate(app.simClock.getTimeMs()), 450);
  setInterval(() => app.tracker?.updateTelemetry(), 500);
  setInterval(() => app.tracker?.updateTimeHud(), 250);
  setInterval(() => { if (app.compare && !$("compareDrawer").hidden) app.compare.updateLive(); }, 1500);

  // Background prefetch of space weather snapshots so the Environment tab opens instantly.
  setTimeout(() => app.environment?.loadAll(false), 1800);

  // Render loop for 2D ground map when Pass Planner is visible.
  const mapLoop = (now) => {
    if (app.activeView === "passes" && now - passRafLast > 100) {
      passRafLast = now;
      app.passController?.renderMapFrame(app.simClock.getTimeMs());
    }
    requestAnimationFrame(mapLoop);
  };
  requestAnimationFrame(mapLoop);

  // Handle deep links after initial catalog is ready.
  handleHashNavigation();

  // PWA service worker registration (never blocks UI).
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register(new URL("./sw.js", document.baseURI).href).catch(() => {});
    });
  }

  // Public read/debug hooks for testing and power users.
  window.__ORBITAL__ = {
    app,
    getSceneStats: () => app.scene?.getStats() || { webgl: false },
    selectById: (id) => { const item = app.byId.get(String(id)); if (item) selectSatellite(item, { focusCamera: false }); return Boolean(item); },
    switchView,
  };
}

bootstrap();
