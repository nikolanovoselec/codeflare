#!/usr/bin/env python3
"""Copy APT's authenticated Ubuntu inputs into a file: repository.

Do not export APT state. On restore, APT authenticates this repository again
against the runner's own source configuration and keyring.
"""

import hashlib
import re
import shlex
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit


OFFICIAL_HOSTS = {"archive.ubuntu.com", "azure.archive.ubuntu.com", "security.ubuntu.com"}
PACKAGES = ("bubblewrap", "apparmor")


def archive_path(uri):
    url = urlsplit(uri)
    path = PurePosixPath(unquote(url.path))
    if (url.scheme not in {"http", "https"} or url.netloc not in OFFICIAL_HOSTS
            or not path.is_relative_to("/ubuntu") or ".." in path.parts):
        raise ValueError("unexpected Ubuntu archive URI")
    return path.relative_to("/ubuntu")


def export_index(uri, target, release, key):
    metadata = release.read_text()
    sha256 = metadata.split("\nSHA256:\n", 1)[1].split("\n-----BEGIN PGP SIGNATURE-----", 1)[0]
    match = re.search(rf"^ ([0-9a-f]{{64}})\s+\d+\s+{re.escape(key)}\.xz$", sha256, re.MULTILINE)
    if not match:
        raise ValueError("Ubuntu Release does not advertise the compressed index")
    digest = match[1]
    # Fetch the immutable object selected by the authenticated Release, even
    # if the mirror publishes a newer Packages.xz during export.
    url = f"{uri.rsplit('/', 1)[0]}/by-hash/SHA256/{digest}"
    subprocess.run([
        "curl", "--fail", "--silent", "--show-error", "--connect-timeout", "5", "--max-time", "20",
        "--output", str(target), url,
    ], check=True, timeout=25)
    with target.open("rb") as index:
        if hashlib.file_digest(index, "sha256").hexdigest() != digest:
            raise ValueError("Compressed Ubuntu index does not match the signed Release")


def export_cache(bundle, archives, apt_options):
    apt = ["apt-get", *apt_options, "-o", f"Dir::Cache::archives={archives}"]
    install = ["--reinstall", "install", "-y", "--no-install-recommends", *PACKAGES]
    uris = subprocess.check_output([*apt, "--print-uris", *install], text=True)
    subprocess.run(["sudo", *apt, "--download-only", *install], check=True)
    for line in uris.splitlines():
        if not line.startswith("'"):
            continue
        uri, filename, *_ = shlex.split(line)
        path = archive_path(uri)
        if not path.is_relative_to("pool") or Path(filename).name != filename:
            raise ValueError("unexpected Ubuntu package path")
        target = bundle / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(archives / filename, target)

    indexes = subprocess.check_output([
        *apt, "indextargets", "--format", "$(FILENAME)|$(URI)|$(METAKEY)", "Identifier: Packages",
    ], text=True)
    downloads = []
    for line in indexes.splitlines():
        filename, uri, key = line.split("|", 2)
        index = Path(filename)
        path = archive_path(uri)
        if not index.is_file():
            continue  # Optional architectures/components with no index on the mirror.
        if not path.is_relative_to("dists") or path.parts[2:] != PurePosixPath(key).parts:
            raise ValueError("unexpected Ubuntu package index path")
        encoded_key = "_" + key.replace("/", "_")
        prefix, sep, suffix = index.name.rpartition(encoded_key)
        if not sep or (suffix and not suffix.startswith(".")):
            raise ValueError("unexpected APT list filename")
        target = bundle / path.with_suffix(".xz")
        target.parent.mkdir(parents=True, exist_ok=True)
        release = bundle / "dists" / path.parts[1] / "InRelease"
        shutil.copyfile(index.with_name(f"{prefix}_InRelease"), release)
        downloads.append((uri, target, release, key))
    with ThreadPoolExecutor(max_workers=4) as pool:
        for pending in [pool.submit(export_index, *args) for args in downloads]:
            pending.result()


if __name__ == "__main__":
    export_cache(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:])
