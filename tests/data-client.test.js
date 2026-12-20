import test from "node:test";
import assert from "node:assert/strict";
import { DataClient, isJsonArray, isJsonObject } from "../src/data-client.js";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
}

const response = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

test("data client fetches, validates, and caches a provider response", async () => {
  const storage = new MemoryStorage();
  let calls = 0;
  const client = new DataClient({
    storage,
    now: () => 1_000,
    fetchFn: async () => { calls += 1; return response({ current: { temperature: 12 } }); },
  });
  const validator = (value) => Number.isFinite(value?.current?.temperature);

  const first = await client.load({ key: "wx", url: "https://provider.invalid", ttlMs: 300, validate: validator });
  assert.equal(first.source, "network");
  assert.equal(first.data.current.temperature, 12);
  assert.equal(calls, 1);

  const second = await client.load({ key: "wx", url: "https://provider.invalid", ttlMs: 300, validate: validator });
  assert.equal(second.source, "fresh-cache");
  assert.equal(calls, 1);
});

test("data client serves a clearly marked last-good cache after a provider error", async () => {
  const storage = new MemoryStorage();
  let now = 5_000;
  let fail = false;
  const client = new DataClient({
    storage,
    now: () => now,
    fetchFn: async () => fail ? response({}, 503) : response([{ id: 1 }]),
  });
  const options = { key: "events", url: "https://provider.invalid", ttlMs: 100, validate: isJsonArray };

  await client.load(options);
  now += 10_000;
  fail = true;
  const fallback = await client.load({ ...options, force: true });
  assert.equal(fallback.source, "stale-cache");
  assert.deepEqual(fallback.data, [{ id: 1 }]);
  assert.match(fallback.error, /HTTP 503/);
  assert.equal(fallback.savedAt, 5_000);
});

test("invalid or empty provider payloads fail validation instead of looking like zero observations", async () => {
  const client = new DataClient({
    storage: new MemoryStorage(),
    fetchFn: async () => response({ events: "not-an-array" }),
  });
  await assert.rejects(
    client.load({ key: "events", url: "https://provider.invalid", validate: (data) => Array.isArray(data.events) }),
    /invalid or incomplete response/,
  );
});

test("data client times out and does not persist the failed response", async () => {
  const storage = new MemoryStorage();
  const client = new DataClient({
    storage,
    timeoutMs: 15,
    fetchFn: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  });
  await assert.rejects(
    client.load({ key: "slow", url: "https://provider.invalid", validate: isJsonObject }),
    /timed out after 1 second/,
  );
  assert.equal(storage.getItem("orbital:data:slow"), null);
});

test("JSON shape validators reject null, arrays-as-objects, and primitives", () => {
  assert.equal(isJsonObject({}), true);
  assert.equal(isJsonObject([]), false);
  assert.equal(isJsonObject(null), false);
  assert.equal(isJsonArray([]), true);
  assert.equal(isJsonArray({}), false);
});
