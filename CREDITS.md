# Credits and third-party notices

- **Earth day, night, and topology imagery:** `assets/earth-blue-marble.jpg`, `assets/earth-night.jpg`, `assets/earth-topology.png` — NASA Earth Observatory / Blue Marble imagery distributed via the [three-globe example assets](https://github.com/vasturiano/three-globe/tree/master/example/img).
- **Land polygons for 2D maps:** derived from [Natural Earth](https://www.naturalearthdata.com/) 1:110m land vector data (public domain), simplified to 0.1° precision in `src/data/land-rings.js`.
- **Typefaces:** Barlow Condensed (OFL), IBM Plex Mono (OFL), and IBM Plex Sans (OFL) via Google Fonts, loaded via Google Fonts with local system fallbacks. Licensed under the [SIL Open Font License 1.1](https://openfontlicense.org/).
- **Orbital propagation:** [satellite.js](https://github.com/shashwatak/satellite-js) 6.0.2 (MIT license), implementing SGP4/SDP4 after Hoots, Roehrich, Vallado, and the python-sgp4 project.
- **3D rendering:** [Three.js](https://threejs.org/) (MIT license).
- **Build tooling:** [Vite](https://vite.dev/) (MIT license).
- **Public data:** [CelesTrak](https://celestrak.org/) TLE groups, [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/) solar wind, Kp, and GOES X-ray products, [NASA EONET](https://eonet.gsfc.nasa.gov/), and [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/). Cloud layer is procedural and labeled illustrative in the UI; orbital positions and ground tracks are always computed from real TLE data.
