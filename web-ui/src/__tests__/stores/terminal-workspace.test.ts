import { describe, it, expect, beforeEach } from 'vitest';
import type { SessionWithStatus } from '../../types';
import { terminalWorkspaceStore } from '../../stores/terminal-workspace';

const session = (
  id: string,
  status: SessionWithStatus['status'] = 'running',
  workspace?: SessionWithStatus['workspace'],
  terminalMode?: SessionWithStatus['terminalMode'],
): SessionWithStatus => ({
  id,
  name: id,
  createdAt: '2026-06-18T00:00:00Z',
  lastAccessedAt: '2026-06-18T00:00:00Z',
  status,
  ...(workspace ? { workspace } : {}),
  ...(terminalMode ? { terminalMode } : {}),
});

describe('terminalWorkspaceStore visible pane ownership', () => {
  beforeEach(() => {
    terminalWorkspaceStore.resetForTest();
  });

  it('REQ-TERM-011: dashboard workspace has no visible terminal panes', () => {
    terminalWorkspaceStore.setSingleSessionWorkspace('session-a', '1', session('session-a'));
    terminalWorkspaceStore.setDashboardWorkspace();

    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'dashboard' });
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([]);
    expect(terminalWorkspaceStore.getFocusedPaneId()).toBeNull();
  });

  it('REQ-TERM-011: single-session workspace exposes exactly one visible pane', () => {
    terminalWorkspaceStore.setSingleSessionWorkspace('session-a', '2', session('session-a'));

    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'session', sessionId: 'session-a' });
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([
      { id: 'session:session-a:2', sessionId: 'session-a', terminalId: '2', source: 'session' },
    ]);
    expect(terminalWorkspaceStore.getFocusedPaneId()).toBe('session:session-a:2');
  });

  it('rejects known VS Code single-session ownership at workspace boundary', () => {
    terminalWorkspaceStore.setSingleSessionWorkspace('terminal-a', '1', session('terminal-a'));
    terminalWorkspaceStore.setSingleSessionWorkspace('vscode-a', '1', session('vscode-a', 'running', 'vscode'));

    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'dashboard' });
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([]);
  });

  it('REQ-TERM-012: desktop MultiView accepts two to four live sessions', () => {
    const sessions = [session('a'), session('b'), session('c'), session('d'), session('e')];

    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c', 'd'], sessions, 'desktop')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView()).toBe(true);

    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'multiview', id: 'multiview:1' });
    expect(terminalWorkspaceStore.getVisiblePanes().map((pane) => pane.sessionId)).toEqual(['a', 'b', 'c', 'd']);
    expect(terminalWorkspaceStore.getLayout()).toBe('4-grid');

    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c', 'd', 'e'], sessions, 'desktop')).toBe(false);
    expect(terminalWorkspaceStore.getMultiView()?.memberSessionIds).toEqual(['a', 'b', 'c', 'd']);
  });

  it('REQ-TERM-012: MultiView retains Vibe and mixed members across surface changes', () => {
    const chats = ['a', 'b', 'c', 'd'].map(id => ({ ...session(id), effectivePiSurface: 'chat' as const }));
    const members = chats.map(row => row.id);
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b'], chats, 'mobile')).toBe(false);
    expect(terminalWorkspaceStore.createOrUpdateMultiView(members, chats, 'tablet')).toBe(false);
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b'], chats, 'tablet')).toBe(true);
    expect(terminalWorkspaceStore.createOrUpdateMultiView(members, chats, 'desktop')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView(chats)).toBe(true);
    const mixed = [session('a'), ...chats.slice(1)];
    expect(terminalWorkspaceStore.reconcileMultiView(mixed, 'desktop')?.memberSessionIds).toEqual(members);
    expect(terminalWorkspaceStore.reconcileMultiView(chats, 'tablet')?.memberSessionIds).toEqual(['a', 'b']);
    expect(terminalWorkspaceStore.reconcileMultiView(chats, 'mobile')).toBeNull();
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([]);
  });

  it('resolves mixed MultiView members by immutable terminal mode', () => {
    const sessions = [
      session('classic', 'running', 'terminal', 'classic'),
      session('herdr', 'running', 'terminal', 'herdr'),
    ];
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['classic', 'herdr'], sessions, 'desktop')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView(sessions, (id) => id === 'classic' ? '3' : '6')).toBe(true);
    expect(terminalWorkspaceStore.getVisiblePanes().map((pane) => [pane.sessionId, pane.terminalId])).toEqual([
      ['classic', '3'],
      ['herdr', '1'],
    ]);
  });

  it('REQ-SESSION-012 AC3: unreachable reconciliation retains workspace tabs, focus and layout through recovery', () => {
    const sessions = [session('a'), session('b'), session('c')];
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c'], sessions, 'desktop')).toBe(true);
    const terminalIds: Record<string, string> = { a: '2', b: '3', c: '4' };
    expect(terminalWorkspaceStore.openMultiView(sessions, id => terminalIds[id] ?? '1')).toBe(true);
    const focused = terminalWorkspaceStore.getVisiblePanes().find(pane => pane.sessionId === 'b')!;
    terminalWorkspaceStore.setFocusedPane(focused.id);
    const snapshot = () => JSON.parse(JSON.stringify({
      activeWorkspace: terminalWorkspaceStore.getActiveWorkspace(), panes: terminalWorkspaceStore.getVisiblePanes(),
      focusedPaneId: terminalWorkspaceStore.getFocusedPaneId(), layout: terminalWorkspaceStore.getLayout(),
      multiView: terminalWorkspaceStore.getMultiView(),
    }));
    const retained = snapshot();
    for (const status of ['unreachable', 'running'] as const) {
      terminalWorkspaceStore.reconcileMultiView(sessions.map(item => ({ ...item, status })), 'desktop');
      expect(snapshot()).toEqual(retained);
    }
  });

  it('REQ-TERM-012: tablet MultiView accepts exactly two live sessions', () => {
    const sessions = [session('a'), session('b'), session('c')];

    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b'], sessions, 'tablet')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView()).toBe(true);
    expect(terminalWorkspaceStore.getVisiblePanes().map((pane) => pane.sessionId)).toEqual(['a', 'b']);
    expect(terminalWorkspaceStore.getLayout()).toBe('2-split');

    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c'], sessions, 'tablet')).toBe(false);
    expect(terminalWorkspaceStore.getMultiView()?.memberSessionIds).toEqual(['a', 'b']);
  });

  it('REQ-TERM-012/013: shrinking an open desktop grid to tablet moves focus to a surviving pane', () => {
    const sessions = [session('a'), session('b'), session('c')];
    const workspace = terminalWorkspaceStore;
    expect(workspace.createOrUpdateMultiView(['a', 'b', 'c'], sessions, 'desktop')).toBe(true);
    expect(workspace.openMultiView(sessions, id => id === 'a' ? '2' : '1')).toBe(true);
    workspace.setFocusedPane('multiview:c:1');
    expect(workspace.getFocusedPaneId()).toBe('multiview:c:1');
    expect(workspace.getLayout()).toBe('3-split');

    workspace.reconcileMultiView(sessions, 'tablet');

    expect(workspace.getVisiblePanes().map(pane => pane.id)).toEqual(['multiview:a:2', 'multiview:b:1']);
    expect(workspace.getLayout()).toBe('2-split');
    expect(workspace.getFocusedPaneId()).toBe('multiview:a:2');
    expect(workspace.getMultiView()).toMatchObject({ memberSessionIds: ['a', 'b'], focusedSessionId: 'a' });
  });

  it('REQ-TERM-012: mobile cannot create MultiView', () => {
    const sessions = [session('a'), session('b')];

    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b'], sessions, 'mobile')).toBe(false);
    expect(terminalWorkspaceStore.getMultiView()).toBeNull();
    expect(terminalWorkspaceStore.openMultiView()).toBe(false);
  });

  it('REQ-TERM-012: mobile reconciliation hides but preserves an existing MultiView', () => {
    const sessions = [session('a'), session('b')];
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b'], sessions, 'desktop')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView()).toBe(true);

    const reconciled = terminalWorkspaceStore.reconcileMultiView(sessions, 'mobile');

    expect(reconciled).toBeNull();
    expect(terminalWorkspaceStore.getMultiView()?.memberSessionIds).toEqual(['a', 'b']);
    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'dashboard' });
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([]);
  });

  it('REQ-TERM-013: validation keeps only running or initializing sessions within viewport capacity', () => {
    const sessions = [session('a'), session('b', 'stopped'), session('c', 'initializing'), session('d'), session('e')];

    expect(terminalWorkspaceStore.validateMultiViewMemberIds(['a', 'b', 'c', 'd', 'e'], sessions, 'desktop')).toEqual(['a', 'c', 'd', 'e']);
    expect(terminalWorkspaceStore.validateMultiViewMemberIds(['a', 'b', 'c', 'd'], sessions, 'tablet')).toEqual(['a', 'c']);
    expect(terminalWorkspaceStore.validateMultiViewMemberIds(['a', 'c'], sessions, 'mobile')).toEqual([]);
  });

  it('REQ-TERM-013: reconciliation drops stopped members before reopening MultiView', () => {
    const sessions = [session('a'), session('b'), session('c')];
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c'], sessions, 'desktop')).toBe(true);

    const reconciled = terminalWorkspaceStore.reconcileMultiView([session('a'), session('b', 'stopped'), session('c')], 'desktop');

    expect(reconciled?.memberSessionIds).toEqual(['a', 'c']);
    expect(terminalWorkspaceStore.openMultiView()).toBe(true);
    expect(terminalWorkspaceStore.getVisiblePanes().map((pane) => pane.sessionId)).toEqual(['a', 'c']);
  });

  it('keeps missing workspace terminal-compatible but excludes VS Code during validation and creation', () => {
    const sessions = [
      session('legacy-terminal'),
      session('explicit-terminal', 'running', 'terminal'),
      session('vscode', 'running', 'vscode'),
    ];

    expect(terminalWorkspaceStore.validateMultiViewMemberIds(
      ['legacy-terminal', 'vscode', 'explicit-terminal'],
      sessions,
      'desktop',
    )).toEqual(['legacy-terminal', 'explicit-terminal']);
    expect(terminalWorkspaceStore.createOrUpdateMultiView(
      ['legacy-terminal', 'vscode', 'explicit-terminal'],
      sessions,
      'desktop',
    )).toBe(true);
    expect(terminalWorkspaceStore.getMultiView()?.memberSessionIds).toEqual([
      'legacy-terminal',
      'explicit-terminal',
    ]);
  });

  it('removes stale VS Code members during reconciliation and closes invalid MultiView ownership', () => {
    const sessions = [session('a'), session('b'), session('c')];
    expect(terminalWorkspaceStore.createOrUpdateMultiView(['a', 'b', 'c'], sessions, 'desktop')).toBe(true);
    expect(terminalWorkspaceStore.openMultiView()).toBe(true);

    const reconciled = terminalWorkspaceStore.reconcileMultiView([
      session('a', 'running', 'vscode'),
      session('b', 'running', 'vscode'),
      session('c', 'running', 'terminal'),
    ], 'desktop');

    expect(reconciled).toBeNull();
    expect(terminalWorkspaceStore.getMultiView()).toBeNull();
    expect(terminalWorkspaceStore.getActiveWorkspace()).toEqual({ kind: 'dashboard' });
    expect(terminalWorkspaceStore.getVisiblePanes()).toEqual([]);
  });
});
