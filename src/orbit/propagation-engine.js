import * as satellite from "satellite.js";

const STRIDE = 10;

export class PropagationEngine {
  constructor() {
    this.catalog = [];
    this.worker = null;
    this.inFlight = false;
    this.seq = 0;
    this.lastSeqApplied = -1;
    this.timeMs = null;
    this.buffer = null;
    this.positions = new Float32Array(0);
    this.pendingTime = null;
    this.onBatch = null;
  }

  init(catalog) {
    this.catalog = catalog;
    this.positions = new Float32Array(catalog.length);
    this.timeMs = null;
    this.lastSeqApplied = -1;
    this.inFlight = false;
    this.pendingTime = null;

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }

    try {
      this.worker = new Worker(new URL("../workers/propagator.worker.js", import.meta.url), { type: "module" });
      this.worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.type === "positions" && msg.seq >= this.lastSeqApplied) {
          this.inFlight = false;
          this.lastSeqApplied = msg.seq;
          this.timeMs = msg.timeMs;
          this.buffer = new Float32Array(msg.buffer);
          for (let i = 0; i < this.catalog.length; i += 1) {
            const base = i * STRIDE;
            this.positions[i] = this.buffer[base + 9] === 0 ? this.buffer[base + 8] : NaN;
          }
          this.onBatch?.(this.timeMs);
          if (this.pendingTime != null) {
            const next = this.pendingTime;
            this.pendingTime = null;
            this.propagate(next);
          }
        }
      };
      this.worker.onerror = () => {
        this.worker?.terminate();
        this.worker = null;
        this.inFlight = false;
      };
      this.worker.postMessage({
        type: "init",
        records: catalog.map((item) => ({ id: item.catalogId, l1: item.l1, l2: item.l2 })),
      });
    } catch {
      this.worker = null;
    }
  }

  propagate(timeMs) {
    if (!this.worker) return this.#propagateMainThread(timeMs);
    if (this.inFlight) {
      this.pendingTime = timeMs;
      return;
    }
    this.inFlight = true;
    const seq = ++this.seq;
    this.worker.postMessage({ type: "propagate", timeMs, seq });
  }

  #propagateMainThread(timeMs) {
    if (this.inFlight) return;
    this.inFlight = true;
    const date = new Date(timeMs);
    const gmst = satellite.gstime(date);
    const out = new Float32Array(this.catalog.length * STRIDE);
    for (let i = 0; i < this.catalog.length; i += 1) {
      const base = i * STRIDE;
      try {
        const pv = satellite.propagate(this.catalog[i].satrec, date);
        if (!pv?.position || typeof pv.position === "boolean") { out[base + 9] = 1; continue; }
        const gd = satellite.eciToGeodetic(pv.position, gmst);
        out[base] = pv.position.x;
        out[base + 1] = pv.position.y;
        out[base + 2] = pv.position.z;
        out[base + 3] = pv.velocity.x;
        out[base + 4] = pv.velocity.y;
        out[base + 5] = pv.velocity.z;
        out[base + 6] = satellite.degreesLat(gd.latitude);
        out[base + 7] = satellite.degreesLong(gd.longitude);
        out[base + 8] = gd.height;
      } catch {
        out[base + 9] = 1;
      }
    }
    this.buffer = out;
    this.timeMs = timeMs;
    for (let i = 0; i < this.catalog.length; i += 1) {
      this.positions[i] = out[i * STRIDE + 9] === 0 ? out[i * STRIDE + 8] : NaN;
    }
    this.inFlight = false;
    this.onBatch?.(this.timeMs);
  }

  getScenePosition(index, simTimeMs, out = [0, 0, 0]) {
    if (!this.buffer || index < 0 || index >= this.catalog.length) return null;
    const base = index * STRIDE;
    if (this.buffer[base + 9] !== 0) return null;
    const dtSec = Math.max(-1800, Math.min(1800, (simTimeMs - this.timeMs) / 1000));
    const x = this.buffer[base] + this.buffer[base + 3] * dtSec;
    const y = this.buffer[base + 1] + this.buffer[base + 4] * dtSec;
    const z = this.buffer[base + 2] + this.buffer[base + 5] * dtSec;
    out[0] = x / 6378.135;
    out[1] = z / 6378.135;
    out[2] = -y / 6378.135;
    return out;
  }

  getTelemetry(index, simTimeMs) {
    if (!this.buffer || index < 0) return null;
    const base = index * STRIDE;
    if (this.buffer[base + 9] !== 0) return null;
    const x = this.buffer[base] + this.buffer[base + 3] * ((simTimeMs - this.timeMs) / 1000);
    const y = this.buffer[base + 1] + this.buffer[base + 4] * ((simTimeMs - this.timeMs) / 1000);
    const z = this.buffer[base + 2] + this.buffer[base + 5] * ((simTimeMs - this.timeMs) / 1000);
    const radiusKm = Math.hypot(x, y, z);
    const speedKmS = Math.hypot(this.buffer[base + 3], this.buffer[base + 4], this.buffer[base + 5]);
    return {
      x, y, z, radiusKm,
      altitudeKm: this.buffer[base + 8] + (radiusKm - Math.hypot(this.buffer[base], this.buffer[base + 1], this.buffer[base + 2])),
      velocityKmS: speedKmS,
      latDeg: this.buffer[base + 6],
      lonDeg: this.buffer[base + 7],
    };
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}
