#!/usr/bin/env python3
"""Reject empty, HTML, or malformed CelesTrak TLE downloads."""

from __future__ import annotations

import sys
from pathlib import Path


def has_valid_checksum(line: str) -> bool:
    if len(line) < 69 or not line[68].isdigit():
        return False
    checksum = sum(int(char) if char.isdigit() else 1 if char == "-" else 0 for char in line[:68]) % 10
    return checksum == int(line[68])


def count_pairs(path: Path) -> int:
    lines = [line.rstrip("\r\n") for line in path.read_text(encoding="utf-8", errors="replace").splitlines()]
    if not lines or lines[0].lstrip().startswith("<"):
        return 0
    count = 0
    for index, line in enumerate(lines[:-1]):
        candidate = lines[index + 1]
        catalog_id = line[2:7].strip()
        if (
            line.startswith("1 ")
            and candidate.startswith("2 ")
            and catalog_id
            and catalog_id == candidate[2:7].strip()
            and has_valid_checksum(line)
            and has_valid_checksum(candidate)
        ):
            count += 1
    return count


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_tle.py FILE", file=sys.stderr)
        return 2
    path = Path(sys.argv[1])
    try:
        pairs = count_pairs(path)
    except OSError as error:
        print(f"Unable to read TLE response: {error}", file=sys.stderr)
        return 1
    if pairs < 1:
        print("TLE response contained no valid line-1/line-2 pair.", file=sys.stderr)
        return 1
    print(f"Validated {pairs} TLE pair(s) in {path.name}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
