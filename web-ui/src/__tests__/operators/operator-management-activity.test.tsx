import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement from '../../components/OperatorManagement';
import OperatorActivityDiagnostics from '../../components/OperatorActivityDiagnostics';
import OperatorManagementActivity from '../../components/OperatorManagementActivity';
import type { getInstallationActivityPreview } from '../../api/operator-management';
import type { Session } from '../../types';
import { sessionStore } from '../../stores/session';
const summary = { activityId: 'activity-1', operatorId: 'operator-1', executionStatus: 'running', cleanupStatus: 'pending', collectionStatus: 'unavailable',
  attention: false, sessionId: null, source: null, updatedAt: Date.now() };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
let serve: (url: URL, init?: RequestInit) => Response | Promise<Response>;
const ordinaryHost: Session = { id: 'ownersession1', name: 'Existing owner Host',
  createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-02T00:00:00.000Z',
  status: 'running', lifecycle: 'running', generation: 3, revision: 7,
  workspace: 'terminal', terminalMode: 'classic', agentType: 'bash', editorReady: false };
let sessionRead: () => Response | Promise<Response>;
const inputSchema = { type: 'object', required: ['repository', 'pullRequest'], properties: {
  repository: { type: 'string', title: 'Repository', maxLength: 256, pattern: '^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$' },
  pullRequest: { type: 'integer', title: 'Pull request number', minimum: 1 },
} };
let preview: Awaited<ReturnType<typeof getInstallationActivityPreview>>;
let previewWire: () => unknown;
beforeEach(() => {
  window.history.replaceState({}, '', '/operators?view=activity');
  serve = () => json({ items: [summary] });
  sessionRead = () => json({ sessions: [] });
  preview = { name: 'Synthetic Application', version: 'v0.1.2', description: 'Synthetic package invocation.',
    application: { controlVersion: 1 }, inputSchema, revision: 3, guidedAssessment: false, guidedMode: null };
  previewWire = () => preview;
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const target = new URL(url, window.location.origin);
    if (target.pathname === '/api/sessions' && (init?.method ?? 'GET') === 'GET') {
      // Existing authenticated D1 catalog wire: reading it grants no launch authority.
      // POST /api/sessions falls through to the mutation ledger, never a hidden creation stub.
      if (init?.credentials !== 'same-origin' || init?.redirect !== 'manual' || init?.body !== undefined)
        return Promise.resolve(json({ error: 'Authenticated catalog read required' }, 403));
      return Promise.resolve(sessionRead());
    }
    return Promise.resolve(target.pathname.endsWith('/preview') ? json(previewWire()) : serve(target, init));
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Repository/PR semantics, read-only vs merge policy and configured-target matching are SDK application tests, not Root UI rules.
// REQ-OPERATOR-105: Dispatcher inference context.
describe('REQ-OPERATOR-049: human-owned invocation and activity', () => {
  it.each(['openai', 'anthropic', 'xai', 'kimi-coding'])('REQ-OPERATOR-057 AC5: management explains missing %s credentials without generic attention', async provider => {
    const missing = { ...summary, executionStatus: 'unknown', attention: true,
      authFailure: { code: 'PI_LOGIN_REQUIRED', reason: 'missing', provider } };
    serve = url => url.pathname.endsWith('/activity-1') ? json({ ...missing, checkpoint: null, result: null,
      loggingEnabled: false }) : json({ items: [missing] });
    render(() => <OperatorManagementActivity onBackToCatalog={() => {}} />);
    expect(await screen.findByText(`Native Pi credentials required for ${provider}`)).toBeInTheDocument();
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(`Native Pi credentials required for ${provider}`)).toBeInTheDocument();
    expect(alert).toHaveTextContent(/saved provider login or API key/i);
    expect(alert).toHaveTextContent(/synchronization to R2/i);
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument();
    expect(screen.getAllByText(/Execution: unknown/).length).toBeGreaterThan(0);
  });

  it.each([
    { source: 'shared Flue', cleanupEvidence: 'shared-flue-no-release-ack',
      reason: /Cleanup: unconfirmed.*shared Flue.*per-run release.*assessment outcome in diagnostics without rerunning/i },
    { source: 'legacy', cleanupEvidence: undefined,
      reason: /Cleanup: unconfirmed.*no stop or release acknowledgement.*diagnostics for cleanup events without rerunning/i },
  ])('REQ-OPERATOR-085: explains $source cleanup in management history and detail without fetching diagnostics', async ({ cleanupEvidence, reason }) => {
    const run = { ...summary, executionStatus: 'completed', cleanupStatus: 'unknown', cleanupEvidence, collectionStatus: 'consumed' };
    const requests: string[] = [];
    serve = (url, init) => {
      requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
      return url.pathname.endsWith('/activity-1') ? json({ ...run, checkpoint: null, result: null }) : json({ items: [run] });
    };
    render(() => <OperatorManagementActivity onBackToCatalog={() => {}} />);
    expect(await screen.findByText(reason)).toHaveTextContent(/Collection: consumed/);
    await fireEvent.click(screen.getByRole('button', { name: 'View activity-1' }));
    const details = within(await screen.findByRole('region', { name: 'Activity detail' }));
    expect(details.getByText(reason)).toBeVisible();
    expect(screen.queryByText(/Cleanup: unknown/i)).toBeNull();
    if (!cleanupEvidence) expect(screen.queryByText(/shared Flue|SDK release confirmed/i)).toBeNull();
    expect(requests).toEqual(['GET /api/operator-activities', 'GET /api/operator-activities/activity-1']);
  });

  it('keeps each owned run with its target, progress and actions, and returns focus from the exact detail', async () => {
    const run = { ...summary, operatorName: 'CI Watch', version: 'v1.2.0', context: 'acme/site', progress: 'Checking deployment', executionStatus: 'waiting' };
    const other = { ...run, activityId: 'activity-2', context: 'acme/api', executionStatus: 'completed', progress: null,
      resultSummary: { assessed: 2, merged: 1, deferred: 1, notMerged: 0, unknown: 0 } };
    const writes: string[] = [];
    serve = (url, init) => {
      if (init?.method === 'POST') writes.push(url.pathname);
      return url.pathname.endsWith('/activity-1') ? json({ ...run, checkpoint: { stage: 'check' }, result: null }) : json({ items: [run, other] });
    };
    render(() => <OperatorManagementActivity onBackToCatalog={() => {}} />);
    const site = within(await screen.findByRole('article', { name: /CI Watch.*acme\/site/ }));
    const api = within(screen.getByRole('article', { name: /CI Watch.*acme\/api/ }));
    expect(site.getByText('Checking deployment')).toBeVisible();
    expect(site.getByRole('button', { name: 'Continue activity-1' })).toBeEnabled();
    expect(api.queryByRole('button', { name: /continue/i })).toBeNull();
    expect(api.getByText('Partial success')).toBeVisible();
    expect(api.getByText('1 deferred')).toBeVisible();
    const view = site.getByRole('button', { name: 'View activity-1' });
    expect(view).toHaveAccessibleDescription(/CI Watch.*acme\/site/);
    await fireEvent.click(view);
    const details = within(await screen.findByRole('region', { name: 'Activity detail' }));
    expect(details.getByRole('heading', { name: 'Activity detail' })).toHaveFocus();
    expect(details.getByText('Ready to continue')).toBeVisible();
    expect(details.getByText('Checking deployment')).toBeVisible();
    await fireEvent.click(details.getByRole('button', { name: 'Back to My activity' }));
    expect(screen.queryByRole('region', { name: 'Activity detail' })).toBeNull();
    expect(view).toHaveFocus();
    expect(writes).toEqual([]);
  });

  it('shows normal Dispatcher provider-default without crashing or advertising Off or Medium', async () => {
    serve = url => url.pathname.endsWith('/activity-1') ? json({ ...summary, checkpoint: null, result: null,
      inferenceSelection: { source: 'pi-native', provider: 'groq', model: 'openai/gpt-oss-20b',
        api: 'openai-completions', reasoningLevel: null, reasoningSource: 'inherited' } }) : json({ items: [summary] });
    render(() => <OperatorManagementActivity onBackToCatalog={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View activity-1' }));
    const label = await screen.findByText(/Inference:.*groq.*openai\/gpt-oss-20b/);
    expect(label).toHaveTextContent('Provider default');
    expect(label).not.toHaveTextContent(/Off|Medium|installation override/);
  });

  it('ignores URL repository, PR and scheduling hints and sends empty input unchanged for a configured application', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1&repository=attacker%2Fforeign&pullRequest=42&automaticRuns=true&repetitionIntervalSeconds=1');
    preview.configuredRepository = 'acme/configured';
    preview.inputSchema = { type: 'object', properties: {} };
    const admissions: unknown[] = [];
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') {
        admissions.push(JSON.parse(String(init.body)));
        return json({ activityId: 'activity-1', startCapability: 's'.repeat(43), startExpiresAt: Date.now() + 30000 });
      }
      if (url.pathname.endsWith('/start')) return json({ ok: true });
      if (url.pathname.endsWith('/activity-1')) return json({ ...summary, checkpoint: null, result: null });
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    const start = await screen.findByRole('button', { name: 'Start run' });
    expect(screen.queryByRole('textbox', { name: 'Repository' })).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.getByText('Synthetic package invocation.')).toBeVisible();
    expect(admissions).toEqual([]);
    fireEvent.click(start);
    expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
    expect(admissions).toEqual([{ installationId: 'installation-1', revision: 3, invocation: {} }]);
  });

  it.each([undefined, ''])('does not infer required input from legacy configuredRepository=%j', async configuredRepository => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1&repository=attacker%2Foverride');
    preview.configuredRepository = configuredRepository;
    preview.inputSchema = { type: 'object', properties: {} };
    const mutations: unknown[] = [];
    serve = (_url, init) => {
      if (init?.method === 'POST') {
        mutations.push(JSON.parse(String(init.body)));
        return json({ error: 'Application configuration unavailable' }, 400);
      }
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    const start = await screen.findByRole('button', { name: 'Start run' });
    expect(start).toBeEnabled();
    expect(screen.queryByRole('textbox', { name: 'Repository' })).not.toBeInTheDocument();
    fireEvent.click(start);
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid invocation/i);
    expect(mutations).toEqual([{ installationId: 'installation-1', revision: 3, invocation: {} }]);
  });

  it('uses package-declared required fields and numeric minimum before preparing input', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1&repository=owner%2Frepo&pullRequest=0');
    const mutations: unknown[] = [];
    serve = (_url, init) => {
      if (init?.method === 'POST') mutations.push(JSON.parse(String(init.body)));
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    const repository = await screen.findByRole('textbox', { name: 'Repository' }) as HTMLInputElement;
    expect(repository).toHaveValue('');
    const count = screen.getByRole('spinbutton', { name: 'Pull request number' }) as HTMLInputElement;
    fireEvent.input(count, { target: { value: '1' } });
    fireEvent.input(repository, { target: { value: `owner/${'r'.repeat(251)}` } });
    expect(repository.checkValidity()).toBe(false);
    fireEvent.submit(screen.getByRole('button', { name: 'Start run' }).closest('form')!);
    expect(mutations).toEqual([]);
    fireEvent.input(repository, { target: { value: `owner/${'r'.repeat(250)}` } });
    expect(repository.checkValidity()).toBe(true);
    fireEvent.input(count, { target: { value: '0' } });
    expect(count.checkValidity()).toBe(false);
    fireEvent.submit(screen.getByRole('button', { name: 'Start run' }).closest('form')!);
    expect(mutations).toEqual([]);
    fireEvent.input(count, { target: { value: '1' } });
    expect(repository.form!.checkValidity()).toBe(true);
  });
  it('returns from the application form to the catalog without starting an activity', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    const admissions: unknown[] = [];
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') admissions.push(JSON.parse(String(init.body)));
      return json({ items: [], cursor: null });
    };
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('link', { name: 'Back to operators' }));
    expect(await screen.findByRole('heading', { name: 'Available operators', level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Run Synthetic Application' })).not.toBeInTheDocument();
    expect(window.location.search).toBe('');
    expect(admissions).toEqual([]);
  });
  it('does not prefill URL targets and enforces the package-declared pattern before preparation', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1&repository=attacker%2Foverride&pullRequest=1253');
    const preparations: unknown[] = [];
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') preparations.push(JSON.parse(String(init.body)));
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    const repository = await screen.findByRole('textbox', { name: 'Repository' }) as HTMLInputElement;
    expect(repository).toHaveValue('');
    expect(screen.getByRole('spinbutton', { name: 'Pull request number' })).toHaveValue(null);
    const count = screen.getByRole('spinbutton', { name: 'Pull request number' }) as HTMLInputElement;
    fireEvent.input(count, { target: { value: '42' } });
    expect(count.checkValidity()).toBe(true);
    fireEvent.input(repository, { target: { value: 'https://github.com/other/repository' } });
    expect(repository.checkValidity()).toBe(false);
    fireEvent.submit(screen.getByRole('button', { name: 'Start run' }).closest('form')!);
    expect(preparations).toEqual([]);
  });
  it('REQ-OPERATOR-058: AC7 requires a compatible application release for an unsupported installed package', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    preview = { name: 'Another Dispatcher', version: 'v2', revision: 3, guidedAssessment: false, guidedMode: null };
    render(() => <OperatorManagement />);
    expect(await screen.findByText(/does not expose the application control contract.*compatible release.*Another Dispatcher/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start run' })).not.toBeInTheDocument();
  });
  it('REQ-OPERATOR-099: a shared installation needs a versioned preview before Administration can start a run', async () => {
    previewWire = () => ({ ...preview, revision: undefined });
    render(() => <OperatorManagementActivity installationId="installation-1" onBackToCatalog={() => {}} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/installation is unavailable/i);
    expect(screen.queryByRole('button', { name: 'Start run' })).toBeNull();
  });
  it('requires an upgrade for an unsupported application control version without preparing work', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    previewWire = () => ({ ...preview, application: { controlVersion: 2 } });
    const writes: unknown[] = [];
    serve = (_url, init) => {
      if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    expect(await screen.findByText(/upgrade|compatible release/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start run' })).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it('REQ-OPERATOR-049 AC7: announces the empty activity list after refresh without showing a stale result', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    render(() => <OperatorManagementActivity onBackToCatalog={() => {}} />);
    const activity = within(screen.getByRole('region', { name: 'My activity' }));
    await activity.findByRole('button', { name: 'View activity-1' });
    serve = () => pending;
    fireEvent.click(activity.getByRole('button', { name: 'Refresh activities' }));
    expect(activity.getByRole('status')).toHaveTextContent(/loading owned activities/i);
    expect(activity.queryByRole('button', { name: 'View activity-1' })).toBeNull();
    finish(json({ items: [] }));
    await waitFor(() => expect(activity.getByRole('status')).toHaveTextContent(/no owned activity/i));
    expect(activity.getByRole('button', { name: 'Refresh activities' })).toBeEnabled();
  });

  it('shows execution independently of cleanup and reconciles an explicit cancellation', async () => {
    let cancelled = false;
    serve = (url, init) => {
      if (url.pathname.endsWith('/cancel') && init?.method === 'POST') { cancelled = true; return json({ ...summary, executionStatus: 'cancel-requested' }); }
      return json({ items: [{ ...summary, executionStatus: cancelled ? 'cancel-requested' : 'running' }] });
    };
    render(() => <OperatorManagement />);
    expect(await screen.findByText(/Execution: running · Cleanup: pending/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel activity-1' }));
    expect(await screen.findByText(/Execution: cancel-requested · Cleanup: pending/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel activity-1' })).toBeDisabled();
  });
  it('sends declared input unchanged even when it differs from legacy configuredRepository and never renders its start capability', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    preview.configuredRepository = 'acme/saved';
    let admitted: unknown;
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') {
        admitted = JSON.parse(String(init.body));
        return json({ activityId: 'activity-1', startCapability: 's'.repeat(43), startExpiresAt: Date.now() + 30000 });
      }
      if (url.pathname.endsWith('/start')) return json({ ok: true });
      if (url.pathname.endsWith('/activity-1')) return json({ ...summary, checkpoint: null, result: null });
      return json({ items: [summary] });
    };
    render(() => <OperatorManagement />);
    await screen.findByRole('button', { name: 'Start run' });
    expect(screen.queryByLabelText('Invocation JSON')).not.toBeInTheDocument();
    fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'nikolanovoselec/komodo' } });
    fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '1253' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(admitted).toEqual({ installationId: 'installation-1', revision: 3, invocation: { repository: 'nikolanovoselec/komodo', pullRequest: 1253 } }));
    expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
    expect(screen.queryByText('s'.repeat(43))).not.toBeInTheDocument();
  });
  it('REQ-OPERATOR-058: AC4 does not allow another start after an uncertain response until the prepared activity is reconciled', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    let indexed = false;
    let executionStatus = 'unknown';
    const writes: Array<{ path: string; body: unknown }> = [];
    serve = (url, init) => {
      if (init?.method === 'POST') writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') {
        return json({ activityId: 'activity-2', startCapability: 's'.repeat(43), startExpiresAt: Date.now() + 30000 });
      }
      if (url.pathname.endsWith('/activity-2/start')) return json({ error: 'Unavailable' }, 503);
      if (url.pathname.endsWith('/activity-2')) return indexed
        ? json({ ...summary, activityId: 'activity-2', executionStatus, checkpoint: null, result: null })
        : json({ error: 'Not found' }, 404);
      return json({ items: [summary] });
    };
    render(() => <OperatorManagement />);
    await screen.findByRole('button', { name: 'Start run' });
    fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'nikolanovoselec/komodo' } });
    fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '1253' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/state could not be confirmed/i);
    expect(writes).toEqual([
      { path: '/api/operator-activities', body: { installationId: 'installation-1', revision: 3, invocation: { repository: 'nikolanovoselec/komodo', pullRequest: 1253 } } },
      { path: '/api/operator-activities/activity-2/start', body: { capability: 's'.repeat(43) } },
    ]);
    submitRun();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh activity state' })).not.toBeDisabled());
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh activity state' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'activity-2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invocation requires its own grant/i);
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    expect(writes.map(value => value.path)).toEqual(['/api/operator-activities', '/api/operator-activities/activity-2/start']);
    indexed = true;
    fireEvent.click(screen.getByRole('button', { name: 'activity-2' }));
    expect(await screen.findByRole('heading', { name: 'Activity detail' })).toBeInTheDocument();
    expect(screen.getByText('Execution: unknown · Cleanup: pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh activities' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh activities' })).not.toBeDisabled());
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    submitRun();
    expect(writes.map(value => value.path)).toEqual(['/api/operator-activities', '/api/operator-activities/activity-2/start']);
    executionStatus = 'running';
    fireEvent.click(screen.getByRole('button', { name: 'activity-2' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start run' })).not.toBeDisabled());
  });

  it('REQ-OPERATOR-058: AC5 does not reconcile failed preparation against an earlier accepted activity', async () => {
    window.history.replaceState({}, '', '/operators?invoke=installation-1');
    let preparationAvailable = true;
    serve = (url, init) => {
      if (url.pathname === '/api/operator-activities' && init?.method === 'POST') return preparationAvailable
        ? json({ activityId: 'activity-1', startCapability: 's'.repeat(43), startExpiresAt: Date.now() + 30000 })
        : json({ error: 'Unavailable' }, 503);
      if (url.pathname.endsWith('/activity-1/start')) return json({ ok: true });
      if (url.pathname.endsWith('/activity-1')) return json({ ...summary, checkpoint: null, result: null });
      return json({ items: [summary] });
    };
    render(() => <OperatorManagement />);
    await screen.findByRole('button', { name: 'Start run' });
    fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'nikolanovoselec/komodo' } });
    fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '1253' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start run' })).not.toBeDisabled());
    preparationAvailable = false;
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/state could not be confirmed/i);
    await waitFor(() => expect(screen.getByRole('button', { name: 'activity-1' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'activity-1' }));
    expect(await screen.findByRole('heading', { name: 'Activity detail' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh activities' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start run' })).not.toBeDisabled());
  });

  it('denies independent invocation and does not expose activity details on a denied list', async () => {
    serve = () => json({ error: 'Not found' }, 404);
    render(() => <OperatorManagement />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/invocation requires its own grant/i);
    expect(screen.queryByText('activity-1')).not.toBeInTheDocument();
  });
});

// Intentional browser preparation/start API contracts. All other writes are retained
// as forbidden effects, including session lifecycle and saved model/auth/settings writes.
// Exact preparation bodies prove URL-supplied source/principal hints cannot become
// launch authority; exact start bodies bind the explicit action to its one prepared Activity.
function sessionIndependentLaunchFixture() {
  window.history.replaceState({}, '', '/operators?invoke=installation-1&repository=attacker%2Foverride&pullRequest=42&sourceSession=ownersession1&sessionId=ownersession1&sessionGeneration=3&principal=attacker');
  preview.guidedMode = 'repository';
  preview.configuredRepository = 'acme/configured';
  preview.inputSchema = { type: 'object', properties: {} };
  const writes: Array<{ path: string; body: unknown }> = [];
  serve = (url, init) => {
    if (!['GET', 'HEAD'].includes(init?.method ?? 'GET')) {
      writes.push({ path: url.pathname, body: JSON.parse(String(init?.body ?? 'null')) });
      if (url.pathname === '/api/operator-activities')
        return json({ activityId: 'prepared-source-activity', startCapability: 'k'.repeat(43), startExpiresAt: Date.now() + 30000 });
      if (url.pathname === '/api/operator-activities/prepared-source-activity/start') return json({ ok: true });
      return json({ error: 'No other mutation is authorized by assessment launch.' }, 403);
    }
    if (url.pathname === '/api/operator-activities/prepared-source-activity')
      return json({ ...summary, activityId: 'prepared-source-activity', checkpoint: null, result: { original: 'source assessment' } });
    return json({ items: [] });
  };
  return writes;
}
function submitRun() {
  fireEvent.submit(screen.getByRole('button', { name: 'Start run' }).closest('form')!);
}
describe('REQ-OPERATOR-058: session-independent application preparation', () => {
  // Both inference branches share this browser contract. Native ON uses owner R2;
  // native OFF uses the account default Gateway. Neither is selected by child input
  // or by a browser Host picker; server inference qualification lives in its own suite.
  it.each(['empty', 'declared-fields'] as const)(
    'REQ-OPERATOR-058: AC1/3/6 empty catalog permits explicit %s input with no source or principal in preparation', async mode => {
      const writes = sessionIndependentLaunchFixture();
      preview.guidedMode = null;
      previewWire = () => ({ ...preview, requiresSourceHost: true }); // A stale preview cannot revive the Host path.
      if (mode === 'declared-fields') preview.inputSchema = inputSchema;
      sessionRead = () => json({ sessions: [] });
      render(() => <OperatorManagement />);
      const start = await screen.findByRole('button', { name: 'Start run' });
      expect(start).toBeEnabled();
      expect(screen.queryByRole('combobox', { name: /source.*host/i })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/source.*host|source.*session|principal/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /refresh.*(?:source|hosts)/i })).not.toBeInTheDocument();
      if (mode === 'declared-fields') {
        fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'owner/legacy' } });
        fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '1253' } });
        expect(screen.getByText('Synthetic package invocation.')).toBeVisible();
      }
      expect(writes).toEqual([]);
      submitRun();
      submitRun();
      expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
      expect(writes).toEqual([
        { path: '/api/operator-activities', body: { installationId: 'installation-1', revision: 3, invocation: mode === 'empty'
          ? {} : { repository: 'owner/legacy', pullRequest: 1253 } } },
        { path: '/api/operator-activities/prepared-source-activity/start', body: { capability: 'k'.repeat(43) } },
      ]);
      fireEvent.click(await screen.findByRole('button', { name: 'prepared-source-activity' }));
      expect(await screen.findByRole('heading', { name: 'Activity detail' })).toBeInTheDocument();
      expect(screen.getByText('Activity ID: prepared-source-activity')).toBeInTheDocument();
      await fireEvent.click(screen.getByText('Result data'));
      expect(await screen.findByText(/source assessment/)).toBeVisible();
      expect(screen.queryByText('k'.repeat(43))).not.toBeInTheDocument();
    });

  it.each(['pending', 'unavailable', 'malformed', 'stopped', 'running'] as const)(
    'REQ-OPERATOR-058: AC1 unrelated %s session catalog cannot gate launch or supply implicit source authority', async catalog => {
      const writes = sessionIndependentLaunchFixture();
      const pending = deferredDiagnosticResponse();
      sessionRead = () => catalog === 'pending' ? pending.promise
        : catalog === 'unavailable' ? json({ error: 'Catalog unavailable' }, 503)
        : catalog === 'malformed' ? json({ sessions: [{ id: ordinaryHost.id }] })
        : json({ sessions: [{ ...ordinaryHost, status: catalog, lifecycle: catalog }] });
      render(() => <OperatorManagement />);
      expect(await screen.findByRole('button', { name: 'Start run' })).toBeEnabled();
      expect(screen.queryByRole('combobox', { name: /source.*host/i })).not.toBeInTheDocument();
      expect(writes).toEqual([]);
      submitRun();
      expect(await screen.findByText(/Activity start accepted/)).toBeInTheDocument();
      expect(writes).toEqual([
        { path: '/api/operator-activities', body: { installationId: 'installation-1', revision: 3, invocation: {} } },
        { path: '/api/operator-activities/prepared-source-activity/start', body: { capability: 'k'.repeat(43) } },
      ]);
      pending.resolve(json({ sessions: [] }));
    });

  it.each([
    { reason: 'expired', status: 403 },
    { reason: 'revoked', status: 404 },
    { reason: 'wrong installation', status: 404 },
    { reason: 'unsupported input schema', status: 400 },
  ])('REQ-OPERATOR-058/047: $reason preparation refusal cannot trigger start or session warmup', async ({ status }) => {
    const writes = sessionIndependentLaunchFixture();
    serve = (url, init) => {
      if (init?.method === 'POST') {
        writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
        return json({ error: 'Preparation denied' }, status);
      }
      return json({ items: [] });
    };
    render(() => <OperatorManagement />);
    expect(await screen.findByRole('button', { name: 'Start run' })).toBeEnabled();
    expect(writes).toEqual([]);
    submitRun();
    expect(await screen.findByRole('alert')).toHaveTextContent(status === 400 ? /invalid invocation/i : /access denied/i);
    expect(screen.queryByText(/Activity start accepted/)).not.toBeInTheDocument();
    // This is the browser's public mutation ledger, not an internal helper count:
    // a denied admission may submit preparation only, never start or warm a Host.
    expect(writes).toEqual([
      { path: '/api/operator-activities', body: { installationId: 'installation-1', revision: 3, invocation: {} } },
    ]);
  });
});

// REQ-OPERATOR-084 AC1: public v2 metadata fixtures qualify presentation, not actual SDK capture.
// Every success below is gated by the real GET wire; no new client API is imported or mocked.
const diagnosticJson = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const diagnosticFamilies = ['artifact', 'admission', 'construction', 'submission', 'scheduling', 'delivery',
  'model', 'inference-response', 'canonical-commit', 'tool', 'effect', 'recovery', 'settlement',
  'continuation', 'fence', 'release', 'platform', 'recorder'];
const diagnosticBinding = { generation: 3, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) };
const diagnosticHeaders = () => ({ version: 2, activityId: 'activity-1', capturedAt: 1791936000000,
  consistency: 'stable-binding', binding: { ...diagnosticBinding }, highWater: { events: 2 as number | null, operations: 1 as number | null },
  health: { status: 'available', sdkImport: 'host-persisted', gaps: [] as string[] },
  retention: { epoch: 4, firstSequence: 1 as number | null, lastSequence: 2 as number | null,
    routineLimit: 1536, failureLimit: 64, terminalLimit: 64, evictedRoutine: 0 as number | null,
    droppedFailure: 0 as number | null, droppedTerminal: 0 as number | null,
    oversized: 0 as number | null, rejected: 0 as number | null } });
const diagnosticSummary = () => ({ ...diagnosticHeaders(), capture: 'enabled',
  provenance: { hostRevision: 'c'.repeat(40) as string | null, sdkBaseRuntime: '2.2.2' as string | null,
    sdkBaseAgents: '0.20.1' as string | null, patchSetDigest: 'd'.repeat(64) as string | null },
  capabilities: diagnosticFamilies.map(boundary => ({ boundary, availability: 'supported', persistence: 'host-persisted' })),
  sdkBinding: { status: 'available', rootDigest: '1'.repeat(64), submissionDigest: '2'.repeat(64), attemptDigest: '3'.repeat(64) } as
    { status: string; rootDigest?: string; submissionDigest?: string; attemptDigest?: string },
  fence: null as null | { generation: number; timestamp: number; boundary: string; code: string; uncertain: boolean },
  diagnosis: { state: 'observed-failure', code: 'canonical-append-failed', lastConfirmedId: 'e-1' as string | null,
    failedId: 'e-2' as string | null, nextCheck: 'inspect-failure' } as import('../../api/operator-diagnostics-wire').DiagnosticSummary['diagnosis'] });
const diagnosticEvent = (sequence: number, boundary: string, outcome: string, code = 'none') => ({
  kind: 'event', id: `e-${sequence}`, sequence, generation: 3, timestamp: 1791936000000 + sequence,
  owner: boundary === 'inference-response' ? 'host' : 'sdk', boundary, outcome, code,
  evidence: 'observed', origin: 'originating',
  correlation: { logicalOrdinal: 7, hostAttemptIndex: 2, chargedOrdinal: 19,
    sdkAttemptDigest: '3'.repeat(64), submissionDigest: '2'.repeat(64), rootDigest: '1'.repeat(64),
    requestDigest: '4'.repeat(64), responseDigest: '5'.repeat(64) },
  source: { package: boundary === 'inference-response' ? 'codeflare' : '@flue/runtime', boundary,
    baseVersion: boundary === 'inference-response' ? null : '2.2.2', patchSetDigest: 'd'.repeat(64),
    status: 'verified', frames: [{ repository: boundary === 'inference-response' ? 'nikolanovoselec/codeflare' : 'withastro/flue',
      commit: 'e'.repeat(40), path: boundary === 'inference-response' ? 'src/operators/dispatcher.ts' : 'packages/runtime/src/conversation-writer.ts',
      line: 101, column: 8, kind: 'originating' }] },
});
const diagnosticError = () => ({ kind: 'TypeError', publicCode: null, messageDigest: '6'.repeat(64),
  stackDigest: '7'.repeat(64), causes: [{ kind: 'Error', messageDigest: '8'.repeat(64), stackDigest: null }],
  loss: ['cause-depth'], fingerprintScope: 'bounded' });
const diagnosticOperation = (operationDigest = '9'.repeat(64), ordinal = 7) => ({ kind: 'operation',
  id: `o-3-${operationDigest}`, generation: 3, operationDigest, ordinal, status: 'completed',
  requestDigest: '4'.repeat(64), responseDigest: '5'.repeat(64), binding: null, hostInference: null,
  availability: 'retained', association: 'legacy' });
const diagnosticHistory = (records: unknown[] = [diagnosticEvent(1, 'inference-response', 'completed'),
  diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed'), diagnosticOperation()]) => ({ ...diagnosticHeaders(),
  records, nextCursor: null as string | null, pageStatus: 'complete', retainedStatus: 'complete',
  sourceOrder: 'diagnostic-sequence-then-operation-storage-key' });
const diagnosticExport = (records: unknown[] = diagnosticHistory().records) => ({ ...diagnosticHistory(records),
  snapshotDigest: 'a'.repeat(64), partDigest: 'b'.repeat(64) });
const diagnosticDetail = () => ({ ...diagnosticHeaders(),
  record: { ...diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed'),
    error: diagnosticError(), capsuleId: 'f-2' },
  capsule: { id: 'f-2', kind: 'failure', binding: { ...diagnosticBinding }, eventId: 'e-2',
    code: 'canonical-append-failed', error: diagnosticError(), lastHostPersistedId: 'e-1',
    sdk: { rootDigest: '1'.repeat(64), submissionDigest: '2'.repeat(64), attemptDigest: '3'.repeat(64), settlement: 'unknown' },
    affectedOperations: [{ operationDigest: '9'.repeat(64), effect: 'write', status: 'unknown' }],
    affectedOperationsOmitted: 0, loss: ['error-truncated'], uncertainty: 'prior-effect-uncertain' } });
const diagnosticPath = '/api/operator-activities/activity-1/diagnostics/v2';
const diagnosticButtonName = /^(?:View diagnostics|Diagnostics)$/i;
type DiagnosticRoute = (url: URL, init?: RequestInit) => Response | Promise<Response>;
function ownedDiagnosticFixture() {
  // Keep browser download URLs in this fixture: Node's inherited object-URL
  // implementation cannot accept jsdom Blobs. Fetch/wire validation is unchanged.
  let downloadNumber = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn((_blob: Blob) => `blob:diagnostics-${++downloadNumber}`);
    static revokeObjectURL = vi.fn();
  });
  const state = { summary: diagnosticSummary(), history: diagnosticHistory(), detail: diagnosticDetail(),
    export: diagnosticExport(), mutations: [] as Array<{ path: string; method: string }>,
    activities: [{ ...summary, executionStatus: 'failed', cleanupStatus: 'stopped' }] };
  const routes = new Map<string, DiagnosticRoute>([
    [diagnosticPath, () => diagnosticJson(state.summary)],
    [`${diagnosticPath}/history`, () => diagnosticJson(state.history)],
    [`${diagnosticPath}/records/e-1`, () => diagnosticJson({ ...diagnosticHeaders(), record: diagnosticEvent(1, 'inference-response', 'completed') })],
    [`${diagnosticPath}/records/e-2`, () => diagnosticJson(state.detail)],
    [`${diagnosticPath}/export`, () => diagnosticJson(state.export)],
  ]);
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) {
      state.mutations.push({ path: url.pathname, method });
      return Promise.resolve(diagnosticJson({ error: 'Diagnostics never authorize execution.' }, 405));
    }
    if (url.pathname.includes('/diagnostics')) {
      // Intentional authenticated wire contract: wrong method, credentials, selectors or v1 path cannot supply evidence.
      if (method !== 'GET' || init?.credentials !== 'same-origin' || init?.redirect !== 'manual' || init?.body !== undefined)
        return Promise.resolve(diagnosticJson({ error: 'Invalid diagnostic read.' }, 403));
      return Promise.resolve(routes.get(url.pathname + url.search)?.(url, init) ?? diagnosticJson({ error: 'Invalid diagnostic selector.' }, 400));
    }
    if (url.pathname === '/api/operator-activities') return Promise.resolve(diagnosticJson({ items: state.activities }));
    const activity = state.activities.find(item => url.pathname === `/api/operator-activities/${item.activityId}`);
    if (activity) return Promise.resolve(diagnosticJson({ ...activity, checkpoint: { stage: 'retained progress' },
      result: { outcome: `Original result for ${activity.activityId}` } }));
    if (url.pathname === '/api/operator-management/options') return Promise.resolve(diagnosticJson({ users: [], groups: [],
      unresolvedGroups: [], capabilities: [], resourceProfileIds: [], ceiling: { capabilities: [], resourceProfileIds: [] } }));
    return Promise.resolve(diagnosticJson({ error: 'Not found' }, 404));
  });
  return { state, routes };
}
async function selectDiagnosticActivity(activityId = 'activity-1') {
  fireEvent.click(await screen.findByRole('button', { name: `View ${activityId}` }));
  expect(await screen.findByRole('heading', { name: 'Activity detail' })).toBeInTheDocument();
}
async function openDiagnostics(expandTimeline = true) {
  // Baseline RED is the missing accessible button, not a nonexistent import or shape exception.
  fireEvent.click(await screen.findByRole('button', { name: diagnosticButtonName }));
  const panel = within(await screen.findByRole('region', { name: /^(?:Activity )?Diagnostics$/i }));
  await waitFor(() => expect(panel.queryByText(/Loading diagnostics|Loading diagnostic history/)).not.toBeInTheDocument());
  if (expandTimeline) {
    const disclosure = panel.queryByText('Timeline technical details and retained records', { selector: 'summary' });
    if (disclosure) fireEvent.click(disclosure);
  }
  return panel;
}
describe('REQ-OPERATOR-084: regional diagnostic timestamps', () => {
  it.each([
    ['de-CH', 'Europe/Zurich', '2026-11-10T23:05:06.000Z'],
    ['en-US', 'America/New_York', '2026-11-10T13:05:06.000Z'],
  ])('uses preferred %s timestamps in %s while preserving evidence instants (%s)', async (locale, timeZone, instant) => {
    const { state } = ownedDiagnosticFixture();
    const previousPreferences = { ...sessionStore.preferences };
    const originalFetch = globalThis.fetch;
    let preferences: typeof previousPreferences = { userTimezone: timeZone };
    const language = vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale]);
    const timestamp = Date.parse(instant);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(timestamp);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof Request ? input.url : input.href, window.location.origin);
      return url.pathname === '/api/preferences' ? json(preferences) : originalFetch(input, init);
    });
    try {
      await sessionStore.loadPreferences();
      state.activities[0].updatedAt = timestamp;
      state.summary.capturedAt = timestamp;
      state.summary.fence = { generation: 3, timestamp, boundary: 'canonical-commit', code: 'canonical-append-failed', uncertain: false };
      state.history.capturedAt = timestamp;
      state.history.records = [
        { ...diagnosticEvent(1, 'inference-response', 'completed'), timestamp: timestamp - 1 },
        { ...diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed'), timestamp },
        diagnosticOperation(),
      ];
      state.detail.capturedAt = timestamp;
      state.detail.record.timestamp = timestamp;
      render(() => <OperatorManagement />);
      // Region, zone and ISO values are intentional presentation/evidence contracts.
      const expected = new Date(timestamp).toLocaleString(locale, { timeZone });
      expect(await screen.findByText(`Updated ${expected}`)).toBeVisible();
      await selectDiagnosticActivity();
      const panel = await openDiagnostics();
      fireEvent.click(panel.getByText('Summary technical details', { selector: 'summary' }));
      expect(panel.getByText(/Snapshot captured/)).toHaveTextContent(expected);
      expect(panel.getByText(/Snapshot captured/)).toBeVisible();
      expect(panel.getByText(/^Essential fence:/)).toHaveTextContent(expected);
      fireEvent.click(panel.getByText('Timeline technical details', { selector: 'summary' }));
      expect(panel.getByText(/History metadata read/)).toHaveTextContent(expected);
      expect(panel.getByText(/History metadata read/)).toBeVisible();
      const event = within(panel.getByRole('list', { name: 'Diagnostic timeline' })).getAllByRole('listitem')[1];
      fireEvent.click(within(event).getByRole('button', { name: 'View record e-2' }));
      const region = await within(event).findByRole('region', { name: /record.*e-2|e-2.*record/i });
      const record = within(region);
      expect(record.getByText(/Owner:/)).toHaveTextContent(expected);
      fireEvent.click(record.getByText('Record technical details', { selector: 'summary' }));
      fireEvent.click(record.getByText('Record snapshot technical details', { selector: 'summary' }));
      expect(record.getByText(/Record metadata read/)).toHaveTextContent(expected);
      expect(record.getByText(/Record metadata read/)).toBeVisible();
      expect(record.getByText(/Owner:/).querySelector('time')).toHaveAttribute('datetime', instant);
      expect(record.getByText(/Record metadata read/).querySelector('time')).toHaveAttribute('datetime', instant);
      expect(state.mutations).toEqual([]);
    } finally {
      preferences = previousPreferences;
      await sessionStore.loadPreferences();
      language.mockRestore();
      clock.mockRestore();
    }
  });
});

function deferredDiagnosticResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

// All scenarios below map to planned REQ-OPERATOR-084 AC1 and its passive UI Constraints.
describe('REQ-OPERATOR-081: AC6 retained Dispatcher diagnostics in Activity detail', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('opens diagnostics manually for the selected Activity via authenticated GET without changing execution or its original result', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    // An eager diagnostic read receives unavailable evidence, not the manually requested cause.
    let manual = false;
    routes.set(diagnosticPath, () => manual ? diagnosticJson(state.summary) : diagnosticJson({ error: 'Manual diagnostics required.' }, 503));
    render(() => <OperatorManagement />);
    expect(screen.queryByRole('button', { name: diagnosticButtonName })).not.toBeInTheDocument();
    await selectDiagnosticActivity();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /diagnostics/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    manual = true;
    const panel = await openDiagnostics();
    expect(await panel.findByText('The response could not be saved to the execution journal; a durable save was not confirmed.')).toBeVisible();
    const summaryDetails = panel.getByText('Summary technical details', { selector: 'summary' });
    expect(panel.getByText(/last confirmed.*e-1/i)).not.toBeVisible();
    fireEvent.click(summaryDetails);
    expect(panel.getByText(/last confirmed.*e-1/i)).toBeVisible();
    expect(panel.getByText(/last confirmed.*e-1/i)).toBeInTheDocument();
    expect(panel.getByText(/(?:(?:failed|unfulfilled).*(?:handoff|transition)|first failure).*e-2/i)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'View failure evidence' })).toBeVisible();
    fireEvent.click(summaryDetails);
    expect(panel.getByText(/last confirmed.*e-1/i)).not.toBeVisible();
    expect(await panel.findByRole('button', { name: 'View record e-2' })).toBeVisible();
    expect(panel.getByText('Next: Check the failure record in the timeline to see what was recorded.')).toBeVisible();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(screen.getAllByText(/Execution: failed · Cleanup: stopped/).length).toBeGreaterThan(0);
    expect(panel.queryByRole('button', { name: /start|retry|renew|continue|collect|replay|repair/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('announces loading and disables duplicate diagnostic opening while keeping Activity detail readable', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    const pending = deferredDiagnosticResponse();
    routes.set(diagnosticPath, () => pending.promise);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const button = await screen.findByRole('button', { name: diagnosticButtonName });
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent(/loading.*diagnostic/i);
    expect(button).toBeDisabled();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    pending.resolve(diagnosticJson(state.summary));
    const panel = within(await screen.findByRole('region', { name: /^(?:Activity )?Diagnostics$/i }));
    expect(await panel.findByText('The response could not be saved to the execution journal; a durable save was not confirmed.')).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/loading.*diagnostic/i)).not.toBeInTheDocument());
    expect(button).not.toBeDisabled();
    expect(state.mutations).toEqual([]);
  });

  it('renders an accessible timeline with independent host and SDK attempts and does not infer receipt or settlement from a host response', async () => {
    const { state } = ownedDiagnosticFixture();
    const host = diagnosticEvent(1, 'inference-response', 'completed');
    host.correlation.sdkAttemptDigest = 'a'.repeat(64);
    const sdk = diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed');
    sdk.correlation.sdkAttemptDigest = 'b'.repeat(64);
    sdk.correlation.hostAttemptIndex = 3;
    sdk.correlation.chargedOrdinal = 23;
    state.history.records = [host, sdk, diagnosticOperation()];
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    const timeline = await panel.findByRole('list', { name: /(?:diagnostic )?timeline/i });
    const rows = within(timeline).getAllByRole('listitem');
    for (const row of rows) fireEvent.click(within(row).getByText('Record technical details', { selector: 'summary' }));
    expect(rows[0]).toHaveTextContent(/(?:host|inference).*response/i);
    expect(rows[0]).toHaveTextContent(/logical.*7/i);
    expect(rows[0]).toHaveTextContent(/host.*attempt.*2/i);
    expect(rows[0]).toHaveTextContent(/charged.*19/i);
    expect(rows[0]).toHaveTextContent(/SDK.*attempt/i);
    expect(rows[0]).toHaveTextContent('a'.repeat(64));
    expect(rows[1]).toHaveTextContent(/canonical.*(?:commit|persist)/i);
    expect(rows[1]).toHaveTextContent(/host.*attempt.*3/i);
    expect(rows[1]).toHaveTextContent(/charged.*23/i);
    expect(rows[1]).toHaveTextContent('b'.repeat(64));
    expect(panel.getByText('A host response does not prove that the runtime received or saved it, or that the work finished.')).toBeVisible();
    expect(state.mutations).toEqual([]);
  });

  it.each([true, false])('distinguishes the tool response from archive and operation coverage, classified=%s', async classified => {
    const { state } = ownedDiagnosticFixture();
    const report = classified ? { childFailure: { reason: 'type-error', status: 422, durationMs: 38 } } : {};
    Object.assign(state.summary.diagnosis, { code: 'tool-failed', transportStatus: 422, ...report });
    Object.assign(state.detail.record, { owner: 'host', boundary: 'tool', code: 'tool-failed', origin: 'catching',
      correlation: { taskId: 7 }, source: { package: 'codeflare', boundary: 'tool', baseVersion: null,
        patchSetDigest: null, status: 'unavailable', frames: [] }, ...report });
    Object.assign(state.detail.record.error, { transportStatus: 422, loss: [] });
    Object.assign(state.detail.capsule, { code: 'tool-failed', error: state.detail.record.error, sdk: null, loss: [],
      uncertainty: classified ? 'none-observed' : 'evidence-incomplete', affectedOperationsOmitted: classified ? 0 : null,
      affectedOperations: classified ? [{ operationDigest: 'a'.repeat(64), effect: 'read', status: 'completed' }] : [] });
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    fireEvent.click(panel.getByRole('button', { name: 'View failure evidence' }));
    const detail = await panel.findByRole('region', { name: 'Record e-2' });
    expect(detail).toHaveTextContent(classified ? /operator reported.*type error.*HTTP 422.*38 ms/i : /tool.*HTTP 422.*handler.*encod/i);
    expect(detail).toHaveTextContent(classified ? /1 linked read.*completed/i : /did not track.*operations.*timeline/i);
    expect(detail).not.toHaveTextContent(/no further reason|affected-effect|a failure was recorded at this step|GitHub refused/i);
    expect(state.mutations).toEqual([]);
  });

  it('reads a record detail with verified source links, bounded error lineage and uncertain affected effects without offering replay', async () => {
    const { state } = ownedDiagnosticFixture();
    Object.assign(state.detail.record.error!, { transportStatus: 403, transportReason: 'execution-inactive', transportDisposition: 'authority-denied' });
    state.detail.record.source.frames.push({ ...state.detail.record.source.frames[0],
      path: 'packages/runtime/src/cloudflare/agent-coordinator.ts', line: 202, kind: 'catching' },
    { ...state.detail.record.source.frames[0], line: 103, kind: 'patch-boundary' });
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    const event = within(await panel.findByRole('list', { name: 'Diagnostic timeline' })).getAllByRole('listitem')[1];
    fireEvent.click(within(event).getByRole('button', { name: 'View record e-2' }));
    // The requested evidence must appear beside its record, not below the full history.
    const detail = within(await within(event).findByRole('region', { name: /record.*e-2|e-2.*record/i }));
    expect(detail.getByText('Request failure (HTTP 403): The platform could not confirm this request belonged to an active run.')).toBeVisible();
    fireEvent.click(detail.getByText('Record technical details', { selector: 'summary' }));
    expect(await detail.findByText(/TypeError/)).toBeVisible();
    expect(detail.getByText(/cause.*(?:depth|truncat|bounded)/i)).toBeInTheDocument();
    expect(detail.getByText(/(?:prior|affected).*effect.*(?:uncertain|unknown)|(?:uncertain|unknown).*effect/i)).toBeInTheDocument();
    fireEvent.click(detail.getByText('Retained failure and completion technical details', { selector: 'summary' }));
    expect(detail.getByText('9'.repeat(64))).toBeVisible();
    expect(detail.getByText(/(?:last|latest).*host.persisted.*e-1/i)).toBeInTheDocument();
    const links = detail.getAllByRole('link');
    expect(links.some(link => link.getAttribute('href') ===
      `https://github.com/withastro/flue/blob/${'e'.repeat(40)}/packages/runtime/src/conversation-writer.ts#L101`)).toBe(true);
    expect(links.some(link => link.getAttribute('href') ===
      `https://github.com/withastro/flue/blob/${'e'.repeat(40)}/packages/runtime/src/cloudflare/agent-coordinator.ts#L202`)).toBe(true);
    expect(detail.getByText(/originating/i)).toBeInTheDocument();
    expect(detail.getByText(/catching/i)).toBeInTheDocument();
    expect(detail.getByText(/patch.boundary/i)).toBeInTheDocument();
    expect(detail.getByText(/settlement.*unknown|unknown.*settlement/i)).toBeInTheDocument();
    expect(detail.queryByRole('button', { name: /replay|repair|retry|renew|continue|collect/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it.each([
    { transportStatus: 299 }, { transportStatus: 600 }, { transportStatus: 403.5 },
    { transportReason: 'PRIVATE_TRANSPORT_REASON' }, { transportDisposition: 'PRIVATE_TRANSPORT_DISPOSITION' },
    { privateTransport: 'PRIVATE_TRANSPORT_FIELD' },
  ])('rejects invalid or unknown transport metadata %j without exposing it or changing the Activity', async invalid => {
    const { state } = ownedDiagnosticFixture();
    Object.assign(state.detail.record.error!, invalid);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    fireEvent.click(await panel.findByRole('button', { name: 'View record e-2' }));
    expect(await panel.findByRole('alert')).toHaveTextContent(/diagnostic.*(?:invalid|unavailable|could not|cannot)|(?:invalid|unavailable).*diagnostic/i);
    expect(panel.queryByRole('region', { name: 'Record e-2' })).not.toBeInTheDocument();
    expect(panel.queryByText(/PRIVATE_TRANSPORT/)).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-084: current Root journal refusal and unassociated model permit remain useful without SDK provenance', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.summary.diagnosis.code = 'journal-unaccounted';
    state.summary.diagnosis.publicCode = 'journal-unaccounted';
    state.summary.diagnosis.journal = { gate: 'operation-binding', unresolved: 2, inspectedUnresolved: 1,
      phase: 'final', phaseIndex: null, operationDigest: '9'.repeat(64) };
    state.summary.fence = { generation: 3, timestamp: 1791936000000, boundary: 'settlement', code: 'journal-unaccounted', uncertain: true };
    state.summary.provenance = { hostRevision: null, sdkBaseRuntime: null, sdkBaseAgents: null, patchSetDigest: null };
    const operation = { ...diagnosticOperation(), status: 'reserved', association: 'unassociated',
      responseDigest: null, operationKind: 'sdk-model-http', sdkHttp: { state: 'ready', attempts: 0 }, terminalOutcome: null };
    state.history.records = [operation];
    routes.set(`${diagnosticPath}/records/${operation.id}`, () => diagnosticJson({ ...diagnosticHeaders(), record: operation }));
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/final result was received, but protected operations were not fully accounted/)).toBeInTheDocument();
    expect(panel.getByText(/Root accounting gate: operation binding.*Unaccounted operations: 2.*Observed phase: final/)).toBeInTheDocument();
    fireEvent.click(await panel.findByRole('button', { name: `View record ${operation.id}` }));
    const detail = within(await panel.findByRole('region', { name: `Record ${operation.id}` }));
    expect(detail.getByText(/Operation kind: sdk model http/)).toBeInTheDocument();
    expect(detail.getByText(/Root model permit: ready.*Claimed sends: 0/)).toBeInTheDocument();
    expect(detail.getByText(/completion is not confirmed/)).toBeInTheDocument();
    expect(detail.queryByText(/Legacy operation metadata/)).not.toBeInTheDocument();
    expect(panel.queryByText(/write was performed|vendor failed|deadline expired/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  // REQ-OPERATOR-108 AC1: historical test title below uses pre-split REQ-OPERATOR-084 AC3.
  it('REQ-OPERATOR-084 AC3: opens retained operation evidence inside the selected operation without replay or execution', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    const operation = diagnosticOperation();
    routes.set(`${diagnosticPath}/records/${operation.id}`, () => diagnosticJson({ ...diagnosticHeaders(), record: operation }));
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    const row = within(await panel.findByRole('list', { name: 'Retained operations' })).getAllByRole('listitem')[0];
    fireEvent.click(within(row).getByRole('button', { name: `View record ${operation.id}` }));
    const detail = within(await within(row).findByRole('region', { name: `Record ${operation.id}` }));
    fireEvent.click(detail.getByText('Operation technical details', { selector: 'summary' }));
    expect(detail.getByText(operation.operationDigest)).toBeVisible();
    expect(detail.getByText('Parent journal metadata does not establish an SDK attempt or originating SDK error. Missing association remains unknown.')).toBeInTheDocument();
    expect(detail.queryByRole('button', { name: /replay|repair|retry|continue|collect/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('labels all eighteen capture capabilities and Codeflare-derived SDK provenance without claiming historical qualification', async () => {
    const { state } = ownedDiagnosticFixture();
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    fireEvent.click(await panel.findByText('Capture and source technical details', { selector: 'summary' }));
    const coverage = within(await panel.findByRole('region', { name: /(?:capture )?(?:capabilities|coverage)/i }));
    for (const family of diagnosticFamilies) {
      const words = family.replace(/-/g, '[ -]');
      expect(coverage.getAllByText(new RegExp(words, 'i'))[0]).toBeInTheDocument();
    }
    expect(await panel.findByText(/2\.2\.2/)).toBeInTheDocument();
    expect(panel.getByText(/0\.20\.1/)).toBeInTheDocument();
    expect(panel.getByText(/Codeflare.derived|patched.*SDK/i)).toBeInTheDocument();
    expect(panel.getByText('d'.repeat(64))).toBeInTheDocument();
    expect(panel.queryByText(/historical.*(?:identified|resolved)|v24.*(?:identified|resolved)/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('loads the next history page explicitly with live loading status, preserves earlier evidence and labels legacy operation order honestly', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.history.records = [diagnosticEvent(1, 'inference-response', 'completed'),
      diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed')];
    state.summary.highWater.operations = 2; state.history.highWater.operations = 2;
    state.history.nextCursor = 'history-page-two';
    state.history.pageStatus = 'more';
    const pending = deferredDiagnosticResponse();
    // Distinct from the original artifact/input digests already disclosed in the summary.
    const firstOperationDigest = 'ab'.repeat(32), secondOperationDigest = 'bc'.repeat(32);
    const next = diagnosticHistory([diagnosticOperation(firstOperationDigest, 91), diagnosticOperation(secondOperationDigest, 4)]);
    next.highWater.operations = 2;
    routes.set(`${diagnosticPath}/history?cursor=history-page-two`, () => pending.promise);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    expect(panel.queryByText(firstOperationDigest)).not.toBeInTheDocument();
    const more = await panel.findByRole('button', { name: /(?:load|view|show).*(?:more|next)|next.*(?:page|records)/i });
    fireEvent.click(more);
    expect(await panel.findByRole('status')).toHaveTextContent(/loading.*(?:more|next|history|records)/i);
    expect(more).toBeDisabled();
    expect(panel.getByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    pending.resolve(diagnosticJson(next));
    expect(await panel.findByText(firstOperationDigest)).toBeInTheDocument();
    expect(panel.getByText(secondOperationDigest)).toBeInTheDocument();
    const operations = within(panel.getByRole('list', { name: /(?:retained )?operations/i })).getAllByRole('listitem');
    expect(operations[0]).toHaveTextContent(/(?:logical.*ordinal|ordinal).*91/i);
    expect(operations[1]).toHaveTextContent(/(?:logical.*ordinal|ordinal).*4/i);
    expect(operations[0]).not.toHaveTextContent('3'.repeat(64));
    expect(operations[1]).not.toHaveTextContent('3'.repeat(64));
    expect(panel.getByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    expect(panel.getByText(/operation.*storage.*order|storage.*key.*order/i)).toBeInTheDocument();
    expect(panel.getAllByText(/legacy|unassociated/i)[0]).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /(?:load|view|show).*(?:more|next)|next.*(?:page|records)/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('Task116: one Export metadata action downloads every retained part once and preserves retention loss', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    const first = diagnosticExport([diagnosticEvent(1, 'inference-response', 'completed'),
      diagnosticEvent(2, 'canonical-commit', 'failed', 'canonical-append-failed')]);
    first.nextCursor = 'export-page-two'; first.pageStatus = 'more';
    first.retainedStatus = 'loss'; first.health.status = 'loss'; first.health.gaps = ['routine-evicted'];
    first.retention.evictedRoutine = 5;
    const last = { ...first, records: [diagnosticOperation()], nextCursor: null, pageStatus: 'complete', partDigest: 'c'.repeat(64) };
    routes.set(`${diagnosticPath}/export`, () => diagnosticJson(first));
    routes.set(`${diagnosticPath}/export?cursor=export-page-two`, () => diagnosticJson(last));
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    fireEvent.click(panel.getByRole('button', { name: 'Export metadata' }));
    expect(await panel.findByText(/Export traversal exhausted: all retained metadata parts read \(2 parts\)/)).toBeVisible();
    expect(panel.getByText('Retained evidence loss remains in the download.')).toBeVisible();
    expect(clicked).toEqual(['activity-1-diagnostics.json']);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob);
    });
    expect(JSON.parse(content)).toMatchObject({ activityId: 'activity-1', binding: diagnosticBinding,
      highWater: first.highWater, snapshotDigest: first.snapshotDigest, traversal: 'complete', parts: [first, last] });
    expect(panel.getByText(/does not establish complete execution history/)).toBeVisible();
    expect(panel.queryByRole('button', { name: /next.*part/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('Task127: compact OAuth diagnosis distinguishes upstream400 from wrapper403 and links safe retained evidence', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'provider-failed', lastConfirmedId: 'e-1', failedId: 'e-2',
      nextCheck: 'inspect-failure', sdkService: { sdkCode: 'oauth', sdkStage: 'refresh', httpStatus: 400,
        oauthError: 'invalid_grant', exceptionCategory: 'error', requestAborted: false, wrapperStatus: 403 } };
    state.summary.diagnosis.executionStatus = 'failed';
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText('Execution in this snapshot: failed')).toBeVisible();
    expect(panel.getByText(/OAuth refresh failed: upstream HTTP 400 \(invalid_grant\).*platform returned HTTP 403/)).toBeVisible();
    expect(panel.getByText(/execution owner should log in to the provider in Pi, then sync.*R2/)).toBeVisible();
    expect(panel.getByText(/No later work is confirmed after the retained failed attempt/)).toBeVisible();
    expect(panel.getByRole('list', { name: 'Diagnostic timeline', hidden: true })).not.toBeVisible();
    expect(panel.getByText(/Current original-lease binding generation/)).not.toBeVisible();
    expect(panel.queryByText(/revoked|reused|expired refresh|SDK import legacy|identities are not inferred/i)).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'View failure evidence' }));
    expect(await panel.findByRole('region', { name: 'Record e-2' })).toBeVisible();
    expect(state.mutations).toEqual([]);
  });

  it('explains a protected tool read conflict without implying an inference request', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'tool-failed', lastConfirmedId: 'e-1',
      failedId: 'e-2', nextCheck: 'inspect-failure', transportStatus: 409,
      transportReason: 'operation-conflict', transportDisposition: 'operation-local' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText(/local operation conflict.*HTTP 409/i)).toBeVisible();
    expect(panel.getByText(/Inspect the original operation and request comparison before retrying/)).toBeVisible();
    expect(panel.queryByText(/inference request|vendor send|provider failed/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('does not attribute a later operation conflict to an earlier model attempt', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'admission-denied', lastConfirmedId: null,
      failedId: 'e-2', nextCheck: 'inspect-failure', transportStatus: 409,
      transportReason: 'operation-conflict', transportDisposition: 'operation-local',
      firstFailure: { id: 'e-1', generation: 3, boundary: 'model', code: 'admission-denied', correlation: {} } };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText(/local operation conflict.*HTTP 409/i)).toBeVisible();
    expect(panel.queryByText(/inference request|vendor send/i)).not.toBeInTheDocument();
  });

  it('Task127: a private inference conflict shows HTTP409 and safe recovery without claiming a vendor failure', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'admission-denied', lastConfirmedId: 'e-1',
      failedId: 'e-2', nextCheck: 'inspect-failure', transportStatus: 409,
      transportReason: 'operation-conflict', transportDisposition: 'operation-local',
      firstFailure: { id: 'e-2', generation: 3, boundary: 'model', code: 'admission-denied', correlation: {} } };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText(/platform refused an inference request with HTTP 409 \(operation-conflict\)/)).toBeVisible();
    expect(panel.getByText(/exact conflict condition is not retained/)).toBeVisible();
    expect(panel.getByText(/Inspect the original operation and request comparison before retrying/)).toBeVisible();
    expect(panel.queryByText(/model provider failed|OAuth refresh failed/)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('Task127: empty correlation and missing source versions stay omitted when technical details are opened', async () => {
    const { state } = ownedDiagnosticFixture();
    Object.assign(state.detail.record, { correlation: {} });
    state.detail.record.source.baseVersion = null;
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByRole('list', { name: 'Diagnostic timeline', hidden: true })).not.toBeVisible();
    fireEvent.click(panel.getByRole('button', { name: 'View failure evidence' }));
    const detail = within(await panel.findByRole('region', { name: 'Record e-2' }));
    fireEvent.click(detail.getByText('Record technical details', { selector: 'summary' }));
    expect(detail.queryByText(/Correlation|identities are not inferred|Base version: Unavailable/)).not.toBeInTheDocument();
    expect(detail.getByText('Source package: @flue/runtime')).toBeVisible();
  });

  it.each([{ oauthError: 'PRIVATE_VENDOR_ERROR' }, { httpStatus: 200 }, { rawBody: 'PRIVATE_AUTH_BODY' },
    { sdkCode: 'stream', sdkStage: 'refresh' }])('Task127: rejects unsafe or contradictory SDK classification %j', async invalid => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis.sdkService = { sdkCode: 'oauth', sdkStage: 'refresh', httpStatus: 400,
      oauthError: 'invalid_grant', exceptionCategory: 'error', requestAborted: false, wrapperStatus: 403 };
    Object.assign(state.summary.diagnosis.sdkService, invalid);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    fireEvent.click(await screen.findByRole('button', { name: diagnosticButtonName }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText(/PRIVATE_VENDOR_ERROR|PRIVATE_AUTH_BODY|OAuth refresh failed/)).not.toBeInTheDocument();
  });

  it('Task127: an earlier citation failure followed by later work is continued, not recovered or a new fatal cause', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'tool-failed', publicCode: 'citation-provenance',
      lastConfirmedId: 'e-2', failedId: 'e-1', continuedId: 'e-2', nextCheck: 'inspect-failure' };
    state.history.records = [diagnosticEvent(1, 'tool', 'failed', 'tool-failed'), diagnosticEvent(2, 'tool', 'completed')];
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText('Work continued after a failed attempt. Full recovery is not confirmed.')).toBeVisible();
    expect(panel.getByText('Earlier attempt: A citation did not match retained source evidence.')).toBeVisible();
    expect(panel.getByText(/Inspect the later evidence and final result before deciding/)).toBeVisible();
    expect(panel.queryByText(/run stopped|attempt recovered|OAuth|A tool failed\./)).not.toBeInTheDocument();
  });

  // REQ-OPERATOR-084 AC1/AC2/AC6: historical AC1/2/7; REQ-OPERATOR-057 AC3 unchanged.
  it('REQ-OPERATOR-057 AC3 / 084 AC1/2/7: presents the supplied later failure without promoting an older citation failure to the current cause', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.summary.diagnosis = { state: 'observed-failure', code: 'settlement-failed', executionStatus: 'failed',
      publicCode: 'citation-provenance', lastConfirmedId: 'e-2', failedId: 'e-3', nextCheck: 'inspect-failure' };
    const earlier = { ...diagnosticEvent(1, 'tool', 'recovered', 'tool-failed'),
      error: { ...diagnosticError(), publicCode: 'citation-provenance' } };
    const later = diagnosticEvent(3, 'settlement', 'failed', 'settlement-failed');
    routes.set(`${diagnosticPath}/records/e-3`, () => diagnosticJson({ ...diagnosticHeaders(),
      highWater: state.summary.highWater, record: later }));
    state.summary.highWater.events = 3;
    state.history = { ...diagnosticHistory([earlier, diagnosticEvent(2, 'tool', 'completed'), later]),
      highWater: state.summary.highWater };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText('The runtime did not finish with a confirmed final result.')).toBeVisible();
    expect(panel.getByText('Execution in this snapshot: failed')).toBeVisible();
    expect(panel.queryByText(/A citation did not match retained source evidence/)).not.toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'View failure evidence' })).toBeVisible();
    expect(panel.getByText(/Next: Check the failure record/)).toBeVisible();
    expect(panel.getByRole('list', { name: 'Diagnostic timeline', hidden: true })).not.toBeVisible();
    fireEvent.click(panel.getByText('Timeline technical details and retained records', { selector: 'summary' }));
    const timeline = within(panel.getByRole('list', { name: 'Diagnostic timeline' }));
    expect(timeline.getByText('This step recovered from an earlier problem.')).toBeVisible();
    expect(timeline.getByRole('button', { name: 'View record e-3' })).toBeVisible();
    fireEvent.click(panel.getByRole('button', { name: 'View failure evidence' }));
    const detail = within(await panel.findByRole('region', { name: 'Record e-3' }));
    expect(detail.getByText('Finishing the work')).toBeVisible();
    expect(state.mutations).toEqual([]);
  });

  // REQ-OPERATOR-084 AC1/AC5: historical AC1/6; REQ-OPERATOR-057 AC3 unchanged.
  it('REQ-OPERATOR-057 AC3 / 084 AC1/6: an old running snapshot is not a child failure or an OOM diagnosis', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.capturedAt = 1;
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'unclassified', executionStatus: 'running',
      lastConfirmedId: 'e-1', failedId: null, nextCheck: 'inspect-platform-events' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByText('Execution in this snapshot: running')).toBeVisible();
    expect(panel.getByText('Evidence is incomplete; the run outcome is unconfirmed.')).toBeVisible();
    expect(panel.getByText('Next: Ask an authorized operator to match the service, revision and request or trace in platform events.')).toBeVisible();
    expect(panel.queryByText(/out of memory|OOM|child failed|Current state:/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeVisible();
    expect(screen.getAllByText(/Execution: failed · Cleanup: stopped/)[0]).toBeVisible();
    expect(state.mutations).toEqual([]);
  });

  // REQ-OPERATOR-084 AC3; REQ-OPERATOR-108 AC1/AC2: historical REQ-OPERATOR-084 AC3/5.
  it('REQ-OPERATOR-084 AC3/5: routine records use available boundary and outcome labels while bulk metadata stays collapsed', async () => {
    const { state } = ownedDiagnosticFixture();
    state.history.records = [diagnosticEvent(1, 'scheduling', 'accepted'), diagnosticEvent(2, 'delivery', 'completed')];
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    expect(panel.getByRole('list', { name: 'Diagnostic timeline', hidden: true })).not.toBeVisible();
    expect(panel.getByText('Original input digest')).not.toBeVisible();
    fireEvent.click(panel.getByText('Timeline technical details and retained records', { selector: 'summary' }));
    const timeline = within(panel.getByRole('list', { name: 'Diagnostic timeline' }));
    expect(timeline.getByText('Scheduling').parentElement).toHaveTextContent('Scheduling · accepted');
    expect(timeline.getByText('Work delivery').parentElement).toHaveTextContent('Work delivery · completed');
    expect(timeline.queryByText(/Runtime step|A runtime step was recorded/)).not.toBeInTheDocument();
    const row = within(timeline.getByRole('button', { name: 'View record e-1' }).closest('li')!);
    expect(row.getByText('SDK attempt digest')).not.toBeVisible();
    fireEvent.click(row.getByText('Record technical details', { selector: 'summary' }));
    expect(row.getByText('SDK attempt digest')).toBeVisible();
    expect(panel.getByRole('button', { name: 'Export metadata' })).toBeVisible();
    expect(state.mutations).toEqual([]);
  });

  it('Task116: one action retrieves sixteen parts and all 508 retained records in one ordered download', async () => {
    const { routes } = ownedDiagnosticFixture();
    const parts = Array.from({ length: 16 }, (_, index) => {
      const part = diagnosticExport(Array.from({ length: index === 15 ? 28 : 32 }, (_, offset) =>
        diagnosticEvent(index * 32 + offset + 1, 'tool', 'completed')));
      part.highWater = { events: 508, operations: 0 };
      part.retention.lastSequence = 508;
      part.partDigest = (index + 1).toString(16).padStart(64, '0');
      part.nextCursor = index === 15 ? null : `page-${index + 1}`;
      part.pageStatus = index === 15 ? 'complete' : 'more';
      routes.set(`${diagnosticPath}/export${index ? `?cursor=page-${index}` : ''}`, () => diagnosticJson(part));
      return part;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics(false);
    fireEvent.click(panel.getByRole('button', { name: 'Export metadata' }));
    expect(await panel.findByText(/all retained metadata parts read \(16 parts\)/)).toBeVisible();
    expect(click).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const content = await new Promise<string>(resolve => {
      const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob);
    });
    const saved = JSON.parse(content);
    expect(saved.parts).toEqual(parts);
    expect(saved.parts.flatMap((part: { records: unknown[] }) => part.records)).toHaveLength(508);
    expect(saved).toMatchObject({ binding: diagnosticBinding, highWater: { events: 508, operations: 0 },
      snapshotDigest: parts[0].snapshotDigest, traversal: 'complete' });
  });

  it.each(['cursor-cycle', 'binding-drift', 'high-water-drift', 'digest-drift', 'later503', 'duplicate-record', 'raw-field']) (
    'Task116: %s aborts traversal visibly without any partial download', async fault => {
      const { state, routes } = ownedDiagnosticFixture();
      state.export = diagnosticExport([diagnosticEvent(1, 'tool', 'completed')]);
      state.export.nextCursor = 'next-part'; state.export.pageStatus = 'more';
      const next = diagnosticExport([diagnosticEvent(2, 'tool', 'completed')]);
      if (fault === 'cursor-cycle') { next.nextCursor = 'next-part'; next.pageStatus = 'more'; }
      if (fault === 'binding-drift') next.binding = { ...next.binding, generation: 4 };
      if (fault === 'high-water-drift') next.highWater = { ...next.highWater, events: 3 };
      if (fault === 'digest-drift') next.snapshotDigest = 'c'.repeat(64);
      if (fault === 'duplicate-record') next.records = state.export.records;
      if (fault === 'raw-field') Object.assign(next, { rawBody: 'PRIVATE_AUTH_BODY' });
      routes.set(`${diagnosticPath}/export?cursor=next-part`, () => fault === 'later503'
        ? diagnosticJson({ error: 'PRIVATE_AUTH_BODY' }, 503) : diagnosticJson(next));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      render(() => <OperatorManagement />);
      await selectDiagnosticActivity();
      const panel = await openDiagnostics(false);
      fireEvent.click(panel.getByRole('button', { name: 'Export metadata' }));
      expect(await panel.findByRole('alert')).toBeVisible();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(panel.queryByRole('link', { name: /Save metadata/ })).not.toBeInTheDocument();
      expect(panel.queryByText(/traversal exhausted|PRIVATE_AUTH_BODY/)).not.toBeInTheDocument();
      expect(state.mutations).toEqual([]);
    });

  it('Task116: leaving diagnostics aborts an in-flight traversal and ignores its late response', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    const pending = deferredDiagnosticResponse();
    let signal: AbortSignal | null | undefined;
    routes.set(`${diagnosticPath}/export`, (_url, init) => { signal = init?.signal; return pending.promise; });
    const view = render(() => <OperatorActivityDiagnostics activityId="activity-1" openOnMount />);
    await fireEvent.click(await screen.findByRole('button', { name: 'Technical details' }));
    const exportButton = await screen.findByRole('button', { name: 'Export metadata' });
    await waitFor(() => expect(exportButton).not.toBeDisabled());
    fireEvent.click(exportButton);
    await waitFor(() => expect(signal).toBeDefined());
    view.unmount();
    expect(signal).toHaveProperty('aborted', true);
    pending.resolve(diagnosticJson(state.export));
    await Promise.resolve();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('keeps a recovered failure distinct from the successful successor and does not present it as the terminal cause', async () => {
    const { state } = ownedDiagnosticFixture();
    state.activities[0].executionStatus = 'completed';
    state.summary.diagnosis = { state: 'recovered-failure', code: 'provider-failed', lastConfirmedId: 'e-2',
      failedId: 'e-1', nextCheck: 'none' };
    const recovered = diagnosticEvent(1, 'model', 'recovered', 'provider-failed');
    const successor = diagnosticEvent(2, 'settlement', 'completed');
    successor.correlation.sdkAttemptDigest = 'a'.repeat(64);
    state.history.records = [recovered, successor, diagnosticOperation()];
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/failed attempt recovered/i)).toBeInTheDocument();
    expect(await panel.findByRole('list', { name: /timeline/i })).toHaveTextContent(/settlement.*completed|completed.*settlement/i);
    expect(panel.queryByText(/terminal cause.*provider|activity failed.*provider/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('treats a legacy failed Activity as uncaptured evidence rather than proof that no failure occurred', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.capture = 'legacy'; state.summary.health.status = 'unavailable'; state.summary.health.sdkImport = 'legacy';
    state.summary.sdkBinding = { status: 'unavailable' };
    state.summary.highWater = { events: null, operations: null };
    state.summary.retention = { ...state.summary.retention, firstSequence: null, lastSequence: null,
      evictedRoutine: null, droppedFailure: null, droppedTerminal: null, oversized: null, rejected: null };
    state.summary.health.gaps = ['legacy-uncaptured'];
    state.summary.provenance = { hostRevision: null, sdkBaseRuntime: null, sdkBaseAgents: null, patchSetDigest: null };
    state.summary.capabilities = diagnosticFamilies.map(boundary => ({ boundary, availability: 'legacy', persistence: 'unavailable' }));
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'unclassified', lastConfirmedId: null,
      failedId: null, nextCheck: 'inspect-original-binding' };
    state.history = { ...diagnosticHistory([]), highWater: state.summary.highWater, retention: state.summary.retention,
      health: state.summary.health, pageStatus: 'unavailable', retainedStatus: 'unavailable' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText('This older run did not capture diagnostic evidence.')).toBeVisible();
    expect(panel.getByText(/(?:inspect|check).*original.*binding/i)).toBeInTheDocument();
    expect(panel.queryByText(/no failure (?:occurred|observed)|no evidence loss/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('shows logging OFF with the essential original-generation fence reason but no invented timeline or error capture', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.capture = 'disabled'; state.summary.health.sdkImport = 'unavailable';
    state.summary.highWater = { events: 0, operations: 1 };
    state.summary.retention = { ...state.summary.retention, firstSequence: null, lastSequence: null };
    state.summary.health.gaps = ['logging-disabled'];
    state.summary.fence = { generation: 3, timestamp: 1791936000010, boundary: 'fence', code: 'deadline-expired', uncertain: true };
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'deadline-expired', lastConfirmedId: null,
      failedId: null, nextCheck: 'inspect-original-binding' };
    state.summary.capabilities = diagnosticFamilies.map(boundary => ({ boundary, availability: 'unavailable', persistence: 'unavailable' }));
    state.history = { ...diagnosticHistory([diagnosticOperation()]), highWater: state.summary.highWater,
      retention: state.summary.retention, health: state.summary.health, retainedStatus: 'unavailable' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText('Logging was off. Optional errors and timeline records were not captured.')).toBeVisible();
    expect(panel.getByText(/deadline.*expir/i)).toBeInTheDocument();
    fireEvent.click(panel.getByText('Summary technical details', { selector: 'summary' }));
    expect(panel.getByText(/(?:original|binding).*generation.*3|generation.*3.*(?:original|binding)/i)).toBeVisible();
    expect(panel.queryByText(/TypeError|canonical.*append.*failed/i)).not.toBeInTheDocument();
    expect(panel.queryByText(/no failure observed/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('exposes retained loss counters and unknown quantities instead of claiming a complete history or zero loss', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.health.status = 'loss';
    state.summary.health.gaps = ['routine-evicted', 'failure-overflow', 'terminal-overflow', 'oversized-record', 'invalid-record'];
    state.summary.retention = { ...state.summary.retention, evictedRoutine: 12, droppedFailure: 2,
      droppedTerminal: null, oversized: 1, rejected: 3 };
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'recorder-unavailable',
      lastConfirmedId: 'e-1', failedId: null, nextCheck: 'inspect-retention-gap' };
    state.history.health = state.summary.health; state.history.retention = state.summary.retention;
    state.history.retainedStatus = 'loss';
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/(?:retention|evidence).*loss|loss.*(?:retention|evidence)/i)).toBeInTheDocument();
    expect(panel.getByText('Some diagnostic metadata is missing. The retained records may not explain everything that happened. Protected runtime logs are stored separately; gaps here do not prove those logs were lost.')).not.toBeVisible();
    fireEvent.click(panel.getByText('Evidence availability technical details', { selector: 'summary' }));
    expect(panel.getByText(/(?:evicted|routine).*12|12.*(?:evicted|routine)/i)).toBeVisible();
    expect(panel.getByText(/(?:failure|capsule).*2.*(?:drop|lost)|(?:drop|lost).*2.*failure/i)).toBeInTheDocument();
    expect(panel.getByText(/terminal.*(?:unknown|unavailable)|(?:unknown|unavailable).*terminal/i)).toBeInTheDocument();
    expect(panel.getByText(/oversized.*1|1.*oversized/i)).toBeInTheDocument();
    expect(panel.getByText(/rejected.*3|3.*rejected/i)).toBeInTheDocument();
    expect(panel.getByText(/(?:inspect|check|view).*retention.*gap/i)).toBeInTheDocument();
    expect(panel.queryByText(/terminal.*(?:dropped|lost).*0|no evidence loss|complete execution history/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('discloses unavailable recorder counters and provenance rather than presenting absence as zero or success', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.capture = 'unavailable'; state.summary.health = { status: 'unavailable', sdkImport: 'unavailable', gaps: ['recorder-unavailable'] };
    state.summary.highWater = { events: null, operations: null }; state.summary.sdkBinding = { status: 'unavailable' };
    state.summary.retention = { ...state.summary.retention, firstSequence: null, lastSequence: null,
      evictedRoutine: null, droppedFailure: null, droppedTerminal: null, oversized: null, rejected: null };
    state.summary.provenance = { hostRevision: null, sdkBaseRuntime: null, sdkBaseAgents: null, patchSetDigest: null };
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'recorder-unavailable', lastConfirmedId: null,
      failedId: null, nextCheck: 'inspect-retention-gap' };
    state.history = { ...diagnosticHistory([]), highWater: state.summary.highWater, health: state.summary.health, retention: state.summary.retention,
      pageStatus: 'unavailable', retainedStatus: 'unavailable' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/recorder.*unavailable|unavailable.*recorder/i)).toBeInTheDocument();
    expect(panel.getByText(/(?:loss|retention).*(?:unknown|unavailable)|(?:unknown|unavailable).*(?:loss|retention)/i)).toBeInTheDocument();
    expect(panel.getByText(/provenance.*(?:unknown|unavailable)|(?:unknown|unavailable).*provenance/i)).toBeInTheDocument();
    expect(panel.queryByText(/no evidence loss|no failure observed|evicted.*0/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('presents SDK import pending after retirement honestly and never advertises a locally captured cause as host-persisted', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.health = { status: 'loss', sdkImport: 'pending', gaps: ['sdk-import-incomplete'] };
    state.summary.highWater.events = 1; state.summary.retention.lastSequence = 1;
    state.summary.capabilities = diagnosticFamilies.map(boundary => ({ boundary, availability: 'supported',
      persistence: ['canonical-commit', 'settlement', 'release'].includes(boundary) ? 'pending' : 'host-persisted' }));
    state.summary.fence = { generation: 3, timestamp: 1791936000010, boundary: 'fence', code: 'deadline-expired', uncertain: true };
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'deadline-expired', lastConfirmedId: 'e-1',
      failedId: null, nextCheck: 'inspect-sdk-import' };
    state.history = { ...diagnosticHistory([diagnosticEvent(1, 'inference-response', 'completed'), diagnosticOperation()]),
      highWater: state.summary.highWater, retention: state.summary.retention, health: state.summary.health, retainedStatus: 'loss' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText('Some runtime records have not been imported into this metadata view. This does not establish whether their original runtime logs are available.')).not.toBeVisible();
    fireEvent.click(panel.getByText('Summary technical details', { selector: 'summary' }));
    expect(panel.getByText('SDK evidence: pending')).toBeVisible();
    expect(panel.getByText(/Some runtime records have not been imported/)).toBeVisible();
    expect(panel.getByText(/(?:local|child).*captur.*(?:not|does not|unavailable).*host.persisted.*cause|host.persist.*(?:not|unconfirmed|unavailable).*cause/i)).toBeInTheDocument();
    expect(panel.getByText(/last confirmed.*e-1/i)).toBeInTheDocument();
    expect(panel.getByText('Next: Inspect the execution fence and reconcile uncertain effects before considering another run. Do not replay uncertain work.')).toBeVisible();
    expect(panel.queryByText(/canonical.*append.*failed|TypeError/i)).not.toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /retry|renew|continue|replay|collect/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('requires correlated platform evidence for platform-only termination instead of inventing a JavaScript cause', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.health = { status: 'loss', sdkImport: 'unavailable', gaps: ['platform-evidence-required'] };
    state.summary.highWater.events = 1; state.summary.retention.lastSequence = 1;
    state.summary.capabilities.find(item => item.boundary === 'platform')!.availability = 'platform-required';
    state.summary.capabilities.find(item => item.boundary === 'platform')!.persistence = 'unavailable';
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'platform-evidence-required', lastConfirmedId: 'e-1',
      failedId: null, nextCheck: 'inspect-platform-events' };
    state.history = { ...diagnosticHistory([diagnosticEvent(1, 'inference-response', 'completed'), diagnosticOperation()]),
      highWater: state.summary.highWater, retention: state.summary.retention, health: state.summary.health, retainedStatus: 'loss' };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/platform.*evidence.*(?:required|missing)|(?:required|missing).*platform.*evidence/i)).toBeInTheDocument();
    expect(panel.getByText('Next: Ask an authorized operator to match the service, revision and request or trace in platform events.')).toBeVisible();
    expect(panel.queryByText(/SyntaxError|TypeError|canonical.*append.*failed/i)).not.toBeInTheDocument();
    expect(panel.queryByText(/v24.*(?:cause|identified|resolved)/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('describes an unfulfilled SDK handoff and offers only a safe next evidence check', async () => {
    const { state } = ownedDiagnosticFixture();
    state.activities[0].executionStatus = 'unknown';
    state.summary.highWater.events = 1; state.summary.retention.lastSequence = 1;
    state.summary.diagnosis = { state: 'evidence-incomplete', code: 'none', lastConfirmedId: 'e-1',
      failedId: null, nextCheck: 'inspect-pending-handoff' };
    state.history = { ...diagnosticHistory([diagnosticEvent(1, 'inference-response', 'completed'), diagnosticOperation()]),
      highWater: state.summary.highWater, retention: state.summary.retention };
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText(/(?:unfulfilled|unconfirmed|pending|missing).*handoff|handoff.*(?:unfulfilled|unconfirmed|pending|missing)/i)).toBeInTheDocument();
    expect(panel.getByText(/last confirmed.*e-1/i)).toBeInTheDocument();
    expect(panel.getByText(/(?:inspect|check|view).*pending.*handoff/i)).toBeInTheDocument();
    expect(panel.queryByText(/SDK.*(?:receipt confirmed|settlement completed)|cause.*canonical.*append/i)).not.toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /renew|continue|collect|retry|replay/i })).not.toBeInTheDocument();
    expect(screen.getAllByText(/Execution: unknown/)[0]).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('scopes no-failure-observed to retained evidence when execution is unknown and a canonical commit is not settlement', async () => {
    const { state } = ownedDiagnosticFixture();
    state.activities[0].executionStatus = 'unknown';
    state.summary.diagnosis = { state: 'no-failure-observed', code: 'none', lastConfirmedId: 'e-2',
      failedId: null, nextCheck: 'none' };
    const committed = diagnosticEvent(2, 'canonical-commit', 'committed');
    Object.assign(committed.correlation, { sdkBatchSequence: 11, sdkRecordIndex: 4 });
    state.history.records = [diagnosticEvent(1, 'inference-response', 'completed'), committed, diagnosticOperation()];
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByText('No failure is retained; this does not confirm success.')).toBeVisible();
    const timeline = await panel.findByRole('list', { name: /timeline/i });
    const commit = within(timeline).getAllByRole('listitem')[1];
    expect(commit).toHaveTextContent(/batch.*11/i);
    expect(commit).toHaveTextContent(/record.*(?:index.*)?4/i);
    expect(panel.queryByText(/^(?:SDK settlement completed|execution succeeded|no failure occurred)$/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Execution: unknown/)[0]).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('announces record-detail loading without replacing the retained timeline or Activity result', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    const pending = deferredDiagnosticResponse();
    routes.set(`${diagnosticPath}/records/e-2`, () => pending.promise);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    const event = within(await panel.findByRole('list', { name: 'Diagnostic timeline' })).getAllByRole('listitem')[1];
    const button = within(event).getByRole('button', { name: 'View record e-2' });
    fireEvent.click(button);
    expect(await within(event).findByRole('status')).toHaveTextContent(/loading.*(?:record|detail)/i);
    expect(button).toBeDisabled();
    expect(panel.getByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    pending.resolve(diagnosticJson(state.detail));
    const detail = within(await panel.findByRole('region', { name: /record.*e-2|e-2.*record/i }));
    fireEvent.click(detail.getByText('Record technical details', { selector: 'summary' }));
    expect(await detail.findByText(/TypeError/)).toBeVisible();
    expect(panel.queryByText(/loading.*(?:record|detail)/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it.each(['foreign-activity', 'unknown-private-field', 'unsupported-version']) (
    'rejects %s diagnostic metadata without exposing it or replacing the original Activity result', async fault => {
      const { state, routes } = ownedDiagnosticFixture();
      const invalid = diagnosticSummary();
      if (fault === 'foreign-activity') invalid.activityId = 'foreign-activity';
      if (fault === 'unknown-private-field') Object.assign(invalid, { privateBody: 'PRIVATE_DIAGNOSTIC_BODY' });
      if (fault === 'unsupported-version') invalid.version = 1;
      routes.set(diagnosticPath, () => diagnosticJson(invalid));
      render(() => <OperatorManagement />);
      await selectDiagnosticActivity();
      fireEvent.click(await screen.findByRole('button', { name: diagnosticButtonName }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/diagnostic.*(?:invalid|unavailable|could not|cannot)|(?:invalid|unavailable).*diagnostic/i);
      expect(screen.queryByText(/PRIVATE_DIAGNOSTIC_BODY|foreign-activity/)).not.toBeInTheDocument();
      expect(screen.queryByRole('list', { name: /timeline/i })).not.toBeInTheDocument();
      expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
      expect(state.mutations).toEqual([]);
    });

  it('labels an unverified source explicitly and does not fabricate a public source link', async () => {
    const { state } = ownedDiagnosticFixture();
    state.summary.health.gaps = ['source-unverified'];
    state.detail.health = state.summary.health;
    state.detail.record.source.status = 'unavailable'; state.detail.record.source.frames = [];
    state.detail.record.origin = 'catching';
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    fireEvent.click(await panel.findByRole('button', { name: /(?:view|inspect|open).*e-2|e-2.*(?:detail|record)/i }));
    const detail = within(await panel.findByRole('region', { name: /record.*e-2|e-2.*record/i }));
    expect(await detail.findByText(/source.*(?:unverified|unavailable)|(?:unverified|unavailable).*source/i)).toBeInTheDocument();
    expect(detail.getByText(/catching/i)).toBeInTheDocument();
    expect(detail.queryAllByRole('link').filter(link => link.getAttribute('href')?.includes('github.com/'))).toEqual([]);
    expect(state.mutations).toEqual([]);
  });

  it.each([403, 404, 503])('keeps Activity detail and original result usable when diagnostics GET returns %s', async status => {
    const { state, routes } = ownedDiagnosticFixture();
    routes.set(diagnosticPath, () => diagnosticJson({ error: status === 503 ? 'Diagnostics unavailable.' : 'Not found.' }, status));
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    fireEvent.click(await screen.findByRole('button', { name: diagnosticButtonName }));
    expect(await screen.findByRole('alert')).toHaveTextContent(status === 503
      ? /diagnostic.*unavailable|unavailable.*diagnostic/i : /access|permission|not available|not found/i);
    expect(screen.getByRole('heading', { name: 'Activity detail' })).toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh activities' })).not.toBeDisabled();
    expect(screen.queryByText(/no failure observed/i)).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('discards the diagnostic snapshot after a changed-binding history response while preserving the selected Activity result', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.history.nextCursor = 'stale-history'; state.history.pageStatus = 'more';
    routes.set(`${diagnosticPath}/history?cursor=stale-history`, () => diagnosticJson({ error: 'Activity binding changed.' }, 409));
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    expect(await panel.findByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    fireEvent.click(await panel.findByRole('button', { name: /(?:load|view|show).*(?:more|next)|next.*(?:page|records)/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/binding.*chang|chang.*binding|snapshot.*(?:discard|stale)/i);
    expect(panel.queryByRole('list', { name: /timeline/i })).not.toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /(?:export|download).*metadata|^export diagnostics$/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('invalidates a resumed export on retention-epoch expiry without claiming that an earlier part is a whole export', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.export.records = [diagnosticEvent(1, 'inference-response', 'completed')];
    state.export.nextCursor = 'expired-export'; state.export.pageStatus = 'more';
    routes.set(`${diagnosticPath}/export?cursor=expired-export`, () => diagnosticJson({ error: 'Retention epoch expired.' }, 409));
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    const panel = await openDiagnostics();
    const exportButton = await panel.findByRole('button', { name: /^(?:export|download)(?: diagnostics)?(?: metadata)?(?: part)?$/i });
    await waitFor(() => expect(exportButton).not.toBeDisabled());
    fireEvent.click(exportButton);
    expect(await screen.findByRole('alert')).toHaveTextContent(/retention.*(?:changed|expired)|snapshot.*(?:expired|invalid|discard)/i);
    expect(panel.queryByText(/export complete|all retained.*exported/i)).not.toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /(?:export|download).*next.*part|next.*export.*part/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Original result for activity-1/)).toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('does not poll or automatically refresh diagnostic evidence after a manual snapshot', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    // Install the clock before opening, so any diagnostic poll registered at opening is observable.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const panel = await openDiagnostics();
    expect(await panel.findByText('The response could not be saved to the execution journal; a durable save was not confirmed.')).toBeVisible();
    await panel.findByRole('list', { name: /timeline/i });
    // A later server snapshot has a different user-visible diagnosis. No explicit refresh is made.
    const later = diagnosticSummary();
    later.diagnosis = { state: 'evidence-incomplete', code: 'platform-evidence-required', lastConfirmedId: null,
      failedId: null, nextCheck: 'inspect-platform-events' };
    later.health.gaps = ['platform-evidence-required'];
    routes.set(diagnosticPath, () => diagnosticJson(later));
    routes.set(`${diagnosticPath}/history`, () => diagnosticJson({ ...diagnosticHistory([]), retainedStatus: 'unavailable' }));
    await vi.advanceTimersByTimeAsync(120000);
    expect(panel.getByRole('list', { name: /timeline/i })).toHaveTextContent(/canonical/i);
    expect(panel.queryByText(/platform.*evidence.*(?:required|missing)/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });

  it('does not attach a late diagnostics response from the previously selected Activity to the current detail', async () => {
    const { state, routes } = ownedDiagnosticFixture();
    state.activities.push({ ...state.activities[0], activityId: 'activity-2' });
    const pending = deferredDiagnosticResponse();
    routes.set(diagnosticPath, () => pending.promise);
    render(() => <OperatorManagement />);
    await selectDiagnosticActivity();
    fireEvent.click(await screen.findByRole('button', { name: diagnosticButtonName }));
    expect(await screen.findByRole('status')).toHaveTextContent(/loading.*diagnostic/i);
    await selectDiagnosticActivity('activity-2');
    pending.resolve(diagnosticJson(state.summary));
    // Let the released fetch/body promises settle before checking that stale evidence stayed discarded.
    await new Promise<void>(done => setTimeout(done, 0));
    await waitFor(() => expect(screen.getByText(/Original result for activity-2/)).toBeInTheDocument());
    expect(screen.queryByText(/canonical.*append.*failed|(?:failed|failure).*canonical/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^(?:Activity )?Diagnostics$/i })).not.toBeInTheDocument();
    expect(state.mutations).toEqual([]);
  });
});
