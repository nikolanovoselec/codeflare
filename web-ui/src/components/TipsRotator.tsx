import { Component, createSignal, onCleanup, createMemo } from 'solid-js';
import { mdiLightbulbOutline, mdiHandWaveOutline } from '@mdi/js';
import Icon from './Icon';
import { isTouchDevice } from '../lib/mobile';
import { useScrambleText } from '../lib/use-scramble-text';
import { DEV_QUOTES } from '../lib/quotes';
import { formatRelativeTime } from '../lib/format';
import { loadSettings } from '../lib/settings';
import type { SessionWithStatus } from '../types';
import '../styles/dashboard-card.css';

interface TipAvailability {
  vibe?: boolean;
  vault?: boolean;
}

interface Tip {
  text: string;
  category: 'mobile' | 'desktop' | 'general';
  requires?: keyof TipAvailability;
}

const ALL_TIPS: Tip[] = [
  // Mobile
  { text: 'Swipe left or right in the terminal to move the cursor through text.', category: 'mobile' },
  { text: 'Swipe up or down in the terminal to revisit your command history.', category: 'mobile' },
  { text: 'Open Storage to upload files to or download files from your workspace.', category: 'mobile' },
  { text: 'Add Codeflare to your Home Screen to open it like a standalone app.', category: 'mobile' },
  { text: 'Tap the terminal’s modifier button, then a key, to send a Ctrl shortcut.', category: 'mobile' },
  { text: 'Tap the terminal’s paste button to insert text from your clipboard.', category: 'mobile' },
  // Desktop
  { text: 'Drag files into the Storage panel to upload them from your desktop.', category: 'desktop' },
  { text: 'Use the terminal tiling button to view multiple terminals side by side.', category: 'desktop' },
  // General
  { text: 'Go from idea to something you can share in minutes. Start in Vibe.', category: 'general', requires: 'vibe' },
  { text: 'Switch between Vibe and Code without losing your conversation.', category: 'general', requires: 'vibe' },
  { text: 'Tell your agent what you want to build. It’ll guide you from start to finish.', category: 'general' },
  { text: 'Open Files in Vibe to browse your workspace without leaving your conversation.', category: 'general', requires: 'vibe' },
  { text: 'Attach a screenshot and ask your agent to explain what’s on screen.', category: 'general' },
  { text: 'Open VS Code from your session card to edit and run code in your browser.', category: 'general' },
  { text: 'Clone a GitHub repo into a running session or start a new one with it.', category: 'general' },
  { text: 'Ask your agent to set up GitHub Actions to build and deploy your project.', category: 'general' },
  { text: 'Ask your agent to test a key flow in your app using a real browser.', category: 'general' },
  { text: 'In spec-driven repos, a PR to main or develop triggers automatic review.', category: 'general' },
  { text: 'Ask your agent to make a to-do list so you can see what’s done and what’s next.', category: 'general' },
  { text: 'Use /loop resume to work through your to-do list and /loop pause to stop.', category: 'general' },
  { text: 'Set a goal so your agent keeps a multi-step objective in focus across turns.', category: 'general' },
  { text: 'Ask your agent to sketch a plan before making changes to your project.', category: 'general' },
  { text: 'Ask your agent to split a big job and run independent tasks in parallel.', category: 'general' },
  { text: 'Type /sdd init to set up a project where specs guide code and tests.', category: 'general' },
  { text: 'Open MCP Portals in Settings to connect the tools you want your agent to use.', category: 'general' },
  { text: 'Turn on notifications to know when your agent needs you while you’re away.', category: 'general' },
  { text: 'Ask your agent what you were working on to pick up where you left off.', category: 'general' },
  { text: 'Ask your agent to save key decisions in your Vault so you can find them later.', category: 'general' },
  { text: 'Your agent builds a knowledge graph of your Vault and work across projects.', category: 'general' },
  { text: 'Open Vault from your workspace menu to revisit notes and decisions.', category: 'general', requires: 'vault' },
  { text: 'Your agent’s settings carry over across sessions and devices.', category: 'general' },
  { text: 'Close the tab while work runs. Reopen the session to pick up where you left off.', category: 'general' },
  { text: 'In Settings, set your idle timeout to anywhere from 1 to 12 hours.', category: 'general' },
  { text: 'With workspace sync on, Codeflare saves your workspace every 15 minutes.', category: 'general' },
];

/** Fisher-Yates shuffle — returns a new shuffled array */
function shuffle<T>(arr: T[]): T[] {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function filterTips(availability: TipAvailability = {}): Tip[] {
  const device = isTouchDevice() ? 'mobile' : 'desktop';
  return shuffle(ALL_TIPS.filter(tip => (tip.category === 'general' || tip.category === device)
    && (!tip.requires || availability[tip.requires])));
}

const ROTATION_INTERVAL_MS = 15_000;

interface DashboardCardProps extends TipAvailability {
  sessions?: SessionWithStatus[];
}

const TipsCard: Component<TipAvailability> = (props) => {
  const tips = createMemo(() => filterTips({ vibe: props.vibe, vault: props.vault }));
  const [index, setIndex] = createSignal(0);

  const currentText = createMemo(() => tips()[index() % tips().length]?.text ?? '');
  const displayText = useScrambleText(currentText);

  const advance = () => {
    setIndex((i) => (i + 1) % tips().length);
  };

  const timer = setInterval(advance, ROTATION_INTERVAL_MS);
  onCleanup(() => clearInterval(timer));

  let touchStartX = 0;
  const handleTouchStart = (e: TouchEvent) => {
    touchStartX = e.touches[0].clientX;
  };
  const handleTouchEnd = (e: TouchEvent) => {
    const delta = touchStartX - e.changedTouches[0].clientX;
    if (Math.abs(delta) > 30) advance();
  };

  return (
    <div
      class="stat-card tips-card"
      data-testid="tips-card"
      onClick={advance}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div class="stat-card__header">
        <Icon path={mdiLightbulbOutline} size={14} class="stat-card__icon" />
        <span class="stat-card__title type-section-header">TIPS & TRICKS</span>
      </div>
      <div class="dashboard-card__content">
        <span class="dashboard-card__text type-body">{displayText()}</span>
      </div>
    </div>
  );
};

const WelcomeCard: Component<{ sessions?: SessionWithStatus[] }> = (props) => {
  const [quoteIndex, setQuoteIndex] = createSignal(0);

  const currentQuoteText = createMemo(() => {
    const q = DEV_QUOTES[quoteIndex()];
    return q ? `"${q.text}" - ${q.author}` : '';
  });
  const displayQuote = useScrambleText(currentQuoteText);

  const lastSessionTime = createMemo(() => {
    const sessions = props.sessions;
    if (!sessions || sessions.length === 0) return null;
    const sorted = [...sessions].sort((a, b) => {
      const ta = new Date(a.lastAccessedAt || a.createdAt).getTime();
      const tb = new Date(b.lastAccessedAt || b.createdAt).getTime();
      return tb - ta;
    });
    return new Date(sorted[0].lastAccessedAt || sorted[0].createdAt);
  });

  const advance = () => {
    setQuoteIndex((i) => (i + 1) % DEV_QUOTES.length);
  };

  const timer = setInterval(advance, ROTATION_INTERVAL_MS);
  onCleanup(() => clearInterval(timer));

  let touchStartX = 0;
  const handleTouchStart = (e: TouchEvent) => {
    touchStartX = e.touches[0].clientX;
  };
  const handleTouchEnd = (e: TouchEvent) => {
    const delta = touchStartX - e.changedTouches[0].clientX;
    if (Math.abs(delta) > 30) advance();
  };

  return (
    <div
      class="stat-card welcome-card"
      data-testid="welcome-card"
      onClick={advance}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <div class="stat-card__header">
        <Icon path={mdiHandWaveOutline} size={14} class="stat-card__icon" />
        <span class="stat-card__title type-section-header">WELCOME BACK</span>
      </div>
      <div class="dashboard-card__content">
        {lastSessionTime() && (
          <span class="dashboard-card__text--static">
            Last session {formatRelativeTime(lastSessionTime()!)}
          </span>
        )}
        <span class="dashboard-card__text type-body">{displayQuote()}</span>
      </div>
    </div>
  );
};

const DashboardCard: Component<DashboardCardProps> = (props) => {
  const showTips = loadSettings().showTips !== false;

  if (showTips) {
    return <TipsCard vibe={props.vibe} vault={props.vault} />;
  }
  return <WelcomeCard sessions={props.sessions} />;
};

export default DashboardCard;
