import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FixtureTimeout, startStockFixture } from '../../scripts/ci/smoke-pi-web-startup.mjs';

const timeout = () => new FixtureTimeout('Fixture deadline elapsed');

test('a page that stalls before requesting its first module can recover in a fresh browser', async () => {
  let firstBrowserClosed = false;
  const result = await startStockFixture(async attempt => {
    if (attempt === 1) throw timeout();
    assert.ok(firstBrowserClosed, 'never start a replacement browser alongside the failed browser');
    return 'pass';
  }, async () => { firstBrowserClosed = true; return true; }, () => true);
  assert.equal(result, 'pass');
});

test('a second startup stall is terminal', async () => {
  await assert.rejects(startStockFixture(async attempt => {
    if (attempt <= 2) throw timeout();
    return 'pass';
  }, async () => true, () => true), FixtureTimeout);
});

test('an assertion failure or a timeout after module activity cannot turn green by retrying', async () => {
  const failure = new Error('UI assertion failed');
  for (const [error, startupStalled] of [[failure, true], [timeout(), false]]) {
    await assert.rejects(startStockFixture(async attempt => {
      if (attempt === 1) throw error;
      return 'pass';
    }, async () => true, () => startupStalled), actual => actual === error);
  }
});

test('a browser that fails to close or starts loading modules during cleanup cannot be retried', async () => {
  for (const closed of [false, true]) {
    let startupStalled = true;
    await assert.rejects(startStockFixture(async attempt => {
      if (attempt === 1) throw timeout();
      return 'pass';
    }, async () => { if (closed) startupStalled = false; return closed; }, () => startupStalled), FixtureTimeout);
  }
});
