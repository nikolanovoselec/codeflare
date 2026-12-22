/**
 * Hero flare-word scramble: a vanilla DOM port of the web-ui ScrambleText
 * component (use-scramble-text.ts, fourPhase mode): a perpetual idle loop of
 * hold -> scramble -> decrypt -> swap that keeps the headline accent word
 * gently churning.
 *
 * Two adaptations for a marketing headline that must wrap on small screens:
 *   1. Each word is a resting-width "ghost" (invisible, in flow -> holds the layout
 *      box) with the churning text painted on an absolutely-positioned overlay above
 *      it. The overlay is out of flow, so a churn glyph wider than the resting letters
 *      paints freely past the box edges -- never clipped, and never growing the box,
 *      so the phrase's wrap points never move and the headline never reflows (the
 *      reported mobile page-flicker). The phrase still wraps naturally at rest inside
 *      the headline's max-width.
 *   2. Each word runs its own loop on a staggered start, so the words shimmer
 *      independently instead of pulsing in unison.
 *
 * Disabled entirely under prefers-reduced-motion: the static gradient text is
 * left untouched. Progressive enhancement: with no JS the server-rendered
 * phrase shows as-is.
 */

const SCRAMBLE_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*<>{}[]|/\\~';
const TICK_MS = 50;

type Phase = 'hold' | 'scramble' | 'decrypt' | 'swap';

const randomChar = () => SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];

/** Run the perpetual four-phase loop on a single content-sized word span. */
function animateWord(span: HTMLElement, target: string): void {
  const chars = target.split('');
  let phase: Phase = 'hold';
  // Negative start frame staggers each word's first scramble so they desync.
  let frame = -Math.floor(Math.random() * 50);
  let current = chars.slice();

  setInterval(() => {
    frame++;

    if (phase === 'hold') {
      if (frame > 60) {
        phase = 'scramble';
        frame = 0;
      }
      return;
    }

    if (phase === 'scramble') {
      current = chars.map((_, i) => (Math.random() < 0.4 ? randomChar() : chars[i]));
      if (frame > 26) {
        phase = 'decrypt';
        frame = 0;
      }
    } else if (phase === 'decrypt') {
      current = chars.map((_, i) => (Math.random() < frame / 22 ? chars[i] : randomChar()));
      if (frame > 22) {
        phase = 'swap';
        frame = 0;
        current = chars.slice();
      }
    } else if (phase === 'swap') {
      const a = Math.floor(Math.random() * current.length);
      const b = Math.floor(Math.random() * current.length);
      [current[a], current[b]] = [current[b], current[a]];
      if (frame > 12) {
        phase = 'hold';
        frame = 0;
        current = chars.slice();
      }
    }

    span.textContent = current.join('');
  }, TICK_MS);
}

/**
 * Split an element's text into per-word ghost + churn-overlay boxes.
 *
 * A resting-width ghost (invisible, in flow) reserves the layout box; the churning
 * text is overlaid absolutely on top, so a glyph wider than the resting letters
 * paints past the box without clipping and without growing it -- wrap points and
 * siblings never move.
 */
function buildWordBoxes(el: HTMLElement): { live: HTMLElement; text: string }[] {
  const full = el.textContent ?? '';
  // Keep whitespace runs as their own tokens so word boundaries are preserved.
  const parts = full.split(/(\s+)/);
  el.textContent = '';

  const words: { live: HTMLElement; text: string }[] = [];
  for (const part of parts) {
    if (part === '') continue;
    if (/^\s+$/.test(part)) {
      el.appendChild(document.createTextNode(part));
    } else {
      const box = document.createElement('span');
      box.className = 'scramble-box';
      const ghost = document.createElement('span');
      ghost.className = 'scramble-ghost';
      ghost.textContent = part;
      const live = document.createElement('span');
      live.className = 'scramble-word';
      live.textContent = part;
      box.appendChild(ghost);
      box.appendChild(live);
      el.appendChild(box);
      words.push({ live, text: part });
    }
  }
  return words;
}

/** Split one [data-scramble] element into per-word ghost + churn-overlay boxes, then run. */
function setupElement(el: HTMLElement): void {
  const words = buildWordBoxes(el);

  // Start only after the webfont has loaded, so the first churn frame is Inter, not the
  // fallback font.
  const start = () => {
    for (const { live, text } of words) {
      animateWord(live, text);
    }
  };

  const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
  if (fonts?.ready) {
    fonts.ready.then(() => requestAnimationFrame(start));
  } else {
    requestAnimationFrame(start);
  }
}

function initScramble(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // The ghost/overlay structure (setupElement) makes the churn footprint-stable, so the
  // headline never reflows at any width -- the churn therefore runs at every viewport
  // size (mobile included), gated only on reduced-motion, never on width.
  for (const el of document.querySelectorAll<HTMLElement>('[data-scramble]')) {
    setupElement(el);
  }
}

initScramble();

/**
 * Hover / focus decode: [data-scramble-hover] elements (the header "Enter The
 * Matrix" sign-in CTA) rest static and run a single scramble -> decode pass when
 * hovered or focused. The host's in-flow layout box is held by a full-label
 * ghost while the visible button chrome rides an out-of-flow .scramble-shell
 * that shrink-wraps the churning words: a wide churn frame GROWS the visible
 * border symmetrically around the resting box without ever moving the host or
 * its header siblings. Disabled under reduced motion; with no JS the label is
 * plain, legible text on the host's own chrome.
 */
const HOVER_FRAMES = 26;

function decodeWord(span: HTMLElement, target: string): void {
  const chars = target.split('');
  let frame = 0;
  const timer = setInterval(() => {
    frame++;
    const settled = frame < 8 ? 0 : (frame - 8) / (HOVER_FRAMES - 8);
    span.textContent = chars
      .map((c) => (/\s/.test(c) || Math.random() < settled ? c : randomChar()))
      .join('');
    if (frame >= HOVER_FRAMES) {
      clearInterval(timer);
      span.textContent = target;
    }
  }, TICK_MS);
}

function setupHoverElement(el: HTMLElement): void {
  // The in-flow full-label ghost holds the host's resting layout box at any
  // font, viewport, or visibility state -- no measurement, so there is no pixel
  // lock to go stale. The churning words are IN FLOW inside the absolutely-
  // positioned shell, which mirrors the host's chrome classes and shrink-wraps
  // them: the visible border grows with a wide churn frame while the host's
  // layout box -- and the nav links beside it -- never moves. .scramble-host
  // turns the host's own chrome transparent so only the shell's copy paints.
  const full = el.textContent ?? '';
  el.textContent = '';

  const ghost = document.createElement('span');
  ghost.className = 'scramble-ghost';
  ghost.textContent = full;

  const shell = document.createElement('span');
  shell.className = 'scramble-shell';
  for (const cls of ['btn', 'btn-ghost', 'btn-sm']) {
    if (el.classList.contains(cls)) shell.classList.add(cls);
  }

  const words: { live: HTMLElement; text: string }[] = [];
  for (const part of full.split(/(\s+)/)) {
    if (part === '') continue;
    if (/^\s+$/.test(part)) {
      shell.appendChild(document.createTextNode(part));
    } else {
      const live = document.createElement('span');
      live.className = 'scramble-word';
      live.textContent = part;
      shell.appendChild(live);
      words.push({ live, text: part });
    }
  }

  el.appendChild(ghost);
  el.appendChild(shell);
  el.classList.add('scramble-host');

  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    for (const { live, text } of words) decodeWord(live, text);
    window.setTimeout(() => {
      running = false;
    }, HOVER_FRAMES * TICK_MS + 80);
  };
  el.addEventListener('mouseenter', run);
  el.addEventListener('focus', run);
}

// Keep the mark and accessible link name outside the animated text. Only the
// unsettled suffix changes, so each tick locks one more letter into place.
function setupWordmark(label: HTMLElement): void {
  const link = label.closest('a');
  if (!link) return;
  const [{ live, text }] = buildWordBoxes(label);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let running = false;
  const shuffle = () => {
    if (running || reduced.matches) return;
    running = true;
    let fixed = 0;
    const timer = window.setInterval(() => {
      if (reduced.matches || fixed >= text.length - 1) {
        window.clearInterval(timer);
        live.textContent = text;
        running = false;
        return;
      }
      const letters = text.split('');
      for (let i = fixed; i < letters.length - 1; i++) {
        const j = i + 1 + Math.floor(Math.random() * (letters.length - i - 1));
        [letters[i], letters[j]] = [letters[j], letters[i]];
      }
      live.textContent = letters.join('');
      fixed++;
    }, TICK_MS);
  };
  link.addEventListener('mouseenter', shuffle);
  link.addEventListener('focus', shuffle);
}

function initScrambleHover(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const label = document.querySelector<HTMLElement>('[data-wordmark]');
  if (label) setupWordmark(label);
  for (const el of document.querySelectorAll<HTMLElement>('[data-scramble-hover]')) {
    setupHoverElement(el);
  }
}

initScrambleHover();
