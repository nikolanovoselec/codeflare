import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, expect, it, vi } from 'vitest';
import { createPrivateOperator, cancelOperatorRequest } from '../../api/operator-creation';
import OperatorCreate from '../../components/OperatorCreate';
import { terminalWorkspaceStore as workspace } from '../../stores/terminal-workspace';
import { sessionStore } from '../../stores/session';
import type { SessionWithStatus } from '../../types';

vi.mock('../../stores/session', () => {
  const sessions = ['chat', 'terminal'].map((piSurface, i) => ({ id: `ownersession${i}`, generation: 3, name: `Project ${i}`,
    agentType: 'pi', status: 'running', workspace: 'terminal', terminalMode: 'classic', piSurface }));
  return { sessionStore: { sessions, getActiveSession: () => sessions[0], statusUnavailable: false } };
});
vi.mock('../../api/operator-creation', async original => ({
  ...await original<typeof import('../../api/operator-creation')>(), createPrivateOperator: vi.fn(), cancelOperatorRequest: vi.fn(),
}));
afterEach(() => { cleanup(); workspace.resetForTest(); vi.resetAllMocks(); });
const draft = 'Summarize owner/project releases. Activate only.';
const button = (name: string) => screen.getByRole('button', { name });
function mixed() {
  const sessions = sessionStore.sessions as SessionWithStatus[];
  expect(workspace.createOrUpdateMultiView(sessions.map(s => s.id), sessions, 'desktop')).toBe(true);
  expect(workspace.openMultiView(sessions)).toBe(true);
  const panes = workspace.getVisiblePanes();
  return (index: number) => workspace.setFocusedPane(panes[index].id);
}
async function open() {
  render(() => <OperatorCreate local github={false} pending={() => {}} close={() => {}} />);
  const input = screen.getByRole('textbox', { name: 'Describe your Operator' });
  await fireEvent.input(input, { target: { value: draft } });
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByText(/\btest\b/i)).toBeNull();
  expect(screen.getByRole('heading', { name: 'Request scope' })).toBeVisible();
  return input;
}

it.each(['single', 'mixed Vibe', 'mixed Code'])('REQ-OPERATOR-238: %s delivers and cancels only in the active conversation', async view => {
  const index = view === 'mixed Code' ? 1 : 0;
  if (view !== 'single') mixed()(index);
  const target = sessionStore.sessions[index];
  const deliveries: unknown[] = [];
  vi.mocked(createPrivateOperator).mockImplementation(async (session, text) => {
    deliveries.push([session.id, text]);
    return { sessionId: session.id, generation: 3, id: 'grant' };
  });
  const cancelled: string[] = [];
  vi.mocked(cancelOperatorRequest).mockImplementation(async (sessionId, generation, id) => {
    cancelled.push(`${sessionId}:${generation}:${id}`); return { revoked: true };
  });
  await open();
  const destination = screen.getByRole('group', { name: 'Active chat' });
  expect(destination).toHaveTextContent(`${index ? 'Code' : 'Vibe'} · ${target.name}`);
  expect(button('Send to Codeflare')).toHaveAccessibleDescription(new RegExp(target.name));
  await fireEvent.click(button('Send to Codeflare'));
  expect(await screen.findByRole('status')).toHaveTextContent(/saved.*chat/i);
  expect(screen.getByRole('status')).not.toHaveTextContent(/test|Vibe|\bCode\b|installed/i);
  expect(deliveries).toEqual([[target.id, draft]]);
  await fireEvent.click(button('Cancel request'));
  expect(cancelled).toEqual([`${target.id}:3:grant`]);
});

it('REQ-OPERATOR-238: changing focused panes during a send retains the draft and never redirects or replays it', async () => {
  const focus = mixed();
  let finish!: () => void;
  const deliveries: string[] = [];
  vi.mocked(createPrivateOperator).mockImplementation((session, _text, current) => new Promise((resolve, reject) => {
    deliveries.push(session.id);
    finish = () => current() ? resolve({ sessionId: session.id, generation: 3, id: 'grant' }) : reject(Error('Changed'));
  }));
  const input = await open();
  await fireEvent.click(button('Send to Codeflare'));
  focus(1);
  finish();
  expect(await screen.findByRole('alert')).toHaveTextContent(/not confirmed/i);
  expect(input).toHaveValue(draft);
  expect(button('Send to Codeflare')).toBeDisabled();
  cleanup();
  await open();
  await waitFor(() => expect(deliveries).toEqual(['ownersession0']));
});
