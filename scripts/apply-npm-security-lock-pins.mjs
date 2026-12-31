#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BRACE_EXPANSION_5_1_6 = Object.freeze({
  version: "5.1.6",
  resolved: "https://registry.npmjs.org/brace-expansion/-/brace-expansion-5.1.6.tgz",
  integrity: "sha512-5lEFQ+l0ycwynRkc7f9Cny32Pe2tmBvE2G7qtlXR+bFo270j9N0v5pUDuJQDzbzFPwVjEEijs70FMeAnv4bsSw==",
  license: "MIT",
  engines: {
    node: "20 || >=22"
  },
  dependencies: {
    "balanced-match": "^4.0.2"
  }
});

const DOMPURIFY_3_5_1 = Object.freeze({
  version: "3.5.1",
  resolved: "https://registry.npmjs.org/dompurify/-/dompurify-3.5.1.tgz",
  integrity: "sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==",
  license: "(MPL-2.0 OR Apache-2.0)",
  optionalDependencies: { "@types/trusted-types": "^2.0.7" }
});

const MINIMATCH_11_0_31 = Object.freeze({
  version: "11.0.31",
  resolved: "https://registry.npmjs.org/minimatch/-/minimatch-11.0.31.tgz",
  integrity: "sha512-0VVQGntbs5RFfnaw6ANgBB/l2Vxwxah4TK+yhXnTkpSpnQiBksd+msHqiZj3qhn3iTwZpFWTXZPfnOQCMTtcfA==",
  license: "BlueOak-1.0.0",
  dependencies: {
    "@isaacs/nonrecursive-glob-match": "^1.1.14",
    "brace-expansion": "^5.1.6"
  },
  engines: { node: "20 || >=22" },
  funding: { url: "https://github.com/sponsors/isaacs" }
});

const NONRECURSIVE_GLOB_MATCH_1_1_14 = Object.freeze({
  version: "1.1.14",
  resolved: "https://registry.npmjs.org/@isaacs/nonrecursive-glob-match/-/nonrecursive-glob-match-1.1.14.tgz",
  integrity: "sha512-eqjzNmPw1AyLqUOgS+CPLPCYk05vmZ1yXZeUg+Mv0Fg2YTCtPWVT87/Mf9Ybmhdvp4MSpUQofsme45w6pj+p9Q==",
  license: "BlueOak-1.0.0"
});

const UNDICI_7_30_5 = Object.freeze({
  version: "7.30.5",
  resolved: "https://registry.npmjs.org/undici/-/undici-7.30.5.tgz",
  integrity: "sha512-i3Q7zyqV+qOwVSWUtILr0mXTQt0oUevFobbyCKiQ2MZKgYufbel4+RtdTcfvFt89g0kIaLkTzuYsNZNrUNnwHA==",
  license: "MIT",
  engines: {
    node: ">=20.18.1"
  }
});

const UNDICI_8_14_1 = Object.freeze({
  version: "8.14.1",
  resolved: "https://registry.npmjs.org/undici/-/undici-8.14.1.tgz",
  integrity: "sha512-mZ8eZekRw1Cv94xAigmXNwZJqvLz8VSt4w61TYkf61twqjTMog818vNzOIbnnuUeyWE5VrKQHG3607WVwRHEGQ==",
  license: "MIT",
  engines: {
    node: ">=22.19.0"
  }
});

const IP_ADDRESS_10_7_8 = Object.freeze({
  version: "10.7.8",
  resolved: "https://registry.npmjs.org/ip-address/-/ip-address-10.7.8.tgz",
  integrity: "sha512-+8FnKCMojco38ZaIPeXH3tuGvPugGeu9qn3047/yst8m7wfd4B9H4rXTi9rD3hRTIQqYEj8EAea0MpBHR0m6Lg==",
  license: "MIT",
  engines: {
    node: ">= 12"
  }
});

// Pi's published shrinkwrap omits these nested registry integrities. Keep the
// independently reviewed npm dist values here so every committed production
// lock remains complete after deterministic regeneration.
const REVIEWED_SHRINKWRAP_INTEGRITIES = new Map([
  ['@earendil-works/pi-client@0.84.1', 'sha512-/V5hGHE4Zq+jG0GtwIB9PyBUOGd6gBLZ7lkQYFKchKnxYHeH3rmWC5xw4kpnZKKBuBuFTdLVbU9vEjlAGMMb2A=='],
  ['@earendil-works/pi-protocol@0.84.1', 'sha512-Ox1pciyeSPGEEUcxvR0/dJcrY7C6hrEGA8y71rOsvSIUlXN1Cbp/be/eoL71OGDBk5O97TeQPfWN6Ju/2Ehjww=='],
]);

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function main() {
  const lockPath = resolve(process.argv[2] ?? 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  if (!lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) {
    throw new Error(`${lockPath} must contain a packages object`);
  }

  const hasMinimatch11 = Object.entries(lock.packages).some(([path, metadata]) =>
    /(?:^|\/)node_modules\/minimatch$/.test(path) && metadata?.version?.startsWith('11.'));
  let changed = false;
  for (const [packagePath, metadata] of Object.entries(lock.packages)) {
    if (!metadata?.version) continue;

    let securityPin;
    if (packagePath === 'node_modules/brace-expansion' || packagePath.endsWith('/node_modules/brace-expansion')) {
      securityPin = BRACE_EXPANSION_5_1_6;
    } else if (/(?:^|\/)node_modules\/dompurify$/.test(packagePath) && metadata.version.startsWith('3.')) {
      securityPin = DOMPURIFY_3_5_1;
    } else if (/(?:^|\/)node_modules\/minimatch$/.test(packagePath) && metadata.version.startsWith('11.')) {
      securityPin = MINIMATCH_11_0_31;
    } else if (hasMinimatch11 && /(?:^|\/)node_modules\/@isaacs\/nonrecursive-glob-match$/.test(packagePath) && metadata.version.startsWith('1.')) {
      securityPin = NONRECURSIVE_GLOB_MATCH_1_1_14;
    } else if (packagePath === 'node_modules/undici' || packagePath.endsWith('/node_modules/undici')) {
      if (metadata.version.startsWith('7.')) securityPin = UNDICI_7_30_5;
      if (metadata.version.startsWith('8.')) securityPin = UNDICI_8_14_1;
    } else if (packagePath === 'node_modules/ip-address' || packagePath.endsWith('/node_modules/ip-address')) {
      if (metadata.version.startsWith('10.')) securityPin = IP_ADDRESS_10_7_8;
    }

    if (!securityPin || compareVersions(metadata.version, securityPin.version) >= 0) continue;
    lock.packages[packagePath] = { ...securityPin, ...(metadata.dev === true ? { dev: true } : {}) };
    changed = true;
  }

  const packageName = (packagePath) => packagePath.slice(packagePath.lastIndexOf('node_modules/') + 13);
  const committedIntegrity = new Map(REVIEWED_SHRINKWRAP_INTEGRITIES);
  for (const [packagePath, metadata] of Object.entries(lock.packages)) {
    if (!packagePath || !metadata?.version || !metadata.integrity) continue;
    committedIntegrity.set(`${packageName(packagePath)}@${metadata.version}`, metadata.integrity);
  }
  for (const [packagePath, metadata] of Object.entries(lock.packages)) {
    if (!packagePath || !metadata?.version || metadata.integrity || metadata.link) continue;
    const integrity = committedIntegrity.get(`${packageName(packagePath)}@${metadata.version}`);
    if (!integrity) continue;
    lock.packages[packagePath] = { ...metadata, integrity };
    changed = true;
  }

  if (changed) writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
