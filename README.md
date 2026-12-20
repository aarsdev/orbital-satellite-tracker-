# ORBITAL Intelligence

A static, browser-based space-monitoring and orbital-analysis platform. The interface separates **Explore**, **Monitor**, and **Analyze** workflows and uses public element sets, scheduled provider snapshots, and gridded model output.

**Published site:** <https://aarsdev.github.io/orbital-satellite-tracker-/>

## Run locally

Serve the repository root over HTTP (ES modules and local data files do not work reliably from `file://`):

```sh
python3 -m http.server 4173 --bind 0.0.0.0
```

Open `http://localhost:4173`. Earth basemaps are bundled locally from the three-globe example assets. Three.js and `satellite.js` are loaded from pinned jsDelivr module URLs; weather, air-quality, marine, NASA EONET, and USGS requests are made by the browser. Those features therefore need a working network connection and provider CORS access. The catalog and bundled snapshots remain available when individual provider requests fail, subject to the browser's local cache.

## Workflows

- **Explore:** inspect the bundled CelesTrak TLE catalog on a 3D Earth, search and filter objects, inspect derived orbital elements, save browser-local favorites, compare up to three objects, and import a standard TLE file for the current page session.
- **Monitor:** review the NOAA space-weather snapshots, Open-Meteo weather and CAMS air-quality model estimates, marine point estimates, NASA EONET open events, USGS earthquakes, provider status, and world clocks.
- **Analyze:** estimate geometric passes above a 10-degree elevation threshold for an approximate city center or explicitly permitted browser location; plot a sampled ground track and altitude profile from the selected elements; and replay propagation on a timeline.

Favorites and Monitor section order are stored in browser local storage when available. Imported TLEs and device coordinates are not uploaded or persisted by this application. Device location is requested only when the user chooses **Use device location**; pass calculations run in the page.

## Data interpretation and limits

- TLEs are element sets, not direct observations. Positions are SGP4 estimates; their accuracy degrades with element age. The app reports element epochs and flags future epochs.
- The repository's NOAA files are scheduled snapshots, not a live alert feed. Observation times, snapshot metadata, browser-cache state, delays, and unavailable feeds are shown separately where the provider reports enough information. An empty event result is kept distinct from a failed request.
- Weather, CAMS air quality, and marine values are numerical-model estimates at the selected city or reference point, not local sensor measurements or regional averages.
- Replay reconstructs motion from the currently selected TLE; it is **not** an archived historical track. Pass estimates omit terrain, buildings, refraction, and local obstructions and are not a guarantee of visibility.
- The application is for education and visualization, not navigation, collision avoidance, emergency response, or official forecasting. It is independent of NASA, NOAA, CelesTrak, Open-Meteo, and USGS.

## Data refresh workflow

`.github/workflows/update-space-data.yml` downloads the six CelesTrak groups and NOAA snapshots on a 30-minute schedule or manual dispatch. It validates TLE checksums/catalog pairing and NOAA record shapes, bounds the solar-wind history, writes snapshot metadata, and commits changed data using the GitHub Actions token. The workflow itself was not run as part of local development.

## Development checks

```sh
npm run check
npm test
```

The test command runs the Node.js unit/contract tests and Python snapshot-validation tests. No build step or project npm dependencies are required.

## Attribution

Created by Aarush Balamurugan. Public-data sources are linked in the application's footer.

Earth texture assets are from [three-globe example imagery](https://github.com/vasturiano/three-globe/tree/master/example/img).
