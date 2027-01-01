import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

it('packages the three independent safe-check locks, helpers and actionlint bridge from the qualified checkout', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const checks = '/opt/codeflare/safe-checks';
  const bridge = '/opt/codeflare/oxlint';
  const modules = readdirSync('/codeflare/image/safe-checks').filter(name => name.endsWith('.mjs'));
  assert.ok(modules.includes('provision.mjs'), 'safe-check provisioner must be available offline');
  assert.deepEqual(readdirSync(checks).sort(),
    [...modules, 'backend-lock.json', 'ui-lock.json', 'lint-lock.json', 'workflow-tool-pins.json'].sort());
  for (const [source, installed] of [
    ['package-lock.json', `${checks}/backend-lock.json`],
    ['web-ui/package-lock.json', `${checks}/ui-lock.json`],
    ['image/oxlint/package-lock.json', `${checks}/lint-lock.json`],
    ['.github/workflow-tool-pins.json', `${checks}/workflow-tool-pins.json`],
    ...modules.map(name => [`image/safe-checks/${name}`, `${checks}/${name}`]),
    ...['.github/workflow-tool-pins.json', 'scripts/ci/actionlint-input.mjs', 'scripts/ci/workflow-tool-pins.mjs']
      .map(path => [path, `${bridge}/${path}`]),
  ]) {
    assert.ok(readFileSync(installed).equals(readFileSync(join('/codeflare', source))), `${installed} differs from ${source}`);
  }
});

it('projects workflow targets through the packaged bridge without a standalone YAML install', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, async () => {
  const { actionlintInput } = await import('/opt/codeflare/oxlint/scripts/ci/actionlint-input.mjs');
  const pins = JSON.parse(readFileSync('/opt/codeflare/oxlint/.github/workflow-tool-pins.json', 'utf8'));
  const workflow = 'jobs:\n  check:\n    uses: $/.github/workflows/check.yml\n';
  assert.equal(actionlintInput(workflow, pins.actionlint.version), workflow.replace('$/', './'));
});

it('loads the packaged Pi Web chrome as a standalone browser module', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1' || !process.env.CODEFLARE_CODING_AGENTS?.split(',').includes('pi'),
}, async t => {
  // Loading beside the source modules would also pass if an unbundled COPY overwrote the build output.
  const root = mkdtempSync(join(tmpdir(), 'image-chrome-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'chrome.mjs');
  writeFileSync(entry, readFileSync('/opt/codeflare/pi-web/codeflare-chrome/browser/index.js'));
  const { default: plugin } = await import(entry);
  assert.equal(typeof plugin.activate, 'function');
});

it('renders SVG and converts PNG to JPEG offline with bundled tools', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'image-tools-'));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout;
  };
  try {
    writeFileSync(join(root, 'input.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="#ff0000"/></svg>');
    run('rsvg-convert', ['input.svg', '-o', 'output.png']);
    run('convert', ['output.png', 'output.jpg']);
    run('python3', ['-c', `from PIL import Image, ImageFont
png = Image.open('output.png')
assert png.format == 'PNG' and png.size == (32, 24)
assert png.convert('RGB').getpixel((16, 12)) == (255, 0, 0)
jpg = Image.open('output.jpg')
assert jpg.format == 'JPEG' and jpg.size == (32, 24)
r, g, b = jpg.convert('RGB').getpixel((16, 12))
assert r > 240 and g < 15 and b < 15
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 16)
assert font.getbbox('Letterbox')[2] > 0
`]);
    run('python3', ['-m', 'venv', 'venv']);
    run(join(root, 'venv/bin/python'), ['-m', 'pip', '--version']);
    run('python3', ['-m', 'pip', '--version']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('APT schedules repository index downloads exclusively over HTTPS', {
  skip: process.env.CODEFLARE_IMAGE_TEST !== '1',
}, () => {
  const result = spawnSync('apt-get', ['--print-uris', 'update'], {
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const uris = [...result.stdout.matchAll(/^'([^']+)'/gm)].map((match) => new URL(match[1]));
  assert.ok(uris.length > 0);
  for (const uri of uris) assert.equal(uri.protocol, 'https:');
});
