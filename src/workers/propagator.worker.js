import * as satellite from "https://cdn.jsdelivr.net/npm/satellite.js@6.0.2/+esm";

const STRIDE = 10;
let records = [];
let satrecs = [];

self.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === "init") {
    records = msg.records || [];
    satrecs = records.map((record) => satellite.twoline2satrec(record.l1, record.l2));
    self.postMessage({ type: "ready", count: satrecs.length });
    return;
  }

  if (msg.type === "propagate") {
    const date = new Date(msg.timeMs);
    const gmst = satellite.gstime(date);
    const out = new Float32Array(satrecs.length * STRIDE);

    for (let i = 0; i < satrecs.length; i += 1) {
      const base = i * STRIDE;
      const rec = satrecs[i];
      try {
        const pv = satellite.propagate(rec, date);
        if (!pv?.position || typeof pv.position === "boolean" || !pv?.velocity) {
          out[base + 9] = 1;
          continue;
        }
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
        out[base + 9] = 0;
      } catch {
        out[base + 9] = 1;
      }
    }

    self.postMessage({ type: "positions", timeMs: msg.timeMs, seq: msg.seq, stride: STRIDE, buffer: out.buffer }, [out.buffer]);
  }
};
