import { EARTH_RADIUS_KM } from "./constants.js";

// satellite.js v6 returns rsun as [x,y,z] (AU); v7 returns {x,y,z}. Normalize both.
export function sunEciVector(satelliteLib, date) {
  if (typeof satelliteLib.sunPos !== "function") return null;
  const raw = satelliteLib.sunPos(satelliteLib.jday(date))?.rsun;
  if (!raw) return null;
  const x = Array.isArray(raw) ? Number(raw[0]) : Number(raw.x);
  const y = Array.isArray(raw) ? Number(raw[1]) : Number(raw.y);
  const z = Array.isArray(raw) ? Number(raw[2]) : Number(raw.z);
  const len = Math.hypot(x, y, z);
  if (!(len > 0)) return null;
  return { x, y, z, length: len };
}

export function regimeForAltitude(altitudeKm) {
  const h = Number(altitudeKm);
  if (!Number.isFinite(h) || h < 0) return "LEO";
  if (h < 2000) return "LEO";
  if (h < 33000) return "MEO";
  if (h < 37000) return "GEO";
  return "HEO";
}

export function coverageFootprint(altitudeKm, minElevationDeg = 0) {
  const h = Math.max(0, Number(altitudeKm) || 0);
  const el = Math.max(0, Math.min(89, Number(minElevationDeg) || 0)) * Math.PI / 180;
  const ratio = (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + h)) * Math.cos(el);
  const centralAngleRad = Math.max(0, Math.acos(Math.max(-1, Math.min(1, ratio))) - el);
  const groundRadiusKm = EARTH_RADIUS_KM * centralAngleRad;
  return { centralAngleRad, groundRadiusKm, diameterKm: groundRadiusKm * 2 };
}

// Convert a geodetic (lat, lon in degrees) point to local Earth-mesh Three.js coordinates.
// Matches SphereGeometry UV orientation with north (+Y), Greenwich (+X), -90° lon (+Z).
export function geodeticToLocalUnit(latDeg, lonDeg) {
  const phi = latDeg * Math.PI / 180;
  const lam = lonDeg * Math.PI / 180;
  return [Math.cos(phi) * Math.cos(lam), Math.sin(phi), -Math.cos(phi) * Math.sin(lam)];
}

export function eciToThreeScene(positionEci, scale = 1 / EARTH_RADIUS_KM) {
  return [positionEci.x * scale, positionEci.z * scale, -positionEci.y * scale];
}

export function ecfToLocalScene(positionEcf, radiusScale = 1) {
  const length = Math.hypot(positionEcf.x, positionEcf.y, positionEcf.z) || 1;
  return [
    (positionEcf.x / length) * radiusScale,
    (positionEcf.z / length) * radiusScale,
    (-positionEcf.y / length) * radiusScale,
  ];
}

// Sample one or more orbital revolutions as 3D orbit points and surface ground-track points.
export function sampleOrbit(satelliteLib, satrec, centerTimeMs, periodMinutes = 95, revolutions = 1, stepsPerRev = 160) {
  const orbit = [];
  const ground = [];
  const periodMs = Math.max(20, Number(periodMinutes) || 95) * 60_000;
  const spanMs = periodMs * revolutions;
  const totalSteps = Math.max(32, Math.round(stepsPerRev * revolutions));
  const halfSpan = spanMs / 2;

  for (let i = 0; i <= totalSteps; i += 1) {
    const t = centerTimeMs - halfSpan + (spanMs * i) / totalSteps;
    const date = new Date(t);
    const propagated = satelliteLib.propagate(satrec, date);
    if (!propagated?.position || typeof propagated.position === "boolean") continue;
    const gmst = satelliteLib.gstime(date);
    const ecf = satelliteLib.eciToEcf(propagated.position, gmst);
    const gd = satelliteLib.eciToGeodetic(propagated.position, gmst);
    orbit.push(eciToThreeScene(propagated.position));
    ground.push({
      local: ecfToLocalScene(ecf, 1.0045),
      latDeg: satelliteLib.degreesLat(gd.latitude),
      lonDeg: satelliteLib.degreesLong(gd.longitude),
      altKm: gd.height,
      timeMs: t,
    });
  }
  return { orbit, ground };
}

export function splitByAntimeridian(points) {
  const segments = [];
  let current = [];
  for (const point of points) {
    if (current.length) {
      const prev = current[current.length - 1];
      if (Math.abs(point.lonDeg - prev.lonDeg) > 180) {
        if (current.length > 1) segments.push(current);
        current = [];
      }
    }
    current.push(point);
  }
  if (current.length > 1) segments.push(current);
  return segments;
}

export function skyplotPoint(azimuthDeg, elevationDeg, cx, cy, radius) {
  const clampedEl = Math.max(0, Math.min(90, Number(elevationDeg) || 0));
  const r = radius * (1 - clampedEl / 90);
  const angle = ((Number(azimuthDeg) || 0) - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
}

export function compassDirection(azimuthDeg) {
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const idx = Math.round(((azimuthDeg % 360) + 360) % 360 / 22.5) % 16;
  return dirs[idx];
}

export function formatLatLon(latDeg, lonDeg, digits = 2) {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return "—";
  const ns = latDeg >= 0 ? "N" : "S";
  const ew = lonDeg >= 0 ? "E" : "W";
  return `${Math.abs(latDeg).toFixed(digits)}° ${ns} · ${Math.abs(lonDeg).toFixed(digits)}° ${ew}`;
}

export function formatDurationShort(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function formatPeriodShort(minutes) {
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 180) return `${minutes.toFixed(1)} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
}

// Familiar names that differ from compact CelesTrak TLE names (e.g. HST vs Hubble).
const SEARCH_ALIASES = {
  "20580": "hubble space telescope",
  "25544": "international space station zarya",
  "53239": "tiangong china space station",
  "48274": "tiangong china space station",
  "54216": "tiangong china space station",
};

export function filterCatalog(catalog, {
  query = "",
  activeCategories = null,
  mode = "all",
  favoriteIds = new Set(),
  recentIds = [],
  positionAltitudes = null,
  sortBy = "name",
} = {}) {
  const q = String(query).trim().toLowerCase();
  const activeSet = activeCategories ? new Set(activeCategories) : null;
  const recentRank = new Map(recentIds.map((id, index) => [String(id), index]));

  let list = catalog.filter((item) => {
    const id = String(item.catalogId);
    if (mode === "favorites" && !favoriteIds.has(id)) return false;
    if (mode === "recent" && !recentRank.has(id)) return false;
    // Category chips filter the main "all" tab; favorites/recent tabs and non-empty searches span all groups.
    if (mode === "all" && !q && activeSet && !activeSet.has(item.category)) return false;
    if (q) {
      const haystack = `${item.name} ${item.catalogId} ${SEARCH_ALIASES[id] || ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const priorityRank = { station: 0, navigation: 1, weather: 2, other: 3, geostationary: 4, starlink: 5 };
  list.sort((a, b) => {
    if (mode === "recent" && !q) return (recentRank.get(String(a.catalogId)) ?? 0) - (recentRank.get(String(b.catalogId)) ?? 0);
    if (sortBy === "priority") {
      const pr = (priorityRank[a.category] ?? 3) - (priorityRank[b.category] ?? 3);
      if (pr !== 0) return pr;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    }
    if (sortBy === "inclination") return (b.satrec?.inclo || 0) - (a.satrec?.inclo || 0);
    if (sortBy === "altitude" && positionAltitudes) {
      const ha = positionAltitudes.get(a.catalogId) ?? -Infinity;
      const hb = positionAltitudes.get(b.catalogId) ?? -Infinity;
      return hb - ha;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  return list;
}

export function toCsv(rows, columns) {
  const header = columns.map((col) => csvEscape(col.label)).join(",");
  const body = rows.map((row) => columns.map((col) => csvEscape(row[col.key])).join(",")).join("\r\n");
  return `${header}\r\n${body}\r\n`;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function kpToStormScale(kp) {
  const value = Number(kp);
  if (!Number.isFinite(value) || value < 5) return { code: "G0", label: "Quiet", isStorm: false };
  const level = Math.min(5, Math.max(1, Math.round(value) - 4));
  const labels = { 1: "Minor", 2: "Moderate", 3: "Strong", 4: "Severe", 5: "Extreme" };
  return { code: `G${level}`, label: labels[level], isStorm: true };
}

export function flareClassBucket(className) {
  const first = String(className || "").trim().toUpperCase()[0];
  return ["B", "C", "M", "X"].includes(first) ? first : "A";
}
