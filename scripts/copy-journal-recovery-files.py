"""Prepare or copy one Step 76 inventory to private, independent S3-compatible storage."""

import argparse
from contextlib import closing
import csv
import hashlib
from pathlib import Path
import sys
from urllib.parse import urlsplit

from journal_recovery_inventory import encode_inventory, parse_inventory


SOURCE_BUCKET = "journal-cloud-backups"


def https_endpoint(value):
    endpoint = urlsplit(value)
    if (endpoint.scheme != "https" or not endpoint.hostname or endpoint.username is not None
            or endpoint.password is not None or endpoint.query or endpoint.fragment):
        raise argparse.ArgumentTypeError("Use the HTTPS storage endpoint without credentials or query parameters.")
    return value.rstrip("/")


def copy_inventory(args, manifest, expected):
    # Optional operator dependency. Offline planning needs only Python.
    import boto3
    from botocore.config import Config
    from botocore.exceptions import ClientError

    config = Config(signature_version="s3v4", connect_timeout=10, read_timeout=60,
                    retries={"mode": "standard", "total_max_attempts": 3},
                    s3={"addressing_style": "path"})
    source = boto3.Session(profile_name=args.source_profile).client(
        "s3", endpoint_url=args.source_endpoint, region_name=args.source_region, config=config)
    destination = boto3.Session(profile_name=args.destination_profile).client(
        "s3", endpoint_url=args.destination_endpoint, region_name=args.destination_region, config=config)
    prefix = "journal-recovery/" + hashlib.sha256(manifest).hexdigest()

    def read_object(client, bucket, key, size):
        result = client.get_object(Bucket=bucket, Key=key)
        with closing(result["Body"]) as stream:
            if result["ContentLength"] != size:
                raise ValueError("Unexpected object size")
            data = stream.read(size + 1)
            if len(data) != size:
                raise ValueError("Incomplete object")
            return data

    def destination_matches(key, size, digest):
        try:
            data = read_object(destination, args.destination_bucket, key, size)
        except ClientError as error:
            if error.response["Error"]["Code"] in ("NoSuchKey", "NotFound", "404"):
                return False
            raise
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Existing object differs")
        return True

    def put_once(key, data, digest):
        try:
            destination.put_object(Bucket=args.destination_bucket, Key=key, Body=data,
                                   ContentType="application/octet-stream", IfNoneMatch="*")
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
        if not destination_matches(key, len(data), digest):
            raise ValueError("Destination verification failed")

    for name, (size, digest) in expected.items():
        key = prefix + "/files/" + name
        if destination_matches(key, size, digest):
            continue
        data = read_object(source, SOURCE_BUCKET, name, size)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Source verification failed")
        put_once(key, data, digest)

    # Publish the matching inventory last. Partial sets have no completion manifest.
    put_once(prefix + "/inventory.csv", manifest, hashlib.sha256(manifest).hexdigest())
    print(f"Verified {len(expected)} encrypted files. Completed set: {prefix}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--copy", action="store_true", help="transfer ciphertext and the private inventory")
    parser.add_argument("--source-endpoint", type=https_endpoint)
    parser.add_argument("--source-profile")
    parser.add_argument("--source-region")
    parser.add_argument("--destination-endpoint", type=https_endpoint)
    parser.add_argument("--destination-profile")
    parser.add_argument("--destination-region")
    parser.add_argument("--destination-bucket")
    args = parser.parse_args()
    try:
        with args.inventory.open(encoding="utf-8-sig", newline="") as stream:
            timestamp, expected = parse_inventory(stream)
    except (ValueError, TypeError, KeyError, csv.Error, OSError):
        parser.error("Provide a complete Step 76 CSV with zero unresolved records.")

    total = sum(size for size, _digest in expected.values())
    print(f"Inventory contains {len(expected)} encrypted files, {total} bytes.")
    if not args.copy:
        return 0
    if not expected:
        print("No confirmed files to copy.")
        return 0
    if not all([args.source_endpoint, args.source_profile, args.source_region, args.destination_endpoint,
                args.destination_profile, args.destination_region, args.destination_bucket]):
        parser.error("Copy mode needs both endpoints, profiles, regions and a destination bucket.")
    if (urlsplit(args.source_endpoint).hostname == urlsplit(args.destination_endpoint).hostname
            or args.source_profile == args.destination_profile):
        parser.error("Use independent source and destination endpoints and credential profiles.")
    try:
        copy_inventory(args, encode_inventory(timestamp, expected), expected)
    except ImportError:
        parser.error("Copy mode requires boto3 with support for conditional PutObject.")
    except Exception as error:
        # SDK exception messages may include private object paths.
        print(f"Copy unconfirmed ({type(error).__name__}). Retry the same inventory after checking storage access and integrity.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
