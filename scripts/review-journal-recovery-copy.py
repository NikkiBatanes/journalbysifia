"""Compare a private staged ciphertext folder with a Step 76 CSV. Read-only."""

import argparse
import csv
import hashlib
import os
from pathlib import Path
import re
import stat
import sys


from journal_recovery_inventory import UUID, parse_inventory


def matches_file(directory_fd, leaf, expected):
    size, digest = expected
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(leaf, flags, dir_fd=directory_fd)
    with os.fdopen(fd, "rb") as stream:
        metadata = os.fstat(stream.fileno())
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size != size:
            return False
        actual = hashlib.sha256()
        remaining = size
        while remaining:
            chunk = stream.read(min(remaining, 256 * 1024))
            if not chunk:
                return False
            actual.update(chunk)
            remaining -= len(chunk)
        return not stream.read(1) and actual.hexdigest() == digest


def raise_walk_error(error):
    raise error


def compare(root, expected):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Select a local staged directory of encrypted files.")
    missing = set(expected)
    matched = different = extra = 0
    for directory, subdirs, files, directory_fd in os.fwalk(root, onerror=raise_walk_error):
        relative = Path(directory).relative_to(root)
        for child in list(subdirs):
            if (relative != Path(".") or not re.fullmatch(UUID, child)
                    or (Path(directory) / child).is_symlink()):
                extra += 1
                subdirs.remove(child)
        for leaf in files:
            name = (relative / leaf).as_posix()
            if name not in expected:
                extra += 1
                continue
            missing.discard(name)
            if matches_file(directory_fd, leaf, expected[name]):
                matched += 1
            else:
                different += 1
    print(f"Expected {len(expected)}. Matched {matched}. Missing {len(missing)}. "
          f"Different {different}. Unexpected files or directories {extra}.")
    if not expected:
        print("The inventory contains zero confirmed subscriber files.")
    return 1 if missing or different or extra else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--files", required=True, type=Path)
    args = parser.parse_args()
    try:
        with args.inventory.open(encoding="utf-8-sig", newline="") as stream:
            _, expected = parse_inventory(stream)
        return compare(args.files, expected)
    except (ValueError, csv.Error, TypeError, KeyError):
        print("Invalid or incomplete Step 76 CSV or staging directory. Check the summary, "
              "unresolved count, file rows and directory layout.", file=sys.stderr)
    except OSError:
        print("Could not read the inventory or safely open all required files.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
