// Apply Codeflare's narrow UI fixes to the locked stock client at build time.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('./node_modules/@jmfederico/pi-web/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (manifest.name !== '@jmfederico/pi-web' || manifest.version !== '1.202611.6') {
  throw new Error('Review the client patches against the new Pi Web artifact');
}
const assets = new URL('dist/client/assets/', root);
const mains = readdirSync(assets).filter(name => /^main-[\w-]+\.js$/.test(name));
if (mains.length !== 1) throw new Error('Expected one pinned Pi Web main asset');
const path = new URL(join(mains[0]), assets);
const label = 'codeflarePickerModelLabel';
const modelLabels = [
  ['function NN(e){', `function ${label}(e){return e.provider===\`codeflare-gateway\`&&e.name||e.id||\`\`}function NN(e){`],
  ['model:e.id}):e.id}</span>', `model:${label}(e)}):${label}(e)}</span>`],
  ['this.renderDefaultPin(n,e.name??e.id,e.enabled)', `this.renderDefaultPin(n,e.provider===\`codeflare-gateway\`?${label}(e):e.name??e.id,e.enabled)`],
  ['model:r}):r},description:n', `model:${label}(e)}):${label}(e)},description:n`],
  ['let t=e.model?.id??G.t(`noModel`),n=e.model?.provider', `let t=e.model?.provider===\`codeflare-gateway\`?${label}(e.model):e.model?.id??G.t(\`noModel\`),n=e.model?.provider`],
];
function replaceReviewed(source, replacements) {
  if (replacements.every(([, changed]) => source.split(changed).length === 2)) return source;
  for (const [original, changed] of replacements) {
    if (source.includes(changed) || source.split(original).length !== 2) {
      throw new Error(`Pinned Pi Web client source drift: ${original}`);
    }
  }
  return replacements.reduce((result, [original, changed]) => result.replace(original, changed), source);
}

export function patchPiWebModelPicker(source) {
  return replaceReviewed(source, modelLabels);
}

export function patchPiWebUserText(source) {
  // On snapshot reconciliation a new entry ID changes intentKey. For already
  // rendered, unchanged user text, refresh sanitized Markdown before painting
  // rather than flashing the whitespace-preserving source. Preview work stays deferred.
  const boundary = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`))}connectedCallback()';
  const next = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`),'
    + 'e.has(`intentKey`)&&this.content!==void 0&&this.text===this.displayedText&&this.closest(`article.msg.user`)&&'
    + '(this.formatMarkdown(),this.phase===`preview`&&this.showMarkdown()))}connectedCallback()';
  return replaceReviewed(source, [[boundary, next]]);
}

export function patchPiWebDialogDismissal(source) {
  // Keep the stock countdown and manual controls. Collapse the card's layout
  // space before the stock callback removes it, rather than fading it in place.
  const tick = 'this.dismissSeconds<=0&&this.dismissClosed(e)';
  const collapse = `this.dismissSeconds<=0&&this.codeflareCollapseAnsweredDialog(e)`;
  const boundary = 'dismissClosed(e){this.keepVisible(),this.onDismiss?.(e.dialog.dialogId)}';
  const keepVisible = 'this.autoDismissCancelled=!0,this.stopDismissTimer()}syncDismissTimer()';
  const cancelCollapse = 'this.autoDismissCancelled=!0,this.stopDismissTimer(),this.codeflareDialogCollapse?.cancel()}syncDismissTimer()';
  const closedActions = '.closed-actions { display: flex; flex: 0 1 auto; min-width: 0; }';
  const collapseStyles = `${closedActions}
    :host([data-codeflare-collapsing]) {
      position: relative; z-index: 1; overflow: clip; pointer-events: none;
    }
    :host([data-codeflare-collapsing]) .closed-card {
      position: absolute; inset-inline: 0; inset-block-end: 0;
    }
    :host([data-codeflare-collapsing]) :is(.closed-actions, .auto-dismiss) button {
      pointer-events: auto;
    }`;
  const withCollapse = `${boundary}
    async codeflareCollapseAnsweredDialog(outcome) {
      this.stopDismissTimer();
      if (outcome.reason !== 'answered' || document.hidden
          || matchMedia('(prefers-reduced-motion: reduce)').matches || !this.animate) {
        this.dismissClosed(outcome);
        return;
      }
      const height = this.getBoundingClientRect().height + 'px';
      const marginBottom = getComputedStyle(this).marginBottom;
      // Move the fading content with the receding bottom edge of the scrollable box.
      const animation = this.animate([
        { height, marginBottom, overflowClipMargin: height, opacity: 1 },
        { height: '0px', marginBottom: '0px', overflowClipMargin: height, opacity: 0 },
      ], { duration: 1000, easing: 'ease-out', fill: 'forwards' });
      this.setAttribute('data-codeflare-collapsing', '');
      this.codeflareDialogCollapse = animation;
      try {
        await animation.finished.catch(() => {});
        if (this.isConnected && this.outcome?.dialog.dialogId === outcome.dialog.dialogId
            && !this.autoDismissCancelled) this.dismissClosed(outcome);
      } finally {
        if (this.codeflareDialogCollapse === animation) {
          this.codeflareDialogCollapse = undefined;
          this.removeAttribute('data-codeflare-collapsing');
        }
        animation.cancel();
      }
    }`;
  return replaceReviewed(source, [[tick, collapse], [boundary, withCollapse], [keepVisible, cancelCollapse],
    [closedActions, collapseStyles]]);
}

const source = readFileSync(path, 'utf8');
const patched = patchPiWebDialogDismissal(patchPiWebUserText(patchPiWebModelPicker(source)));
if (patched !== source) writeFileSync(path, patched);
