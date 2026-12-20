import json
import math
import tempfile
import unittest
from pathlib import Path

from scripts.compact_solar_wind import compact_records, write_compacted
from scripts.validate_noaa_snapshot import validate_flares, validate_kp
from scripts.validate_tle import count_pairs


class SolarWindSnapshotTests(unittest.TestCase):
    def test_compaction_keeps_a_sorted_bounded_window(self):
        rows = [
            {"time_tag": f"2026-12-20T18:{minute:02d}:00Z", "proton_speed": 300 + minute, "active": True}
            for minute in range(10)
        ]
        compacted = compact_records(list(reversed(rows)), limit=4)
        self.assertEqual(len(compacted), 4)
        self.assertEqual(compacted[0]["time_tag"], "2026-12-20T18:06:00Z")
        self.assertEqual(compacted[-1]["time_tag"], "2026-12-20T18:09:00Z")

    def test_invalid_or_empty_solar_wind_payload_is_not_saved_as_zero(self):
        with self.assertRaises(ValueError):
            compact_records([])
        with self.assertRaises(ValueError):
            compact_records({"error": "upstream failure"})
        with self.assertRaises(ValueError):
            compact_records([{"time_tag": "2026-12-20T18:00:00Z", "proton_speed": True}])

    def test_non_finite_measurements_are_not_published(self):
        rows = [{"time_tag": "2026-12-20T18:00:00Z", "proton_speed": math.nan, "proton_density": 3.2}]
        compacted = compact_records(rows)
        self.assertIsNone(compacted[0]["proton_speed"])
        self.assertEqual(compacted[0]["proton_density"], 3.2)

    def test_compacted_snapshot_is_written_atomically_as_json(self):
        payload = [
            {"time_tag": "2026-12-20T18:00:00Z", "proton_speed": 312.0},
            {"time_tag": "2026-12-20T18:01:00Z", "proton_speed": 313.0},
        ]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            raw = root / "raw.json"
            target = root / "data" / "solar-wind.json"
            raw.write_text(json.dumps(payload), encoding="utf-8")
            self.assertEqual(write_compacted(raw, target), 2)
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), payload)
            self.assertEqual(sorted(path.name for path in target.parent.iterdir()), ["solar-wind.json"])


class NoaaSnapshotValidationTests(unittest.TestCase):
    def test_kp_validator_accepts_object_and_table_formats(self):
        self.assertEqual(validate_kp([{"time_tag": "2026-12-20T18:00:00Z", "Kp": "3.00"}]), 1)
        self.assertEqual(validate_kp([
            ["time_tag", "Kp", "a_running"],
            ["2026-12-20T18:00:00Z", "4.00", "12"],
        ]), 1)

    def test_kp_validator_rejects_empty_or_nonnumeric_rows(self):
        for payload in ([], [["time_tag", "Kp"], ["not-a-date", "garbage"]], [{"time_tag": "2026-12-20T18:00:00Z", "Kp": True}]):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                validate_kp(payload)

    def test_flare_validator_distinguishes_empty_from_malformed(self):
        self.assertEqual(validate_flares([]), 0)
        self.assertEqual(validate_flares([{"max_time": "2026-12-20T18:00:00Z", "max_class": "C2.0"}]), 1)
        for payload in ([None], [{"max_class": "C2.0"}], {"error": "upstream"}):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                validate_flares(payload)


class TleValidationTests(unittest.TestCase):
    def test_validator_counts_only_matched_standard_line_pairs(self):
        valid = (
            "ISS (ZARYA)\n"
            "1 25544U 98067A   26354.41562872  .00003729  00000+0  73459-4 0  9997\n"
            "2 25544  51.6318  98.3758 0006892 148.4938 211.6465 15.49931469600628\n"
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample.tle"
            path.write_text(valid, encoding="utf-8")
            self.assertEqual(count_pairs(path), 1)
            path.write_text(valid.replace("2 25544", "2 12345"), encoding="utf-8")
            self.assertEqual(count_pairs(path), 0)
            path.write_text(valid.replace("9997", "9990"), encoding="utf-8")
            self.assertEqual(count_pairs(path), 0)
            path.write_text("<html>upstream error</html>", encoding="utf-8")
            self.assertEqual(count_pairs(path), 0)


if __name__ == "__main__":
    unittest.main()
