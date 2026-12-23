import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import * as satellite from "satellite.js";
import { CATEGORIES, SPACEPORTS } from "../orbit/constants.js";
import {
  coverageFootprint,
  geodeticToLocalUnit,
  sampleOrbit,
  sunEciVector,
} from "../orbit/analytics.js";
import {
  ATMOSPHERE_FRAGMENT_SHADER,
  ATMOSPHERE_VERTEX_SHADER,
  EARTH_FRAGMENT_SHADER,
  EARTH_VERTEX_SHADER,
  SATELLITE_FRAGMENT_SHADER,
  SATELLITE_VERTEX_SHADER,
} from "./earth-shaders.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGraticule() {
  const positions = [];
  const radius = 1.0022;
  const seg = 120;
  for (let lat = -60; lat <= 60; lat += 30) {
    for (let i = 0; i < seg; i += 1) {
      const l1 = (i / seg) * 360 - 180;
      const l2 = ((i + 1) / seg) * 360 - 180;
      positions.push(...geodeticToLocalUnit(lat, l1).map((v) => v * radius), ...geodeticToLocalUnit(lat, l2).map((v) => v * radius));
    }
  }
  for (let lon = -180; lon < 180; lon += 30) {
    for (let i = 0; i < seg / 2; i += 1) {
      const la1 = (i / (seg / 2)) * 180 - 90;
      const la2 = ((i + 1) / (seg / 2)) * 180 - 90;
      positions.push(...geodeticToLocalUnit(la1, lon).map((v) => v * radius), ...geodeticToLocalUnit(la2, lon).map((v) => v * radius));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x7db4e8, transparent: true, opacity: 0.16, depthWrite: false }));
}

function createCloudTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(canvas.width, canvas.height);
  const rand = mulberry32(20261223);
  const gridW = 64, gridH = 32;
  const grid = new Float32Array(gridW * gridH);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();
  const sampleGrid = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const wrap = (v, max) => ((v % max) + max) % max;
    const a = grid[wrap(yi, gridH) * gridW + wrap(xi, gridW)];
    const b = grid[wrap(yi, gridH) * gridW + wrap(xi + 1, gridW)];
    const c = grid[wrap(yi + 1, gridH) * gridW + wrap(xi, gridW)];
    const d = grid[wrap(yi + 1, gridH) * gridW + wrap(xi + 1, gridW)];
    const s = xf * xf * (3 - 2 * xf), t = yf * yf * (3 - 2 * yf);
    return a + (b - a) * s + (c - a) * t + (a - b - c + d) * s * t;
  };
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      const u = x / canvas.width, v = y / canvas.height;
      let n = 0, amp = 0.5, freq = 1;
      for (let o = 0; o < 5; o += 1) {
        n += sampleGrid(u * gridW / 8 * freq, v * gridH / 8 * freq) * amp;
        amp *= 0.5; freq *= 2;
      }
      const latFade = Math.sin(v * Math.PI);
      const alpha = Math.max(0, Math.min(1, (n - 0.53) * 3.4)) * latFade * 0.72;
      const idx = (y * canvas.width + x) * 4;
      image.data[idx] = 245; image.data[idx + 1] = 248; image.data[idx + 2] = 255;
      image.data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class EarthScene {
  constructor({ mount, labelsEl, tooltipEl, onSelect, onHover, reducedMotion = false }) {
    this.mount = mount;
    this.labelsEl = labelsEl;
    this.tooltipEl = tooltipEl;
    this.onSelect = onSelect || (() => {});
    this.onHover = onHover || (() => {});
    this.reducedMotion = reducedMotion;
    this.catalog = [];
    this.indexById = new Map();
    this.renderedFlags = new Uint8Array(0);
    this.selectedIndex = -1;
    this.trackMode = false;
    this.timeProvider = () => new Date();
    this.simTimeMsProvider = () => Date.now();
    this.positionProvider = null;
    this.selectedScenePos = new THREE.Vector3();
    this.hasSelectedPos = false;
    this.layers = {
      orbit: true, groundTrack: true, coverage: true, night: true,
      atmosphere: true, graticule: false, stations: true, labels: true, clouds: false,
    };
    this.stationLabelsEnabled = true;
    this.flyAnim = null;
    this.lastOrbitRefresh = 0;
    this.lastGroundRefresh = 0;
    this.prevTrackedPos = new THREE.Vector3();
    this.fpsSamples = [];
    this.lastFrameTime = performance.now();
    this.running = false;
    this.labelPool = [];
    this.raycaster = new THREE.Raycaster();
    this.tmpVec = new THREE.Vector3();
    this.projectedVec = new THREE.Vector3();

    try {
      this.#initRenderer();
      this.ok = true;
    } catch (error) {
      this.ok = false;
      this.error = error;
      console.warn("WebGL initialization failed; 2D views remain available.", error);
    }
  }

  #initRenderer() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.04, 200);
    this.camera.position.copy(this.defaultCameraPosition());

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x060a11, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.mount.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.8;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.22;
    this.controls.maxDistance = 7.5;
    this.controls.autoRotateSpeed = 0.35;

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.2));

    this.earthGroup = new THREE.Group();
    this.scene.add(this.earthGroup);

    this.#loadEarthMeshes();
    this.#buildStarfield();
    this.#buildSatellitesObject();
    this.#buildOrbitObjects();
    this.#buildSelectionReticle();
    this.#buildSpaceports();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.mount);
    this.resize();

    this.#bindPointerEvents();
  }

  #loadEarthMeshes() {
    const loader = new THREE.TextureLoader();
    const loadTex = (url, srgb = true) => {
      const tex = loader.load(url);
      if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      tex.wrapS = THREE.RepeatWrapping;
      return tex;
    };
    const baseUrl = new URL("./assets/", document.baseURI).href;
    const dayMap = loadTex(`${baseUrl}earth-blue-marble.jpg`);
    const nightMap = loadTex(`${baseUrl}earth-night.jpg`);
    const bumpMap = loadTex(`${baseUrl}earth-topology.png`, false);

    this.earthMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uDayMap: { value: dayMap },
        uNightMap: { value: nightMap },
        uBumpMap: { value: bumpMap },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uNightStrength: { value: 1.0 },
        uNightEnabled: { value: 1.0 },
      },
      vertexShader: EARTH_VERTEX_SHADER,
      fragmentShader: EARTH_FRAGMENT_SHADER,
    });
    this.earthMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), this.earthMaterial);
    this.earthGroup.add(this.earthMesh);

    this.cloudMesh = new THREE.Mesh(
      new THREE.SphereGeometry(1.006, 96, 64),
      new THREE.MeshBasicMaterial({ map: createCloudTexture(), transparent: true, opacity: 0.85, depthWrite: false }),
    );
    this.cloudMesh.visible = false;
    this.earthGroup.add(this.cloudMesh);

    this.atmosphereMaterial = new THREE.ShaderMaterial({
      uniforms: { uSunDir: { value: new THREE.Vector3(1, 0, 0) } },
      vertexShader: ATMOSPHERE_VERTEX_SHADER,
      fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.atmosphereMesh = new THREE.Mesh(new THREE.SphereGeometry(1.055, 96, 64), this.atmosphereMaterial);
    this.scene.add(this.atmosphereMesh);

    this.graticule = makeGraticule();
    this.graticule.visible = this.layers.graticule;
    this.earthGroup.add(this.graticule);
  }

  #buildStarfield() {
    const rand = mulberry32(771955);
    const count = 3400;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const r = 55 + rand() * 25;
      const s = Math.sqrt(1 - u * u);
      positions[i * 3] = r * s * Math.cos(theta);
      positions[i * 3 + 1] = r * u;
      positions[i * 3 + 2] = r * s * Math.sin(theta);
      const mag = 0.35 + Math.pow(rand(), 3) * 0.65;
      const warm = rand();
      colors[i * 3] = mag * (warm > 0.8 ? 1.05 : 0.88);
      colors[i * 3 + 1] = mag * 0.94;
      colors[i * 3 + 2] = mag * (warm < 0.25 ? 1.06 : 0.95);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.stars = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.16, vertexColors: true, transparent: true, opacity: 0.85, sizeAttenuation: true, depthWrite: false }));
    this.scene.add(this.stars);
  }

  #buildSatellitesObject() {
    const geo = new THREE.BufferGeometry();
    this.satPositions = new Float32Array(0);
    geo.setAttribute("position", new THREE.BufferAttribute(this.satPositions, 3));
    this.satMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uMarkerScale: { value: 1.0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: SATELLITE_VERTEX_SHADER,
      fragmentShader: SATELLITE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      vertexColors: true,
    });
    this.satPoints = new THREE.Points(geo, this.satMaterial);
    this.satPoints.frustumCulled = false;
    this.scene.add(this.satPoints);
  }

  #buildOrbitObjects() {
    const orbitMat = new THREE.LineBasicMaterial({ color: 0xf0b84b, transparent: true, opacity: 0.78, depthWrite: false });
    this.orbitLine = new THREE.Line(new THREE.BufferGeometry(), orbitMat);
    this.orbitLine.frustumCulled = false;
    this.scene.add(this.orbitLine);

    this.groundPastLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x67d4e2, transparent: true, opacity: 0.36, depthWrite: false }));
    this.groundFutureLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x67d4e2, transparent: true, opacity: 0.92, depthWrite: false }));
    this.groundPastLine.frustumCulled = false;
    this.groundFutureLine.frustumCulled = false;
    this.earthGroup.add(this.groundPastLine, this.groundFutureLine);

    this.coverageLine = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x67d4e2, transparent: true, opacity: 0.72, depthWrite: false }));
    this.coverageFill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0x67d4e2, transparent: true, opacity: 0.065, side: THREE.DoubleSide, depthWrite: false }));
    this.earthGroup.add(this.coverageLine, this.coverageFill);

    this.nadirLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xf0b84b, transparent: true, opacity: 0.42, depthWrite: false }));
    this.nadirLine.frustumCulled = false;
    this.scene.add(this.nadirLine);

    // Observer beacon and line-of-sight link (inertial space for link, local Earth frame for beacon).
    this.observerBeacon = new THREE.Mesh(
      new THREE.RingGeometry(0.012, 0.017, 32),
      new THREE.MeshBasicMaterial({ color: 0xff7d5c, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    this.earthGroup.add(this.observerBeacon);
    this.observerLink = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0x4cc9a4, transparent: true, opacity: 0.7, depthWrite: false }));
    this.observerLink.frustumCulled = false;
    this.scene.add(this.observerLink);
  }

  #buildSelectionReticle() {
    this.reticleGroup = new THREE.Group();
    const ringGeo = new THREE.RingGeometry(0.88, 0.96, 48);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xf0b84b, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false, depthTest: false });
    this.reticleRing = new THREE.Mesh(ringGeo, ringMat);
    this.reticleGroup.add(this.reticleRing);

    const ticks = [];
    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2;
      ticks.push(Math.cos(a) * 1.08, Math.sin(a) * 1.08, 0, Math.cos(a) * 1.38, Math.sin(a) * 1.38, 0);
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute("position", new THREE.Float32BufferAttribute(ticks, 3));
    this.reticleTicks = new THREE.LineSegments(tickGeo, new THREE.LineBasicMaterial({ color: 0xf0b84b, transparent: true, opacity: 0.95, depthTest: false }));
    this.reticleGroup.add(this.reticleTicks);

    this.pulseRing = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 48),
      new THREE.MeshBasicMaterial({ color: 0xf0b84b, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false, depthTest: false }),
    );
    this.reticleGroup.add(this.pulseRing);

    this.reticleGroup.renderOrder = 20;
    this.reticleGroup.visible = false;
    this.scene.add(this.reticleGroup);
  }

  #buildSpaceports() {
    this.spaceportGroup = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xf0b84b, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
    for (const port of SPACEPORTS) {
      const local = geodeticToLocalUnit(port.lat, port.lon);
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.0055, 0.008, 16), mat);
      mesh.position.set(local[0] * 1.008, local[1] * 1.008, local[2] * 1.008);
      mesh.lookAt(mesh.position.clone().multiplyScalar(2));
      mesh.userData = { port, worldPos: new THREE.Vector3() };
      this.spaceportGroup.add(mesh);
    }
    this.earthGroup.add(this.spaceportGroup);
  }

  setCatalog(catalog) {
    this.catalog = catalog;
    if (!this.ok) return;
    this.indexById = new Map(catalog.map((item, index) => [String(item.catalogId), index]));
    this.satPositions = new Float32Array(catalog.length * 3);
    const colors = new Float32Array(catalog.length * 3);
    const sizes = new Float32Array(catalog.length);
    const c = new THREE.Color();

    catalog.forEach((item, index) => {
      const cat = CATEGORIES[item.category] || CATEGORIES.other;
      c.set(cat.color);
      colors[index * 3] = c.r;
      colors[index * 3 + 1] = c.g;
      colors[index * 3 + 2] = c.b;
      sizes[index] = cat.markerSize * 1.28; // noticeably larger, crisp core inside sprite halo
      this.satPositions[index * 3 + 1] = 0; // unpositioned until first propagation batch
    });

    const geo = this.satPoints.geometry;
    geo.setAttribute("position", new THREE.BufferAttribute(this.satPositions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    this.renderedFlags = new Uint8Array(catalog.length);
    geo.attributes.position.needsUpdate = true;
  }

  setActiveFilter(indicesSet) {
    if (!this.ok) return;
    const selectedId = this.selectedIndex >= 0 ? String(this.catalog[this.selectedIndex].catalogId) : null;
    for (let i = 0; i < this.catalog.length; i += 1) {
      const visible = indicesSet.has(i) || String(this.catalog[i].catalogId) === selectedId;
      this.renderedFlags[i] = visible ? 1 : 0;
      if (!visible) {
        // Collapse hidden points to Earth's center (occluded by opaque globe).
        this.satPositions[i * 3] = 0;
        this.satPositions[i * 3 + 1] = 0;
        this.satPositions[i * 3 + 2] = 0;
      }
    }
    if (this.satPoints.geometry.attributes.position) this.satPoints.geometry.attributes.position.needsUpdate = true;
  }

  setSelected(item, index) {
    this.selectedIndex = index;
    if (!this.ok) return;
    this.reticleGroup.visible = index >= 0;
    this.nadirLine.visible = index >= 0 && this.layers.groundTrack;
    if (!item) {
      this.orbitLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
      this.groundPastLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
      this.groundFutureLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
      this.coverageLine.visible = false;
      this.coverageFill.visible = false;
      this.hasSelectedPos = false;
      return;
    }
    this.lastOrbitRefresh = 0;
    this.lastGroundRefresh = 0;
    this.refreshOrbitGeometry(this.simTimeMsProvider(), true);
  }

  refreshOrbitGeometry(simTimeMs, force = false) {
    const item = this.catalog[this.selectedIndex];
    if (!item || !this.ok) return;
    if (!force && simTimeMs - this.lastOrbitRefresh < 2500 && this.lastOrbitRefresh !== 0 && Math.abs(simTimeMs - this.lastOrbitRefresh) < 30000) return;
    this.lastOrbitRefresh = simTimeMs;
    const period = item.metrics?.periodMinutes || 96;
    const { orbit, ground } = sampleOrbit(satellite, item.satrec, simTimeMs, period, 1, 150);

    const orbitFlat = [];
    for (const p of orbit) orbitFlat.push(p[0], p[1], p[2]);
    this.orbitLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute(orbitFlat, 3));
    this.orbitLine.geometry.computeBoundingSphere();
    this.orbitLine.visible = this.layers.orbit;

    const splitIdx = ground.findIndex((g) => g.timeMs >= simTimeMs);
    const cut = splitIdx < 0 ? ground.length : splitIdx;
    const toFlat = (arr) => { const out = []; for (const g of arr) out.push(g.local[0], g.local[1], g.local[2]); return out; };
    const pastArr = toFlat(ground.slice(0, Math.min(cut + 1, ground.length)));
    const futArr = toFlat(ground.slice(Math.max(0, cut)));
    this.groundPastLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pastArr, 3));
    this.groundFutureLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute(futArr, 3));
    this.groundPastLine.geometry.computeBoundingSphere();
    this.groundFutureLine.geometry.computeBoundingSphere();
    this.groundPastLine.visible = this.layers.groundTrack;
    this.groundFutureLine.visible = this.layers.groundTrack;
  }

  setLayers(partial) {
    Object.assign(this.layers, partial);
    if (!this.ok) return;
    this.graticule.visible = this.layers.graticule;
    this.atmosphereMesh.visible = this.layers.atmosphere;
    this.cloudMesh.visible = this.layers.clouds;
    this.spaceportGroup.visible = this.layers.stations;
    this.earthMaterial.uniforms.uNightEnabled.value = this.layers.night ? 1.0 : 0.0;
    this.earthMaterial.uniforms.uNightStrength.value = this.layers.night ? 1.0 : 0.0;
    this.orbitLine.visible = this.layers.orbit;
    this.groundPastLine.visible = this.layers.groundTrack;
    this.groundFutureLine.visible = this.layers.groundTrack;
    this.coverageLine.visible = this.layers.coverage && this.selectedIndex >= 0;
    this.coverageFill.visible = this.layers.coverage && this.selectedIndex >= 0;
    this.nadirLine.visible = this.layers.groundTrack && this.selectedIndex >= 0;
    if (!this.layers.stations) {
      // Also hide spaceport labels via label loop flag.
    }
  }

  setMarkerScale(scale) {
    if (this.ok) this.satMaterial.uniforms.uMarkerScale.value = Number(scale) || 1;
  }

  setAutoRotate(enabled) {
    if (this.ok) this.controls.autoRotate = Boolean(enabled);
  }

  setStationLabels(enabled) {
    this.stationLabelsEnabled = Boolean(enabled);
  }

  setObserver(observer) {
    this.observer = observer;
    if (!this.ok || !observer) {
      if (this.ok) { this.observerBeacon.visible = false; this.observerLink.visible = false; }
      return;
    }
    const local = geodeticToLocalUnit(observer.lat, observer.lon);
    this.observerBeacon.position.set(local[0] * 1.007, local[1] * 1.007, local[2] * 1.007);
    this.observerBeacon.lookAt(this.observerBeacon.position.clone().multiplyScalar(2));
    this.observerLocalUnit = new THREE.Vector3(...local).multiplyScalar(1.004);
  }

  setTrackMode(enabled) {
    this.trackMode = Boolean(enabled);
    this.hasSelectedPos = false; // next frame establishes baseline delta
  }

  focusOnSelected() {
    if (!this.ok || !this.hasSelectedPos) return;
    const dir = this.selectedScenePos.clone().normalize();
    // Offset slightly along orbital tangent so satellite and Earth limb compose nicely.
    const tangent = new THREE.Vector3(-dir.z, 0.25, dir.x).normalize();
    const camDir = dir.clone().multiplyScalar(0.85).add(tangent.multiplyScalar(0.35)).normalize();
    const endPos = camDir.multiplyScalar(2.45);
    this.flyTo(endPos, this.selectedScenePos.clone().multiplyScalar(0.55));
  }

  flyTo(endPos, endTarget = new THREE.Vector3(0, 0, 0), duration = 900) {
    if (!this.ok) return;
    if (this.reducedMotion) {
      this.camera.position.copy(endPos);
      this.controls.target.copy(endTarget);
      this.controls.update();
      return;
    }
    this.flyAnim = {
      startTime: performance.now(),
      duration,
      startPos: this.camera.position.clone(),
      startTarget: this.controls.target.clone(),
      endPos: endPos.clone(),
      endTarget: endTarget.clone(),
    };
  }

  resetView() {
    this.trackMode = false;
    const pos = this.defaultCameraPosition();
    this.flyTo(pos, new THREE.Vector3(0, 0, 0), 850);
  }

  defaultCameraPosition() {
    const sun = sunEciVector(satellite, new Date(this.simTimeMsProvider()));
    if (!sun) return new THREE.Vector3(-1.4, 1.05, 2.45);
    const s = new THREE.Vector3(sun.x, sun.z, -sun.y).normalize();
    // Mostly sunlit hemisphere with terminator glow and night lights visible on one limb.
    const tangent = new THREE.Vector3(0, 1, 0).cross(s);
    if (tangent.lengthSq() < 0.01) tangent.set(1, 0, 0);
    tangent.normalize();
    const binormal = s.clone().cross(tangent).normalize();
    const aspect = (this.mount.clientWidth || 1) / Math.max(1, this.mount.clientHeight || 1);
    const portraitFit = aspect < 0.85 ? Math.min(1.65, 0.85 / Math.max(0.45, aspect)) : 1;
    return s.clone().multiplyScalar(0.9).add(tangent.multiplyScalar(0.36)).add(binormal.multiplyScalar(0.26)).normalize().multiplyScalar(2.8 * portraitFit);
  }

  zoomBy(factor) {
    if (!this.ok) return;
    const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    const len = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, offset.length()));
    offset.setLength(len);
    this.flyTo(this.controls.target.clone().add(offset), this.controls.target, 280);
  }

  snapshotDataUrl() {
    if (!this.ok) return null;
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL("image/png");
  }

  #bindPointerEvents() {
    const canvas = this.renderer.domElement;
    let downPos = null;
    this.pointerClient = null;
    this.pointerDirty = false;

    canvas.addEventListener("pointerdown", (e) => {
      downPos = { x: e.clientX, y: e.clientY };
      this.flyAnim = null;
    });

    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      this.pointerClient = { x: e.clientX, y: e.clientY, lx: e.clientX - rect.left, ly: e.clientY - rect.top };
      this.pointerDirty = true;
    });

    canvas.addEventListener("pointerleave", () => {
      this.pointerClient = null;
      if (this.tooltipEl) this.tooltipEl.hidden = true;
      canvas.style.cursor = "grab";
    });

    canvas.addEventListener("pointerup", (e) => {
      if (!downPos) return;
      const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      downPos = null;
      if (moved > 6 || !this.catalog.length) return;
      const hit = this.#pickAt(e.clientX, e.clientY);
      if (hit != null) this.onSelect(this.catalog[hit], hit);
    });

    canvas.addEventListener("dblclick", () => this.resetView());
  }

  #isOccludedByEarth(worldPos) {
    const C = this.camera.position;
    const dx = worldPos.x - C.x, dy = worldPos.y - C.y, dz = worldPos.z - C.z;
    const dd = dx * dx + dy * dy + dz * dz;
    const t = -(C.x * dx + C.y * dy + C.z * dz) / dd;
    if (t <= 0 || t >= 1) return false;
    const cx = C.x + t * dx, cy = C.y + t * dy, cz = C.z + t * dz;
    return cx * cx + cy * cy + cz * cz < 0.995 * 0.995;
  }

  #pickAt(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const px = clientX - rect.left, py = clientY - rect.top;
    let best = null, bestDist = 15;
    const width = rect.width, height = rect.height;

    for (let i = 0; i < this.catalog.length; i += 1) {
      if (!this.renderedFlags[i]) continue;
      const idx = i * 3;
      const x = this.satPositions[idx], y = this.satPositions[idx + 1], z = this.satPositions[idx + 2];
      if (x === 0 && y === 0 && z === 0) continue;
      this.projectedVec.set(x, y, z);
      if (this.#isOccludedByEarth(this.projectedVec)) continue;
      this.projectedVec.project(this.camera);
      if (this.projectedVec.z > 1 || this.projectedVec.z < -1) continue;
      const sx = (this.projectedVec.x * 0.5 + 0.5) * width;
      const sy = (-this.projectedVec.y * 0.5 + 0.5) * height;
      const dist = Math.hypot(sx - px, sy - py);
      const bias = this.catalog[i].category === "station" ? 3 : 0;
      if (dist - bias < bestDist) {
        bestDist = Math.max(4, dist - bias);
        best = i;
      }
    }
    return best;
  }

  resize() {
    if (!this.ok) return;
    const width = Math.max(1, this.mount.clientWidth);
    const height = Math.max(1, this.mount.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  #acquireLabel(index) {
    while (this.labelPool.length <= index) {
      const el = document.createElement("div");
      el.className = "orbit-label";
      this.labelsEl.appendChild(el);
      this.labelPool.push(el);
    }
    return this.labelPool[index];
  }

  #updateLabels(simTimeMs) {
    let used = 0;
    const placedBoxes = [];
    const width = this.mount.clientWidth, height = this.mount.clientHeight;
    const camPos = this.camera.position;

    const placeLabel = (text, worldPos, extraClass = "", suffixHtml = "") => {
      if (this.#isOccludedByEarth(worldPos) && !extraClass.includes("selected")) return;
      this.projectedVec.copy(worldPos).project(this.camera);
      if (this.projectedVec.z > 1 || this.projectedVec.z < -1) return;
      const x = (this.projectedVec.x * 0.5 + 0.5) * width;
      const y = (-this.projectedVec.y * 0.5 + 0.5) * height;
      if (x < 20 || x > width - 20 || y < 20 || y > height - 30) return;
      const estW = Math.min(240, text.length * 6.6 + (extraClass.includes("selected") ? 48 : 12));
      const clampedX = Math.max(estW / 2 + 8, Math.min(width - estW / 2 - 8, x));
      const boxY = y - (extraClass.includes("selected") ? 30 : 12);
      const box = { x1: x - estW / 2 - 4, x2: x + estW / 2 + 4, y1: boxY - 14, y2: boxY + 10 };
      if (placedBoxes.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) return;
      placedBoxes.push(box);
      const el = this.#acquireLabel(used++);
      if (el.dataset.labelKey !== `${extraClass}:${text}`) {
        el.className = `orbit-label ${extraClass}`.trim();
        el.innerHTML = suffixHtml || text;
        el.dataset.labelKey = `${extraClass}:${text}`;
      }
      el.style.transform = `translate(${clampedX.toFixed(1)}px, ${boxY.toFixed(1)}px) translate(-50%, -50%)`;
      el.style.display = "block";
    };

    if (this.layers.labels && this.selectedIndex >= 0 && this.hasSelectedPos) {
      const item = this.catalog[this.selectedIndex];
      placeLabel(item.name, this.selectedScenePos, "orbit-label--selected", `${escapeHtml(item.name)}<small>${escapeHtml(item.catalogId)}</small>`);
    }

    if (this.layers.labels && this.stationLabelsEnabled) {
      // Label crewed station objects currently rendered (small, bounded set).
      for (let i = 0; i < this.catalog.length && used < 18; i += 1) {
        if (this.catalog[i].category !== "station" || !this.renderedFlags[i] || i === this.selectedIndex) continue;
        const idx = i * 3;
        const wp = new THREE.Vector3(this.satPositions[idx], this.satPositions[idx + 1], this.satPositions[idx + 2]);
        placeLabel(this.catalog[i].name, wp, "orbit-label--station");
      }
    }

    if (this.layers.labels && this.layers.stations && camPos.length() < 4.4) {
      for (const child of this.spaceportGroup.children) {
        if (used >= 28) break;
        child.getWorldPosition(child.userData.worldPos);
        placeLabel(child.userData.port.name, child.userData.worldPos, "orbit-label--place");
      }
    }

    for (let i = used; i < this.labelPool.length; i += 1) this.labelPool[i].style.display = "none";
    void simTimeMs;
  }

  start() {
    if (!this.ok || this.running) return;
    this.running = true;
    const tick = (now) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);

      const frameDt = now - this.lastFrameTime;
      this.lastFrameTime = now;
      if (frameDt > 0 && frameDt < 500) {
        this.fpsSamples.push(1000 / frameDt);
        if (this.fpsSamples.length > 90) this.fpsSamples.shift();
      }

      const simTimeMs = this.simTimeMsProvider();
      const simDate = new Date(simTimeMs);
      const gmst = satellite.gstime(simDate);
      this.earthGroup.rotation.y = gmst;
      this.cloudMesh.rotation.y = ((now * 0.0000015) % (Math.PI * 2));

      const sun = sunEciVector(satellite, simDate);
      this.sunDirVec = this.sunDirVec || new THREE.Vector3(1, 0, 0);
      if (sun) this.sunDirVec.set(sun.x, sun.z, -sun.y).normalize();
      this.earthMaterial.uniforms.uSunDir.value.copy(this.sunDirVec);
      this.atmosphereMaterial.uniforms.uSunDir.value.copy(this.sunDirVec);

      // Update satellite positions smoothly via velocity extrapolation provider.
      if (this.positionProvider) {
        for (let i = 0; i < this.catalog.length; i += 1) {
          if (!this.renderedFlags[i]) continue;
          const out = this.tmpVec;
          this.positionProvider(i, simTimeMs, out);
          this.satPositions[i * 3] = out.x;
          this.satPositions[i * 3 + 1] = out.y;
          this.satPositions[i * 3 + 2] = out.z;
        }
        this.satPoints.geometry.attributes.position.needsUpdate = true;
      }

      // Selected satellite exact position & dependent geometry.
      if (this.selectedIndex >= 0 && this.selectedWorldPositionProvider) {
        const next = this.selectedWorldPositionProvider(this.selectedIndex, simTimeMs);
        if (next) {
          this.selectedScenePos.copy(next);
          this.hasSelectedPos = true;
          this.reticleGroup.position.copy(next);

          // Nadir line down to surface along radial direction.
          const subSurface = next.clone().normalize().multiplyScalar(1.003);
          this.nadirLine.geometry.setAttribute("position", new THREE.Float32BufferAttribute([next.x, next.y, next.z, subSurface.x, subSurface.y, subSurface.z], 3));

          // Coverage circle + disc in local Earth-fixed coordinates.
          if (this.layers.coverage) {
            this.#updateCoverage(subSurface, gmst);
          } else {
            this.coverageLine.visible = false;
            this.coverageFill.visible = false;
          }

          // Observer line-of-sight link.
          if (this.observerLocalUnit && this.observer) {
            const obsWorld = this.observerLocalUnit.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), gmst);
            this.observerBeacon.getWorldPosition(this.tmpVec);
            obsWorld.copy(this.tmpVec);
            this.observerLink.geometry.setAttribute("position", new THREE.Float32BufferAttribute([obsWorld.x, obsWorld.y, obsWorld.z, next.x, next.y, next.z], 3));
            const look = this.currentLookProvider?.();
            this.observerLink.material.color.set(look && look.elDeg >= 0 ? 0x4cc9a4 : 0x566b87);
            this.observerLink.material.opacity = look && look.elDeg >= 0 ? 0.8 : 0.28;
            this.observerLink.visible = true;
          }

          if (this.trackMode) {
            if (this.prevTrackedPos.lengthSq() === 0) this.prevTrackedPos.copy(next);
            const delta = next.clone().sub(this.prevTrackedPos);
            this.camera.position.add(delta);
            this.controls.target.add(delta);
          }
          this.prevTrackedPos.copy(next);
          this.refreshOrbitGeometry(simTimeMs);
        }
      }

      if (this.flyAnim) {
        const f = this.flyAnim;
        const t = Math.min(1, (now - f.startTime) / f.duration);
        const ease = 1 - Math.pow(1 - t, 3);
        this.camera.position.lerpVectors(f.startPos, f.endPos, ease);
        this.controls.target.lerpVectors(f.startTarget, f.endTarget, ease);
        if (t >= 1) this.flyAnim = null;
      }

      this.controls.update();

      // Selection reticle scale & pulse.
      if (this.selectedIndex >= 0 && this.hasSelectedPos) {
        const dist = this.camera.position.distanceTo(this.selectedScenePos);
        this.reticleGroup.scale.setScalar(Math.max(0.018, dist * 0.014));
        this.reticleGroup.quaternion.copy(this.camera.quaternion);
        if (!this.reducedMotion) {
          const phase = (now % 2200) / 2200;
          this.pulseRing.scale.setScalar(1 + phase * 1.3);
          this.pulseRing.material.opacity = (1 - phase) * 0.45;
          this.reticleRing.rotation.z = now * 0.0003;
        } else {
          this.pulseRing.material.opacity = 0;
        }
      }

      this.renderer.render(this.scene, this.camera);
      window.__SCENE_READY__ = true;

      if (now - (this.lastLabelUpdate || 0) > 40) {
        this.lastLabelUpdate = now;
        this.#updateLabels(simTimeMs);
        if (this.pointerDirty && this.pointerClient) {
          this.pointerDirty = false;
          const hit = this.#pickAt(this.pointerClient.x, this.pointerClient.y);
          this.renderer.domElement.style.cursor = hit != null ? "pointer" : "grab";
          if (hit != null && this.tooltipEl) {
            const item = this.catalog[hit];
            this.tooltipEl.innerHTML = `<strong>${escapeHtml(item.name)}</strong><span>NORAD ${escapeHtml(item.catalogId)} · Click to inspect</span>`;
            this.tooltipEl.style.left = `${Math.min(this.mount.clientWidth - 230, this.pointerClient.lx + 16)}px`;
            this.tooltipEl.style.top = `${Math.max(8, this.pointerClient.ly - 48)}px`;
            this.tooltipEl.hidden = false;
            this.onHover(item, hit);
          } else if (this.tooltipEl) {
            this.tooltipEl.hidden = true;
          }
        }
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  #updateCoverage(subSurfaceWorld, gmst) {
    if (!this.observerCoverageItem) this.observerCoverageItem = this.catalog[this.selectedIndex];
    // Compute subpoint geodetic coordinates via inverse Earth rotation on surface normal.
    const inv = subSurfaceWorld.clone().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -gmst);
    const lat = Math.asin(Math.max(-1, Math.min(1, inv.y))) * 180 / Math.PI;
    const lon = Math.atan2(-inv.z, inv.x) * 180 / Math.PI;
    const altKm = Math.max(1, this.selectedScenePos.length() * 6378.135 - 6378.135);
    const { centralAngleRad } = coverageFootprint(altKm, 5);
    if (centralAngleRad < 1e-5) return;

    const ringPts = [];
    const bearings = 72;
    const phi1 = lat * Math.PI / 180, lam1 = lon * Math.PI / 180;
    for (let i = 0; i < bearings; i += 1) {
      const theta = (i / bearings) * Math.PI * 2;
      const sinPhi2 = Math.sin(phi1) * Math.cos(centralAngleRad) + Math.cos(phi1) * Math.sin(centralAngleRad) * Math.cos(theta);
      const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
      const lam2 = lam1 + Math.atan2(Math.sin(theta) * Math.sin(centralAngleRad) * Math.cos(phi1), Math.cos(centralAngleRad) - Math.sin(phi1) * Math.sin(phi2));
      const u = geodeticToLocalUnit(phi2 * 180 / Math.PI, lam2 * 180 / Math.PI);
      ringPts.push(new THREE.Vector3(u[0] * 1.005, u[1] * 1.005, u[2] * 1.005));
    }
    this.coverageLine.geometry.setFromPoints(ringPts);
    this.coverageLine.visible = true;

    const center = geodeticToLocalUnit(lat, lon);
    const positions = [];
    const c = new THREE.Vector3(center[0] * 1.004, center[1] * 1.004, center[2] * 1.004);
    for (let i = 0; i < ringPts.length; i += 1) {
      const a = ringPts[i].clone().multiplyScalar(1 / 1.005 * 1.004);
      const b = ringPts[(i + 1) % ringPts.length].clone().multiplyScalar(1 / 1.005 * 1.004);
      positions.push(c.x, c.y, c.z, a.x, a.y, a.z, b.x, b.y, b.z);
    }
    this.coverageFill.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.coverageFill.visible = true;
  }

  getStats() {
    if (!this.ok) return { webgl: false, fps: 0, renderedSatellites: 0 };
    const fps = this.fpsSamples.length ? this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length : 0;
    return {
      webgl: true,
      fps: Math.round(fps),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      renderedSatellites: this.renderedFlags.reduce((a, b) => a + b, 0),
      catalogSize: this.catalog.length,
    };
  }

  dispose() {
    if (!this.ok) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
