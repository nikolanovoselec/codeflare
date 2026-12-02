#!/usr/bin/env python3
"""Collect digest-verified JSON suite reports from this workflow run only."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest
import json
from pathlib import Path
import re
from shutil import copyfileobj
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


SUITE_ARTIFACT = re.compile(r"(?:backend-[a-z0-9-]+|frontend-[a-z0-9-]+|landing|browser-ide)")


def collect(repo, run_id, destination):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo) or not re.fullmatch(r"[1-9][0-9]*", run_id):
        raise ValueError("Invalid repository or workflow run")
    response = subprocess.check_output([
        "gh", "api", "--paginate", "--slurp",
        f"repos/{repo}/actions/runs/{run_id}/artifacts?per_page=100",
    ])
    artifacts = {}
    for page in json.loads(response):
        for artifact in page["artifacts"]:
            name = artifact["name"]
            if artifact["expired"] or not SUITE_ARTIFACT.fullmatch(name):
                continue
            artifact_id, digest = artifact["id"], artifact["digest"]
            if (name in artifacts or type(artifact_id) is not int or artifact_id < 1
                    or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest or "")):
                raise ValueError(f"Invalid or duplicate suite artifact: {name}")
            artifacts[name] = (artifact_id, digest)

    with TemporaryDirectory(prefix="suite-download-", dir=destination.parent) as temp:
        scratch = Path(temp)
        reports = scratch / "reports"
        reports.mkdir()

        def download(item):
            name, (artifact_id, expected) = item
            archive = scratch / f"{name}.zip"
            with archive.open("wb") as output:
                result = subprocess.run([
                    "gh", "api", f"repos/{repo}/actions/artifacts/{artifact_id}/zip",
                ], stdout=output, stderr=subprocess.DEVNULL, check=False)
            if result.returncode:
                raise ValueError(f"Could not download suite artifact: {name}")
            with archive.open("rb") as downloaded:
                actual = "sha256:" + file_digest(downloaded, "sha256").hexdigest()
            if actual != expected:
                raise ValueError(f"Suite artifact digest mismatch: {name}")
            # Never extract arbitrary paths, logs or coverage into the report tree.
            filename = f"{name}.json"
            folder = reports / name
            folder.mkdir()
            with ZipFile(archive) as zipped:
                matches = [entry for entry in zipped.infolist() if entry.filename == filename]
                if len(matches) != 1:
                    raise ValueError(f"Expected one suite report in artifact: {name}")
                with zipped.open(matches[0]) as source, (folder / filename).open("xb") as output:
                    copyfileobj(source, output)

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(download, artifacts.items()))
        reports.rename(destination)
    print(f"Collected {len(artifacts)} digest-verified suite reports")


if __name__ == "__main__":
    collect(sys.argv[1], sys.argv[2], Path(sys.argv[3]))
