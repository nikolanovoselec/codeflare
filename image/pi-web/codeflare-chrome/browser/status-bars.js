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
  let statusRoot;
  const stock = new MutationObserver(update);
  function update() {
    const nextStatus = shell.querySelector('status-bar[slot="status"]')?.shadowRoot;
    const panels = [...shell.querySelectorAll('app-navigation-panel')]
      .map(panel => panel.shadowRoot).filter(Boolean);
    if (statusRoot !== nextStatus || panels.length !== sidebars.size || panels.some(panel => !sidebars.has(panel))) {
      stock.disconnect();
      stock.observe(shell, { childList: true, subtree: true });
      stock.observe(root, { attributes: true, attributeFilter: ['data-codeflare-conversation-change'] });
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
    const label = action === 'new' ? 'Creating conversation…' : action === 'select' ? 'Opening conversation…' : '';
    for (const [panel, bar] of sidebars) {
      const list = panel.querySelector('.navigation-sections');
      if (list && list.nextElementSibling !== bar) list.after(bar);
      if (bar.textContent !== label) bar.textContent = label;
      bar.hidden = !label;
    }
  }
  stock.observe(shell, { childList: true, subtree: true });
  stock.observe(root, { attributes: true, attributeFilter: ['data-codeflare-conversation-change'] });
  document.addEventListener('visibilitychange', updateYear, { signal: lifetimeSignal });
  lifetimeSignal.addEventListener('abort', () => {
    stock.disconnect();
    clearTimeout(yearTimer);
    copyright.remove();
    for (const bar of sidebars.values()) bar.remove();
  }, { once: true });
  updateYear();
  update();
}
