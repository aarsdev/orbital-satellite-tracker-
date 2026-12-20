#!/usr/bin/env python3
"""Validate and keep a bounded, time-ordered NOAA solar-wind snapshot."""

from __future__ import annotations

import json
import math
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_RECORDS = 360


def parse_timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def compact_records(payload: Any, limit: int = MAX_RECORDS) -> list[dict[str, Any]]:
    if not isinstance(payload, list):
        raise ValueError("NOAA solar-wind response must be a JSON array")

    valid: list[tuple[datetime, dict[str, Any]]] = []
    for record in payload:
        if not isinstance(record, dict):
            continue
        timestamp = parse_timestamp(record.get("time_tag") or record.get("time"))
        has_measurement = any(
            isinstance(record.get(field), (int, float))
            and not isinstance(record.get(field), bool)
            and math.isfinite(record[field])
            for field in ("proton_speed", "proton_density")
        )
        if timestamp and has_measurement:
            clean_record = dict(record)
            for field in ("proton_speed", "proton_density"):
                value = clean_record.get(field)
                if isinstance(value, float) and not math.isfinite(value):
                    clean_record[field] = None
                elif isinstance(value, bool):
                    clean_record[field] = None
            valid.append((timestamp, clean_record))

    if not valid:
        raise ValueError("NOAA solar-wind response contains no timestamped measurements")

    valid.sort(key=lambda item: item[0])
    return [record for _, record in valid[-max(1, limit):]]


def write_compacted(source: Path, destination: Path) -> int:
    payload = json.loads(source.read_text(encoding="utf-8"))
    records = compact_records(payload)
    destination.parent.mkdir(parents=True, exist_ok=True)

    handle, temporary_name = tempfile.mkstemp(prefix=".solar-wind-", suffix=".json", dir=destination.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as output:
            json.dump(records, output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary_name, destination)
    except Exception:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass
        raise
    return len(records)


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: compact_solar_wind.py RAW_JSON OUTPUT_JSON", file=sys.stderr)
        return 2
    source, destination = map(Path, sys.argv[1:])
    count = write_compacted(source, destination)
    print(f"Kept {count} timestamped NOAA solar-wind samples (maximum {MAX_RECORDS}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
