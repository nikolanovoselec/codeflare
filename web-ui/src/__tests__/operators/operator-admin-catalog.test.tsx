import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement from '../../components/OperatorManagement';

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
let serve: (url: URL, init: RequestInit) => Response;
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

describe('REQ-OPERATOR-008/049/067/234/237: administrator Catalog', () => {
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
