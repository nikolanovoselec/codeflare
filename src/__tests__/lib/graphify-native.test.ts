import { describe, it, expect } from 'vitest';
import { pickGraphSource, cloneTargetPath, isNewCloneCheckout } from '../../../preseed/agents/pi/extensions/graphify-helpers';

describe('pickGraphSource (REQ-AGENT-023)', () => {
  const cwdGraph = { graphPath: '/repo/graphify-out/graph.json', cwd: '/repo', scope: 'repo repo' };
  const sentinelGraph = { graphPath: '/other/graphify-out/graph.json', cwd: '/other', scope: 'repo other' };
  const vaultGraph = { graphPath: '/home/user/Vault/graphify-out/vault-graph.json', cwd: '/home/user/Vault', scope: 'vault' };

  it('prefers the requested Vault even when there is a checkout', () => {
    expect(pickGraphSource({ cwdGraph, sentinelGraph, vaultGraph, vaultOnly: true })).toBe(vaultGraph);
    expect(pickGraphSource({ cwdGraph, vaultOnly: true })).toBeUndefined();
  });
  it('joins the Vault with the cwd checkout, never with a second repository', () => {
    expect(pickGraphSource({ cwdGraph, sentinelGraph, vaultGraph })).toEqual({ ...cwdGraph, vaultGraph: vaultGraph.graphPath });
    expect(pickGraphSource({ sentinelGraph, vaultGraph })).toEqual({ ...sentinelGraph, vaultGraph: vaultGraph.graphPath });
    expect(pickGraphSource({ vaultGraph })).toBe(vaultGraph);
    expect(pickGraphSource({})).toBeUndefined();
  });
});

describe('REQ-AGENT-025 AC1: clone target parser uses executable commands', () => {
  it.each(['echo "data; git clone https://x/a.git"', "printf '%s' 'data && gh repo clone owner/a'", "echo 'data | git clone https://x/a.git'"])(
    'never derives a clone from quoted separator data: %s', (command) => {
      expect(cloneTargetPath(command, '/repo')).toBeUndefined();
    });
  it.each(['git clone https://x/a.git "dest; && | data"', 'echo "data; && |" && git clone https://x/a.git "dest; && | data"'])(
    'preserves quoted destination characters on an executable clone: %s', (command) => {
      expect(cloneTargetPath(command, '/repo')).toBe('/repo/dest; && | data');
    });
});


describe('REQ-AGENT-330 shell clone offer', () => {
  it('resolves forwarded gh clone options to the same checkout before and after the command', () => {
    for (const options of ['--depth 1', '--shallow-since 2025-01-01', '--shallow-exclude releases --server-option example']) {
      const command = `gh repo clone OWNER/REPO -- ${options}`;
      const target = cloneTargetPath(command, '/workspace');
      const checkedOut = cloneTargetPath(command, '/workspace', "Cloning into 'REPO'...");
      expect(target).toBe('/workspace/REPO');
      expect(isNewCloneCheckout(target, checkedOut!, false)).toBe(true);
    }
    expect(cloneTargetPath('gh repo clone OWNER/REPO custom -- --branch develop', '/workspace')).toBe('/workspace/custom');
    expect(cloneTargetPath('git clone -- https://example.test/a.git --literal', '/workspace')).toBe('/workspace/--literal');
  });
  it('does not offer a parent checkout when a later successful shell step masks a nested clone failure', () => {
    const target = cloneTargetPath('git clone https://example.test/child.git child; true', '/workspace/parent');
    expect(isNewCloneCheckout(target, '/workspace/parent', false)).toBe(false);
    expect(isNewCloneCheckout(target, '/workspace/parent/child', true)).toBe(false);
    expect(isNewCloneCheckout(target, '/workspace/parent/child', false)).toBe(true);
  });
});
