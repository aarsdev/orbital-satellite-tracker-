import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  categoryFor,
  classifyTimestamp,
  earthRadiusScale,
  formatAge,
  newestTleEpoch,
  normalizeFlares,
  normalizeKp,
  normalizeSolarWind,
  orbitMetrics,
  parseTLE,
  predictPasses,
} from "../src/core.js";

const now = Date.parse("2026-12-20T20:30:00Z");

test("TLE parser keeps valid pairs and reports malformed records", () => {
  const valid1 = "1 25544U 98067A   26354.41562872  .00003729  00000+0  73459-4 0  9997";
  const valid2 = "2 25544  51.6318  98.3758 0006892 148.4938 211.6465 15.49931469600628";
  const invalid1 = "1 12345U 99001A   26354.41562872  .00000000  00000+0  00000+0 0  9991";
  const invalid2 = "2 12345  12.0000  10.0000 0000000  10.0000  10.0000  1.00000000000000";
  const library = {
    twoline2satrec: (line1) => ({ error: line1.includes("12345") ? 2 : 0 }),
  };

  const parsed = parseTLE(`ISS (ZARYA)\n${valid1}\n${valid2}\nBROKEN\n${invalid1}\n${invalid2}`, library);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].name, "ISS (ZARYA)");
  assert.equal(parsed.records[0].catalogId, "25544");
  assert.equal(parsed.invalid, 1);
});

test("TLE parser rejects mismatched catalog IDs and invalid checksums before propagation", () => {
  const line1 = "1 25544U 98067A   26354.41562872  .00003729  00000+0  73459-4 0  9997";
  const line2 = "2 25544  51.6318  98.3758 0006892 148.4938 211.6465 15.49931469600628";
  const badChecksum = `${line1.slice(0, 68)}${line1[68] === "9" ? "0" : "9"}`;
  const mismatched = `${line1}\n${line2.replace("25544", "12345")}`;
  const invalidChecksum = `${badChecksum}\n${line2}`;
  const library = { twoline2satrec: () => ({ error: 0 }) };
  assert.equal(parseTLE(mismatched, library).invalid, 1);
  assert.equal(parseTLE(invalidChecksum, library).invalid, 1);
});

test("NOAA solar-wind object snapshots normalize to the newest active sample", async () => {
  const payload = JSON.parse(await readFile(new URL("../data/solar-wind.json", import.meta.url), "utf8"));
  const normalized = normalizeSolarWind(payload);
  assert.ok(normalized.latest, "a valid sample should be present");
  assert.ok(Number.isFinite(normalized.latest.speed));
  assert.ok(Number.isFinite(normalized.latest.density));
  assert.equal(Date.parse(normalized.latest.time), Math.max(...normalized.samples.map((sample) => Date.parse(sample.time))));
  const utc = normalizeSolarWind([{ time_tag: "2026-12-20T18:00:00", speed: 400, density: 5 }]);
  assert.equal(utc.latest.time, "2026-12-20T18:00:00Z");
  assert.ok(normalized.samples.length > 1);
});

test("NOAA Kp object and table formats are both supported", async () => {
  const payload = JSON.parse(await readFile(new URL("../data/planetary-k-index.json", import.meta.url), "utf8"));
  const normalized = normalizeKp(payload);
  assert.ok(normalized.length > 0);
  assert.ok(normalized.every((sample) => sample.value >= 0 && sample.value <= 9));

  const table = normalizeKp([
    ["time_tag", "Kp", "a_running"],
    ["2026-12-20T12:00:00", "2.00", "7"],
    ["2026-12-20T15:00:00", "3.00", "9"],
  ]);
  assert.deepEqual(table.map((row) => row.value), [2, 3]);
  assert.deepEqual(normalizeKp([
    { time_tag: "2026-12-20T18:00:00Z", Kp: true },
    { time_tag: "2026-12-20T21:00:00Z", Kp: 10 },
  ]), []);
});

test("NOAA flare data uses the measured peak class instead of a missing current_class", async () => {
  const payload = JSON.parse(await readFile(new URL("../data/xray-flares.json", import.meta.url), "utf8"));
  const normalized = normalizeFlares(payload);
  assert.equal(normalized.valid, true);
  assert.ok(normalized.latest);
  assert.match(normalized.latest.className, /^[ABCMX]/);
  assert.ok(Number.isFinite(Date.parse(normalized.latest.time)));
  assert.deepEqual(normalizeFlares([]), { valid: true, events: [], latest: null });
  assert.equal(normalizeFlares([null]).valid, false);
  assert.equal(normalizeFlares([{ max_class: "C2.0" }]).valid, false);
  assert.equal(normalizeFlares([{ max_time: "2026-12-20T18:00:00Z", current_class: "B2.0", max_class: "C2.0" }]).latest.className, "C2.0");
});

test("freshness is explicit for current, delayed, stale, and future observations", () => {
  assert.equal(classifyTimestamp(now - 5 * 60_000, now).state, "current");
  assert.equal(classifyTimestamp(now - 5 * 60 * 60_000, now).state, "delayed");
  assert.equal(classifyTimestamp(now - 3 * 86_400_000, now).state, "stale");
  assert.equal(classifyTimestamp(now + 2 * 60 * 60_000, now).state, "future");
  assert.equal(formatAge(now - 3 * 60 * 60_000, now), "3 h ago");
});

test("orbit metrics use mean motion and eccentricity without inventing missing values", () => {
  const metrics = orbitMetrics({ no_kozai: 2 * Math.PI / 90, ecco: 0.001, inclo: 0.9 });
  assert.equal(metrics.periodMinutes, 90);
  assert.ok(metrics.semiMajorAxisKm > 6_000);
  assert.ok(metrics.apogeeKm > metrics.perigeeKm);
  assert.equal(orbitMetrics({ no_kozai: 0, ecco: 0.1 }).periodMinutes, undefined);
  assert.equal(earthRadiusScale(0), 1);
  assert.ok(earthRadiusScale(35_786) > 6);
});

test("pass prediction refines rise, set, and peak times and returns no fabricated pass", () => {
  const origin = now;
  const periodSeconds = 3600;
  const elevationAt = (date) => 36 * Math.sin(2 * Math.PI * ((date.getTime() - origin) / (periodSeconds * 1000)) - Math.PI / 2);
  const passes = predictPasses(elevationAt, origin, {
    horizonHours: 2,
    stepSeconds: 60,
    minElevationDeg: 10,
    maxPasses: 6,
  });
  assert.equal(passes.length, 2);
  assert.ok(passes.every((pass) => pass.los > pass.aos));
  assert.ok(Math.abs(passes[0].maxElevationDeg - 36) < 0.1);
  assert.ok(Math.abs(passes[0].peakTime - (origin + 30 * 60_000)) < 2_000);
  assert.deepEqual(predictPasses(() => -15, origin, { horizonHours: 4 }), []);
});

test("TLE epoch extraction and catalog categories use the records, not labels guessed from data", () => {
  const records = [{ l1: "1 25544U 98067A   26354.41562872  .00003729  00000+0  73459-4 0  9997" }];
  assert.equal(new Date(newestTleEpoch(records)).toISOString().slice(0, 10), "2026-12-20");
  assert.equal(categoryFor("ISS (ZARYA)", "stations"), "station");
  assert.equal(categoryFor("STARLINK-1007", "starlink"), "starlink");
  assert.equal(categoryFor("NOAA 20", "weather"), "weather");
  assert.equal(categoryFor("OBJECT 123", "science"), "other");
});
