#!/usr/bin/env python3
"""Record trusted predecessors for the CLI binaries about to be published."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile


PLATFORMS = tuple(f"{system}-{arch}" for system in ("linux", "windows", "darwin") for arch in ("amd64", "arm64"))
SHA256 = re.compile("[0-9a-f]{64}")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as binary:
        for chunk in iter(lambda: binary.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def manifest_path(binary):
    return binary.with_name(binary.name + ".relay-history.json")


def history_hashes(manifest, platform):
    current = manifest.get("current_sha256")
    previous = manifest.get("previous_sha256")
    if not isinstance(current, str) or not SHA256.fullmatch(current):
        raise ValueError(f"invalid published digest for {platform}")
    if not isinstance(previous, list) or not all(isinstance(s, str) and SHA256.fullmatch(s) for s in previous):
        raise ValueError(f"invalid predecessor list for {platform}")
    return [current, *previous]


def load_baseline(path):
    baseline = json.loads(path.read_text(encoding="utf-8"))
    platforms = baseline["platforms"]
    if set(platforms) != set(PLATFORMS):
        raise ValueError("published baseline must include all six CLI platforms")
    return {platform: history_hashes(manifest, platform) for platform, manifest in platforms.items()}


def prepare(current_dir, previous_dir, baseline=None):
    if not current_dir.is_dir() or (previous_dir is not None and not previous_dir.is_dir()):
        raise ValueError("each supplied path must be a published cli directory")
    count = 0
    for platform in PLATFORMS:
        relative = Path(platform) / ("multica.exe" if platform.startswith("windows-") else "multica")
        binary = current_dir / relative
        if not binary.is_file():
            continue
        current = sha256(binary)
        previous = previous_dir / relative if previous_dir else None
        hashes = baseline[platform] if baseline is not None else []
        if previous and previous.is_file():
            prior = sha256(previous)
            hashes.append(prior)
            old_manifest = manifest_path(previous)
            if old_manifest.exists():
                manifest = json.loads(old_manifest.read_text(encoding="utf-8"))
                hashes = history_hashes(manifest, platform)
                if hashes[0] != prior:
                    raise ValueError(f"invalid predecessor manifest for {platform}")
        # On rollback, only releases older than the restored binary remain eligible.
        if current in hashes:
            hashes = hashes[hashes.index(current) + 1:]
        hashes = list(dict.fromkeys(hashes))
        payload = {"current_sha256": current, "previous_sha256": hashes}
        # Same-directory replacement keeps readers from seeing a partial history.
        with tempfile.NamedTemporaryFile(mode="w", dir=binary.parent, delete=False, encoding="utf-8") as out:
            json.dump(payload, out)
            out.write("\n")
        os.chmod(out.name, 0o644)
        os.replace(out.name, manifest_path(binary))
        count += 1
    if not count:
        raise ValueError("candidate cli directory contains no supported platform binaries")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current", required=True, type=Path, help="candidate image's cli directory")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--previous", type=Path, help="previously published image's cli directory")
    source.add_argument("--baseline", type=Path, help="versioned digests of the last published CLI and its predecessors")
    args = parser.parse_args()
    prepare(args.current, args.previous, load_baseline(args.baseline) if args.baseline else None)
