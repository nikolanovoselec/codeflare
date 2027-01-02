import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorActivityButton from '../../components/OperatorActivityButton';

vi.mock('../../stores/session', () => ({ sessionStore: { preferences: { userTimezone: 'UTC' } } }));

const inventory = '/api/operator-activities/installations';
const catalog = '/api/operator-activities/catalog';
const target = (n: number) => ({ operatorId: `operator-${n}`, releaseId: `next-${n}`, version: 'v10', revision: 6,
  publicationRevision: 4, controlsRevision: 5, name: `Brief ${n}`, description: `Summarize repository ${n}.`,
  repositoryUrl: `https://github.com/acme/brief-${n}`, bundleDigest: 'a'.repeat(64), permissions: ['Inference'],
  destinations: [`api-${n}.example.test`], setup: ['repository'], limits: { operationLimit: 100, sourceResponseBytes: 1024, automatic: true },
  installed: { id: `copy-${n}`, revision: 2, releaseId: `old-${n}`, version: 'v9', permissions: ['GitHub read'] },
  update: { fromReleaseId: `old-${n}`, fromPublicationRevision: 3, releaseId: `next-${n}`, version: 'v10' } });
const copy = (n: number) => ({ id: `copy-${n}`, operatorId: `operator-${n}`, origin: 'catalog', name: `Brief ${n}`,
  installationName: `Personal ${n}`, version: 'v9', revision: 2, approved: true, enabled: true, canInvoke: true, canManage: false,
  profile: 'dispatcher', canActivateAutomaticRuns: false, guidedMode: null, automaticRuns: false, repetitionIntervalSeconds: null,
  repository: null, update: target(n).update, application: { controlVersion: 1, configurationSchema: { type: 'object', properties: {
    repository: { type: 'string', title: 'Repository' } } } } });
const receipt = (n: number) => ({ id: `copy-${n}`, operatorId: `operator-${n}`, releaseId: `next-${n}`, revision: 3, enabled: false });
const write = (n: number) => ({ path: `${catalog}/next-${n}/activate`, body: { operatorId: `operator-${n}`, revision: 6,
  controlsRevision: 5, publicationRevision: 4, replace: { id: `copy-${n}`, revision: 2, reviewed: true,
    updateFrom: { releaseId: `old-${n}`, publicationRevision: 3 } } } });
let writes: unknown[];
let reads: string[];
let count: number;
let selected: unknown;
let lastPage: () => Response;
let apply: (n: number) => Response | Promise<Response>;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const tab = (name: string) => screen.getByRole('tab', { name });
const open = async (view = 'My Operators') => {
  render(() => <OperatorActivityButton enabled />);
  await click('Operator activity');
  await fireEvent.click(tab(view));
};

beforeEach(() => {
  writes = []; reads = []; count = 1; selected = target(1);
  apply = n => Response.json(receipt(n));
  lastPage = () => Response.json({ items: [target(6)], total: 6, cursor: null });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname: path, searchParams, search } = new URL(input, window.location.origin);
    if (init?.method === 'POST') {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith('/activate')) return apply(Number(path.slice(`${catalog}/next-`.length, -'/activate'.length)));
      return Response.json({}, { status: 400 });
    }
    reads.push(path + search);
    if (path === '/api/operator-activities') return Response.json({ items: [], nextCursor: null, latestSequence: 0, unreadCount: 0, workingCount: 0 });
    if (path === inventory && searchParams.get('focus') === 'copy-1') return Response.json({ cursor: null,
      items: [{ ...copy(1), version: 'v10', enabled: false, revision: 3, update: undefined }] });
    if (path === inventory) return Response.json({ items: [{ ...copy(1), id: 'private', origin: 'private', installationName: 'Private', update: undefined },
      { ...copy(1), id: 'central', origin: 'shared', installationName: 'Shared', update: undefined }, copy(1)], cursor: 'copy-1', updateCount: count });
    if (path === `${inventory}/copy-1/settings`) return Response.json({ revision: searchForFocus() ? 3 : 2, configuration: { repository: 'acme/retained' } });
    if (path === catalog && searchParams.get('release') === 'next-1') return Response.json({ items: [selected], total: 1, cursor: null });
    if (path === catalog && searchParams.get('updates') === '1') {
      if (searchParams.get('cursor') === 'next-5') return lastPage();
      return Response.json({ items: Array.from({ length: Math.min(count, 5) }, (_, n) => target(n + 1)), total: count, cursor: count > 5 ? 'next-5' : null });
    }
    if (path === catalog && !search) return Response.json({ items: [target(1),
      { ...target(1), releaseId: 'earlier', version: 'v8', update: undefined }, { ...target(2), installed: null, update: undefined }],
      cursor: 'earlier', total: 9, updateCount: count });
    return Response.json({ error: 'Unavailable' }, { status: 404 });
  });
});
const searchForFocus = () => reads.includes(`${inventory}?focus=copy-1`);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('REQ-OPERATOR-235: owner Catalog updates', () => {
  it('marks only the eligible target in Catalog and keeps an update from turning into a fresh activation', async () => {
    await open('Catalog');
    const badge = await screen.findByText('Update Available');
    expect(button(/Review Brief 1 v10/)).toContainElement(badge);
    expect(button(/Review Brief 1 v10/)).toHaveTextContent('You have v9');
    expect(button(/Review Brief 1 v10/)).toHaveTextContent('Review update');
    expect(button('Review Brief 2 v10')).toHaveTextContent('View release');
    expect(button('Review Brief 1 v8')).not.toHaveTextContent('Update Available');
    expect(button('Review Brief 2 v10')).not.toHaveTextContent('Update Available');
    expect(button('Update All')).toBeEnabled();
    selected = { ...target(1), installed: null, update: undefined };
    await click(/Review Brief 1 v10/);
    expect(await screen.findByRole('alert')).toHaveTextContent(/refresh|changed/i);
    expect(screen.queryByRole('button', { name: /activate|switch|configure/i })).toBeNull();
    expect(writes).toEqual([]);
  });

  it('reviews the exact installed copy before switching and opening its disabled settings', async () => {
    await open();
    const installed = await screen.findByRole('article', { name: 'Personal 1' });
    expect(screen.getAllByText('Update Available')).toHaveLength(1);
    expect(installed).toHaveTextContent('Update Available');
    const review = within(installed).getByRole('button', { name: /review update/i });
    await fireEvent.click(review);
    const change = await screen.findByRole('button', { name: 'Switch to v10' });
    expect(change).toBeDisabled();
    expect(screen.getByText('v9 → v10')).toBeVisible();
    expect(screen.getByText('Added: Inference')).toBeVisible();
    expect(screen.getByText('Removed: GitHub read')).toBeVisible();
    expect(screen.getByText('api-1.example.test')).toBeVisible();
    expect(screen.getByText(/new consent/i)).toBeVisible();
    expect(writes).toEqual([]);
    await fireEvent.click(screen.getByRole('checkbox', { name: /reviewed/i }));
    change.click(); change.click();
    expect(await screen.findByDisplayValue('acme/retained')).toBeVisible();
    expect(screen.getByRole('article', { name: 'Personal 1' })).toHaveTextContent('Disabled');
    expect(searchForFocus()).toBe(true);
    expect(writes).toEqual([write(1)]);
  });

  it('REQ-OPERATOR-248: separates all-page review from copy actions and describes consent before confirmation', async () => {
    await open();
    const installed = within(await screen.findByRole('article', { name: 'Personal 1' }));
    expect(button('Update All')).toHaveAccessibleDescription(/1 update.*All pages/i);
    expect(installed.getByRole('button', { name: /Review update/ })).toHaveAccessibleDescription(/Update Available.*v10/i);
    await click('Update All');
    const confirm = await screen.findByRole('button', { name: 'Confirm updates' });
    expect(confirm).toHaveAccessibleDescription(/disabled.*new consent.*0 of 1 reviewed/i);
    await fireEvent.click(screen.getByText('Source and access'));
    const check = screen.getByRole('checkbox', { name: /reviewed the changes for Brief 1/i });
    expect(check).toHaveAccessibleDescription(/v9.*v10.*Added: Inference.*Removed: GitHub read/);
    await fireEvent.click(check);
    expect(confirm).toHaveAccessibleDescription(/1 of 1 reviewed/);
    expect(confirm).toBeEnabled();
    await click('Cancel');
    await waitFor(() => expect(button('Update All')).toHaveFocus());
    expect(writes).toEqual([]);
  });

  it('protects settings drafts and the copy being removed from update actions', async () => {
    await open();
    const row = within(await screen.findByRole('article', { name: 'Personal 1' }));
    await fireEvent.click(row.getByRole('button', { name: 'Remove copy' }));
    expect(row.getByRole('button', { name: /Review update/i })).toBeDisabled();
    await fireEvent.click(row.getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(row.getByRole('button', { name: 'Configure' }));
    await fireEvent.input(await screen.findByDisplayValue('acme/retained'), { target: { value: 'acme/draft' } });
    await click('Update All');
    expect(await screen.findByDisplayValue('acme/draft')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Confirm updates' })).toBeNull();
    expect(writes).toEqual([]);
  });

  it.each([{ installed: null }, { operatorId: 'substitute' }, { releaseId: 'wrong' }, { update: undefined },
    { installed: { ...target(1).installed, revision: 3 } }, { installed: { ...target(1).installed, id: 'private' } },
    { installed: { ...target(1).installed, releaseId: '' } }])('refuses changed or hidden individual targets %#', async patch => {
    selected = { ...target(1), ...patch };
    await open();
    await fireEvent.click(await screen.findByRole('button', { name: /review update/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/refresh|changed/i);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(searchForFocus()).toBe(false);
    expect(writes).toEqual([]);
  });

  it.each([{ id: 'foreign' }, { releaseId: 'different' }, { operatorId: 'other' }, { enabled: true }, { revision: 4 }])(
    'never hands off to settings or reports success on an unconfirmed receipt %#', async patch => {
      apply = n => Response.json({ ...receipt(n), ...patch });
      await open('Catalog');
      await fireEvent.click(await screen.findByRole('button', { name: /Review Brief 1 v10/ }));
      await fireEvent.click(await screen.findByRole('checkbox', { name: /reviewed/i }));
      await click('Switch to v10');
      expect(await screen.findByRole('alert')).toHaveTextContent(/not confirmed/i);
      expect(button('Switch to v10')).toBeDisabled();
      expect(searchForFocus()).toBe(false);
      expect(writes).toEqual([write(1)]);
    });

  it('reviews every page before one confirmation and reports each independent outcome', async () => {
    count = 6;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    apply = async n => {
      if (n === 1) await wait;
      if (n === 2) return Response.json({ error: 'private conflict detail' }, { status: 409 });
      if (n === 3) throw new Error('lost response');
      if (n === 4) return Response.json(receipt(1));
      if (n === 5) return Response.json({ ...receipt(n), revision: 4 });
      return Response.json(receipt(n));
    };
    await open();
    const filter = await screen.findByRole('searchbox', { name: 'Find an installed operator' });
    await fireEvent.input(filter, { target: { value: 'absent' } });
    expect(await screen.findByText(/6 updates.*all pages/i)).toBeVisible();
    await click('Update All');
    const confirm = await screen.findByRole('button', { name: 'Confirm updates' });
    const progress = screen.getByRole('progressbar', { name: 'Copies reviewed' });
    expect(progress).toHaveAttribute('max', '6');
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/disabled.*schedule/i)).toBeVisible();
    for (let n = 1; n <= 6; n++) {
      const row = within(screen.getByRole('article', { name: `Brief ${n}` }));
      expect(row.getByText('v9 → v10')).toBeVisible();
      await fireEvent.click(row.getByText('Source and access'));
      expect(row.getByText(`api-${n}.example.test`)).toBeVisible();
      expect(row.getByText('Added: Inference')).toBeVisible();
      expect(row.getByText('Removed: GitHub read')).toBeVisible();
      expect(confirm).toBeDisabled();
      await fireEvent.click(row.getByRole('checkbox', { name: /reviewed/i }));
      expect(progress).toHaveAttribute('value', String(n));
    }
    expect(writes).toEqual([]);
    confirm.click(); confirm.click();
    expect(tab('Runs')).toBeDisabled();
    expect(button('Close operators')).toBeDisabled();
    expect(writes).toEqual([write(1)]);
    release();
    expect(await screen.findByText(/2 updated.*4 not confirmed/i)).toBeVisible();
    for (let n = 1; n <= 6; n++) {
      const row = screen.getByRole('article', { name: `Brief ${n}` });
      expect(row).toHaveTextContent(n === 1 || n === 6 ? /Updated.*Disabled/i : /Not confirmed/i);
      const configure = within(row).queryByRole('button', { name: `Configure Brief ${n}` });
      if (n === 1 || n === 6) expect(configure).toBeEnabled(); else expect(configure).toBeNull();
    }
    expect(screen.queryByText(/private conflict detail/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm updates' })).toBeNull();
    expect(button('Close operators')).toBeEnabled();
    expect(searchForFocus()).toBe(false);
    await click(/Refresh installations/i);
    expect(await screen.findByDisplayValue('absent')).toBeVisible();
    expect(writes).toEqual(Array.from({ length: 6 }, (_, index) => write(index + 1)));
  });

  it.each(['failed', 'partial', 'duplicate', 'changed', 'repeated cursor', 'hidden'])('does not present a %s batch for confirmation', async fault => {
    count = 6;
    lastPage = () => {
      if (fault === 'failed') throw new Error('Private read failure');
      const item = fault === 'duplicate' ? target(1) : fault === 'hidden' ? { ...target(6), installed: null } : target(6);
      return Response.json({ items: fault === 'partial' ? [] : [item], total: fault === 'changed' ? 7 : 6,
        cursor: fault === 'repeated cursor' ? 'next-5' : null });
    };
    await open('Catalog');
    await fireEvent.click(await screen.findByRole('button', { name: 'Update All' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/refresh/i);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Private read failure/)).toBeNull();
    expect(writes).toEqual([]);
  });

  it('opens the confirmed copy from batch results without repeating its update', async () => {
    await open();
    await fireEvent.click(await screen.findByRole('button', { name: 'Update All' }));
    await fireEvent.click(await screen.findByText('Source and access'));
    await fireEvent.click(screen.getByRole('checkbox', { name: /reviewed/i }));
    await click('Confirm updates');
    await fireEvent.click(await screen.findByRole('button', { name: 'Configure Brief 1' }));
    expect(await screen.findByDisplayValue('acme/retained')).toBeVisible();
    expect(writes).toEqual([write(1)]);
  });

  it('restores focus on cancel and never carries an acknowledgment into a new review', async () => {
    await open('Catalog');
    await fireEvent.click(await screen.findByRole('button', { name: 'Update All' }));
    await fireEvent.click(await screen.findByText('Source and access'));
    await fireEvent.click(screen.getByRole('checkbox'));
    await click('Cancel');
    await waitFor(() => expect(button('Update All')).toHaveFocus());
    await click('Update All');
    expect(await screen.findByRole('button', { name: 'Confirm updates' })).toBeDisabled();
    expect(writes).toEqual([]);
  });
});
