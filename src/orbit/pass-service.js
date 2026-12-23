import * as satellite from "satellite.js";
import { observerElevation, predictPasses } from "../core.js";
import { compassDirection, formatDurationShort } from "./analytics.js";

export function currentLookAngles(satrec, date, observer) {
  const pv = satellite.propagate(satrec, date);
  if (!pv?.position || typeof pv.position === "boolean") return null;
  const gmst = satellite.gstime(date);
  const ecf = satellite.eciToEcf(pv.position, gmst);
  const gd = satellite.eciToGeodetic(pv.position, gmst);
  const look = satellite.ecfToLookAngles(
    { latitude: observer.lat * Math.PI / 180, longitude: observer.lon * Math.PI / 180, height: 0 },
    ecf,
  );
  return {
    azDeg: ((look.azimuth * 180 / Math.PI) % 360 + 360) % 360,
    elDeg: look.elevation * 180 / Math.PI,
    rangeKm: look.rangeSat,
    latDeg: satellite.degreesLat(gd.latitude),
    lonDeg: satellite.degreesLong(gd.longitude),
    altKm: gd.height,
  };
}

export function computePasses(satrec, startTimeMs, observer, { horizonHours = 24, minElevationDeg = 10, maxPasses = 8 } = {}) {
  const raw = predictPasses(
    (date) => observerElevation(satellite, satrec, date, observer),
    startTimeMs,
    { horizonHours, stepSeconds: 30, minElevationDeg, maxPasses },
  );

  return raw.map((pass) => {
    const stepMs = 30_000;
    const samples = [];
    for (let t = pass.aos; t <= (pass.los || pass.peakTime); t += stepMs) {
      const look = currentLookAngles(satrec, new Date(t), observer);
      if (look) samples.push({ t, ...look });
    }
    const peakLook = currentLookAngles(satrec, new Date(pass.peakTime), observer);
    const aosLook = currentLookAngles(satrec, new Date(pass.aos), observer);
    const losLook = currentLookAngles(satrec, new Date(pass.los || pass.aos), observer);
    const durationMs = (pass.los || pass.aos) - pass.aos;
    return {
      ...pass,
      durationMs,
      aosAzDeg: aosLook ? aosLook.azDeg : 0,
      losAzDeg: losLook ? losLook.azDeg : 0,
      aosCompass: compassDirection(aosLook ? aosLook.azDeg : 0),
      losCompass: compassDirection(losLook ? losLook.azDeg : 0),
      peakAzDeg: peakLook ? peakLook.azDeg : 0,
      peakAzCompass: compassDirection(peakLook ? peakLook.azDeg : 0),
      peakRangeKm: peakLook ? peakLook.rangeKm : null,
      samples,
      durationLabel: formatDurationShort(durationMs),
    };
  });
}

export function formatUtcTime(ms) {
  return new Date(ms).toISOString().slice(11, 19);
}

export function formatUtcDateTime(ms) {
  const d = new Date(ms);
  return `${d.toISOString().slice(8, 10)} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }).toUpperCase()} ${d.toISOString().slice(11, 16)}`;
}
