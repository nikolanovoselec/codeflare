// The offline drift smoke prepares a disposable fixture only. Shadow Pins adds
// --qualify and must exercise that same installation with the checkout's plugin.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { strictSemverUpgrade } from './semver-forward.mjs';

const [current, candidate, mode] = process.argv.slice(2);
const required = ['reader-390', 'reader-800', 'interrupted', 'hidden-390', 'mixed-390', 'hidden-480', 'mixed-480',
  'questionnaire-entrance', 'questionnaire-handoff', 'questionnaire-dismissal', 'tasks-1198', 'tasks-390'];

function checkExit(result) {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`child exited with ${result.signal ?? result.status}`);
}

let phase = 'candidate selection';
try {
  if (!strictSemverUpgrade(current, candidate)) throw new Error('Expected a newer Pi Web candidate');
  if (!['--prepare-only', '--qualify'].includes(mode) || process.argv.length !== 5) {
    throw new Error('Expected explicit --prepare-only or --qualify');
  }
  if (mode === '--qualify' && realpathSync('.') !== realpathSync(new URL('../../image/pi-web/', import.meta.url))) {
    throw new Error('Browser and preparer must use the same Pi Web checkout');
  }
  phase = 'client preparation';
  const source = readFileSync('prepare-client.mjs', 'utf8');
  const guard = version => `manifest.version !== '${version}'`;
  if (source.split(guard(current)).length !== 2) throw new Error('Pi Web preparer version guard drift');
  // An ES module on stdin resolves relative URLs from cwd, without ever
  // overwriting the checked-in production guard (even on signal or failure).
  checkExit(spawnSync(process.execPath, ['--input-type=module'], {
    input: source.replace(guard(current), guard(candidate)), stdio: ['pipe', 'inherit', 'inherit'],
  }));
  if (mode === '--qualify') {
    phase = 'browser setup';
    accessSync(process.env.CI_CHROMIUM_EXECUTABLE, constants.X_OK);
    phase = 'mounted browser scenarios';
    const smoke = fileURLToPath(new URL('./smoke-pi-web-system-rows.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [smoke, mode], {
      cwd: new URL('../../', import.meta.url), stdio: ['ignore', 'inherit', 'inherit', 'pipe'], encoding: 'utf8',
    });
    checkExit(result);
    // Never infer success from logs or from a zero exit with no assertions.
    if (!result.output[3]) throw new Error('No completed browser checks');
    const { version, checks } = JSON.parse(result.output[3]);
    if (version !== candidate) throw new Error(`Wrong installed version: ${version}`);
    const missing = required.filter(name => !Array.isArray(checks) || !checks.includes(name));
    if (missing.length) throw new Error(`Incomplete mounted checks: ${missing.join(', ')}`);
    console.log(`Pi Web mounted qualification passed: ${candidate} (${required.join(', ')})`);
  }
} catch (error) {
  console.error(`Pi Web ${candidate} failed during ${phase}: ${error.message}`);
  process.exitCode = 1;
}
