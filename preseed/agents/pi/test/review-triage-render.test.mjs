import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const pkg = process.env.CODEFLARE_PI_PACKAGE_ROOT
  ? pathToFileURL(`${process.env.CODEFLARE_PI_PACKAGE_ROOT}/`)
  : new URL('../', import.meta.resolve('@earendil-works/pi-coding-agent'));
const { CustomMessageComponent } = await import(new URL('dist/modes/interactive/components/custom-message.js', pkg));
const { initTheme } = await import(new URL('dist/modes/interactive/theme/theme.js', pkg));

test('renders one readable triage in the native Code transcript', () => {
  initTheme('dark');
  const message = {
    role: 'custom', customType: 'pr-boundary-triage-report', display: true,
    content: [
      '## Codelfare Review System Triage: PR #42', '',
      '| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |',
      '|---|---|---|---|---|',
      '| Stop diagnostics | Confirmed | Add request ID \\| stage | Narrow | fix: Diagnose \\<admission\\> |',
    ].join('\n'),
  };
  const visible = new CustomMessageComponent(message).render(160).map(stripVTControlCharacters).join('\n');
  for (const text of ['Codelfare Review System Triage: PR #42', 'Stop diagnostics', 'Add request ID | stage', 'fix: Diagnose <admission>']) {
    assert.equal(visible.split(text).length - 1, 1, visible);
  }
  assert.doesNotMatch(visible, /\|---\|/);
});
