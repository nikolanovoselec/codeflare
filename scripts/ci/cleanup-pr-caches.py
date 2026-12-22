"""Delete obsolete Actions caches by ID, never by key across refs."""

from collections import defaultdict
from functools import cache
from hashlib import sha256
import json
import os
import re
import subprocess


REPO = 'repos/' + os.environ['GITHUB_REPOSITORY']
PI = 'preseed/agents/pi/package-lock.json'
INPUTS = {
    'root': ('package-lock.json',),
    'fuzz-root': ('package-lock.json',),
    'fuzz-web-ui': ('web-ui/package-lock.json',),
    'fuzz-host': ('host/package-lock.json',),
    'audit-yaml': ('package-lock.json',),
    'chrome-sdk': ('preseed/npm-tools/package-lock.json',),
    'impeccable-source': ('scripts/ci/impeccable-engine-source.py',),
    'rclone-source': ('scripts/ci/rclone-bookkeeping-source.py',),
    'host-root': ('package-lock.json',),
    'workflow-audit': ('package-lock.json',),
    'webui': ('web-ui/package-lock.json',),
    'host': ('host/package-lock.json',),
    'host-pi-inference': (PI,),
    'pi-prompt-npm': (PI,),
    # hashFiles consumes the two explicit paths in the action's argument order.
    'pi-web-npm': (PI, 'image/pi-web/package-lock.json'),
    'landing': ('landing/package-lock.json',),
    'browser-ide': ('openvscode/agent-sidebar/package-lock.json',),
    'graphify-pip': ('host/__fixtures__/graphify-compatibility.json',),
}


@cache
def branch_input(branch, path):
    return subprocess.check_output(['gh', 'api', '-H', 'Accept: application/vnd.github.raw+json',
                                    f'{REPO}/contents/{path}?ref={branch}'])


def obsolete_ids(pages):
    pulls = defaultdict(set)
    versions = defaultdict(lambda: defaultdict(set))
    for page in pages:
        for item in page['actions_caches']:
            ref, identity = item['ref'], item['id']
            if type(identity) is not int or identity < 1:
                raise ValueError('Invalid cache ID')
            pr = re.fullmatch(r'refs/pull/([1-9][0-9]*)/merge', ref)
            if pr:
                pulls[pr[1]].add(identity)
                continue
            if ref not in ('refs/heads/main', 'refs/heads/develop'):
                continue
            branch, key = ref.removeprefix('refs/heads/'), item['key']
            dep = re.fullmatch(r'([A-Za-z0-9]+-[A-Za-z0-9]+)-([a-z-]+)-([0-9a-f]{64})', key)
            tool = re.fullmatch(r'([A-Za-z0-9]+-[A-Za-z0-9]+)-(zizmor-|actionlint-|rclone-v)(\d+\.\d+\.\d+-[0-9a-f]{64})', key)
            dated = re.fullmatch(r'(trivy-db-v2)-(\d{4}-\d{2}-\d{2})', key) or re.fullmatch(
                r'(host-sandbox-apt-v2-[a-z0-9]+-[a-z0-9]+-[0-9.]+)-(\d{4}-W\d{2})', key)
            if dep and dep[2] in INPUTS:
                versions[branch, dep[1], dep[2]][dep[3]].add(identity)
            elif tool:
                family = tool[2].split('-')[0]
                versions[branch, tool[1], family][tool[3]].add(identity)
            elif dated:
                versions[branch, dated[1], None][dated[2]].add(identity)

    obsolete = set()
    for number, ids in pulls.items():
        pr = json.loads(subprocess.check_output(['gh', 'api', f'{REPO}/pulls/{number}']))
        if pr['state'] == 'closed':
            obsolete.update(ids)
    for (branch, _, family), entries in versions.items():
        if len(entries) < 2:
            continue
        # A rerun of an older SHA can produce the newest cache. Match hashFiles
        # against the branch inputs, and retain everything if no version matches.
        if family in INPUTS:
            digests = (sha256(branch_input(branch, path)).digest() for path in INPUTS[family])
            current = sha256(b''.join(digests)).hexdigest()
        elif family:
            pin = json.loads(branch_input(branch, '.github/workflow-tool-pins.json'))[family]
            current = f"{pin['version']}-{pin['sha256']}"
        else:
            current = max(entries)  # ISO day or week, within one branch and tool/platform
        if current in entries:
            for version, ids in entries.items():
                if version != current:
                    obsolete.update(ids)
    return sorted(obsolete)


if __name__ == '__main__':
    # Snapshot all pages and finish all lookups before deletion shifts page boundaries.
    pages = json.loads(subprocess.check_output([
        'gh', 'api', '--paginate', '--slurp', f'{REPO}/actions/caches?per_page=100']))
    ids = obsolete_ids(pages)
    for cache_id in ids:
        subprocess.run(['gh', 'api', '--method', 'DELETE', f'{REPO}/actions/caches/{cache_id}'], check=True)
    print(f'Removed {len(ids)} obsolete caches')
