const SCRAMBLE_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*<>{}[]|/\\~';
export const TICK_MS = 50;

type Phase = 'hold' | 'scramble' | 'decrypt' | 'swap';

export const randomChar = () => SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];

/** The hero loops with staggered holds. A caller supplying onFinish owns its holds. */
export function animateWord(span: Element, target: string, onFinish?: () => void): () => void {
  const chars = target.split('');
  let phase: Phase = onFinish ? 'scramble' : 'hold';
  // Negative start frame staggers each word's first scramble so they desync.
  let frame = onFinish ? 0 : -Math.floor(Math.random() * 50);
  let current = chars.slice();

  const timer = setInterval(() => {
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
    if (phase === 'hold' && onFinish) {
      clearInterval(timer);
      onFinish();
    }
  }, TICK_MS);
  return () => clearInterval(timer);
}

/** Keep the settled prefix in place while shuffling the remaining letters. */
export function shuffleSuffix(text: string, fixed: number): string {
  const letters = text.split('');
  for (let i = fixed; i < letters.length - 1; i++) {
    const j = i + 1 + Math.floor(Math.random() * (letters.length - i - 1));
    [letters[i], letters[j]] = [letters[j], letters[i]];
  }
  return letters.join('');
}
