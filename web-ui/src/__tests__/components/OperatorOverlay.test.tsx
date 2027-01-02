import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrivateOperator } from '../../api/operator-creation';
import { listOperatorInstallations, type InstalledOperator } from '../../api/operator-management';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import dropdownStyles from '../../styles/operator-dropdown.css?raw';

vi.mock('../../stores/session', () => {
  const active = { id: 'ownersession1', agentType: 'pi', name: 'Release notes', generation: 1,
    workspace: 'terminal', terminalMode: 'classic', piSurface: 'chat', status: 'running' };
  return { sessionStore: { preferences: {}, getActiveSession: () => active, statusUnavailable: false, sessions: [active] } };
});
vi.mock('../../api/operator-creation', async original => ({
  ...await original<typeof import('../../api/operator-creation')>(), createPrivateOperator: vi.fn(),
}));
vi.mock('../../api/operator-activities', () => ({
  listOperatorActivities: async () => ({ items: [], nextCursor: null, workingCount: 0, unreadCount: 0, latestSequence: 0 }),
  getOperatorActivity: async () => { throw new Error('No activity selected'); },
}));
vi.mock('../../api/operator-management', () => ({
  listOperatorInstallations: vi.fn(), getManagedOperator: vi.fn(),
  getPersonalSettings: async () => ({ revision: 1, configuration: { delivery: { project: 'acme/web', automatic: false, interval: 300 } } }),
}));

const copy: InstalledOperator = {
  id: 'copy-1', operatorId: 'brief', name: 'Release brief', installationName: 'Weekly brief', version: 'v1',
  origin: 'catalog', profile: 'dispatcher', enabled: false, approved: true, canInvoke: true, canManage: false,
  revision: 1, canActivateAutomaticRuns: false, automaticRuns: false, repetitionIntervalSeconds: 300,
  guidedMode: null, repository: null, application: {
    controlVersion: 1, schedule: { enabledPath: '/delivery/automatic', intervalSecondsPath: '/delivery/interval' },
    configurationSchema: { type: 'object', properties: { delivery: { title: 'Delivery', type: 'object', properties: {
      project: { title: 'Project', type: 'string', description: 'Repository to summarize.' },
      automatic: { title: 'Automatic runs', type: 'boolean', description: 'Repeat the brief at the selected interval.' },
      interval: { title: 'Repeat interval', type: 'integer', format: 'duration-seconds' },
    } } } },
  },
};
const inventory = vi.mocked(listOperatorInstallations);
beforeEach(() => {
  inventory.mockResolvedValue({ items: [copy], cursor: null, canImportLocal: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

const button = (name: string) => screen.getByRole('button', { name });
// The unlabelled shade is intentionally outside the accessibility tree. Its actual
// stacking over a live iframe requires the Chromium hit test, not a jsdom click.
const shade = () => document.querySelector<HTMLElement>('.operator-activity-backdrop')!;
// jsdom implements the open attribute but not the native dialog methods or top layer.
function enableDialog() {
  const dialog = screen.getByRole('dialog').querySelector('dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
}
async function openInstalled() {
  render(() => <OperatorActivityButton enabled />);
  await fireEvent.click(button('Operator activity'));
  await fireEvent.click(screen.getByRole('tab', { name: 'My Operators' }));
  return within(screen.getByRole('tabpanel', { name: 'My Operators' }));
}

describe('REQ-OPERATOR-086 AC1/7: outside activation and responsive focus', () => {
  it('keeps the shade pointer-targetable over the workspace and returns focus after an outside mouse click', async () => {
    // Apply the actual stylesheet to the DOM: fireEvent alone would click straight through pointer-events: none.
    const style = document.createElement('style');
    style.textContent = dropdownStyles;
    document.head.append(style);
    try {
      const installed = await openInstalled();
      const search = installed.getByRole('searchbox');
      search.focus();
      await fireEvent.mouseDown(search);
      await fireEvent.click(search);
      expect(search).toHaveFocus();
      const outside = shade();
      expect(getComputedStyle(outside).pointerEvents).toBe('auto');
      await fireEvent.mouseDown(outside);
      await fireEvent.mouseUp(outside);
      await fireEvent.click(outside);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(button('Operator activity')).toHaveFocus();
    } finally { style.remove(); }
  });

  it('dismisses only the topmost help and protects unsaved settings on outside click and rotation', async () => {
    const installed = await openInstalled();
    const help = await installed.findByRole('button', { name: 'About Dispatcher' });
    await fireEvent.click(help);
    expect(installed.getByRole('note')).toBeVisible();
    await fireEvent.mouseDown(shade());
    await fireEvent.click(shade());
    expect(installed.queryByRole('note')).toBeNull();
    expect(help).toHaveFocus();
    await fireEvent.click(installed.getByRole('button', { name: 'Configure' }));
    const field = await installed.findByRole('textbox', { name: 'Project' });
    field.focus();
    await fireEvent.input(field, { target: { value: 'acme/updated' } });
    vi.stubGlobal('innerWidth', 500);
    await fireEvent.resize(window);
    expect(field).toHaveFocus();
    enableDialog();
    await fireEvent.click(shade());
    const confirm = await screen.findByRole('alertdialog', { name: 'Discard your changes?' });
    expect(confirm).toHaveAccessibleDescription(/last saved settings/i);
    expect(button('Keep editing')).toHaveFocus();
    await fireEvent.click(button('Keep editing'));
    expect(field).toHaveValue('acme/updated');
    expect(field).toHaveFocus();
    await fireEvent.click(shade());
    await fireEvent.click(await screen.findByRole('button', { name: 'Discard edits' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('Operator activity')).toHaveFocus();
  });

  it('focuses the named copy settings and lets the owner keep or discard only that editor', async () => {
    const installed = await openInstalled();
    const row = within(await installed.findByRole('article', { name: 'Weekly brief' }));
    const configure = row.getByRole('button', { name: 'Configure' });
    enableDialog();
    await fireEvent.click(configure);
    const heading = await row.findByRole('heading', { name: 'Configure Weekly brief' });
    expect(heading).toHaveFocus();
    const field = await row.findByRole('textbox', { name: 'Project' });
    await fireEvent.input(field, { target: { value: 'acme/draft' } });
    await fireEvent.click(configure);
    await fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(field).toHaveValue('acme/draft');
    await fireEvent.click(row.getByRole('button', { name: 'Cancel configuration' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Discard edits' }));
    expect(configure).toHaveFocus();
    expect(configure).toHaveAttribute('aria-expanded', 'false');
    expect(row.queryByRole('textbox', { name: 'Project' })).toBeNull();
    await fireEvent.click(configure);
    expect(await row.findByRole('textbox', { name: 'Project' })).toHaveValue('acme/web');
    await fireEvent.click(row.getByRole('button', { name: 'Cancel configuration' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(configure).toHaveFocus();
  });

  it('dismisses on a phone backdrop tap without a compatibility mousedown and returns to Profile after its menu closes', async () => {
    vi.stubGlobal('innerWidth', 390);
    const [menu, setMenu] = createSignal(true);
    let mount!: HTMLDivElement;
    render(() => <>
      <button type="button">Profile</button>
      <div ref={mount} />
      <OperatorActivityButton enabled inProfile compact profileMount={() => menu() ? mount : undefined}
        onOpenFromProfile={() => setMenu(false)} returnFocus={() => button('Profile').focus()} />
    </>);
    await fireEvent.click(await screen.findByRole('button', { name: 'Operator activity' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Operator activity' })).toBeNull();
    const outside = shade();
    await fireEvent.pointerDown(outside, { pointerType: 'touch' });
    await fireEvent.pointerUp(outside, { pointerType: 'touch' });
    await fireEvent.click(outside);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('Profile')).toHaveFocus();
  });

  it('REQ-OPERATOR-040 AC7 / 238: preserves a pending Create draft across breakpoints and keyboard resizes after failure', async () => {
    vi.stubGlobal('innerWidth', 1024);
    let fail!: () => void;
    vi.mocked(createPrivateOperator).mockImplementationOnce(() => new Promise((_, reject) => {
      fail = () => reject(new Error('Delivery uncertain'));
    }));
    const installed = await openInstalled();
    await fireEvent.click(await installed.findByRole('button', { name: 'Create with Codeflare' }));
    const prompt = installed.getByRole('textbox', { name: 'Describe your Operator' });
    await waitFor(() => expect(prompt).toHaveFocus());
    const draft = ['Summarize release notes.', 'Repository: acme/web, acme/mobile, acme/backend',
      'HTTPS hosts: releases.example.test, notes.example.test', 'Include breaking changes.', 'Group by project.'].join('\n');
    await fireEvent.input(prompt, { target: { value: draft } });
    expect(installed.getByText(/GitHub read: acme\/web/)).toHaveTextContent(/HTTPS: releases.example.test, notes.example.test/);
    expect(prompt).toHaveFocus();
    await fireEvent.click(button('Send to Codeflare'));
    expect(prompt).toBeDisabled();
    vi.stubGlobal('innerWidth', 390);
    await fireEvent.resize(window);
    await fireEvent.mouseDown(shade());
    await fireEvent.click(shade());
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(button('Close operators')).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'Catalog' })).toBeDisabled();
    expect(prompt).toHaveValue(draft);
    fail();
    expect(await installed.findByRole('alert')).toHaveTextContent(/not confirmed/i);
    expect(button('Send to Codeflare')).toBeDisabled();
    prompt.focus();
    vi.stubGlobal('innerHeight', 420);
    await fireEvent.resize(window);
    expect(prompt).toHaveFocus();
    expect(prompt).toHaveValue(draft);
    vi.stubGlobal('innerWidth', 1024);
    await fireEvent.resize(window);
    expect(prompt).toHaveFocus();
    expect(prompt).toHaveValue(draft);
    enableDialog();
    await fireEvent.click(shade());
    const discard = await screen.findByRole('alertdialog');
    expect(discard).toHaveAccessibleDescription(/draft/i);
    await fireEvent.keyDown(discard, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(prompt).toHaveValue(draft);
    expect(prompt).toHaveFocus();
    await fireEvent.keyDown(document, { key: 'Escape' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Discard edits' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('Operator activity')).toHaveFocus();
  });
});

describe('REQ-OPERATOR-033 AC3/4 / 086 AC7: My Operators feedback', () => {
  it('announces loading, failure and an empty retry result without treating an offline page as empty', async () => {
    let fail!: () => void;
    inventory.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('Offline')); }))
      .mockResolvedValueOnce({ items: [], cursor: null });
    const installed = await openInstalled();
    expect(installed.getByRole('status')).toHaveTextContent(/loading installations/i);
    fail();
    expect(await installed.findByRole('alert')).toHaveTextContent(/installations unavailable/i);
    expect(installed.queryByText(/no installed operators/i)).toBeNull();
    await fireEvent.click(button('Retry installations'));
    await installed.findByText(/no installed operators/i);
    expect(installed.getByRole('status')).toHaveTextContent(/no installed operators/i);
    expect(installed.queryByRole('alert')).toBeNull();
  });

  it('announces a filter miss without stealing focus and restores the card when the search clears', async () => {
    const installed = await openInstalled();
    await installed.findByRole('article', { name: copy.installationName });
    const search = installed.getByRole('searchbox');
    search.focus();
    await fireEvent.input(search, { target: { value: 'absent' } });
    expect(installed.getByRole('status')).toHaveTextContent(/no matching installed operators/i);
    expect(search).toHaveFocus();
    expect(installed.queryByRole('article')).toBeNull();
    await fireEvent.input(search, { target: { value: '' } });
    expect(installed.getByRole('article', { name: copy.installationName })).toBeVisible();
    expect(installed.queryByText(/no matching installed operators/i)).toBeNull();
    expect(search).toHaveFocus();
  });
});

it('REQ-OPERATOR-243/249: focuses Cancel and describes the exact scope of each removal before confirmation', async () => {
  inventory.mockResolvedValueOnce({ items: [copy, { ...copy, id: 'shared', origin: 'shared', canManage: true, installationName: 'Team brief' }], cursor: null });
  const installed = await openInstalled();
  for (const [name, effects] of [
    ['Weekly brief', /Catalog.*Release brief.*v1.*stops the schedule.*settings.*Run history/i],
    ['Team brief', /Shared.*Release brief.*v1.*only your list.*Shared schedules.*unchanged/i],
  ] as const) {
    const row = within(await installed.findByRole('article', { name }));
    const actions = within(row.getByRole('group', { name: `Actions for ${name}` }));
    const remove = actions.getByRole('button', { name: /^Remove/ });
    expect(remove).toBeVisible();
    expect(remove).toHaveTextContent(/^Remove$/);
    expect(actions.getByRole('button', { name: 'Configure' })).toBeVisible();
    expect(actions.getByRole('button', { name: 'Run once' })).toBeVisible();
    await fireEvent.click(remove);
    const warning = within(row.getByRole('group', { name: `Remove ${name}?` }));
    const cancel = warning.getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveFocus());
    const decision = name === 'Team brief' ? 'Remove from my list' : 'Remove copy and settings';
    expect(warning.getByRole('button', { name: decision })).toHaveAccessibleDescription(effects);
    expect(row.getByRole('button', { name: 'Configure' })).toBeDisabled();
    await fireEvent.click(cancel);
    await waitFor(() => expect(remove).toHaveFocus());
    expect(row.getByRole('button', { name: 'Configure' })).toBeEnabled();
  }
});

it('REQ-OPERATOR-209 AC5/7: keeps package help with the grouped controls as the interval appears and hides', async () => {
  const installed = await openInstalled();
  await fireEvent.click(await installed.findByRole('button', { name: 'Configure' }));
  const delivery = within(await installed.findByRole('group', { name: 'Delivery' }));
  const project = delivery.getByRole('textbox', { name: 'Project' });
  const toggle = delivery.getByRole('checkbox', { name: 'Automatic runs' });
  await fireEvent.input(project, { target: { value: 'acme/mobile' } });
  toggle.focus();
  await fireEvent.click(toggle);
  expect(toggle).toHaveFocus();
  expect(toggle).toBeChecked();
  expect(delivery.getByRole('spinbutton', { name: 'Repeat interval' })).toHaveValue(5);
  expect(delivery.getByRole('combobox', { name: 'Interval unit' })).toHaveAccessibleDescription(/Default: 1 hour/);
  expect(button('Save settings')).toHaveAccessibleDescription(/Saving disables this copy.*won’t start a run/);
  expect(delivery.getByText('Repeat the brief at the selected interval.')).toBeVisible();
  expect(toggle).toHaveAccessibleDescription('Repeat the brief at the selected interval.');
  expect(project).toHaveAccessibleDescription('Repository to summarize.');
  await fireEvent.click(toggle);
  expect(toggle).toHaveFocus();
  expect(delivery.queryByRole('spinbutton')).toBeNull();
  expect(project).toHaveValue('acme/mobile');
});
