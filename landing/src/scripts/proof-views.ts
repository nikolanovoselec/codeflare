/** Pipeline shows both views without scripting. */
export function enhanceProofViews(nav: HTMLElement): void {
  const doc = nav.ownerDocument;
  const win = doc.defaultView!;
  const buttons = Array.from(nav.querySelectorAll('button'));
  const panels = buttons.map(button => doc.getElementById(button.getAttribute('aria-controls')!)!);
  let current = 0;

  function render() {
    nav.hidden = false;
    panels.forEach((panel, index) => {
      const selected = index === current;
      buttons[index].setAttribute('aria-pressed', String(selected));
      panel.hidden = !selected;
    });
  }

  function followLink() {
    const target = panels.findIndex(panel => `#${panel.id}` === doc.location.hash);
    if (target >= 0) current = target;
    render();
  }

  buttons.forEach((button, index) => button.addEventListener('click', () => {
    current = index;
    render();
  }));
  nav.addEventListener('keydown', event => {
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const targets = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    current = (targets[event.key as keyof typeof targets] + buttons.length) % buttons.length;
    render();
    buttons[current].focus();
  });
  win.addEventListener('hashchange', followLink);
  followLink();
}
