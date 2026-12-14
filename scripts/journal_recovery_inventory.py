"""Read the metadata-only CSV exported by Step 76."""

import csv
from datetime import datetime, timezone
import io
import re


UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
OBJECT_NAME = re.compile(rf"{UUID}/{UUID}\.bin")
FIELDS = ("row_kind", "object_name", "ciphertext_bytes", "sha256",
          "expected_files", "unresolved_records", "inventory_at")


def parse_inventory(stream):
    expected = {}
    rows = csv.DictReader(stream)
    if tuple(rows.fieldnames or ()) != FIELDS:
        raise ValueError("Use the full CSV exported from Step 76.")
    summary = next(rows, {})
    if summary.get("row_kind") != "summary" or not summary.get("inventory_at"):
        raise ValueError("Inventory summary missing.")
    stamp = datetime.fromisoformat(summary["inventory_at"].replace("Z", "+00:00"))
    if stamp.tzinfo is None or None in summary:
        raise ValueError("Expected a dated inventory with a time zone.")
    if int(summary["unresolved_records"]) != 0:
        raise ValueError("Resolve unmatched verification records before using this inventory.")
    for row in rows:
        name = row["object_name"]
        if (None in row or row["row_kind"] != "file" or row["inventory_at"] != summary["inventory_at"]
                or not OBJECT_NAME.fullmatch(name) or name in expected
                or not re.fullmatch(r"[0-9a-f]{64}", row["sha256"])):
            raise ValueError("Invalid or duplicated file record in the inventory.")
        size = int(row["ciphertext_bytes"])
        if not 0 < size <= 12 * 1024 * 1024:
            raise ValueError("Invalid ciphertext length in the inventory.")
        expected[name] = (size, row["sha256"])
    if len(expected) != int(summary["expected_files"]):
        raise ValueError("Inventory truncated. Export every result row.")
    return stamp.astimezone(timezone.utc).isoformat(), expected


def encode_inventory(timestamp, expected):
    # Build the destination manifest from validated fields only.
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(FIELDS)
    writer.writerow(("summary", "", "", "", len(expected), 0, timestamp))
    for name, (size, digest) in sorted(expected.items()):
        writer.writerow(("file", name, size, digest, "", "", timestamp))
    return stream.getvalue().encode("utf-8")
