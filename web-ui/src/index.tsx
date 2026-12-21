import { applyAppearance } from './lib/brand';
import { watchAppReady } from './lib/app-ready';
import { render } from 'solid-js/web';
import App from './App';
import './index.css';

// Terminal-only symbols must not block first paint or application startup.
const symbols = document.querySelector<HTMLLinkElement>('#terminal-symbols');
if (symbols) symbols.media = 'all';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Root element not found');
}

applyAppearance();
render(() => <App />, root);

watchAppReady(root, () => document.dispatchEvent(new Event('app-ready')));
