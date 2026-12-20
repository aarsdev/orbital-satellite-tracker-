const CACHE_PREFIX = "orbital:data:";

function safeDefaultStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export class DataClient {
  constructor({
    fetchFn = (...args) => globalThis.fetch(...args),
    storage = safeDefaultStorage(),
    now = () => Date.now(),
    timeoutMs = 12_000,
    maxCacheChars = 400_000,
  } = {}) {
    this.fetchFn = fetchFn;
    this.storage = storage;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.maxCacheChars = maxCacheChars;
    this.inflight = new Map();
  }

  readCache(key, validate = () => true) {
    try {
      const stored = this.storage?.getItem(`${CACHE_PREFIX}${key}`);
      if (!stored) return null;
      const record = JSON.parse(stored);
      if (!Number.isFinite(record.savedAt) || !validate(record.data)) return null;
      return { data: record.data, savedAt: record.savedAt };
    } catch {
      return null;
    }
  }

  async load({ key, url, ttlMs = 0, force = false, validate = () => true, headers } = {}) {
    if (!key || !url) throw new TypeError("A cache key and provider URL are required.");
    const cached = this.readCache(key, validate);
    const ageMs = cached ? Math.max(0, this.now() - cached.savedAt) : null;

    if (!force && cached && ageMs < ttlMs) {
      return {
        data: cached.data,
        source: "fresh-cache",
        savedAt: cached.savedAt,
        ageMs,
      };
    }

    if (this.inflight.has(key)) return this.inflight.get(key);
    const request = this.#request({ key, url, cached, validate, headers });
    this.inflight.set(key, request);
    try {
      return await request;
    } finally {
      if (this.inflight.get(key) === request) this.inflight.delete(key);
    }
  }

  async #request({ key, url, cached, validate, headers }) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchFn(url, { signal: controller.signal, headers });
      if (!response?.ok) throw new Error(`HTTP ${response?.status ?? "request failed"}`);
      const data = await response.json();
      if (!validate(data)) throw new Error("Provider returned an invalid or incomplete response.");

      const savedAt = this.now();
      this.#writeCache(key, data, savedAt);
      return { data, source: "network", savedAt, ageMs: 0 };
    } catch (error) {
      const timeoutSeconds = Math.max(1, Math.ceil(this.timeoutMs / 1000));
      const reason = timedOut
        ? `Request timed out after ${timeoutSeconds} second${timeoutSeconds === 1 ? "" : "s"}.`
        : error?.message || "Network request failed.";
      if (cached) {
        return {
          data: cached.data,
          source: "stale-cache",
          savedAt: cached.savedAt,
          ageMs: Math.max(0, this.now() - cached.savedAt),
          error: reason,
        };
      }
      throw new Error(reason, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  #writeCache(key, data, savedAt) {
    try {
      const serialized = JSON.stringify({ savedAt, data });
      if (serialized.length <= this.maxCacheChars) {
        this.storage?.setItem(`${CACHE_PREFIX}${key}`, serialized);
      }
    } catch {
      // Storage may be unavailable, disabled, or full; the live response still succeeds.
    }
  }
}

export function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isJsonArray(value) {
  return Array.isArray(value);
}
