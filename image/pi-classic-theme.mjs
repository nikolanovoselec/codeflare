import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Classic xterm reports transparent black for OSC 11. Use Pi's own system color
// calculation for every non-panel role, not the unrelated built-in dark theme.
function rgb(hex) {
  const [r, g, b] = hex.match(/../g).map(channel => Number.parseInt(channel, 16));
  return { r, g, b };
}
export const terminalColors = {
  foreground: rgb('e4e4f0'), background: rgb('000000'),
  palette: ['1a2332', 'ef4444', '22c55e', 'eab308', '3b82f6', 'a855f7', '06b6d4', 'e4e4f0',
    '627088', 'f87171', '4ade80', 'facc15', '60a5fa', 'c084fc', '22d3ee', 'ffffff'].map(rgb),
};

export async function classicTheme(modules) {
  const dir = join(modules, '@earendil-works/pi-coding-agent/dist/modes/interactive/theme');
  const { generateSystemThemeColors } = await import(join(dir, 'system-theme.js'));
  const { colors } = generateSystemThemeColors(terminalColors);
  // SGR has no alpha. Only these four Codeflare fills are mapped to translucent
  // backgrounds by the primary Classic terminal in terminal.css.
  return { name: 'Codeflare', appearance: 'dark', colors: { ...colors,
    userMessageBg: '#014a65', toolPendingBg: '#34353b', toolSuccessBg: '#154d32', toolErrorBg: '#602927',
  } };
}

if (import.meta.main) {
  const root = '/opt/codeflare/pi-agent';
  writeFileSync(join(root, 'Codeflare.json'), JSON.stringify(await classicTheme(join(root, 'npm/node_modules'))));
}
