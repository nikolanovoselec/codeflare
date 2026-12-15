/** Watch only the router outlet, not the workspace or its ongoing session activity. */
export function watchAppReady(root: HTMLElement, ready: () => void) {
  const check = () => {
    const page = root.firstElementChild;
    if (!page || page.hasAttribute('data-app-pending')) return;
    observer.disconnect();
    ready();
  };
  const observer = new MutationObserver(check);
  observer.observe(root, { childList: true });
  check();
  return () => observer.disconnect();
}
