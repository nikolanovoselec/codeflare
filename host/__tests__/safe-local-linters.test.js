import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { localBuildBlockReason } from '../../preseed/agents/pi/extensions/guard-helpers.ts';

const claude = new URL('../../preseed/agents/claude/', import.meta.url);
const wrapper = fileURLToPath(new URL('skills/safe-local-checks/scripts/safe-local-check.mjs', claude));
const hook = fileURLToPath(new URL('plugins/codeflare-hooks/scripts/block-local-builds.sh', claude));
test('REQ-AGENT-052: both guards allow only managed Operator packaging', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'operator-guard-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const digest = 'a'.repeat(64);
  const managed = `node ~/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs operator-build ${digest}`;
  const fs = { existsSync: () => false, unlinkSync: () => assert.fail('unexpected bypass') };
  const mismatches = [];
  for (const [command, allowed] of [[managed, true], [`cd brief && ${managed}`, true], [`${managed} | cat`, false],
    ['node package.mjs --private', false], ['node ./package.mjs', false], ['npm run package', false],
    ['cd brief && node package.mjs --private', false], ['cd brief && npm run package', false],
    ['cd brief; node "./package.mjs"', false], ['cd brief && pnpm run package && echo done', false],
    ['node "./package.mjs">build.log', false], ['cd brief && node "./package.mjs">build.log', false],
    ['node package.mjs<input', false], ['cd brief && npm run package>>build.log', false],
    ['node>build.log package.mjs', false], ['cd brief && node >> "build log" ./package.mjs', false],
    ['node<input 2>errors "./package.mjs"', false], ['node >&2 package.mjs', false],
    ['node 2>&1 /opt/codeflare/operator-package/private-build.mjs', false], ['node&>build.log package.mjs', false],
    ['node 2>&1>${HOME}/build.log package.mjs', false], ['node >${HOME}/build.log package.mjs', false],
    ['node 2>&1>build.log package.mjs', false], ['cd brief && node 2>&1>>"build log" ./package.mjs', false],
    ['node >${TMPDIR:-${HOME}}/build.log package.mjs', false], ['node >${HOME}/build.log unrelated.mjs package.mjs', true],
    ['node >${HOME:?HOME is required}/build.log package.mjs', false],
    ['node >${HOME:?missing package.mjs directory}/build.log unrelated.mjs', true],
    ['cd brief && node 2>&1>>logs/${DIR:-${HOME:?missing log directory}}/out ./package.mjs', false],
    ['node >${HOME:?missing directory; node package.mjs is not needed}/out unrelated.mjs', true],
    ['node >${LOG:-$(node package.mjs)} unrelated.mjs', false],
    ['echo >${LOG:-$(>out node package.mjs)}', false],
    ['echo >${LOG:-$(>out node unrelated.mjs package.mjs)}', true],
    ['echo >"${LOG:-$(2>errors command >"build log" node ./package.mjs)}"', false],
    ['echo >"${LOG:-$(2>errors command >"build log" node unrelated.mjs package.mjs)}"', true],
    ['echo >"${LOG:-$(>out npm run package)}"', false],
    ['echo \'${LOG:-$(>out node package.mjs)}\'', true],
    ['node >${LOG:-`true; node package.mjs `} unrelated.mjs', false],
    ['node >${LOG:-$(printf "log path")} package.mjs', false],
    ['node >"${LOG:-$(printf log)}" package.mjs', false],
    ['node >${LOG:-`printf log 2>errors`} package.mjs', false],
    ['node >${LOG:-`printf log 2>errors`} unrelated.mjs package.mjs', true],
    ['node >"${LOG:-"build log"}" package.mjs', false],
    ['node >"${LOG:-"build log"}" unrelated.mjs package.mjs', true],
    ['node >"${LOG:-operator\'s log}" package.mjs', false],
    ['node >"${LOG:-\'$(node package.mjs)\'}" unrelated.mjs', false],
    ['node >${LOG:-\'$(node package.mjs)\'} unrelated.mjs', true],
    ['node >"${LOG:-"${DIR:-"build logs"}/out"}" ./package.mjs', false],
    ['node >"${LOG:-"${DIR:-"build logs"}/out"}" unrelated.mjs', true],
    ['node >"${LOG:-"build $(node package.mjs)"}" unrelated.mjs', false],
    ['node >"${LOG:-"build $(printf log 2>${OUT:-"other log"})"}" package.mjs', false],
    ['node >${LOG:-$(node >${OUT:-$(printf path)} package.mjs)} unrelated.mjs', false],
    ['node >${LOG:?check "}" or \\} in the path} package.mjs', false],
    ['echo \'node 2>&1>${HOME}/build.log package.mjs\'', true], ['node 2>&1>build.log unrelated.mjs package.mjs', true],
    ['npm>build.log run package', false], ['npm run >build.log package', false],
    ['echo "node>build.log package.mjs"', true], ['node >package.mjs unrelated.mjs', true],
    ['node>build.log unrelated.mjs package.mjs', true], ['node "unrelated>file" package.mjs', true],
    ['cd brief && node /opt/codeflare/operator-package/private-build.mjs>/tmp/build.log', false],
    ['echo \'cd brief && node "./package.mjs">build.log\'', true], ['node "./package.mjs>literal"', true],
    ['node unrelated.mjs "./package.mjs">build.log', true],
    [`cd brief && node /opt/codeflare/operator-package/private-build.mjs ${digest}`, false],
    ['echo "cd brief && node package.mjs --private"', true], ["echo 'cd brief; npm run package'", true],
    [`node /opt/codeflare/operator-package/private-build.mjs ${digest}`, false], ['npm run build', false],
    ['node --test test.mjs', false], ['node unrelated.mjs', true]]) {
    const pi = !localBuildBlockReason(command, fs, cwd);
    const result = spawnSync('bash', [hook], { cwd, encoding: 'utf8', env: { ...process.env, LOCAL_BUILD_BYPASS_FILE: join(cwd, 'absent') },
      input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    const claude = !result.stdout.trim();
    if (pi !== allowed || claude !== allowed) mismatches.push({ command, allowed, pi, claude });
  }
  assert.deepEqual(mismatches, []);
  for (const args of [[], ['--help'], ['../compiler.mjs'], [digest, 'other.js']]) {
    const result = spawnSync(process.execPath, [wrapper, 'operator-build', ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /tested source digest/);
  }
});

for (const [mode, file] of [['shellcheck', 'check.sh'], ['actionlint', '.github/workflows/check.yml']]) {
  test(`REQ-AGENT-052: both guards route ${mode} through the standalone wrapper`, t => {
    const cwd = mkdtempSync(join(tmpdir(), 'lint-guard-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd }).status, 0);
    const fs = { existsSync: () => false, repositoryRoot: () => cwd, realpathSync: path => path };
    const managed = `node ~/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs ${mode}`;
    for (const [command, allowed] of [[`${mode} ${file}`, false], [`/opt/codeflare/oxlint/bin/${mode} ${file}`, false],
      [`nice -n 10 /opt/codeflare/oxlint/bin/${mode}`, false], [`env CI=1 ${mode}`, false],
      [`CHECK=1 /usr/bin/nice -n 5 "/opt/codeflare/oxlint/bin/${mode}"`, false], [`command ${mode}`, false],
      [`env -u CI ${mode}`, false], [`command -v ${mode}`, true], [`command -V ${mode}`, true],
      [`echo "example; nice -n 10 ${mode} ${file}"`, true], [`echo 'example; ${mode} ${file}'`, true],
      [`echo "example; not a command"; nice -n 10 ${mode} ${file}`, false],
      [`echo "first\nnice -n 10 ${mode} ${file}"`, true],
      [`echo "first\nsecond"; nice -n 10 ${mode} ${file}`, false],
      [`echo "first\nsecond" && \\\nnice -n 10 ${mode} ${file}`, false],
      [`echo "first\nsecond" \\\nnice -n 10 ${mode} ${file}`, true],
      [`echo "first\nsecond # text"\nnice -n 10 ${mode} ${file}`, false],
      [`echo "first\nsecond" \\\\\nnice -n 10 ${mode} ${file}`, false],
      [`echo 'example # text'\n${mode} ${file}`, false],
      [`echo 'first\nsecond'\n${mode} ${file}`, false],
      [`command -v ${mode} && ${mode} ${file}`, false], [`echo "$(${mode} ${file})"`, false],
      [`echo "$(true; ${mode} ${file})"`, false], [`echo '$(true; ${mode} ${file})'`, true],
      [`echo nice -n 10 ${mode}`, true], [`git log -- ${mode}`, true],
      [`${managed} ${file}`, true], [`${managed} ../outside`, false], [`${managed} ${file} | cat`, false]]) {
      assert.equal(!localBuildBlockReason(command, fs, cwd), allowed, command);
      assert.equal(claudeAllows(command), allowed, command);
    }
    assert.equal(claudeAllows(`echo ok # example; nice -n 10 ${mode} ${file}`), true);
    assert.deepEqual({
      continued: claudeAllows(`echo "$\\\n(${mode} ${file})"`),
      escapedDollar: claudeAllows(`echo "\\$\\\n(${mode} ${file})"`),
      literalNewline: claudeAllows(`echo "$\n(${mode} ${file})"`),
    }, { continued: false, escapedDollar: true, literalNewline: true });
    assert.deepEqual({
      comment: claudeAllows(`echo "$(true # example; nice -n 10 ${mode} ${file}\n)"`),
      nextLine: claudeAllows(`echo "$(true # example \\\nnice -n 10 ${mode} ${file}\n)"`),
      literalClose: claudeAllows(`echo "$(printf ')' # example \\\n${mode} ${file}\n)"`),
      leadingComment: claudeAllows(`echo "$(# example \\\nnice -n 10 ${mode} ${file}\n)"`),
      afterQuote: claudeAllows(`echo "$(true # ignored )\n) # literal"\n${mode} ${file}`),
    }, { comment: true, nextLine: false, literalClose: false, leadingComment: false, afterQuote: false });

    function claudeAllows(command) {
      const result = spawnSync('bash', [hook], { cwd, encoding: 'utf8', env: { ...process.env, LOCAL_BUILD_BYPASS_FILE: join(cwd, 'absent') },
        input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }) });
      assert.equal(result.status, 0, result.stderr);
      return !result.stdout.trim();
    }
  });

  test(`REQ-AGENT-354: ${mode} rejects unsafe inputs and never substitutes PATH tools`, t => {
    const parent = mkdtempSync(join(tmpdir(), 'lint-input-'));
    t.after(() => rmSync(parent, { recursive: true, force: true }));
    const cwd = join(parent, 'repo');
    mkdirSync(join(cwd, '.git'), { recursive: true });
    mkdirSync(join(cwd, '.github/workflows'), { recursive: true });
    writeFileSync(join(parent, mode), '#!/bin/sh\ntouch unexpected\n', { mode: 0o755 });
    writeFileSync(join(parent, 'outside'), 'outside');
    symlinkSync(join(parent, 'outside'), join(cwd, 'escape'));
    writeFileSync(join(cwd, file), 'not valid');
    const run = (...args) => spawnSync(process.execPath, [wrapper, mode, ...args], { cwd, encoding: 'utf8',
      env: { ...process.env, PATH: `${parent}:${process.env.PATH}` } });
    for (const args of [[], ['--fix', file], ['.'], [file, 'escape']]) {
      const result = run(...args);
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /requires at least one file|not a regular file|outside repository|only accepts file paths/);
    }
    if (!existsSync(`/opt/codeflare/oxlint/bin/${mode}`)) {
      const result = run(file);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /unavailable.*CI/);
    }
    assert.equal(existsSync(join(cwd, 'unexpected')), false);
  });
}
