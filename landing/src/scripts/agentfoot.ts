import { withMotion } from '../lib/motion';
import { MESH_METRICS } from '../content/mesh-metrics';

/**
 * Coding-agent statusline footer: a slow, calm idle animation on the hero
 * terminal foot so the page feels alive without churning. The context percent
 * ticks up slowly, and now and then a compaction beat tints the reasoning
 * segment for a couple of seconds before it settles back.
 *
 * Reduced motion: do nothing. The server-rendered foot is the resolved state
 * (context 18% / opus-4.8 / reasoning high), fully legible and still. No JS, no
 * change: the static foot is correct on its own.
 */
const mesh = document.querySelector('#inference-mesh');
const latency = mesh?.querySelector('[data-mesh-latency]');
const rate = mesh?.querySelector('[data-mesh-rate]');
if (mesh && latency && rate) {
  withMotion(() => {
    let sample = 0;
    const render = () => {
      const [seconds, tokens] = MESH_METRICS[sample];
      latency.textContent = String(seconds);
      rate.textContent = String(tokens);
    };
    const timer = setInterval(() => {
      if (document.hidden || mesh.hasAttribute('inert')) return;
      sample = (sample + 1) % MESH_METRICS.length;
      render();
    }, 500);
    return () => {
      clearInterval(timer);
      sample = 0;
      render();
    };
  });
}

for (const foot of document.querySelectorAll<HTMLElement>('[data-agentfoot]')) {
  withMotion(() => {
    const ctxEl = foot.querySelector<HTMLElement>('[data-tf-ctx]');
    const reasonEl = foot.querySelector<HTMLElement>('[data-tf-reason]');
    const baseContext = ctxEl?.textContent ?? '';
    const baseReason = reasonEl?.textContent ?? '';
    let pct = 18;
    const context = setInterval(() => {
      pct = pct >= 41 ? 12 : pct + 1;
      if (ctxEl) ctxEl.textContent = `context ${pct}%`;
    }, 3600);
    let reset: ReturnType<typeof setTimeout>;
    const restore = () => {
      foot.classList.remove('is-compacting');
      if (reasonEl) reasonEl.textContent = baseReason;
    };
    const compaction = setInterval(() => {
      if (!reasonEl) return;
      foot.classList.add('is-compacting');
      reasonEl.textContent = '⟳ compacting…';
      reset = setTimeout(restore, 2800);
    }, 24000);
    return () => {
      clearInterval(context);
      clearInterval(compaction);
      clearTimeout(reset);
      if (ctxEl) ctxEl.textContent = baseContext;
      restore();
    };
  });
}
