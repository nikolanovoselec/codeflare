import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement from '../../components/OperatorManagement';
import { withdrawCatalogOperator } from '../../api/operator-management';

const base = '/api/operator-management/operators';
const grants = { managers: { users: ['manager@example.test'], groups: [] }, invokers: { users: [], groups: [] } };
const policy = { capabilities: [], resourceProfileId: null };
const choices = { users: ['user@example.test'], groups: [], capabilities: [], resourceProfileIds: [],
  ceiling: { capabilities: [], resourceProfileIds: [] } };
const repositoryUrl = 'https://github.com/acme/alerts';
const central = { id: 'central', revision: 3, name: 'Alerts', profile: 'dispatcher', realm: 'internal', enabled: false,
  repositoryId: 42, repositoryUrl, ...grants, policy, source: { kind: 'github-release', repositoryId: 42, repositoryUrl,
    credentialConfigured: true, approvedWorkflow: null } };
const approved = { id: 'submission-a', name: 'Release brief', version: 'local-123456789abc', approved: true, valid: true,
  description: 'Report tagged releases.', source: 'local-build', repositoryUrl: null, manifestDigest: 'a'.repeat(64),
  bundleDigest: '123456789abcdef0'.repeat(4), permissions: ['GitHub read'], capabilities: ['fetch'],
  destinations: ['api.github.com'], setup: ['repository'] };
const submitted = { id: 'curated-brief', catalogOnly: true, revision: 2, profile: 'dispatcher', name: approved.name,
  version: approved.version, description: approved.description, publication: null };
const catalog = { controlsRevision: 7, publications: [] };
const sharedDetail = { operator: central, catalog, releases: [{ id: 'alerts-v1', operatorId: central.id, name: central.name,
  githubReleaseId: 71, sourceCommit: 'c'.repeat(40), bundleDigest: 'b'.repeat(64), manifestDigest: 'd'.repeat(64),
  tagName: 'v1', interfaceVersion: 1, approved: false }], installations: [], grants };
const submittedDetail = { operator: submitted, catalog, releases: [approved] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let serve: (url: URL, init: RequestInit) => Response | Promise<Response>;
beforeEach(() => {
  window.history.replaceState({}, '', '/operators');
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, location.origin);
    if (url.pathname.endsWith('/options')) return json(choices);
    return serve(url, init);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const inspect = () => screen.findByRole('button', { name: /inspect.*release brief/i });
const availability = () => within(screen.getByRole('region', { name: 'Catalog availability' }));
const displayName = /catalog display name/i;
const saveName = /save (?:catalog )?(?:display )?name/i;

const githubFacts = { name: 'Release brief', description: 'Report tagged releases.', source: 'github-release', repositoryUrl,
  capabilities: ['fetch'], permissions: ['GitHub read'], setup: ['repository'], destinations: ['api.github.com'] };
const previous = { ...approved, ...githubFacts, id: 'release-1', version: 'v0.3.1' };
const earlier = { ...previous, id: 'release-0', version: 'v0.3.0', bundleDigest: '4'.repeat(64) };
const everyone = { releaseId: earlier.id, revision: 1, audience: { mode: 'everyone', users: [], groups: [] } };
const selected = { releaseId: previous.id, revision: 1, audience: { mode: 'selected', users: choices.users, groups: [] } };
const githubRow = { ...submitted, source: 'github-release', repositoryUrl, version: previous.version, publication: selected,
  updatePin: { releaseId: previous.id, controlsRevision: 7, publishedAt: '2026-10-10T00:00:00Z' } };
const githubDetail = { operator: githubRow, releases: [previous, earlier], catalog: { ...catalog, publications: [selected, everyone] } };
const candidate = { ...githubFacts, id: 'update-2', version: 'v0.3.2', applicationId: 'release-brief', repositoryId: 417,
  bundleDigest: '5'.repeat(64), manifestDigest: '6'.repeat(64), fingerprint: '7'.repeat(64), githubReleaseId: 42,
  workflowId: 9, workflowRef: '.github/workflows/release.yml@refs/heads/main', sourceCommit: 'c'.repeat(40),
  compilerCommit: 'a'.repeat(40), publishedAt: '2026-10-11T00:00:00Z', runId: 701, runAttempt: 1, artifactDigest: '8'.repeat(64),
  permissions: ['GitHub read', 'Inference'], capabilities: ['fetch', 'inference'], changes: ['Version', 'Build', 'Permissions added: Inference'] };
const updatePath = `${base}/${githubRow.id}/catalog-update`;
const check = { action: 'check', releaseId: previous.id, revision: githubRow.revision, controlsRevision: 7 };
const checkButton = () => screen.findByRole('button', { name: 'Check for updates' });
const approveUpdate = () => screen.findByRole('button', { name: 'Approve v0.3.2' });

describe('REQ-OPERATOR-242: Catalog update inspection', () => {
  it('REQ-OPERATOR-242 AC6: announces an in-progress safety review without enabling approval', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const commands: string[] = [];
    serve = (url, init) => {
      if (init.method === 'POST') {
        const { action } = JSON.parse(String(init.body));
        commands.push(action);
        return action === 'check' ? json({ candidate }) : pending;
      }
      return url.pathname === base ? json({ items: [githubRow], cursor: null }) : json(githubDetail);
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    fireEvent.click(await checkButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Review safety with Codeflare' }));
    const updates = within(screen.getByRole('region', { name: 'GitHub updates' }));
    expect(updates.getAllByRole('status').some(status => /reviewing safety/i.test(status.textContent ?? ''))).toBe(true);
    expect(await approveUpdate()).toBeDisabled();
    finish(json({}, 503));
    expect(await updates.findByRole('alert')).toHaveTextContent(/check for updates again/i);
    expect(await approveUpdate()).toBeDisabled();
    expect(commands).toEqual(['check', 'assess']);
  });

  it('reviews the exact update without approval and refuses mismatched evidence', async () => {
    const actions: unknown[] = [];
    const report = { fingerprint: candidate.fingerprint, bundleDigest: candidate.bundleDigest, sourceCommit: candidate.sourceCommit,
      modulesChecked: 3, signals: ['dynamic-code'], addedPermissions: ['Inference'], addedCapabilities: ['inference'],
      addedDestinations: [], addedSetup: [], recommendation: 'hold' };
    serve = (url, init) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        actions.push(body);
        if (body.action === 'check') return json({ candidate });
        return json(actions.length === 2 ? report : { ...report, fingerprint: '9'.repeat(64) });
      }
      return url.pathname === base ? json({ items: [githubRow], cursor: null }) : json(githubDetail);
    };
    render(() => <OperatorManagement isAdmin canUse={false} />);
    fireEvent.click(await checkButton());
    fireEvent.click(await screen.findByRole('button', { name: /review update.*release brief/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review safety with Codeflare' }));
    const result = await screen.findByRole('region', { name: 'Codeflare safety review' });
    expect(result).toHaveTextContent(/hold approval/i);
    expect(result).toHaveTextContent(/dynamic code/i);
    expect(result).toHaveTextContent(/Inference/);
    expect(result).toHaveTextContent(/not.*run/i);
    expect(result).toHaveTextContent(candidate.sourceCommit);
    fireEvent.click(screen.getByRole('button', { name: 'Review again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/check for updates again/i);
    expect(screen.queryByRole('region', { name: 'Codeflare safety review' })).toBeNull();
    expect(await approveUpdate()).toBeDisabled();
    const assessment = { ...check, action: 'assess', fingerprint: candidate.fingerprint };
    expect(actions).toEqual([check, assessment, assessment]);
  });

  it('checks only approved GitHub submissions on this page and compares before approving without publishing', async () => {
    const commands: unknown[] = [];
    const local = { ...submitted, id: 'local', name: 'Local brief', source: 'local-build' };
    const next = { ...previous, id: candidate.id, version: candidate.version, manifestDigest: candidate.manifestDigest,
      bundleDigest: candidate.bundleDigest, capabilities: candidate.capabilities, permissions: candidate.permissions };
    let saved = false;
    serve = (url, init) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        commands.push({ path: url.pathname, body });
        if (body.action === 'check') return json({ candidate });
        saved = true;
        return json({ releaseId: candidate.id, fingerprint: candidate.fingerprint });
      }
      const operator = saved ? { ...githubRow, version: next.version, publication: null,
        updatePin: { ...githubRow.updatePin, releaseId: next.id, publishedAt: candidate.publishedAt } } : githubRow;
      if (url.pathname === base) return json({ items: [central, local, operator], cursor: 'next' });
      return json({ ...githubDetail, operator, releases: saved ? [next, previous, earlier] : [previous, earlier] });
    };
    render(() => <OperatorManagement isAdmin canUse={false} />);
    expect((await screen.findByRole('button', { name: 'Manage Alerts' })).closest('li')).toHaveTextContent(/shared registration/i);
    expect((await inspect()).closest('li')).toHaveTextContent(/v0.3.1.*1 selected/i);
    expect(commands).toEqual([]);
    fireEvent.click(await checkButton());
    const review = await screen.findByRole('button', { name: /review update.*release brief/i });
    expect(review.closest('li')).toHaveTextContent(/update available.*v0.3.2/i);
    fireEvent.click(review);
    const panel = await screen.findByRole('region', { name: 'GitHub updates' });
    await approveUpdate();
    expect(panel).toHaveTextContent(/v0.3.1.*1 selected.*v0.3.2.*not approved/i);
    expect(panel).toHaveTextContent('Permissions added: Inference');
    expect(panel).toHaveTextContent('api.github.com');
    expect(panel).toHaveTextContent(candidate.bundleDigest);
    expect(panel).toHaveTextContent(candidate.sourceCommit);
    expect(panel).toHaveTextContent(/does not publish/i);
    expect(commands).toEqual([{ path: updatePath, body: check }]);
    expect(availability().queryByText(/v0.3.2/)).toBeNull();
    fireEvent.change(availability().getByRole('combobox'), { target: { value: earlier.id } });
    expect(availability().getByText(/everyone with operator access/i)).toBeVisible();
    fireEvent.click(await approveUpdate());
    await waitFor(() => expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled());
    expect(availability().getByRole('combobox')).toHaveValue(candidate.id);
    expect(availability().getByText(/approved.*not published/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve v0.3.2' })).toBeNull();
    expect(commands).toEqual([{ path: updatePath, body: check }, { path: updatePath,
      body: { ...check, action: 'approve', fingerprint: candidate.fingerprint } }]);
    fireEvent.change(availability().getByRole('combobox'), { target: { value: previous.id } });
    expect(availability().getByText(/user@example.test/)).toBeVisible();
  });

  it('keeps other checked rows after an approval but discards changed pins', async () => {
    const other = { ...githubRow, id: 'other', name: 'Another operator' };
    const changed = { ...githubRow, id: 'changed', name: 'Changed operator' };
    let saved = false;
    serve = (url, init) => {
      if (init.method === 'POST') {
        if (JSON.parse(String(init.body)).action === 'check') return json({ candidate: url.pathname === updatePath ? candidate : null });
        saved = true;
        return json({ releaseId: candidate.id, fingerprint: candidate.fingerprint });
      }
      const operator = saved ? { ...githubRow, version: candidate.version, publication: null,
        updatePin: { ...githubRow.updatePin, releaseId: candidate.id, publishedAt: candidate.publishedAt } } : githubRow;
      if (url.pathname === base) return json({ items: [operator, other, { ...changed, revision: saved ? 3 : 2 }], cursor: null });
      const next = { ...previous, id: candidate.id, version: candidate.version, bundleDigest: candidate.bundleDigest, manifestDigest: candidate.manifestDigest };
      return json({ ...githubDetail, operator, releases: saved ? [next, previous, earlier] : [previous, earlier] });
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await checkButton());
    await screen.findByText(/1 update.*2 up to date/);
    fireEvent.click(screen.getByRole('button', { name: /review update.*release brief/i }));
    fireEvent.click(await approveUpdate());
    const back = screen.getByRole('button', { name: /back to catalog/i });
    await waitFor(() => expect(back).toBeEnabled());
    fireEvent.click(back);
    expect((await screen.findByRole('button', { name: 'Inspect Another operator' })).closest('li')).toHaveTextContent(/up to date/i);
    expect(screen.getByRole('button', { name: 'Inspect Changed operator' }).closest('li')).not.toHaveTextContent(/up to date/i);
    expect((await inspect()).closest('li')).not.toHaveTextContent(/update available/i);
  });

  it('distinguishes no update from a failed check and isolates late results after navigation', async () => {
    const other = { ...githubRow, id: 'other', name: 'Another operator' };
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    let retry = false;
    serve = url => {
      if (url.pathname === base) return json({ items: [githubRow, other], cursor: null });
      if (url.pathname === updatePath) return retry ? pending : json({ candidate: null });
      if (url.pathname.endsWith('/catalog-update')) return json({ code: 'OPERATOR_GITHUB_READ_REQUIRED' }, 409);
      return json(githubDetail);
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await checkButton());
    expect(await screen.findByText(/connect github/i)).toBeVisible();
    expect(await screen.findByText(/1 up to date.*1 failed/i)).toBeVisible();
    expect((await inspect()).closest('li')).toHaveTextContent(/up to date/i);
    retry = true;
    fireEvent.click(await checkButton());
    expect(await checkButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('link', { name: 'Catalog' }));
    await inspect();
    finish(json({ candidate }));
    await pending;
    fireEvent.click(await inspect());
    await screen.findByRole('region', { name: 'Catalog availability' });
    expect(screen.queryByRole('button', { name: /approve v/i })).toBeNull();
  });

  it.each(['conflict', 'mismatched receipt', 'competing review'])('requires refresh and a new check after %s, never replaying approval', async fault => {
    const actions: string[] = [];
    serve = (url, init) => {
      if (url.pathname === base) return json({ items: [githubRow], cursor: null });
      if (url.pathname !== updatePath) return json(githubDetail);
      const { action } = JSON.parse(String(init.body));
      actions.push(action);
      if (action === 'check') return json({ candidate });
      if (fault === 'competing review') return json({ code: 'OPERATOR_CATALOG_REVIEW_EXISTS' }, 409);
      return fault === 'conflict' ? json({ code: 'CONFLICT' }, 409) : json({ releaseId: earlier.id, fingerprint: candidate.fingerprint });
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    fireEvent.click(await checkButton());
    fireEvent.click(await approveUpdate());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/refresh/i);
    if (fault === 'competing review') expect(alert).toHaveTextContent(/submissions/i);
    expect(screen.queryByRole('button', { name: 'Approve v0.3.2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh current state' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Approve v0.3.2' })).toBeNull();
    expect(actions).toEqual(['check', 'approve']);
    expect(await checkButton()).toBeEnabled();
  });

  it('offers no update checks for local submissions, shared registrations or delegated managers', async () => {
    serve = url => url.pathname === base ? json({ items: [central, submitted], cursor: null }) : json(submittedDetail);
    const view = render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    await screen.findByRole('region', { name: 'Catalog availability' });
    expect(screen.queryByRole('button', { name: /check for updates/i })).toBeNull();
    view.unmount();
    window.history.replaceState({}, '', '/operators');
    serve = () => json({ items: [central], cursor: null });
    render(() => <OperatorManagement />);
    await screen.findByRole('button', { name: 'Manage Alerts' });
    expect(screen.queryByRole('button', { name: /check for updates/i })).toBeNull();
  });
});

describe('REQ-OPERATOR-242: administrator Catalog', () => {
  it('loads the administrator inventory without setup reads and leaves navigation usable during a slow response', async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    let answer!: (result: Response) => void;
    const held = new Promise<Response>(resolve => { answer = resolve; });
    vi.stubGlobal('fetch', async (input: string) => {
      const path = new URL(input, location.origin).pathname;
      if (path === base) return held;
      if (path.endsWith('/notifications/counts')) return json({ runs: 0, updates: 0, changes: 0 });
      if (path.endsWith('/options')) { requests.push(path); return json(choices); }
      if (path === `${base}/${submitted.id}`) return json(submittedDetail);
      return json({}, 404);
    });
    try {
      render(() => <OperatorManagement isAdmin />);
      await vi.advanceTimersByTimeAsync(2000);
      expect(requests).toEqual([]);
      expect(screen.getByRole('status')).toHaveTextContent(/switch sections/i);
      expect(screen.getByRole('link', { name: 'Access & Permissions' })).not.toHaveAttribute('aria-disabled', 'true');
      answer(json({ items: [submitted], cursor: null }));
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.queryByText(/taking longer/i)).toBeNull();
      expect(requests).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Inspect Release brief' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('keeps the audience-only withdrawal client separate from listing changes', async () => {
    const withdrawal = { revision: submitted.revision, controlsRevision: 7, count: 2, fingerprint: 'a'.repeat(64) };
    serve = (url, init) => {
      expect(url.pathname).toBe(`${base}/${submitted.id}/withdraw`);
      expect(JSON.parse(String(init.body))).toEqual(withdrawal);
      return json({ withdrawn: 2 });
    };
    expect(await withdrawCatalogOperator(submitted.id, withdrawal)).toEqual({ withdrawn: 2 });
  });

  it('confirms removal on the named Operator card even when only older versions are published', async () => {
    const withdrawal = { revision: submitted.revision, controlsRevision: 7, count: 2, fingerprint: 'a'.repeat(64) };
    const listing = { ...withdrawal, action: 'remove', fingerprint: 'b'.repeat(64) };
    const restore = { ...listing, action: 'restore', count: 0, fingerprint: 'c'.repeat(64) };
    const writes: unknown[] = [];
    serve = (url, init) => {
      if (init.method === 'POST') {
        writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
        return json({ removed: writes.length === 1, withdrawn: writes.length === 1 ? 2 : 0 });
      }
      if (url.pathname !== base) return json({}, 404);
      if (url.searchParams.get('removed') === '1') return json({ items: writes.length === 1 ? [{ ...submitted, listing: restore }] : [], cursor: null });
      return json({ items: [{ ...central, listing: { ...listing, revision: central.revision, count: 0 } },
        ...(writes.length === 1 ? [] : [{ ...submitted, ...(!writes.length && { withdrawal }), listing }])], cursor: null });
    };
    render(() => <OperatorManagement isAdmin />);
    const entry = () => within(screen.getByRole('article', { name: 'Release brief' }));
    const shared = within(await screen.findByRole('article', { name: 'Alerts' }));
    expect(shared.getByRole('button', { name: 'Manage Alerts' })).toBeVisible();
    expect(shared.getByRole('button', { name: 'Remove from Catalog' })).toBeVisible();
    expect(entry().getByRole('heading', { name: 'Release brief' })).toBeVisible();
    expect(entry().getByText(/2 published versions/i)).toBeVisible();
    const remove = entry().getByRole('button', { name: 'Remove from Catalog' });
    fireEvent.click(remove);
    const confirmation = entry().getByRole('group', { name: /remove release brief from catalog/i });
    expect(confirmation).toHaveTextContent(/withdraw.*2 published versions/i);
    expect(confirmation).toHaveTextContent(/new runs/i);
    expect(confirmation).toHaveTextContent(/approvals.*history/i);
    expect(shared.queryByRole('button', { name: 'Confirm removal' })).toBeNull();
    const cancel = within(confirmation).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    await waitFor(() => expect(remove).toHaveFocus());
    expect(writes).toEqual([]);
    fireEvent.click(remove);
    fireEvent.click(entry().getByRole('button', { name: 'Confirm removal' }));
    await screen.findByText(/release brief removed from.*catalog/i);
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Release brief' })).toBeNull());
    const show = screen.getByRole('button', { name: 'Show removed' });
    await waitFor(() => expect(show).toBeEnabled());
    fireEvent.click(show);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore listing' }));
    const restoring = entry().getByRole('group', { name: /restore release brief/i });
    expect(restoring).toHaveTextContent(/does not republish/i);
    fireEvent.click(within(restoring).getByRole('button', { name: 'Confirm restore' }));
    await screen.findByText(/release brief restored/i);
    const listed = screen.getByRole('button', { name: 'Show listed' });
    await waitFor(() => expect(listed).toBeEnabled());
    fireEvent.click(listed);
    expect(await inspect()).toBeVisible();
    const path = `${base}/${submitted.id}/listing`;
    expect(writes).toEqual([{ path, body: listing }, { path, body: restore }]);
  });

  it('offers removal for every approval and shared profile and warns when automation stays enabled', async () => {
    const listing = { action: 'remove', revision: 3, controlsRevision: 7, count: 0, fingerprint: 'a'.repeat(64) };
    const reviewer = { ...central, id: 'review', name: 'Reviewer', enabled: true, profile: 'conductor', listing };
    const unpublished = { ...submitted, listing: { ...listing, revision: submitted.revision } };
    const withdrawn = { ...unpublished, name: 'Notes', id: 'notes', publication: { ...everyone, audience: { ...everyone.audience, mode: 'nobody' } } };
    const writes: unknown[] = [];
    serve = (url, init) => {
      if (init.method === 'POST') { writes.push(JSON.parse(String(init.body))); return json({ code: 'CONFLICT' }, 409); }
      return url.pathname === base ? json({ items: [{ ...central, listing }, reviewer, unpublished, withdrawn], cursor: null }) : json({}, 404);
    };
    render(() => <OperatorManagement isAdmin />);
    await inspect();
    for (const name of ['Alerts', 'Release brief', 'Notes', 'Reviewer']) {
      const row = within(screen.getByRole('article', { name }));
      fireEvent.click(row.getByRole('button', { name: 'Remove from Catalog' }));
      const group = row.getByRole('group', { name: `Remove ${name} from Catalog?` });
      expect(group).toHaveTextContent(/removed/i);
      expect(group).not.toHaveTextContent(/lose|new runs|0 published/i);
      if (name === 'Reviewer') expect(group).toHaveTextContent(/shared automation.*can still run/i);
      else {
        if (name === 'Alerts') expect(group).toHaveTextContent(/disabled/i);
        else expect(group).toHaveTextContent(/no versions are published/i);
        fireEvent.click(within(group).getByRole('button', { name: 'Cancel' }));
      }
    }
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/refresh/i);
    expect(screen.getByRole('button', { name: 'Confirm removal' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh current state' }));
    expect(await screen.findByRole('button', { name: 'Manage Reviewer' })).toBeVisible();
    expect(writes).toEqual([listing]);
  });

  it('keeps removed registrations manageable and the removed view admin-only across navigation', async () => {
    const listing = { action: 'restore', revision: 3, controlsRevision: 7, count: 0, fingerprint: 'd'.repeat(64) };
    const operator = { ...central, enabled: true };
    window.history.replaceState({}, '', '/operators?removed=1&query=alerts');
    serve = url => {
      if (url.pathname === `${base}/${central.id}`) return json({ ...sharedDetail, operator: { ...operator, catalogRemoved: true } });
      if (url.pathname !== base) return json({}, 404);
      return json({ items: url.searchParams.get('removed') === '1' ? [{ ...operator, listing }] : [operator], cursor: null });
    };
    const view = render(() => <OperatorManagement isAdmin />);
    expect(await screen.findByRole('button', { name: 'Restore listing' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Manage Alerts' }));
    await screen.findByRole('region', { name: 'Operator overview' });
    expect(screen.getByRole('navigation', { name: 'Operator sections' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Choose audience' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to catalog' }));
    expect(screen.getByRole('searchbox')).toHaveValue('alerts');
    expect(screen.getByRole('button', { name: 'Restore listing' })).toBeVisible();
    expect(new URL(location.href).searchParams.get('removed')).toBe('1');
    view.unmount();
    render(() => <OperatorManagement />);
    await screen.findByRole('button', { name: 'Manage Alerts' });
    expect(screen.queryByRole('button', { name: /show removed|show listed|restore listing|remove from catalog/i })).toBeNull();
  });

  it('shows removed version facts without offering publication until the listing is restored', async () => {
    window.history.replaceState({}, '', '/operators?removed=1');
    serve = url => url.pathname === base ? json({ items: [submitted], cursor: null })
      : json({ ...submittedDetail, operator: { ...submitted, catalogRemoved: true } });
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    const versions = within(await screen.findByRole('region', { name: 'Catalog availability' }));
    expect(versions.getByText(approved.description)).toBeVisible();
    expect(screen.getByText(/Show removed.*Restore listing/i)).toBeVisible();
    expect(versions.queryByRole('button', { name: /choose audience|edit audience/i })).toBeNull();
  });

  it('finds an approved submission in the paged catalog and inspects its release without offering shared management', async () => {
    serve = url => {
      if (url.pathname === `${base}/${submitted.id}`) return json(submittedDetail);
      if (url.pathname !== base) return json({}, 404);
      if (url.searchParams.get('query') === 'tagged') return json({ items: [submitted], cursor: null });
      if (url.searchParams.get('cursor') === central.id) return json({ items: [submitted], cursor: null });
      return json({ items: [central], cursor: central.id });
    };
    render(() => <OperatorManagement isAdmin canUse={false} />);
    expect(await screen.findByRole('button', { name: 'Manage Alerts' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    const row = (await inspect()).closest('li')!;
    expect(row).toHaveTextContent(/approved/i);
    expect(row).toHaveTextContent(/not published|unpublished/i);
    expect(row).toHaveTextContent(approved.version);
    expect(row).not.toHaveTextContent(/enabled|disabled|installed/i);
    fireEvent.click(screen.getByRole('button', { name: 'Search operators' }));
    fireEvent.input(screen.getByRole('searchbox', { name: 'Search operators' }), { target: { value: 'tagged' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'First page' })).toBeNull());
    fireEvent.click(await inspect());
    await screen.findByRole('region', { name: 'Catalog availability' });
    expect(document.body).toHaveTextContent(/local build/i);
    expect(document.body).toHaveTextContent(approved.description);
    expect(document.body).toHaveTextContent(approved.bundleDigest.slice(0, 8));
    expect(document.body).toHaveTextContent('api.github.com');
    expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled();
    expect(screen.queryByRole('navigation', { name: 'Operator sections' })).toBeNull();
    expect(screen.queryByRole('button', { name: /install version|enable|change source|refresh releases|save grants|start run|approve /i })).toBeNull();
    expect(screen.queryByText(/repository-read PAT/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /back to catalog/i }));
    expect(await inspect()).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search operators' })).toHaveValue('tagged');
  });

  it('REQ-OPERATOR-067 AC5: focuses the saved audience and returns to the editor trigger on cancel without publishing', async () => {
    const writes: string[] = [];
    serve = (url, init) => {
      if (init.method === 'POST') writes.push(url.pathname);
      return url.pathname === base ? json({ items: [githubRow], cursor: null }) : json(githubDetail);
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    const edit = await screen.findByRole('button', { name: 'Edit audience' });
    edit.focus();
    fireEvent.click(edit);
    const saved = availability().getByRole('radio', { name: 'Selected users or groups' });
    await waitFor(() => expect(saved).toHaveFocus());
    expect(saved).toBeChecked();
    fireEvent.click(availability().getByRole('radio', { name: 'Everyone with Operator access' }));
    fireEvent.click(availability().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(availability().getByRole('button', { name: 'Edit audience' })).toHaveFocus());
    expect(availability().getByText(/user@example.test/)).toBeVisible();
    expect(writes).toEqual([]);
  });

  it('REQ-OPERATOR-242 AC3: Back to catalog restores focus to the inspected row with the search intact', async () => {
    window.history.replaceState({}, '', '/operators?query=brief');
    serve = url => url.pathname === base ? json({ items: [central, submitted], cursor: null }) : json(submittedDetail);
    render(() => <OperatorManagement isAdmin />);
    const row = await inspect();
    row.focus();
    fireEvent.click(row);
    await screen.findByRole('region', { name: 'Catalog availability' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to catalog' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /inspect.*release brief/i })).toHaveFocus());
    expect(screen.getByRole('searchbox')).toHaveValue('brief');
  });

  it('keeps approval and audience separate through publication and withdrawal without an enabled installation', async () => {
    const commands: unknown[] = [];
    const everyone = { mode: 'everyone', users: [], groups: [] };
    const nobody = { ...everyone, mode: 'nobody' };
    let publication: { releaseId: string; revision: number; audience: typeof everyone } | null = null;
    serve = (url, init) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        commands.push({ path: url.pathname, body });
        publication = { releaseId: approved.id, revision: (publication?.revision ?? 0) + 1, audience: body.audience };
        return json({ revision: publication.revision });
      }
      const operator = { ...submitted, publication };
      if (url.pathname === base) return json({ items: [central, operator], cursor: null });
      return json({ ...submittedDetail, operator, catalog: { ...catalog, publications: publication ? [publication] : [] } });
    };
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    await waitFor(() => expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled());
    fireEvent.click(availability().getByRole('button', { name: 'Choose audience' }));
    const publish = availability().getByRole('button', { name: 'Publish to Catalog' });
    expect(publish).toBeDisabled();
    fireEvent.click(availability().getByRole('radio', { name: 'Everyone with Operator access' }));
    expect(commands).toEqual([]);
    fireEvent.click(publish);
    await waitFor(() => expect(availability().getByRole('button', { name: 'Edit audience' })).toBeEnabled());
    expect(screen.getByRole('region', { name: 'Catalog availability' })).toHaveTextContent(/everyone with operator access/i);
    fireEvent.click(screen.getByRole('button', { name: /back to catalog/i }));
    const published = (await inspect()).closest('li')!;
    expect(published).toHaveTextContent(/approved/i);
    expect(published).toHaveTextContent(/published/i);
    expect(published).toHaveTextContent(/everyone/i);
    expect(published).not.toHaveTextContent(/not published|unpublished|withdrawn/i);
    fireEvent.click(await inspect());
    fireEvent.click(await screen.findByRole('button', { name: 'Disable availability' }));
    expect(commands).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: `Withdraw ${approved.version}` }));
    await waitFor(() => expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled());
    const path = `${base}/${submitted.id}/publication`;
    const pin = { revision: submitted.revision, controlsRevision: 7, releaseId: approved.id,
      bundleDigest: approved.bundleDigest, manifestDigest: approved.manifestDigest };
    expect(commands).toEqual([{ path, body: { ...pin, publicationRevision: 0, audience: everyone } },
      { path, body: { ...pin, publicationRevision: 1, audience: nobody } }]);
    fireEvent.click(screen.getByRole('button', { name: /back to catalog/i }));
    const row = (await inspect()).closest('li')!;
    expect(row).toHaveTextContent(/approved/i);
    expect(row).toHaveTextContent(/withdrawn/i);
    expect(screen.getByRole('button', { name: 'Manage Alerts' })).toBeVisible();
  });

  it('inspects each approved version and allows withdrawal but no widening when eligibility has changed', async () => {
    const prior = { ...approved, id: 'older', version: 'v1', valid: false, description: 'Earlier build.' };
    const publication = { releaseId: prior.id, revision: 3, audience: { mode: 'selected', users: ['user@example.test'], groups: [] } };
    serve = url => url.pathname === base ? json({ items: [submitted], cursor: null })
      : json({ ...submittedDetail, releases: [approved, prior], catalog: { ...catalog, publications: [publication] } });
    render(() => <OperatorManagement isAdmin />);
    fireEvent.click(await inspect());
    const version = await screen.findByRole('combobox', { name: /approved version/i });
    fireEvent.change(version, { target: { value: prior.id } });
    expect(screen.getByText('Earlier build.')).toBeVisible();
    expect(availability().getByText(/user@example.test/)).toBeVisible();
    expect(availability().getByRole('button', { name: 'Disable availability' })).toBeEnabled();
    expect(availability().getByRole('button', { name: 'Edit audience' })).toBeDisabled();
    fireEvent.change(version, { target: { value: approved.id } });
    expect(availability().getByRole('button', { name: 'Choose audience' })).toBeEnabled();
    expect(screen.queryByText('Earlier build.')).toBeNull();
  });

  it.each([sharedDetail, submittedDetail])('saves a Catalog-only label for $operator.id while preserving authored identity', async detail => {
    const writes: unknown[] = [];
    const path = `${base}/${detail.operator.id}`;
    const label = 'Weekly bulletin';
    let operator: typeof detail.operator & { displayName?: string } = detail.operator;
    serve = (url, init) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        writes.push({ path: url.pathname, body });
        operator = { ...operator, revision: operator.revision + 1, displayName: body.displayName };
        return json({ revision: operator.revision });
      }
      return url.pathname === path ? json({ ...detail, operator }) : json({ items: [operator], cursor: null });
    };
    window.history.replaceState({}, '', `/operators?operator=${detail.operator.id}`);
    render(() => <OperatorManagement isAdmin />);
    const input = await screen.findByRole('textbox', { name: displayName });
    fireEvent.input(input, { target: { value: '   ' } });
    const save = screen.getByRole('button', { name: saveName });
    expect(save).toBeDisabled();
    fireEvent.input(input, { target: { value: `  ${label}  ` } });
    expect(writes).toEqual([]);
    fireEvent.click(save);
    expect(await screen.findByRole('heading', { name: label })).toBeVisible();
    expect(screen.getAllByText(new RegExp(detail.operator.name)).some(element => !element.closest('[hidden]'))).toBe(true);
    expect(writes).toEqual([{ path: `${path}/display-name`, body: { displayName: label,
      revision: detail.operator.revision, controlsRevision: catalog.controlsRevision } }]);
    const back = screen.getByRole('button', { name: /back to catalog/i });
    await waitFor(() => expect(back).toBeEnabled());
    await fireEvent.click(back);
    expect(await screen.findByRole('button', { name: new RegExp(`(Manage|Inspect) ${label}`, 'i') })).toBeVisible();
  });

  it('locks stale renames until explicit refresh and never offers the field to a delegated manager', async () => {
    const attempts: unknown[] = [];
    serve = (url, init) => {
      if (init.method === 'POST') { attempts.push(JSON.parse(String(init.body))); return json({ code: 'CONFLICT' }, 409); }
      const operator = attempts.length ? { ...central, revision: 4, displayName: 'Current label' } : central;
      return url.pathname === base ? json({ items: [operator], cursor: null }) : json({ ...sharedDetail, operator });
    };
    window.history.replaceState({}, '', `/operators?operator=${central.id}`);
    const view = render(() => <OperatorManagement isAdmin />);
    fireEvent.input(await screen.findByRole('textbox', { name: displayName }), { target: { value: 'Stale label' } });
    fireEvent.click(screen.getByRole('button', { name: saveName }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/stale|refresh/i);
    expect(screen.getByRole('button', { name: saveName })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh current state' }));
    expect(await screen.findByRole('heading', { name: 'Current label' })).toBeVisible();
    expect(attempts).toEqual([{ revision: central.revision, controlsRevision: 7, displayName: 'Stale label' }]);
    view.unmount();
    render(() => <OperatorManagement />);
    await screen.findByRole('region', { name: 'Operator overview' });
    expect(screen.queryByRole('textbox', { name: displayName })).toBeNull();
    expect(screen.queryByRole('button', { name: saveName })).toBeNull();
  });
});
