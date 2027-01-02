import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement, { ManagementAccessPanel } from '../../components/OperatorManagement';
import { getManagedOperator, getManagementAccess, getManagementChoices } from '../../api/operator-management';

const grant = { users: ['manager@example.test'], groups: [] };
const policy = { capabilities: [], resourceProfileId: null };
const operator = { id: 'operator-1', revision: 3, repositoryUrl: 'https://github.com/acme/operator', repositoryId: 123,
  profile: 'conductor', realm: 'internal', enabled: false, managers: grant, invokers: { users: [], groups: [] }, policy,
  source: { kind: 'github-release', repositoryUrl: 'https://github.com/acme/operator', repositoryId: 123, credentialConfigured: true, approvedWorkflow: null } };
const release = { id: 'release-1', operatorId: 'operator-1', githubReleaseId: 456, sourceCommit: 'abc',
  manifestDigest: 'a'.repeat(64), bundleDigest: 'b'.repeat(64), interfaceVersion: 1, approved: false };
const installation = { id: 'installation-1', operatorId: 'operator-1', name: 'test', releaseId: null, revision: 2, enabled: false, policy };
const detail = () => ({ operator, releases: [release], installations: [installation], grants: { managers: grant, invokers: { users: [], groups: [] } } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const choices = { users: ['manager@example.test', 'invoker@example.test', 'delegate@example.test'], groups: [], unresolvedGroups: [],
  capabilities: ['session', 'pi', 'storage', 'inference', 'fetch'], resourceProfileIds: [],
  ceiling: { capabilities: [], resourceProfileIds: [] } };
async function openAdvanced() {
  fireEvent.click(await screen.findByText('Advanced settings', { selector: 'summary' }));
}
async function openSource() {
  await screen.findByRole('region', { name: 'Installed version' });
  fireEvent.click(screen.getByText('Change source', { selector: 'summary' }));
}
let serve: (url: URL, init?: RequestInit) => Response | Promise<Response>;
beforeEach(() => {
  window.history.replaceState({}, '', '/operators');
  serve = url => url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    return Promise.resolve(url.pathname.endsWith('/options') ? json(choices) : serve(url, init));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const nobody = { mode: 'nobody', users: [], groups: [] };
const permissions = { use: nobody, createPrivate: nobody, schedule: nobody, manageShared: { mode: 'selected', ...grant } };
const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: ['example.test'], portalTools: [], r2: false, automatic: false };
const accessPolicy = { revision: 3, managers: grant, permissions,
  ceiling: { capabilities: ['fetch'], resourceProfileIds: [], sourceResponseBytes: 262144 },
  capabilityLimits: { private: limits, curated: { ...limits, githubWrite: true } } };
const localBuilds = 'Allow local builds and ZIP imports';
const saveAccess = () => screen.getByRole('button', { name: /^Save (permissions|limits|permissions and limits)$/ });
async function openAccess(name: string) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await fireEvent.click(button);
}
async function openSources() {
  await openAccess('Capability limits');
  await openAccess('Source-specific limits');
}
const applySelection = () => fireEvent.click(screen.getByRole('button', { name: 'Apply selection' }));

function enableDiscardDialog() {
  // jsdom has no native top layer or modal methods.
  const dialog = document.querySelector('dialog');
  if (dialog) {
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
  }
}

function tap(target: HTMLElement) {
  fireEvent.pointerDown(target, { pointerType: 'touch' });
  fireEvent.pointerUp(target, { pointerType: 'touch' });
  fireEvent.click(target);
}

it('shows the saved policy while choices are slow and keeps failed choices locked until refresh', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  let retry = false;
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, location.origin);
    if (url.pathname.endsWith('/access')) return json(accessPolicy);
    if (url.pathname.endsWith('/options') && url.search === '?scope=permissions') return retry ? json(choices) : pending;
    return json({}, 503);
  });
  render(() => <ManagementAccessPanel />);
  const manager = () => screen.getByRole('button', { name: 'Manage shared operators' });
  await waitFor(() => expect(manager()).toHaveAccessibleDescription('manager@example.test'));
  expect(manager()).toBeDisabled();
  expect(saveAccess()).toBeDisabled();
  expect(screen.getByText('manager@example.test')).toBeVisible();
  expect(screen.queryByText(/not listed|fetch · unavailable/i)).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent(/loading.*choices/i);
  finish(json({}, 503));
  const refresh = await screen.findByRole('button', { name: 'Refresh management access' });
  expect(manager()).toBeDisabled();
  expect(saveAccess()).toBeDisabled();
  retry = true;
  fireEvent.click(refresh);
  await waitFor(() => expect(saveAccess()).toBeEnabled());
  await fireEvent.click(manager());
  expect(screen.getByRole('combobox', { name: 'Manage shared operators' })).toHaveValue('selected');
  expect(screen.getByRole('button', { name: 'Remove manager@example.test' })).toBeEnabled();
});

it('keeps staged access changes across cancelled section navigation and discards only on confirmation', async () => {
  const writes: string[] = [];
  serve = (url, init) => {
    if (init?.method === 'POST') writes.push(url.pathname);
    return url.pathname.endsWith('/access') ? json(accessPolicy) : json({ items: [], cursor: null });
  };
  render(() => <OperatorManagement isAdmin />);
  enableDiscardDialog();
  await fireEvent.click(screen.getByRole('link', { name: 'Access & Permissions' }));
  await openAccess('Use operators');
  await fireEvent.change(screen.getByRole('combobox', { name: 'Use operators' }), { target: { value: 'everyone' } });
  await applySelection();
  const catalog = screen.getByRole('link', { name: 'Catalog' });
  catalog.focus();
  await fireEvent.click(catalog);
  const keep = await screen.findByRole('button', { name: 'Keep editing' });
  expect(keep).toHaveFocus();
  await fireEvent.click(keep);
  expect(catalog).toHaveFocus();
  expect(location.search).toBe('?view=permissions');
  expect(screen.getByRole('button', { name: 'Use operators' })).toHaveAccessibleDescription('Everyone eligible');
  await fireEvent.click(catalog);
  await openAccess('Discard edits');
  expect(catalog).toHaveAttribute('aria-current', 'page');
  await fireEvent.click(screen.getByRole('link', { name: 'Access & Permissions' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Use operators' })).toHaveAccessibleDescription('Nobody'));
  expect(writes).toEqual([]);
});

it('stages a single audience, restores focus and cancels limits without losing permission edits', async () => {
  const writes: unknown[] = [];
  serve = (_url, init) => {
    if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
    return json(accessPolicy);
  };
  render(() => <ManagementAccessPanel />);
  const use = () => screen.getByRole('button', { name: 'Use operators' });
  await openAccess('Use operators');
  const mode = () => screen.getByRole('combobox', { name: 'Use operators' });
  expect(mode()).toHaveFocus();
  expect(screen.queryByRole('combobox', { name: 'Schedule operators' })).toBeNull();
  await fireEvent.change(mode(), { target: { value: 'everyone' } });
  await openAccess('Cancel');
  expect(use()).toHaveFocus();
  expect(use()).toHaveAccessibleDescription('Nobody');
  await openAccess('Use operators');
  await fireEvent.change(mode(), { target: { value: 'everyone' } });
  await applySelection();
  expect(use()).toHaveAccessibleDescription('Everyone eligible');
  await openSources();
  await fireEvent.click(screen.getByRole('switch', { name: localBuilds }));
  await openAccess('Back to capability limits');
  await openAccess('Back to Operator permissions');
  expect(saveAccess()).toHaveAccessibleName('Save permissions and limits');
  await openAccess('Capability limits');
  await openAccess('Cancel');
  expect(use()).toHaveAccessibleDescription('Everyone eligible');
  expect(writes).toEqual([]);
  await openAccess('Save permissions');
  await waitFor(() => expect(writes).toEqual([{ ...accessPolicy, permissions: { ...permissions, use: { ...nobody, mode: 'everyone' } } }]));
});

describe('REQ-OPERATOR-013/044/233: Codeflare-managed local builds', () => {
  it('defaults off without an opt-in, explains compatibility and affected copies, and saves only the boolean with the existing policy', async () => {
    const writes: unknown[] = [];
    serve = (_url, init) => {
      if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
      return json({ ...accessPolicy, revision: accessPolicy.revision + writes.length,
        ...(writes.length && { allowLocalBuilds: writes.length === 1 }) });
    };
    const view = render(() => <ManagementAccessPanel />);
    await openSources();
    const toggle = await screen.findByRole('switch', { name: localBuilds });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: /compiler|commit/i })).toBeNull();
    expect(screen.queryByText(/40.character|trusted local compiler commit/i)).toBeNull();
    expect(toggle).toHaveAccessibleDescription(/compatib|reproduc/i);
    expect(toggle).toHaveAccessibleDescription(/author|publisher|origin/i);
    tap(toggle);
    expect(toggle).toBeChecked();
    expect(writes).toEqual([]);
    fireEvent.click(saveAccess());
    await screen.findByText(/management access saved/i);
    expect(writes).toEqual([{ ...accessPolicy, allowLocalBuilds: true }]);
    view.unmount();
    render(() => <ManagementAccessPanel />);
    await openSources();
    const enabled = await screen.findByRole('switch', { name: localBuilds });
    expect(enabled).toBeChecked();
    fireEvent.click(enabled);
    expect(enabled).toHaveAccessibleDescription(/(?:existing|installed|affected).*(?:copies|builds|operators)/i);
    expect(enabled).toHaveAccessibleDescription(/block|stop|cannot|won’t|will not|unable/i);
    fireEvent.click(saveAccess());
    await screen.findByText(/management access saved/i);
    expect(writes[1]).toEqual({ ...accessPolicy, revision: 4, allowLocalBuilds: false });
    expect(screen.getByRole('switch', { name: localBuilds })).not.toBeChecked();
  });

  it('keeps old policy implicit on unrelated saves, including while separate limits are not configured', async () => {
    const legacy = { revision: 8, managers: grant, permissions, ceiling: accessPolicy.ceiling };
    let saved: unknown;
    serve = (_url, init) => {
      if (init?.method === 'POST') saved = JSON.parse(String(init.body));
      return json(legacy);
    };
    render(() => <ManagementAccessPanel />);
    await openAccess('Schedule operators');
    const schedule = await screen.findByRole('combobox', { name: 'Schedule operators' });
    fireEvent.change(schedule, { target: { value: 'everyone' } });
    await applySelection();
    await openSources();
    const optIn = screen.getByRole('switch', { name: localBuilds });
    expect(optIn).toBeDisabled();
    expect(optIn).not.toBeChecked();
    expect(optIn).toHaveAccessibleDescription(/set separate capability limits/i);
    fireEvent.click(saveAccess());
    await waitFor(() => expect(saved).toEqual({ ...legacy, permissions: { ...permissions, schedule: { ...nobody, mode: 'everyone' } } }));
    await waitFor(() => expect(saveAccess()).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Set separate capability limits' }));
    expect(screen.getByRole('switch', { name: localBuilds })).toBeEnabled();
    expect(screen.getByRole('switch', { name: localBuilds })).not.toBeChecked();
  });

  it('never promotes malformed opt-in readback into a usable access draft', async () => {
    serve = () => json({ ...accessPolicy, allowLocalBuilds: 'false' });
    await expect(getManagementAccess()).rejects.toThrow();
  });

  it('keeps a stale revocation locked until refresh and does not replay the save', async () => {
    const writes: unknown[] = [];
    serve = (_url, init) => {
      if (init?.method === 'POST') { writes.push(JSON.parse(String(init.body))); return json({ error: 'Conflict' }, 409); }
      return json({ ...accessPolicy, revision: writes.length ? 4 : 3, allowLocalBuilds: true });
    };
    render(() => <ManagementAccessPanel />);
    await openSources();
    fireEvent.click(await screen.findByRole('switch', { name: localBuilds }));
    fireEvent.click(saveAccess());
    expect(await screen.findByRole('alert')).toHaveTextContent(/stale/i);
    expect(saveAccess()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh management access' }));
    await waitFor(() => expect(saveAccess()).toBeEnabled());
    expect(screen.getByRole('switch', { name: localBuilds })).toBeChecked();
    expect(writes).toEqual([{ ...accessPolicy, allowLocalBuilds: false }]);
  });
});

describe('REQ-OPERATOR-045/049/068/224: identity selection and permission switches', () => {
  it('filters verified identities, adds by keyboard and touch, keeps issuer-bound unavailable grants and removes only the chosen chip', async () => {
    const current = { issuer: 'https://current.example.test', id: 'release-team' };
    const former = { issuer: 'https://former.example.test', id: current.id };
    const initial = { mode: 'selected', users: ['removed@example.test'], groups: [former, { ...former, id: 'expired-team' }] };
    const controls = { ...accessPolicy, allowLocalBuilds: true, permissions: { ...permissions, use: initial } };
    const writes: unknown[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (new URL(input, location.origin).pathname.endsWith('/options')) return json({ ...choices, allowGroups: true,
        groups: [current], unresolvedGroups: ['Release label'] });
      if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
      return json(controls);
    });
    render(() => <ManagementAccessPanel />);
    await openAccess('Use operators');
    const users = within(await screen.findByRole('group', { name: 'Use operators' }));
    const picker = users.getByRole('combobox', { name: /users.*groups/i });
    const search = (value: string) => fireEvent.input(picker, { target: { value } });
    expect(users.getByText(/3 selected/i)).toBeVisible();
    tap(users.getByRole('button', { name: /remove.*expired-team/i }));
    expect(users.getByText(/2 selected/i)).toBeVisible();
    expect(users.getByText(/removed@example.test.*not listed.*retained/i)).toBeVisible();
    expect(users.getByText(/release-team.*not listed.*retained/i)).toBeVisible();
    picker.focus();
    search('  DELEGATE  ');
    expect(users.getByRole('listbox')).toHaveAttribute('aria-multiselectable', 'true');
    const delegate = users.getByRole('option', { name: /delegate@example.test/i });
    expect(delegate).toBeVisible();
    expect(users.queryByRole('option', { name: /invoker/i })).toBeNull();
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    expect(document.getElementById(picker.getAttribute('aria-activedescendant') ?? '')).toBe(delegate);
    const select = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    fireEvent(picker, select);
    expect(select.defaultPrevented).toBe(true);
    expect(picker).toHaveFocus();
    expect(users.getByText(/3 selected/i)).toBeVisible();
    search('release');
    expect(users.queryByRole('option', { name: /Release label/i })).toBeNull();
    tap(users.getByRole('option', { name: /release-team/i }));
    expect(users.getByText(/4 selected/i)).toBeVisible();
    search('not-a-grant@example.test');
    expect(within(users.getByRole('listbox')).queryAllByRole('option')).toHaveLength(0);
    expect(users.getByRole('status')).toHaveTextContent('No matching users or groups.');
    const noMatch = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    fireEvent(picker, noMatch);
    expect(noMatch.defaultPrevented).toBe(true);
    fireEvent.keyDown(picker, { key: 'Escape' });
    expect(picker).toHaveAttribute('aria-expanded', 'false');
    expect(users.getByRole('button', { name: /remove.*delegate@example.test/i })).toBeVisible();
    tap(users.getByRole('button', { name: /remove.*removed@example.test/i }));
    expect(users.getByText(/3 selected/i)).toBeVisible();
    expect(writes).toEqual([]);
    await applySelection();
    fireEvent.click(saveAccess());
    await waitFor(() => expect(writes).toEqual([{ ...accessPolicy, permissions: { ...permissions,
      use: { mode: 'selected', users: ['delegate@example.test'], groups: expect.arrayContaining([former, current]) } } }]));
    expect(writes[0]).toHaveProperty('permissions.use.groups.length', 2);
  });

  it('REQ-OPERATOR-224 AC3: describes the current selection count on each permission search as grants change', async () => {
    serve = () => json(accessPolicy);
    render(() => <ManagementAccessPanel />);
    await openAccess('Use operators');
    const use = within(await screen.findByRole('group', { name: 'Use operators' }));
    fireEvent.change(use.getByRole('combobox', { name: 'Use operators' }), { target: { value: 'selected' } });
    const search = use.getByRole('combobox', { name: /search users/i });
    expect(search).toHaveAccessibleDescription(/0 selected/);
    search.focus();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(search).toHaveAccessibleDescription(/1 selected/);
    tap(use.getByRole('button', { name: 'Remove manager@example.test' }));
    expect(search).toHaveAccessibleDescription(/0 selected/);
    await applySelection();
    await openAccess('Manage shared operators');
    const managers = within(screen.getByRole('group', { name: 'Manage shared operators' }));
    expect(managers.getByRole('combobox', { name: /search users/i })).toHaveAccessibleDescription(/1 selected/);
  });

  it('keeps onboarding user-only and saves the selected manager without creating a group or free-text grant', async () => {
    let saved: unknown;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (new URL(input, location.origin).pathname.endsWith('/options')) return json({ ...choices, allowGroups: false,
        groups: [{ issuer: 'https://unused.example.test', id: 'delegate-team' }] });
      if (init?.method === 'POST') saved = JSON.parse(String(init.body));
      return json(accessPolicy);
    });
    render(() => <ManagementAccessPanel />);
    await openAccess('Manage shared operators');
    const managers = within(await screen.findByRole('group', { name: 'Manage shared operators' }));
    const picker = managers.getByRole('combobox', { name: /users/i });
    expect(picker).not.toHaveAccessibleName(/group/i);
    fireEvent.input(picker, { target: { value: 'delegate' } });
    expect(managers.queryByRole('option', { name: /delegate-team/i })).toBeNull();
    tap(managers.getByRole('option', { name: /delegate@example.test/i }));
    tap(managers.getByRole('button', { name: /remove.*manager@example.test/i }));
    expect(managers.getByText(/1 selected/i)).toBeVisible();
    await applySelection();
    fireEvent.click(saveAccess());
    const next = { users: ['delegate@example.test'], groups: [] };
    await waitFor(() => expect(saved).toMatchObject({ managers: next, permissions: { ...permissions, manageShared: { mode: 'selected', ...next } } }));
  });

  it('keeps one permission label and reopens only the saved selection from a long directory', async () => {
    const users = Array.from({ length: 250 }, (_, i) => `engineer-${i}@example.test`);
    const long = `${'a'.repeat(60)}@${'b'.repeat(60)}.example.test`;
    let saved = accessPolicy;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (new URL(input, location.origin).pathname.endsWith('/options')) return json({ ...choices, users: [...users, long] });
      if (init?.method === 'POST') saved = { ...JSON.parse(String(init.body)), revision: saved.revision + 1 };
      return json(saved);
    });
    const view = render(() => <ManagementAccessPanel />);
    await openAccess('Use operators');
    fireEvent.change(await screen.findByRole('combobox', { name: 'Use operators' }), { target: { value: 'selected' } });
    expect(screen.getAllByText('Use operators')).toHaveLength(1);
    const use = within(screen.getByRole('group', { name: 'Use operators' }));
    const picker = use.getByRole('combobox', { name: /users/i });
    fireEvent.input(picker, { target: { value: 'unknown' } });
    expect(use.getByText(/no matching/i)).toBeVisible();
    fireEvent.input(picker, { target: { value: long.slice(0, 40) } });
    fireEvent.keyDown(picker, { key: 'ArrowUp' });
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(use.getByText(/1 selected/i)).toBeVisible();
    expect(saved.revision).toBe(3);
    await applySelection();
    fireEvent.click(saveAccess());
    await screen.findByText(/management access saved/i);
    view.unmount();
    render(() => <ManagementAccessPanel />);
    await openAccess('Use operators');
    const reopened = within(await screen.findByRole('group', { name: 'Use operators' }));
    expect(reopened.getByRole('button', { name: `Remove ${long}` })).toBeVisible();
    expect(reopened.getByText(/1 selected/i)).toBeVisible();
    expect(reopened.queryByRole('listbox')).toBeNull();
  });

  it('keeps dependent GitHub switches scoped to the edited source without changing compiler trust', async () => {
    let saved: unknown;
    serve = (_url, init) => {
      if (init?.method === 'POST') saved = JSON.parse(String(init.body));
      return json({ ...accessPolicy, allowLocalBuilds: true });
    };
    render(() => <ManagementAccessPanel />);
    await openSources();
    await openAccess('Curated Operators');
    const curated = within(await screen.findByRole('group', { name: 'Curated operators' }));
    expect(curated.getByRole('switch', { name: 'GitHub writes' })).toBeChecked();
    expect(curated.getByRole('switch', { name: 'Inference' })).toBeDisabled();
    fireEvent.click(curated.getByRole('switch', { name: 'GitHub reads' }));
    expect(curated.getByRole('switch', { name: 'GitHub writes' })).not.toBeChecked();
    expect(curated.getByRole('switch', { name: 'GitHub writes' })).toBeDisabled();
    expect(screen.queryByRole('switch', { name: localBuilds })).toBeNull();
    await openAccess('Private copies');
    expect(within(screen.getByRole('group', { name: 'Private operators' })).getByRole('switch', { name: 'GitHub reads' })).toBeChecked();
    expect(screen.getByRole('switch', { name: localBuilds })).toBeChecked();
    fireEvent.click(saveAccess());
    await waitFor(() => expect(saved).toEqual({ ...accessPolicy,
      capabilityLimits: { private: limits, curated: { ...limits, githubRead: false } } }));
  });
});

describe('REQ-OPERATOR-067: administrator publication', () => {
  const dispatcher = { ...operator, profile: 'dispatcher', enabled: true };
  const approved = { ...release, name: 'CI watch', tagName: 'v1', approved: true };
  const pin = { ...installation, releaseId: release.id, enabled: true };
  const current = { ...detail(), operator: dispatcher, releases: [approved, { ...release, id: 'release-2', tagName: 'v2' }], installations: [pin] };
  it('REQ-OPERATOR-008/049/237: all four administrator destinations have one current link, a section heading and restorable history', async () => {
    serve = url => url.pathname.endsWith('/access') ? json(accessPolicy)
      : url.pathname.endsWith('/submissions') ? queue(url, []) : json({ items: [], cursor: null });
    render(() => <OperatorManagement isAdmin />);
    const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    const currentPage = () => nav.getByRole('link', { current: 'page' });
    expect(currentPage()).toHaveAccessibleName('Catalog');
    for (const [name, search, heading] of [
      ['Access & Permissions', '?view=permissions', 'Access & Permissions'],
      ['Submissions', '?view=submissions', 'Submissions'],
      ['My activity', '?view=activity', 'My activity'],
      ['Catalog', '', 'Available operators'],
    ]) {
      const destination = nav.getByRole('link', { name });
      expect(destination).toHaveAttribute('href', `/operators${search}`);
      const previous = currentPage();
      fireEvent.click(destination, { ctrlKey: true });
      expect(currentPage()).toBe(previous);
      tap(destination);
      expect(window.location.search).toBe(search);
      expect(currentPage()).toBe(destination);
      expect(await screen.findByRole('heading', { level: 2, name: heading })).toBeVisible();
      if (search) expect(screen.queryByRole('region', { name: 'Operator catalog' })).toBeNull();
      if (name === 'Submissions') expect(await screen.findByText('No submissions on this page.')).toBeVisible();
    }
    window.history.replaceState({}, '', '?view=permissions');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(currentPage()).toHaveAccessibleName('Access & Permissions'));
    await openSources();
    expect(await screen.findByRole('switch', { name: localBuilds })).toBeVisible();
  });

  it('shows submission and activity counts only on the matching authorized administration links', async () => {
    serve = url => url.pathname.endsWith('/notifications/counts') ? json({ runs: 4, submissions: 2, updates: 1, changes: 0 })
      : json({ items: [], cursor: null });
    render(() => <OperatorManagement isAdmin />);
    const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    await waitFor(() => expect(nav.getByRole('link', { name: 'Submissions' })).toHaveTextContent('2'));
    expect(nav.getByRole('link', { name: 'My activity' })).toHaveTextContent('4');
    expect(nav.getByRole('link', { name: 'Catalog' })).toHaveTextContent(/^Catalog$/);
    expect(nav.getByRole('link', { name: 'Access & Permissions' })).toHaveTextContent(/^Access & Permissions$/);
  });

  it('marks My activity read without dismissing pending submissions', async () => {
    let read = false;
    window.history.replaceState({}, '', '/operators?view=activity');
    serve = url => {
      if (url.pathname.endsWith('/notifications/counts')) return json({ runs: read ? 0 : 4, submissions: 2, updates: 0,
        changes: 0, ...(!read && { runReceipt: 'c'.repeat(64) }) });
      if (url.pathname.endsWith('/notifications/read')) { read = true; return json({ marked: true }); }
      return json({ items: [] });
    };
    render(() => <OperatorManagement isAdmin canUse />);
    const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    const button = await screen.findByRole('button', { name: 'Mark all as read' });
    expect(nav.getByRole('link', { name: 'My activity' })).toHaveTextContent('4');
    await fireEvent.click(button);
    await waitFor(() => expect(nav.getByRole('link', { name: 'My activity' })).toHaveTextContent(/^My activity$/));
    expect(nav.getByRole('link', { name: 'Submissions' })).toHaveTextContent('2');
    expect(screen.getByText('Run notifications marked as read.')).toBeVisible();
  });

  it('REQ-OPERATOR-008/049: a management-only admin cannot navigate into My activity through a bookmark', async () => {
    window.history.replaceState({}, '', '/operators?view=activity');
    serve = () => json({ items: [], cursor: null });
    render(() => <OperatorManagement isAdmin canUse={false} />);
    const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    expect(nav.queryByRole('link', { name: 'My activity' })).toBeNull();
    expect(nav.getByRole('link', { current: 'page' })).toHaveAccessibleName('Catalog');
    expect(await screen.findByRole('region', { name: 'Operator catalog' })).toBeVisible();
  });
  const openVersion = async (label: string) => {
    await fireEvent.click(await screen.findByRole('button', { name: label }));
  };
  const queue = (url: URL, records: { id: string; version: string; status: string; operatorId: string; name: string; source: string; description: string }[]) => {
    const params = url.searchParams;
    if (params.get('view') === 'release') return json({ items: records.filter(item => item.id === params.get('id') && item.operatorId === params.get('operatorId')), cursor: null });
    const summaries = records.map(item => ({ id: item.id, name: item.name, operatorId: item.operatorId, version: item.version,
      source: item.source, status: item.status, description: item.description, published: false, update: item.version === 'v2' }));
    if (params.get('view') === 'history') return json({ items: summaries.filter(item => item.operatorId === params.get('operatorId') && item.id !== params.get('exclude')), cursor: null });
    const filter = params.get('filter') ?? 'all';
    const groups = [...new Set(summaries.map(item => item.operatorId))].map(id => summaries.filter(item => item.operatorId === id));
    const items = groups.flatMap(group => {
      const head = group.find(item => filter === 'all' || filter === item.status);
      return head ? [{ ...head, versions: group.length, live: group.find(item => item.status === 'approved')?.version ?? null }] : [];
    });
    return json({ items, totals: { all: groups.length, pending: groups.filter(group => group.some(item => item.status === 'pending')).length,
      approved: groups.filter(group => group.some(item => item.status === 'approved')).length }, cursor: null });
  };
  it('REQ-OPERATOR-247: distinguishes flagged submissions from automated approvals', async () => {
    const item = { operatorId: 'catalog-1', operatorRevision: 1, revision: 2, controlsRevision: 7,
      name: 'CI watch', source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, valid: true, permissions: [], capabilities: [], description: 'Check CI.',
      destinations: [], setup: [], changes: [], publication: null };
    const trace = { reviewerId: 'inspector', reviewerReleaseId: 'reviewer-v1', manager: 'manager@example.test',
      activityId: 'timer-run', at: '2027-01-02T00:00:00.000Z' };
    const reviews = [
      { ...item, id: 'release-2', version: 'v2', status: 'pending', automaticReview: { ...trace, decision: 'flag', reason: 'Extra access.' } },
      { ...item, id: 'release-1', version: 'v1', status: 'approved', automaticReview: { ...trace, decision: 'approve', reason: 'Verified.' } },
    ];
    serve = url => url.pathname.endsWith('/submissions') ? queue(url, reviews) : json({ items: [], cursor: null });
    render(() => <OperatorManagement isAdmin />);
    await fireEvent.click(await screen.findByRole('link', { name: 'Submissions' }));
    await openVersion('Review update v2');
    const flagged = within(await screen.findByRole('article', { name: 'Review CI watch v2' }));
    expect(flagged.getByText('Administrator review needed')).toBeVisible();
    expect(flagged.getByText('Extra access.')).toBeVisible();
    expect(flagged.getByText(/manager@example.test/)).toBeVisible();
    expect(flagged.getByRole('button', { name: 'Approve v2' })).toBeEnabled();
    expect(flagged.queryByRole('button', { name: 'Choose audience' })).toBeNull();
    await openVersion('Back to submissions');
    await openVersion('Version history (1)');
    await openVersion('View v1');
    expect(within(await screen.findByRole('article', { name: 'Review CI watch v1' })).getByText('Approved by Operator')).toBeVisible();
  });

  it.each([false, true])('protects feedback on Back and discards only on confirmation, link prompt already open: %s', async linkPrompt => {
    const writes: string[] = [];
    const review = {
      operatorId: 'catalog-1', operatorRevision: 1, revision: 1, controlsRevision: 7,
      id: 'release-2', version: 'v2', status: 'pending', name: 'CI watch', description: 'Check CI.',
      source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest,
      valid: true, permissions: [], capabilities: [], destinations: [], setup: [], changes: [], publication: null,
    };
    serve = (url, init) => {
      if (init?.method === 'POST') writes.push(url.pathname);
      return url.pathname.endsWith('/submissions') ? queue(url, [review]) : json({ items: [], cursor: null });
    };
    render(() => <OperatorManagement isAdmin />);
    enableDiscardDialog();
    await fireEvent.click(screen.getByRole('link', { name: 'Submissions' }));
    await openVersion('Review update v2');
    await openVersion('Request changes');
    const field = screen.getByRole('textbox', { name: 'Feedback for the creator' });
    await fireEvent.input(field, { target: { value: 'Explain the new access.' } });
    if (linkPrompt) {
      await fireEvent.click(screen.getByRole('link', { name: 'Access & Permissions' }));
      expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus();
    }
    window.history.back();
    await waitFor(() => expect(location.search).toBe(''));
    await openAccess('Keep editing');
    await waitFor(() => expect(location.search).toBe('?view=submissions'));
    expect(field).toHaveFocus();
    expect(field).toHaveValue('Explain the new access.');
    window.history.back();
    await openAccess('Discard edits');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Catalog' })).toHaveAttribute('aria-current', 'page'));
    expect(location.search).toBe('');
    expect(field).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it('groups versions by Operator and isolates review, filters and history', async () => {
    const item = { operatorId: 'catalog-1', operatorRevision: 1, revision: 1, controlsRevision: 7,
      name: 'CI watch', source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, valid: true, permissions: ['GitHub read'], capabilities: ['fetch'],
      destinations: ['api.github.com'], setup: ['repository'], changes: ['Description'], publication: null };
    serve = url => url.pathname.endsWith('/submissions') ? queue(url, [
      { ...item, id: 'release-2', version: 'v2', status: 'pending', description: 'Pending changes.' },
      { ...item, id: 'release-1', version: 'v1', status: 'approved', description: 'Approved release.' },
      { ...item, operatorId: 'other', id: 'release-3', version: 'v3', status: 'changes', description: 'Needs editing.' },
    ]) : json({ items: [], cursor: null });
    render(() => <OperatorManagement isAdmin />);
    await fireEvent.click(await screen.findByRole('link', { name: 'Submissions' }));
    expect(await screen.findAllByRole('article', { name: 'CI watch' })).toHaveLength(2);
    await openVersion('Needs review (1)');
    expect(await screen.findAllByRole('article', { name: 'CI watch' })).toHaveLength(1);
    await openVersion('Review update v2');
    const pending = within(await screen.findByRole('article', { name: 'Review CI watch v2' }));
    expect(pending.getByRole('heading', { name: 'CI watch v2' })).toBeVisible();
    expect(pending.getByText('Pending changes.')).toBeVisible();
    const comparison = pending.getByRole('group', { name: 'Version comparison' });
    expect(comparison).toHaveTextContent(/Published.*v1.*Submitted.*v2/);
    expect(pending.queryByRole('textbox')).toBeNull();
    await fireEvent.click(pending.getByRole('button', { name: 'Request changes' }));
    const feedback = pending.getByRole('textbox', { name: 'Feedback for the creator' });
    expect(feedback).toHaveFocus();
    expect(feedback).toHaveAccessibleDescription(/only to v2/i);
    expect(pending.queryByRole('button', { name: 'Approve v2' })).toBeNull();
    await fireEvent.click(pending.getByRole('button', { name: 'Cancel' }));
    expect(pending.getByRole('button', { name: 'Request changes' })).toHaveFocus();
    expect(pending.getByRole('button', { name: 'Approve v2' })).toBeEnabled();
    expect(pending.queryByRole('button', { name: 'Choose audience' })).toBeNull();
    await openVersion('Back to submissions');
    await openVersion('Version history (1)');
    await openVersion('View v1');
    const published = within(await screen.findByRole('article', { name: 'Review CI watch v1' }));
    expect(published.getByRole('heading', { name: 'CI watch v1' })).toBeVisible();
    expect(published.getByText('Approved release.')).toBeVisible();
    expect(published.queryByRole('button', { name: /Approve v/ })).toBeNull();
    await fireEvent.click(published.getByRole('button', { name: 'Choose audience' }));
    expect(published.getByRole('button', { name: 'Publish to Catalog' })).toBeDisabled();
    expect(screen.queryByRole('article', { name: 'Review CI watch v2' })).toBeNull();
    await openVersion('Back to submissions');
    await openVersion('Approved (1)');
    expect(await screen.findByRole('button', { name: 'View v1' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review update v2' })).toBeNull();
  });

  it('pages Operator cards separately from version history and refuses a mismatched release', async () => {
    const version = { id: 'release-7', operatorId: 'watch', version: 'v7', status: 'pending', name: 'CI watch',
      description: 'Pending checks', source: 'github-release', update: true, published: false };
    const totals = { all: 6, pending: 1, approved: 5 };
    serve = url => {
      const params = url.searchParams;
      if (params.get('view') === 'release') return json({ items: [{ id: 'release-6', version: 'v6', name: version.name,
        description: version.description, status: version.status, source: version.source, operatorId: 'wrong', revision: 1, operatorRevision: 1,
        controlsRevision: 7, valid: true, bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest,
        permissions: [], capabilities: [], destinations: [], setup: [], changes: [], publication: null, repositoryUrl: null }], cursor: null });
      if (params.get('view') === 'history' && params.get('operatorId') === 'watch' && params.get('exclude') === 'release-7') {
        return params.get('cursor') === 'release-5' ? json({ items: [{ ...version, version: 'v6', id: 'release-6' }], cursor: null })
          : json({ items: [{ ...version, version: 'v5', id: 'release-5' }], cursor: 'release-5' });
      }
      if (params.get('view') === 'operators') return params.get('cursor') === 'watch'
        ? json({ items: [{ ...version, id: 'other-1', operatorId: 'other', name: 'Second page', versions: 1, live: null }], totals, cursor: null })
        : json({ items: [{ ...version, versions: 7, live: 'v4' }], totals, cursor: 'watch' });
      return json({ items: [], cursor: null });
    };
    window.history.replaceState({}, '', '/operators?view=submissions');
    render(() => <OperatorManagement isAdmin />);
    await openVersion('Version history (6)');
    const history = within(await screen.findByRole('navigation', { name: 'Versions of CI watch' }));
    await fireEvent.click(await history.findByRole('button', { name: 'Load 5 more' }));
    await openVersion('Review update v6');
    expect(await screen.findByRole('alert')).toHaveTextContent('Version unavailable');
    expect(screen.queryByRole('button', { name: /Approve v/ })).toBeNull();
    await openVersion('Back to submissions');
    const list = within(screen.getByRole('navigation', { name: 'Submission pages' }));
    await fireEvent.click(list.getByRole('button', { name: 'Load 5 more' }));
    expect(await screen.findByRole('article', { name: 'Second page' })).toBeVisible();
    await openVersion('Newer 5');
    expect(await screen.findByRole('article', { name: 'CI watch' })).toBeVisible();
  });

  it('REQ-OPERATOR-237 AC1/2/3: announces the pending decision and uncertain result on just the reviewed version', async () => {
    const item = { operatorId: 'catalog-1', operatorRevision: 1, revision: 1, controlsRevision: 7,
      name: 'CI watch', source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, valid: true, permissions: [], capabilities: [], description: 'Check CI.',
      destinations: [], setup: [], changes: [], publication: null, status: 'pending' };
    const items = [{ ...item, id: 'release-2', version: 'v2' }, { ...item, id: 'release-1', version: 'v1' }];
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const writes: string[] = [];
    serve = (url, init) => {
      if (init?.method === 'POST') { writes.push(url.pathname); return pending; }
      return queue(url, items);
    };
    window.history.replaceState({}, '', '/operators?view=submissions');
    render(() => <OperatorManagement isAdmin />);
    await openVersion('Version history (1)');
    await openVersion('Review v1');
    const target = within(await screen.findByRole('article', { name: 'Review CI watch v1' }));
    await fireEvent.click(target.getByRole('button', { name: 'Request changes' }));
    expect(target.getByRole('button', { name: 'Request changes' })).toBeDisabled();
    fireEvent.input(target.getByRole('textbox', { name: 'Feedback for the creator' }), { target: { value: 'Explain the change.' } });
    fireEvent.click(target.getByRole('button', { name: 'Request changes' }));
    expect(target.getByRole('status')).toHaveTextContent(/saving|sending/i);
    expect(screen.queryByRole('button', { name: 'Approve v2' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to submissions' })).toBeDisabled();
    finish(json({ code: 'CONFLICT' }, 409));
    expect(await target.findByRole('alert')).toHaveTextContent(/not confirmed.*refresh/i);
    expect(screen.queryByRole('article', { name: 'Review CI watch v2' })).toBeNull();
    expect(target.getByRole('textbox')).toHaveValue('Explain the change.');
    expect(target.getByRole('button', { name: 'Request changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh submissions' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve v1' })).toBeEnabled());
    expect(writes).toEqual(['/api/operator-management/submissions/release-1']);
  });

  it('keeps removed approval evidence visible and requires listing restoration before publication', async () => {
    const item = { id: 'release-1', operatorId: 'catalog-1', operatorRevision: 1, revision: 1, controlsRevision: 7,
      name: 'CI watch', version: 'v1', source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, valid: true, permissions: [], capabilities: [], description: 'Check CI.',
      destinations: [], setup: [], changes: [], publication: null, status: 'approved', catalogRemoved: true };
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input, location.origin);
      return url.pathname.endsWith('/options') ? json({}, 503) : queue(url, [item]);
    });
    window.history.replaceState({}, '', '/operators?view=submissions');
    render(() => <OperatorManagement isAdmin />);
    await openVersion('View v1');
    const card = within(await screen.findByRole('article', { name: 'Review CI watch v1' }));
    expect(screen.queryByRole('button', { name: 'Retry choices' })).toBeNull();
    expect(card.getByText('Check CI.')).toBeVisible();
    expect(card.getByText(/Show removed.*Restore listing/i)).toBeVisible();
    expect(card.queryByRole('button', { name: 'Choose audience' })).toBeNull();
  });

  it('REQ-OPERATOR-237 AC2: explains unavailable audience choices and recovers without repeating review', async () => {
    const item = { id: 'release-1', operatorId: 'catalog-1', operatorRevision: 1, revision: 1, controlsRevision: 7,
      name: 'CI watch', version: 'v1', source: 'local-build', repositoryUrl: null, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, valid: true, permissions: [], capabilities: [], description: 'Check CI.',
      destinations: [], setup: [], changes: [], publication: null, status: 'approved' };
    let available = false;
    const writes: string[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = new URL(input, location.origin).pathname;
      if (init?.method === 'POST') writes.push(path);
      if (path.endsWith('/options')) return available ? json(choices) : json({}, 503);
      return queue(new URL(input, location.origin), [item]);
    });
    window.history.replaceState({}, '', '/operators?view=submissions');
    render(() => <OperatorManagement isAdmin />);
    await openVersion('View v1');
    const card = within(await screen.findByRole('article', { name: 'Review CI watch v1' }));
    const choose = card.getByRole('button', { name: 'Choose audience' });
    expect(choose).toBeDisabled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/choices.*unavailable/i);
    available = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry choices' }));
    await waitFor(() => expect(choose).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writes).toEqual([]);
  });

  it('REQ-OPERATOR-045/046: reviews submissions separately from audience publication', async () => {
    const decisions: unknown[] = [];
    const item = { id: 'submission-1', operatorId: 'catalog-1', operatorRevision: 1, controlsRevision: 7,
      name: 'CI watch', version: 'v1', description: 'Report failing checks.', source: 'local-build', repositoryUrl: null,
      bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest, valid: true, permissions: ['GitHub read'],
      capabilities: ['fetch'], destinations: ['api.github.com'], setup: ['repository'], changes: ['Description'], publication: null };
    serve = (url, init) => {
      if (url.pathname.endsWith('/submissions/submission-1')) {
        decisions.push(JSON.parse(String(init?.body)));
        return json({ revision: 2 });
      }
      if (url.pathname.endsWith('/submissions')) {
        const review = { ...item, revision: decisions.length + 1, status: decisions.length ? 'approved' : 'pending' };
        return queue(url, [review]);
      }
      if (url.pathname.endsWith('/publication')) throw new Error('Review must not publish');
      return json({ items: [], cursor: null });
    };
    render(() => <OperatorManagement isAdmin />);
    await fireEvent.click(await screen.findByRole('link', { name: 'Submissions' }));
    await openVersion('Review v1');
    const review = within(await screen.findByRole('article', { name: 'Review CI watch v1' }));
    expect(review.getByText('Report failing checks.')).toBeVisible();
    expect(review.getByText('api.github.com')).toBeVisible();
    expect(screen.getByText('Package and capability checks passed')).toBeVisible();
    expect(review.getByRole('button', { name: 'Request changes' })).toBeEnabled();
    expect(review.queryByRole('textbox')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Approve v1' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Choose audience' }));
    expect(await screen.findByRole('button', { name: 'Publish to Catalog' })).toBeDisabled();
    expect(decisions).toEqual([{ revision: 1, controlsRevision: 7, bundleDigest: release.bundleDigest,
      manifestDigest: release.manifestDigest, decision: 'approve' }]);
  });
  it('keeps publication out of delegated management', async () => {
    serve = url => url.pathname.endsWith('/operator-1') ? json(current) : json({ items: [dispatcher], cursor: null });
    render(() => <OperatorManagement />);
    await fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await screen.findByRole('region', { name: 'Operator overview' });
    expect(screen.queryByRole('region', { name: 'Catalog availability' })).toBeNull();
    expect(screen.queryByText('Submissions')).toBeNull();
  });
  it('publishes the selected version to explicit identities, changes audience and disables without changing a shared pin', async () => {
    const commands: Array<Record<string, unknown>> = [];
    let conflict = false;
    serve = (url, init) => {
      if (url.pathname.endsWith('/publication') && init?.method === 'POST') {
        if (conflict) return json({ code: 'CONFLICT' }, 409);
        commands.push(JSON.parse(String(init.body)));
        return json({ revision: commands.length });
      }
      const publications = commands.length ? [{ releaseId: release.id, revision: commands.length, audience: commands[commands.length - 1].audience }] : [];
      return url.pathname.endsWith('/operator-1') ? json({ ...current, catalog: { controlsRevision: 7, publications } })
        : json({ items: [dispatcher], cursor: null });
    };
    render(() => <OperatorManagement isAdmin />);
    await fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    const panel = () => within(screen.getByRole('region', { name: 'Catalog availability' }));
    await screen.findByRole('region', { name: 'Catalog availability' });
    expect(panel().queryByText(/v2/)).toBeNull();
    await fireEvent.click(panel().getByRole('button', { name: 'Choose audience' }));
    const submit = () => panel().getByRole('button', { name: 'Publish to Catalog' });
    expect(submit()).toBeDisabled();
    await fireEvent.click(panel().getByRole('radio', { name: 'Selected users or groups' }));
    expect(submit()).toBeDisabled();
    const picker = panel().getByRole('combobox', { name: /users.*groups/i });
    fireEvent.input(picker, { target: { value: 'invoker' } });
    tap(panel().getByRole('option', { name: /invoker@example.test/i }));
    expect(panel().getByText(/1 selected/i)).toBeVisible();
    tap(panel().getByRole('button', { name: /remove.*invoker@example.test/i }));
    expect(submit()).toBeDisabled();
    fireEvent.input(picker, { target: { value: 'invoker' } });
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(commands).toEqual([]);
    await fireEvent.click(submit());
    await screen.findByText('Published to the Catalog. No one was enrolled.');
    expect(commands).toEqual([{ revision: 3, controlsRevision: 7, publicationRevision: 0, releaseId: release.id,
      manifestDigest: release.manifestDigest, bundleDigest: release.bundleDigest,
      audience: { mode: 'selected', users: ['invoker@example.test'], groups: [] } }]);
    const edit = () => panel().getByRole('button', { name: 'Edit audience' });
    await waitFor(() => expect(edit()).toBeEnabled());
    await fireEvent.click(edit());
    await fireEvent.click(panel().getByRole('radio', { name: 'Everyone with Operator access' }));
    await fireEvent.click(panel().getByRole('button', { name: 'Save audience' }));
    await waitFor(() => expect(commands[1]).toMatchObject({ publicationRevision: 1, audience: { mode: 'everyone', users: [], groups: [] } }));
    const disable = () => panel().getByRole('button', { name: 'Disable availability' });
    await waitFor(() => expect(disable()).toBeEnabled());
    const withdraw = () => panel().getByRole('button', { name: 'Withdraw v1' });
    await fireEvent.click(disable());
    const cancel = panel().getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    expect(withdraw()).toHaveAccessibleDescription(/new runs.*other versions.*review history/i);
    await fireEvent.click(cancel);
    expect(disable()).toHaveFocus();
    expect(commands).toHaveLength(2);
    conflict = true;
    await fireEvent.click(disable());
    await fireEvent.click(withdraw());
    await screen.findByRole('alert');
    expect(disable()).toBeDisabled();
    conflict = false;
    await fireEvent.click(panel().getByRole('button', { name: 'Refresh current state' }));
    await waitFor(() => expect(disable()).toBeEnabled());
    await fireEvent.click(disable());
    await fireEvent.click(withdraw());
    await waitFor(() => expect(commands[2]).toMatchObject({ publicationRevision: 2, audience: { mode: 'nobody', users: [], groups: [] } }));
    await waitFor(() => expect(panel().getByRole('button', { name: 'Choose audience' })).toBeEnabled());
  });
});

describe('REQ-OPERATOR-049: management decisions and recovery', () => {
  it.each([undefined, false, true])('REQ-OPERATOR-223: loads logging=%s through the public client and saves the single execution-diagnostics switch', async initial => {
    let loggingEnabled = initial;
    let revision = operator.revision;
    let saved: unknown;
    serve = (url, init) => {
      const current = () => ({ ...operator, revision, policy: { ...policy, ...(loggingEnabled === undefined ? {} : { loggingEnabled }) } });
      if (url.pathname.endsWith('/capabilities') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        saved = body; loggingEnabled = body.loggingEnabled; revision++;
        return json(current());
      }
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), operator: current() }) : json({ items: [current()], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    const logging = await screen.findByRole('switch', { name: /Enable logging/ });
    expect(screen.getAllByRole('switch', { name: /Enable logging/ })).toHaveLength(1);
    expect((logging as HTMLInputElement).checked).toBe(initial ?? true);
    fireEvent.click(logging);
    fireEvent.click(screen.getByRole('button', { name: 'Save operator capabilities' }));
    await waitFor(() => expect(saved).toEqual({ revision: operator.revision, capabilities: [], loggingEnabled: !(initial ?? true) }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save operator capabilities' })).toBeEnabled());
    expect((screen.getByRole('switch', { name: /Enable logging/ }) as HTMLInputElement).checked).toBe(!(initial ?? true));
    expect(screen.getByText(/Privacy and security audits remain unchanged/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save operator capabilities' }));
    await waitFor(() => expect(saved).toEqual({ revision: operator.revision + 1, capabilities: [], loggingEnabled: !(initial ?? true) }));
  });

  it('distinguishes loading, empty and catalog failure with explicit retry', async () => {
    let resolve!: (value: Response) => void;
    serve = () => new Promise<Response>(done => { resolve = done; });
    render(() => <OperatorManagement userEmail="manager@example.test" />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading operators/i);
    resolve(json({ items: [], cursor: null }));
    expect(await screen.findByText(/no operators match/i)).toBeInTheDocument();
  });
  it('sends bounded cursor pagination and replaces the page instead of accumulating hidden records', async () => {
    serve = url => {
      expect(url.searchParams.get('limit')).toBe('50');
      return url.searchParams.get('cursor') === 'next'
        ? json({ items: [{ ...operator, id: 'operator-2', repositoryUrl: 'https://github.com/acme/second' }], cursor: null })
        : json({ items: [operator], cursor: 'next' });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('https://github.com/acme/second')).toBeInTheDocument();
    expect(screen.queryByText(operator.repositoryUrl)).not.toBeInTheDocument();
  });
  it('keeps a rejected source-edit secret out of the accessible error and clears the password', async () => {
    serve = (url, init) => url.pathname.endsWith('/source') && init?.method === 'POST'
      ? json({ error: 'fixture-private-pat rejected' }, 400)
      : url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement userEmail="manager@example.test" />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openSource();
    const secret = await screen.findByLabelText('Replacement repository-read PAT');
    fireEvent.input(secret, { target: { value: 'fixture-private-pat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace source' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/invalid/i);
    expect(alert).not.toHaveTextContent('fixture-private-pat');
    await waitFor(() => expect(secret).toHaveValue(''));
  });
  it('shows distinct discovery, approval and enablement and requires reconciliation after a stale promotion', async () => {
    serve = (url, init) => init?.method === 'POST' ? json({ error: 'Conflict' }, 409)
      : url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    expect(await within(await screen.findByRole('region', { name: 'Installed version' })).findByText('No version installed', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activate' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install operator' }));
    fireEvent.click(screen.getByRole('radio', { name: /GitHub release #456/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Install selected version' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/stale/i);
    expect(screen.getByRole('button', { name: 'Install selected version' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh current state' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Install selected version' })).not.toBeDisabled());
  });
  it('promotes an exact release without enabling, then explicitly enables and disables the named installation', async () => {
    let state: { releaseId: string | null; enabled: boolean; revision: number } = { releaseId: null, enabled: false, revision: 2 };
    serve = (url, init) => {
      if (url.pathname.endsWith('/promote')) {
        expect(JSON.parse(String(init?.body))).toEqual({ releaseId: release.id, revision: 2 });
        state = { releaseId: release.id, enabled: false, revision: 3 };
        return json({ ...installation, ...state });
      }
      if (url.pathname.endsWith('/enable')) {
        const body = JSON.parse(String(init?.body));
        expect(body.revision).toBe(state.revision);
        state = { ...state, enabled: body.enabled, revision: state.revision + 1 };
        return json({ ...installation, ...state });
      }
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), operator: { ...operator, name: 'Conductor Review' },
        releases: [{ ...release, approved: state.releaseId === release.id }],
        installations: [{ ...installation, ...state }] }) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install operator' }));
    fireEvent.click(screen.getByRole('radio', { name: /GitHub release #456/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Install selected version' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activate' })).not.toBeDisabled());
    expect(screen.queryByRole('link', { name: 'Run as yourself' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deactivate' })).not.toBeDisabled());
    expect(screen.queryByRole('link', { name: /run as yourself/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Review preparation.*protected.*pull request/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activate' })).toBeEnabled());
    expect(state.enabled).toBe(false);
    expect(screen.queryByRole('link', { name: 'Run as yourself' })).not.toBeInTheDocument();
  });
  it.each([true, false])('REQ-OPERATOR-058: AC1/2 management opens a Dispatcher with native approval=%s and an empty session catalog without starting until explicit submission', async nativeApproved => {
    const dispatcherPolicy = { capabilities: ['inference'], resourceProfileId: null,
      inference: { allowedSources: nativeApproved ? ['managed', 'pi-native'] : ['managed'], routeIds: ['account-default'],
        defaultRouteId: 'account-default', reasoningLevels: ['low'], defaultReasoningLevel: 'low', inheritUserDefaults: false } };
    const dispatcher = { ...operator, profile: 'dispatcher', repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher',
      policy: dispatcherPolicy };
    const writes: Array<{ path: string; body: unknown }> = [];
    serve = (url, init) => {
      if (init?.method === 'POST') {
        writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
        if (url.pathname === '/api/operator-activities') return json({ activityId: 'management-assessment', startCapability: 'm'.repeat(43), startExpiresAt: Date.now() + 30000 });
        if (url.pathname === '/api/operator-activities/management-assessment/start') return json({ ok: true });
        return json({ error: 'No session or configuration mutation authorized' }, 403);
      }
      if (url.pathname === '/api/sessions') return json({ sessions: [] });
      if (url.pathname.endsWith('/operator-1')) return json({ ...detail(), operator: dispatcher,
        releases: [{ ...release, name: 'Synthetic Application', application: { controlVersion: 1 } }],
        installations: [{ ...installation, enabled: true, releaseId: release.id, policy: dispatcherPolicy }] });
      if (url.pathname.endsWith('/preview')) return json({ name: 'Synthetic Application', version: 'v0.1.2', application: { controlVersion: 1 },
        inputSchema: { type: 'object', required: ['repository', 'pullRequest'], properties: {
          repository: { type: 'string', title: 'Repository' },
          pullRequest: { type: 'integer', title: 'Pull request number', minimum: 1 },
        } }, revision: installation.revision, guidedAssessment: false, guidedMode: null, requiresSourceHost: false });
      return url.pathname === '/api/operator-activities' ? json({ items: [] }) : json({ items: [dispatcher], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${dispatcher.repositoryUrl}` }));
    expect(screen.queryByRole('combobox', { name: 'test resource profile' })).not.toBeInTheDocument();
    await openAdvanced();
    expect(await screen.findByRole('heading', { name: 'Runtime permissions' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Run operator' }));
    expect(await screen.findByRole('heading', { name: 'Run Synthetic Application' })).toBeInTheDocument();
    expect(window.location.search).toContain('invoke=installation-1');
    expect(screen.queryByRole('region', { name: 'Installed version' })).not.toBeInTheDocument();
    const start = screen.getByRole('button', { name: 'Start run' });
    expect(start).toBeEnabled();
    expect(screen.queryByRole('combobox', { name: /source.*host/i })).not.toBeInTheDocument();
    expect(writes).toEqual([]);
    fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'selected/repository' } });
    fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '17' } });
    expect(writes).toEqual([]);
    fireEvent.click(start);
    expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
    // Exact public wire demonstrates no implicit session lifecycle/settings write,
    // no source identity in child input, and start bound to the returned Activity.
    expect(writes).toEqual([
      { path: '/api/operator-activities', body: { installationId: 'installation-1', revision: installation.revision, invocation: { repository: 'selected/repository', pullRequest: 17 } } },
      { path: '/api/operator-activities/management-assessment/start', body: { capability: 'm'.repeat(43) } },
    ]);
  });

  it('shows save success and failure next to Permissions rather than only at the page header', async () => {
    let fails = false;
    serve = (url, init) => url.pathname.endsWith('/grants') && init?.method === 'POST'
      ? fails ? json({ error: 'Conflict' }, 409) : json(operator)
      : url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions' }));
    const pane = screen.getByRole('region', { name: 'Access grants' });
    fireEvent.click(within(pane).getByRole('button', { name: 'Save permissions' }));
    await waitFor(() => expect(within(pane).getByRole('status')).toHaveTextContent(/permissions saved/i));
    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Save permissions' })).toBeEnabled());
    fails = true;
    fireEvent.click(within(pane).getByRole('button', { name: 'Save permissions' }));
    expect(await within(pane).findByRole('alert')).toHaveTextContent(/stale.*refresh/i);
  });

  it('confirms a restriction save beside its action without silently enabling the installation', async () => {
    serve = (url, init) => url.pathname.endsWith('/configure') && init?.method === 'POST'
      ? json({ ...installation, revision: 3 })
      : url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    fireEvent.click(await screen.findByRole('button', { name: 'Save restrictions for test' }));
    const installed = screen.getByRole('region', { name: 'Installed version' });
    await waitFor(() => expect(within(installed).getByRole('status')).toHaveTextContent(/restrictions saved/i));
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });

  it('shows verified tag and publication time on installed and selectable versions while labelling legacy records honestly', async () => {
    const tagged = { ...release, approved: true, tagName: 'v0.1.2', publishedAt: '2026-09-25T12:00:00Z' };
    serve = url => url.pathname.endsWith('/operator-1') ? json({ ...detail(), releases: [tagged, { ...release, id: 'release-legacy', githubReleaseId: 455 }],
      installations: [{ ...installation, releaseId: tagged.id }] }) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    const installed = await screen.findByRole('region', { name: 'Installed version' });
    expect(await within(installed).findByText(/v0\.1\.2.*25.*2026/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Versions & updates' }));
    expect(screen.getAllByText('GitHub release #455', { selector: 'strong' })[0]).toBeVisible();
    expect(screen.getByRole('radio', { name: /GitHub release #455/ })).toBeInTheDocument();
  });

  it('reconciles the operator revision after discovery before first installation', async () => {
    let revision = 3;
    let created: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/releases/refresh')) { revision = 4; return json({ items: [release] }); }
      if (url.pathname.endsWith('/installations')) { created = JSON.parse(String(init?.body)); return json({ ...installation, revision: 1 }, 201); }
      if (url.pathname.endsWith('/promote')) return json({ ...installation, releaseId: release.id, revision: 2 });
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), operator: { ...operator, revision }, installations: [] }) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Versions & updates' }));
    const refresh = await screen.findByRole('button', { name: 'Refresh releases' });
    fireEvent.click(refresh);
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Installed version' }));
    const install = await screen.findByRole('button', { name: 'Install operator' });
    await waitFor(() => expect(install).toBeEnabled());
    fireEvent.click(install);
    fireEvent.click(screen.getByRole('radio', { name: /GitHub release #456/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Install selected version' }));
    await waitFor(() => expect(created).toEqual({ name: 'default', policy, revision: 4 }));
  });
  it.each(['promotion failed', 'promotion response lost'])('reconciles a created but unpinned installation when %s without a duplicate or automatic enable', async outcome => {
    let installations: Array<Omit<typeof installation, 'releaseId'> & { releaseId: string | null }> = [];
    let creates = 0; let promotions = 0; let enables = 0;
    serve = (url, init) => {
      if (url.pathname.endsWith('/installations') && init?.method === 'POST') {
        creates++; installations = [{ ...installation, revision: 1 }]; return json(installations[0], 201);
      }
      if (url.pathname.endsWith('/promote')) {
        promotions++;
        if (promotions === 1) {
          if (outcome === 'promotion response lost') installations = [{ ...installations[0], releaseId: release.id, revision: 2 }];
          return json({ error: 'Uncertain promotion' }, 503);
        }
        installations = [{ ...installations[0], releaseId: release.id, revision: 2 }];
        return json(installations[0]);
      }
      if (url.pathname.endsWith('/enable')) enables++;
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), operator: { ...operator, revision: installations.length ? 4 : 3 }, installations }) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install operator' }));
    fireEvent.click(screen.getByRole('radio', { name: /GitHub release #456/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Install selected version' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/operation was not confirmed.*refresh current state/i);
    expect(creates).toBe(1);
    const refresh = screen.getByRole('button', { name: 'Refresh current state' });
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(refresh);
    if (outcome === 'promotion failed') {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Install operator' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Install operator' }));
      fireEvent.click(screen.getByRole('radio', { name: /GitHub release #456/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Install selected version' }));
      await waitFor(() => expect(promotions).toBe(2));
    } else {
      expect(await screen.findByText(`GitHub release #${release.githubReleaseId}`, { selector: 'strong' })).toBeInTheDocument();
      expect(promotions).toBe(1);
    }
    expect(creates).toBe(1);
    expect(enables).toBe(0);
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Installed version' }))
      .getByText('Installed — not enabled', { selector: '[role="status"]' })).toBeVisible());
  });

  it('requires an explicit configuration choice when more than one is enabled', async () => {
    serve = url => url.pathname.endsWith('/operator-1') ? json({ ...detail(), installations: [
      { ...installation, releaseId: release.id, enabled: true },
      { ...installation, id: 'installation-2', name: 'secondary', releaseId: release.id, enabled: true },
    ] }) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    const installed = await screen.findByRole('region', { name: 'Installed version' });
    expect(within(installed).getByText(/Enabled configurations: test, secondary/)).toBeInTheDocument();
    expect(within(installed).queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
    fireEvent.change(within(installed).getByRole('combobox', { name: 'Installed configuration' }), { target: { value: 'installation-2' } });
    expect(within(installed).getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
  });

  it('distinguishes an installed pin with unavailable release details from no installation', async () => {
    serve = url => url.pathname.endsWith('/operator-1') ? json({ ...detail(), installations: [{ ...installation, releaseId: 'missing-release' }] }) : json({ items: [operator], cursor: null });
    render(() => <OperatorManagement />);
    expect(await screen.findByText('Open this operator to review its verified versions and purpose.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    const installed = await screen.findByRole('region', { name: 'Installed version' });
    expect(within(installed).getByText('Installed version details unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install operator' })).not.toBeInTheDocument();
    expect(screen.queryByText('No version installed', { selector: 'p' })).not.toBeInTheDocument();
  });

  it('edits source with a blank write-only credential and clears it on submission', async () => {
    let saved: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/source')) { saved = JSON.parse(String(init?.body)); return json({ ...operator, revision: 4 }); }
      return url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openSource();
    const secret = await screen.findByLabelText('Replacement repository-read PAT');
    expect(secret).toHaveValue('');
    fireEvent.input(secret, { target: { value: 'fixture-replacement-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace source' }));
    await waitFor(() => expect(saved).toEqual({ revision: 3, repositoryUrl: operator.repositoryUrl, githubPat: 'fixture-replacement-secret' }));
    expect(secret).toHaveValue('');
    expect(screen.queryByText('fixture-replacement-secret')).not.toBeInTheDocument();
  });
  it('saves installation restrictions at the observed revision without discarding stored configuration', async () => {
    let saved: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/configure')) { saved = JSON.parse(String(init?.body)); return json(installation); }
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), installations: [{ ...installation, configuration: { repositoryId: 123 } }] }) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    expect(screen.queryByRole('textbox', { name: /configuration json/i })).not.toBeInTheDocument();
    await openAdvanced();
    fireEvent.click(await screen.findByRole('button', { name: 'Save restrictions for test' }));
    await waitFor(() => expect(saved).toEqual({ revision: 2, policy, configuration: { repositoryId: 123 } }));
  });
  it('explains global action limits and scope labels without raw capability keys or suggesting that an ID provisions resources', async () => {
    serve = url => url.pathname.endsWith('/access')
      ? json({ revision: 1, managers: grant, ceiling: { capabilities: ['session', 'pi', 'storage', 'inference', 'fetch'], resourceProfileIds: ['review-profile'] } })
      : json({ items: [], cursor: null });
    render(() => <ManagementAccessPanel />);
    const global = await screen.findByRole('region', { name: 'Operator eligibility and limits' });
    await openAccess('Capability limits');
    expect(await within(global).findByText(/upper limits.*not.*run/i)).toBeInTheDocument();
    expect(within(global).getByRole('switch', { name: /Session access/i })).toBeChecked();
    expect(within(global).getByRole('switch', { name: /Coding agent/i })).toBeChecked();
    expect(within(global).getByRole('switch', { name: /Scoped storage/i })).toBeChecked();
    expect(within(global).getByRole('switch', { name: /Inference/i })).toBeChecked();
    expect(within(global).getByRole('switch', { name: /Mediated requests/i })).toBeChecked();
    expect(within(global).queryByText(/^pi —/)).not.toBeInTheDocument();
    await openAccess('Advanced limits');
    fireEvent.click(within(global).getByText('Conductor request IDs (advanced)', { selector: 'summary' }));
    expect(within(global).getByText(/requested session and storage.*same allowed ID/i)).toBeInTheDocument();
    expect(within(global).getByText(/not profiles you create/i)).toBeInTheDocument();
    expect(within(global).getByRole('textbox', { name: /Allowed request IDs/i })).toHaveValue('review-profile');
  });

  it('REQ-OPERATOR-224: keeps private capability limits independent from curated limits without granting direct storage', async () => {
    const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
    const controls = { revision: 1, managers: grant, permissions, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] },
      capabilityLimits: { private: limits, curated: { ...limits, githubWrite: true } } };
    let saved: unknown;
    serve = (_url, init) => { if (init?.method === 'POST') saved = JSON.parse(String(init.body)); return json(controls); };
    render(() => <ManagementAccessPanel />);
    await openSources();
    const panel = await screen.findByRole('group', { name: 'Private operators' });
    expect(within(panel).getByRole('switch', { name: 'GitHub writes' })).not.toBeChecked();
    expect(within(panel).getByRole('switch', { name: 'Inference' })).toBeDisabled();
    expect(within(panel).getByRole('switch', { name: 'R2 storage' })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: localBuilds }));
    fireEvent.click(within(panel).getByRole('switch', { name: 'GitHub reads' }));
    expect(within(panel).getByRole('switch', { name: 'GitHub writes' })).toHaveAccessibleDescription(/github reads/i);
    fireEvent.click(saveAccess());
    await waitFor(() => expect(saved).toEqual({ ...controls, allowLocalBuilds: true, capabilityLimits: { private: { ...limits, githubRead: false },
      curated: controls.capabilityLimits.curated } }));
  });
  it('REQ-OPERATOR-049 AC7: announces the pending access save beside the locked form before confirming success', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    serve = (_url, init) => init?.method === 'POST' ? pending : json(accessPolicy);
    render(() => <ManagementAccessPanel />);
    const save = await screen.findByRole('button', { name: 'Save permissions' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(save).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/saving management access/i);
    finish(json({ ...accessPolicy, revision: 4 }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/management access saved/i));
    expect(save).toBeEnabled();
  });

  it('REQ-OPERATOR-049: administrators edit four independent audiences in Operators; managers cannot see the editor', async () => {
    const controls = { revision: 3, managers: grant, permissions, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
    let saved: unknown;
    let confirm!: () => void;
    const pending = new Promise<void>(resolve => { confirm = resolve; });
    serve = async (url, init) => {
      if (url.pathname.endsWith('/access')) {
        if (init?.method === 'POST') { saved = JSON.parse(String(init.body)); await pending; }
        return json(controls);
      }
      return json({ items: [], cursor: null });
    };
    const manager = render(() => <OperatorManagement />);
    await screen.findByText(/no operators match/i);
    expect(screen.queryByText('Access & Permissions')).not.toBeInTheDocument();
    manager.unmount();
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await screen.findByText('Access & Permissions'));
    await openAccess('Use operators');
    const use = await screen.findByRole('combobox', { name: 'Use operators' });
    fireEvent.change(use, { target: { value: 'everyone' } });
    await applySelection();
    expect(screen.getByRole('button', { name: 'Create private operators' })).toHaveAccessibleDescription('Nobody');
    expect(screen.getByRole('button', { name: 'Schedule operators' })).toHaveAccessibleDescription('Nobody');
    expect(screen.getByRole('button', { name: 'Manage shared operators' })).toHaveAccessibleDescription('manager@example.test');
    fireEvent.click(saveAccess());
    await waitFor(() => expect(saved).toMatchObject({ permissions: { ...permissions, use: { ...nobody, mode: 'everyone' } } }));
    const sections = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    for (const name of ['Submissions', 'Catalog', 'My activity']) {
      const link = sections.getByRole('link', { name });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      tap(link);
      const summary = screen.getByRole('button', { name: 'Use operators' });
      expect(summary).toBeVisible();
      expect(summary).toBeDisabled();
      expect(summary).toHaveAccessibleDescription('Everyone eligible');
      expect(window.location.search).toBe('?view=permissions');
    }
    confirm();
    await waitFor(() => expect(sections.getByRole('link', { name: 'Submissions' })).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(sections.getByRole('link', { name: 'Submissions' }));
    expect(await screen.findByRole('region', { name: 'Submissions' })).toBeVisible();
  });
  it('allows admin delegation through the Environment-owned global controls contract', async () => {
    const controls = { revision: 1, managers: grant, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
    let saved: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/access')) {
        if (init?.method === 'POST') saved = JSON.parse(String(init.body));
        return json(controls);
      }
      return json({ items: [], cursor: null });
    };
    render(() => <ManagementAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /remove.*manager@example.test/i }));
    fireEvent.input(screen.getByRole('combobox', { name: /users/i }), { target: { value: 'delegate' } });
    fireEvent.click(screen.getByRole('option', { name: /delegate@example.test/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save management access' }));
    await waitFor(() => expect(saved).toEqual({ revision: 1, managers: { users: ['delegate@example.test'], groups: [] }, ceiling: controls.ceiling }));
  });
  it('reloads configured identity choices during explicit stale-state reconciliation', async () => {
    let optionsReads = 0;
    let saves = 0;
    vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
      const url = new URL(input, window.location.origin);
      if (url.pathname.endsWith('/options')) {
        optionsReads++;
        return Promise.resolve(json({ ...choices, users: optionsReads === 1 ? ['manager@example.test'] : ['manager@example.test', 'delegate@example.test'] }));
      }
      if (url.pathname.endsWith('/grants') && init?.method === 'POST') {
        saves++; return Promise.resolve(json({ error: 'Stale' }, 409));
      }
      return Promise.resolve(url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null }));
    }));
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions' }));
    const grants = await screen.findByRole('region', { name: 'Access grants' });
    const search = (name: string) => {
      const group = within(grants).getByRole('group', { name });
      fireEvent.input(within(group).getByRole('combobox', { name: /users/i }), { target: { value: 'delegate' } });
      return within(group).queryByRole('option', { name: /delegate@example.test/i });
    };
    expect(search('Managers')).toBeNull();
    const save = within(grants).getByRole('button', { name: 'Save permissions' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(saves).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh current state' }));
    await waitFor(() => expect(within(grants).getByRole('button', { name: 'Save permissions' })).toBeEnabled());
    expect(search('Managers')).toBeVisible();
    expect(search('Runners')).toBeVisible();
    expect(optionsReads).toBe(2);
  });

  it('keeps manager and invoker grants independent in the public mutation contract', async () => {
    let saved: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/grants')) { saved = JSON.parse(String(init?.body)); return json(operator); }
      return url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions' }));
    const invokers = await screen.findByRole('group', { name: 'Runners' });
    fireEvent.input(within(invokers).getByRole('combobox', { name: /users/i }), { target: { value: 'invoker' } });
    tap(within(invokers).getByRole('option', { name: /invoker@example.test/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save permissions' }));
    await waitFor(() => expect(saved).toEqual({ revision: 3, managers: grant, invokers: { users: ['invoker@example.test'], groups: [] } }));
    expect(await screen.findByText('Permissions saved. Management does not grant execution.')).toBeInTheDocument();
  });
});


describe('REQ-OPERATOR-007: Conductor installation-only Pi reasoning', () => {
  it('saves the installation-only Low override without enabling the installation', async () => {
    let current = { ...installation, piReasoningOverride: undefined as string | undefined };
    let saved: Record<string, unknown> | undefined;
    serve = (url, init) => {
      if (url.pathname.endsWith('/configure') && init?.method === 'POST') {
        saved = JSON.parse(String(init.body));
        current = { ...current, piReasoningOverride: saved!.piReasoningOverride as string, revision: current.revision + 1 };
        return json(current);
      }
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), installations: [current] })
        : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    const override = await screen.findByRole('combobox', { name: 'test Pi reasoning' });
    expect(override).toHaveValue('');
    fireEvent.change(override, { target: { value: 'low' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restrictions for test' }));
    await waitFor(() => expect(saved).toMatchObject({ revision: 2, piReasoningOverride: 'low', policy }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'test Pi reasoning' })).toHaveValue('low'));
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });
});


describe('REQ-OPERATOR-007: management source approval controls', () => {
  const inference = { allowedSources: ['managed', 'pi-native'], routeIds: ['approved-route'], defaultRouteId: 'approved-route',
    reasoningLevels: ['low'], defaultReasoningLevel: 'low', inheritUserDefaults: false };

  it.each([
    { allowedSources: ['unapproved-source'] },
    { routeIds: ['approved-route', 'approved-route'] },
    { defaultRouteId: 'unapproved-route' },
    { reasoningLevels: ['unsupported-level'] },
    { defaultReasoningLevel: 'high' },
    { unexpectedAuthority: true },
  ])('rejects malformed inference restrictions from the management wire contract: %j', async invalid => {
    serve = () => json({ ...detail(), operator: { ...operator, policy: { ...policy, inference: { ...inference, ...invalid } } } });
    await expect(getManagedOperator(operator.id)).rejects.toThrow();
  });

  it('retains canonical operator and installation restrictions when saving unrelated settings through the real client', async () => {
    let operatorSave: any; let installationSave: any;
    const configuration = { unrelated: { keep: true } };
    serve = (url, init) => {
      const currentOperator = { ...operator, policy: { ...policy, inference } };
      const currentInstallation = { ...installation, policy: { ...policy, inference }, configuration, piReasoningOverride: 'low' };
      if (url.pathname.endsWith('/capabilities') && init?.method === 'POST') {
        operatorSave = JSON.parse(String(init.body));
        return json({ ...currentOperator, revision: 4 });
      }
      if (url.pathname.endsWith('/configure') && init?.method === 'POST') {
        installationSave = JSON.parse(String(init.body));
        return json({ ...currentInstallation, revision: 3 });
      }
      return url.pathname.endsWith('/operator-1') ? json({ ...detail(), operator: currentOperator, installations: [currentInstallation] })
        : json({ items: [currentOperator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    const native = await screen.findByRole('switch', { name: 'Operator approve Pi-native source' });
    expect(native).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Operator allow low reasoning' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Operator allow high reasoning' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: /Enable logging/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save operator capabilities' }));
    await waitFor(() => expect(operatorSave).toMatchObject({ inference, loggingEnabled: false }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save restrictions for test' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save restrictions for test' }));
    await waitFor(() => expect(installationSave).toEqual({ revision: 2, policy: { ...policy, inference }, configuration, piReasoningOverride: 'low' }));
  });

  it('preserves a Conductor restriction draft when changing Gateway reasoning and saving both edits', async () => {
    const savedPolicy = { ...policy, capabilities: ['inference'], inference };
    const currentOperator = { ...operator, policy: savedPolicy };
    let currentInstallation = { ...installation, policy: savedPolicy };
    let submitted: any;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      const url = new URL(input, window.location.origin);
      if (url.pathname.endsWith('/options')) return Promise.resolve(json({ ...choices,
        ceiling: { ...choices.ceiling, capabilities: ['inference'] },
        managedRoutes: [{ id: 'approved-route', label: 'Approved route', reasoningLevels: ['low'] }] }));
      if (url.pathname.endsWith('/configure') && init?.method === 'POST') {
        submitted = JSON.parse(String(init.body));
        currentInstallation = { ...currentInstallation, policy: submitted.policy, revision: currentInstallation.revision + 1 };
        return Promise.resolve(json(currentInstallation));
      }
      return Promise.resolve(url.pathname.endsWith('/operator-1')
        ? json({ ...detail(), operator: currentOperator, installations: [currentInstallation] })
        : json({ items: [currentOperator], cursor: null }));
    });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    const native = await screen.findByRole('switch', { name: 'test approve Pi-native source' });
    fireEvent.click(native);
    fireEvent.change(screen.getByRole('combobox', { name: 'test Managed reasoning' }), { target: { value: '' } });
    expect(native).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save restrictions for test' }));
    await waitFor(() => expect(submitted).toMatchObject({ policy: { inference: {
      allowedSources: ['managed'], defaultRouteId: 'approved-route', defaultReasoningLevel: null,
    } } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save restrictions for test' })).toBeEnabled());
    expect(screen.getByRole('switch', { name: 'test approve Pi-native source' })).not.toBeChecked();
    expect(screen.getByRole('combobox', { name: 'test Managed reasoning' })).toHaveValue('');
  });

  it('leaves legacy native approval off and requires explicit reasoning choices without broadening either policy', async () => {
    let saved: any;
    serve = (url, init) => {
      if (url.pathname.endsWith('/capabilities') && init?.method === 'POST') {
        saved = JSON.parse(String(init.body)); return json({ ...operator, policy: { ...policy, inference: saved.inference } });
      }
      return url.pathname.endsWith('/operator-1') ? json(detail()) : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: `Manage ${operator.repositoryUrl}` }));
    await openAdvanced();
    const native = await screen.findByRole('switch', { name: 'Operator approve Pi-native source' });
    expect(native).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'test approve Pi-native source' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'test approve Pi-native source' })).toBeDisabled();
    fireEvent.click(native);
    expect(screen.getByRole('switch', { name: 'Operator allow high reasoning' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: 'Operator allow low reasoning' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save operator capabilities' }));
    await waitFor(() => expect(saved).toMatchObject({ inference: { allowedSources: ['managed', 'pi-native'], routeIds: [],
      defaultRouteId: null, reasoningLevels: ['low'], defaultReasoningLevel: null, inheritUserDefaults: false } }));
    expect(screen.getByRole('switch', { name: 'test approve Pi-native source' })).not.toBeChecked();
  });
});

// Public options wire contract: bounded, unique nonsecret route metadata only.
describe('REQ-OPERATOR-007: management options route metadata decoding', () => {
  const route = { id: 'opus', label: 'Opus', reasoningLevels: ['minimal', 'low'] };
  it('decodes exact executable levels and accepts older choices without inventing route eligibility', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...choices, managedRoutes: [route] })));
    expect((await getManagementChoices()).managedRoutes).toEqual([route]);
    vi.stubGlobal('fetch', vi.fn(async () => json(choices)));
    expect((await getManagementChoices()).managedRoutes).toBeUndefined();
  });
  it.each([
    { case: 'untrimmed ID', managedRoutes: [{ ...route, id: ' opus' }] },
    { case: 'oversized ID', managedRoutes: [{ ...route, id: 'x'.repeat(129) }] },
    { case: 'oversized label', managedRoutes: [{ ...route, label: 'x'.repeat(257) }] },
    { case: 'unknown reasoning', managedRoutes: [{ ...route, reasoningLevels: ['automatic'] }] },
    { case: 'duplicate levels', managedRoutes: [{ ...route, reasoningLevels: ['low', 'low'] }] },
    { case: 'duplicate routes', managedRoutes: [route, route] },
    { case: 'too many routes', managedRoutes: Array.from({ length: 129 }, (_, index) => ({ ...route, id: `route-${index}` })) },
    { case: 'private binding', managedRoutes: [{ ...route, providerConfigId: 'private-provider-binding' }] },
  ])('rejects malformed or over-bounded route projection $case', async ({ managedRoutes }) => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...choices, managedRoutes })));
    await expect(getManagementChoices()).rejects.toThrow();
  });
});
