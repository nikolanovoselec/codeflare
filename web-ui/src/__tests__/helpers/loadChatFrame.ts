import { fireEvent } from '@solidjs/testing-library';

// A mounted iframe has not yet revealed its document. Supply a loaded shell
// for tests of retained visibility that do not exercise transcript startup.
export function loadChatFrame(frame: HTMLElement, prepare?: (app: HTMLElement) => void) {
  if (!(frame instanceof HTMLIFrameElement)) throw new Error('Expected Pi Chat iframe');
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(doc, 'URL', { value: frame.src });
  const app = doc.body.appendChild(doc.createElement('pi-web-app'));
  prepare?.(app);
  Object.defineProperty(frame, 'contentDocument', { value: doc, configurable: true });
  fireEvent.load(frame);
  return frame;
}
