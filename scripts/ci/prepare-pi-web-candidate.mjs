// Run the production preparer with the candidate version in a disposable checkout.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { strictSemverUpgrade } from './semver-forward.mjs';

const [current, candidate] = process.argv.slice(2);
if (!strictSemverUpgrade(current, candidate)) throw new Error('Expected a newer Pi Web candidate');
const file = 'prepare-client.mjs';
const source = readFileSync(file, 'utf8');
const guard = version => `manifest.version !== '${version}'`;
const expected = guard(current);
if (source.split(expected).length !== 2) throw new Error('Pi Web preparer version guard drift');
writeFileSync(file, source.replace(expected, guard(candidate)));
const result = spawnSync(process.execPath, [file], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
