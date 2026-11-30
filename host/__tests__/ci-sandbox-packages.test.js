import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const installer = join(root, 'scripts/ci/install-approved-packet-packages.sh');
const compressedFixture = 'original Ubuntu Packages.xz fixture';
const indexDigest = createHash('sha256').update(compressedFixture).digest('hex');
const signedRelease = `Ubuntu InRelease fixture\nSHA256:\n ${indexDigest} ${compressedFixture.length} main/binary-amd64/Packages.xz\n-----BEGIN PGP SIGNATURE-----\n`;
const mirroredSource = 'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates noble-security\nComponents: main restricted universe multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n';

function withPackages(options, verify) {
  const temp = mkdtempSync(join(tmpdir(), 'codeflare-apt-'));
  const source = join(temp, options.legacy ? 'ubuntu.list' : 'ubuntu.sources');
  const marker = join(temp, 'installed');
  const cache = join(temp, 'cache');
  const requests = join(temp, 'requests');
  const index = join(temp, 'archive.ubuntu.com_ubuntu_dists_noble_main_binary-amd64_Packages');
  try {
    if (options.cache === 'populate') {
      writeFileSync(index, 'APT local index encoding\n');
      writeFileSync(join(temp, 'archive.ubuntu.com_ubuntu_dists_noble_InRelease'), signedRelease);
      const curl = join(temp, 'curl');
      writeFileSync(curl, `#!/bin/bash
set -eu
for arg in "$@"; do
  if [[ "$arg" == --output ]]; then capture=true; continue; fi
  if [[ "\${capture:-}" == true ]]; then output="$arg"; capture=false; fi
done
[[ "\${!#}" == 'https://archive.ubuntu.com/ubuntu/dists/noble/main/binary-amd64/by-hash/SHA256/${indexDigest}' ]]
printf '%s' '${compressedFixture}' > "$output"
`);
      chmodSync(curl, 0o755);
    }
    if (['hit', 'corrupt', 'incomplete'].includes(options.cache)) mkdirSync(join(cache, 'dists'), { recursive: true });
    if (options.cache === 'hit') writeFileSync(join(cache, 'dists/InRelease'), signedRelease);
    if (!options.sourceMissing) writeFileSync(source, options.source ?? mirroredSource);
    const sudo = join(temp, 'sudo');
    writeFileSync(sudo, '#!/bin/sh\nexec "$@"\n');
    chmodSync(sudo, 0o755);
    const apt = join(temp, 'apt-get');
    writeFileSync(apt, `#!/bin/bash
set -eu
source_seen=false
parts_disabled=false
command=''
archives=''
for arg in "$@"; do
  if [[ "$arg" == Dir::Etc::sourcelist=* ]]; then
    source_seen=true
    source_file="\${arg#Dir::Etc::sourcelist=}"
  fi
  if [[ "$arg" == 'Dir::Etc::sourceparts=-' ]]; then parts_disabled=true; fi
  if [[ "$arg" == Dir::Cache::archives=* ]]; then archives="\${arg#Dir::Cache::archives=}"; fi
  if [[ "$arg" == 'update' || "$arg" == 'install' || "$arg" == 'indextargets' ]]; then command="$arg"; fi
done
if [[ "$CACHE_KIND" == populate && "$command" == indextargets ]]; then
  printf '%s|https://archive.ubuntu.com/ubuntu/dists/noble/main/binary-amd64/Packages|main/binary-amd64/Packages\\n' "$PACKAGE_INDEX"
  exit 0
fi
if [[ "$CACHE_KIND" == populate && " $* " == *' --print-uris '* ]]; then
  for pkg in bubblewrap apparmor libapparmor1; do
    printf "'https://archive.ubuntu.com/ubuntu/pool/main/%s.deb' %s.deb 10 SHA256:fixture\\n" "$pkg" "$pkg"
  done
  exit 0
fi
if [[ "$CACHE_KIND" == populate && " $* " == *' --download-only '* ]]; then
  for pkg in bubblewrap apparmor libapparmor1; do printf '%s' "$pkg" > "$archives/$pkg.deb"; done
  exit 0
fi
if [[ ( "$source_seen" != true || "$parts_disabled" != true ) && "$THIRD_PARTY_BROKEN" == 1 ]]; then
  echo 'unrelated repository returned 403' >&2; exit 100
fi
if [[ "$source_seen" == true ]]; then
  cat "$source_file" > "$SOURCE_CAPTURE.$command"
  printf '%s' "$source_file" > "$SOURCE_CAPTURE.path"
  if grep -q '^URIs: file:' "$source_file"; then
    UPDATED_MARKER="$UPDATED_MARKER.offline"
    printf 'offline %s\\n' "$command" >> "$REQUESTS"
    if [[ "$CACHE_KIND" == corrupt && "$command" == update ]]; then
      echo 'Hash Sum mismatch' >&2; exit 100
    fi
    if [[ "$CACHE_KIND" == incomplete && "$command" == install ]]; then
      echo 'missing package archive' >&2; exit 100
    fi
    if [[ "$CACHE_KIND" == populate ]]; then
      bundle=$(sed -n 's/^URIs: file://p' "$source_file")
      [[ -s "$bundle/dists/noble/InRelease" && -s "$bundle/dists/noble/main/binary-amd64/Packages.xz" ]] || exit 100
      if [[ "$(sha256sum "$bundle/dists/noble/main/binary-amd64/Packages.xz" | cut -d ' ' -f 1)" != '${indexDigest}' ]]; then
        case "$TAMPER_PROBE" in
          accepted) ;;
          unrelated) echo 'Temporary APT state unavailable' >&2; exit 100 ;;
          *) echo 'Hash Sum mismatch' >&2; exit 100 ;;
        esac
      fi
      for pkg in bubblewrap apparmor libapparmor1; do [[ -s "$bundle/pool/main/$pkg.deb" ]] || exit 100; done
    fi
  else
    printf 'official %s\\n' "$command" >> "$REQUESTS"
  fi
fi
if [[ "$command" == update ]]; then
  rm -f "$UPDATED_MARKER"
  if [[ "$UBUNTU_BROKEN" == 1 ]]; then echo 'Ubuntu source unavailable' >&2; exit 100; fi
fi
if [[ "$command" == "$PRIMARY_FAILURE" && "$source_seen" == true ]] && grep -q 'https://archive.ubuntu.com/ubuntu/' "$source_file"; then
  echo "Primary archive failed during $command" >&2; exit 100
fi
if [[ "$command" == update ]]; then
  printf '%s' "\${source_file:-}" > "$UPDATED_MARKER"
fi
if [[ "$command" == install ]]; then
  if [[ ! -f "$UPDATED_MARKER" || "$(cat "$UPDATED_MARKER")" != "\${source_file:-}" ]]; then
    echo 'missing successful update for the install source' >&2; exit 100
  fi
  if [[ "$INSTALL_BROKEN" == 1 ]]; then echo 'bubblewrap unavailable' >&2; exit 100; fi
  [[ " $* " == *' bubblewrap apparmor '* ]] || exit 99
  if [[ "$CACHE_KIND" == hit ]] && grep -q '^URIs: file:' "$source_file"; then
    bundle=$(sed -n 's/^URIs: file://p' "$source_file")
    # Simulate an acquisition method consuming a file from its local input.
    rm -- "$bundle/dists/InRelease"
  fi
  printf 'bubblewrap apparmor' > "$INSTALLED_MARKER"
fi
`);
    chmodSync(apt, 0o755);
    const result = spawnSync('bash', [installer, source], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${temp}:${process.env.PATH}`, SOURCE_CAPTURE: join(temp, 'captured'),
        INSTALLED_MARKER: marker, UPDATED_MARKER: join(temp, 'updated'), RUNNER_ENVIRONMENT: options.runner ?? 'github-hosted',
        THIRD_PARTY_BROKEN: options.thirdPartyBroken ? '1' : '0',
        UBUNTU_BROKEN: options.ubuntuBroken ? '1' : '0', INSTALL_BROKEN: options.installBroken ? '1' : '0',
        PRIMARY_FAILURE: options.primaryFailure ?? '', SANDBOX_APT_CACHE_DIR: options.cache ? cache : '',
        SANDBOX_APT_CACHE_WRITE: options.cache === 'populate' ? '1' : '', CACHE_KIND: options.cache ?? '',
        PACKAGE_INDEX: index, REQUESTS: requests, TAMPER_PROBE: options.tamperProbe ?? '' },
    });
    const captured = (command) => existsSync(join(temp, `captured.${command}`))
      ? readFileSync(join(temp, `captured.${command}`), 'utf8') : null;
    verify({ result, installed: existsSync(marker) ? readFileSync(marker, 'utf8') : null,
      updateSource: captured('update'), installSource: captured('install'),
      originalSource: existsSync(source) ? readFileSync(source, 'utf8') : null,
      routedPath: captured('path'), requests: existsSync(requests) ? readFileSync(requests, 'utf8').trim().split('\n') : [],
      cachePublished: existsSync(cache), cached: path => readFileSync(join(cache, path), 'utf8') });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

describe('approved-packet sandbox package prerequisites', () => {
  it('installs from official Ubuntu sources when an unrelated GitHub-hosted repository is forbidden', () => {
    withPackages({ thirdPartyBroken: true }, ({ result, installed, updateSource, installSource, originalSource, routedPath }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(installed, 'bubblewrap apparmor');
      // Apt source format is a contract: retain suites, components and Signed-By.
      const expected = mirroredSource.replace('mirror+file:/etc/apt/apt-mirrors.txt', 'https://archive.ubuntu.com/ubuntu/');
      assert.equal(updateSource, expected);
      assert.equal(installSource, expected);
      assert.equal(originalSource, mirroredSource);
      assert.ok(routedPath.endsWith('.sources'));
      assert.equal(existsSync(routedPath), false, 'temporary source is removed');
    });
  });

  it('routes legacy runner sources directly while preserving signed-by and security sources', () => {
    for (const uri of ['mirror+file:/etc/apt/apt-mirrors.txt', 'http://azure.archive.ubuntu.com/ubuntu/']) {
      const source = `deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${uri} jammy main universe\ndeb https://security.ubuntu.com/ubuntu/ jammy-security main universe\n`;
      withPackages({ legacy: true, source }, ({ result, installed, updateSource, installSource, originalSource, routedPath }) => {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(installed, 'bubblewrap apparmor');
        assert.equal(updateSource, source.replace(uri, 'https://archive.ubuntu.com/ubuntu/'));
        assert.equal(installSource, updateSource);
        assert.equal(originalSource, source);
        assert.ok(routedPath.endsWith('.list'));
        assert.equal(existsSync(routedPath), false);
      });
    }
  });

  for (const primaryFailure of ['update', 'install']) {
    it(`installs both sandbox packages from the signed Azure Ubuntu source when the primary ${primaryFailure} fails`, () => {
      withPackages({ primaryFailure }, ({ result, installed, updateSource, installSource, originalSource }) => {
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stderr, new RegExp(`Primary archive failed during ${primaryFailure}`));
        assert.equal(installed, 'bubblewrap apparmor');
        assert.equal(updateSource, mirroredSource.replace('mirror+file:/etc/apt/apt-mirrors.txt', 'https://azure.archive.ubuntu.com/ubuntu/'));
        assert.equal(installSource, updateSource);
        assert.equal(originalSource, mirroredSource);
      });
    });
  }

  it('installs an authenticated cache hit with only file sources', () => {
    withPackages({ cache: 'hit' }, ({ result, installed, updateSource, installSource, requests, cached }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.deepEqual(requests, ['offline update', 'offline install']);
      assert.match(updateSource, /^URIs: file:\/tmp\//m);
      assert.match(updateSource, /^Signed-By: \/usr\/share\/keyrings\/ubuntu-archive-keyring.gpg$/m);
      assert.equal(installSource, updateSource);
      assert.equal(cached('dists/InRelease'), signedRelease);
    });
  });

  it('uses only official sources on a cold cache miss', () => {
    withPackages({ cache: 'miss' }, ({ result, installed, requests }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.deepEqual(requests, ['official update', 'official install']);
    });
  });

  it('publishes the signed index and complete requested package closure only after an offline install', () => {
    withPackages({ cache: 'populate' }, ({ result, installed, requests, cached }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.deepEqual(requests, ['official update', 'offline update', 'offline update', 'offline install']);
      assert.match(result.stdout, /APT rejected a tampered Ubuntu package index before installation/);
      assert.equal(cached('dists/noble/InRelease'), signedRelease);
      assert.equal(cached('dists/noble/main/binary-amd64/Packages.xz'), compressedFixture);
      for (const pkg of ['bubblewrap', 'apparmor', 'libapparmor1']) assert.equal(cached(`pool/main/${pkg}.deb`), pkg);
    });
  });

  for (const [tamperProbe, outcome] of [
    ['accepted', 'accepts the tampered index'],
    ['unrelated', 'fails the tamper probe for an unrelated reason'],
  ]) {
    it(`uses the official source without publishing when APT ${outcome}`, () => {
      withPackages({ cache: 'populate', tamperProbe }, ({ result, installed, requests, cachePublished }) => {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(installed, 'bubblewrap apparmor');
        assert.deepEqual(requests, ['official update', 'offline update', 'official install']);
        assert.equal(cachePublished, false);
      });
    });
  }

  it('recovers from an incomplete cached package closure through an official source', () => {
    withPackages({ cache: 'incomplete' }, ({ result, installed, requests }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /missing package archive/);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.deepEqual(requests, ['offline update', 'offline install', 'official update', 'official install']);
    });
  });

  it('rejects corrupt cached metadata before installing and recovers from an official source', () => {
    withPackages({ cache: 'corrupt' }, ({ result, installed, requests }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Hash Sum mismatch/);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.deepEqual(requests, ['offline update', 'official update', 'official install']);
    });
  });

  it('fails closed when the official Ubuntu source configuration is missing', () => {
    withPackages({ sourceMissing: true }, ({ result, installed }) => {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /official Ubuntu apt source unavailable/);
      assert.equal(installed, null);
    });
  });

  it('fails closed when the required Ubuntu source is unavailable', () => {
    withPackages({ ubuntuBroken: true }, ({ result, installed }) => {
      assert.equal(result.status, 100);
      assert.match(result.stderr, /Ubuntu source unavailable/);
      assert.equal(installed, null);
    });
  });

  it('fails closed when the sandbox packages cannot be installed', () => {
    withPackages({ installBroken: true }, ({ result, installed }) => {
      assert.equal(result.status, 100);
      assert.match(result.stderr, /bubblewrap unavailable/);
      assert.equal(installed, null);
    });
  });

  it('preserves the custom runner package-source policy', () => {
    withPackages({ runner: 'self-hosted' }, ({ result, installed, updateSource, installSource, originalSource }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(installed, 'bubblewrap apparmor');
      assert.equal(updateSource, null);
      assert.equal(installSource, null);
      assert.equal(originalSource, mirroredSource);
    });
    withPackages({ runner: 'self-hosted', thirdPartyBroken: true }, ({ result, installed }) => {
      assert.equal(result.status, 100);
      assert.match(result.stderr, /unrelated repository returned 403/);
      assert.equal(installed, null);
    });
  });
});
