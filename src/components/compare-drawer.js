import { CATEGORIES } from "../orbit/constants.js";
import { coverageFootprint, formatPeriodShort, regimeForAltitude } from "../orbit/analytics.js";
import { $, downloadFile, esc } from "../ui/dom.js";

export class CompareDrawer {
  constructor({ onSelectSatellite }) {
    this.items = [];
    this.onSelectSatellite = onSelectSatellite;
    this.drawer = $("compareDrawer");
    $("closeCompareButton").addEventListener("click", () => this.close());
    $("exportCompareButton").addEventListener("click", () => this.exportCsv());
    this.drawer.addEventListener("click", (event) => {
      const removeBtn = event.target.closest("[data-remove-compare]");
      if (removeBtn) { this.remove(removeBtn.dataset.removeCompare); return; }
      const inspectBtn = event.target.closest("[data-inspect-compare]");
      if (inspectBtn) {
        const item = this.items.find((entry) => String(entry.catalogId) === inspectBtn.dataset.inspectCompare);
        if (item) { this.onSelectSatellite(item); this.close(); }
      }
    });
  }

  has(id) { return this.items.some((item) => String(item.catalogId) === String(id)); }

  toggle(item) {
    if (this.has(item.catalogId)) {
      this.remove(item.catalogId);
      return false;
    }
    if (this.items.length >= 4) {
      $("compareCount").textContent = "4";
      return "full";
    }
    this.items.push(item);
    this.open();
    return true;
  }

  add(item) {
    if (this.has(item.catalogId)) { this.open(); return true; }
    if (this.items.length >= 4) return false;
    this.items.push(item);
    this.open();
    return true;
  }

  remove(id) {
    this.items = this.items.filter((item) => String(item.catalogId) !== String(id));
    if (this.items.length) this.render(this.liveProvider);
    else this.close();
  }

  clear() {
    this.items = [];
    this.close();
  }

  open() {
    this.drawer.hidden = false;
    this.render(this.liveProvider);
  }

  close() {
    this.drawer.hidden = true;
    $("compareCount").textContent = String(this.items.length);
  }

  updateLive() {
    $("compareCount").textContent = String(this.items.length);
    if (!this.drawer.hidden && this.items.length) this.render(this.liveProvider, true);
  }

  render(provider = this.liveProvider || (() => null), preserveScroll = false) {
    this.liveProvider = provider || this.liveProvider || (() => null);
    const scrollEl = this.drawer.querySelector(".compare-body");
    const top = preserveScroll ? scrollEl.scrollTop : 0;
    const cols = `minmax(135px, 1.1fr) repeat(${Math.max(1, this.items.length)}, minmax(150px, 1fr))`;
    const metricRow = (label, fn) => [
      `<div class="compare-cell compare-cell--label">${esc(label)}</div>`,
      ...this.items.map((item) => `<div class="compare-cell">${fn(item)}</div>`),
    ].join("");

    const head = [
      `<div class="compare-cell compare-cell--label">OBJECT</div>`,
      ...this.items.map((item) => `<div class="compare-cell compare-cell--head">
        <button type="button" class="text-btn" data-inspect-compare="${esc(item.catalogId)}" style="font-weight:600;text-align:left">${esc(item.name)}</button>
        <div style="margin-top:4px;display:flex;justify-content:space-between;align-items:center"><span class="mono-sub">${esc(item.catalogId)}</span><button type="button" class="text-btn" data-remove-compare="${esc(item.catalogId)}" aria-label="Remove ${esc(item.name)} from comparison" style="color:#ef6b6b">Remove</button></div>
      </div>`),
    ].join("");

    const liveRows = this.items.map((item) => ({ item, live: this.liveProvider?.(item) || null }));
    const fmt = (v, digits = 1, suffix = "") => v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toFixed(digits)}${suffix}`;

    this.drawer.querySelector("#compareBody").innerHTML = `<div class="compare-grid" style="grid-template-columns:${cols}">
      ${head}
      ${metricRow("Category", (i) => `<span class="cat-dot" style="background:${(CATEGORIES[i.category] || CATEGORIES.other).color};margin-right:6px"></span>${esc(CATEGORIES[i.category]?.short || "Other")}`)}
      ${metricRow("Orbit regime", (i) => {
        const lv = liveRows.find((r) => r.item === i)?.live;
        return esc(regimeForAltitude(lv?.altitudeKm ?? i.metrics?.apogeeKm ?? 0));
      })}
      ${metricRow("Altitude (live)", (i) => { const lv = liveRows.find((r) => r.item === i)?.live; return `<strong style="color:#edf2f9">${fmt(lv?.altitudeKm, 1, " km")}</strong>`; })}
      ${metricRow("Velocity (live)", (i) => { const lv = liveRows.find((r) => r.item === i)?.live; return fmt(lv?.velocityKmS, 2, " km/s"); })}
      ${metricRow("Inclination", (i) => fmt(i.metrics?.inclinationDeg, 2, "°"))}
      ${metricRow("Orbital period", (i) => formatPeriodShort(i.metrics?.periodMinutes))}
      ${metricRow("Apogee / Perigee", (i) => `${fmt(i.metrics?.apogeeKm, 0, "")} / ${fmt(i.metrics?.perigeeKm, 0, " km")}`)}
      ${metricRow("Eccentricity", (i) => fmt(i.metrics?.eccentricity, 5))}
      ${metricRow("Mean motion", (i) => fmt(i.metrics?.meanMotionRevPerDay, 3, " rev/day"))}
      ${metricRow("Coverage diameter", (i) => { const lv = liveRows.find((r) => r.item === i)?.live; return lv ? `${Math.round(coverageFootprint(lv.altitudeKm, 5).diameterKm).toLocaleString()} km` : "—"; })}
    </div>`;
    if (preserveScroll) scrollEl.scrollTop = top;
  }

  exportCsv() {
    if (!this.items.length) return;
    const cols = ["name", "catalogId", "category", "altitudeKm", "velocityKmS", "inclinationDeg", "periodMinutes", "apogeeKm", "perigeeKm", "eccentricity"];
    const labels = ["Name", "NORAD", "Category", "Altitude_km", "Velocity_kms", "Inclination_deg", "Period_min", "Apogee_km", "Perigee_km", "Eccentricity"];
    const rows = this.items.map((item) => {
      const live = this.liveProvider?.(item) || {};
      return {
        name: item.name, catalogId: item.catalogId, category: item.category,
        altitudeKm: live.altitudeKm?.toFixed(2) || "", velocityKmS: live.velocityKmS?.toFixed(3) || "",
        inclinationDeg: item.metrics?.inclinationDeg?.toFixed(3) || "", periodMinutes: item.metrics?.periodMinutes?.toFixed(2) || "",
        apogeeKm: item.metrics?.apogeeKm?.toFixed(1) || "", perigeeKm: item.metrics?.perigeeKm?.toFixed(1) || "",
        eccentricity: item.metrics?.eccentricity?.toFixed(6) || "",
      };
    });
    const csv = [labels.join(","), ...rows.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\r\n");
    downloadFile(`orbital-comparison-${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv;charset=utf-8");
  }
}
