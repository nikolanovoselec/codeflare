import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTourProgress, updateTourProgress } from '../../api/guided-tours';
import { createGuidedTours } from '../../lib/guided-tours/controller';
import { resolveTour, visibleSteps } from '../../lib/guided-tours/targets';
import GuidedTourHost from '../../components/tours/GuidedTourHost';
import { OperatorManagementTours, OperatorTourContext } from '../../components/tours/OperatorTours';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import OperatorManagement from '../../components/OperatorManagement';

vi.mock('../../api/guided-tours', () => ({ getTourProgress: vi.fn(), updateTourProgress: vi.fn() }));
vi.mock('../../stores/session', () => ({ sessionStore: { preferences: { userTimezone: 'UTC' }, sessions: [], getActiveSession: () => undefined } }));
vi.mock('../../stores/terminal-workspace', () => ({ terminalWorkspaceStore: { getVisiblePanes: () => [] } }));
const run = { activityId: 'run-1', operatorId: 'check', operatorName: 'Check', executionStatus: 'waiting',
  cleanupStatus: 'pending', collectionStatus: 'pending', updatedAt: new Date().toISOString() };
const application = { controlVersion: 1, schedule: { enabledPath: '/auto', intervalSecondsPath: '/delay' }, configurationSchema: {
  type: 'object', properties: { auto: { type: 'boolean', title: 'Automatic runs' },
    delay: { type: 'integer', format: 'duration-seconds', title: 'Repeat interval', default: 3600 } } } };
const copy = { id: 'my-copy', operatorId: 'check', name: 'Check', installationName: 'My check', profile: 'dispatcher',
  origin: 'private', trust: 'local-build', enabled: true, approved: true, canInvoke: true, canActivateAutomaticRuns: true,
  submissionStatus: 'draft', application, version: 'v1', revision: 1, automaticRuns: true, automaticRunStatus: 'inactive',
  repetitionIntervalSeconds: 3600, requestedCapabilities: ['catalog-review'] };
const release = { releaseId: 'one', name: 'Brief', version: 'v1', repositoryUrl: 'https://github.com/acme/brief',
  description: 'Report changes', permissions: ['GitHub read'], setup: [], destinations: ['api.github.com'],
  limits: { operationLimit: 10, sourceResponseBytes: 1024, automatic: false } };
const grant = { users: ['member@example.test'], groups: [] };
const policy = { capabilities: ['fetch'], resourceProfileId: null };
const operator = { id: 'shared', name: 'Reporter', revision: 1, profile: 'dispatcher', enabled: true, policy,
  source: { credentialConfigured: true }, managers: grant, invokers: grant };
const shared = { operator, releases: [{ ...release, id: 'one', githubReleaseId: 7, approved: true, tagName: 'v1',
  publishedAt: '2026-03-01T12:00:00Z' }], installations: [{ id: 'i', name: 'Team', releaseId: 'one', revision: 1, policy, enabled: true }],
  grants: { managers: grant, invokers: grant } };
const choices = { ...grant, unresolvedGroups: [], capabilities: ['fetch', 'storage'], resourceProfileIds: [],
  ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
const nobody = { mode: 'nobody', users: [], groups: [] };
const permissions = { use: { mode: 'selected', ...grant }, createPrivate: nobody, schedule: nobody, manageShared: nobody };
const submission = { ...release, id: 'one', operatorId: 'brief', versions: 2, status: 'pending', valid: true,
  capabilities: ['fetch'], bundleDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), source: 'github-release',
  automaticReview: { decision: 'escalate', reason: 'Check the destination.', manager: 'reviewer', at: Date.now() } };
let empty: boolean;
let ownedDetail: { result?: unknown; sessionId?: string };
vi.mock('../../api/operator-activities', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/operator-activities')>(),
  listOperatorActivities: async () => ({ items: empty ? [] : [run], workingCount: 0, unreadCount: 0, latestSequence: 1 }),
  getOperatorActivity: async () => run,
}));
vi.mock('../../api/operator-management', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/operator-management')>(),
  listOperatorInstallations: async () => ({ items: empty ? [] : [copy], canImportLocal: !empty, canImportGithub: !empty }),
  listPublishedReleases: async () => ({ items: empty ? [] : [release], total: empty ? 0 : 1, cursor: null }),
  getInstallationActivityPreview: async () => ({ ...copy, inputSchema: { type: 'object' } }),
  getPersonalSettings: async () => ({ revision: 1, configuration: { auto: true, delay: 3600 } }),
  getPrivateSubmission: async () => ({ ...submission, revision: 1, status: 'draft', source: 'local-build' }),
  getAccessChoices: async () => choices, getManagementChoices: async () => choices,
  getManagementAccess: async () => ({ revision: 3, managers: grant, permissions, ceiling: choices.ceiling }),
  listManagedOperators: async () => ({ items: empty ? [] : [operator], cursor: null }),
  getManagedOperator: async () => shared, getCatalogOperator: async () => shared,
  listSubmissionGroups: async () => ({ items: empty ? [] : [submission], totals: { all: 1, approved: 0, pending: 1 } }),
  getSubmissionReview: async () => submission,
  getOwnedActivities: async () => ({ items: empty ? [] : [run] }), getOwnedActivity: async () => ({ ...run, ...ownedDetail }),
}));

const caps = { demo: false, pi: false, github: false, vscode: false, operators: true };
const admin = { ...caps, operatorManagement: 'admin' as const };
const mutations: string[] = [];
const read = vi.mocked(getTourProgress);
const save = vi.mocked(updateTourProgress);
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const click = async (name: string | RegExp) => fireEvent.click(await button(name));
const tab = async (name: string) => fireEvent.click(await screen.findByRole('tab', { name }));
const start = () => click('Tour this view');
const card = () => screen.getByRole('progressbar', { name: /.+/ }).closest<HTMLElement>('[role=dialog]')!;
const close = async () => click('Close tour');
async function walk() {
  await start();
  await button('Close tour');
  const text: string[] = [];
  for (let i = 0; i < 40; i++) {
    const step = within(card());
    text.push(card().textContent ?? '');
    const finish = step.queryByRole('button', { name: 'Finish' });
    if (finish) { fireEvent.click(finish); return text.join(' '); }
    fireEvent.click(step.getByRole('button', { name: 'Next' }));
  }
  throw new Error('Tour did not finish');
}
function workspace(operators = true) {
  let tours!: ReturnType<typeof createGuidedTours>;
  render(() => {
    tours = createGuidedTours(() => 'owner', () => ({ ...caps, operators }));
    return <OperatorTourContext value={tours}>
      <GuidedTourHost tours={tours} surface="dashboard" />
      <OperatorActivityButton enabled={operators} />
    </OperatorTourContext>;
  });
  return tours;
}
function manage(query = '', isAdmin = true, canUse = true) {
  window.history.replaceState({}, '', `/operators${query}`);
  render(() => <OperatorManagementTours owner="manager" isAdmin={isAdmin} canUse={canUse}>
    <OperatorManagement isAdmin={isAdmin} canUse={canUse} />
  </OperatorManagementTours>);
}
beforeEach(() => {
  empty = false;
  ownedDetail = {};
  mutations.length = 0;
  read.mockResolvedValue({ automatic: false, tours: {} });
  save.mockResolvedValue(undefined);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.closest('dialog:not([open]),[hidden]') ? new DOMRect() : new DOMRect(30, 40, 100, 40);
  });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') mutations.push(`${init.method} ${input}`);
    return new Response(JSON.stringify({ runs: 1, changes: 0, updates: 0, runReceipt: 'c'.repeat(64) }));
  });
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks();
  expect(mutations).toEqual([]);
});

describe('Operator guided tours', () => {
  it('queues the eligible tab from Settings and replays each empty view without activating controls', async () => {
    empty = true;
    const tours = workspace();
    await waitFor(() => expect(tours.ready()).toBe(true));
    expect(tours.items().filter(item => item.id.startsWith('operator-')).map(item => item.id).sort())
      .toEqual(['operator-catalog', 'operator-installed', 'operator-runs']);
    tours.start('operator-catalog');
    await click('Operator activity');
    await screen.findByText('No activity');
    expect(screen.queryByRole('button', { name: 'Close tour' })).toBeNull();
    await tab('Catalog');
    await screen.findByText('No releases available.');
    await close();
    expect(tours.saved('operator-catalog')).toBe('dismissed');
    expect(await walk()).toMatch(/published/i);
    await tab('My Operators');
    await screen.findByText('No installed operators on this page.');
    expect(await walk()).not.toMatch(/Create with Codeflare|ZIP|delegate review/i);
    await tab('Runs');
    expect(await walk()).toMatch(/current page/i);
    expect(tours.items().filter(item => item.id.startsWith('operator-')).every(item => item.status === 'Completed')).toBe(true);
    expect(tours.automatic()).toBe(false);
  });

  it('keeps unavailable Operator tours out of Settings and rejects their replay', async () => {
    const tours = workspace(false);
    await waitFor(() => expect(tours.ready()).toBe(true));
    tours.start('operator-runs');
    expect(tours.pending()).toBeUndefined();
    expect(tours.items().some(item => item.id.startsWith('operator-'))).toBe(false);
  });

  it('resumes Runs, restarts in place and dismisses before the dropdown handles Escape', async () => {
    vi.stubGlobal('innerWidth', 375);
    vi.stubGlobal('innerHeight', 667);
    read.mockResolvedValue({ automatic: true, tours: { 'operator-runs': 'filter' } });
    await clickAfterMount();
    await button('Close tour');
    expect(card()).toHaveAccessibleDescription(/current page/i);
    expect(within(card()).getByRole('button', { name: 'Back' })).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true });
    expect(card()).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(save).toHaveBeenCalledWith({ tour: 'operator-runs', step: 'dismissed' }));
    const launcher = await button('Tour this view');
    launcher.focus();
    await start();
    await waitFor(() => expect(card()).toHaveFocus());
    expect(within(card()).getByRole('button', { name: 'Back' })).toBeDisabled();
    fireEvent.click(within(card()).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Back' }));
    await close();
    await waitFor(() => expect(launcher).toHaveFocus());
    await start();
    await waitFor(() => expect(card()).toHaveFocus());
    fireEvent.click(within(card()).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Back' }));
    fireEvent.keyDown(card(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('progressbar', { name: 'Operator runs' })).toBeNull());
    expect(launcher).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBeVisible();
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ tour: 'operator-runs', step: 'dismissed' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Operator activity' })).toBeNull());
  });

  it('explains unread scope, status, result and diagnostics without marking, cancelling or opening evidence', async () => {
    await clickAfterMount();
    await button('Mark all as read');
    const text = await walk();
    expect(text).toMatch(/all pages/i);
    expect(text).toMatch(/partial success/i);
    expect(text).toMatch(/diagnos/i);
    expect(await button('Mark all as read')).toBeEnabled();
    await click('View run-1');
    await button('View diagnostics');
    const detail = await walk();
    expect(detail).toMatch(/cleanup/i);
    expect(detail).not.toContain('run-1');
    expect(screen.getByText('Technical details', { selector: 'summary' }).parentElement).not.toHaveAttribute('open');
    expect(screen.queryByRole('region', { name: 'Activity Diagnostics' })).toBeNull();
  });

  it('guides a published release and private imports without installing or reading inputs', async () => {
    await clickAfterMount(); await tab('Catalog');
    await click(/Review Brief/);
    await button('Activate');
    expect(await walk()).toMatch(/disabled/i);
    await tab('My Operators'); await click('Import');
    expect(await walk()).toMatch(/GitHub/i);
    await click('Import from GitHub');
    const url = await screen.findByPlaceholderText('https://github.com/owner/repository');
    fireEvent.input(url, { target: { value: 'https://github.com/acme/not-tour-copy' } });
    const text = await walk();
    expect(text).toMatch(/Contents and Actions/i);
    expect(text).not.toContain('not-tour-copy');
    expect(url).toHaveValue('https://github.com/acme/not-tour-copy');
  });

  it('yields to creation drafts, preserves them behind discard and never sends to a chat', async () => {
    await clickAfterMount(); await tab('My Operators'); await click('Create with Codeflare');
    const input = await screen.findByRole('textbox', { name: 'Describe your Operator' });
    await start(); await button('Close tour');
    fireEvent.keyDown(input, { key: 'a' });
    fireEvent.input(input, { target: { value: 'draft-not-for-tour' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close tour' })).toBeNull());
    const text = await walk();
    expect(text).toMatch(/active chat|running Pi chat/i);
    expect(text).not.toContain('draft-not-for-tour');
    const discard = document.querySelector('dialog')!;
    discard.showModal = () => { discard.open = true; };
    discard.close = () => { discard.open = false; };
    await click('Close operators');
    expect(resolveTour('dashboard')).toBeUndefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(input).toHaveValue('draft-not-for-tour');
    expect(discard.open).toBe(false);
  });

  it('separates enablement, delegated consent, setup, submission, one run and irreversible copy removal', async () => {
    await clickAfterMount(); await tab('My Operators');
    const enabled = await screen.findByRole('switch', { name: 'Enabled for My check' });
    const inventory = await walk();
    expect(inventory).toMatch(/manual runs/i);
    expect(inventory).toMatch(/Run once/i);
    expect(enabled).toHaveAttribute('aria-checked', 'true');
    await click('Review delegation');
    expect(await walk()).toMatch(/cannot publish or install/i);
    await click('Cancel');
    await click('Configure'); await button('Save settings');
    expect(await walk()).toMatch(/interval/i);
    await click('Cancel configuration');
    await click('Submit to Catalog'); await button('Submit for review');
    expect(await walk()).toMatch(/stay private/i);
    await click(/My Operators/);
    await click('Run once'); await button('Start one run');
    expect(await walk()).toMatch(/schedule/i);
    await click('Cancel'); await click('Remove copy');
    expect(await walk()).toMatch(/cannot be restored/i);
    expect(await button('Remove copy and settings')).toBeEnabled();
  });

  it('guides only granted management actions and keeps unrevealed policy fields out of the tour', async () => {
    manage('', false, false);
    await button(/Manage Reporter/);
    expect(await walk()).not.toMatch(/Submissions|My activity|Show removed|Access & Permissions/);
    await click(/Manage Reporter/); await button('Versions & updates');
    const setup = await walk();
    expect(setup).toMatch(/activate/i);
    expect(setup).not.toMatch(/Persistent|Publish to Catalog|inference limit/i);
    fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }));
    expect(await walk()).toMatch(/inference/i);
    await click('Versions & updates');
    expect(await walk()).toMatch(/refresh/i);
    await click('Permissions');
    expect(await walk()).toMatch(/runner/i);
  });

  it('explains registration, grants and source limits without saving or disclosing credentials or directory entries', async () => {
    manage(); await click('Register operator');
    const secret = await screen.findByLabelText('Repository-read PAT');
    fireEvent.input(secret, { target: { value: 'never-copy-this-value' } });
    const text = await walk();
    expect(text).toMatch(/repository-read/i);
    expect(text).not.toContain('never-copy-this-value');
    expect(secret).toHaveValue('never-copy-this-value');
    cleanup(); manage('?view=permissions');
    await click('Use operators');
    const picker = await screen.findByRole('combobox', { name: 'Search users or groups' });
    const audience = await walk();
    expect(audience).toMatch(/Apply selection/i);
    expect(audience).not.toContain('member@example.test');
    picker.focus();
    await screen.findByRole('listbox');
    expect(resolveTour('operator-management')).toBeUndefined();
    fireEvent.keyDown(picker, { key: 'Escape' });
    await click('Cancel'); await click('Capability limits');
    expect(await walk()).toMatch(/upper limit/i);
    await click('Source-specific limits');
    expect(await walk()).toMatch(/private/i);
    expect(await button('Set separate capability limits')).toBeEnabled();
  });

  it('guides version review, delegation evidence and owned activity without deciding or continuing work', async () => {
    manage('?view=submissions');
    await button(/Review v1/);
    expect(await walk()).toMatch(/version history/i);
    await click(/Review v1/); await button('Approve v1');
    const review = await walk();
    expect(review).toMatch(/delegated/i);
    expect(review).toMatch(/does not publish/i);
    expect(screen.queryByRole('textbox', { name: /Feedback/ })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'My activity' }));
    await button('Continue run-1');
    expect(await walk()).toMatch(/current permissions/i);
    await click('View run-1'); await button('View diagnostics');
    expect(await walk()).toMatch(/diagnos/i);
    expect(screen.queryByRole('region', { name: 'Activity Diagnostics' })).toBeNull();
  });

  it.each([false, true])('never presents a GitHub result as the owned session, linked=%s', async linked => {
    ownedDetail = { result: { repository: 'acme/brief', results: [{ pullRequest: 12, outcome: 'MERGED' }] },
      ...(linked ? { sessionId: 'owned-session' } : {}) };
    manage('?view=activity');
    await click('View run-1');
    const github = await screen.findByRole('link', { name: 'PR #12' });
    const steps = visibleSteps('operator-result', admin);
    expect(steps.find(step => step.id === 'pull-request')?.target).toBe(github);
    const session = steps.find(step => step.id === 'session');
    if (linked) expect(session?.target).toBe(screen.getByRole('link', { name: 'Open owned session' }));
    else expect(session).toBeUndefined();
  });

  it('explains bulk updates only in the visible tab and never checks consent or follows a hidden editor', () => {
    const root = document.createElement('section');
    root.className = 'operator-dropdown';
    root.setAttribute('role', 'dialog');
    root.innerHTML = `<div id="operator-installed-panel" hidden><div class="operator-create"><textarea></textarea></div></div>
      <div id="operator-catalog-panel"><div class="operator-update-heading"><h3>Review updates</h3></div>
      <div class="operator-updates"><details><summary>Source and access</summary><input type="checkbox"></details></div>
      <div class="operator-update-actions"><button class="operator-primary-action" disabled>Confirm updates</button></div></div>`;
    document.body.append(root);
    try {
      const id = resolveTour('dashboard')!;
      expect(id).toBe('operator-updates');
      const steps = () => visibleSteps(id, caps);
      expect(steps().map(item => item.body).join(' ')).toMatch(/consent/i);
      expect(steps().some(item => item.target.matches('button,textarea,input'))).toBe(false);
      const details = root.querySelector('details')!;
      expect(details.open).toBe(false);
      details.open = true;
      expect(steps().some(item => item.target === root.querySelector('input'))).toBe(true);
      expect(root.querySelector('input')).not.toBeChecked();
    } finally { root.remove(); }
  });

  it('yields to input before account progress arrives and permits an explicit restart', async () => {
    let releaseRead!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => { releaseRead = () => resolve({ automatic: true, tours: {} }); }));
    const tours = workspace();
    await click('Operator activity');
    const search = await screen.findByRole('searchbox', { name: 'Find a run' });
    fireEvent.keyDown(search, { key: 'a' });
    releaseRead();
    await waitFor(() => expect(tours.ready()).toBe(true));
    expect(screen.queryByRole('button', { name: 'Close tour' })).toBeNull();
    await start();
    expect(await button('Close tour')).toBeEnabled();
  });

  it('targets only visible evidence, update checks, publication and removal controls in the current surface', () => {
    const root = document.createElement('div');
    root.className = 'operator-management';
    document.body.append(root);
    try {
      const inspect = (markup: string, selector: string, guidance: RegExp) => {
        root.innerHTML = markup;
        const id = resolveTour('operator-management')!;
        const target = root.querySelector<HTMLElement>(selector)!;
        const available = () => visibleSteps(id, admin).find(item => item.target === target);
        expect(available()?.body).toMatch(guidance);
        target.hidden = true;
        expect(available()).toBeUndefined();
        target.hidden = false;
        target.setAttribute('aria-disabled', 'true');
        expect(available()).toBeUndefined();
      };
      inspect('<section aria-label="Operator catalog"><button class="operator-card-restore">Restore listing</button></section>', 'button', /republish/i);
      inspect('<section aria-label="Operator catalog"><fieldset class="operator-withdrawal" data-restore="true"><button class="admin-primary-button">Confirm restore</button></fieldset></section>', 'button', /listing/i);
      inspect('<section aria-label="Operator catalog"><button class="operator-card-remove">Remove from Catalog</button></section>', 'button', /automation/i);
      inspect('<section class="operator-publication"><form><button type="submit">Publish to Catalog</button></form></section>', 'button', /audience/i);
      inspect('<section class="operator-update-detail"><div class="operator-update-preview"><button class="admin-primary-button">Approve</button></div></section>', 'button', /publish/i);
      inspect('<section class="operator-diagnostic-panel"><div class="operator-diagnostic-export"><button>Export metadata</button></div></section>', 'button', /metadata/i);
      inspect('<section class="operator-diagnostic-panel"><ol class="operator-diagnostic-timeline"><li><button>View record</button></li></ol></section>', 'button', /record/i);
    } finally { root.remove(); }
  });
});

async function clickAfterMount() {
  workspace();
  await click('Operator activity');
  await button('View run-1');
}
