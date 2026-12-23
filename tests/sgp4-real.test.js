import test from "node:test";
import assert from "node:assert/strict";
import * as satellite from "satellite.js";
import { orbitMetrics, sunlitFraction } from "../src/core.js";
import { sunEciVector } from "../src/orbit/analytics.js";

const l1 = "1 25544U 98067A   26356.73675628  .00005924  00000+0  11184-3 0  9993";
const l2 = "2 25544  51.6327  86.8760 0006763 156.4419 203.6881 15.49958811600985";

test("real satellite.js satrec produces complete orbital metrics", () => {
  const satrec = satellite.twoline2satrec(l1, l2);
  const metrics = orbitMetrics(satrec);
  assert.ok(metrics.inclinationDeg > 51 && metrics.inclinationDeg < 52);
  assert.ok(metrics.periodMinutes > 85 && metrics.periodMinutes < 100);
  assert.ok(metrics.apogeeKm > metrics.perigeeKm);
  assert.ok(metrics.perigeeKm > 250 && metrics.perigeeKm < 650);
  assert.ok(metrics.meanMotionRevPerDay > 14 && metrics.meanMotionRevPerDay < 16);
});

test("sun vector and sunlight fraction handle array or object rsun formats", () => {
  const date = new Date("2026-12-23T13:00:00Z");
  const sun = sunEciVector(satellite, date);
  assert.ok(sun && Number.isFinite(sun.x) && sun.length > 0);

  const satrec = satellite.twoline2satrec(l1, l2);
  const lit = sunlitFraction(satellite, satrec, date);
  assert.ok(lit !== null && lit >= 0 && lit <= 1, `expected 0..1 lit fraction, got ${lit}`);

  // Sun direction from a fixed array mock also works (v6 format).
  const v6Mock = { sunPos: () => ({ rsun: [0.5, -0.8, 0.2] }), jday: () => 2460000 };
  assert.ok(sunEciVector(v6Mock, date));
});
