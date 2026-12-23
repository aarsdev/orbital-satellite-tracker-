import test from "node:test";
import assert from "node:assert/strict";
import { SimulationClock } from "../src/orbit/simulation-clock.js";

test("simulation clock tracks live time, rate multipliers, offsets, and pause without jumps", () => {
  const clock = new SimulationClock(1_000_000);
  assert.equal(clock.getTimeMs(1_010_000), 1_010_000);
  assert.equal(clock.isLive(1_010_000), true);

  clock.setRate(60, 1_010_000);
  assert.equal(clock.getTimeMs(1_011_000), 1_070_000);

  clock.setOffsetMinutes(30, 1_020_000);
  assert.equal(clock.getTimeMs(1_020_000), 1_020_000 + 1_800_000);
  assert.equal(clock.isLive(1_020_000), false);

  clock.togglePlay(1_020_000);
  const held = clock.getTimeMs(1_050_000);
  assert.equal(held, clock.getTimeMs(1_020_000));

  clock.resetLive(1_060_000);
  assert.equal(clock.getTimeMs(1_060_000), 1_060_000);
  assert.equal(clock.playing, true);
  assert.equal(clock.rate, 1);
});
