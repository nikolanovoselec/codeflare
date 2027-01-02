import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createPrivateOperator, delegateDirectRequest } from '../../api/operator-creation';
import { newOperatorSubmission, bindOperatorSend } from '../../lib/operator-creation';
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
const text = 'Read owner/project. Report when there are no releases. Read only.';

it.each(['chat', 'terminal'] as const)('REQ-OPERATOR-226: sends only a bound Pi command to the selected %s writer', async surface => {
  vi.stubGlobal('crypto', webcrypto);
  const commands: string[] = [];
  let grant: { generation: number; requestHash: string; submission: string; scope: unknown; text: string } | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/api/pi-web/ownersession/_switch?generation=3')) return Response.json({ phase: 'active', surface, codeConversationId: surface === 'terminal' ? 'active' : undefined,
      chatUrl: `/api/pi-web/ownersession/g/3/a/${id}/?session=active` });
    if (url === '/api/operator-activities/agent-requests/ownersession') {
      grant = JSON.parse(String(init.body));
      return Response.json({ id, expiresAt: Date.now() + 60000 });
    }
    if (url.endsWith('/delivery')) return Response.json({ id, generation: 3, destination: { conversation: 'active', surface }, state: 'saved', entryId: 'aabbccdd' });
    if (url === `/api/pi-web/ownersession/g/3/a/${id}/api/sessions/active/commands/run`) {
      commands.push(JSON.parse(String(init.body)).text);
      return Response.json({ type: 'done' });
    }
    throw Error('Unexpected request');
  });
  await expect(createPrivateOperator({ ...session, piSurface: surface }, text, () => true)).resolves.toEqual({ id, sessionId: session.id, generation: 3 });
  expect(grant).toMatchObject({ generation: 3, text, destination: { conversation: 'active', surface }, scope: { through: 'test', repositories: ['owner/project'], writeRepositories: [] } });
  expect(grant?.requestHash).toMatch(/^[a-f0-9]{64}$/);
  expect(grant?.submission).toMatch(/^3\.\d{16}\.[a-f0-9-]{36}$/);
  const command = `/operator-request ${grant?.requestHash} ${grant?.submission}`;
  expect(commands).toEqual(surface === 'chat' ? [command] : []);
  expect(terminal.commands).toEqual(surface === 'terminal' ? [`\u001bPcodeflare;operator-request;${grant?.requestHash} ${grant?.submission}\u001b\\`] : []);
  expect(terminal.commands.join('')).not.toMatch(/[\r\n]/);
});

it('REQ-OPERATOR-238: each real send carries its own submission, never an edited draft or a source-only restriction', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const grants: { submission: string; scope: { through: string; repositories: string[] } }[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    grants.push(JSON.parse(String(init.body)));
    return Response.json({ id, expiresAt: Date.now() + 60000 });
  });
  const prompt = 'Create a private Operator for acme/repo. List releases.';
  const sent: string[] = [];
  let accepted = false;
  const editor = { async onSend(value: string) { sent.push(value); return accepted; } };
  const pending: Promise<void>[] = [];
  const send = (value: string, actual = value) => {
    const button = document.createElement('button');
    button.addEventListener('click', event => bindOperatorSend(editor, value, 3, token => {
      pending.push(delegateDirectRequest(session.id, 3, value, token));
    }, event), true);
    if (actual) button.onclick = () => { void editor.onSend(actual); };
    button.click();
  };
  send(prompt, 'different text');
  send(prompt, '');
  await editor.onSend(prompt);
  expect(sent[1]).toBe(prompt);
  send(prompt);
  await Promise.resolve();
  expect(pending).toEqual([]);
  accepted = true;
  for (const limit of ['Leave it disabled.', 'Give me the source files only.', 'Avoid installing or running it.',
    'Leave testing to me.', 'Avoid running it.', 'No tests.', 'Install it if there are no issues.',
    'Test it if there are no releases; otherwise build the source and end there.',
    'After I approve,\ninstall it.', 'After v1.2 passes, install it.',
    'After I approve, download/install it.', 'After I approve, install/verify it.',
    'After I approve the repo: install/test it.', 'After I approve, put the results in install/test mode.',
    'After I approve, report results in install/test.', 'After I approve the\nRepo: Acme/Service install/test\nit.',
    'Report changes after a release\nRepo: Acme/Service install/test']) {
    const narrow = `${prompt} ${limit}`;
    send(narrow);
    expect(sent[sent.length - 1]).toBe(narrow);
    await delegateDirectRequest(session.id, 3, narrow, newOperatorSubmission(3));
    await expect(createPrivateOperator(session, narrow, () => true)).rejects.toThrow('Unavailable');
  }
  const ambiguous = 'Create a private Operator to notify me after a release:\nGitHub writes: Acme/Service, install/validate';
  await expect(createPrivateOperator(session, ambiguous, () => true)).rejects.toThrow('Unavailable');
  expect(grants).toEqual([]);
  expect(sent[0]).toBe('different text');
  for (let count = 0; count < 2; count++) { send(prompt); await Promise.resolve(); await pending[count]; }
  expect(grants).toHaveLength(2);
  expect(grants[0].submission < grants[1].submission).toBe(true);
  expect(grants[0].scope).toMatchObject({ through: 'test', repositories: ['acme/repo'] });
  expect(sent.slice(-2)).toEqual(grants.map(grant => `${prompt}\n[codeflare-request:${grant.submission}]`));
  await editor.onSend(prompt);
  expect(sent[sent.length - 1]).toBe(prompt);
});

it.each([
  { repository: 'acme/test', direct: true, request: 'Create a private Operator to report when there are no releases in the GitHub repository Acme/Test and put the results in compact/verbose mode.' },
  { repository: 'acme/service', direct: true, request: 'Create a private Operator for Acme/Service. Use compact/verbose display mode.' },
  { repository: 'acme/service', direct: true, request: 'Create a private Operator for Acme/Service. Display modes: compact/verbose, short/long.' },
  { repository: 'acme/service', direct: true, request: 'Create a private Operator for Acme/Service. Display modes: plain or compact/verbose.' },
  { repository: 'acme/test', direct: false, request: 'Create a private Operator to notify me after a release\nRepo: Acme/Test' },
  { repository: 'acme/test', direct: false, request: 'Create a private Operator to report changes after a release:\nRepo: Acme/Test' },
])('REQ-OPERATOR-238: exact direct and panel grants for $request', async ({ repository, direct, request }) => {
  vi.stubGlobal('crypto', webcrypto);
  const scopes: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('_switch')) return Response.json({ phase: 'active', surface: 'terminal', codeConversationId: 'active' });
    if (url.endsWith('/delivery')) return Response.json({ id, generation: 3, destination: { conversation: 'active', surface: 'terminal' }, state: 'saved', entryId: 'aabbccdd' });
    if (url !== '/api/operator-activities/agent-requests/ownersession') throw Error('Unexpected request');
    scopes.push(JSON.parse(String(init.body)).scope);
    return Response.json({ id, expiresAt: Date.now() + 60000 });
  });
  const allowed = { through: 'test', repositories: [repository], writeRepositories: [], inference: true, httpHosts: [], portalTools: [] };
  await delegateDirectRequest(session.id, 3, request, newOperatorSubmission(3));
  expect(scopes).toEqual(direct ? [allowed] : []);
  await createPrivateOperator({ ...session, piSurface: 'terminal' }, request, () => true);
  expect(scopes).toEqual(direct ? [allowed, allowed] : [allowed]);
});

it('REQ-OPERATOR-226: a changed writer revokes the exact request without submitting or replaying it', async () => {
  vi.stubGlobal('crypto', webcrypto);
  let current = true;
  const cancellations: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('_switch')) return Response.json({ phase: 'active', surface: 'terminal', codeConversationId: 'active' });
    if (url.endsWith('/cancel')) { cancellations.push(JSON.parse(String(init.body))); return Response.json({ revoked: true }); }
    current = false;
    return Response.json({ id, expiresAt: Date.now() + 60000 });
  });
  await expect(createPrivateOperator({ ...session, piSurface: 'terminal' }, text, () => current)).rejects.toThrow();
  expect(cancellations).toEqual([{ generation: 3, id }]);
  expect(terminal.commands).toEqual([]);
});

for (const surface of ['chat', 'terminal'] as const) {
  it.each(['refused', 'missing', 'wrong chat', 'wrong request', 'no entry', 'changed focus', 'lost reply', 'recovered'])(
    `REQ-OPERATOR-238: ${surface} transport alone never confirms a saved user turn (%s)`, async outcome => {
      vi.stubGlobal('crypto', webcrypto);
      const writes: string[] = [];
      let current = true, read = false;
      const destination = { surface, conversation: 'active' };
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (url.includes('_switch')) return Response.json({ phase: 'active', surface, codeConversationId: 'active',
          chatUrl: `/api/pi-web/ownersession/g/3/a/${id}/?session=active` });
        if (url.endsWith('/ownersession')) {
          writes.push('grant');
          return Response.json({ id, expiresAt: Date.now() + 60000 });
        }
        if (url.endsWith('/commands/run')) {
          writes.push('command');
          if (outcome === 'lost reply') throw Error('command reply lost');
          if (outcome === 'refused') return Response.json({ type: 'unsupported' });
          return Response.json({ type: 'done' });
        }
        if (url.endsWith('/cancel')) return Response.json({ revoked: true });
        if (url.endsWith('/delivery')) {
          expect(JSON.parse(String(init.body))).toEqual({ generation: 3, id });
          if (outcome === 'missing') return Response.json({}, { status: 404 });
          if (outcome === 'refused' && surface === 'terminal') return Response.json({}, { status: 403 });
          if (outcome === 'changed focus') current = false;
          if (!read) {
            read = true;
            if (outcome === 'recovered') return Response.json({ id, generation: 3, destination, state: 'pending' });
            if (outcome === 'lost reply' && surface === 'terminal') throw Error('receipt reply lost');
          }
          return Response.json({ id: outcome === 'wrong request' ? crypto.randomUUID() : id, generation: 3,
            destination: outcome === 'wrong chat' ? { ...destination, conversation: 'other' } : destination,
            state: 'saved', entryId: outcome === 'no entry' ? undefined : 'aabbccdd' });
        }
        throw Error('Unexpected request');
      });
      const result = createPrivateOperator({ ...session, piSurface: surface }, text, () => current);
      if (outcome === 'lost reply' || outcome === 'recovered') await expect(result).resolves.toMatchObject({ id });
      else await expect(result).rejects.toThrow();
      expect(writes).toEqual(surface === 'chat' ? ['grant', 'command'] : ['grant']);
      expect(terminal.commands).toHaveLength(surface === 'terminal' ? 1 : 0);
    });

  it(`REQ-OPERATOR-238: ${surface} rejects replacement of the native conversation within one generation`, async () => {
    vi.stubGlobal('crypto', webcrypto);
    let conversation = 'first';
    const writes: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('_switch')) return Response.json({ phase: 'active', surface, codeConversationId: conversation,
        chatUrl: `/api/pi-web/ownersession/g/3/a/${id}/?session=${conversation}` });
      writes.push(url.split('/').pop()!);
      if (url.endsWith('/cancel')) return Response.json({ revoked: true });
      conversation = 'replacement';
      return Response.json({ id, expiresAt: Date.now() + 60000 });
    });
    await expect(createPrivateOperator({ ...session, piSurface: surface }, text, () => true)).rejects.toThrow();
    expect(writes).toEqual(['ownersession', 'cancel']);
    expect(terminal.commands).toEqual([]);
  });
}

it('REQ-OPERATOR-238: cancel during acknowledgement revokes the exact request, never sends again', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const controller = new AbortController();
  const cancellations: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('_switch')) return Response.json({ phase: 'active', surface: 'terminal', codeConversationId: 'original' });
    if (url.endsWith('/delivery')) {
      controller.abort();
      return Response.json({ id, generation: 3, destination: { surface: 'terminal', conversation: 'original' }, state: 'pending' });
    }
    if (url.endsWith('/cancel')) { cancellations.push(JSON.parse(String(init.body))); return Response.json({ revoked: true }); }
    return Response.json({ id, expiresAt: Date.now() + 60000 });
  });
  await expect(createPrivateOperator({ ...session, piSurface: 'terminal' }, text, () => true, controller.signal)).rejects.toThrow();
  expect(cancellations).toEqual([{ generation: 3, id }]);
  expect(terminal.commands).toHaveLength(1);
});
