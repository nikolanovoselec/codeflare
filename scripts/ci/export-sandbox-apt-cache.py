#!/usr/bin/env python3
"""Copy APT's authenticated Ubuntu inputs into a file: repository.

Do not export APT state. On restore, APT authenticates this repository again
against the runner's own source configuration and keyring.
"""

import shlex
import shutil
import subprocess
import sys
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
        target = bundle / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(index.with_name(f"{prefix}_InRelease"), bundle / "dists" / path.parts[1] / "InRelease")
        # APT may recompress its local copy. The signed Release authenticates
        # the original uncompressed Packages bytes, not APT's local encoding.
        with target.open("wb") as out:
            subprocess.run(["/usr/lib/apt/apt-helper", "cat-file", str(index)], stdout=out, check=True)


if __name__ == "__main__":
    export_cache(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:])
