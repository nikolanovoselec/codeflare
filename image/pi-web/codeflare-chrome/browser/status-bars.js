// Old Loop receipts could end inside a Markdown destination. Count only
// unescaped delimiters, so parentheses in a URL don't close the link early.
function loopReason(message) {
  if ([...message].length !== 200) return message;
  let start = -1;
  let depth = 0;
  let inAngle = false;
  for (let i = 0; i < message.length; i++) {
    if (message[i] === '\\') {
      i++;
    } else if (!depth && message[i] === '`') {
      // Only a matching run of backticks closes an inline code span.
      const rest = message.slice(i);
      const fence = /^`+/.exec(rest)[0];
      const close = [...rest.matchAll(/`+/g)].find(run => run.index > 0 && run[0] === fence);
      i += (close?.index ?? 0) + fence.length - 1;
    } else if (!depth && message.startsWith('](', i)) {
      start = ++i;
      depth = 1;
      inAngle = /^\s*</u.test(message.slice(start + 1));
    } else if (inAngle) {
      // Parentheses inside <...> are URL bytes, not Markdown delimiters.
      if (message[i] === '>') inAngle = false;
    } else if (depth && message[i] === '(') {
      depth++;
    } else if (depth && message[i] === ')') {
      depth--;
    }
  }
  return depth ? message.slice(0, start) + ' (link incomplete)' : message;
}

// These tools can end a turn without another assistant reply. Rejections can
// have a successful tool status too, so render only the confirmed result.
export function workflowResultRenderer(html) {
  const result = (entry, pattern) => entry.status === 'success' && typeof entry.resultText === 'string'
    ? pattern.exec(entry.resultText)?.[1] : undefined;
  const outcome = (label, pattern) => ({
    placement: 'standalone',
    codeflareSilent: entry => !result(entry, pattern)?.trim(),
    render({ entry }) {
      // Returning undefined would expose the underlying tool and its arguments.
      // A silent result must also leave no disclosure or space in the transcript.
      const message = result(entry, pattern);
      if (!message?.trim()) return html`<span class="codeflare-workflow-silent" hidden></span>`;
      // Use Chat's sanitized Markdown without loading images from tool results.
      const text = label ? `**${label}** · ${message}` : loopReason(message);
      return html`<formatted-text class="codeflare-workflow-result" role="status"
        .imagesEnabled=${false} .text=${text}></formatted-text>`;
    },
  });
  const wait = outcome('', /^The loop is stopped until a person replies or the work you named wakes you; the human sees: (.{1,2048})\. Do not look for other work in the meantime\.$/u);
  const completed = outcome('Goal complete', /^Goal complete: (.+)$/s);
  const blocked = outcome('Goal blocked', /^Goal blocked: (.+)$/s);
  return {
    id: 'workflow-result', target: 'tool',
    resolve(name, next) {
      if (name === 'todo_loop_block') return wait;
      if (name === 'goal_complete') return completed;
      if (name === 'goal_blocked') return blocked;
      return next();
    },
  };
}

// The pinned stock components use open shadow roots but expose no footer slot.
export function activateStatusBars({ lifetimeSignal }) {
  const shell = document.querySelector('pi-web-app')?.shadowRoot;
  if (!shell) return;
  const root = document.documentElement;
  const copyright = document.createElement('span');
  copyright.className = 'codeflare-copyright';
  let yearTimer;
  const updateYear = () => {
    const now = new Date();
    copyright.textContent = `© ${now.getFullYear()} Coreflare Inc.`;
    clearTimeout(yearTimer);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    yearTimer = setTimeout(updateYear, tomorrow - now);
  };
  const sidebars = new Map();
  // Reuse the stock live region and styling, never its execution state.
  const agents = document.createElement('div');
  agents.className = 'activity-dock codeflare-agents';
  const dot = document.createElement('span');
  dot.className = 'dot';
  const caption = document.createElement('span');
  caption.className = 'activity-text codeflare-agent-count';
  agents.append(dot);
  const attributes = { attributes: true, attributeFilter: ['data-codeflare-conversation-change', 'data-codeflare-agents'] };
  let statusRoot, layoutRoot;
  const stock = new MutationObserver(update);
  function update() {
    const nextStatus = shell.querySelector('status-bar[slot="status"]')?.shadowRoot;
    const nextLayout = shell.querySelector('conversation-layout')?.shadowRoot;
    const panels = [...shell.querySelectorAll('app-navigation-panel')]
      .map(panel => panel.shadowRoot).filter(Boolean);
    if (layoutRoot !== nextLayout || statusRoot !== nextStatus || panels.length !== sidebars.size || panels.some(panel => !sidebars.has(panel))) {
      stock.disconnect();
      stock.observe(shell, { childList: true, subtree: true });
      stock.observe(root, attributes);
      layoutRoot = nextLayout;
      if (layoutRoot) stock.observe(layoutRoot, { childList: true, subtree: true });
      statusRoot = nextStatus;
      if (statusRoot) stock.observe(statusRoot, { childList: true });
      for (const [panel, bar] of sidebars) if (!panels.includes(panel)) { bar.remove(); sidebars.delete(panel); }
      for (const panel of panels) {
        stock.observe(panel, { childList: true });
        if (sidebars.has(panel)) continue;
        const bar = document.createElement('div');
        bar.className = 'codeflare-conversation-status';
        bar.setAttribute('aria-hidden', 'true');
        sidebars.set(panel, bar);
      }
    }
    const main = statusRoot?.querySelector('.bar');
    if (main && copyright.parentNode !== main) main.append(copyright);
    const action = root.getAttribute('data-codeflare-conversation-change');
    const region = layoutRoot?.querySelector('.activity-region');
    const activity = root.getAttribute('data-codeflare-agents');
    // Share the stock badge during a turn. Keep its label, dot and live region intact.
    const foreground = region?.querySelector('.activity-dock:not(.codeflare-agents)');
    if (region && activity && !action) {
      const dock = foreground ?? agents;
      if (caption.textContent !== activity) caption.textContent = activity;
      if (caption.parentNode !== dock) dock.append(caption);
      if (foreground) agents.remove();
      else if (agents.parentNode !== region) region.prepend(agents);
    } else {
      caption.remove();
      agents.remove();
    }
    const label = action === 'new' ? 'Creating conversation…' : action === 'select' ? 'Opening conversation…' : '';
    for (const [panel, bar] of sidebars) {
      const list = panel.querySelector('.navigation-sections');
      if (list && list.nextElementSibling !== bar) list.after(bar);
      if (bar.textContent !== label) bar.textContent = label;
      bar.hidden = !label;
    }
  }
  stock.observe(shell, { childList: true, subtree: true });
  stock.observe(root, attributes);
  document.addEventListener('visibilitychange', updateYear, { signal: lifetimeSignal });
  lifetimeSignal.addEventListener('abort', () => {
    stock.disconnect();
    clearTimeout(yearTimer);
    copyright.remove();
    caption.remove();
    agents.remove();
    for (const bar of sidebars.values()) bar.remove();
  }, { once: true });
  updateYear();
  update();
}
