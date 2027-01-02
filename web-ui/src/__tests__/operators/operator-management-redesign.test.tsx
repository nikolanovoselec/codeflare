import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement, { ManagementAccessPanel } from '../../components/OperatorManagement';

const grant = { users: ['owner@example.test'], groups: [{ issuer: 'example', id: 'saved-group' }] };
const policy = { capabilities: ['session', 'storage'], resourceProfileId: 'review-profile' };
const operator = { id: 'operator-1', revision: 3, name: 'Conductor Review', description: 'Reviews pull requests at protected boundaries.',
  repositoryUrl: 'https://github.com/example/conductor', repositoryId: 123, profile: 'conductor', realm: 'internal',
  enabled: true, installedGithubReleaseId: 456, installedTagName: 'v0.1.2', installedPublishedAt: '2026-09-25T12:00:00Z', managers: grant, invokers: { users: [], groups: [] }, policy,
  source: { kind: 'github-release', repositoryUrl: 'https://github.com/example/conductor', repositoryId: 123,
    credentialConfigured: true, approvedWorkflow: null } };
const release = { id: 'release-1', operatorId: 'operator-1', githubReleaseId: 456, sourceCommit: 'abc', manifestDigest: 'a'.repeat(64),
  bundleDigest: 'b'.repeat(64), interfaceVersion: 1, approved: true, name: 'Conductor Review', description: operator.description,
  tagName: 'v0.1.2', publishedAt: '2026-09-25T12:00:00Z' };
const application = { controlVersion: 1 };
const inputSchema = { type: 'object', properties: {
  repository: { type: 'string', title: 'Repository' },
  pullRequest: { type: 'integer', title: 'Pull request number', minimum: 1 },
} };
const installed = { id: 'installation-1', operatorId: 'operator-1', name: 'default', releaseId: release.id, revision: 2, enabled: true, policy };
const choices = { users: ['owner@example.test'], groups: [], unresolvedGroups: ['not-verified'], capabilities: ['session', 'storage'],
  resourceProfileIds: ['review-profile'], ceiling: { capabilities: ['session', 'storage'], resourceProfileIds: ['review-profile'] } };
const json = (value: unknown) => new Response(JSON.stringify(value));
let serve: (url: URL, init?: RequestInit) => Promise<Response> | Response;
beforeEach(() => {
  window.history.replaceState({}, '', '/operators');
  serve = url => url.pathname.endsWith('/operator-1')
    ? json({ operator, releases: [release, { ...release, id: 'release-legacy', tagName: undefined, publishedAt: undefined, githubReleaseId: 455 }],
      installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
    : json({ items: [operator], cursor: null });
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    return Promise.resolve(url.pathname.endsWith('/options') ? json(choices) : serve(url, init));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open() {
  render(() => <OperatorManagement />);
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Conductor Review' }));
  await screen.findByRole('region', { name: 'Installed version' });
}

describe('REQ-OPERATOR-049: operator task hierarchy', () => {
  it('an administrator can require one assignment without activating or scheduling it', async () => {
    const changes: unknown[] = [];
    let saved = { persistent: false, persistenceRevision: 0 };
    serve = (url, init) => {
      if (init?.method === 'POST') {
        changes.push([url.pathname, JSON.parse(String(init.body))]);
        saved = { persistent: true, persistenceRevision: 1 };
        return json(saved);
      }
      return url.pathname.endsWith('/operator-1') ? json({ operator, releases: [release],
        installations: [{ ...installed, ...saved }], grants: { managers: grant, invokers: grant } })
        : json({ items: [operator], cursor: null });
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Conductor Review' }));
    const toggle = await screen.findByRole('switch', { name: 'Persistent' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/My Operators/);
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked(); // Never show an unconfirmed restriction as active.
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Persistent' })).toBeChecked());
    expect(changes).toEqual([['/api/operator-management/installations/installation-1/persistence', {
      revision: 2, operatorRevision: 3, persistenceRevision: 0, persistent: true }]]);
  });

  it('does not offer Persistent to a delegated manager', async () => {
    await open();
    expect(screen.queryByRole('switch', { name: 'Persistent' })).toBeNull();
  });

  it('REQ-OPERATOR-008/049: uses Administration section typography and centered navigation across all four admin views', async () => {
    // Exercise the cascade on visible controls. Actual line wrapping and hit targets need viewport acceptance.
    const styles = document.createElement('style');
    styles.textContent = ['design-tokens', 'administration', 'operator-management']
      .map(name => readFileSync(`src/styles/${name}.css`, 'utf8')).join('\n');
    document.head.append(styles);
    try {
      serve = url => url.pathname.endsWith('/access')
        ? json({ revision: 1, managers: grant, ceiling: choices.ceiling })
        : url.searchParams.get('view') === 'operators' ? json({ items: [], cursor: null, totals: { all: 0, pending: 0, approved: 0 } })
          : json({ items: [], cursor: null });
      render(() => <><div class="admin-panel-heading"><h2>Reference section</h2></div>
        <span style={{ color: 'var(--color-accent)' }}>Selected accent</span><OperatorManagement isAdmin /></>);
      const reference = getComputedStyle(screen.getByText('Reference section'));
      const accent = getComputedStyle(screen.getByText('Selected accent')).color;
      const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
      for (const [label, heading] of [['Catalog', 'Available operators'], ['Access & Permissions', 'Access & Permissions'],
        ['Submissions', 'Submissions'], ['My activity', 'My activity']]) {
        const link = nav.getByRole('link', { name: label });
        fireEvent.click(link);
        const title = await screen.findByRole('heading', { name: heading, level: 2 });
        const type = getComputedStyle(title);
        expect(type.fontSize).toBe(reference.fontSize);
        expect(type.fontWeight).toBe(reference.fontWeight);
        const selected = getComputedStyle(link);
        expect(selected.alignItems).toBe('center');
        expect(selected.justifyContent).toBe('center');
        expect(selected.color).toBe(accent);
        expect(nav.getAllByRole('link').filter(item => item !== link).every(item => getComputedStyle(item).color !== accent)).toBe(true);
        if (label === 'Catalog') {
          const catalog = within(screen.getByRole('region', { name: 'Operator catalog' }));
          expect(catalog.getByText(/manage shared registrations or inspect approved submissions/i)).toBeVisible();
          expect(getComputedStyle(await catalog.findByText(/no operators match/i)).textAlign).toBe('center');
        } else if (label === 'Access & Permissions') {
          await fireEvent.click(await screen.findByRole('button', { name: 'Capability limits' }));
          expect(getComputedStyle(await screen.findByText(/upper limits.*not.*run/i)).textAlign).not.toBe('center');
        } else {
          const empty = await screen.findByText(label === 'Submissions' ? /no submissions on this page/i : /no owned activity/i);
          expect(getComputedStyle(empty).textAlign).toBe('center');
        }
      }
    } finally { styles.remove(); }
  });

  it('REQ-OPERATOR-049 AC6/7: moves keyboard focus across available destinations without navigating or discarding edits', async () => {
    render(() => <OperatorManagement isAdmin canUse={false} />);
    const nav = within(screen.getByRole('navigation', { name: 'Operators navigation' }));
    const catalog = nav.getByRole('link', { name: 'Catalog' });
    const access = nav.getByRole('link', { name: 'Access & Permissions' });
    const submissions = nav.getByRole('link', { name: 'Submissions' });
    fireEvent.click(await screen.findByRole('button', { name: 'Register operator' }));
    const source = screen.getByRole('textbox', { name: 'GitHub repository URL' });
    fireEvent.input(source, { target: { value: operator.repositoryUrl } });
    catalog.focus();
    fireEvent.keyDown(catalog, { key: 'ArrowRight' });
    expect(submissions).toHaveFocus();
    fireEvent.keyDown(submissions, { key: 'ArrowRight' });
    expect(access).toHaveFocus();
    fireEvent.keyDown(access, { key: 'End' });
    expect(submissions).toHaveFocus();
    fireEvent.keyDown(submissions, { key: 'Home' });
    expect(access).toHaveFocus();
    fireEvent.keyDown(access, { key: 'ArrowLeft', altKey: true });
    expect(access).toHaveFocus();
    expect(nav.getByRole('link', { current: 'page' })).toBe(catalog);
    expect(source).toHaveValue(operator.repositoryUrl);
    expect(location.search).toBe('');
  });

  it('REQ-OPERATOR-049 AC6/7: traverses installed sections by keyboard without selecting a version or leaving the active pane', async () => {
    await open();
    const nav = within(screen.getByRole('navigation', { name: 'Operator sections' }));
    const installed = nav.getByRole('button', { name: 'Installed version' });
    const permissions = nav.getByRole('button', { name: 'Permissions' });
    installed.focus();
    fireEvent.keyDown(installed, { key: 'ArrowLeft' });
    expect(permissions).toHaveFocus();
    expect(installed).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(permissions);
    expect(screen.getByRole('region', { name: 'Access grants' })).toBeVisible();
    expect(permissions).toHaveAttribute('aria-pressed', 'true');
  });

  it('REQ-OPERATOR-067 AC3: Escape closes a pending search, clears filters and returns focus to Search', async () => {
    render(() => <OperatorManagement isAdmin />);
    const toggle = await screen.findByRole('button', { name: 'Search operators' });
    fireEvent.click(toggle);
    const input = screen.getByRole('searchbox', { name: 'Search operators' });
    await waitFor(() => expect(input).toHaveFocus());
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'dispatcher' } });
    fireEvent.input(input, { target: { value: 'draft' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(toggle).toHaveFocus();
    expect(location.search).toBe('');
    fireEvent.click(toggle);
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('');
  });

  it('keeps unavailable activity and retry inside the list panel and restores its empty state', async () => {
    window.history.replaceState({}, '', '/operators?view=activity');
    serve = () => new Response('{}', { status: 503 });
    render(() => <OperatorManagement isAdmin />);
    const activity = within(await screen.findByRole('region', { name: 'My activity' }));
    const alert = await activity.findByRole('alert');
    expect(alert).toHaveTextContent(/could not be confirmed/i);
    serve = () => json({ items: [] });
    fireEvent.click(activity.getByRole('button', { name: 'Refresh activities' }));
    expect(await activity.findByText('No owned activity.')).toBeVisible();
    expect(activity.queryByRole('alert')).toBeNull();
  });

  it('presents the authored name, category and verified installed version in the catalog instead of an opaque release number', async () => {
    render(() => <OperatorManagement />);
    const catalog = await screen.findByRole('region', { name: 'Operator catalog' });
    const row = (await within(catalog).findByRole('button', { name: 'Manage Conductor Review' })).closest('li')!;
    expect(within(row).getByText('Conductor Review', { selector: 'strong' })).toBeInTheDocument();
    expect(within(row).getByText('Conductor')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('(Conductor)');
    expect(row).toHaveTextContent('v0.1.2');
    expect(row).toHaveTextContent(/Published.*2026/);
    expect(row).not.toHaveTextContent('Pinned release #456');
    expect(within(catalog).queryByRole('heading', { name: 'Catalog' })).not.toBeInTheDocument();
  });

  it('REQ-OPERATOR-049: labels catalog enablement concisely for enabled and disabled operators', async () => {
    serve = () => json({ items: [operator, { ...operator, id: 'disabled', enabled: false, name: 'Disabled operator' }], cursor: null });
    render(() => <OperatorManagement />);
    const catalog = await screen.findByRole('region', { name: 'Operator catalog' });
    const enabledRow = (await within(catalog).findByRole('button', { name: 'Manage Conductor Review' })).closest('li')!;
    const disabledRow = (await within(catalog).findByRole('button', { name: 'Manage Disabled operator' })).closest('li')!;
    expect(within(enabledRow).getByText('Enabled')).toBeInTheDocument();
    expect(within(disabledRow).getByText('Disabled')).toBeInTheDocument();
    expect(enabledRow).not.toHaveTextContent('Enabled for new runs');
  });

  it('presents first-party display names without replacing verified package identity or collapsing release details into status', async () => {
    const firstParty = { ...operator, repositoryId: 1380652764, repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-conductor' };
    serve = url => url.pathname.endsWith('/operator-1')
      ? json({ operator: firstParty, releases: [release], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
      : json({ items: [firstParty], cursor: null });
    render(() => <OperatorManagement />);
    const catalog = await screen.findByRole('region', { name: 'Operator catalog' });
    const row = (await within(catalog).findByRole('button', { name: 'Manage Pull Request Reviewer' })).closest('li')!;
    expect(within(row).getByText('Pull Request Reviewer', { selector: 'strong' })).toBeInTheDocument();
    expect(within(row).getByText('v0.1.2')).toBeInTheDocument();
    expect(within(row).getByText(/Published.*2026/)).toBeInTheDocument();
    expect(within(row).getByText('Enabled')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Manage Pull Request Reviewer' }));
    expect(await screen.findByRole('heading', { name: 'Pull Request Reviewer' })).toBeInTheDocument();
    expect(screen.getByText('Conductor Review', { selector: 'dd' })).toBeInTheDocument();
    const technical = screen.getByText('Technical details', { selector: 'summary' }).parentElement!;
    expect(technical).toHaveTextContent('Core contract version');
    expect(technical).toHaveTextContent('Interface version');
    expect(technical).toHaveTextContent(/not the installed release version/);
  });

  it('presents the metadata package name unchanged even for the historical first-party Dispatcher', async () => {
    serve = () => json({ items: [{ ...operator, repositoryId: 1380652724,
      repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher',
      profile: 'dispatcher', name: 'Renovate Dispatcher' }], cursor: null });
    render(() => <OperatorManagement />);
    const row = (await screen.findByRole('button', { name: 'Manage Renovate Dispatcher' })).closest('li')!;
    expect(within(row).getByText('Renovate Dispatcher', { selector: 'strong' })).toBeInTheDocument();
    expect(within(row).getByText('Dispatcher')).toBeInTheDocument();
    expect(row).not.toHaveTextContent('(Dispatcher)');
  });

  it('does not rewrite package names according to repository identity', async () => {
    const impersonators = [
      { ...operator, id: 'third-party', name: 'Renovate Dispatcher', profile: 'dispatcher', repositoryId: 818,
        repositoryUrl: 'https://github.com/acme/renovate-dispatcher' },
      { ...operator, id: 'wrong-id', name: 'Renovate Dispatcher', profile: 'dispatcher', repositoryId: 819,
        repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher' },
    ];
    serve = () => json({ items: impersonators, cursor: null });
    render(() => <OperatorManagement />);
    expect(await screen.findAllByRole('button', { name: 'Manage Renovate Dispatcher' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Manage Renovate Manager' })).not.toBeInTheDocument();
  });

  it('REQ-OPERATOR-058: opens declared input fields only in the application form without preparing activity', async () => {
    const dispatcher = { ...operator, name: 'Renovate Dispatcher', profile: 'dispatcher',
      repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher', repositoryId: 1380652724 };
    let preparations = 0;
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') preparations++;
      if (url.pathname.endsWith('/preview')) return json({ name: 'Renovate Dispatcher', version: 'v0.1.2', application, inputSchema, revision: installed.revision, guidedAssessment: false, guidedMode: null, requiresSourceHost: false });
      if (url.pathname.endsWith('/operator-1')) return json({ operator: dispatcher, releases: [{ ...release, application, name: 'Renovate Dispatcher' }], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } });
      return json({ items: [dispatcher], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Renovate Dispatcher' }));
    await screen.findByRole('region', { name: 'Installed version' });
    expect(screen.queryByRole('textbox', { name: 'Repository to assess' })).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'Pull request to assess' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Run operator' }));
    expect(await screen.findByRole('textbox', { name: 'Repository' })).toHaveValue('');
    expect(screen.getByRole('spinbutton', { name: 'Pull request number' })).toHaveValue(null);
    fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '1299' } });
    expect(screen.getByRole('spinbutton', { name: 'Pull request number' })).toHaveValue(1299);
    expect(preparations).toBe(0);
    fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'changed/repository' } });
    expect(screen.getByRole('textbox', { name: 'Repository' })).toHaveValue('changed/repository');
    expect(preparations).toBe(0);
  });

  it('REQ-OPERATOR-058: never supplies a universal repository or PR when no target was selected', async () => {
    const dispatcher = { ...operator, name: 'Renovate Dispatcher', profile: 'dispatcher',
      repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher', repositoryId: 1380652724 };
    serve = url => url.pathname.endsWith('/operator-1')
      ? json({ operator: dispatcher, releases: [{ ...release, application, name: 'Renovate Dispatcher' }], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
      : url.pathname.endsWith('/preview') ? json({ name: 'Renovate Dispatcher', version: 'v0.1.2', application, inputSchema, revision: installed.revision, guidedAssessment: false, guidedMode: null, requiresSourceHost: false })
      : json({ items: [dispatcher], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage Renovate Dispatcher' }));
    await screen.findByRole('region', { name: 'Installed version' });
    fireEvent.click(screen.getByRole('link', { name: 'Run operator' }));
    expect(await screen.findByRole('textbox', { name: 'Repository' })).toHaveValue('');
    expect(screen.getByRole('spinbutton', { name: 'Pull request number' })).toHaveValue(null);
  });

  it('refreshes verified metadata for an older installed pin without changing its enablement', async () => {
    const old = { ...release, tagName: undefined, publishedAt: undefined };
    let refreshed = false;
    serve = url => url.pathname.endsWith('/releases/refresh')
      ? (refreshed = true, json({ items: [release] }))
      : url.pathname.endsWith('/operator-1')
        ? json({ operator, releases: [refreshed ? release : old], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
        : json({ items: [operator], cursor: null });
    await open();
    const pane = screen.getByRole('region', { name: 'Installed version' });
    expect(pane).toHaveTextContent('Publication time unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh release details' }));
    await waitFor(() => expect(refreshed).toBe(true));
    await waitFor(() => expect(pane).toHaveTextContent(/v0\.1\.2.*Published.*2026/));
    expect(pane).toHaveTextContent('Enabled for new runs');
  });

  it('does not claim publication time is missing when only the version label is absent', async () => {
    serve = url => url.pathname.endsWith('/operator-1')
      ? json({ operator, releases: [{ ...release, tagName: undefined }], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
      : json({ items: [operator], cursor: null });
    await open();
    const pane = screen.getByRole('region', { name: 'Installed version' });
    expect(pane).toHaveTextContent(/Published.*2026/);
    expect(pane).toHaveTextContent('Version label unavailable for this release.');
    expect(pane).not.toHaveTextContent('Publication time unavailable for this release.');
  });

  it('shows the selected installed version alongside the count when two configurations have one enabled pin', async () => {
    serve = url => url.pathname.endsWith('/operator-1') ? json({ operator, releases: [release], installations: [installed, { ...installed, id: 'installation-2', enabled: false }], grants: { managers: grant, invokers: { users: [], groups: [] } } })
      : json({ items: [{ ...operator, installationCount: 2 }], cursor: null });
    render(() => <OperatorManagement />);
    const catalog = await screen.findByRole('region', { name: 'Operator catalog' });
    const row = (await within(catalog).findByRole('button', { name: 'Manage Conductor Review' })).closest('li')!;
    expect(row).toHaveTextContent('2 configurations');
    expect(row).toHaveTextContent('Installed v0.1.2');
    expect(row).toHaveTextContent(/Published.*2026/);
  });

  it('does not pretend an unverified installed version is a release number', async () => {
    serve = url => url.pathname.endsWith('/operator-1') ? json({ operator, releases: [release], installations: [installed], grants: { managers: grant, invokers: { users: [], groups: [] } } })
      : json({ items: [{ ...operator, installedTagName: undefined, installedPublishedAt: undefined }], cursor: null });
    render(() => <OperatorManagement />);
    const catalog = await screen.findByRole('region', { name: 'Operator catalog' });
    const row = (await within(catalog).findByRole('button', { name: 'Manage Conductor Review' })).closest('li')!;
    expect(row).toHaveTextContent('Installed version details unavailable');
    expect(catalog).not.toHaveTextContent('Pinned release #456');
  });
  it('reveals Search beside Register, filters as the person types, and clears on close without a submit', async () => {
    const queries: string[] = [];
    serve = url => { queries.push(url.searchParams.get('query') ?? ''); return json({ items: [operator], cursor: null }); };
    render(() => <OperatorManagement />);
    const toggle = await screen.findByRole('button', { name: 'Search operators' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.input(screen.getByRole('searchbox', { name: 'Search operators' }), { target: { value: 'Review' } });
    await waitFor(() => expect(queries).toContain('Review'));
    expect(window.location.search).toContain('query=Review');
    expect(screen.queryByRole('button', { name: /^search$/i })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() => expect(queries[queries.length - 1]).toBe(''));
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it.each([true, false])('keeps the latest operator detail after reopening a row (admin=%s)', async isAdmin => {
    const normal = serve;
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    let first = true;
    serve = url => {
      if (!first || !url.pathname.endsWith('/operator-1')) return normal(url);
      first = false;
      return pending;
    };
    render(() => <OperatorManagement isAdmin={isAdmin} />);
    const manage = () => screen.findByRole('button', { name: 'Manage Conductor Review' });
    fireEvent.click(await manage());
    await screen.findByText('Loading operator details…');
    fireEvent.click(screen.getByRole('button', { name: 'Back to catalog' }));
    fireEvent.click(await manage());
    await screen.findByRole('heading', { name: operator.name });
    finish(json({ operator: { ...operator, name: 'Old name' }, releases: [release],
      installations: [installed], grants: { managers: grant, invokers: grant } }));
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(screen.getByRole('heading', { name: operator.name })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores late search responses when a newer search has already resolved', async () => {
    let finish!: (response: Response) => void;
    serve = url => url.searchParams.get('query') === 'old'
      ? new Promise<Response>(resolve => { finish = resolve; })
      : json({ items: [{ ...operator, name: url.searchParams.get('query') || 'Conductor Review' }], cursor: null });
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: 'Search operators' }));
    const input = screen.getByRole('searchbox', { name: 'Search operators' });
    fireEvent.input(input, { target: { value: 'old' } });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.input(input, { target: { value: 'new' } });
    expect(await screen.findByText('new', { selector: 'strong' })).toBeInTheDocument();
    finish(json({ items: [{ ...operator, name: 'stale' }], cursor: null }));
    await waitFor(() => expect(screen.queryByText('stale', { selector: 'strong' })).not.toBeInTheDocument());
  });

  it('separates verified package identity from the category and keeps source replacement out of restrictions', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'Conductor Review' })).toBeInTheDocument();
    expect(screen.getByText('Conductor')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Installed version' })).toHaveTextContent('v0.1.2');
    expect(screen.getByText('Conductor Review', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText(/protected pull request boundary/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Runtime permissions' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'default resource profile' })).toHaveValue('review-profile');
    expect(screen.getByText(/Environment.*allow/i)).toBeInTheDocument();
    expect(screen.getByText('Change source', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByText('Technical details', { selector: 'summary' })).toBeInTheDocument();
  });

  it('explains that allowed scope IDs match requests rather than creating profiles', async () => {
    serve = url => url.pathname.endsWith('/access')
      ? json({ revision: 1, managers: grant, ceiling: choices.ceiling }) : json({ items: [], cursor: null });
    render(() => <ManagementAccessPanel />);
    await fireEvent.click(await screen.findByRole('button', { name: 'Capability limits' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Advanced limits' }));
    const advanced = await screen.findByText('Conductor request IDs (advanced)', { selector: 'summary' });
    fireEvent.click(advanced);
    expect(advanced.parentElement).toHaveTextContent(/not create a session or configure storage/i);
    expect(advanced.parentElement).toHaveTextContent(/same allowed ID/i);
  });

  it('offers each alternative version once with its description and publication date beside the choice', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Versions & updates' }));
    const pane = screen.getByRole('region', { name: 'Versions and updates' });
    const choice = within(pane).getByRole('radio', { name: /version unavailable/i });
    expect(choice.closest('label')).toHaveTextContent(/Publication time unavailable/);
    expect(choice.closest('label')).toHaveTextContent('Reviews pull requests at protected boundaries.');
    expect(within(pane).getAllByText('Reviews pull requests at protected boundaries.')).toHaveLength(1);
    expect(within(pane).getByRole('button', { name: 'Install selected version' })).toBeDisabled();
  });

  it('edits the operator capability ceiling after registration without silently editing an installation or keeping it enabled', async () => {
    let currentOperator = operator;
    let currentInstallation = installed;
    let saved: unknown;
    serve = (url, init) => {
      if (url.pathname.endsWith('/capabilities') && init?.method === 'POST') {
        saved = JSON.parse(String(init.body));
        currentOperator = { ...operator, revision: 4, policy: { ...policy, capabilities: ['session'] } };
        currentInstallation = { ...installed, enabled: false, revision: 3 };
        return json(currentOperator);
      }
      return url.pathname.endsWith('/operator-1')
        ? json({ operator: currentOperator, releases: [release], installations: [currentInstallation], grants: { managers: grant, invokers: { users: [], groups: [] } } })
        : json({ items: [currentOperator], cursor: null });
    };
    await open();
    const capabilities = within(screen.getByRole('region', { name: 'Runtime permissions' })).getByRole('group', { name: 'Operator capabilities' });
    fireEvent.click(within(capabilities).getByRole('switch', { name: /Scoped storage/i }));
    fireEvent.click(within(capabilities).getByRole('button', { name: 'Save operator capabilities' }));
    await waitFor(() => expect(saved).toEqual({ revision: 3, capabilities: ['session'], loggingEnabled: true }));
    expect(await screen.findByRole('button', { name: 'Activate' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Installation restrictions' })).toHaveTextContent(/storage.*unavailable/i);
  });

  it('keeps saved missing grants, distinguishes unverified choices and shows local save feedback', async () => {
    let saved: unknown;
    const original = serve;
    serve = (url, init) => url.pathname.endsWith('/grants') && init?.method === 'POST'
      ? (saved = JSON.parse(String(init.body)), json(operator)) : original(url, init);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }));
    const pane = screen.getByRole('region', { name: 'Access grants' });
    expect(within(pane).getByRole('group', { name: 'Managers' })).toBeInTheDocument();
    expect(within(pane).getByRole('group', { name: 'Runners' })).toBeInTheDocument();
    expect(within(pane).getByText(/unverified configured groups cannot be assigned: not-verified/i)).toBeInTheDocument();
    const managers = within(within(pane).getByRole('group', { name: 'Managers' }));
    expect(managers.getByText(/saved-group.*retained/i)).toBeVisible();
    expect(managers.getByRole('button', { name: /remove.*saved-group/i })).toBeVisible();
    expect(managers.getByText(/2 selected/i)).toBeVisible();
    fireEvent.click(within(pane).getByRole('button', { name: 'Save permissions' }));
    await waitFor(() => expect(saved).toMatchObject({ managers: grant }));
    expect(await within(pane).findByText(/permissions saved/i)).toBeVisible();
  });
});
