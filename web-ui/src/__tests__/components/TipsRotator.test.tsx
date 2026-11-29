import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import { isTouchDevice } from '../../lib/mobile';

// Mock dependencies
vi.mock('../../lib/mobile', () => ({
  isTouchDevice: vi.fn(() => false),
}));

vi.mock('../../lib/use-scramble-text', () => ({
  useScrambleText: (accessor: () => string) => accessor,
}));

vi.mock('../../lib/quotes', () => ({
  DEV_QUOTES: [
    { text: 'Quote 1', author: 'Author 1' },
    { text: 'Quote 2', author: 'Author 2' },
  ],
}));

vi.mock('../../lib/format', () => ({
  formatRelativeTime: vi.fn(() => '5 minutes ago'),
}));

vi.mock('../../lib/settings', () => ({
  loadSettings: vi.fn(() => ({ showTips: true })),
}));

vi.mock('../../components/Icon', () => ({
  default: (props: any) => <svg data-testid="icon" data-path={props.path} />
}));

import DashboardCard, { filterTips } from '../../components/TipsRotator';

describe('TipsRotator (DashboardCard)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders the tips card with data-testid', () => {
    render(() => <DashboardCard />);

    expect(screen.getByTestId('tips-card')).toBeInTheDocument();
  });

  it('renders TIPS & TRICKS header', () => {
    render(() => <DashboardCard />);

    expect(screen.getByText('TIPS & TRICKS')).toBeInTheDocument();
  });

  it('displays tip text content', () => {
    render(() => <DashboardCard />);

    const card = screen.getByTestId('tips-card');
    const content = card.querySelector('.dashboard-card__content');
    expect(content).toBeInTheDocument();
    expect(content?.textContent).toBeTruthy();
  });

  it('advances tip on click', () => {
    render(() => <DashboardCard />);

    const card = screen.getByTestId('tips-card');
    const textBefore = card.querySelector('.dashboard-card__text')?.textContent;

    fireEvent.click(card);

    const textAfter = card.querySelector('.dashboard-card__text')?.textContent;
    // Text should change after click (advances to next tip)
    expect(textAfter).not.toBe(textBefore);
  });

  it('renders an icon in the header', () => {
    render(() => <DashboardCard />);

    const icon = screen.getByTestId('tips-card').querySelector('[data-testid="icon"]');
    expect(icon).toBeInTheDocument();
  });
});

describe('Dashboard tip rotation', () => {
  it.each([false, true])('shows device-appropriate copy within 50–80 characters (touch=%s)', touch => {
    vi.mocked(isTouchDevice).mockReturnValueOnce(touch);
    const tips = filterTips({ vibe: true, vault: true }).map(tip => tip.text);
    expect(tips).toContain('Switch between Vibe and Code without losing your conversation.');
    expect(tips.some(tip => tip.includes('Home Screen'))).toBe(touch);
    expect(tips.some(tip => tip.includes('terminal tiling'))).toBe(!touch);
    expect(tips.every(tip => tip.length >= 50 && tip.length <= 80)).toBe(true);
  });

  it('offers Vibe and Vault tips only when their features are available', () => {
    const available = (vibe: boolean, vault: boolean) => filterTips({ vibe, vault }).map(tip => tip.text);
    const switchTip = 'Switch between Vibe and Code without losing your conversation.';
    const vaultTip = 'Open Vault from your workspace menu to revisit notes and decisions.';
    expect(available(false, true)).not.toContain(switchTip);
    expect(available(false, true)).toContain(vaultTip);
    expect(available(true, false)).toContain(switchTip);
    expect(available(true, false)).not.toContain(vaultTip);
  });

  it('shuffles the eligible tips without dropping or duplicating them', () => {
    const random = vi.spyOn(Math, 'random');
    try {
      random.mockReturnValue(0);
      const first = filterTips().map(tip => tip.text);
      random.mockReturnValue(0.999);
      const second = filterTips().map(tip => tip.text);
      expect(first).not.toEqual(second);
      expect(new Set(first)).toEqual(new Set(second));
      expect(new Set(first).size).toBe(first.length);
    } finally {
      random.mockRestore();
    }
  });
});
