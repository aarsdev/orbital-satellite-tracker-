import * as satellite from "satellite.js";
import { categoryFor, orbitMetrics, parseTLE } from "../core.js";
import { GROUPS } from "../orbit/constants.js";

export function tleEpochMs(line1) {
  if (typeof line1 !== "string" || line1.length < 32) return null;
  const yearShort = Number(line1.slice(18, 20));
  const dayOfYear = Number(line1.slice(20, 32));
  if (!Number.isFinite(yearShort) || !Number.isFinite(dayOfYear) || dayOfYear < 1) return null;
  const year = yearShort < 57 ? 2000 + yearShort : 1900 + yearShort;
  return Date.UTC(year, 0, 1) + (dayOfYear - 1) * 86_400_000;
}

function resolveLocalUrl(path) {
  return new URL(path, document.baseURI).href;
}

async function fetchTextWithTimeout(url, timeoutMs = 18_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function loadCatalog({ onProgress } = {}) {
  let completed = 0;
  const groupStats = [];
  const byId = new Map();
  const catalog = [];

  const results = await Promise.all(GROUPS.map(async (group) => {
    try {
      const text = await fetchTextWithTimeout(resolveLocalUrl(group.file));
      const parsed = parseTLE(text, satellite);
      completed += 1;
      onProgress?.(completed / GROUPS.length, `${group.label}: ${parsed.records.length.toLocaleString()} objects`);
      return { group, records: parsed.records, invalid: parsed.invalid, ok: true };
    } catch (error) {
      completed += 1;
      onProgress?.(completed / GROUPS.length, `${group.label} unavailable`);
      return { group, records: [], invalid: 0, ok: false, error: error?.message || "Load failed" };
    }
  }));

  for (const result of results) {
    let added = 0;
    for (const record of result.records) {
      const id = String(record.catalogId);
      if (byId.has(id)) continue;
      const item = {
        ...record,
        id,
        catalogId: id,
        group: result.group.key,
        groupLabel: result.group.label,
        category: result.group.category,
        source: "CelesTrak TLE snapshot",
        imported: false,
        metrics: orbitMetrics(record.satrec),
        epochMs: tleEpochMs(record.l1),
      };
      byId.set(id, item);
      catalog.push(item);
      added += 1;
    }
    groupStats.push({
      key: result.group.key,
      label: result.group.label,
      count: added,
      ok: result.ok,
      invalid: result.invalid,
      defaultEnabled: result.group.defaultEnabled,
      error: result.error || null,
    });
  }

  return { catalog, byId, groupStats, loadedAt: Date.now() };
}

export function parseImportedTle(text) {
  const parsed = parseTLE(text, satellite);
  if (!parsed.records.length) {
    throw new Error(parsed.invalid ? `${parsed.invalid} record(s) failed checksum, pairing, or catalog validation.` : "No valid two-line element pairs found.");
  }
  return parsed.records.map((record) => {
    const name = record.name;
    const category = /ISS|ZARYA|TIANGONG|CSS/i.test(name) ? "station" : "other";
    return {
      ...record,
      id: String(record.catalogId),
      catalogId: String(record.catalogId),
      group: "imported",
      groupLabel: "Session import",
      category: category === "station" ? "station" : categoryFor(name, "science"),
      source: "Session import",
      imported: true,
      metrics: orbitMetrics(record.satrec),
      epochMs: tleEpochMs(record.l1),
    };
  });
}
