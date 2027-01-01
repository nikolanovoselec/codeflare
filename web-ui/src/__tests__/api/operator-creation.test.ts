import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createPrivateOperator } from '../../api/operator-creation';
import type { SessionWithStatus } from '../../types';

const terminal = vi.hoisted(() => ({ commands: [] as string[] }));
vi.mock('../../stores/terminal', () => ({ sendInputToTerminal: (id: string, tab: string, command: string) => {
  if (id !== 'ownersession' || tab !== '1') return false;
  terminal.commands.push(command);
  return true;
} }));
afterEach(() => { vi.unstubAllGlobals(); terminal.commands.length = 0; });
const id = '537ca9c8-d615-4e51-95a0-f2fdc41b1ee2';
const session = { id: 'ownersession', agentType: 'pi', workspace: 'terminal', terminalMode: 'classic',
  status: 'running', generation: 3 } as SessionWithStatus;
const text = 'Read owner/project. Report check failures. Read only.';

it.each(['chat', 'terminal'] as const)('REQ-OPERATOR-226: sends only a bound Pi command to the selected %s writer', async surface => {
  vi.stubGlobal('crypto', webcrypto);
  const commands: string[] = [];
  let grant: { generation: number; requestHash: string; scope: unknown; text: string } | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/api/pi-web/ownersession/_switch?generation=3')) return Response.json({ phase: 'active', surface,
      chatUrl: `/api/pi-web/ownersession/g/3/a/${id}/?session=active` });
    if (url === '/api/operator-activities/agent-requests/ownersession') {
      grant = JSON.parse(String(init.body));
      return Response.json({ id, expiresAt: Date.now() + 60000 });
    }
    if (url === `/api/pi-web/ownersession/g/3/a/${id}/api/sessions/active/commands/run`) {
      commands.push(JSON.parse(String(init.body)).text);
      return Response.json({ type: 'done' });
    }
    throw Error('Unexpected request');
  });
  await expect(createPrivateOperator({ ...session, piSurface: surface }, text, () => true)).resolves.toEqual({ id, sessionId: session.id, generation: 3 });
  expect(grant).toMatchObject({ generation: 3, text, scope: { through: 'test', repositories: ['owner/project'], writeRepositories: [] } });
  expect(grant?.requestHash).toMatch(/^[a-f0-9]{64}$/);
  const command = `/operator-request ${grant?.requestHash}`;
  expect(commands).toEqual(surface === 'chat' ? [command] : []);
  expect(terminal.commands).toEqual(surface === 'terminal' ? [`\u001bPcodeflare;operator-request;${grant?.requestHash}\u001b\\`] : []);
  expect(terminal.commands.join('')).not.toMatch(/[\r\n]/);
});

it('REQ-OPERATOR-226: a changed writer revokes the exact request without submitting or replaying it', async () => {
  vi.stubGlobal('crypto', webcrypto);
  let current = true;
  const cancellations: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('_switch')) return Response.json({ phase: 'active', surface: 'terminal' });
    if (url.endsWith('/cancel')) { cancellations.push(JSON.parse(String(init.body))); return Response.json({ revoked: true }); }
    current = false;
    return Response.json({ id, expiresAt: Date.now() + 60000 });
  });
  await expect(createPrivateOperator({ ...session, piSurface: 'terminal' }, text, () => current)).rejects.toThrow();
  expect(cancellations).toEqual([{ generation: 3, id }]);
  expect(terminal.commands).toEqual([]);
});
