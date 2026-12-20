#!/usr/bin/env python3
"""Reject malformed NOAA K-index and X-ray event snapshots before publication."""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime
from pathlib import Path
from typing import Any


def parse_timestamp(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def numeric_value(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return result if math.isfinite(result) else None


def validate_kp(payload: Any) -> int:
    if not isinstance(payload, list) or not payload:
        raise ValueError("NOAA K-index response must be a non-empty JSON array")

    rows: list[Any]
    time_index, kp_index = 0, 1
    if all(isinstance(row, dict) for row in payload):
        rows = payload
        usable = sum(
            parse_timestamp(row.get("time_tag") or row.get("time") or row.get("timestamp"))
            and (value := numeric_value(row.get("Kp", row.get("kp", row.get("planetary_k_index"))))) is not None
            and 0 <= value <= 9
            for row in rows
        )
    elif all(isinstance(row, list) for row in payload):
        header = [str(value).strip().lower() for value in payload[0]]
        header_time = next((i for i, value in enumerate(header) if value in ("time_tag", "time")), -1)
        header_kp = next((i for i, value in enumerate(header) if value == "kp" or "k-index" in value), -1)
        if header_time >= 0 and header_kp >= 0:
            rows = payload[1:]
            time_index, kp_index = header_time, header_kp
        else:
            rows = payload
        usable = 0
        for row in rows:
            if len(row) <= max(time_index, kp_index):
                continue
            value = numeric_value(row[kp_index])
            if parse_timestamp(row[time_index]) and value is not None and 0 <= value <= 9:
                usable += 1
    else:
        raise ValueError("NOAA K-index response has mixed or unsupported record shapes")

    if usable == 0:
        raise ValueError("NOAA K-index response contained no timestamped numeric values in range 0–9")
    return usable


def validate_flares(payload: Any) -> int:
    if not isinstance(payload, list):
        raise ValueError("NOAA X-ray flare response must be a JSON array")
    for row in payload:
        if not isinstance(row, dict):
            raise ValueError("NOAA X-ray flare response contained an unexpected record")
        timestamp = row.get("max_time") or row.get("time_tag") or row.get("begin_time") or row.get("start_time")
        if not parse_timestamp(timestamp):
            raise ValueError("NOAA X-ray flare record has no valid event timestamp")
    return len(payload)


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[1] not in ("kp", "flares"):
        print("usage: validate_noaa_snapshot.py {kp|flares} JSON_FILE", file=sys.stderr)
        return 2
    try:
        payload = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
        count = validate_kp(payload) if sys.argv[1] == "kp" else validate_flares(payload)
    except (OSError, json.JSONDecodeError, ValueError) as error:
        print(f"Invalid NOAA {sys.argv[1]} snapshot: {error}", file=sys.stderr)
        return 1
    print(f"Validated {count} NOAA {sys.argv[1]} record(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
