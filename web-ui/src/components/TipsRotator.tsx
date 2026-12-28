import { type Component, createMemo, createSignal, createUniqueId, onSettled, untrack, Show } from 'solid-js';
import { mdiCircleMultipleOutline, mdiLightbulbOutline } from '@mdi/js';
import Icon from './Icon';
import { isTouchDevice } from '../lib/mobile';
import { fitTip } from '../lib/tip-layout';
import { useScrambleText } from '../lib/use-scramble-text';
import '../styles/dashboard-card.css';

interface Tip {
  text: string;
  category: 'mobile' | 'desktop' | 'general';
}

const ALL_TIPS: Tip[] = [
  // Mobile
  { text: 'Swipe left or right in the terminal to move the cursor through text.', category: 'mobile' },
  { text: 'Swipe up or down in the terminal to revisit your command history.', category: 'mobile' },
  { text: 'Open Storage to upload files or download a copy to your device.', category: 'mobile' },
  { text: 'Add Codeflare to your Home Screen to open it like a standalone app.', category: 'mobile' },
  { text: 'To send a Ctrl shortcut, tap the modifier button and then a key.', category: 'mobile' },
  { text: 'Tap Paste in the terminal to insert text from your clipboard.', category: 'mobile' },
  // Desktop
  { text: 'Drag files into the Storage panel to upload them from your desktop.', category: 'desktop' },
  { text: 'Use the tiling button to view several terminals side by side.', category: 'desktop' },
  // General
  { text: 'Describe your idea in Vibe and ask for a prototype you can share.', category: 'general' },
  { text: 'Switch between Vibe and Code without losing your conversation.', category: 'general' },
  { text: 'Tell your agent what to build and ask for a step-by-step guide.', category: 'general' },
  { text: 'Open Files in Vibe to browse your workspace without leaving chat.', category: 'general' },
  { text: 'Attach a screenshot and ask your agent to explain what you see.', category: 'general' },
  { text: 'Open VS Code from a session card to edit files in your browser.', category: 'general' },
  { text: 'Clone a GitHub repo into a new session or one already running.', category: 'general' },
  { text: 'Use GitHub Actions to automate project builds and deployments.', category: 'general' },
  { text: 'Ask your agent to try a key step in your app in a real browser.', category: 'general' },
  { text: 'In spec-driven projects, PRs to main or develop start a review.', category: 'general' },
  { text: 'Ask for a to-do list to track what’s done and what’s up next.', category: 'general' },
  { text: 'Use /loop resume to work through tasks and /loop pause to stop.', category: 'general' },
  { text: 'Set a goal to keep your agent focused across several messages.', category: 'general' },
  { text: 'Ask your agent to outline a plan before it edits your project.', category: 'general' },
  { text: 'Ask your agent to split a job and run separate tasks in parallel.', category: 'general' },
  { text: 'Type /sdd init to use specs to guide your code and its tests.', category: 'general' },
  { text: 'Open MCP Portals in Settings to connect tools for your agent.', category: 'general' },
  { text: 'Turn on notifications to see when your agent needs an answer.', category: 'general' },
  { text: 'Ask your agent to recap your last task and suggest a next step.', category: 'general' },
  { text: 'Ask your agent to save important decisions in your project Vault.', category: 'general' },
  { text: 'Your agent links Vault notes and projects in a knowledge graph.', category: 'general' },
  { text: 'Open Vault in the workspace menu to revisit notes and decisions.', category: 'general' },
  { text: 'Your agent settings carry over across devices and sessions.', category: 'general' },
  { text: 'Close the tab while work runs and reopen the session later.', category: 'general' },
  { text: 'Choose an idle timeout in Settings, from one hour up to twelve hours.', category: 'general' },
  { text: 'Turn on workspace sync to save your work every 15 minutes.', category: 'general' },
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

export function filterTips(): Tip[] {
  const device = isTouchDevice() ? 'mobile' : 'desktop';
  return shuffle(ALL_TIPS.filter(tip => tip.category === 'general' || tip.category === device));
}

const ROTATION_INTERVAL_MS = 15_000;

// The ruler uses the same isolated glyphs as the visible slots.
// Measure once per size change, never during a scramble frame.
const letters = [...new Set(ALL_TIPS.map(tip => tip.text).join(''))];

const RotatingText: Component<{ text: string; animate: boolean }> = props => {
  const [metrics, setMetrics] = createSignal<{ available: number; widths: Map<string, number> }>();
  let content!: HTMLSpanElement;
  let ruler!: HTMLSpanElement;
  onSettled(() => {
    const measure = () => {
      const available = content.getBoundingClientRect().width;
      if (!available) return;
      const widths = new Map(letters.map((letter, i) => [
        letter, ruler.children[i].getBoundingClientRect().width,
      ] as const));
      setMetrics({ available, widths });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    // A font-only zoom can change the advances without resizing the strip.
    observer.observe(ruler.children[0]);
    return () => observer.disconnect();
  });

  const layout = createMemo(() => {
    const size = metrics();
    if (!size) return;
    const widths = Array.from(props.text, letter => size.widths.get(letter)!);
    const { breakAt, measure, scale } = fitTip(props.text, widths, size.available);
    return {
      breakAt,
      measure: `${measure}px`,
      scale,
      slots: widths.map(width => `${width * scale}px`),
    };
  });

  return (
    <span ref={content} class="dashboard-card__content" aria-hidden="true">
      <span class="dashboard-card__ruler" ref={ruler}>
        {letters.map(letter => <span>{letter}</span>)}
      </span>
      <span class="dashboard-card__text" style={{ width: layout()?.measure, '--tip-scale': layout()?.scale.toString() }}>
        <Show when={props.text} keyed>{target => {
          const display = useScrambleText(() => target, () => true, { animateOnMount: untrack(() => props.animate) });
          return Array.from(target, (letter, i) => {
            const glyph = () => display()[i] ?? (letter === ' ' ? ' ' : '█');
            return (
              <span
                class={['dashboard-card__slot', { 'dashboard-card__break': layout()?.breakAt === i }]}
                style={{ width: layout()?.slots[i] }}
              >
                <Show when={glyph() === letter} fallback={
                  <svg width="100%" height="100%" viewBox="0 0 16 20" preserveAspectRatio="none">
                    <text x="1" y="15" textLength="14" lengthAdjust="spacingAndGlyphs">{glyph()}</text>
                  </svg>
                }>
                  <span>{letter}</span>
                </Show>
              </span>
            );
          });
        }}</Show>
      </span>
    </span>
  );
};

const TipsRotator: Component = () => {
  const tips = filterTips().map(tip => tip.text);
  const [position, setPosition] = createSignal(0);
  const text = () => tips[position() % tips.length];
  const description = createUniqueId();
  const advance = () => setPosition(i => i + 1);
  onSettled(() => {
    const timer = setInterval(advance, ROTATION_INTERVAL_MS);
    return () => clearInterval(timer);
  });

  let touchStart: Touch | undefined;
  const handleTouchEnd = (event: TouchEvent) => {
    const start = touchStart;
    touchStart = undefined;
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = Math.abs(end.clientX - start.clientX);
    if (dx > 30 && dx > Math.abs(end.clientY - start.clientY)) {
      // Cancel the compatibility click only for a swipe. A tap uses native click.
      event.preventDefault();
      advance();
    }
  };

  return (
    <button
      type="button"
      class="tips-card"
      data-testid="tips-card"
      aria-label="Next tip"
      aria-describedby={description}
      onClick={advance}
      onTouchStart={event => { touchStart = event.touches.length === 1 ? event.touches[0] : undefined; }}
      onTouchCancel={() => { touchStart = undefined; }}
      onTouchEnd={handleTouchEnd}
    >
      <Icon path={mdiLightbulbOutline} size={19} aria-hidden="true" />
      <span id={description} hidden>{text()}</span>
      <RotatingText text={text()} animate={position() !== 0} />
      <Icon path={mdiCircleMultipleOutline} size={18} aria-hidden="true" />
    </button>
  );
};

export default TipsRotator;
