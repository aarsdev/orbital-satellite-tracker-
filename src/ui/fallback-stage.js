// Functional 2D equirectangular satellite stage used only when WebGL is unavailable.
// Uses real SGP4 positions, large color-coded markers, ground track, and click-to-select.
import * as satellite from "satellite.js";
import { CATEGORIES } from "../orbit/constants.js";
import { GroundTrackMap } from "./ground-map.js";
import { sampleOrbit } from "../orbit/analytics.js";

export class FallbackStage {
  constructor(app, stageEl) {
    this.app = app;
    this.stageEl = stageEl;
    this.canvas = document.createElement("canvas");
    this.canvas.id = "stage2dFallback";
    this.canvas.width = 1200;
    this.canvas.height = 620;
    this.canvas.style.cssText = "position:absolute;left:0;top:50%;transform:translateY(-50%);width:100%;height:auto;aspect-ratio:1200/620;cursor:crosshair;";
    stageEl.insertBefore(this.canvas, stageEl.firstChild);
    this.renderer = new GroundTrackMap(this.canvas);
    this.clickCache = [];
    this.lastDraw = 0;
    this.canvas.addEventListener("click", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width * 1200;
      const py = (e.clientY - rect.top) / rect.height * 620;
      let best = null, bestD = 18;
      for (const p of this.clickCache) {
        const d = Math.hypot(p.x - px, p.y - py);
        if (d < bestD) { bestD = d; best = p; }
      }
      if (best) this.app.selectSatellite(best.item, { focusCamera: false });
    });
    this.timer = setInterval(() => this.draw(), 120);
    this.draw();
  }

  draw() {
    const now = performance.now();
    if (now - this.lastDraw < 110) return;
    this.lastDraw = now;
    const app = this.app;
    if (!app.catalog.length) return;
    const date = new Date(app.simClock.getTimeMs());
    const gmst = satellite.gstime(date);
    const points = [];
    this.clickCache = [];
    const activeCats = app.activeCategories;

    for (const item of app.catalog) {
      if (!activeCats.has(item.category) && item.catalogId !== app.selected?.catalogId) continue;
      const pv = satellite.propagate(item.satrec, date);
      if (!pv?.position || typeof pv.position === "boolean") continue;
      const gd = satellite.eciToGeodetic(pv.position, gmst);
      const lat = satellite.degreesLat(gd.latitude), lon = satellite.degreesLong(gd.longitude);
      points.push({ item, lat, lon });
    }

    // Draw background map with selected satellite's ground track.
    let ground = [];
    if (app.selected) {
      ground = sampleOrbit(satellite, app.selected.satrec, date.getTime(), app.selected.metrics?.periodMinutes || 96, 1, 90).ground;
    }
    const ctx = this.canvas.getContext("2d");
    this.renderer.render({ ground, currentPos: null, observer: app.observer, simDate: date, spanLabel: "2D fallback (WebGL off)" });

    // Project logical 1200x620 coordinates onto actual canvas size.
    const w = this.canvas.width, h = this.canvas.height;
    const sx = w / 1200, sy = h / 620;
    for (const p of points) {
      const x = ((p.lon + 180) / 360) * w;
      const y = ((90 - p.lat) / 180) * h;
      const cat = CATEGORIES[p.item.category] || CATEGORIES.other;
      const selected = app.selected?.catalogId === p.item.catalogId;
      const r = (selected ? 7.5 : p.item.category === "station" ? 6 : 4.4) * sx * 1.3;
      ctx.beginPath(); ctx.arc(x, y, r + 2 * sx, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(5, 9, 16, 0.8)"; ctx.fill();
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = cat.color; ctx.fill();
      if (selected) {
        ctx.strokeStyle = "#f0b84b"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, r + 7 * sx, 0, Math.PI * 2); ctx.stroke();
      }
      this.clickCache.push({ x: x / sx, y: y / sy, item: p.item });
    }
  }
}
