// Chromium only. Render the real Operator components, styles, session store and HTTP decoders.
// This isolated frame never contacts a service. Only the listed fixture transitions are valid.
import { fireEvent, render, waitFor, within } from '@solidjs/testing-library';

const now = '2026-12-15T12:00:00.000Z';
const session = { id: 'ownersession1', agentType: 'pi', name: 'Pi #1', piSurface: 'chat', generation: 1,
  status: 'running', lifecycle: 'running', createdAt: now, lastAccessedAt: now };
const release = { operatorId: 'brief', releaseId: 'release-1', revision: 1, controlsRevision: 1, publicationRevision: 1,
  name: 'Release brief', version: 'v1.2.0', description: 'Summarize a release and highlight breaking changes.',
  repositoryUrl: 'https://github.com/acme/release-brief', bundleDigest: 'a'.repeat(64), permissions: ['GitHub read', 'Inference'],
  destinations: ['api.github.com'], setup: ['repository'], limits: { automatic: true, sourceResponseBytes: 1048576, operationLimit: 100 }, installed: null };
const copy = { id: 'copy-1', operatorId: release.operatorId, name: release.name, installationName: release.name, version: release.version,
  origin: 'catalog', profile: 'dispatcher', enabled: false, approved: true, canInvoke: true, canManage: false, revision: 1,
  canActivateAutomaticRuns: false, automaticRuns: false, automaticRunStatus: 'inactive', repetitionIntervalSeconds: null,
  guidedMode: null, repository: null, application: { controlVersion: 1, configurationSchema: { type: 'object', properties: {
    repository: { title: 'GitHub repository', type: 'string' }, automatic: { title: 'Automatic runs', type: 'boolean' },
    interval: { title: 'Interval', type: 'integer', format: 'duration-seconds' } } },
    schedule: { enabledPath: '/automatic', intervalSecondsPath: '/interval' } } };
const submission = { version: 'local-123456789abc', revision: 1, controlsRevision: 1, name: 'CI watch',
  description: 'Find the latest failed check and explain what broke without changing code.', source: 'local-build', repositoryUrl: null,
  permissions: release.permissions, capabilities: ['fetch', 'inference'], destinations: release.destinations, setup: release.setup,
  bundleDigest: 'b'.repeat(64), manifestDigest: 'c'.repeat(64), valid: true };
const privateCopy = { ...copy, id: 'copy-2', operatorId: 'watch', origin: 'private', trust: 'local-build', version: submission.version,
  enabled: true, name: submission.name, installationName: submission.name, requestedCapabilities: submission.capabilities, testActivityId: 'test-1', submissionStatus: 'draft' };
const run = { activityId: 'run-1', operatorId: 'brief', operatorName: release.name, version: release.version, executionStatus: 'completed',
  context: 'acme/web', source: null, attention: false, sessionId: null, cleanupStatus: 'unknown', collectionStatus: 'ready', updatedAt: now };
const test = { ...run, operatorId: 'watch', operatorName: submission.name, version: submission.version, activityId: 'test-1' };
const updates = ['Digest', 'Report'].map(name => ({ ...release, name, operatorId: name, releaseId: `new-${name}`,
  installed: { id: `copy-${name}`, revision: 1, releaseId: `old-${name}`, version: 'v1.0.0', permissions: release.permissions },
  update: { fromReleaseId: `old-${name}`, fromPublicationRevision: 1, releaseId: `new-${name}`, version: release.version } }));
const writes = [];
const tourProgress = { automatic: false, tours: {} };
let approved = false;
let marked = false;
let catalogOffline = true;
let installationsOffline = false;
window.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const path = url.pathname;
  if (url.origin !== location.origin) throw Error('Unexpected origin');
  const json = value => Response.json(value);
  if (path === '/api/preferences/tours') {
    if (request.method === 'GET') return json(tourProgress);
    const { tour, step, ...extra } = await request.json();
    if (request.method !== 'PATCH' || !['operator-runs', 'operator-configure', 'operator-review'].includes(tour)
      || typeof step !== 'string' || Object.keys(extra).length) throw Error('Unexpected tour command');
    tourProgress.tours[tour] = step;
    return new Response(null, { status: 204 });
  }
  if (request.method === 'GET') {
    switch (path) {
      case '/api/sessions': return json({ sessions: [session] });
      case '/api/sessions/batch-status': return json({ statuses: { [session.id]: session } });
      case '/api/sessions/ancillary-status': return json({ maxSessions: 4 });
      case '/api/operator-activities': return json({ items: [run, test], nextCursor: null, workingCount: 0, unreadCount: 0, latestSequence: 2 });
      case '/api/operator-activities/notifications/counts': return json({ runs: marked ? 0 : 2, updates: 0, changes: 0,
        ...(!marked && request.headers.get('X-Operator-Run-Receipt') === '1' && { runReceipt: 'a'.repeat(64) }), submissions: approved ? 0 : 1 });
      case '/api/operator-activities/run-1/result': return json({ ...run, checkpoint: null, result: { status: 'brief', repository: 'acme/web',
        tag: 'v3.4.0', source: 'https://api.github.com/repos/acme/web/releases/latest', summary: 'The new release adds passkey sign-in.', quote: 'Added passkeys.' } });
      case '/api/operator-activities/run-1/diagnostics/v2': return Response.json({ error: 'Denied' }, { status: 403 });
      case '/api/operator-activities/test-1/result': return json({ ...test, checkpoint: null, result: { summary: 'Unit tests: missing fixture.' } });
      case '/api/operator-activities/catalog': {
        if (catalogOffline) return Response.json({ error: 'Service unavailable' }, { status: 503 });
        if (url.searchParams.has('updates')) return json({ items: updates, total: updates.length, cursor: null });
        const offers = innerWidth > 640 ? updates : [];
        const items = url.searchParams.get('search') === 'absent' ? [] : [release, ...offers];
        return json({ items, total: items.length, cursor: null, ...(offers.length && { updateCount: offers.length }) });
      }
      case '/api/operator-activities/installations':
        if (installationsOffline) return Response.json({ error: 'Service unavailable' }, { status: 503 });
        return json({ items: url.searchParams.has('focus') ? [copy] : [privateCopy], cursor: null, canImportLocal: true, canImportGithub: true });
      case '/api/operator-activities/installations/copy-1/settings': return json({ revision: copy.revision, configuration: { repository: 'acme/web', automatic: false } });
      case '/api/operator-activities/installations/copy-2/preview': return json({ name: privateCopy.name, version: privateCopy.version,
        revision: privateCopy.revision, guidedAssessment: false, guidedMode: null, application: privateCopy.application, description: submission.description });
      case '/api/operator-activities/installations/copy-2/submission': return json({ ...submission, releaseId: 'release-2', submissionRevision: 0, status: 'draft', published: false });
      case '/api/operator-management/options': return json({ users: [], groups: [{ issuer: 'https://access.example.test', id: 'Engineering' }],
        capabilities: submission.capabilities, resourceProfileIds: [], ceiling: { capabilities: submission.capabilities, resourceProfileIds: [] } });
      case '/api/operator-management/submissions': {
        const status = approved ? 'approved' : 'pending';
        const { name, version, source, description } = submission;
        const head = { id: 'submission-1', operatorId: 'watch', name, version, source, description, status };
        if (url.searchParams.get('view') === 'operators') return json({ cursor: null, items: [
          { ...head, versions: 1, live: null, published: false, update: false },
          { ...head, operatorId: 'brief', id: 'submission-2', name: release.name, version: release.version, source: 'github-release',
            description: release.description, versions: 1, status: 'approved', live: release.version, published: true, update: false },
        ], totals: { all: 2, pending: approved ? 0 : 1, approved: approved ? 2 : 1 } });
        if (url.searchParams.get('view') === 'release' && url.searchParams.get('id') === head.id && url.searchParams.get('operatorId') === head.operatorId)
          return json({ items: [{ ...submission, ...head, operatorRevision: 1, revision: approved ? 2 : 1, changes: [], publication: null }], cursor: null });
        break;
      }
    }
  } else {
    writes.push(`${request.method} ${path}`);
    if (path === '/api/operator-activities/notifications/read' && (await request.json()).receipt === 'a'.repeat(64)) {
      marked = true;
      return json({ marked });
    }
    if (path === '/api/operator-activities/catalog/new-Digest/activate') return json({ id: 'copy-Digest', operatorId: 'Digest',
      releaseId: 'new-Digest', revision: 2, enabled: false });
    if (path === '/api/operator-activities/catalog/new-Report/activate') return Response.json({}, { status: 409 });
    if (path === '/api/operator-activities/catalog/release-1/activate') return json({ id: copy.id, revision: 1, enabled: false });
    if (path === '/api/operator-activities/installations/copy-1/configure') {
      copy.revision++;
      installationsOffline = true;
      return json({ revision: copy.revision, enabled: false });
    }
    if (path === '/api/operator-management/submissions/submission-1' && (await request.json()).decision === 'approve') {
      approved = true;
      return json({ revision: 2 });
    }
  }
  throw Error(`Unexpected ${request.method} ${path}`);
};

const ui = within(document.body);
const button = name => ui.findByRole('button', { name });
const tab = name => ui.getByRole('tab', { name });
const check = (condition, message) => { if (!condition) throw Error(message); };
async function checkOperatorTour(id, name) {
  const before = writes.length;
  const launcher = await button('Tour this view');
  await waitFor(() => check(!launcher.disabled, `${name}: tour not ready`));
  const view = launcher.closest('.operator-dropdown, .operator-management');
  launcher.focus();
  launcher.click();
  const progress = await ui.findByRole('progressbar', { name });
  const card = progress.closest('[role=dialog]');
  const steps = within(card);
  await waitFor(() => {
    const box = card.getBoundingClientRect();
    const ring = document.querySelector('.tour-ring:not([hidden])')?.getBoundingClientRect();
    check(card.contains(document.activeElement) && ring?.width > 0 && ring.height > 0, `${name}: no focused tour or visible target`);
    check(box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1
      && card.scrollWidth <= card.clientWidth + 1, `${name}: clipped tour`);
    const close = steps.getByRole('button', { name: 'Close tour' });
    const hit = close.getBoundingClientRect();
    check(close.contains(document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2)), `${name}: close obscured`);
  });
  steps.getByRole('button', { name: 'Next' }).click();
  await waitFor(() => check(progress.getAttribute('aria-valuenow') === '2', `${name}: no next step`));
  steps.getByRole('button', { name: 'Back' }).click();
  await waitFor(() => check(progress.getAttribute('aria-valuenow') === '1', `${name}: no previous step`));
  await fireEvent.keyDown(card, { key: 'Escape' });
  await waitFor(() => check(!card.isConnected, `${name}: Escape did not dismiss the tour`));
  check(view?.isConnected && view.contains(launcher) && launcher.getClientRects().length, `${name}: Escape closed the enclosing view`);
  await waitFor(() => check(launcher === document.activeElement, `${name}: focus remained on ${document.activeElement?.tagName} instead of the launcher`));
  await waitFor(() => check(tourProgress.tours[id] === 'dismissed', `${name}: dismissal was not saved`));
  check(writes.length === before, `${name}: tour performed an Operator action`);
}

async function checkEmptySearch(name, message) {
  const search = ui.getByRole('searchbox', { name });
  search.focus();
  await fireEvent.input(search, { target: { value: 'absent' } });
  const status = await ui.findByText(message);
  const list = status.closest('.operator-dropdown-body, .operator-activity-list');
  const bounds = list.getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(list).rowGap);
  let before = status.previousElementSibling, after = status.nextElementSibling;
  while (before && !before.offsetHeight) before = before.previousElementSibling;
  while (after && !after.offsetHeight) after = after.nextElementSibling;
  const start = before ? before.getBoundingClientRect().bottom + gap : bounds.top;
  const end = after ? after.getBoundingClientRect().top - gap : bounds.bottom;
  // Measure the words, not just their container: a stretched row can still be top-aligned.
  const range = document.createRange();
  range.selectNodeContents(status);
  const text = range.getBoundingClientRect();
  check(Math.abs(text.x + text.width / 2 - (bounds.left + bounds.right) / 2) <= 2, `${name}: status not centered horizontally`);
  check(Math.abs(text.y + text.height / 2 - (start + end) / 2) <= 2, `${name}: status not centered between list controls`);
  check(document.activeElement === search, `${name}: missing results stole focus`);
  await fireEvent.input(search, { target: { value: '' } });
}

async function checkUpdateStates() {
  const ordinary = await button('Review Release brief v1.2.0');
  const eligible = await button(/Review Digest .*Update Available/);
  check(getComputedStyle(ordinary).borderColor !== getComputedStyle(eligible).borderColor, 'Update card lacks emphasis');
  (await button('Update All')).click();
  const confirm = await button('Confirm updates');
  for (const { name } of updates) {
    const row = within(ui.getByRole('article', { name }));
    await fireEvent.click(row.getByText('Source and access'));
    await fireEvent.click(row.getByRole('checkbox', { name: `I reviewed the changes for ${name}` }));
  }
  await waitFor(() => check(!confirm.disabled, 'Reviewed copies remain locked'));
  confirm.click();
  await ui.findByRole('heading', { name: 'Update results' });
  const success = ui.getByText('Updated · Disabled');
  const conflict = ui.getByText('Not confirmed');
  check(getComputedStyle(success).color !== getComputedStyle(conflict).color, 'Update outcomes look identical');
  (await button('Refresh Catalog')).click();
  await button('Review Release brief v1.2.0');
}

async function checkInstalledControls() {
  const card = within(ui.getByRole('article', { name: privateCopy.installationName }));
  const toggle = card.getByRole('switch', { name: `Enabled for ${privateCopy.installationName}`, checked: true });
  const schedule = card.getByText('Schedule off').getBoundingClientRect();
  const state = toggle.getBoundingClientRect();
  check(state.right < schedule.left && Math.abs(state.top + state.height / 2 - schedule.top - schedule.height / 2) <= 2,
    'Enablement and schedule must share a status line');
  check(!card.queryByRole('button', { name: /^(Enable|Disable)$/ }), 'Duplicate enablement action');
  const actions = ['Remove copy', 'Configure', 'Run once'].map(name => card.getByRole('button', { name }));
  const [remove, configure, run] = actions.map(action => action.getBoundingClientRect());
  check(remove.right < configure.left && configure.right < run.left && [configure, run].every(box =>
    Math.abs(box.top - remove.top) <= 1 && Math.abs(box.bottom - remove.bottom) <= 1), 'Installed actions do not share one aligned row');
  for (const control of [toggle, ...actions]) {
    control.focus();
    control.scrollIntoView({ block: 'center' });
    const rect = control.getBoundingClientRect();
    check(innerWidth > 640 || rect.height >= 44 && rect.width >= 44, `Small installed touch target: ${control.textContent}`);
    check(control.scrollWidth <= control.clientWidth + 1 && control.scrollHeight <= control.clientHeight + 1,
      `Clipped installed action: ${control.textContent}`);
    check(control.tabIndex === 0 && document.activeElement === control && control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
      `Cannot reach installed action: ${control.textContent}`);
  }
  actions[0].click();
  const cancel = await card.findByRole('button', { name: 'Cancel' });
  await waitFor(() => check(cancel === document.activeElement && toggle.disabled, 'Remove did not focus Cancel and lock enablement'));
  cancel.click();
  await waitFor(() => check(actions[0] === document.activeElement && !toggle.disabled, 'Cancel did not restore Remove and enablement'));
}

async function checkProposalStates() {
  const { reviewOperatorProposal } = await import('../../web-ui/src/components/OperatorProposalReview.tsx');
  const colors = [];
  for (const destructive of [false, true]) {
    const controller = new AbortController();
    const prompt = { title: 'Review action', facts: ['Only this copy'], confirm: 'Confirm action', destructive };
    const decision = reviewOperatorProposal(prompt, 'Review this copy', controller.signal);
    try { colors.push(getComputedStyle(await button(prompt.confirm)).color); }
    finally { controller.abort(); }
    check(await decision === null, 'Aborted Operator proposal was accepted');
  }
  check(colors[0] !== colors[1], 'Destructive proposal looks like an ordinary approval');
}

let view, disabledColor;
window.operators = async step => {
  switch (step) {
    case 'runs': {
      await import('../../web-ui/src/index.css');
      await import('../../web-ui/src/styles/header.css');
      const { applyAppearance } = await import('../../web-ui/src/lib/brand.ts');
      applyAppearance();
      const { sessionStore } = await import('../../web-ui/src/stores/session.ts');
      await sessionStore.loadSessions();
      sessionStore.setActiveSession(session.id);
      const { default: Activity } = await import('../../web-ui/src/components/OperatorActivityButton.tsx');
      const host = document.getElementById('root');
      host.style.cssText = 'display:flex;justify-content:flex-end;align-items:flex-start;padding:12px 24px';
      const { createGuidedTours } = await import('../../web-ui/src/lib/guided-tours/controller.ts');
      const { OperatorTourContext } = await import('../../web-ui/src/components/tours/OperatorTours.tsx');
      const { default: GuidedTourHost } = await import('../../web-ui/src/components/tours/GuidedTourHost.tsx');
      view = render(() => {
        const tours = createGuidedTours(() => 'owner', () => ({ operators: true }));
        return OperatorTourContext({ value: tours, get children() {
          return [GuidedTourHost({ tours, get surface() { return tours.operatorOpen() ? 'operator-runs' : 'dashboard'; } }),
            Activity({ enabled: true })];
        } });
      }, { container: host });
      (await button('Operator activity')).click();
      await button('View run-1');
      await checkOperatorTour('operator-runs', 'Operator runs');
      const mark = await button('Mark all as read');
      const bounds = mark.getBoundingClientRect();
      check(bounds.height >= 44 && bounds.left >= 0 && bounds.right <= innerWidth && tab('Runs').textContent.includes('2'), 'Run acknowledgement must fit and be reachable');
      mark.focus();
      mark.click();
      await ui.findByText('Run notifications marked as read.');
      await waitFor(() => check(tab('Runs').textContent.trim() === 'Runs' && tab('Runs') === document.activeElement
        && ui.getByRole('button', { name: 'Operator activity' }).textContent.includes('1'), 'Mark all must preserve review notifications and return focus'));
      await checkEmptySearch('Find a run', 'No matching runs');
      await button('View run-1');
      tab('Runs').focus();
      break;
    }
    case 'catalog-error': {
      check(tab('Catalog') === document.activeElement, 'ArrowRight must wrap from Runs to Catalog');
      const message = await ui.findByRole('alert');
      check(message.textContent.includes('Couldn’t load the Catalog'), 'Missing Catalog recovery message');
      const retry = await button('Try again');
      retry.focus();
      check(document.activeElement === retry, 'Cannot focus the Catalog retry action');
      const panel = ui.getByRole('dialog').getBoundingClientRect();
      const box = retry.getBoundingClientRect();
      check(message.getBoundingClientRect().top >= panel.top - 1 && box.bottom <= panel.bottom + 1, 'Catalog recovery clipped');
      check(innerWidth > 640 || box.height >= 44, 'Catalog retry touch target too small');
      break;
    }
    case 'catalog':
      catalogOffline = false;
      (await button('Try again')).click();
      await button('Review Release brief v1.2.0');
      await checkEmptySearch('Search Catalog', 'No matching releases.');
      await button('Review Release brief v1.2.0');
      break;
    case 'access': {
      if (innerWidth > 640) await checkUpdateStates();
      (await button('Review Release brief v1.2.0')).click();
      const activate = await button('Activate');
      await ui.findByText('api.github.com');
      const heading = ui.getByRole('heading', { name: release.name });
      await waitFor(() => check(document.activeElement === heading, 'Review did not focus the selected release'));
      const notice = ui.getByText(/creates a disabled Catalog copy/i);
      if (innerWidth > 640) {
        const body = notice.closest('.operator-dropdown-body').getBoundingClientRect();
        check(heading.getBoundingClientRect().top >= body.top - 1 && notice.getBoundingClientRect().bottom <= body.bottom + 1,
          'Release review clips the disabled-copy notice before Activate');
      } else {
        notice.scrollIntoView({ block: 'nearest' });
        const panel = ui.getByRole('dialog').getBoundingClientRect();
        const box = notice.getBoundingClientRect();
        check(box.top >= panel.top - 1 && box.bottom <= panel.bottom + 1, 'Cannot reach the disabled-copy notice');
        activate.focus();
        check(document.activeElement === activate, 'Cannot focus Activate after reading the notice');
      }
      break;
    }
    case 'configure': {
      const compactWidth = ui.getByRole('dialog').offsetWidth;
      (await button('Activate')).click();
      const repository = await ui.findByDisplayValue('acme/web');
      await checkOperatorTour('operator-configure', 'Operator settings');
      check(repository.isConnected && repository.value === 'acme/web', 'Tour discarded the open configuration');
      const toggle = ui.getByRole('checkbox', { name: 'Automatic runs' });
      check(!toggle.checked, 'Activation armed a schedule');
      const card = within(repository.closest('article'));
      const identity = card.getByText('Disabled');
      const enable = card.getByRole('switch', { name: `Enabled for ${copy.installationName}`, checked: false });
      check(enable.disabled && enable.contains(identity), 'Configure must keep the disabled copy off');
      disabledColor = getComputedStyle(identity).color;
      const status = identity.getBoundingClientRect(), field = repository.getBoundingClientRect();
      if (innerWidth >= 1024) {
        check(ui.getByRole('dialog').offsetWidth > compactWidth, 'Configure stayed at the compact width');
        check(status.right < field.left, 'Settings must sit beside copy details');
      } else {
        check(status.bottom < field.top, 'Phone settings must follow copy details');
      }
      const group = repository.closest('fieldset');
      check(repository.offsetWidth >= group.clientWidth * 0.9, 'Repository squeezed into a half-width field');
      check(toggle.getBoundingClientRect().top >= repository.getBoundingClientRect().bottom, 'Schedule must follow the repository');
      toggle.focus();
      toggle.click();
      await ui.findByRole('spinbutton', { name: 'Interval' });
      check(toggle === document.activeElement && toggle.scrollWidth <= toggle.clientWidth + 1, 'Schedule switch overflow or lost focus');
      toggle.click();
      await waitFor(() => check(!toggle.checked && !ui.queryByRole('spinbutton', { name: 'Interval' }),
        'Inactive schedule still editable'));
      break;
    }
    case 'installed': {
      (await button('Save settings')).click();
      const retry = await button('Retry installations');
      const notice = ui.getByText(/^Settings saved\./);
      const list = notice.closest('.operator-dropdown-body');
      const start = notice.getBoundingClientRect().bottom + parseFloat(getComputedStyle(list).rowGap);
      const end = list.getBoundingClientRect().bottom;
      const message = ui.getByText('Installations unavailable');
      const center = (message.getBoundingClientRect().top + retry.getBoundingClientRect().bottom) / 2;
      check(Math.abs(center - (start + end) / 2) <= 2, 'Recovery is not centered below the save notice');
      retry.focus();
      retry.scrollIntoView({ block: 'nearest' });
      const box = retry.getBoundingClientRect();
      check(document.activeElement === retry && retry.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        'Cannot reach Retry installations after saving');
      installationsOffline = false;
      retry.click();
      await ui.findByRole('article', { name: copy.installationName });
      (await button('My Operators')).click();
      await button('Review test');
      check(getComputedStyle(ui.getByText('Enabled')).color !== disabledColor, 'Enabled and disabled status look identical');
      await checkEmptySearch('Find an installed operator', 'No matching installed operators on this page.');
      await button('Review test');
      await checkInstalledControls();
      break;
    }
    case 'create': {
      const launch = await button('Run once');
      launch.focus();
      launch.click();
      await waitFor(() => check(document.activeElement === ui.getByRole('button', { name: 'Back to My Operators' }), 'Manual review lost focus'));
      (await button('Cancel')).click();
      await waitFor(() => check(document.activeElement === ui.getByRole('button', { name: 'Run once' }), 'Cancel lost the originating installation'));
      (await button('Create with Codeflare')).click();
      const field = await ui.findByLabelText('Describe your Operator');
      const prompt = 'Create a private CI watch.\nRepository: acme/api, acme/mobile, acme/long-repository-name\nHTTPS hosts: ci.example.test, logs.example.test\nRead only.\nTest it once.';
      field.focus();
      await fireEvent.input(field, { target: { value: prompt } });
      const style = getComputedStyle(field);
      check(field.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) >= 5 * parseFloat(style.lineHeight) - 1,
        'Access summary compressed the prompt below five lines');
      check(field === document.activeElement && field.value === prompt, 'Access summary replaced the draft');
      await waitFor(() => check(!ui.getByRole('button', { name: 'Send to Codeflare' }).disabled, 'Running Pi session not selectable'));
      (await button('Close operators')).click();
      const discard = await ui.findByRole('alertdialog');
      const keep = within(discard).getByRole('button', { name: 'Keep editing' });
      check(keep === document.activeElement, 'Discard confirmation did not focus the safe action');
      keep.click();
      await waitFor(() => check(field === document.activeElement && field.value === prompt, 'Discard confirmation lost the draft'));
      break;
    }
    case 'import':
      (await button('My Operators')).click();
      (await button('Import')).click();
      await button('Import build or ZIP'); await button('Import from GitHub');
      break;
    case 'tested':
      (await button('Cancel')).click();
      (await button('Review test')).click();
      await ui.findByText('Unit tests: missing fixture.');
      break;
    case 'submit':
      (await button('Submit to Catalog')).click();
      await button('Submit for review');
      break;
    case 'result':
      tab('Runs').click();
      (await button('View run-1')).click();
      await ui.findByRole('link', { name: 'Open release notes' });
      break;
    case 'diagnostics':
      (await button('View diagnostics')).click();
      await ui.findByText(/Diagnostics are not available: access or permission could not be confirmed/);
      break;
    case 'review': {
      await waitFor(() => check(!ui.queryByRole('dialog') && document.activeElement === ui.getByRole('button', { name: 'Operator activity' }), 'Escape must restore focus'));
      view.unmount();
      if (innerWidth > 640) await checkProposalStates();
      history.replaceState({}, '', '/operators?view=submissions');
      const { default: Management } = await import('../../web-ui/src/components/OperatorManagement.tsx');
      const shell = document.createElement('main');
      shell.className = 'admin-shell';
      document.body.append(shell);
      const { OperatorManagementTours } = await import('../../web-ui/src/components/tours/OperatorTours.tsx');
      view = render(() => OperatorManagementTours({ owner: 'owner', isAdmin: true,
        get children() { return Management({ isAdmin: true }); } }), { container: shell });
      const card = await ui.findByRole('article', { name: submission.name });
      const adjacent = await ui.findByRole('article', { name: release.name });
      const first = card.getBoundingClientRect(), second = adjacent.getBoundingClientRect();
      const wide = innerWidth >= 1024;
      check(wide ? first.right < second.left : first.bottom < second.top, 'Submission cards must share a row only on wide screens');
      const section = ui.getByRole('link', { name: 'Submissions' });
      await waitFor(() => check(section.getAttribute('aria-description') === '1 notification', 'Pending review count missing'));
      const review = within(card).getByRole('button', { name: `Review ${submission.version}` });
      review.click();
      const back = await button('Back to submissions');
      await button('Approve local-123456789abc');
      await checkOperatorTour('operator-review', 'Version review');
      if (wide) {
        check(card.offsetWidth > 0 && card.getBoundingClientRect().right < back.getBoundingClientRect().left,
          'Review must open alongside the queue');
      } else {
        check(!card.getClientRects().length && !adjacent.getClientRects().length, 'Review must replace the queue');
      }
      back.click();
      await waitFor(() => check(review.offsetWidth && document.activeElement === review, 'Back did not restore the queue and focus'));
      review.click();
      await button('Approve local-123456789abc');
      (await button('Request changes')).click();
      const feedback = await ui.findByRole('textbox', { name: 'Feedback for the creator' });
      await waitFor(() => check(feedback === document.activeElement, 'Feedback did not receive focus'));
      (await button('Cancel')).click();
      await waitFor(() => check(document.activeElement === ui.getByRole('button', { name: 'Request changes' }), 'Feedback cancel lost focus'));
      break;
    }
    case 'audience':
      (await button('Approve local-123456789abc')).click();
      await waitFor(() => check(!ui.getByRole('button', { name: 'Choose audience' }).disabled, 'Missing choices'));
      await waitFor(() => check(!ui.getByRole('link', { name: 'Submissions' }).hasAttribute('aria-description'), 'Approved review still counted'));
      (await button('Choose audience')).click();
      (await ui.findByRole('radio', { name: 'Selected users or groups' })).click();
      const picker = await ui.findByRole('combobox', { name: 'Search users or groups' });
      picker.focus();
      await fireEvent.input(picker, { target: { value: 'Engineering' } });
      (await ui.findByRole('option', { name: /Engineering/ })).click();
      await button(/Remove Engineering/);
      await waitFor(() => check(!ui.getByRole('button', { name: 'Publish to Catalog' }).disabled, 'Selected audience not accepted'));
      check(writes.join('|') === [
        'POST /api/operator-activities/notifications/read',
        ...(innerWidth > 640 ? ['POST /api/operator-activities/catalog/new-Digest/activate', 'POST /api/operator-activities/catalog/new-Report/activate'] : []),
        'POST /api/operator-activities/catalog/release-1/activate',
        'POST /api/operator-activities/installations/copy-1/configure',
        'POST /api/operator-management/submissions/submission-1',
      ].join('|'), 'Unexpected changes: ' + writes);
      break;
    default: throw Error('Unknown view');
  }
  await document.fonts.ready;
  await new Promise(requestAnimationFrame);
  const panel = ui.queryByRole('dialog');
  const surface = panel ?? ui.getByRole('navigation', { name: 'Operators navigation' }).closest('.admin-shell');
  const box = surface.getBoundingClientRect();
  check(box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1, `${step} outside viewport`);
  if (panel) {
    check(innerWidth <= 640 ? Math.abs(box.bottom - innerHeight) <= 1 : box.top >= ui.getByRole('button', { name: 'Operator activity' }).getBoundingClientRect().bottom,
      `Wrong panel anchor: ${step}`);
    check(box.height <= innerHeight - 12, `${step} covers the entire workspace`);
    if (step === 'configure' || step === 'create') {
      check(box.height > innerHeight * 0.6 && (innerWidth <= 640 || box.width > 400), `${step} cannot use available space`);
      check(document.elementFromPoint(4, 4)?.classList.contains('operator-activity-backdrop'), 'Workspace intercepts outside clicks');
      check(getComputedStyle(panel).fontFamily === getComputedStyle(document.body).fontFamily &&
        getComputedStyle(panel).fontSize === getComputedStyle(document.body).fontSize, 'Panel ignores configured body typography');
    }
  }
  for (const node of [surface, ...surface.querySelectorAll('[role="tabpanel"], .operator-dropdown-body, .operator-activity-list, .operator-panel')]) {
    check(node.scrollWidth <= node.clientWidth + 1, `Horizontal overflow: ${step} ${node.className}`);
  }
};
