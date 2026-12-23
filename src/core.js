import { sunEciVector } from "./orbit/analytics.js";

export const EARTH_RADIUS_KM = 6378.135;
const DAY_MS = 86_400_000;

function numericValue(value) {
  if (value == null || value === "" || typeof value === "boolean") return Number.NaN;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

// NOAA timestamps without an explicit offset are UTC.
function utcTimestamp(value) {
  if (typeof value !== "string") return value;
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? value.replace(" ", "T") + "Z" : value;
}

function hasValidTleChecksum(line) {
  if (line.length < 69 || !/\d/.test(line[68])) return false;
  let sum = 0;
  for (const character of line.slice(0, 68)) {
    if (character >= "0" && character <= "9") sum += Number(character);
    else if (character === "-") sum += 1;
  }
  return sum % 10 === Number(line[68]);
}

export function parseTLE(text, satellite) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim());
  const records = [];
  let invalid = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line1 = lines[index];
    if (!line1.startsWith("1 ")) continue;

    const line2 = lines[index + 1];
    if (!line2?.startsWith("2 ")) {
      invalid += 1;
      continue;
    }
    const catalogId = line1.slice(2, 7).trim();
    if (!catalogId || catalogId !== line2.slice(2, 7).trim() || !hasValidTleChecksum(line1) || !hasValidTleChecksum(line2)) {
      invalid += 1;
      index += 1;
      continue;
    }

    const candidate = lines[index - 1];
    const name = candidate && !/^[12] /.test(candidate)
      ? candidate.trim()
      : `NORAD ${line1.slice(2, 7).trim()}`;

    try {
      const satrec = satellite.twoline2satrec(line1, line2);
      if (satrec && satrec.error === 0) {
        records.push({
          name,
          l1: line1,
          l2: line2,
          satrec,
          catalogId: line1.slice(2, 7).trim(),
        });
      } else {
        invalid += 1;
      }
    } catch {
      invalid += 1;
    }
    index += 1;
  }

  return { records, invalid };
}

export function normalizeKp(payload) {
  const rows = Array.isArray(payload) ? payload : [];
  if (!rows.length) return [];

  if (rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) {
    return rows
      .map((row) => ({
        time: utcTimestamp(row.time_tag ?? row.time ?? row.timestamp),
        value: numericValue(row.Kp ?? row.kp ?? row.planetary_k_index),
      }))
      .filter((row) => Number.isFinite(Date.parse(row.time)) && Number.isFinite(row.value) && row.value >= 0 && row.value <= 9)
      .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  }

  if (!rows.every(Array.isArray)) return [];
  const header = rows[0].map((value) => String(value).trim().toLowerCase());
  const timeIndex = header.findIndex((value) => value === "time_tag" || value === "time");
  const valueIndex = header.findIndex((value) => value === "kp" || value.includes("k-index"));
  const hasHeader = timeIndex >= 0 && valueIndex >= 0;
  const timeColumn = hasHeader ? timeIndex : 0;
  const valueColumn = hasHeader ? valueIndex : 1;
  const dataRows = hasHeader ? rows.slice(1) : rows;

  return dataRows
    .map((row) => ({ time: utcTimestamp(row[timeColumn]), value: numericValue(row[valueColumn]) }))
    .filter((row) => Number.isFinite(Date.parse(row.time)) && Number.isFinite(row.value) && row.value >= 0 && row.value <= 9)
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export function normalizeSolarWind(payload) {
  const rows = Array.isArray(payload) ? payload : [];
  const objectRows = rows.filter((row) => row && typeof row === "object" && !Array.isArray(row));
  if (!objectRows.length) return { samples: [], latest: null };

  const hasActiveFlag = objectRows.some((row) => typeof row.active === "boolean");
  const preferredRows = hasActiveFlag
    ? objectRows.filter((row) => row.active === true)
    : objectRows;
  const usableRows = preferredRows.length ? preferredRows : objectRows;
  const samples = usableRows
    .map((row) => {
      const speed = numericValue(row.proton_speed ?? row.speed);
      const density = numericValue(row.proton_density ?? row.density);
      return {
        time: utcTimestamp(row.time_tag ?? row.time ?? row.timestamp),
        source: String(row.source ?? "NOAA SWPC"),
        speed: speed >= 0 ? speed : Number.NaN,
        density: density >= 0 ? density : Number.NaN,
      };
    })
    .filter((row) => Number.isFinite(Date.parse(row.time)) && (Number.isFinite(row.speed) || Number.isFinite(row.density)))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));

  return { samples, latest: samples.at(-1) ?? null };
}

export function normalizeFlares(payload) {
  const rows = Array.isArray(payload) ? payload : [];
  const events = rows
    .filter((row) => row && typeof row === "object" && !Array.isArray(row))
    .map((row) => ({
      time: utcTimestamp(row.max_time ?? row.time_tag ?? row.begin_time ?? row.start_time),
      className: row.max_class ?? row.peak_class ?? row.current_class ?? row.begin_class ?? row.class_type ?? "",
      satellite: row.satellite == null ? "" : String(row.satellite),
    }))
    .filter((row) => Number.isFinite(Date.parse(row.time)))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  const valid = Array.isArray(payload)
    && payload.every((row) => row !== null && typeof row === "object" && !Array.isArray(row))
    && events.length === payload.length;
  return { valid, events, latest: events[0] ?? null };
}

export function classifyTimestamp(timestamp, now = Date.now(), thresholds = {}) {
  const dateMs = typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(dateMs)) return { state: "unknown", ageMs: null };

  const ageMs = now - dateMs;
  if (ageMs < -5 * 60_000) return { state: "future", ageMs };

  const freshMs = thresholds.freshMs ?? 60 * 60_000;
  const staleMs = thresholds.staleMs ?? 24 * 60 * 60_000;
  if (ageMs <= freshMs) return { state: "current", ageMs: Math.max(0, ageMs) };
  if (ageMs <= staleMs) return { state: "delayed", ageMs };
  return { state: "stale", ageMs };
}

export function formatAge(timestamp, now = Date.now()) {
  const dateMs = typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(dateMs)) return "time not reported";

  const delta = now - dateMs;
  if (delta < -60_000) return `in ${formatDuration(-delta)}`;
  if (delta < 60_000) return "just now";
  return `${formatDuration(delta)} ago`;
}

function formatDuration(milliseconds) {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours < 24) return remainder ? `${hours} h ${remainder} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} d ${hours % 24} h`;
}

export function orbitMetrics(satrec) {
  const meanMotion = Number(satrec?.no_kozai ?? satrec?.no);
  const eccentricity = Number(satrec?.ecco);
  if (!(meanMotion > 0) || !Number.isFinite(eccentricity)) return {};

  const semiMajorAxis = Math.cbrt(398600.8 / ((meanMotion / 60) ** 2));
  const periodMinutes = (2 * Math.PI) / meanMotion;
  return {
    inclinationDeg: Number.isFinite(satrec.inclo) ? satrec.inclo * 180 / Math.PI : null,
    eccentricity,
    periodMinutes,
    semiMajorAxisKm: semiMajorAxis,
    perigeeKm: semiMajorAxis * (1 - eccentricity) - EARTH_RADIUS_KM,
    apogeeKm: semiMajorAxis * (1 + eccentricity) - EARTH_RADIUS_KM,
    meanMotionRevPerDay: periodMinutes > 0 ? 1440 / periodMinutes : null,
  };
}

export function earthRadiusScale(altitudeKm) {
  return (EARTH_RADIUS_KM + Math.max(0, Number(altitudeKm) || 0)) / EARTH_RADIUS_KM;
}

export function predictPasses(elevationAt, startTime = Date.now(), options = {}) {
  const horizonHours = options.horizonHours ?? 24;
  const stepSeconds = options.stepSeconds ?? 30;
  const minElevationDeg = options.minElevationDeg ?? 10;
  const maxPasses = options.maxPasses ?? 6;
  const stepMs = Math.max(1, stepSeconds) * 1000;
  const startMs = startTime instanceof Date ? startTime.getTime() : Number(startTime);
  const endMs = startMs + horizonHours * 60 * 60_000;
  const passes = [];

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || horizonHours <= 0) return passes;

  const elevationAtMs = (timeMs) => {
    const elevation = Number(elevationAt(new Date(timeMs)));
    return Number.isFinite(elevation) ? elevation : null;
  };
  const crossing = (lowMs, highMs, rising) => {
    let low = lowMs;
    let high = highMs;
    for (let iteration = 0; iteration < 14 && high - low > 250; iteration += 1) {
      const middle = (low + high) / 2;
      const elevation = elevationAtMs(middle);
      if (elevation == null) break;
      if ((elevation >= minElevationDeg) === rising) high = middle;
      else low = middle;
    }
    return (low + high) / 2;
  };

  let previousTime = startMs;
  let previousElevation = elevationAtMs(previousTime);
  let active = previousElevation != null && previousElevation >= minElevationDeg;
  let pass = active
    ? { aos: startMs, los: null, maxElevationDeg: previousElevation, peakTime: startMs, ongoing: true }
    : null;

  for (let time = startMs + stepMs; time <= endMs + stepMs; time += stepMs) {
    const sampleTime = Math.min(time, endMs);
    const elevation = elevationAtMs(sampleTime);

    if (previousElevation != null && elevation != null) {
      if (!active && previousElevation < minElevationDeg && elevation >= minElevationDeg) {
        active = true;
        pass = {
          aos: crossing(previousTime, sampleTime, true),
          los: null,
          maxElevationDeg: elevation,
          peakTime: sampleTime,
          ongoing: false,
        };
      } else if (active && pass && elevation > pass.maxElevationDeg) {
        pass.maxElevationDeg = elevation;
        pass.peakTime = sampleTime;
      }

      if (active && pass && previousElevation >= minElevationDeg && elevation < minElevationDeg) {
        pass.los = crossing(previousTime, sampleTime, false);
        passes.push(pass);
        pass = null;
        active = false;
      }
    } else if (active && pass) {
      pass.los = sampleTime;
      pass.truncated = true;
      passes.push(pass);
      pass = null;
      active = false;
    }

    previousTime = sampleTime;
    previousElevation = elevation;
    if (sampleTime >= endMs) break;
  }

  if (active && pass) {
    pass.truncated = true;
    passes.push(pass);
  }

  return passes.slice(0, maxPasses).map((entry) => ({
    ...entry,
    peakTime: refinePeak(elevationAtMs, entry, stepMs),
    maxElevationDeg: Math.max(entry.maxElevationDeg, elevationAtMs(entry.peakTime) ?? entry.maxElevationDeg),
  }));
}

function refinePeak(elevationAtMs, pass, stepMs) {
  if (pass.ongoing || pass.truncated) return pass.peakTime;
  const lowEdge = pass.aos;
  const highEdge = pass.los ?? pass.peakTime;
  let low = Math.max(lowEdge, pass.peakTime - stepMs);
  let high = Math.min(highEdge, pass.peakTime + stepMs);
  if (high <= low) return pass.peakTime;

  for (let iteration = 0; iteration < 12; iteration += 1) {
    const left = low + (high - low) / 3;
    const right = high - (high - low) / 3;
    const leftElevation = elevationAtMs(left) ?? -Infinity;
    const rightElevation = elevationAtMs(right) ?? -Infinity;
    if (leftElevation < rightElevation) low = left;
    else high = right;
  }
  return (low + high) / 2;
}

export function observerElevation(satellite, satrec, date, observer) {
  if (!observer) return null;
  const latDeg = Number(observer.latitude ?? observer.lat);
  const lonDeg = Number(observer.longitude ?? observer.lon);
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return null;

  const propagated = satellite.propagate(satrec, date);
  if (!propagated?.position || typeof propagated.position === "boolean") return null;

  const gmst = satellite.gstime(date);
  const satelliteEcf = satellite.eciToEcf(propagated.position, gmst);
  const lookAngles = satellite.ecfToLookAngles({
    latitude: latDeg * Math.PI / 180,
    longitude: lonDeg * Math.PI / 180,
    height: Number(observer.heightKm) || 0,
  }, satelliteEcf);
  return Number.isFinite(lookAngles.elevation) ? lookAngles.elevation * 180 / Math.PI : null;
}

export function sunlitFraction(satellite, satrec, date) {
  const sun = sunEciVector(satellite, date);
  if (!sun) return null;
  const propagated = satellite.propagate(satrec, date);
  if (!propagated?.position || typeof propagated.position === "boolean") return null;
  const sunLength = sun.length;
  const sx = sun.x / sunLength, sy = sun.y / sunLength, sz = sun.z / sunLength;
  const r = propagated.position;
  // Projection along the Earth-to-Sun axis and perpendicular miss distance from Earth's center.
  const along = r.x * sx + r.y * sy + r.z * sz;
  if (along >= 0) return 1;
  const missKm = Math.hypot(r.x - along * sx, r.y - along * sy, r.z - along * sz);
  const outer = EARTH_RADIUS_KM * 1.008;
  const inner = EARTH_RADIUS_KM * 0.992;
  if (missKm >= outer) return 1;
  if (missKm <= inner) return 0;
  return (missKm - inner) / (outer - inner);
}

export function categoryFor(name, group) {
  const normalized = String(name ?? "").toUpperCase();
  if (group === "stations" || /\bISS\b|ZARYA|TIANGONG|CSS \(/.test(normalized)) return "station";
  if (group === "starlink" || normalized.includes("STARLINK")) return "starlink";
  if (["gps-ops", "galileo", "beidou", "glo-ops"].includes(group) || /GPS|NAVSTAR|GALILEO|BEIDOU|GLONASS/.test(normalized)) return "navigation";
  if (["weather", "noaa", "goes"].includes(group) || /NOAA|GOES|METEOR|WEATHER/.test(normalized)) return "weather";
  if (["geo", "intelsat", "ses"].includes(group)) return "geostationary";
  return "other";
}

export function newestTleEpoch(records) {
  let newest = null;
  for (const record of records) {
    const line = record.l1 ?? "";
    if (line.length < 32) continue;
    const yearField = Number(line.slice(18, 20));
    const dayOfYear = Number(line.slice(20, 32));
    if (!Number.isFinite(yearField) || !Number.isFinite(dayOfYear) || dayOfYear < 1) continue;
    const year = yearField < 57 ? 2000 + yearField : 1900 + yearField;
    const epoch = Date.UTC(year, 0, 1) + (dayOfYear - 1) * DAY_MS;
    if (Number.isFinite(epoch) && (newest == null || epoch > newest)) newest = epoch;
  }
  return newest;
}

export function formatUtc(timestamp) {
  if (timestamp == null || timestamp === "") return "time not reported";
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "time not reported";
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)} UTC`;
}
