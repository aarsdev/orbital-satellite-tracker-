import test from "node:test";
import assert from "node:assert/strict";
import { fluxToXrayClass } from "../src/data/environment-service.js";
import { computePasses } from "../src/orbit/pass-service.js";

const l1 = "1 25544U 98067A   26356.73675628  .00005924  00000+0  11184-3 0  9993";
const l2 = "2 25544  51.6327  86.8760 0006763 156.4419 203.6881 15.49958811600985";

test("GOES X-ray flux maps to A/B/C/M/X flare classes", () => {
  assert.equal(fluxToXrayClass(3.6e-7).label, "B3.6");
  assert.equal(fluxToXrayClass(2.4e-6).label, "C2.4");
  assert.equal(fluxToXrayClass(1.2e-4).letter, "X");
});

test("ISS pass computation produces real rise, set, and skyplot samples", async () => {
  const { twoline2satrec } = await import("satellite.js");
  const satrec = twoline2satrec(l1, l2);
  const passes = computePasses(satrec, Date.UTC(2026, 11, 23, 13, 0, 0), { lat: 40.71, lon: -74.01 }, { horizonHours: 24, minElevationDeg: 10, maxPasses: 4 });
  assert.ok(passes.length > 0);
  const first = passes[0];
  assert.ok(first.los > first.aos);
  assert.ok(first.maxElevationDeg >= 10);
  assert.ok(first.samples.length >= 2);
  assert.ok(first.durationMs > 0);
});
