import test from "node:test";
import assert from "node:assert/strict";
import * as satellite from "satellite.js";
import {
  coverageFootprint,
  filterCatalog,
  kpToStormScale,
  regimeForAltitude,
  sampleOrbit,
  skyplotPoint,
  splitByAntimeridian,
  toCsv,
} from "../src/orbit/analytics.js";

const l1 = "1 25544U 98067A   26356.73675628  .00005924  00000+0  11184-3 0  9993";
const l2 = "2 25544  51.6327  86.8760 0006763 156.4419 203.6881 15.49958811600985";

test("orbital regimes classify low, medium, geostationary, and high orbits", () => {
  assert.equal(regimeForAltitude(420), "LEO");
  assert.equal(regimeForAltitude(20200), "MEO");
  assert.equal(regimeForAltitude(35786), "GEO");
  assert.equal(regimeForAltitude(60000), "HEO");
});

test("coverage footprint grows with altitude and shrinks with stricter elevation mask", () => {
  const low = coverageFootprint(420, 0);
  const high = coverageFootprint(35786, 0);
  const masked = coverageFootprint(420, 10);
  assert.ok(high.groundRadiusKm > low.groundRadiusKm * 3);
  assert.ok(masked.diameterKm < low.diameterKm);
  assert.equal(coverageFootprint(0, 0).diameterKm, 0);
});

test("skyplot polar projection places cardinal azimuths correctly", () => {
  assert.deepEqual(skyplotPoint(0, 0, 100, 100, 80), { x: 100, y: 20 });
  assert.deepEqual(skyplotPoint(90, 0, 100, 100, 80), { x: 180, y: 100 });
  assert.deepEqual(skyplotPoint(180, 90, 100, 100, 80), { x: 100, y: 100 });
});

test("antimeridian crossing splits 2D ground tracks cleanly without horizontal streaks", () => {
  const segments = splitByAntimeridian([
    { lonDeg: 170, latDeg: 0 }, { lonDeg: 179, latDeg: 1 }, { lonDeg: -179, latDeg: 2 }, { lonDeg: -170, latDeg: 3 },
  ]);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].length, 2);
  assert.equal(segments[1].length, 2);
  const smooth = splitByAntimeridian([{ lonDeg: -5, latDeg: 0 }, { lonDeg: -2, latDeg: 1 }, { lonDeg: 1, latDeg: 2 }]);
  assert.equal(smooth.length, 1);
});

test("sampleOrbit produces consistent real SGP4 positions and surface ground track", () => {
  const satrec = satellite.twoline2satrec(l1, l2);
  const { orbit, ground } = sampleOrbit(satellite, satrec, Date.UTC(2026, 11, 23, 12, 0, 0), 92.9, 1, 40);
  assert.ok(orbit.length >= 40);
  assert.equal(orbit.length, ground.length);
  assert.ok(Math.hypot(...orbit[0]) > 1.04);
  assert.ok(Math.abs(Math.hypot(...ground[0].local) - 1.0045) < 1e-6);
});

test("catalog filter searches hidden groups, honors favorites, and exports valid CSV", () => {
  const catalog = [
    { name: "ISS (ZARYA)", catalogId: "25544", category: "station", satrec: { inclo: 0.9 } },
    { name: "STARLINK-1007", catalogId: "44713", category: "starlink", satrec: { inclo: 0.93 } },
  ];
  const hiddenSearch = filterCatalog(catalog, { query: "starlink", activeCategories: ["station"] });
  assert.equal(hiddenSearch.length, 1);
  const favs = filterCatalog(catalog, { mode: "favorites", favoriteIds: new Set(["25544"]), activeCategories: [] });
  assert.deepEqual(favs.map((item) => item.catalogId), ["25544"]);
  const csv = toCsv([{ name: 'SAT, "A"', alt: 420.5 }], [{ key: "name", label: "Name" }, { key: "alt", label: "Altitude" }]);
  assert.equal(csv.split("\r\n")[1], '"SAT, ""A""",420.5');
});

test("Kp maps to NOAA geomagnetic storm G-scale", () => {
  assert.equal(kpToStormScale(2.67).code, "G0");
  assert.equal(kpToStormScale(5.33).code, "G1");
  assert.equal(kpToStormScale(9).code, "G5");
});

test("favorites scope ignores category chips and famous-spacecraft aliases match", () => {
  const catalog = [
    { name: "ISS (ZARYA)", catalogId: "25544", category: "station", satrec: { inclo: 0.9 } },
    { name: "HST", catalogId: "20580", category: "science", satrec: { inclo: 0.49 } },
    { name: "STARLINK-1007", catalogId: "44713", category: "starlink", satrec: { inclo: 0.93 } },
  ];
  const saved = filterCatalog(catalog, { mode: "favorites", favoriteIds: new Set(["20580"]), activeCategories: ["station"] });
  assert.deepEqual(saved.map((i) => i.catalogId), ["20580"]);
  const hubble = filterCatalog(catalog, { query: "hubble", activeCategories: ["station"] });
  assert.deepEqual(hubble.map((i) => i.catalogId), ["20580"]);
});
