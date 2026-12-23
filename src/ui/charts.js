import { compassDirection, skyplotPoint } from "../orbit/analytics.js";
import { esc } from "./dom.js";
import { formatUtcTime } from "../orbit/pass-service.js";

export function sparklineMarkup(values, width = 300, height = 50) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return `<line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="rgba(155,180,214,0.2)" stroke-dasharray="3 4"/>`;
  const min = Math.min(...clean), max = Math.max(...clean);
  const span = Math.max(0.5, max - min);
  const pts = clean.map((v, i) => {
    const x = (i / (clean.length - 1)) * width;
    const y = height - 5 - ((v - min) / span) * (height - 10);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `
    <line x1="0" y1="${height - 4}" x2="${width}" y2="${height - 4}" stroke="rgba(155,180,214,0.12)"/>
    <polyline points="${pts.join(" ")}" fill="none" stroke="#67d4e2" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="${pts.at(-1).split(",")[0]}" cy="${pts.at(-1).split(",")[1]}" r="2.6" fill="#f0b84b"/>
  `;
}

function niceTicks(min, max, count = 4) {
  if (!(max > min)) return [min];
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.1; v += step) {
    if (v >= min - step * 0.15 && v <= max + step * 0.15) ticks.push(Number(v.toFixed(4)));
  }
  return ticks.length ? ticks : [min, max];
}

export function renderDualLineChart(container, { primary = [], secondary = [], primaryLabel = "Primary", secondaryLabel = "Secondary", primaryUnit = "", secondaryUnit = "", primaryColor = "#67d4e2", secondaryColor = "#f0b84b", readoutEl = null, timeLabel = null }) {
  if (!primary.length) {
    container.innerHTML = `<div class="loading-line">No chart samples available.</div>`;
    return;
  }

  const W = 880, H = 240;
  const pad = { l: 46, r: 46, t: 16, b: 28 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;

  const tMin = Date.parse(primary[0].time || primary[0].t);
  const tMax = Date.parse(primary.at(-1).time || primary.at(-1).t);
  const tSpan = Math.max(1, tMax - tMin);

  const pVals = primary.map((d) => Number(d.speed ?? d.flux ?? d.value)).filter(Number.isFinite);
  let pMin = Math.min(...pVals), pMax = Math.max(...pVals);
  if (pMax - pMin < 1) { pMax += 1; pMin -= 1; }
  const padY = (pMax - pMin) * 0.12;
  pMin = Math.max(0, pMin - padY); pMax += padY;

  const sVals = secondary.map((d) => Number(d.density)).filter(Number.isFinite);
  let sMin = sVals.length ? Math.min(...sVals) : 0, sMax = sVals.length ? Math.max(...sVals) : 1;
  if (sMax - sMin < 0.5) { sMax += 1; sMin = Math.max(0, sMin - 0.5); }
  sMin = Math.max(0, sMin - (sMax - sMin) * 0.12); sMax += (sMax - sMin) * 0.12;

  const xOf = (t) => pad.l + ((t - tMin) / tSpan) * plotW;
  const yP = (v) => pad.t + (1 - (v - pMin) / (pMax - pMin)) * plotH;
  const yS = (v) => pad.t + (1 - (v - sMin) / (sMax - sMin)) * plotH;

  const pPts = primary.map((d) => `${xOf(Date.parse(d.time || d.t)).toFixed(1)},${yP(Number(d.speed ?? d.flux ?? d.value)).toFixed(1)}`).join(" ");
  const sPts = secondary.length
    ? secondary.map((d) => `${xOf(Date.parse(d.time || d.t)).toFixed(1)},${yS(Number(d.density)).toFixed(1)}`).join(" ")
    : "";

  const ticksP = niceTicks(pMin, pMax, 4);
  const ticksS = secondary.length ? niceTicks(sMin, sMax, 4) : [];
  const gridSvg = ticksP.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yP(t)}" y2="${yP(t)}" stroke="rgba(155,180,214,0.1)" stroke-width="1"/><text x="${pad.l - 8}" y="${yP(t) + 3}" text-anchor="end" fill="#8292a9" font-size="9" font-family="IBM Plex Mono, monospace">${t.toFixed(t < 10 ? 1 : 0)}</text>`).join("");
  const rightAxis = ticksS.map((t) => `<text x="${W - pad.r + 8}" y="${yS(t) + 3}" fill="#f0b84b" opacity="0.8" font-size="9" font-family="IBM Plex Mono, monospace">${t.toFixed(t < 20 ? 1 : 0)}</text>`).join("");

  const timeTicks = [];
  for (let i = 0; i <= 4; i += 1) {
    const t = tMin + (tSpan * i) / 4;
    const x = xOf(t);
    const label = timeLabel ? timeLabel(t) : formatUtcTime(t).slice(0, 5);
    timeTicks.push(`<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === 4 ? "end" : "middle"}" fill="#8292a9" font-size="9" font-family="IBM Plex Mono, monospace">${label}</text>`);
  }

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(primaryLabel)} time series chart" tabindex="0">
      ${gridSvg}
      ${rightAxis}
      ${timeTicks.join("")}
      <polyline points="${pPts}" fill="none" stroke="${primaryColor}" stroke-width="2" stroke-linejoin="round"/>
      ${sPts ? `<polyline points="${sPts}" fill="none" stroke="${secondaryColor}" stroke-width="1.5" stroke-linejoin="round" opacity="0.9"/>` : ""}
      <g class="chart-crosshair" opacity="0">
        <line class="cross-line" x1="0" x2="0" y1="${pad.t}" y2="${H - pad.b}" stroke="rgba(237,242,249,0.5)" stroke-dasharray="3 3"/>
        <circle class="cross-dot" r="3.5" fill="${primaryColor}"/>
      </g>
    </svg>
  `;

  const svg = container.querySelector("svg");
  const crosshair = svg.querySelector(".chart-crosshair");
  const line = svg.querySelector(".cross-line");
  const dot = svg.querySelector(".cross-dot");
  let focusIdx = 0;

  const inspect = (ratio) => {
    const r = Math.max(0, Math.min(1, ratio));
    const targetT = tMin + r * tSpan;
    let bestIdx = 0, bestDelta = Infinity;
    primary.forEach((d, i) => {
      const delta = Math.abs(Date.parse(d.time || d.t) - targetT);
      if (delta < bestDelta) { bestDelta = delta; bestIdx = i; }
    });
    const d = primary[bestIdx];
    const t = Date.parse(d.time || d.t);
    const val = Number(d.speed ?? d.flux ?? d.value);
    const x = xOf(t), y = yP(val);
    crosshair.setAttribute("opacity", "1");
    line.setAttribute("x1", x); line.setAttribute("x2", x);
    dot.setAttribute("cx", x); dot.setAttribute("cy", y);
    if (readoutEl) {
      const sVal = secondary[bestIdx] ? Number(secondary[bestIdx].density) : null;
      readoutEl.textContent = `${formatUtcTime(t)} UTC · ${primaryLabel}: ${val.toFixed(primaryUnit === "W/m²" ? 3 : 1)} ${primaryUnit}${sVal != null ? ` · ${secondaryLabel}: ${sVal.toFixed(2)} ${secondaryUnit}` : ""}`;
    }
  };

  svg.addEventListener("pointermove", (event) => {
    const rect = svg.getBoundingClientRect();
    const ratio = ((event.clientX - rect.left) / rect.width * W - pad.l) / plotW;
    inspect(ratio);
  });
  svg.addEventListener("pointerleave", () => crosshair.setAttribute("opacity", "0"));
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    focusIdx = Math.max(0, Math.min(primary.length - 1, focusIdx + (event.key === "ArrowRight" ? 1 : -1)));
    inspect((focusIdx / Math.max(1, primary.length - 1)));
  });
}

export function renderKpChart(container, rows) {
  const recent = rows.slice(-40);
  if (!recent.length) { container.innerHTML = `<div class="loading-line">Kp data unavailable.</div>`; return; }
  const W = 720, H = 220;
  const pad = { l: 32, r: 12, t: 16, b: 30 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const barW = plotW / recent.length;
  const yOf = (v) => pad.t + (1 - v / 9) * plotH;

  const grid = [0, 3, 5, 6, 9].map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yOf(v)}" y2="${yOf(v)}" stroke="${v === 5 ? "rgba(240,184,75,0.5)" : "rgba(155,180,214,0.1)"}" stroke-dasharray="${v === 5 ? "4 4" : ""}"/><text x="${pad.l - 6}" y="${yOf(v) + 3}" text-anchor="end" fill="#8292a9" font-size="9" font-family="IBM Plex Mono, monospace">${v}</text>`).join("");

  const bars = recent.map((row, i) => {
    const color = row.value >= 7 ? "#ef6b6b" : row.value >= 5 ? "#f0b84b" : row.value >= 3 ? "#67d4e2" : "#4cc9a4";
    const h = Math.max(2, (row.value / 9) * plotH);
    const x = pad.l + i * barW + 2;
    return `<rect x="${x.toFixed(1)}" y="${(pad.t + plotH - h).toFixed(1)}" width="${Math.max(2, barW - 4).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${color}" opacity="0.88"><title>${esc(row.time)} UTC · Kp ${row.value.toFixed(2)}</title></rect>`;
  }).join("");

  const labels = [0, Math.floor(recent.length / 2), recent.length - 1].map((idx, j) => {
    const d = new Date(recent[idx].time);
    const label = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")} ${String(d.getUTCHours()).padStart(2, "0")}Z`;
    const x = pad.l + idx * barW + barW / 2;
    return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="${j === 0 ? "start" : j === 2 ? "end" : "middle"}" fill="#8292a9" font-size="9" font-family="IBM Plex Mono, monospace">${label}</text>`;
  }).join("");

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Planetary Kp index bar chart">${grid}${bars}${labels}</svg>`;
}

export function renderLogXrayChart(container, samples) {
  if (!samples?.length) { container.innerHTML = `<div class="loading-line">Live X-ray flux curve unavailable.</div>`; return; }
  // Map log10 flux from -7.2 to -2.8 into A/B/C/M/X bands.
  const W = 720, H = 180;
  const pad = { l: 38, r: 14, t: 14, b: 24 };
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const logMin = -7.3, logMax = -3.4;
  const yOf = (flux) => {
    const l = Math.max(logMin, Math.min(logMax, Math.log10(Math.max(1e-9, flux))));
    return pad.t + (1 - (l - logMin) / (logMax - logMin)) * plotH;
  };
  const tMin = Date.parse(samples[0].time), tMax = Date.parse(samples.at(-1).time);
  const xOf = (t) => pad.l + ((t - tMin) / Math.max(1, tMax - tMin)) * plotW;

  const bands = [
    { label: "X", min: -4, color: "rgba(239,107,107,0.12)" },
    { label: "M", min: -5, color: "rgba(240,184,75,0.09)" },
    { label: "C", min: -6, color: "rgba(76,201,164,0.06)" },
    { label: "B", min: -7, color: "rgba(103,212,226,0.05)" },
  ].map((b) => {
    const top = yOf(10 ** b.min);
    const bottom = Math.min(pad.t + plotH, yOf(10 ** (b.min - 1)));
    return `<rect x="${pad.l}" y="${top}" width="${plotW}" height="${Math.max(0, bottom - top)}" fill="${b.color}"/><text x="${pad.l - 6}" y="${top + 10}" text-anchor="end" fill="#b4c1d4" font-size="10" font-family="IBM Plex Mono, monospace">${b.label}</text>`;
  }).join("");

  const pts = samples.map((s) => `${xOf(Date.parse(s.time)).toFixed(1)},${yOf(s.flux).toFixed(1)}`).join(" ");
  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Logarithmic GOES X-ray flux chart">${bands}<polyline points="${pts}" fill="none" stroke="#67d4e2" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}

export function renderSkyplotSvg(selectedPass, allPasses = []) {
  const size = 320, cx = 160, cy = 160, radius = 118;
  const ring = (el, label) => {
    const r = radius * (1 - el / 90);
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(155,180,214,0.16)" stroke-width="1"/><text x="${cx + 4}" y="${cy - r - 4}" fill="#8292a9" font-size="9" font-family="IBM Plex Mono, monospace">${label}</text>`;
  };
  const compass = [["N", cx, 26], ["E", cx + radius + 16, cy + 3], ["S", cx, cy + radius + 20], ["W", cx - radius - 14, cy + 3]]
    .map(([label, x, y]) => `<text x="${x}" y="${y}" text-anchor="middle" fill="#b4c1d4" font-size="11" font-weight="600" font-family="IBM Plex Mono, monospace">${label}</text>`).join("");

  const spokes = [0, 45, 90, 135, 180, 225, 270, 315].map((az) => {
    const p = skyplotPoint(az, 0, cx, cy, radius);
    return `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="rgba(155,180,214,0.1)"/>`;
  }).join("");

  const contextPaths = allPasses.filter((p) => p !== selectedPass).slice(0, 8).map((pass) => {
    const pts = pass.samples.map((s) => { const p = skyplotPoint(s.azDeg, s.elDeg, cx, cy, radius); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
    return `<polyline points="${pts}" fill="none" stroke="rgba(103,212,226,0.18)" stroke-width="1.2"/>`;
  }).join("");

  let selectedSvg = `<text x="${cx}" y="${cy - 8}" text-anchor="middle" fill="#b4c1d4" font-size="11">No pass selected</text>`;
  if (selectedPass) {
    const pts = selectedPass.samples.map((s) => { const p = skyplotPoint(s.azDeg, s.elDeg, cx, cy, radius); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
    const start = skyplotPoint(selectedPass.aosAzDeg, 0, cx, cy, radius);
    const end = skyplotPoint(selectedPass.losAzDeg, 0, cx, cy, radius);
    const peak = skyplotPoint(selectedPass.peakAzDeg, selectedPass.maxElevationDeg, cx, cy, radius);
    selectedSvg = `
      <polyline points="${pts}" fill="none" stroke="#f0b84b" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${start.x.toFixed(1)}" cy="${start.y.toFixed(1)}" r="4.5" fill="#4cc9a4" stroke="#0b111b" stroke-width="1.5"/>
      <rect x="${(end.x - 4).toFixed(1)}" y="${(end.y - 4).toFixed(1)}" width="8" height="8" fill="#ef6b6b" stroke="#0b111b" stroke-width="1.5"/>
      <circle cx="${peak.x.toFixed(1)}" cy="${peak.y.toFixed(1)}" r="4" fill="#f0b84b" stroke="#0b111b" stroke-width="1.5"/>
    `;
  }

  return `<svg viewBox="0 0 ${size} 340" role="img" aria-label="Polar skyplot of predicted satellite path">
    <circle cx="${cx}" cy="${cy}" r="${radius}" fill="#080e18" stroke="rgba(155,180,214,0.28)"/>
    ${spokes}${ring(30, "30°")}${ring(60, "60°")}${contextPaths}${selectedSvg}${compass}
    <circle cx="${cx}" cy="${cy}" r="2" fill="#8292a9"/>
    <g font-size="9" font-family="IBM Plex Mono, monospace">
      <circle cx="${cx - 62}" cy="326" r="4" fill="#4cc9a4"/><text x="${cx - 54}" y="329" fill="#b4c1d4">AOS</text>
      <rect x="${cx - 2}" y="322" width="8" height="8" fill="#ef6b6b"/><text x="${cx + 10}" y="329" fill="#b4c1d4">LOS</text>
      <circle cx="${cx + 52}" cy="326" r="3.5" fill="#f0b84b"/><text x="${cx + 60}" y="329" fill="#b4c1d4">Peak</text>
    </g>
  </svg>`;
}

export function passGeometrySummaryHtml(pass, formatDateTime) {
  if (!pass) return "Select a pass row to inspect its trajectory and timing.";
  return `
    <dl>
      <div><dt>ACQUISITION (AOS)</dt><dd>${esc(formatDateTime(pass.aos))}</dd></div>
      <div><dt>LOSS (LOS)</dt><dd>${esc(formatDateTime(pass.los || pass.aos))}</dd></div>
      <div><dt>DURATION</dt><dd>${esc(pass.durationLabel)}</dd></div>
      <div><dt>PEAK ELEVATION</dt><dd>${pass.maxElevationDeg.toFixed(1)}°</dd></div>
      <div><dt>PEAK AZIMUTH</dt><dd>${pass.peakAzDeg.toFixed(0)}° ${esc(compassDirection(pass.peakAzDeg))}</dd></div>
      <div><dt>RANGE AT PEAK</dt><dd>${pass.peakRangeKm != null ? `${Math.round(pass.peakRangeKm).toLocaleString()} km` : "—"}</dd></div>
      <div><dt>HORIZON IN / OUT</dt><dd>${esc(pass.aosCompass)} ${pass.aosAzDeg.toFixed(0)}° → ${esc(pass.losCompass)} ${pass.losAzDeg.toFixed(0)}°</dd></div>
      <div><dt>PEAK TIME UTC</dt><dd>${formatUtcTime(pass.peakTime)}</dd></div>
    </dl>
  `;
}
