/** Native links remain usable without scripting, including full-resolution zoom. */
export function enhanceWorkspace(root: HTMLElement): void {
  const nav = root.querySelector('nav')!;
  const buttons = Array.from(nav.querySelectorAll('button'));
  const views = Array.from(root.querySelectorAll('figure'));
  const dialog = root.querySelector('dialog')!;
  let current = 0;

  function select(index: number) {
    current = (index + views.length) % views.length;
    views.forEach((view, i) => {
      view.hidden = i !== current;
      buttons[i].setAttribute('aria-pressed', String(i === current));
    });
  }

  buttons.forEach((button, i) => button.addEventListener('click', () => select(i)));
  nav.addEventListener('keydown', (event) => {
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: views.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    select(target[event.key as keyof typeof target]);
    buttons[current].focus();
  });

  const strip = root.querySelector<HTMLElement>('.views')!;
  let start: Touch | undefined;
  strip.addEventListener('touchstart', (event) => {
    start = event.changedTouches[0];
  }, { passive: true });
  strip.addEventListener('touchend', (event) => {
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    start = undefined;
    if (Math.abs(dx) > Math.max(50, Math.abs(dy))) select(current + (dx < 0 ? 1 : -1));
  });

  if (typeof dialog.showModal === 'function') {
    for (const view of views) {
      const link = view.querySelector('a')!;
      link.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const photo = link.querySelector('img')!.cloneNode() as HTMLImageElement;
        photo.loading = 'eager';
        dialog.querySelector('img')?.remove();
        dialog.append(photo);
        dialog.querySelector('a')!.href = link.href;
        dialog.showModal();
      });
    }
    dialog.querySelector('button')!.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => views[current].querySelector('a')!.focus());
  }
  select(0);
  nav.hidden = false;
}
