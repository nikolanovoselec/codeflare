import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@solidjs/testing-library';
import { bindOperatorSend, directOperatorRequest, operatorManagementRequest, privateRequestLine } from '../../lib/operator-creation';
import { personalProposal } from '../../api/operator-personal-proposals';
import { serveOperatorProposals } from '../../api/operator-proposals';
import { reviewOperatorProposal } from '../../components/OperatorProposalReview';

const prompt = 'Install and activate the latest dispatcher in this environment';
const submission = `3.${Date.now() * 1000}.26746e2b-f136-4392-be87-73d24831c0ce`;
const request = { submission, generation: 3, requestHash: 'a'.repeat(64) };
const id = '537ca9c8-d615-4e51-95a0-f2fdc41b1ee2';
const release = { operatorId: 'publisher', releaseId: 'release', revision: 3, controlsRevision: 7, publicationRevision: 1,
  name: 'Alerts', version: 'v3', bundleDigest: 'a'.repeat(64), description: 'Report changes', repositoryUrl: 'https://github.com/acme/alerts',
  permissions: ['GitHub writes'], destinations: ['api.github.com'], setup: ['repository'], installed: null,
  limits: { automatic: true, sourceResponseBytes: 1024, operationLimit: 100 } };
const copy = { id: 'my-copy', name: 'Alerts', installationName: 'Weekly', origin: 'private', operatorId: 'private', version: 'v3',
  revision: 5, enabled: true, approved: true, canInvoke: true, canManage: false, profile: 'dispatcher', repository: 'acme/work',
  automaticRuns: false, repetitionIntervalSeconds: null, canActivateAutomaticRuns: false, guidedMode: null, requestedCapabilities: ['fetch'],
  application: { controlVersion: 1, configurationSchema: { type: 'object', properties: { job: { type: 'object', properties: { repo: { type: 'string' } } } } } } };
const target = { id: copy.id, revision: copy.revision };
const approve = async () => ({});
const act = (command: unknown, review: Parameters<typeof personalProposal>[1] = approve, signal = new AbortController().signal) =>
  personalProposal(command, review, signal);
const routes = (respond: (path: string, data?: Record<string, unknown>) => unknown) => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url, location.origin).pathname.replace('/api/operator-activities', '');
    const value = respond(path, init.body ? JSON.parse(String(init.body)) : undefined);
    if (value === undefined) throw Error(`Unexpected request ${path}`);
    return Response.json(value);
  });
};
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('REQ-OPERATOR-245: existing Operators', () => {
  it.each([prompt, 'Install Operator ABC from the Catalog', 'Please add these Operators from GitHub to the Catalog',
    'Add https://github.com/acme/alerts to the Operator catalog', 'Deactivate my Weekly Operator', 'List my Operators',
    'Review the GitHub update for the Release Brief Operator in the Catalog and assess its safety.',
    'Rename the Dispatcher to Weekly', 'Stop automatic runs for my operator', 'Show diagnostics for operator run abc'])('matches %s as a proposal only in both writers', text => {
    expect(directOperatorRequest(text)).toBeNull();
    const line = privateRequestLine();
    for (const c of text) line(c);
    expect(line('\r')).toBe(text);
    let sent = '';
    const editor = { onSend(value: string) { sent = value; return true; } };
    const button = document.createElement('button');
    button.onclick = event => { bindOperatorSend(editor, text, 3, () => {}, event); editor.onSend(text); };
    button.click();
    expect(sent).toMatch(/\n\[codeflare-proposal:3\./);
  });
  it('does not open a channel on questions, code examples, conditional instructions or terminal edits', () => {
    for (const text of ['How can I install an operator?', 'Do not install Operator ABC', 'Install Operator ABC if it is ready',
      'Install a Kubernetes operator', 'echo Install Operator ABC', '"Install Operator ABC"', 'Install Operator A?','Install Operator A\nRun it', 'Install the package']) {
      expect(operatorManagementRequest(text), text).toBe(false);
    }
    const line = privateRequestLine(); line(prompt); line('\u001b[D'); expect(line('\r')).toBeUndefined();
  });
});

describe('REQ-OPERATOR-245: personal actions', () => {
  it('requires an exact release and reports the verified disabled Catalog copy, never a run or schedule', async () => {
    const effects: unknown[] = [];
    const saved = { ...copy, id: 'new', revision: 1, enabled: false, origin: 'catalog', operatorId: release.operatorId };
    routes((path, data) => {
      if (path === '/catalog') return { items: [release], total: 1, cursor: null };
      if (path === '/installations') return { items: [saved], cursor: null };
      effects.push([path, data]); return { id: saved.id, revision: 1, enabled: false };
    });
    const command = { action: 'install', releaseId: 'release', version: 'v3', bundleDigest: release.bundleDigest };
    await expect(act({ ...command, version: 'v2' })).rejects.toThrow();
    await expect(act(command, async review => { expect(review.facts.join(' ')).toContain('GitHub writes'); return null; })).resolves.toEqual({ cancelled: true });
    expect(effects).toEqual([]);
    expect(await act(command)).toMatchObject({ id: 'new', enabled: false, version: 'v3', origin: 'catalog' });
    expect(effects).toEqual([['/catalog/release/activate', { operatorId: 'publisher', revision: 3, controlsRevision: 7, publicationRevision: 1 }]]);
  });
  it('does not replace another version without an exact replacement pin, or reinstall a matching copy', async () => {
    const installed = { ...target, version: 'v2', releaseId: 'prior', permissions: [] as string[] };
    const writes: unknown[] = [];
    routes((path, data) => {
      if (data) writes.push(data);
      if (path === '/catalog') return { items: [{ ...release, installed }], total: 1, cursor: null };
      if (path === '/installations') return { items: [{ ...copy, origin: 'catalog', operatorId: release.operatorId }], cursor: null };
    });
    const command = { action: 'install', releaseId: 'release', version: 'v3', bundleDigest: release.bundleDigest };
    await expect(act(command)).rejects.toThrow();
    installed.releaseId = 'release'; installed.version = 'v3';
    expect(await act(command)).toMatchObject({ id: target.id, enabled: true });
    expect(writes).toEqual([]);
  });
  it('preserves undisclosed settings, disables after save and verifies the exact saved revision', async () => {
    let item = copy;
    let configuration = { job: { repo: 'old', retained: true }, private: 'do not project' };
    routes((path, body) => {
      if (path === '/installations') return { items: [item], cursor: null };
      if (path.endsWith('/settings')) return { configuration, revision: item.revision };
      if (path.endsWith('/configure')) {
        configuration = body!.configuration as typeof configuration;
        item = { ...item, revision: 6, enabled: false };
        return { revision: 6, enabled: false };
      }
    });
    const command = { ...target, action: 'configure', configuration: { job: { repo: 'acme/updated' } } };
    await expect(act({ ...command, revision: 4 })).rejects.toThrow();
    await expect(act({ ...command, configuration: { job: { other: true } } })).rejects.toThrow();
    const result = await act(command, async review => { expect(JSON.stringify(review)).not.toContain('do not project'); return {}; });
    expect(configuration).toEqual({ job: { repo: 'acme/updated', retained: true }, private: 'do not project' });
    expect(result).toMatchObject({ id: copy.id, revision: 6, enabled: false });
    expect(JSON.stringify(result)).not.toContain('do not project');
  });
  it('reads submission status without approval and submits the reviewed private release only after approval', async () => {
    const pin = { releaseId: release.releaseId, revision: copy.revision, controlsRevision: 7, submissionRevision: 0 };
    const digests = { bundleDigest: release.bundleDigest, manifestDigest: 'b'.repeat(64) };
    const writes: unknown[] = [];
    routes((path, body) => {
      const status = writes.length ? 'pending' : 'draft';
      if (path === '/installations') return { items: [{ ...copy, submissionStatus: status }], cursor: null };
      if (path !== `/installations/${copy.id}/submission`) return;
      if (body) { writes.push(body); return { revision: 1 }; }
      return { ...pin, ...digests, status, published: false, valid: true, name: copy.name, version: copy.version,
        description: '', source: 'local-build', repositoryUrl: null, permissions: [], capabilities: [], setup: [], destinations: [] };
    });
    const status = await act({ ...target, action: 'submission' }, async () => { throw Error('Unexpected approval'); });
    expect(status).toMatchObject({ ...pin, status: 'draft', published: false });
    const command = { ...target, action: 'submit', description: 'Report changes' };
    expect(await act(command, async () => null)).toEqual({ cancelled: true });
    expect(writes).toEqual([]);
    expect(await act(command)).toEqual({ status: 'pending', version: copy.version, published: false });
    expect(writes).toEqual([{ ...pin, ...digests, description: command.description }]);
  });
  it('distinguishes removal, rename and disable, verifies state and never replays uncertain writes', async () => {
    let item = copy;
    const effects: string[] = [];
    routes((path, data) => {
      if (path === '/installations') return { items: [item], cursor: null };
      effects.push(path);
      if (path.endsWith('/rename')) {
        item = { ...item, installationName: String(data!.installationName) };
        return { ...target, installationName: item.installationName };
      }
      if (path.endsWith('/enable')) { item = { ...item, enabled: false, revision: 6 }; return { revision: 6, enabled: false }; }
      throw Error('lost reply');
    });
    await expect(act({ action: 'remove', ...target }, async review => { expect(review.destructive).toBe(true); return null; })).resolves.toEqual({ cancelled: true });
    await expect(act({ action: 'rename', ...target, name: 'Alerts private' })).resolves.toMatchObject({ enabled: true, installationName: 'Alerts private' });
    await expect(act({ action: 'disable', ...target })).resolves.toMatchObject({ enabled: false, revision: 6 });
    await expect(act({ action: 'remove', id: target.id, revision: 6 })).rejects.toThrow();
    expect(effects).toEqual(['/installations/my-copy/rename', '/installations/my-copy/enable', '/installations/my-copy/remove']);
  });
  it('only starts a reviewed run, withholds start capabilities and reconciles the original Activity on reply loss', async () => {
    const effects: string[] = [];
    routes((path, body) => {
      if (path === '/installations') return { items: [copy], cursor: null };
      if (path.endsWith('/preview')) return { name: 'Alerts', version: 'v3', revision: 5, guidedAssessment: false, guidedMode: null,
        application: { controlVersion: 1, githubWriteRepositoriesPath: '/job/repo' }, configuredRepository: 'acme/work' };
      if (body) effects.push(path);
      if (!path || path === '/') return { activityId: 'one', startCapability: 'x'.repeat(43), startExpiresAt: Date.now() + 30000 };
      if (path.endsWith('/start')) throw Error('uncertain');
    });
    const result = await act({ ...target, action: 'run', invocation: {} }, async review => { expect(review.facts.join(' ')).toContain('acme/work'); return {}; });
    expect(result).toEqual({ activityId: 'one', unconfirmed: true });
    expect(effects).toEqual(['', '/one/start']);
  });
  it.each([undefined, 6])('rejects a shared run before approval when the preview revision is %s', async revision => {
    const shared = { ...copy, origin: 'shared', repository: null };
    const effects: string[] = [];
    routes((path, body) => {
      if (path === '/installations') return { items: [shared], cursor: null };
      if (path.endsWith('/preview')) return { name: shared.name, version: shared.version, revision, guidedAssessment: false, guidedMode: null };
      if (body) effects.push(path);
    });
    const review = async () => { effects.push('approval'); return {}; };
    await expect(act({ ...target, action: 'run', invocation: {} }, review)).rejects.toThrow();
    expect(effects).toEqual([]);
  });
  it('binds a shared run without a repository selector to the revision approved before a concurrent change', async () => {
    const shared = { ...copy, origin: 'shared', repository: null };
    const effects: unknown[] = [];
    routes((path, body) => {
      if (path === '/installations') return { items: [shared], cursor: null };
      if (path.endsWith('/preview')) return { name: shared.name, version: shared.version, revision: shared.revision,
        guidedAssessment: false, guidedMode: null, application: shared.application };
      effects.push([path, body]);
      if (path === '') {
        if (body?.revision !== undefined && body.revision !== shared.revision) throw Error('Review current installation');
        return { activityId: 'one', startCapability: 'x'.repeat(43), startExpiresAt: Date.now() + 30000 };
      }
    });
    await expect(act({ ...target, action: 'run', invocation: {} }, async () => {
      shared.revision++;
      return {};
    })).rejects.toThrow();
    expect(effects).toEqual([['', { installationId: shared.id, invocation: {}, revision: target.revision }]]);
  });
  it('blocks unowned, shared, revoked, injected, stale, and unconfirmed schedule actions', async () => {
    const effects: string[] = [];
    const abort = new AbortController();
    routes((path, data) => { if (data) effects.push(path); return { items: [copy, { ...copy, origin: 'shared', id: 'team' }], cursor: null }; });
    for (const command of [{ action: 'schedule', ...target }, { action: 'disable', ...target, id: 'team' },
      { action: 'remove', ...target, id: 'other' }, { action: 'disable', ...target, url: '/etc' }, { action: 'fetch', path: '/api/admin' }]) {
      await expect(act(command)).rejects.toThrow();
    }
    await expect(act({ action: 'disable', ...target }, async () => { abort.abort(); return {}; }, abort.signal)).rejects.toThrow();
    expect(effects).toEqual([]);
  });
});

describe('REQ-OPERATOR-245: browser review', () => {
  it('shows both Catalog audiences without preselecting one and never accepts a synthetic confirmation', async () => {
    // jsdom provides the element but not its native top-layer methods.
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = create(tag);
      if (element instanceof HTMLDialogElement) {
        element.showModal = () => { element.open = true; };
        element.close = () => { element.open = false; };
      }
      return element;
    });
    const abort = new AbortController();
    const decision = reviewOperatorProposal({ title: 'Review Alerts', audience: true, facts: ['Alerts v3'], confirm: 'Publish' }, prompt, abort.signal);
    expect(await screen.findByText('Who should have access to these Operators in the Catalog?')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Review Alerts' })).toHaveAccessibleDescription(prompt);
    expect(screen.getByLabelText('Allow access to all users')).not.toBeChecked();
    expect(screen.getByLabelText('Allow access to all users')).toHaveAccessibleDescription('Only people who already have Operator access will be eligible.');
    expect(screen.getByLabelText('Configure individually in Operator Administration')).not.toBeChecked();
    expect(screen.getByLabelText('Configure individually in Operator Administration')).toHaveAccessibleDescription('Keep current access unchanged. No new audience will be added.');
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await fireEvent.click(screen.getByLabelText('Allow access to all users'));
    await fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    abort.abort(); expect(await decision).toBeNull(); expect(screen.queryByText('Alerts v3')).toBeNull();
  });
  it('claims once after approval, refuses a superseded request and never posts an unconfirmed action', async () => {
    const calls: string[] = [];
    const command = { action: 'disable', ...target };
    routes((path, body) => {
      if (path === '/installations') return { items: [copy], cursor: null };
      calls.push(path.split('/').pop()!);
      expect(body).toMatchObject(request);
      if (path.endsWith('/open')) return { expiresAt: Date.now() + 20000 };
      if (path.endsWith('/next')) return { state: 'proposal', id, command };
      if (path.endsWith('/claim')) throw Error('superseded');
    });
    await serveOperatorProposals('session', request, async () => { calls.push('approved'); return {}; }, new AbortController().signal).catch(() => undefined);
    expect(calls).toEqual(['open', 'next', 'approved', 'claim', 'close']);
  });
});
