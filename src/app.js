import { DataClient, isJsonArray, isJsonObject } from "./data-client.js";
import {
  categoryFor, classifyTimestamp, earthRadiusScale, formatAge, formatUtc,
  normalizeFlares, normalizeKp, normalizeSolarWind, observerElevation,
  orbitMetrics, parseTLE, predictPasses, sunlitFraction,
} from "./core.js";

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));
const CITIES = [
  ["NEW YORK", "America/New_York", 40.71, -74.01], ["LOS ANGELES", "America/Los_Angeles", 34.05, -118.24],
  ["TORONTO", "America/Toronto", 43.65, -79.38], ["MEXICO CITY", "America/Mexico_City", 19.43, -99.13],
  ["SAO PAULO", "America/Sao_Paulo", -23.55, -46.63], ["LONDON", "Europe/London", 51.51, -0.13],
  ["PARIS", "Europe/Paris", 48.86, 2.35], ["BERLIN", "Europe/Berlin", 52.52, 13.4],
  ["CAIRO", "Africa/Cairo", 30.04, 31.24], ["DUBAI", "Asia/Dubai", 25.2, 55.27],
  ["DELHI", "Asia/Kolkata", 28.61, 77.21], ["MUMBAI", "Asia/Kolkata", 19.08, 72.88],
  ["SINGAPORE", "Asia/Singapore", 1.35, 103.82], ["BEIJING", "Asia/Shanghai", 39.9, 116.41],
  ["TOKYO", "Asia/Tokyo", 35.68, 139.65], ["SYDNEY", "Australia/Sydney", -33.87, 151.21],
];
const GROUPS = [
  ["stations", "./data/stations.tle"], ["gps-ops", "./data/gps-ops.tle"],
  ["weather", "./data/weather.tle"], ["geo", "./data/geo.tle"],
  ["science", "./data/science.tle"], ["starlink", "./data/starlink.tle"],
];
const REGIONS = {
  atlantic: { name: "NORTH ATLANTIC", lat: 40, lon: -45 },
  pacific: { name: "CENTRAL PACIFIC", lat: 5, lon: -150 },
  indian: { name: "INDIAN OCEAN", lat: -20, lon: 80 },
  southern: { name: "SOUTHERN OCEAN", lat: -55, lon: 0 },
};
const CATEGORIES = {
  station: { label: "Space station", color: 0x70cddd, description: "Crewed or modular station in low Earth orbit." },
  starlink: { label: "Starlink constellation", color: 0xd9ba79, description: "Object from the published Starlink element set." },
  navigation: { label: "Navigation satellite", color: 0xa398d4, description: "GPS operational satellite in medium Earth orbit." },
  weather: { label: "Weather / Earth observation", color: 0x76c4a2, description: "Object from the supplied weather and Earth-observation group." },
  geostationary: { label: "Geostationary group", color: 0xd19b73, description: "Object supplied in the CelesTrak GEO group; not necessarily exactly geostationary." },
  other: { label: "Science / other object", color: 0x93a8bb, description: "Catalogued science object or imported element set." },
};
const SOURCES = [
  ["catalog", "CelesTrak / SGP4 element sets", "Bundled TLE snapshots"],
  ["solar", "NOAA / solar wind", "RTSW snapshot"], ["kp", "NOAA / planetary K-index", "Geomagnetic index"],
  ["flare", "NOAA / GOES X-ray flares", "Seven-day event snapshot"],
  ["weather", "Open-Meteo / weather", "Numerical forecast model"],
  ["air", "Open-Meteo / CAMS air quality", "Atmospheric model estimates"],
  ["ocean", "Open-Meteo / marine", "Marine model point"],
  ["eonet", "NASA EONET / open events", "Natural-events API"],
  ["usgs", "USGS / earthquakes", "Past-day GeoJSON"],
];
const STATE_NAMES = {
  idle: "NOT REQUESTED", loading: "UPDATING", current: "CURRENT", available: "AVAILABLE",
  delayed: "DELAYED", cached: "CACHED", stale: "STALE", error: "ERROR",
  unavailable: "UNAVAILABLE", future: "FUTURE TIMESTAMP", partial: "PARTIAL",
};
const MAX_OBJECTS = 16_000;
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;
const client = new DataClient({ timeoutMs: 12_000, maxCacheChars: 420_000 });

let storage = null;
try { storage = localStorage; } catch { /* Browser storage is optional. */ }
let THREE = null, sat = null, OrbitControls = null;
let objects = [], byId = new Map(), selected = null, iss = null;
let hidden = new Set(), filter = "all", limit = 80, favorites = new Set(), comparing = new Set();
let sources = new Map(SOURCES.map(([key]) => [key, { state: "idle", observedAt: null, detail: "Not requested", error: "" }]));
let snapshotMeta = null, currentObserver = cityObserver(CITIES[0]), analysisTime = new Date();
let scene = null, camera = null, renderer = null, controls = null, raycaster = null;
let textureRequest = 0;
let earth = null, pointCloud = null, cityLayer = null, selectedMarker = null, orbitLine = null;
let pointPositions = null, pointColors = null, renderHandle = 0, sceneDirty = true, lastFrame = 0, cameraFlight = null;
let propagationBusy = false, propagationAgain = false, propagationCycle = 0, lastPositionUpdate = null;
let currentView = "explore", arranged = false, searchDebounce = 0, replayTimer = 0;
let windData = null, geonet = null, quakeFeed = null;

function setApp(label, state = "loading") {
  $("appState").textContent = label;
  $("appStateLight").dataset.state = state;
}
function stateLabel(state) { return STATE_NAMES[state] ?? String(state ?? "unknown").toUpperCase(); }
function setLabel(id, text, state) {
  const node = $(id);
  if (!node) return;
  node.textContent = text;
  if (state) node.dataset.state = state;
}
function setSource(key, value) {
  sources.set(key, { ...(sources.get(key) ?? {}), ...value });
  renderSourceTable();
}
function renderSourceTable() {
  const body = $("sourceRows");
  if (!body) return;
  body.replaceChildren();
  for (const [key, name, defaultDetail] of SOURCES) {
    const value = sources.get(key) ?? { state: "idle" };
    const row = document.createElement("div");
    row.className = "source-row";
    row.setAttribute("role", "row");
    const nameNode = document.createElement("span");
    nameNode.className = "source-row__name";
    nameNode.setAttribute("role", "cell");
    nameNode.textContent = name;
    const stateNode = document.createElement("span");
    stateNode.className = "source-row__state";
    stateNode.dataset.state = value.state ?? "idle";
    stateNode.setAttribute("role", "cell");
    stateNode.textContent = stateLabel(value.state);
    stateNode.title = value.error || value.detail || "";
    const observation = document.createElement("span");
    observation.className = "source-row__observation";
    observation.setAttribute("role", "cell");
    observation.textContent = value.observedAt ? formatUtc(value.observedAt) : value.state === "idle" ? "Not checked" : "Time not reported";
    const detail = document.createElement("span");
    detail.className = "source-row__detail";
    detail.setAttribute("role", "cell");
    detail.textContent = `${value.detail || defaultDetail}${value.error ? ` · ${value.error}` : ""}`;
    detail.title = detail.textContent;
    row.append(nameNode, stateNode, observation, detail);
    body.appendChild(row);
  }
  const checked = [...sources.values()].filter((source) => !["idle", "loading"].includes(source.state));
  const dataCount = checked.filter((source) => ["current", "available", "delayed", "cached", "stale", "future", "partial"].includes(source.state)).length;
  const issues = checked.filter((source) => ["unavailable", "error", "stale", "partial", "delayed", "future"].includes(source.state)).length;
  $("sourceSummary").textContent = checked.length
    ? `${dataCount}/${checked.length} feeds returned data${issues ? ` · ${issues} need attention` : ""}`
    : "Provider checks have not completed";
}

function initNavigation() {
  document.querySelectorAll("[role=tab][data-view]").forEach((tab) => {
    tab.addEventListener("click", () => showView(tab.dataset.view));
    tab.addEventListener("keydown", (event) => {
      const tabs = [...document.querySelectorAll("[role=tab][data-view]")];
      const index = tabs.indexOf(tab);
      const next = event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
        : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length]
          : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : null;
      if (next) { event.preventDefault(); next.focus(); next.click(); }
    });
  });
  document.querySelectorAll("[data-go-view]").forEach((link) => link.addEventListener("click", (event) => {
    event.preventDefault(); showView(link.dataset.goView);
  }));
}
function showView(name) {
  if (!["explore", "monitor", "analyze"].includes(name)) return;
  currentView = name;
  document.querySelectorAll("[role=tab][data-view]").forEach((tab) => {
    const active = tab.dataset.view === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll(".view[role=tabpanel]").forEach((view) => {
    const active = view.id === `view-${name}`;
    view.hidden = !active;
    view.classList.toggle("is-active", active);
  });
  if (name === "analyze") requestAnimationFrame(drawAnalysis);
  if (name === "monitor") requestAnimationFrame(renderSolarChart);
  if (name === "explore") invalidateScene();
  else if (renderHandle) { cancelAnimationFrame(renderHandle); renderHandle = 0; }
}
function initSelects() {
  const options = CITIES.map(([name], index) => `<option value="${index}">${esc(name)}</option>`).join("");
  $("weatherCity").innerHTML = options;
  $("observerCity").innerHTML = options;
  $("weatherCity").value = "0";
  $("observerCity").value = "0";
  $("oceanRegion").value = "atlantic";
}
function initClock() {
  const clocks = CITIES.map(([name, zone]) => {
    const cell = document.createElement("div"), place = document.createElement("div"), time = document.createElement("div"), date = document.createElement("div");
    cell.className = "clock-cell"; place.className = "clock-cell__place"; time.className = "clock-cell__time"; date.className = "clock-cell__date";
    place.textContent = name; cell.append(place, time, date); $("worldClocks").appendChild(cell);
    return {
      time, date,
      formatTime: new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }),
      formatDate: new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric" }),
    };
  });
  const tick = () => {
    const now = new Date(), iso = now.toISOString();
    $("utcClock").textContent = `UTC ${iso.slice(11, 19)}`;
    $("utcClock").dateTime = iso;
    for (const clock of clocks) { clock.time.textContent = clock.formatTime.format(now); clock.date.textContent = clock.formatDate.format(now); }
  };
  tick();
  setInterval(tick, 1_000);
}

function initControls() {
  $("satelliteSearch").addEventListener("input", () => {
    $("clearSearch").hidden = !$("satelliteSearch").value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => { limit = 80; renderCatalog(); }, 100);
  });
  $("clearSearch").addEventListener("click", () => {
    $("satelliteSearch").value = ""; $("clearSearch").hidden = true; limit = 80; renderCatalog(); $("satelliteSearch").focus();
  });
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => {
    filter = button.dataset.filter; limit = 80;
    document.querySelectorAll("[data-filter]").forEach((candidate) => {
      const active = candidate === button;
      candidate.classList.toggle("is-active", active);
      candidate.setAttribute("aria-pressed", String(active));
    });
    renderCatalog();
  }));
  $("satelliteList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-id]");
    if (button) selectObject(byId.get(button.dataset.id));
  });
  $("loadMore").addEventListener("click", () => { limit += 80; renderCatalog(); });
  $("retryCatalog").addEventListener("click", loadCatalog);
  $("importTle").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", importTleFile);
  $("resetView").addEventListener("click", resetCamera);
  $("autoRotate").addEventListener("change", invalidateScene);
  $("followSelected").addEventListener("change", () => {
    if ($("followSelected").checked && selected) flyTo(selected);
    else { cameraFlight = null; invalidateScene(); }
  });
  $("showCities").addEventListener("change", (event) => { if (cityLayer) cityLayer.visible = event.target.checked; invalidateScene(); });
  $("showTrail").addEventListener("change", (event) => {
    if (!event.target.checked) removeOrbitLine();
    else if (selected) drawOrbitLine(selected, analysisTime);
  });
  $("earthLayer").addEventListener("change", (event) => loadEarthTexture(event.target.value));
  $("cinemaMode").addEventListener("click", toggleFullscreen);
  $("exitCinema").addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", () => { $("cinemaMode").textContent = document.fullscreenElement ? "EXIT FULL SCREEN" : "FULL SCREEN"; resizeScene(); });
  document.querySelectorAll("[data-category-toggle]").forEach((input) => input.addEventListener("change", () => {
    if (input.checked) hidden.delete(input.dataset.categoryToggle);
    else hidden.add(input.dataset.categoryToggle);
    renderCatalog();
    if (selected && hidden.has(selected.category)) removeOrbitLine();
    void propagateAll().then(() => { if (selected && !hidden.has(selected.category) && $("showTrail").checked) drawOrbitLine(selected, analysisTime); });
  }));
  $("favoriteButton").addEventListener("click", toggleFavorite);
  $("compareButton").addEventListener("click", toggleComparison);
  $("showInAnalysis").addEventListener("click", () => showView("analyze"));
  $("analysisSelectObject").addEventListener("click", () => showView("explore"));
  $("refreshSpace").addEventListener("click", () => loadSpace(true));
  $("refreshWeather").addEventListener("click", () => loadWeather(true));
  $("refreshAir").addEventListener("click", () => loadAir(true));
  $("refreshOcean").addEventListener("click", () => loadOcean(true));
  $("refreshEvents").addEventListener("click", () => loadEvents(true));
  $("weatherCity").addEventListener("change", () => { loadWeather(true); loadAir(true); });
  $("observerCity").addEventListener("change", () => setObserverFromCity(Number($("observerCity").value)));
  $("oceanRegion").addEventListener("change", () => loadOcean(true));
  $("useLocation").addEventListener("click", useDeviceLocation);
  $("predictPasses").addEventListener("click", calculatePasses);
  $("timelineSlider").addEventListener("input", () => {
    analysisTime = new Date(Date.now() + Number($("timelineSlider").value) * 3_600_000);
    updateTimelineLabel(); drawAnalysis();
    if (selected && $("showTrail").checked) drawOrbitLine(selected, analysisTime);
  });
  $("timelineReset").addEventListener("click", resetTimeline);
  $("replayToggle").addEventListener("click", toggleReplay);
  $("toggleArrange").addEventListener("click", toggleArrange);
  initArrange();
}

function initScene(THREElib, controlsLib) {
  THREE = THREElib; OrbitControls = controlsLib.OrbitControls;
  try {
    const canvas = $("globe");
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, REDUCED_MOTION ? 1 : 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(39, 1, 0.05, 150);
    camera.position.set(0, 0.55, 3.55);
    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = !REDUCED_MOTION; controls.dampingFactor = 0.065;
    controls.enablePan = false; controls.minDistance = 1.22; controls.maxDistance = 28;
    controls.rotateSpeed = 0.5; controls.zoomSpeed = 0.82;
    controls.addEventListener("change", invalidateScene);
    raycaster = new THREE.Raycaster(); raycaster.params.Points.threshold = 0.035;
    scene.add(new THREE.AmbientLight(0x8ca0b5, 1.15));
    const key = new THREE.DirectionalLight(0xf1f6f7, 2.4); key.position.set(-4, 3, 5); scene.add(key);
    const fill = new THREE.DirectionalLight(0x347597, 0.45); fill.position.set(4, -2, -4); scene.add(fill);
    earth = new THREE.Mesh(new THREE.SphereGeometry(1, 72, 48), new THREE.MeshStandardMaterial({ color: 0x315c87, roughness: 1, metalness: 0.02 }));
    scene.add(earth); loadEarthTexture("blue");
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.035, 48, 32), new THREE.MeshBasicMaterial({ color: 0x3b8eb0, transparent: true, opacity: 0.055, side: THREE.BackSide, depthWrite: false })));
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.012, 48, 32), new THREE.MeshBasicMaterial({ color: 0x77bdd0, transparent: true, opacity: 0.055, side: THREE.BackSide, depthWrite: false })));
    addStars(); addCities(); initPointCloud();
    selectedMarker = new THREE.Mesh(new THREE.SphereGeometry(0.022, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: true, depthWrite: false }));
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(0.032, 0.041, 32),
      new THREE.MeshBasicMaterial({ color: 0x81baff, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide })
    );
    selectedMarker.add(halo);
    selectedMarker.visible = false; selectedMarker.renderOrder = 5; scene.add(selectedMarker);
    canvas.addEventListener("pointerdown", (event) => { canvas.dataset.down = `${event.clientX},${event.clientY}`; });
    canvas.addEventListener("pointerup", pickSatellite);
    canvas.addEventListener("pointermove", hoverSatellite);
    canvas.addEventListener("pointerleave", () => { $("hoverTip").hidden = true; });
    addEventListener("resize", resizeScene, { passive: true });
    resizeScene(); invalidateScene();
    $("sceneCoordinate").textContent = "EARTH-FIXED SUBPOINTS · SGP4 / TLE ESTIMATES";
  } catch (error) {
    console.warn("WebGL scene unavailable", error);
    $("globeFallback").hidden = false; $("globe").hidden = true;
    $("sceneCoordinate").textContent = "3D VIEW UNAVAILABLE · CATALOG AND ANALYSIS REMAIN AVAILABLE";
  }
}
function addStars() {
  const count = 820, values = new Float32Array(count * 3);
  let seed = 20261220;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4_294_967_296; };
  for (let i = 0; i < count; i += 1) {
    const az = random() * Math.PI * 2, vertical = random() * 2 - 1, radius = 30 + random() * 4, horizontal = Math.sqrt(1 - vertical * vertical);
    values.set([radius * horizontal * Math.cos(az), radius * vertical, radius * horizontal * Math.sin(az)], i * 3);
  }
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute("position", new THREE.BufferAttribute(values, 3));
  const stars = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xa9bfd1, size: 0.028, transparent: true, opacity: 0.58 }));
  stars.frustumCulled = false; scene.add(stars);
}
function initPointCloud() {
  pointPositions = new Float32Array(MAX_OBJECTS * 3); pointColors = new Float32Array(MAX_OBJECTS * 3);
  const geometry = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(pointPositions, 3); pos.setUsage(THREE.DynamicDrawUsage);
  const colors = new THREE.BufferAttribute(pointColors, 3); colors.setUsage(THREE.StaticDrawUsage);
  geometry.setAttribute("position", pos); geometry.setAttribute("color", colors); geometry.setDrawRange(0, 0);
  const dot = document.createElement("canvas"); dot.width = dot.height = 32;
  const ctx = dot.getContext("2d");
  if (ctx) { const gradient = ctx.createRadialGradient(16, 16, 2, 16, 16, 15); gradient.addColorStop(0, "white"); gradient.addColorStop(.72, "rgba(255,255,255,.92)"); gradient.addColorStop(1, "rgba(255,255,255,0)"); ctx.fillStyle = gradient; ctx.fillRect(0, 0, 32, 32); }
  pointCloud = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.026, map: new THREE.CanvasTexture(dot), vertexColors: true, transparent: true, alphaTest: 0.12, depthWrite: false }));
  pointCloud.frustumCulled = false; scene.add(pointCloud);
}
function addCities() {
  cityLayer = new THREE.Group(); scene.add(cityLayer);
  for (const [name, , lat, lon] of CITIES) {
    const marker = new THREE.Mesh(new THREE.SphereGeometry(.009, 8, 6), new THREE.MeshBasicMaterial({ color: 0x7fc6d3, transparent: true, opacity: .78 }));
    marker.position.copy(vectorAt(lat, lon, 1.012)); marker.userData.city = name; cityLayer.add(marker);
    const label = document.createElement("canvas"); label.width = 320; label.height = 58;
    const ctx = label.getContext("2d");
    if (ctx) { ctx.font = "600 25px Arial"; ctx.fillStyle = "#b8d8df"; ctx.shadowColor = "#04101a"; ctx.shadowBlur = 5; ctx.fillText(name, 7, 37); }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(label), transparent: true, depthTest: true, opacity: .68 }));
    sprite.position.copy(vectorAt(lat, lon, 1.036)); sprite.scale.set(.17, .031, 1); sprite.userData.city = name; cityLayer.add(sprite);
  }
  cityLayer.visible = $("showCities").checked;
}
function vectorAt(lat, lon, radius = 1) {
  const latitude = lat * Math.PI / 180, longitude = lon * Math.PI / 180;
  return new THREE.Vector3(radius * Math.cos(latitude) * Math.cos(longitude), radius * Math.sin(latitude), -radius * Math.cos(latitude) * Math.sin(longitude));
}
function loadEarthTexture(layer) {
  if (!THREE || !earth) return;
  const files = { blue: "earth-blue-marble.jpg", night: "earth-night.jpg", topo: "earth-topology.png" };
  const request = ++textureRequest;
  new THREE.TextureLoader().load(`./assets/${files[layer] ?? files.blue}`, (texture) => {
    if (request !== textureRequest) { texture.dispose(); return; }
    earth.material.color.set(0xffffff);
    texture.colorSpace = THREE.SRGBColorSpace; const old = earth.material.map; earth.material.map = texture; earth.material.needsUpdate = true; if (old) old.dispose();
    $("sceneCoordinate").textContent = `${(files[layer] ?? files.blue).toUpperCase()} · EARTH-FIXED / TLE ESTIMATES`; invalidateScene();
  }, undefined, () => { if (request === textureRequest) $("sceneCoordinate").textContent = "BASEMAP UNAVAILABLE · ORBIT DATA IS UNCHANGED"; });
}
function resizeScene() {
  if (!renderer || !camera) return;
  const canvas = $("globe"), width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
  renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); invalidateScene();
}
function invalidateScene() {
  sceneDirty = true;
  if (!renderHandle) renderHandle = requestAnimationFrame(renderScene);
}
function renderScene(time) {
  renderHandle = 0;
  if (!renderer || !scene || !camera) return;
  if (currentView !== "explore") { sceneDirty = true; return; }
  const rotating = $("autoRotate").checked;
  if (controls) { controls.autoRotate = rotating; controls.update(); }
  let animate = rotating;
  if (cameraFlight) {
    const progress = Math.min(1, (time - cameraFlight.started) / cameraFlight.duration), ease = 1 - (1 - progress) ** 3;
    camera.position.lerpVectors(cameraFlight.from, cameraFlight.to, ease); sceneDirty = true; animate ||= progress < 1;
    if (progress >= 1) cameraFlight = null;
  }
  if ($("followSelected").checked && selected?.position) {
    const point = vectorAt(selected.position.lat, selected.position.lon, earthRadiusScale(selected.position.alt));
    camera.position.lerp(point.clone().normalize().multiplyScalar(Math.max(2.75, point.length() + 1.25)), REDUCED_MOTION ? .08 : .035);
    sceneDirty = true; animate = true;
  }
  if (selectedMarker?.children[0]) selectedMarker.children[0].quaternion.copy(camera.quaternion);
  positionTag();
  if ((sceneDirty || animate) && time - lastFrame >= (REDUCED_MOTION ? 1000 / 24 : 1000 / 30)) {
    renderer.render(scene, camera); sceneDirty = false; lastFrame = time;
  }
  if ((animate || sceneDirty) && !renderHandle) renderHandle = requestAnimationFrame(renderScene);
}
function positionTag() {
  if (!camera || !renderer || !selected?.position) { $("selectedTag").hidden = true; return; }
  const vector = vectorAt(selected.position.lat, selected.position.lon, earthRadiusScale(selected.position.alt));
  if (vector.dot(camera.position) < 0) { $("selectedTag").hidden = true; return; }
  vector.project(camera); const rect = $("globe").getBoundingClientRect();
  const tag = $("selectedTag"); tag.textContent = selected.name;
  tag.style.left = `${Math.max(8, Math.min(rect.width - 185, (vector.x + 1) / 2 * rect.width + 9))}px`;
  tag.style.top = `${Math.max(82, Math.min(rect.height - 42, (1 - vector.y) / 2 * rect.height + 8))}px`; tag.hidden = false;
}
function flyTo(record) {
  if (!camera || !record?.position || REDUCED_MOTION) return;
  const position = vectorAt(record.position.lat, record.position.lon, earthRadiusScale(record.position.alt));
  cameraFlight = { from: camera.position.clone(), to: position.clone().normalize().multiplyScalar(Math.max(2.8, position.length() + 1.1)), started: performance.now(), duration: 850 };
  invalidateScene();
}
function resetCamera() {
  if (!controls) return;
  cameraFlight = null; controls.reset(); $("followSelected").checked = false; $("autoRotate").checked = false; invalidateScene();
}
function pickSatellite(event) {
  const [startX, startY] = ($("globe").dataset.down ?? "").split(",").map(Number);
  delete $("globe").dataset.down;
  if (!Number.isFinite(startX) || Math.hypot(event.clientX - startX, event.clientY - startY) > 5) return;
  const hit = rayHit(event); if (hit?.record) selectObject(hit.record);
}
let lastHover = 0;
function hoverSatellite(event) {
  if (event.buttons) { $("hoverTip").hidden = true; return; }
  if (performance.now() - lastHover < 80) return; lastHover = performance.now();
  const hit = rayHit(event), tip = $("hoverTip");
  if (!hit) { tip.hidden = true; $("globe").style.cursor = "grab"; return; }
  if (hit.record) {
    const metrics = orbitMetrics(hit.record.satrec);
    tip.innerHTML = `<strong>${esc(hit.record.name)}</strong>NORAD ${esc(hit.record.catalogId)} · ${esc(CATEGORIES[hit.record.category]?.label)}<br>${hit.record.position.alt.toFixed(0)} km · ${hit.record.position.velocity.toFixed(2)} km/s<br>${Number.isFinite(metrics.inclinationDeg) ? `${metrics.inclinationDeg.toFixed(1)}°` : "N/R"} inclination · ${Number.isFinite(metrics.periodMinutes) ? `${Math.round(metrics.periodMinutes)} min` : "N/R"} period`;
  } else tip.innerHTML = `<strong>${esc(hit.city)}</strong>Reference city marker`;
  const rect = $("globe").getBoundingClientRect(); tip.hidden = false;
  tip.style.left = `${Math.max(8, Math.min(rect.width - 255, event.clientX - rect.left + 13))}px`;
  tip.style.top = `${Math.max(8, Math.min(rect.height - 80, event.clientY - rect.top + 13))}px`; $("globe").style.cursor = "pointer";
}
function rayHit(event) {
  if (!raycaster || !camera || !pointCloud) return null;
  const rect = $("globe").getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height * 2 - 1)), camera);
  const earthHit = raycaster.intersectObject(earth)[0], maxDistance = earthHit?.distance ?? Infinity;
  const satHit = raycaster.intersectObject(pointCloud).find((hit) => objects[hit.index]?.position && !hidden.has(objects[hit.index].category) && hit.distance < maxDistance);
  if (satHit) return { record: objects[satHit.index] };
  if (cityLayer?.visible) {
    const cityHit = raycaster.intersectObjects(cityLayer.children).find((hit) => hit.distance < maxDistance);
    if (cityHit) return { city: cityHit.object.userData.city };
  }
  return null;
}
async function toggleFullscreen() {
  try { document.fullscreenElement ? await document.exitFullscreen() : await $("globeStage").requestFullscreen(); }
  catch { $("sceneCoordinate").textContent = "FULL SCREEN IS NOT AVAILABLE IN THIS BROWSER"; }
}

function addRecords(records, source) {
  let added = 0;
  for (const record of records) {
    const old = byId.get(record.catalogId);
    if (old) {
      old.name = record.name || old.name; old.satrec = record.satrec; old.l1 = record.l1; old.l2 = record.l2; old.source = source;
      old.position = null; old.positionState = "pending";
      old.category = categoryFor(old.name, source); old.indexText = searchText(old);
      if (pointColors && THREE) new THREE.Color(CATEGORIES[old.category]?.color ?? CATEGORIES.other.color).toArray(pointColors, old.index * 3);
      continue;
    }
    if (objects.length >= MAX_OBJECTS) break;
    record.source = source; record.category = categoryFor(record.name, source); record.position = null; record.positionState = "pending";
    record.index = objects.length; record.indexText = searchText(record);
    if (pointColors && THREE) new THREE.Color(CATEGORIES[record.category]?.color ?? CATEGORIES.other.color).toArray(pointColors, record.index * 3);
    objects.push(record); byId.set(record.catalogId, record); added += 1;
  }
  if (pointCloud) { pointCloud.geometry.setDrawRange(0, objects.length); pointCloud.geometry.attributes.color.needsUpdate = true; }
  return added;
}
function searchText(record) { return `${record.name} ${record.catalogId} ${record.category} ${record.source}`.toLowerCase(); }
async function loadCatalog() {
  if (!sat) {
    setLabel("catalogStatus", "SGP4 module unavailable. Monitor feeds remain available.", "unavailable");
    renderEmpty($("satelliteList"), "The pinned satellite.js module failed to load. Retry after checking the module connection.");
    setSource("catalog", { state: "unavailable", detail: "SGP4 propagation unavailable", error: "satellite.js failed to load" });
    return;
  }
  $("retryCatalog").disabled = true; $("importTle").disabled = true;
  const previousId = selected?.catalogId ?? null;
  $("catalogHeadline").textContent = "Reading element snapshots";
  $("catalogFreshness").textContent = `Checking ${GROUPS.length} CelesTrak TLE files…`;
  $("totalObjects").textContent = "Loading…"; $("validPositions").textContent = "Waiting…"; $("catalogCount").textContent = "…";
  setLabel("catalogStatus", `Reading TLE snapshots · 0/${GROUPS.length}`, "loading");
  setSource("catalog", { state: "loading", detail: `Checking ${GROUPS.length} bundled groups`, error: "", observedAt: null });
  let done = 0;
  const results = await Promise.all(GROUPS.map(async ([group, path]) => {
    const cacheKey = `orbital:tle:${group}`; let text = "", cacheState = "available", error = "", cachedAt = null;
    try {
      const response = await fetch(path, { cache: "no-cache" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      text = await response.text();
      if (!text.trim() || /^\s*</.test(text)) throw new Error("Empty response or HTML returned instead of TLE data");
      if (text.length < 220_000) { try { storage?.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), text })); } catch { /* Optional local cache. */ } }
    } catch (failure) {
      error = failure?.message || "Network request failed";
      try {
        const cache = JSON.parse(storage?.getItem(cacheKey) || "null");
        if (cache?.text && Date.now() - cache.savedAt < 7 * 86_400_000) { text = cache.text; cacheState = "cached"; cachedAt = cache.savedAt; }
      } catch { /* No cached TLE available. */ }
    }
    const parsed = text ? parseTLE(text, sat) : { records: [], invalid: 0 };
    if (!parsed.records.length && !error) error = "No valid TLE records returned";
    done += 1; setLabel("catalogStatus", `Checking CelesTrak snapshots · ${done}/${GROUPS.length} complete`, "loading");
    $("totalObjects").textContent = `${done}/${GROUPS.length} sets`;
    return { group, records: parsed.records, invalid: parsed.invalid, state: parsed.records.length ? cacheState : "unavailable", cachedAt, error };
  }));

  removeOrbitLine(); selected = null; iss = null; objects = []; byId = new Map();
  if (pointPositions) pointPositions.fill(0);
  if (pointCloud) { pointCloud.geometry.setDrawRange(0, 0); pointCloud.geometry.attributes.position.needsUpdate = true; }
  if (selectedMarker) selectedMarker.visible = false;
  let unavailable = 0, cached = 0, invalid = 0; const epochs = [], groupEpochs = [];
  for (const result of results) {
    if (result.state === "unavailable") unavailable += 1;
    if (result.state === "cached") cached += 1;
    invalid += result.invalid;
    if (result.records.length) {
      addRecords(result.records, result.group);
      let groupNewest = null;
      for (const record of result.records) {
        const year = Number(record.l1.slice(18, 20)), day = Number(record.l1.slice(20, 32));
        if (Number.isFinite(year) && Number.isFinite(day) && day >= 1 && day < 367) {
          const epoch = Date.UTC(year < 57 ? 2000 + year : 1900 + year, 0, 1) + (day - 1) * 86_400_000;
          epochs.push(epoch); groupNewest = groupNewest == null ? epoch : Math.max(groupNewest, epoch);
        }
      }
      if (groupNewest != null) groupEpochs.push(groupNewest);
    }
  }
  $("retryCatalog").disabled = false; $("importTle").disabled = false;
  const rawRecordCount = results.reduce((count, result) => count + result.records.length, 0);
  const duplicateRecords = objects.length < MAX_OBJECTS ? Math.max(0, rawRecordCount - objects.length) : 0;
  const newest = epochs.length ? Math.max(...epochs) : null;
  const oldestGroupEpoch = groupEpochs.length ? Math.min(...groupEpochs) : null;
  const freshness = oldestGroupEpoch == null ? "unknown" : classifyTimestamp(oldestGroupEpoch, Date.now(), { freshMs: 36 * 3_600_000, staleMs: 5 * 86_400_000 }).state;
  const state = !objects.length ? "unavailable" : unavailable ? "partial" : freshness === "stale" ? "stale" : freshness === "delayed" ? "delayed" : freshness === "future" ? "future" : cached ? "cached" : "available";
  const providerBatchTime = snapshotMeta?.providers?.CelesTrak?.retrievedAt ?? snapshotMeta?.retrievedAt ?? null;
  const publishedAt = snapshotMeta?.publishedAt ?? null;
  const snapshotTimeNote = providerBatchTime ? `provider batch retrieved ${formatUtc(providerBatchTime)}`
    : publishedAt ? `repository published ${formatUtc(publishedAt)} · provider retrieval time unknown` : "provider retrieval time not recorded";
  const browserCacheTimes = results.map((result) => result.cachedAt).filter(Number.isFinite);
  const oldestBrowserCache = browserCacheTimes.length ? Math.min(...browserCacheTimes) : null;
  $("catalogHeadline").textContent = objects.length ? `${objects.length.toLocaleString()} objects loaded` : "No valid objects loaded";
  const epochSummary = newest == null ? "Element epoch not available."
    : `${newest > Date.now() ? "Newest TLE epoch is in the future" : "Newest TLE epoch"} ${formatUtc(newest)} (${formatAge(newest)})${oldestGroupEpoch == null ? "" : ` · oldest group's newest epoch ${formatUtc(oldestGroupEpoch)} (${formatAge(oldestGroupEpoch)})`}`;
  $("catalogFreshness").textContent = `${epochSummary} · ${snapshotTimeNote}${unavailable ? ` · ${unavailable} set(s) unavailable` : ""}${cached ? ` · ${cached} browser-cached · oldest cache ${formatUtc(oldestBrowserCache)}` : ""}${invalid ? ` · ${invalid} invalid records skipped` : ""}`;
  $("totalObjects").textContent = objects.length.toLocaleString(); $("catalogCount").textContent = objects.length.toLocaleString();
  const duplicateNote = duplicateRecords ? ` · ${duplicateRecords} duplicate NORAD IDs merged` : "";
  $("catalogFootnote").textContent = objects.length >= MAX_OBJECTS ? `Catalog capped at ${MAX_OBJECTS.toLocaleString()} objects for this view.` : `${GROUPS.length - unavailable}/${GROUPS.length} local groups${duplicateNote} · propagated estimates.`;
  setLabel("catalogStatus", objects.length ? `${GROUPS.length - unavailable}/${GROUPS.length} element sets read${cached ? ` · ${cached} cached` : ""}${unavailable ? ` · ${unavailable} unavailable` : ""}` : "No valid TLE records; retry or import an element set.", state);
  setSource("catalog", { state, observedAt: newest, detail: `${GROUPS.length - unavailable}/${GROUPS.length} groups · ${objects.length.toLocaleString()} records`, error: results.filter((result) => result.state === "unavailable").map((result) => `${result.group}: ${result.error}`).join("; ") });
  renderCatalog(); renderFavorites(); renderComparison();
  if (!objects.length) {
    if (replayTimer) { clearInterval(replayTimer); replayTimer = 0; $("replayToggle").textContent = "PLAY MODEL"; $("replayToggle").setAttribute("aria-pressed", "false"); }
    $("validPositions").textContent = "Unavailable"; $("positionUpdateTime").textContent = "No valid propagation";
    $("selectedAltitude").textContent = "—"; $("issStatus").textContent = "NO VALID TLE";
    renderEmpty($("issMetrics"), "No valid station elements are available.");
    renderEmpty($("profileBody"), "No selected object is available. Retry the snapshots or import a standard TLE file.");
    $("analysisTarget").textContent = "Select a satellite in Explore";
    $("passStatus").textContent = "Pass estimates are unavailable until a valid object is loaded."; $("passList").replaceChildren();
    renderEmpty($("satelliteList"), "No valid orbit records are available. Retry the local snapshots or import a standard TLE file.");
    $("favoriteButton").disabled = $("compareButton").disabled = $("showInAnalysis").disabled = true;
    $("timelineSlider").disabled = $("timelineReset").disabled = $("replayToggle").disabled = true;
    canvasMessage($("groundTrack"), "Orbit propagation unavailable"); canvasMessage($("altitudeChart"), "Orbit propagation unavailable");
    setApp("CATALOG UNAVAILABLE", "unavailable"); return;
  }
  iss = objects.find((object) => /\bISS\b|ZARYA/i.test(object.name)) ?? null;
  await propagateAll();
  selectObject(byId.get(previousId) ?? iss ?? objects[0], true);
  const appLabel = state === "partial" ? "CATALOG PARTIAL" : state === "stale" ? "TLE DATA STALE"
    : state === "delayed" ? "TLE DATA DELAYED" : state === "future" ? "FUTURE TLE EPOCH"
      : state === "cached" ? "CATALOG CACHED" : "CATALOG READY";
  setApp(appLabel, state === "partial" ? "degraded" : state);
}
function renderCatalog() {
  const query = $("satelliteSearch").value.trim().toLowerCase();
  const matches = objects.filter((object) => (filter === "all" || object.category === filter) && (!query || object.indexText.includes(query)));
  $("catalogCount").textContent = matches.length.toLocaleString();
  if (!matches.length) {
    renderEmpty($("satelliteList"), objects.length ? "No objects match the current search or filter." : "No orbital records are loaded.");
    $("loadMore").hidden = true; return;
  }
  $("satelliteList").innerHTML = matches.slice(0, limit).map((object) => {
    const category = CATEGORIES[object.category] ?? CATEGORIES.other;
    return `<button type="button" class="catalog-row${object === selected ? " is-selected" : ""}" data-id="${esc(object.catalogId)}" aria-pressed="${object === selected}"><span class="catalog-row__dot" style="background:${hex(category.color)}"></span><span class="catalog-row__main"><span class="catalog-row__name">${esc(object.name)}</span><span class="catalog-row__meta">NORAD ${esc(object.catalogId)} · ${esc(object.category.toUpperCase())}</span></span><span class="catalog-row__alt">${esc(positionText(object))}</span></button>`;
  }).join("");
  $("loadMore").hidden = matches.length <= limit;
  $("loadMore").textContent = `LOAD 80 MORE · ${Math.min(limit, matches.length).toLocaleString()} / ${matches.length.toLocaleString()}`;
}
function positionText(object) {
  if (object?.position) return `${Math.round(object.position.alt).toLocaleString()} km`;
  return object?.positionState === "unavailable" ? "Position unavailable" : "Position pending";
}
function updateCatalogPositions() {
  for (const row of $("satelliteList").querySelectorAll("[data-id]")) {
    const altitude = row.querySelector(".catalog-row__alt");
    if (altitude) altitude.textContent = positionText(byId.get(row.dataset.id));
  }
}
function updateSelectedCatalogRow() {
  for (const row of $("satelliteList").querySelectorAll("[data-id]")) {
    const active = byId.get(row.dataset.id) === selected;
    row.classList.toggle("is-selected", active); row.setAttribute("aria-pressed", String(active));
  }
}
function renderEmpty(container, message) { container.innerHTML = `<div class="empty-line">${esc(message)}</div>`; }
function hex(value) { return `#${value.toString(16).padStart(6, "0")}`; }
function positionAt(record, date = new Date()) {
  if (!sat) return null;
  try {
    const result = sat.propagate(record.satrec, date);
    if (!result?.position || typeof result.position === "boolean") return null;
    const location = sat.eciToGeodetic(result.position, sat.gstime(date));
    const point = { lat: sat.degreesLat(location.latitude), lon: sat.degreesLong(location.longitude), alt: location.height, velocity: Math.hypot(result.velocity.x, result.velocity.y, result.velocity.z) };
    return Object.values(point).every(Number.isFinite) ? point : null;
  } catch { return null; }
}
async function propagateAll() {
  if (!sat) return;
  if (propagationBusy) { propagationAgain = true; return; }
  propagationBusy = true;
  do {
    propagationAgain = false; const cycle = ++propagationCycle, now = new Date(); let valid = 0;
    for (let start = 0; start < objects.length; start += 480) {
      if (cycle !== propagationCycle) break;
      for (let index = start; index < Math.min(objects.length, start + 480); index += 1) {
        const object = objects[index];
        object.position = positionAt(object, now);
        object.positionState = object.position ? "available" : "unavailable";
        if (object.position) {
          valid += 1;
          if (pointPositions && THREE) {
            if (hidden.has(object.category)) pointPositions.fill(0, object.index * 3, object.index * 3 + 3);
            else pointPositions.set(vectorAt(object.position.lat, object.position.lon, earthRadiusScale(object.position.alt)).toArray(), object.index * 3);
          }
        } else if (pointPositions) pointPositions.fill(0, object.index * 3, object.index * 3 + 3);
      }
      if (pointCloud) pointCloud.geometry.attributes.position.needsUpdate = true;
      if (start > 0 && start % 2_400 === 0) { $("validPositions").textContent = `${valid.toLocaleString()}/${objects.length.toLocaleString()} · computing`; await new Promise((resolve) => setTimeout(resolve, 0)); }
    }
    if (cycle === propagationCycle) {
      lastPositionUpdate = now;
      $("positionState").textContent = "Propagation ready";
      $("validPositions").textContent = `${valid.toLocaleString()}/${objects.length.toLocaleString()}`;
      $("positionUpdateTime").textContent = `${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(now)} UTC`;
      if (pointCloud) pointCloud.geometry.attributes.position.needsUpdate = true;
      if (selected) {
        updateSelectedPosition();
        if (selectedMarker && selected.position && !hidden.has(selected.category)) {
          selectedMarker.position.copy(vectorAt(selected.position.lat, selected.position.lon, earthRadiusScale(selected.position.alt)));
          selectedMarker.visible = true;
        } else if (selectedMarker) selectedMarker.visible = false;
      }
      updateIssMetrics(); updateCatalogPositions(); invalidateScene();
    }
  } while (propagationAgain);
  propagationBusy = false;
}
function selectObject(object, quiet = false) {
  if (!object) return;
  selected = object;
  if (!object.position) { object.position = positionAt(object); object.positionState = object.position ? "available" : "unavailable"; }
  analysisTime = new Date(); $("timelineSlider").value = "0";
  $("timelineSlider").disabled = $("timelineReset").disabled = $("replayToggle").disabled = false;
  $("showInAnalysis").disabled = $("compareButton").disabled = $("favoriteButton").disabled = false;
  $("analysisTarget").textContent = `${object.name} · NORAD ${object.catalogId}`;
  $("selectedAltitude").textContent = object.position ? `${Math.round(object.position.alt).toLocaleString()} km` : "No valid position";
  renderProfile(object); updateFavoriteButton(); updateCompareButton(); updateSelectedCatalogRow();
  $("passStatus").textContent = "Object changed. Calculate again to update visibility estimates."; $("passList").replaceChildren();
  removeOrbitLine(); if ($("showTrail").checked) drawOrbitLine(object, analysisTime);
  drawAnalysis();
  if (selectedMarker && object.position && !hidden.has(object.category)) { selectedMarker.position.copy(vectorAt(object.position.lat, object.position.lon, earthRadiusScale(object.position.alt))); selectedMarker.visible = true; }
  else if (selectedMarker) selectedMarker.visible = false;
  if (!quiet && renderer) flyTo(object);
  invalidateScene();
}
function renderProfile(object) {
  const metrics = orbitMetrics(object.satrec), epoch = tleDetails(object).epoch;
  const age = Date.now() - epoch.getTime();
  const ageText = age < 0 ? "Element epoch is ahead of the browser clock." : `Element age ${formatAge(epoch)}${age > 72 * 3_600_000 ? " · accuracy may be degraded" : ""}`;
  const category = CATEGORIES[object.category] ?? CATEGORIES.other;
  $("profileBody").innerHTML = `<h3 class="profile-title">${esc(object.name)}</h3><div class="profile-subtitle">${esc(category.label)} · ${esc(object.source)} · NORAD ${esc(object.catalogId)}</div><p class="profile-description">${esc(category.description)}</p>
    <div class="profile-section-title">PROPAGATED POSITION</div><div class="profile-grid">${profileField("ALTITUDE", "altitude", "Waiting")}${profileField("VELOCITY", "velocity", "Waiting")}${profileField("SUBPOINT", "subpoint", "Waiting")}${profileField("LIGHTING", "lighting", "Waiting")}</div>
    <div class="profile-section-title">ORBITAL ELEMENTS / DERIVED FROM TLE</div><div class="profile-grid">${profileField("ORBIT CLASS", "orbit", classifyOrbit(metrics))}${profileField("INCLINATION", "inc", fmt(metrics.inclinationDeg, 2, "°"))}${profileField("ECCENTRICITY", "ecc", fmt(metrics.eccentricity, 6))}${profileField("PERIOD", "period", fmtPeriod(metrics.periodMinutes))}${profileField("MEAN MOTION", "motion", fmt(metrics.meanMotionRevPerDay, 3, " rev/day"))}${profileField("PERIGEE ALT.", "perigee", fmt(metrics.perigeeKm, 0, " km"))}${profileField("APOGEE ALT.", "apogee", fmt(metrics.apogeeKm, 0, " km"))}${profileField("SEMI-MAJOR AXIS", "axis", fmt(metrics.semiMajorAxisKm, 0, " km"), true)}</div>
    <div class="profile-section-title">ELEMENT PROVENANCE</div><div class="profile-grid">${profileField("ELEMENT EPOCH", "epoch", formatUtc(epoch), true, ageText)}${profileField("INTERNATIONAL DESIGNATOR", "intl", tleDetails(object).intl)}${profileField("CLASSIFICATION", "classification", tleDetails(object).classification)}${profileField("REV. AT EPOCH", "revolution", tleDetails(object).revolution)}${profileField("RAAN", "raan", fmt(tleDetails(object).raan, 2, "°"))}${profileField("ARG. OF PERIGEE", "argp", fmt(tleDetails(object).argp, 2, "°"))}</div>
    <div class="profile-links"><a href="https://celestrak.org/NORAD/elements/gp.php?CATNR=${encodeURIComponent(object.catalogId)}&FORMAT=TLE" target="_blank" rel="noopener noreferrer">VIEW CURRENT CELESTRAK ELEMENT ↗</a></div><details><summary>RAW TWO-LINE ELEMENT</summary><pre>${esc(object.l1)}\n${esc(object.l2)}</pre></details>`;
  updateSelectedPosition();
}
function profileField(label, key, value, wide = false, note = "") { return `<div class="profile-field${wide ? " profile-field--wide" : ""}"><span>${esc(label)}</span><strong data-profile="${key}">${esc(value)}</strong>${note ? `<small>${esc(note)}</small>` : ""}</div>`; }
function updateSelectedPosition() {
  if (!selected) return;
  const set = (key, value) => { const node = $("profileBody").querySelector(`[data-profile="${key}"]`); if (node) node.textContent = value; };
  const point = selected.position;
  if (!point) { ["altitude", "velocity", "subpoint", "lighting"].forEach((key) => set(key, "Propagation unavailable")); }
  else {
    set("altitude", `${point.alt.toFixed(1)} km`); set("velocity", `${point.velocity.toFixed(2)} km/s`);
    set("subpoint", `${Math.abs(point.lat).toFixed(2)}° ${point.lat >= 0 ? "N" : "S"} · ${Math.abs(point.lon).toFixed(2)}° ${point.lon >= 0 ? "E" : "W"}`);
    const sunlight = sunlitFraction(sat, selected.satrec, new Date());
    set("lighting", sunlight == null ? "Not available" : sunlight >= .98 ? "Sunlit" : sunlight <= .02 ? "Earth eclipse" : `Penumbra · ${(sunlight * 100).toFixed(0)}% lit`);
  }
  $("selectedAltitude").textContent = point ? `${Math.round(point.alt).toLocaleString()} km` : "No valid position";
}
function tleDetails(object) {
  const line = object.l1, line2 = object.l2, yearField = Number(line.slice(18, 20)), day = Number(line.slice(20, 32));
  const year = yearField < 57 ? 2000 + yearField : 1900 + yearField;
  const epoch = new Date(Date.UTC(year, 0, 1) + (day - 1) * 86_400_000);
  const launch = line.slice(9, 17).trim(), launchYear = Number(launch.slice(0, 2));
  return { epoch, intl: launch ? `${launchYear < 57 ? 2000 + launchYear : 1900 + launchYear}-${launch.slice(2, 5)}${launch.slice(5)}` : "Not reported", classification: line[7] === "U" ? "Unclassified" : line[7] || "Not reported", raan: Number(line2.slice(17, 25)), argp: Number(line2.slice(34, 42)), revolution: line2.slice(63, 68).trim() || "Not reported" };
}
function fmt(value, digits = 1, suffix = "") { return Number.isFinite(value) ? `${Number(value).toFixed(digits)}${suffix}` : "Not available"; }
function fmtPeriod(minutes) { if (!Number.isFinite(minutes)) return "Not available"; const hours = Math.floor(minutes / 60), remaining = Math.round(minutes % 60); return hours ? `${hours} h ${remaining} min` : `${remaining} min`; }
function classifyOrbit(metrics) {
  if (!Number.isFinite(metrics.apogeeKm) || !Number.isFinite(metrics.perigeeKm)) return "Not available";
  if (metrics.eccentricity > .25) return "Highly elliptical";
  if (metrics.periodMinutes > 1400 && metrics.periodMinutes < 1480 && metrics.eccentricity < .1) return "Geosynchronous-like";
  if (metrics.apogeeKm < 2000) return "Low Earth orbit";
  if (metrics.apogeeKm < 35000) return "Medium Earth orbit";
  return "High orbit";
}

function updateIssMetrics() {
  if (!iss) { $("issStatus").textContent = "NOT IN LOADED CATALOG"; renderEmpty($("issMetrics"), "The station element group did not include an ISS record."); return; }
  if (!iss.position) { $("issStatus").textContent = "POSITION UNAVAILABLE"; renderEmpty($("issMetrics"), "The ISS TLE was loaded, but SGP4 could not produce a current position."); return; }
  const p = iss.position, m = orbitMetrics(iss.satrec);
  $("issStatus").textContent = "SGP4 POSITION UPDATED";
  $("issMetrics").innerHTML = [["ALTITUDE", `${p.alt.toFixed(1)} km`, "Above model ellipsoid"], ["ORBITAL SPEED", `${p.velocity.toFixed(2)} km/s`, "Propagated velocity magnitude"], ["PERIOD", fmtPeriod(m.periodMinutes), "Derived from mean motion"], ["SUBPOINT", `${Math.abs(p.lat).toFixed(1)}° ${p.lat >= 0 ? "N" : "S"} · ${Math.abs(p.lon).toFixed(1)}° ${p.lon >= 0 ? "E" : "W"}`, `Updated ${formatUtc(lastPositionUpdate ?? new Date())}`]].map(([label, value, note]) => `<div class="iss-cell"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`).join("");
}

function toggleFavorite() {
  if (!selected) return;
  if (favorites.has(selected.catalogId)) favorites.delete(selected.catalogId); else favorites.add(selected.catalogId);
  saveSet("orbitalFavorites", favorites); updateFavoriteButton(); renderFavorites();
}
function updateFavoriteButton() {
  const active = selected && favorites.has(selected.catalogId);
  $("favoriteButton").textContent = active ? "★" : "☆";
  $("favoriteButton").setAttribute("aria-label", active ? "Remove selected satellite from favorites" : "Add selected satellite to favorites");
  $("favoriteButton").title = active ? "Remove from favorites" : "Save to favorites";
}
function readSet(key) { try { const value = JSON.parse(storage?.getItem(key) || "[]"); return Array.isArray(value) ? new Set(value.map(String)) : new Set(); } catch { return new Set(); } }
function saveSet(key, value) { try { storage?.setItem(key, JSON.stringify([...value])); } catch { /* Optional preference. */ } }
function renderFavorites() {
  favorites = favorites ?? readSet("orbitalFavorites");
  const strip = $("favoritesStrip"), saved = objects.filter((object) => favorites.has(object.catalogId));
  strip.replaceChildren(); strip.hidden = !saved.length;
  for (const object of saved.slice(0, 12)) {
    const button = document.createElement("button"); button.className = "favorite-chip"; button.type = "button";
    button.textContent = `${object.name} · ${object.catalogId}`; button.addEventListener("click", () => selectObject(object)); strip.appendChild(button);
  }
}
function toggleComparison() {
  if (!selected) return;
  if (comparing.has(selected.catalogId)) comparing.delete(selected.catalogId);
  else if (comparing.size < 3) comparing.add(selected.catalogId);
  updateCompareButton();
}
function updateCompareButton() {
  if (!selected) return;
  const active = comparing.has(selected.catalogId);
  $("compareButton").textContent = active ? "REMOVE FROM COMPARISON" : "ADD TO COMPARISON";
  $("compareButton").disabled = !active && comparing.size >= 3; renderComparison();
}
function renderComparison() {
  const records = [...comparing].map((id) => byId.get(id)).filter(Boolean);
  $("compareCount").textContent = `${records.length} / 3 SELECTED`;
  if (!records.length) { $("comparisonTable").innerHTML = '<div class="comparison-empty">Add an object from its profile to compare available orbital elements.</div>'; return; }
  const rows = [
    ["CATALOG ID", (o) => o.catalogId], ["ORBIT CLASS", (o) => classifyOrbit(orbitMetrics(o.satrec))],
    ["ALTITUDE NOW", (o) => o.position ? `${o.position.alt.toFixed(1)} km` : "Position unavailable"],
    ["SPEED NOW", (o) => o.position ? `${o.position.velocity.toFixed(2)} km/s` : "Position unavailable"],
    ["INCLINATION", (o) => fmt(orbitMetrics(o.satrec).inclinationDeg, 2, "°")],
    ["ECCENTRICITY", (o) => fmt(orbitMetrics(o.satrec).eccentricity, 6)],
    ["PERIOD", (o) => fmtPeriod(orbitMetrics(o.satrec).periodMinutes)],
    ["PERIGEE / APOGEE", (o) => { const m = orbitMetrics(o.satrec); return `${fmt(m.perigeeKm, 0, " km")} / ${fmt(m.apogeeKm, 0, " km")}`; }],
    ["ELEMENT EPOCH", (o) => formatUtc(tleDetails(o).epoch)],
  ];
  const header = `<thead><tr><th>PARAMETER</th>${records.map((o) => `<th>${esc(o.name)}<button type="button" data-remove-compare="${esc(o.catalogId)}">REMOVE</button></th>`).join("")}</tr></thead>`;
  const body = `<tbody>${rows.map(([label, value]) => `<tr><th>${esc(label)}</th>${records.map((o) => `<td>${esc(value(o))}</td>`).join("")}</tr>`).join("")}</tbody>`;
  $("comparisonTable").innerHTML = `<table class="comparison-table">${header}${body}</table>`;
  $("comparisonTable").querySelectorAll("[data-remove-compare]").forEach((button) => button.addEventListener("click", () => { comparing.delete(button.dataset.removeCompare); updateCompareButton(); }));
}

function removeOrbitLine() {
  if (!orbitLine || !scene) return;
  scene.remove(orbitLine); orbitLine.geometry.dispose(); orbitLine.material.dispose(); orbitLine = null; invalidateScene();
}
function drawOrbitLine(object, date = new Date()) {
  if (!scene || !object || !sat || !$("showTrail").checked || hidden.has(object.category)) return;
  removeOrbitLine(); const period = orbitMetrics(object.satrec).periodMinutes;
  if (!Number.isFinite(period) || period <= 0) return;
  const points = [], colors = [], base = new THREE.Color(CATEGORIES[object.category]?.color ?? CATEGORIES.other.color);
  for (let i = 0; i <= 128; i += 1) {
    const p = positionAt(object, new Date(date.getTime() + period * 60_000 * i / 128));
    if (!p) continue;
    points.push(vectorAt(p.lat, p.lon, earthRadiusScale(p.alt)));
    const alpha = .28 + .62 * (1 - i / 128); colors.push(base.r * alpha, base.g * alpha, base.b * alpha);
  }
  if (points.length < 2) return;
  const geometry = new THREE.BufferGeometry().setFromPoints(points); geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  orbitLine = new THREE.Line(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .9, depthWrite: false }));
  orbitLine.frustumCulled = false; scene.add(orbitLine); invalidateScene();
}

function initCanvas(canvas) {
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 1.5);
  canvas.width = Math.max(1, Math.round(rect.width * dpr)); canvas.height = Math.max(1, Math.round(rect.height * dpr));
  const ctx = canvas.getContext("2d"); if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return { ctx, width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
}
function chartGrid(ctx, width, height, xLabels = [], yLabels = []) {
  const left = width < 360 ? 37 : 49, top = 7, right = 9, bottom = 19;
  const plot = { left, top, width: Math.max(1, width - left - right), height: Math.max(1, height - top - bottom) };
  ctx.lineWidth = 1; ctx.strokeStyle = "rgba(93,119,140,.2)";
  for (let i = 0; i <= 6; i += 1) { const x = plot.left + i / 6 * plot.width; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + plot.height); ctx.stroke(); }
  for (let i = 0; i <= 4; i += 1) { const y = top + i / 4 * plot.height; ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + plot.width, y); ctx.stroke(); }
  ctx.fillStyle = "#71869a"; ctx.font = "8px ui-monospace,monospace"; ctx.textBaseline = "middle";
  xLabels.forEach((label, i) => { const x = left + i / Math.max(1, xLabels.length - 1) * plot.width; ctx.textAlign = i === 0 ? "left" : i === xLabels.length - 1 ? "right" : "center"; ctx.fillText(label, x, height - 5); });
  yLabels.forEach((label, i) => { const y = top + i / Math.max(1, yLabels.length - 1) * plot.height; ctx.textAlign = "left"; ctx.fillText(label, 4, y); });
  return plot;
}
function canvasMessage(canvas, message) {
  const size = initCanvas(canvas); if (!size) return;
  size.ctx.clearRect(0, 0, size.width, size.height); size.ctx.fillStyle = "#8598a8";
  size.ctx.font = "10px ui-monospace,monospace"; size.ctx.textAlign = "center"; size.ctx.textBaseline = "middle";
  size.ctx.fillText(message, size.width / 2, size.height / 2);
}
function drawGroundTrack(canvas, points, color) {
  const size = initCanvas(canvas); if (!size) return;
  const { ctx, width, height } = size; ctx.clearRect(0, 0, width, height);
  const plot = chartGrid(ctx, width, height, ["−180°", "−120°", "−60°", "0°", "+60°", "+120°", "+180°"], ["+90°", "+45°", "0°", "−45°", "−90°"]);
  if (!points.length) { canvasMessage(canvas, "No valid propagated ground-track samples"); return; }
  const x = (lon) => plot.left + (lon + 180) / 360 * plot.width, y = (lat) => plot.top + (90 - lat) / 180 * plot.height;
  ctx.beginPath(); ctx.strokeStyle = hex(color); ctx.lineWidth = 1.6; ctx.globalAlpha = .85;
  let previous = null;
  for (const p of points) { const px = x(p.lon), py = y(p.lat); if (!previous || Math.abs(px - previous) > plot.width / 2) ctx.moveTo(px, py); else ctx.lineTo(px, py); previous = px; }
  ctx.stroke(); ctx.globalAlpha = 1;
  const current = selected && positionAt(selected, analysisTime);
  if (current) { ctx.fillStyle = "#f0c778"; ctx.beginPath(); ctx.arc(x(current.lon), y(current.lat), 3.2, 0, Math.PI * 2); ctx.fill(); }
}
function drawSeries(canvas, points, color, unit = "") {
  const size = initCanvas(canvas); if (!size) return;
  const { ctx, width, height } = size; ctx.clearRect(0, 0, width, height);
  if (!points.length) { canvasMessage(canvas, "No timestamped samples available"); return; }
  const values = points.map((p) => p.y).filter(Number.isFinite); if (!values.length) { canvasMessage(canvas, "No numeric samples available"); return; }
  const low = Math.min(...values), high = Math.max(...values), pad = Math.max((high - low) * .16, 1);
  const min = low - pad, max = high + pad, plot = chartGrid(ctx, width, height, [], [`${Math.round(max)} ${unit}`, `${Math.round((max + min) / 2)} ${unit}`, `${Math.round(min)} ${unit}`]);
  ctx.beginPath(); points.forEach((p, i) => { const px = plot.left + p.x * plot.width, py = plot.top + (max - p.y) / Math.max(1e-9, max - min) * plot.height; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
  ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.stroke();
}
function drawAnalysis() {
  if (!selected || !sat) { canvasMessage($("groundTrack"), "Select an object in Explore to plot a track"); canvasMessage($("altitudeChart"), "Orbital profile unavailable"); return; }
  const period = orbitMetrics(selected.satrec).periodMinutes;
  $("trackStatus").textContent = `${selected.catalogId} · ${formatUtc(analysisTime)}`;
  if (!Number.isFinite(period) || period <= 0) { canvasMessage($("groundTrack"), "Orbital period unavailable"); canvasMessage($("altitudeChart"), "No orbital profile available"); return; }
  const track = [], altitude = [];
  for (let i = 0; i <= 96; i += 1) {
    const p = positionAt(selected, new Date(analysisTime.getTime() + period * 60_000 * i / 96));
    if (p) { track.push(p); altitude.push({ x: i / 96, y: p.alt }); }
  }
  drawGroundTrack($("groundTrack"), track, CATEGORIES[selected.category]?.color ?? CATEGORIES.other.color);
  if (!altitude.length) { canvasMessage($("altitudeChart"), "No valid SGP4 samples for this period"); return; }
  const values = altitude.map((p) => p.y), low = Math.min(...values), high = Math.max(...values), pad = Math.max((high - low) * .16, 1);
  const size = initCanvas($("altitudeChart")); if (!size) return;
  const { ctx, width, height } = size; ctx.clearRect(0, 0, width, height);
  const plot = chartGrid(ctx, width, height, [], [`${Math.round(high + pad)} km`, `${Math.round((high + low) / 2)} km`, `${Math.round(low - pad)} km`]);
  ctx.beginPath(); altitude.forEach((p, i) => { const x = plot.left + p.x * plot.width, y = plot.top + (high + pad - p.y) / (high - low + 2 * pad) * plot.height; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.strokeStyle = hex(CATEGORIES[selected.category]?.color ?? CATEGORIES.other.color); ctx.lineWidth = 1.7; ctx.stroke();
  updateTimelineLabel();
}
function updateTimelineLabel() {
  const delta = (analysisTime.getTime() - Date.now()) / 3_600_000;
  $("timelineLabel").textContent = `${Math.abs(delta) < .02 ? "NOW" : `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)} H`} · ${formatUtc(analysisTime)}`;
}
function resetTimeline() { analysisTime = new Date(); $("timelineSlider").value = "0"; drawAnalysis(); if (selected && $("showTrail").checked) drawOrbitLine(selected, analysisTime); }
function toggleReplay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = 0; $("replayToggle").textContent = "PLAY MODEL"; $("replayToggle").setAttribute("aria-pressed", "false"); return; }
  if (!selected) return;
  $("replayToggle").textContent = "PAUSE MODEL"; $("replayToggle").setAttribute("aria-pressed", "true");
  replayTimer = setInterval(() => {
    let hour = Number($("timelineSlider").value) + .25; if (hour > 24) hour = -24;
    $("timelineSlider").value = String(hour); analysisTime = new Date(Date.now() + hour * 3_600_000); drawAnalysis();
    if ($("showTrail").checked) drawOrbitLine(selected, analysisTime);
  }, 500);
}

function cityObserver(city) { return { name: city[0], latitude: city[2], longitude: city[3], heightKm: 0 }; }
function setObserverFromCity(index) {
  const cityIndex = Number.isInteger(index) && CITIES[index] ? index : 0;
  const city = CITIES[cityIndex]; currentObserver = cityObserver(city); $("observerCity").value = String(cityIndex);
  $("observerStatus").textContent = `${city[0]} city-center approximation · ${city[2].toFixed(2)}°, ${city[3].toFixed(2)}° · not a precise address.`;
  $("passStatus").textContent = "Observer changed. Recalculate to update pass estimates."; $("passList").replaceChildren();
}
function useDeviceLocation() {
  if (!navigator.geolocation) { $("observerStatus").textContent = "Device geolocation is not available. Choose a city-center approximation instead."; return; }
  $("useLocation").disabled = true; $("observerStatus").textContent = "Waiting for browser location permission…";
  navigator.geolocation.getCurrentPosition((position) => {
    currentObserver = { name: "DEVICE LOCATION", latitude: position.coords.latitude, longitude: position.coords.longitude, heightKm: Number.isFinite(position.coords.altitude) ? Math.max(0, position.coords.altitude / 1000) : 0 };
    const observerSelect = $("observerCity");
    if (!observerSelect.querySelector('[value="device"]')) {
      const option = document.createElement("option"); option.value = "device"; option.textContent = "DEVICE LOCATION"; option.disabled = true; observerSelect.appendChild(option);
    }
    observerSelect.value = "device";
    $("observerStatus").textContent = `Browser coordinates · ${currentObserver.latitude.toFixed(4)}°, ${currentObserver.longitude.toFixed(4)}° · ±${Math.round(position.coords.accuracy).toLocaleString()} m reported accuracy. Kept only in this page session.`;
    $("useLocation").disabled = false; $("passStatus").textContent = "Observer updated. Recalculate to update pass estimates."; $("passList").replaceChildren();
  }, (error) => {
    const message = error.code === 1 ? "Location permission denied. Select a city or allow location in browser settings."
      : error.code === 3 ? "Location request timed out. You can retry or select a city."
        : "Device location is unavailable. Select a city-center approximation instead.";
    $("observerStatus").textContent = message; $("useLocation").disabled = false;
  }, { enableHighAccuracy: false, timeout: 12_000, maximumAge: 300_000 });
}
function calculatePasses() {
  if (!selected || !sat) { $("passStatus").textContent = "Select an object with a valid TLE first."; return; }
  $("predictPasses").disabled = true; $("passStatus").textContent = "Propagating topocentric positions for the next 24 hours…"; $("passList").replaceChildren();
  setTimeout(() => {
    const start = new Date(), began = performance.now();
    try {
      const passes = predictPasses((date) => observerElevation(sat, selected.satrec, date, currentObserver), start, { horizonHours: 24, stepSeconds: 30, minElevationDeg: 10, maxPasses: 6 });
      renderPasses(passes, start);
      $("passStatus").textContent = passes.length
        ? `${passes.length} estimated pass${passes.length === 1 ? "" : "es"} · ≥10° elevation · ${Math.max(1, Math.round(performance.now() - began))} ms`
        : "No crossing above 10° was found in 24 hours for this element set and observer.";
    } catch (error) { $("passStatus").textContent = `Pass calculation unavailable · ${error?.message || "propagation error"}`; }
    finally { $("predictPasses").disabled = false; }
  }, 20);
}
function renderPasses(passes, start) {
  const list = $("passList"); list.replaceChildren();
  if (!passes.length) return;
  for (const pass of passes) {
    const etaMins = Math.max(0, (pass.aos - start.getTime()) / 60_000);
    const eta = pass.ongoing ? "Now" : etaMins < 60 ? `in ${Math.round(etaMins)} min` : `in ${(etaMins / 60).toFixed(1)} h`;
    const row = document.createElement("div"); row.className = "pass-row";
    row.innerHTML = `<div><span class="pass-row__label">AOS · ${esc(eta)}</span><strong>${esc(pass.ongoing ? "VISIBLE NOW" : localTime(pass.aos))}</strong></div><div><span class="pass-row__label">LOS · LOCAL</span><strong>${esc(pass.los == null ? "AFTER WINDOW" : localTime(pass.los))}</strong></div><div class="pass-row__peak"><span class="pass-row__label">PEAK ELEVATION</span><strong>${pass.maxElevationDeg.toFixed(1)}°</strong></div><div><span class="pass-row__label">TIME OF PEAK</span><strong>${esc(localTime(pass.peakTime))}</strong></div>`;
    list.appendChild(row);
  }
}
function localTime(timestamp) {
  return Number.isFinite(timestamp) ? new Intl.DateTimeFormat(undefined, { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(timestamp)) : "Not available";
}

async function requestProvider({ key, url, validate, ttlMs = 10 * 60_000, force = false, observation = () => null, thresholds = { freshMs: 2 * 3_600_000, staleMs: 8 * 3_600_000 }, detail = "Provider response" }) {
  setSource(key, { state: "loading", detail: "Request in progress", error: "" });
  try {
    const requestUrl = new URL(url, location.href);
    const cacheKey = `feed-${key}-${requestUrl.pathname.split("/").at(-1)}-${requestUrl.searchParams.toString()}`;
    const result = await client.load({ key: cacheKey, url, validate, ttlMs, force });
    const observedAt = observation(result.data);
    const ageState = observedAt ? classifyTimestamp(observedAt, Date.now(), thresholds).state : "available";
    const state = result.source === "stale-cache" && ageState === "stale" ? "stale" : result.source === "network" ? ageState : "cached";
    const accessNote = result.source === "network" ? `browser fetched ${formatAge(result.savedAt)}` : `${result.source} · browser cache age ${formatAge(result.savedAt)}`;
    setSource(key, {
      state, observedAt,
      detail: `${detail} · ${accessNote}`,
      error: result.error || "",
    });
    return result;
  } catch (error) {
    setSource(key, { state: "unavailable", observedAt: null, detail: `${detail} unavailable`, error: error?.message || "Request failed" });
    return null;
  }
}
async function loadSnapshotMeta() {
  try {
    const response = await fetch("./data/snapshot-meta.json", { cache: "no-cache" });
    if (response.ok) { const data = await response.json(); if (isJsonObject(data)) snapshotMeta = data; }
  } catch { /* Snapshot epoch and observation times remain available without metadata. */ }
}
async function loadSpace(force = false) {
  setLabel("spaceStatus", "UPDATING", "loading");
  const specs = [
    ["solar", "./data/solar-wind.json", normalizeSolarWind, (v) => v.latest?.time ?? null, { freshMs: 30 * 60_000, staleMs: 6 * 3_600_000 }],
    ["kp", "./data/planetary-k-index.json", normalizeKp, (v) => v.at(-1)?.time ?? null, { freshMs: 4 * 3_600_000, staleMs: 18 * 3_600_000 }],
    ["flare", "./data/xray-flares.json", normalizeFlares, (v) => v.latest?.time ?? null, { freshMs: 12 * 3_600_000, staleMs: 8 * 86_400_000 }],
  ];
  await Promise.all(specs.map(async ([key, path, normalize, latestTime, thresholds]) => {
    setSource(key, { state: "loading", detail: "Reading scheduled NOAA snapshot", error: "" });
    try {
      const result = await client.load({ key: `snapshot-${key}`, url: path, ttlMs: 10 * 60_000, force, validate: isJsonArray });
      const parsed = normalize(result.data), time = latestTime(parsed);
      if (!time && key !== "flare") throw new Error("Snapshot contains no usable timestamped observation");
      if (key === "flare" && !parsed.valid) throw new Error("Snapshot has an invalid event schema");
      if (key === "solar") windData = parsed;
      else if (key === "kp") spaceKp = parsed;
      else spaceFlares = parsed;
      const ageState = time ? classifyTimestamp(time, Date.now(), thresholds).state : "available";
      const state = result.source === "stale-cache" && ageState === "stale" ? "stale" : result.source === "network" ? ageState : "cached";
      const providerBatchTime = snapshotMeta?.providers?.["NOAA SWPC"]?.retrievedAt ?? snapshotMeta?.retrievedAt ?? null;
      const publishedAt = snapshotMeta?.publishedAt ?? null;
      const provenance = providerBatchTime ? ` · provider batch retrieved ${formatUtc(providerBatchTime)}`
        : publishedAt ? ` · repository published ${formatUtc(publishedAt)} · provider retrieval time unknown` : " · provider retrieval time not recorded";
      setSource(key, {
        state, observedAt: time ? new Date(time) : null,
        detail: `${result.source === "network" ? "Snapshot fetched" : "Browser cache"} · ${formatUtc(result.savedAt)}${provenance}`,
        error: result.error || "",
      });
    } catch (error) {
      if (key === "solar") windData = null; else if (key === "kp") spaceKp = null; else spaceFlares = null;
      setSource(key, { state: "unavailable", observedAt: null, detail: "NOAA snapshot could not be read", error: error?.message || "Invalid response" });
    }
  }));
  renderSpaceMetrics(); renderSolarChart();
  const states = ["solar", "kp", "flare"].map((key) => sources.get(key)?.state);
  const loaded = states.filter((state) => ["current", "available", "delayed", "cached", "stale", "future"].includes(state)).length;
  const aggregateState = loaded === 3
    ? states.includes("stale") ? "stale" : states.includes("delayed") ? "delayed" : states.includes("future") ? "future" : states.includes("cached") ? "cached" : "available"
    : loaded ? "partial" : "unavailable";
  setLabel("spaceStatus", loaded === 3 ? "3/3 SNAPSHOTS" : loaded ? `${loaded}/3 · PARTIAL` : "NO SNAPSHOTS", aggregateState);
  $("spaceNote").textContent = "NOAA values are scheduled snapshots, not live alerts. Observation timestamps and repository refresh times are shown separately.";
}
let spaceKp = null, spaceFlares = null;
function renderSpaceMetrics() {
  const solar = windData?.latest, kp = spaceKp?.at(-1), flares = spaceFlares;
  const flareLabel = flares?.latest ? flares.latest.className || "Class not reported" : flares?.valid ? "No flare reported" : "Unavailable";
  const flareNote = flares?.latest ? `${formatUtc(flares.latest.time)} · ${flares.latest.className ? "reported peak class" : "class not reported"}` : flares?.valid ? "No event in available 7-day snapshot" : "GOES snapshot unavailable";
  renderMetrics($("spaceMetrics"), [
    ["SOLAR-WIND SPEED", hasNumber(solar?.speed) ? `${solar.speed.toFixed(0)} km/s` : "Unavailable", solar?.time ? `${formatUtc(solar.time)} · ${solar.source}` : "No valid speed sample"],
    ["PROTON DENSITY", hasNumber(solar?.density) ? `${solar.density.toFixed(2)} /cm³` : "Not reported", solar?.time ? `Sample ${formatAge(solar.time)}` : "No valid density sample"],
    ["PLANETARY K-INDEX", kp ? Number(kp.value).toFixed(1) : "Unavailable", kp ? `${kpClass(kp.value)} · ${formatUtc(kp.time)}` : "No valid K-index row"],
    ["LATEST X-RAY FLARE", flareLabel, flareNote],
  ]);
}
function kpClass(value) { const n = Number(value); return n >= 9 ? "Extreme geomagnetic storm · G5" : n >= 8 ? "Severe geomagnetic storm · G4" : n >= 7 ? "Strong geomagnetic storm · G3" : n >= 6 ? "Moderate geomagnetic storm · G2" : n >= 5 ? "Minor geomagnetic storm · G1" : n >= 4 ? "Unsettled" : "Quiet"; }
function renderSolarChart() {
  if (!windData?.samples?.length) { canvasMessage($("solarChart"), "No valid solar-wind samples available"); return; }
  const samples = windData.samples.slice(-90).filter((sample) => Number.isFinite(sample.speed));
  drawSeries($("solarChart"), samples.map((sample, i) => ({ x: i / Math.max(1, samples.length - 1), y: sample.speed })), "#70cddd", "km/s");
  $("solarChartStart").textContent = samples[0]?.time ? formatUtc(samples[0].time) : "—";
  $("solarChartEnd").textContent = samples.at(-1)?.time ? formatUtc(samples.at(-1).time) : "—";
}
function renderMetrics(container, metrics) {
  container.innerHTML = metrics.map(([label, value, note], index) => `<div class="telemetry-cell${index === 0 ? " telemetry-cell--focus" : ""}"><span class="telemetry-cell__label">${esc(label)}</span><strong class="telemetry-cell__value">${esc(value)}</strong><span class="telemetry-cell__note">${esc(note)}</span></div>`).join("");
}
function hasNumber(value) { return value !== null && value !== undefined && value !== "" && typeof value !== "boolean" && Number.isFinite(Number(value)); }
function num(value, digits = 1, unit = "") { return hasNumber(value) ? `${Number(value).toFixed(digits)}${unit}` : "Unavailable"; }
function modelTime(data, value) {
  if (!value) return null;
  if (/[zZ]|[+-]\d\d(?::?\d\d)?$/.test(String(value))) { const date = new Date(value); return Number.isFinite(date.getTime()) ? date : null; }
  const local = Date.parse(`${value}Z`); if (!Number.isFinite(local)) return null;
  const offset = Number(data?.utc_offset_seconds); return new Date(local - (Number.isFinite(offset) ? offset * 1000 : 0));
}
function aqiLabel(value) {
  if (!hasNumber(value)) return "Not reported"; const n = Number(value);
  return n <= 50 ? "Good" : n <= 100 ? "Moderate" : n <= 150 ? "Unhealthy for sensitive groups" : n <= 200 ? "Unhealthy" : n <= 300 ? "Very unhealthy" : "Hazardous";
}
function weatherLabel(code) {
  if (!Number.isFinite(code)) return "Condition not reported";
  if (code === 0) return "Clear"; if (code <= 3) return "Cloudy"; if (code <= 48) return "Fog";
  if (code <= 57) return "Drizzle"; if (code <= 67) return "Rain"; if (code <= 77) return "Snow"; if (code <= 86) return "Showers"; return "Thunderstorm";
}
function weatherShort(code) { if (!Number.isFinite(code)) return "N/R"; return code === 0 ? "CLR" : code <= 3 ? "CLD" : code <= 48 ? "FOG" : code <= 67 ? "RAIN" : code <= 77 ? "SNOW" : code <= 86 ? "SHWR" : "STORM"; }
function windDirection(value) {
  if (!hasNumber(value)) return "Direction not reported";
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return `${dirs[Math.round(Number(value) / 22.5) % 16]} · ${Math.round(Number(value))}°`;
}

async function loadWeather(force = false) {
  const city = CITIES[Number($("weatherCity").value)] ?? CITIES[0];
  const params = new URLSearchParams({ latitude: String(city[2]), longitude: String(city[3]), current: "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m", daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max", forecast_days: "5", timezone: "auto", temperature_unit: "celsius", wind_speed_unit: "kmh", precipitation_unit: "mm" });
  setLabel("weatherStatusLabel", "UPDATING", "loading"); $("weatherStatus").textContent = `Checking model guidance for ${city[0]}…`;
  const result = await requestProvider({ key: "weather", url: `https://api.open-meteo.com/v1/forecast?${params}`, ttlMs: 15 * 60_000, force, validate: (data) => isJsonObject(data) && isJsonObject(data.current) && hasNumber(data.current.temperature_2m), observation: (data) => modelTime(data, data.current?.time), detail: `Open-Meteo model · ${city[0]}` });
  if (!result) {
    $("weatherStatus").textContent = `Weather unavailable for ${city[0]}. No cached model is available.`; renderEmpty($("weatherMetrics"), "Weather request failed; no model values are available."); $("forecastGrid").replaceChildren(); setLabel("weatherStatusLabel", "UNAVAILABLE", "unavailable"); return;
  }
  const data = result.data, current = data.current ?? {}, daily = data.daily ?? {}, time = modelTime(data, current.time);
  const code = hasNumber(current.weather_code) ? Number(current.weather_code) : Number.NaN;
  renderMetrics($("weatherMetrics"), [
    ["AIR TEMPERATURE", num(current.temperature_2m, 1, " °C"), weatherLabel(code)], ["FEELS LIKE", num(current.apparent_temperature, 1, " °C"), "Modelled apparent temperature"],
    ["RELATIVE HUMIDITY", num(current.relative_humidity_2m, 0, "%"), "Near-surface model"], ["WIND", num(current.wind_speed_10m, 1, " km/h"), windDirection(current.wind_direction_10m)],
    ["PRECIPITATION", num(current.precipitation, 1, " mm"), "Current model interval"], ["CLOUD COVER", num(current.cloud_cover, 0, "%"), "Total cloud fraction"],
    ["SEA-LEVEL PRESSURE", num(current.pressure_msl, 0, " hPa"), "Modelled pressure"], ["DAILY UV MAX", num(daily.uv_index_max?.[0], 1), "Forecast daily maximum"],
  ]);
  const days = Array.isArray(daily.time) ? daily.time : [];
  $("forecastGrid").innerHTML = days.slice(0, 5).map((day, i) => {
    const codeDay = hasNumber(daily.weather_code?.[i]) ? Number(daily.weather_code[i]) : Number.NaN;
    const date = new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", timeZone: "UTC" });
    return `<div class="forecast-cell"><div class="forecast-cell__day">${esc(date)}</div><span class="forecast-cell__icon">${esc(weatherShort(codeDay))}</span><div class="forecast-cell__temp">${num(daily.temperature_2m_max?.[i], 0, "°")} / ${num(daily.temperature_2m_min?.[i], 0, "°")}</div><span class="forecast-cell__rain">PRECIP ${num(daily.precipitation_probability_max?.[i], 0, "%")}</span></div>`;
  }).join("");
  if (!days.length) renderEmpty($("forecastGrid"), "Daily forecast was not included in the response.");
  setLabel("weatherStatusLabel", stateLabel(sources.get("weather").state), sources.get("weather").state);
  $("weatherStatus").textContent = `${city[0]} · model time ${formatUtc(time)}${result.error ? ` · refresh failed: ${result.error}` : result.source === "network" ? " · model guidance" : " · browser cache"}`;
}

async function loadAir(force = false) {
  const city = CITIES[Number($("weatherCity").value)] ?? CITIES[0];
  const params = new URLSearchParams({ latitude: String(city[2]), longitude: String(city[3]), current: "us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,dust", timezone: "auto" });
  setLabel("airStatusLabel", "UPDATING", "loading"); $("airStatus").textContent = `Checking CAMS model estimates for ${city[0]}…`;
  const result = await requestProvider({ key: "air", url: `https://air-quality-api.open-meteo.com/v1/air-quality?${params}`, ttlMs: 15 * 60_000, force, validate: (data) => isJsonObject(data) && isJsonObject(data.current) && ["us_aqi", "pm2_5", "pm10", "ozone", "nitrogen_dioxide", "dust"].some((field) => hasNumber(data.current[field])), observation: (data) => modelTime(data, data.current?.time), detail: `CAMS grid estimate · ${city[0]}` });
  if (!result) { $("airStatus").textContent = `Air-quality model unavailable for ${city[0]}.`; renderEmpty($("airMetrics"), "No air-quality values are available."); setLabel("airStatusLabel", "UNAVAILABLE", "unavailable"); return; }
  const data = result.data, n = data.current ?? {}, time = modelTime(data, n.time);
  renderMetrics($("airMetrics"), [["US AQI", num(n.us_aqi, 0), aqiLabel(n.us_aqi)], ["PM2.5", num(n.pm2_5, 1, " µg/m³"), "Particulate matter"], ["PM10", num(n.pm10, 1, " µg/m³"), "Particulate matter"], ["OZONE", num(n.ozone, 1, " µg/m³"), "Model concentration"], ["NITROGEN DIOXIDE", num(n.nitrogen_dioxide, 1, " µg/m³"), "Model concentration"], ["DUST", num(n.dust, 1, " µg/m³"), "Model concentration"]]);
  setLabel("airStatusLabel", stateLabel(sources.get("air").state), sources.get("air").state);
  $("airStatus").textContent = `${city[0]} · CAMS model time ${formatUtc(time)}${result.error ? ` · refresh failed: ${result.error}` : ""}`;
}
async function loadOcean(force = false) {
  const region = REGIONS[$("oceanRegion").value] ?? REGIONS.atlantic;
  const params = new URLSearchParams({ latitude: String(region.lat), longitude: String(region.lon), hourly: "sea_surface_temperature,wave_height,wave_period,sea_level_height_msl", forecast_hours: "1", timezone: "auto" });
  setLabel("oceanStatusLabel", "UPDATING", "loading"); $("oceanStatus").textContent = `Checking marine point for ${region.name}…`;
  const fields = ["sea_surface_temperature", "wave_height", "wave_period", "sea_level_height_msl"];
  const result = await requestProvider({ key: "ocean", url: `https://marine-api.open-meteo.com/v1/marine?${params}`, ttlMs: 15 * 60_000, force, validate: (data) => isJsonObject(data) && isJsonObject(data.hourly) && fields.some((field) => Array.isArray(data.hourly[field]) && data.hourly[field].some(hasNumber)), observation: (data) => modelTime(data, data.hourly?.time?.[0]), detail: `${region.name} · marine model point` });
  if (!result) { $("oceanStatus").textContent = "Marine model unavailable."; renderEmpty($("oceanMetrics"), "No marine model values are available."); setLabel("oceanStatusLabel", "UNAVAILABLE", "unavailable"); return; }
  const data = result.data, hourly = data.hourly ?? {}, time = modelTime(data, hourly.time?.[0]);
  const first = (key) => Array.isArray(hourly[key]) ? hourly[key].find(hasNumber) : null;
  renderMetrics($("oceanMetrics"), [["SEA-SURFACE TEMPERATURE", num(first("sea_surface_temperature"), 1, " °C"), "Model grid point"], ["SIGNIFICANT WAVE HEIGHT", num(first("wave_height"), 2, " m"), "Marine model"], ["WAVE PERIOD", num(first("wave_period"), 1, " s"), "Modelled period"], ["SEA-LEVEL ANOMALY", num(first("sea_level_height_msl"), 2, " m"), "Relative to model mean"]]);
  setLabel("oceanStatusLabel", stateLabel(sources.get("ocean").state), sources.get("ocean").state);
  $("oceanStatus").textContent = `${region.name} · point ${region.lat}°, ${region.lon}° · ${formatUtc(time)}${result.error ? ` · refresh failed: ${result.error}` : ""}`;
}

let eventCycle = 0;
async function loadEvents(force = false) {
  const cycle = ++eventCycle;
  setLabel("eventsStatus", "UPDATING", "loading"); $("eventMetrics").innerHTML = '<div class="empty-line">Checking NASA and USGS independently…</div>';
  const eonetParams = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=50";
  const usgsUrl = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson";
  const [eonetResult, usgsResult] = await Promise.all([
    requestProvider({ key: "eonet", url: eonetParams, ttlMs: 5 * 60_000, force, validate: (data) => isJsonObject(data) && Array.isArray(data.events) && data.events.every(isJsonObject), observation: (data) => data.events.map((event) => Array.isArray(event.geometry) ? event.geometry.at(-1)?.date : null).filter(Boolean).sort().at(-1) ?? null, detail: "NASA EONET open events" }),
    requestProvider({ key: "usgs", url: usgsUrl, ttlMs: 5 * 60_000, force, validate: (data) => isJsonObject(data) && Array.isArray(data.features) && data.features.every((feature) => isJsonObject(feature) && isJsonObject(feature.properties)), observation: (data) => { const times = data.features.map((feature) => feature.properties.time).filter(Number.isFinite); return times.length ? new Date(Math.max(...times)) : data.metadata?.generated ? new Date(data.metadata.generated) : null; }, detail: "USGS past-day feed" }),
  ]);
  if (cycle !== eventCycle) return;
  geonet = eonetResult?.data ?? null; quakeFeed = usgsResult?.data ?? null;
  renderEvents();
  const count = Number(Boolean(geonet)) + Number(Boolean(quakeFeed));
  setLabel("eventsStatus", count === 2 ? "2/2 FEEDS" : count ? "PARTIAL" : "UNAVAILABLE", count === 2 ? "available" : count ? "partial" : "unavailable");
}
function renderEvents() {
  const events = geonet?.events ?? [], features = quakeFeed?.features ?? null;
  const largest = features?.reduce((current, feature) => hasNumber(feature.properties?.mag) && (current == null || Number(feature.properties.mag) > current) ? Number(feature.properties.mag) : current, null) ?? null;
  $("eventMetrics").innerHTML = [metric("OPEN NASA EONET EVENTS", geonet ? events.length.toLocaleString() : "Unavailable"), metric("USGS EARTHQUAKES / 24 H", features ? features.length.toLocaleString() : "Unavailable"), metric("LARGEST MAGNITUDE", features ? largest == null ? "Not reported" : largest.toFixed(1) : "Unavailable")].join("");
  const eonetList = $("eonetList"); eonetList.replaceChildren();
  if (!geonet) { renderEmpty(eonetList, "NASA EONET is unavailable; this is not a zero-event result."); $("eonetMeta").textContent = "Feed unavailable"; }
  else {
    $("eonetMeta").textContent = `${events.length} open event${events.length === 1 ? "" : "s"} returned`;
    if (!events.length) renderEmpty(eonetList, "No open events were returned by NASA EONET.");
    else events.slice(0, 7).forEach((event) => {
      const geometry = Array.isArray(event.geometry) ? event.geometry.at(-1) : null;
      const categories = (Array.isArray(event.categories) ? event.categories : []).map((category) => category?.title).filter(Boolean).join(" · ") || "Event";
      appendEvent(eonetList, event.title || "Untitled event", `${categories} · ${geometry?.date ? formatUtc(geometry.date) : "Date not reported"}`, "NASA");
    });
  }
  const quakeList = $("quakeList"); quakeList.replaceChildren();
  if (!features) { renderEmpty(quakeList, "USGS is unavailable; this is not a zero-earthquake result."); $("quakeMeta").textContent = "Feed unavailable"; }
  else {
    $("quakeMeta").textContent = `${features.length} features · provider past-day window`;
    if (!features.length) renderEmpty(quakeList, "No earthquake features were returned for the provider window.");
    else [...features].sort((a, b) => (b.properties.time ?? 0) - (a.properties.time ?? 0)).slice(0, 7).forEach((feature) => {
      const p = feature.properties, magnitude = hasNumber(p.mag) ? `M ${Number(p.mag).toFixed(1)}` : "Magnitude not reported", depth = feature.geometry?.coordinates?.[2];
      appendEvent(quakeList, `${magnitude} · ${p.place || "Location not reported"}`, `${hasNumber(p.time) ? formatUtc(p.time) : "Time not reported"}${hasNumber(depth) ? ` · depth ${Number(depth).toFixed(1)} km` : ""}`, "USGS");
    });
  }
}
function metric(label, value) { return `<div class="event-metric"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`; }
function appendEvent(container, title, detail, source) {
  const row = document.createElement("article"); row.className = "event-row";
  const text = document.createElement("div"), titleNode = document.createElement("div"), detailNode = document.createElement("div"), badge = document.createElement("span");
  titleNode.className = "event-row__title"; titleNode.textContent = title; titleNode.title = title;
  detailNode.className = "event-row__meta"; detailNode.textContent = detail; badge.className = "event-row__value"; badge.textContent = source;
  text.append(titleNode, detailNode); row.append(text, badge); container.appendChild(row);
}

function initArrange() {
  const container = $("monitorSections");
  for (const panel of container.querySelectorAll("[data-orderable]")) {
    const controls = document.createElement("div"); controls.className = "order-controls"; controls.setAttribute("aria-label", "Reorder dashboard section");
    controls.innerHTML = '<button type="button" data-move="up" aria-label="Move section up">↑</button><button type="button" data-move="down" aria-label="Move section down">↓</button>';
    panel.querySelector(".panel-heading")?.appendChild(controls);
    controls.addEventListener("click", (event) => { const button = event.target.closest("[data-move]"); if (button) moveSection(panel, button.dataset.move); });
  }
  try {
    const saved = JSON.parse(storage?.getItem("orbitalMonitorOrder") || "[]");
    if (Array.isArray(saved)) for (const id of saved) { const panel = $(id); if (panel?.parentElement === container && panel.hasAttribute("data-orderable")) container.appendChild(panel); }
  } catch { /* Ignore malformed browser preferences. */ }
}
function toggleArrange() {
  arranged = !arranged; document.body.classList.toggle("arrange-mode", arranged);
  $("toggleArrange").setAttribute("aria-pressed", String(arranged)); $("toggleArrange").textContent = arranged ? "DONE ARRANGING" : "ENABLE ARRANGEMENT";
}
function moveSection(panel, direction) {
  const container = $("monitorSections"), panels = [...container.children].filter((node) => node.hasAttribute("data-orderable")), index = panels.indexOf(panel), neighbor = panels[index + (direction === "up" ? -1 : 1)];
  if (!neighbor) return;
  if (direction === "up") container.insertBefore(panel, neighbor); else container.insertBefore(neighbor, panel);
  try { storage?.setItem("orbitalMonitorOrder", JSON.stringify([...container.children].map((node) => node.id))); } catch { /* Optional layout preference. */ }
}
function importTleFile(event) {
  const file = event.target.files?.[0]; if (!file) return;
  file.text().then((text) => {
    const parsed = parseTLE(text, sat);
    if (!parsed.records.length) { $("catalogStatus").textContent = "No valid standard TLE pair found in that file."; return; }
    const added = addRecords(parsed.records, "imported");
    $("catalogStatus").textContent = `${added} imported object${added === 1 ? "" : "s"} added · ${parsed.invalid} malformed pair${parsed.invalid === 1 ? "" : "s"} skipped`;
    $("totalObjects").textContent = objects.length.toLocaleString(); $("catalogHeadline").textContent = `${objects.length.toLocaleString()} objects loaded`;
    renderCatalog(); void propagateAll();
  }).catch((error) => { $("catalogStatus").textContent = `Could not read file · ${error?.message || "read error"}`; }).finally(() => { event.target.value = ""; });
}

function initMonitor() {
  void loadSpace(false); void loadWeather(false); void loadAir(false); void loadOcean(false); void loadEvents(false);
  setInterval(() => { if (!document.hidden) void loadSpace(false); }, 30 * 60_000);
  setInterval(() => { if (!document.hidden) { void loadWeather(false); void loadAir(false); void loadOcean(false); void loadEvents(false); } }, 15 * 60_000);
}
async function boot() {
  initNavigation(); initSelects(); initControls(); initClock(); renderSourceTable();
  favorites = readSet("orbitalFavorites"); renderFavorites(); renderComparison();
  setApp("LOADING MODULES", "loading"); setObserverFromCity(0);
  const metaRequest = loadSnapshotMeta();
  const [threeResult, satResult, controlsResult] = await Promise.allSettled([import("three"), import("satellite.js"), import("three/addons/controls/OrbitControls.js")]);
  if (satResult.status === "fulfilled") sat = satResult.value;
  else { console.error("SGP4 module failed to load", satResult.reason); setSource("catalog", { state: "unavailable", detail: "Pinned satellite.js module failed to load", error: satResult.reason?.message || "Module request failed" }); }
  if (threeResult.status === "fulfilled" && controlsResult.status === "fulfilled") initScene(threeResult.value, controlsResult.value);
  else {
    console.error("Three.js module failed to load", threeResult.reason ?? controlsResult.reason);
    $("globeFallback").hidden = false; $("globe").hidden = true; $("sceneCoordinate").textContent = "3D MODULE UNAVAILABLE · CHECK THE CDN CONNECTION";
  }
  await metaRequest;
  if (sat) void loadCatalog();
  else {
    $("catalogStatus").textContent = "SGP4 unavailable. Monitor feeds remain usable.";
    renderEmpty($("satelliteList"), "Orbit propagation could not be initialized.");
    $("retryCatalog").disabled = $("importTle").disabled = true;
    setApp("CATALOG UNAVAILABLE", "unavailable");
  }
  initMonitor();
  setInterval(() => { if (!document.hidden) void propagateAll(); }, 10_000);
  addEventListener("resize", () => {
    if (currentView === "analyze") drawAnalysis();
    if (currentView === "monitor") renderSolarChart();
  }, { passive: true });
}
boot().catch((error) => {
  console.error("ORBITAL boot error", error); setApp("INITIALIZATION ERROR", "error");
  $("catalogStatus").textContent = `Initialization error · ${error?.message || "unknown error"}`;
  $("globeFallback").hidden = false; $("globe").hidden = true;
});
