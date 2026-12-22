"""Keep only verified download bytes; never reuse extracted or patched trees."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.request


def read_archive(url: str, digest: str, limit: int) -> bytes:
    directory = os.environ.get('CI_ARCHIVE_DIR')
    path = Path(directory) / digest if directory else None
    hit = path is not None and path.is_file()
    with path.open('rb') if hit else urllib.request.urlopen(url, timeout=20) as source:
        data = source.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Source archive exceeds the CI bound')
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Source archive digest mismatch')
    if path and not hit:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return data


def locked_package(name: str) -> None:
    root, section = {
        'yaml': (Path('.'), 'devDependencies'),
        'chrome-devtools-mcp': (Path('preseed/npm-tools'), 'dependencies'),
    }[name]
    version = json.loads((root / 'package.json').read_text())[section][name]
    locked = json.loads((root / 'package-lock.json').read_text())['packages']['node_modules/' + name]
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or locked['version'] != version:
        raise ValueError(f'{name} pin and lock disagree')
    directory = Path(os.environ['CI_ARCHIVE_DIR'])
    archive = directory / f'{name}.tgz'
    if not archive.is_file():
        directory.mkdir(parents=True, exist_ok=True)
        subprocess.run(['npm', 'pack', '--ignore-scripts', '--prefer-offline', '--pack-destination',
                        str(directory), f'{name}@{version}'], check=True)
        (directory / f'{name}-{version}.tgz').rename(archive)
    with archive.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha512').digest()
    if 'sha512-' + base64.b64encode(digest).decode('ascii') != locked['integrity']:
        raise ValueError(f'{name} archive digest mismatch')


if __name__ == '__main__':
    locked_package(sys.argv[1])
