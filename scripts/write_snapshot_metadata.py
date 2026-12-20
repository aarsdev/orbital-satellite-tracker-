#!/usr/bin/env python3
"""Record when the scheduled workflow retrieved the public data snapshots."""

from __future__ import annotations

import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

CELESTRAK_GROUPS = ("stations", "gps-ops", "weather", "geo", "science", "starlink")
NOAA_FILES = ("solar-wind.json", "planetary-k-index.json", "xray-flares.json")


def write_metadata(data_dir: Path) -> None:
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    metadata = {
        "schema": 1,
        "retrievedAt": now,
        "schedule": "GitHub Actions scheduled snapshots; typically every 30 minutes",
        "providers": {
            "CelesTrak": {
                "retrievedAt": now,
                "files": [f"{group}.tle" for group in CELESTRAK_GROUPS],
            },
            "NOAA SWPC": {
                "retrievedAt": now,
                "files": list(NOAA_FILES),
            },
        },
    }
    data_dir.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=".snapshot-meta-", suffix=".json", dir=data_dir)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as output:
            json.dump(metadata, output, ensure_ascii=False, indent=2)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary_name, data_dir / "snapshot-meta.json")
    except Exception:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass
        raise


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: write_snapshot_metadata.py DATA_DIRECTORY", file=sys.stderr)
        return 2
    write_metadata(Path(sys.argv[1]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
