// Inlined before the stylesheets. No framework, font or network dependency.
(() => {
  const root = document.documentElement;
  const name = root.dataset.brandTitle ? decodeURIComponent(root.dataset.brandTitle) : root.dataset.wordmark;
  root.style.setProperty('--boot-length', String(name.length));
  function applyBootAccent() {
    try {
      const color = root.dataset.brandAccent || JSON.parse(localStorage.getItem('codeflare-settings'))?.accentColor;
      if (typeof color === 'string' && /^#?(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(color)) {
        root.style.setProperty('--boot-accent', '#' + color.replace(/^#/, ''));
      }
    } catch { /* Storage is optional. */ }
  }
  applyBootAccent();

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let shuffle;
  function show() {
    const word = document.getElementById('app-boot')?.firstElementChild;
    if (!word) {
      document.addEventListener('DOMContentLoaded', show, { once: true });
      return;
    }
    word.textContent = name;
    if (root.dataset.brandIcon && (matchMedia('(display-mode: standalone)').matches || navigator.standalone)) {
      const icon = document.createElement('img');
      icon.alt = '';
      icon.src = '/branding/' + root.dataset.brandIcon + '/192.png';
      icon.onerror = () => icon.remove();
      document.getElementById('app-boot').append(icon);
    }
    if (motion.matches) return;
    // Resolve left to right, then hold the readable name before repeating.
    let frame = 0;
    shuffle = setInterval(() => {
      frame = (frame + 1) % 36;
      if (motion.matches) {
        clearInterval(shuffle);
        word.textContent = name;
      } else if (frame <= 16) {
        const fixed = Math.floor(name.length * frame / 16);
        word.textContent = name.slice(0, fixed) + name.slice(fixed).replace(/\S/g, () => chars[Math.floor(Math.random() * chars.length)]);
      }
    }, 50);
  }
  const delay = setTimeout(show, 150);

  function dismiss() {
    document.removeEventListener('DOMContentLoaded', show);
    clearTimeout(delay);
    clearInterval(shuffle);
    const loader = document.getElementById('app-boot');
    const word = loader.firstElementChild;
    if (!word.textContent || motion.matches || !loader.animate) return loader.remove();
    word.textContent = name;
    const fade = loader.animate([{ opacity: 1 }, { opacity: 0 }], 120);
    fade.onfinish = fade.oncancel = () => loader.remove();
  }
  document.addEventListener('app-ready', dismiss, { once: true });
  root.dataset.booting = '';
})();
