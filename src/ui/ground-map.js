import * as satellite from "satellite.js";
import { LAND_RINGS } from "../data/land-rings.js";
import { coverageFootprint, splitByAntimeridian, sunEciVector } from "../orbit/analytics.js";

const W = 1200, H = 620;

function solarSubpoint(date) {
  const sun = sunEciVector(satellite, date);
  if (!sun) return { lat: 0, lon: 0 };
  const lat = Math.atan2(sun.z, Math.hypot(sun.x, sun.y)) * 180 / Math.PI;
  const gmst = satellite.gstime(date);
  let lon = (Math.atan2(sun.y, sun.x) - gmst) * 180 / Math.PI;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return { lat, lon };
}

export class GroundTrackMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.nightCanvas = document.createElement("canvas");
    this.nightCanvas.width = 360;
    this.nightCanvas.height = 186;
    this.nightCtx = this.nightCanvas.getContext("2d");
    this.lastNightUpdate = 0;
    this.landCanvas = this.#buildLandLayer();
  }

  #project(lonDeg, latDeg) {
    return [((lonDeg + 180) / 360) * W, ((90 - latDeg) / 180) * H];
  }

  #buildLandLayer() {
    const layer = document.createElement("canvas");
    layer.width = W;
    layer.height = H;
    const ctx = layer.getContext("2d");

    // Ocean gradient base.
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "#08111e");
    grad.addColorStop(0.5, "#0a1524");
    grad.addColorStop(1, "#08111e");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Graticule.
    ctx.strokeStyle = "rgba(120, 160, 205, 0.1)";
    ctx.lineWidth = 1;
    for (let lon = -150; lon <= 150; lon += 30) {
      const [x] = this.#project(lon, 0);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const [, y] = this.#project(0, lat);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // Equator.
    ctx.strokeStyle = "rgba(120, 160, 205, 0.22)";
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();

    // Continents (with antimeridian-safe polygon drawing).
    ctx.fillStyle = "#18293e";
    ctx.strokeStyle = "rgba(118, 166, 214, 0.42)";
    ctx.lineWidth = 1.1;
    for (const ring of LAND_RINGS) {
      ctx.beginPath();
      let started = false, prevLon = null;
      for (const [lon, lat] of ring) {
        if (prevLon !== null && Math.abs(lon - prevLon) > 180) { ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.beginPath(); started = false; }
        const [x, y] = this.#project(lon, lat);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
        prevLon = lon;
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Subtle continent labels for geographic orientation.
    ctx.font = "600 11px 'IBM Plex Mono', monospace";
    ctx.fillStyle = "rgba(160, 185, 215, 0.34)";
    ctx.textAlign = "center";
    const labels = [
      ["NORTH AMERICA", -102, 48], ["SOUTH AMERICA", -60, -14], ["EUROPE", 18, 53],
      ["AFRICA", 20, 6], ["ASIA", 95, 48], ["AUSTRALIA", 134, -25],
    ];
    for (const [text, lon, lat] of labels) {
      const [x, y] = this.#project(lon, lat);
      ctx.fillText(text, x, y);
    }
    return layer;
  }

  #drawNightOverlay(date) {
    const now = performance.now();
    if (now - this.lastNightUpdate < 700 && this._nightReady) return this.nightCanvas;
    this.lastNightUpdate = now;
    const sun = sunEciVector(satellite, date);
    if (!sun) return this.nightCanvas;
    const sunLen = sun.length;
    const sx = sun.x / sunLen, sy = sun.y / sunLen, sz = sun.z / sunLen;
    const gmst = satellite.gstime(date);
    const cosG = Math.cos(gmst), sinG = Math.sin(gmst);

    const ctx = this.nightCtx;
    const nw = this.nightCanvas.width, nh = this.nightCanvas.height;
    const img = ctx.createImageData(nw, nh);
    const data = img.data;

    for (let py = 0; py < nh; py += 1) {
      const lat = 90 - ((py + 0.5) / nh) * 180;
      const phi = lat * Math.PI / 180;
      const cosP = Math.cos(phi), sinP = Math.sin(phi);
      for (let px = 0; px < nw; px += 1) {
        const lon = ((px + 0.5) / nw) * 360 - 180;
        const lam = lon * Math.PI / 180;
        // Rotate local ECF direction by GMST into ECI for dot product with Sun ECI.
        const ex = cosP * Math.cos(lam) * cosG - cosP * Math.sin(lam) * sinG;
        const ey = cosP * Math.cos(lam) * sinG + cosP * Math.sin(lam) * cosG;
        const ez = sinP;
        const cosZenith = ex * sx + ey * sy + ez * sz;
        // Smooth twilight band between -0.12 and +0.12 around geometric horizon.
        const t = Math.max(0, Math.min(1, (-cosZenith - 0.02) / 0.16));
        const smooth = t * t * (3 - 2 * t);
        const idx = (py * nw + px) * 4;
        data[idx] = 1; data[idx + 1] = 3; data[idx + 2] = 9;
        data[idx + 3] = Math.round(smooth * 195);
      }
    }
    ctx.putImageData(img, 0, 0);
    this._nightReady = true;
    return this.nightCanvas;
  }

  #strokeGeoPath(points, splitAntimeridian = true) {
    if (!points.length) return;
    const ctx = this.ctx;
    const segs = splitAntimeridian
      ? splitByAntimeridian(points.map((p) => ({ lonDeg: p.lonDeg ?? p.lon, latDeg: p.latDeg ?? p.lat })))
      : [points];
    ctx.beginPath();
    for (const seg of segs) {
      seg.forEach((pt, i) => {
        const [x, y] = this.#project(pt.lonDeg ?? pt.lon, pt.latDeg ?? pt.lat);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
    }
    ctx.stroke();
  }

  render({ ground = [], currentPos = null, altKm = 420, observer = null, lookAngles = null, simDate = new Date(), spanLabel = "2 orbits" }) {
    const ctx = this.ctx;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.landCanvas, 0, 0);
    ctx.drawImage(this.#drawNightOverlay(simDate), 0, 0, W, H);

    // Selected pass ground track: past half dim cyan, future half amber.
    if (ground.length) {
      const midTime = simDate.getTime();
      const past = ground.filter((g) => g.timeMs <= midTime);
      const future = ground.filter((g) => g.timeMs >= midTime);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = "rgba(103, 212, 226, 0.45)";
      this.#strokeGeoPath(past);
      ctx.strokeStyle = "#f0b84b";
      this.#strokeGeoPath(future);
    }

    // Coverage footprint ring on 2D map.
    if (currentPos) {
      const { centralAngleRad } = coverageFootprint(altKm, 5);
      const ring = [];
      const phi1 = currentPos.latDeg * Math.PI / 180, lam1 = currentPos.lonDeg * Math.PI / 180;
      for (let i = 0; i <= 96; i += 1) {
        const theta = (i / 96) * Math.PI * 2;
        const phi2 = Math.asin(Math.sin(phi1) * Math.cos(centralAngleRad) + Math.cos(phi1) * Math.sin(centralAngleRad) * Math.cos(theta));
        const lam2 = lam1 + Math.atan2(Math.sin(theta) * Math.sin(centralAngleRad) * Math.cos(phi1), Math.cos(centralAngleRad) - Math.sin(phi1) * Math.sin(phi2));
        ring.push({ lonDeg: lam2 * 180 / Math.PI, latDeg: phi2 * 180 / Math.PI });
      }
      ctx.strokeStyle = "rgba(103, 212, 226, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      this.#strokeGeoPath(ring);
      ctx.setLineDash([]);

      // Current subpoint crosshair.
      const [sx, sy] = this.#project(currentPos.lonDeg, currentPos.latDeg);
      ctx.fillStyle = "#f0b84b";
      ctx.beginPath(); ctx.arc(sx, sy, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#0b111b"; ctx.lineWidth = 2; ctx.stroke();

      // Line of sight from observer to subpoint when above horizon.
      if (observer && lookAngles && lookAngles.elDeg > 0) {
        ctx.strokeStyle = "rgba(76, 201, 164, 0.75)";
        ctx.lineWidth = 1.5;
        this.#strokeGeoPath([
          { lonDeg: observer.lon, latDeg: observer.lat },
          { lonDeg: currentPos.lonDeg, latDeg: currentPos.latDeg },
        ], true);
      }

      // Label satellite.
      ctx.font = "600 12px 'IBM Plex Mono', monospace";
      ctx.fillStyle = "#edf2f9";
      ctx.fillText(currentPos.name || "SUBPOINT", Math.min(W - 150, sx + 10), Math.max(18, sy - 10));
    }

    // Observer marker.
    if (observer) {
      const [ox, oy] = this.#project(observer.lon, observer.lat);
      ctx.strokeStyle = "#ff7d5c";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(ox, oy, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ox - 11, oy); ctx.lineTo(ox + 11, oy); ctx.moveTo(ox, oy - 11); ctx.lineTo(ox, oy + 11); ctx.stroke();
      ctx.fillStyle = "#ff9b80";
      ctx.font = "500 11px 'IBM Plex Mono', monospace";
      ctx.fillText("OBSERVER", Math.min(W - 90, ox + 12), oy + 16);
    }

    // Axis degree labels.
    ctx.fillStyle = "rgba(155, 180, 214, 0.5)";
    ctx.font = "10px 'IBM Plex Mono', monospace";
    for (let lon = -150; lon <= 150; lon += 60) {
      const [x] = this.#project(lon, 0);
      ctx.fillText(`${lon > 0 ? lon + "E" : lon < 0 ? Math.abs(lon) + "W" : "0°"}`, x - 12, H - 8);
    }
    ctx.fillText(`Ground projection · ${spanLabel}`, 12, 20);
    ctx.restore();
  }
}
