import { describe, expect, it } from 'vitest';
import { LOCAL_BUILD_BYPASS, localBuildBlockReason } from '../../../preseed/agents/pi/extensions/guard-helpers';

const noBypass = { existsSync: () => false, unlinkSync: () => {} };

const guardedExecutionRegressions = [
  ...['npm', 'pnpm', 'yarn', 'bun'].flatMap((manager) =>
    ['build', 'test', 'lint', 'typecheck', 'dev'].flatMap((script) => [
      `${manager} run ${script}:ci`,
      `${manager} ${script}:ci`,
    ])),
  'yarn vitest --run',
  'pnpm dlx vitest --run',
  'bun x vitest --run',
  'npm run test-node',
  'node --test',
  'node --test host/__tests__/example.test.js',
  'node --no-warnings --test host/__tests__/example.test.js',
  'node --import bootstrap.mjs --test host/__tests__/example.test.js',
  'node --test host/__tests__/example.test.js -e ignored',
  'node --test host/__tests__/example.test.js --eval ignored',
  '/usr/bin/node --test host/__tests__/example.test.js',
  "bash -lc 'node --test host/__tests__/example.test.js'",
  'pnpm run build.production',
  'node node_modules/vitest/vitest.mjs --run',
  '/usr/bin/node /repo/node_modules/vitest/vitest.mjs --run',
  'node --no-warnings node_modules/vitest/vitest.mjs --run',
  'node --import bootstrap.mjs node_modules/vitest/vitest.mjs --run',
  'node --require bootstrap.cjs node_modules/vitest/vitest.mjs --run',
  'node node_modules/typescript/bin/tsc --noEmit',
  'node node_modules/eslint/bin/eslint.js src',
  'node node_modules/prettier/bin/prettier.cjs --check .',
  'python /repo/bin/pytest.py tests',
  'python3 -m pytest tests',
  'python3 -W ignore /repo/bin/pytest.py tests',
  "bash -lc 'yarn test:unit'",
  "git -c 'alias.check=!node node_modules/vitest/vitest.mjs --run' check",
  "git -C /repo -calias.check='!yarn lint:ci' check",
];

// In-memory filesystem only: these tests never touch the user's real sentinel.
function bypassFs(consumable = true) {
  const files = new Set([LOCAL_BUILD_BYPASS]);
  return {
    files,
    existsSync: (path: string) => files.has(path),
    unlinkSync: (path: string) => {
      if (!consumable) throw new Error('permission denied');
      files.delete(path);
    },
  };
}

// REQ-AGENT-052 AC1: current ownership; historical test title unchanged.
describe('REQ-AGENT-052 AC4: Pi local-build guard classifies execution, not staged filenames', () => {
  it.each([
    'git add vitest.node.config.ts sdd/spec/changes.md',
    'git -C /home/user/workspace/codeflare add vitest.node.config.ts sdd/spec/changes.md',
    "cd /home/user/workspace/codeflare && git ls-files 'host/__tests__/*oxlint*' 'host/__tests__/*shadow*' 'host/__tests__/*npm-tool*'",
    'cd /home/user/workspace/codeflare/image/oxlint && npm install --package-lock-only --ignore-scripts --no-audit --no-fund',
    "git show HEAD:image/oxlint/package.json",
    "printf '%s' 'oxlint vitest tsc'",
    "const packages = ['oxlint', 'vitest', 'typescript']; for (const name of packages) { console.log(await (await fetch('https://registry.npmjs.org/' + name + '/latest')).json()); }",
    "const packages = [ 'oxlint', 'vitest', 'tsc' ]; console.log(packages);",
    "const packages = ['@biomejs/biome', 'eslint', 'prettier']; console.log(packages);",
    "cat <<'EOF'\nnpx vitest --run\nEOF",
    'git add -- test:ci node_modules/vitest/vitest.mjs bin/pytest.py',
    'cd /repo/node_modules/vitest && git status --short',
    "const packages = ['vitest.mjs', 'pytest.py', 'test:ci']; console.log(packages);",
    'node metadata.js vitest.mjs test:ci',
    'node metadata.js --test',
    'node metadata.js --eval "npm test"',
    'node -- metadata.js -e "npm test"',
    'node -- metadata.js --test',
    'node -- --test',
    'node - --test',
    'node - -e "npm test"',
    "printf '%s' 'node --test'",
    'git add -- node--test.md',
    'python3 metadata.py pytest.py',
  ])('allows inert runner names without consuming an override: %s', (command) => {
    const fs = bypassFs();
    expect(localBuildBlockReason(command, noBypass)).toBeUndefined();
    expect(localBuildBlockReason(command, fs)).toBeUndefined();
    expect(fs.files.has(LOCAL_BUILD_BYPASS)).toBe(true);
  });

  it.each([
    ...guardedExecutionRegressions,
    'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs vitest src/one.test.ts | tail -40',
    'npx vitest --run', 'npm test', 'npm run build', 'pnpm run lint', 'yarn typecheck', 'bun test',
    "git -c 'alias.check=!npm test' check",
    "git -C /repo -calias.check='!npm test' check",
    '/repo/node_modules/.bin/oxlint src',
    'cd /repo/image/oxlint && npx --no-install oxlint .',
    'npx -p vitest vitest --run',
    'npm exec -- vitest --run',
    'npx unknown-wrapper npm test',
    'git add vitest.node.config.ts && npx vitest --run',
    'git ls-files "$(npx vitest --run)"',
    'git add "$(npx vitest --run)"',
    "printf '%s' \"$(npm test)\"",
    "bash -lc 'cd /repo && npm test'",
    "sh -c 'npx -y oxlint@1.66.0 .'",
    "npx --call 'npm test'",
    "npx --call='npm test'",
    'unknown-wrapper npm test',
    'unknown-wrapper --flag npx vitest --run',
    "unknown-wrapper 'npm test'",
    "node -e \"require('node:child_process').execSync('npm test')\"",
    "const { execFileSync } = require('node:child_process'); execFileSync('npx', ['vitest', '--run']);",
    'node --check app.js',
    'npx @biomejs/biome check .',
    'go test ./...', 'swift test', 'cargo test', 'wrangler dev',
  ])('blocks actual direct or nested execution: %s', (command) => {
    expect(localBuildBlockReason(command, noBypass)).toMatch(/Direct local builds\/tests/);
  });

  it.each([
    'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs unknown .',
    'cd /repo && node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs syntax app.js',
    'cd /repo && node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs vitest --tail=40 src/one.test.ts',
  ])('delegates standalone managed wrapper validation without consuming an override: %s', (command) => {
    const fs = bypassFs();
    expect(localBuildBlockReason(command, fs)).toBeUndefined();
    expect(fs.files.has(LOCAL_BUILD_BYPASS)).toBe(true);
  });

  it.each([
    'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs syntax app.js; echo done',
    'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs syntax app.js | cat',
    'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs syntax app.js > output',
    'cd /repo; node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs unknown .',
  ])('fails closed for unmanaged wrapper composition: %s', (command) => {
    expect(localBuildBlockReason(command, noBypass)).toMatch(/Direct local builds\/tests/);
  });
});

// REQ-AGENT-052 AC2: current ownership; historical test title unchanged.
describe('REQ-AGENT-052 AC5: user-only consume-on-use build override', () => {
  it.each(['npm test', ...guardedExecutionRegressions])('allows exactly one guarded command after successful consumption: %s', (command) => {
    const fs = bypassFs();
    expect(localBuildBlockReason(command, fs)).toBeUndefined();
    expect(fs.files.has(LOCAL_BUILD_BYPASS)).toBe(false);
    expect(localBuildBlockReason(command, fs)).toMatch(/Direct local builds\/tests/);
  });

  it.each(['npm test', ...guardedExecutionRegressions])('keeps blocking when the sentinel cannot be consumed: %s', (command) => {
    const fs = bypassFs(false);
    expect(localBuildBlockReason(command, fs)).toContain(LOCAL_BUILD_BYPASS);
    expect(fs.files.has(LOCAL_BUILD_BYPASS)).toBe(true);
    expect(localBuildBlockReason(command, fs)).toMatch(/Direct local builds\/tests/);
  });
});


describe('REQ-AGENT-052 AC4: analyzer argv uses actual cwd and canonical repository containment', () => {
  const wrapper = 'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs';
  const fs = { ...noBypass,
    repositoryRoot: () => '/repo',
    realpathSync: (path: string) => {
      if (path === '/repo/link' || path === '/repo/-link') return '/outside';
      if (['/repo', '/repo/sub', '/repo/src', '/repo/src/a.ts', '/outside', '/outside/a.ts'].includes(path)) return path;
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
  };
  it.each(['/outside/a.ts', '../../outside/a.ts', '../link/a.ts', '--config=/outside/a.ts', '--config ../link/a.ts', '-c/outside/a.ts', '-- ../-link/a.ts', '~/outside.ts'])(
    'blocks escaped analyzer targets: %s', (args) => {
      expect(localBuildBlockReason(`${wrapper} oxlint ${args}`, fs, '/repo/sub')).toMatch(/outside|contain/i);
    });
  it.each(['../src/a.ts', '/repo/src/a.ts', '../src', '--config ../src/a.ts'])(
    'allows contained analyzer targets relative to the tool cwd: %s', (args) => {
      expect(localBuildBlockReason(`${wrapper} oxlint ${args}`, fs, '/repo/sub')).toBeUndefined();
    });
  it('resolves a command-local cd before validating argv and fails closed without canonical context', () => {
    expect(localBuildBlockReason(`cd /repo/sub && ${wrapper} oxlint ../../outside/a.ts`, fs, '/repo')).toMatch(/outside|contain/i);
    expect(localBuildBlockReason(`cd /repo/sub && ${wrapper} oxlint ../src/a.ts`, fs, '/repo')).toBeUndefined();
    expect(localBuildBlockReason(`${wrapper} oxlint .`, noBypass)).toMatch(/contain/i);
  });
});
