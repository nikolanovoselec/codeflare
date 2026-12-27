type Shortcuts = Record<string, string | null>;
type Composer = HTMLElement & { shortcuts: Shortcuts };
type Controller = { hostUpdated(): void };

// Only the embedded editor gets this override. Pi Web still handles composition,
// completion selection, explicit Shift, disabled sends and mobile keyboard events.
export function bindVibeEnter(shell: ShadowRoot) {
  const app = shell.host as Element & {
    addController?(controller: Controller): void;
    removeController?(controller: Controller): void;
  };
  let restore: (() => void) | undefined;
  const controller = {
    hostUpdated() {
      const editor = shell.querySelector<Composer>('main.chat-view > conversation-layout [slot="composer"] prompt-editor');
      if (editor?.shortcuts?.['composer.send.mobile'] === 'enter') return;
      restore?.();
      restore = undefined;
      if (!editor?.shortcuts) return;
      const original = editor.shortcuts;
      const local = { ...original, 'composer.send.mobile': 'enter' };
      editor.shortcuts = local;
      restore = () => {
        if (editor.shortcuts === local) editor.shortcuts = original;
      };
    },
  };
  app.addController?.(controller);
  controller.hostUpdated();
  return () => {
    app.removeController?.(controller);
    restore?.();
  };
}
