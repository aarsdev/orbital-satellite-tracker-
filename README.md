# ORBITAL Intelligence — Space Domain Console

A browser-based satellite tracking, pass prediction, and space environment platform. The interface is built around a shader-rendered 3D Earth, local SGP4/SDP4 propagation in a Web Worker, and public scientific data from CelesTrak and NOAA SWPC.

**Published site:** <https://aarsdev.github.io/orbital-satellite-tracker-/>

## What is inside

- **Tracker (3D globe)**
  - 3D Earth with bundled NASA Blue Marble day imagery, night city lights, terrain relief, real solar-position day/night terminator, ocean specular glint, atmospheric limb halo, optional graticule, spaceport beacons, and optional illustrative clouds (off by default and labeled as illustrative).
  - Large, crisp color-coded GPU satellite markers with contrast rims, subtle selection reticle pulse, hover tooltips, collision-avoided labels, and click-to-inspect. Crewed stations and non-Starlink groups are enabled by default so markers remain legible; the Starlink shell (10,000+ objects) can be enabled with one click.
  - Orbit trajectory, past/future ground tracks, 5°-mask coverage footprint, nadir line, and observer line-of-sight link.
  - Camera track-lock (`Track` or `T`), zoom/fit controls, slow auto-rotation, PNG globe snapshots, and an interactive 2D fallback map when WebGL is unavailable.
  - Catalog search (name or NORAD ID across all groups), category filters and presets, Priority/Name/Altitude/Inclination sorting, browser-local favorites and recent objects, and session-only TLE import with checksum/catalog validation.
  - Live telemetry inspector: altitude, inertial velocity, subpoint coordinates, orbital regime, inclination, period, apogee/perigee, eccentricity, mean motion, sunlight/eclipse state, footprint diameter, TLE epoch age, session altitude sparkline, next-pass countdown, and JSON/TLE export.
  - Simulation clock: play/pause, 1×/10×/60×/600× time rate, ±12-hour offset scrub, and instant return to live time. All positions are propagated for the selected simulation time, never faked.
  - Side-by-side comparison of up to 4 satellites with CSV export and a global command palette (`Ctrl+K` / `⌘K`).
- **Pass Planner**
  - Real geometric visibility windows computed locally from SGP4 above a configurable elevation mask (5°/10°/15°/20°) and horizon (12h/24h/48h).
  - Preset cities, major spaceports, manual latitude/longitude, or permission-gated browser geolocation.
  - HiDPI 2D ground-track map with Natural Earth coastlines, real solar night shading, coverage ring, and observer link; interactive polar skyplot; pass geometry detail; inclination-envelope explanation when a station can never see an orbit; CSV export; and an in-browser pass notification option (active while the tab remains open).
- **Space Environment**
  - Solar wind speed/density dual-axis chart and planetary Kp bar chart (prefers live NOAA feeds, falls back to scheduled repository snapshots with explicit timestamps and freshness labels).
  - Logarithmic GOES X-ray flux chart with A/B/C/M/X class bands, flare event summary, NASA EONET open natural events, and USGS M2.5+ earthquakes with last-good-cache handling.

## Architecture

```
index.html                         Native ES-module production entry served by GitHub Pages
src/
  index.html                       Vite HTML entry (Vite root is src/)
  main.js                          Bootstrap, view routing, shortcuts, timers
  core.js                          TLE parser, NOAA normalizers, SGP4 pass/elevation math
  data-client.js                   Fetch with timeout, validation, in-flight dedupe, last-good cache
  styles/                          Design tokens, layout, and component styles
  orbit/                           Pure analytics, pass geometry, simulation clock, propagation client
  workers/propagator.worker.js     Off-main-thread SGP4 propagation for the full catalog
  scene/                           Three.js EarthScene and custom GLSL shaders
  data/                            Catalog loader and NOAA/EONET/USGS services (+ compact land polygons)
  ui/                              Tracker, Pass Planner, Space Environment, 2D map & fallback controllers
  components/                      Compare drawer and command palette
scripts/                           Python TLE/NOAA validators and build copy helper
tests/                             Node unit/contract tests and Python validator tests
data/                              Scheduled CelesTrak TLE and NOAA snapshots (updated by GitHub Actions)
assets/                            Earth day/night/bump textures
```

On GitHub Pages, `three` and `satellite.js` load as pinned ESM builds from jsDelivr via the root import map; with `npm install` / Vite they also bundle locally into `dist/`. Typography uses Barlow Condensed and IBM Plex Mono/Sans from Google Fonts with local system fallbacks.

## Local development

Requires Node 20+ and Python 3.

```sh
npm install
npm run dev        # Vite dev server at http://localhost:5173
npm test           # Node unit/contract tests + Python validator tests
npm run build      # Production bundle in dist/
npm run preview    # Serve built dist/ at http://localhost:4173
```

To test the **exact production native ESM mode** locally (the same files GitHub Pages serves), serve the repository root directly:

```sh
python3 -m http.server 4173 --bind 0.0.0.0
```

## Deployment to GitHub Pages (zero build step)

GitHub Pages serves this repository from the **`main` branch root**, and root `index.html` is a **native ES-module entry point**:

- `<script type="importmap">` maps `three` (`0.188.0`) and `satellite.js` (`6.0.2`) to pinned jsDelivr ESM modules with CORS enabled.
- All application modules, styles, Earth textures, and TLE data load directly from `./src/`, `./assets/`, and `./data/` — **no Actions build, bundle upload, or Pages settings change is required**. Edits pushed to `main` go live automatically (typically within a minute).
- The propagation Web Worker (`src/workers/propagator.worker.js`) is a native ES module worker that imports `satellite.js` from jsDelivr, so SGP4 runs off the main thread in production without bundling.
- TLE and NOAA snapshot refreshes from `.github/workflows/update-space-data.yml` update `data/` directly and take effect on the next browser fetch (`cache: "no-cache"`).

`src/index.html` is the Vite entry used by `npm run dev` and `npm run build` to produce a self-contained bundled `dist/` (used for local preview bundles and offline packaging). Root `index.html` and `src/index.html` share the same markup with only entry URLs differing (`./src/main.js` + `./src/styles/*.css` on root, `./main.js` + `./styles/*.css` in Vite). Keep them in sync if you edit page markup; a contract test checks that the root native entry and its styles/scripts exist.

## Data interpretation and limits

- TLEs are orbital element sets, not direct observations. Positions are SGP4/SDP4 estimates whose accuracy degrades with element age; epoch timestamps and ages are shown.
- Scheduled NOAA repository snapshots carry their retrieval metadata; live NOAA upgrades and cached fallbacks are labeled separately. Observation timestamps are distinct from fetch times.
- Pass predictions are geometric above the chosen elevation mask and omit terrain, buildings, and atmospheric refraction.
- Favorites, recents, display preferences, and ground-station coordinates are stored only in browser `localStorage` (not synced across devices). Imported TLEs last only for the current page session. Device location is requested only on explicit user action and is never uploaded.
- This application is for education and visualization. It is **not** for navigation, collision avoidance, or emergency response and is independent of NASA, NOAA, and CelesTrak.

## Credits

See `CREDITS.md` for bundled imagery, coastline geometry, fonts, and open-source libraries.
