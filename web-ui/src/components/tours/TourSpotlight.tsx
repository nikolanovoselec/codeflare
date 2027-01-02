import { project } from '../../lib/guided-tours/project';
import { createEffect, createMemo, createSignal, createUniqueId, onSettled, Show, untrack } from 'solid-js';
import { Portal } from '@solidjs/web';
import { mdiArrowRight, mdiClose, mdiCompassOutline } from '@mdi/js';
import Icon from '../Icon';
import '../../styles/guided-tours.css';

interface TourSpotlightProps {
  target: HTMLElement;
  preventScroll?: boolean;
  inset?: boolean;
  title: string;
  body: string;
  tour: string;
  index: number;
  count: number;
  onBack: () => void;
  onNext: () => void;
  onClose: () => void;
  onDisable: () => void;
}

type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

function pixels(style: CSSStyleDeclaration, key: 'left' | 'top' | 'width' | 'height' | 'maxHeight', value: number) {
  const next = `${value}px`;
  if (style[key] !== next) style[key] = next;
}

function box(node: HTMLElement, left: number, top: number, right: number, bottom: number) {
  pixels(node.style, 'left', left);
  pixels(node.style, 'top', top);
  pixels(node.style, 'width', right - left);
  pixels(node.style, 'height', bottom - top);
}

// Bend toward the card centre, keeping the join off its rounded corners.
function dock(origin: number, offset: number, length: number) {
  const inset = Math.min(24, length / 2);
  const shift = clamp(offset + length / 2 - origin, -32, 32);
  return clamp(origin + shift, offset + inset, offset + length - inset);
}

function place(card: HTMLElement, bounds: Bounds, ring: Bounds, flipped: boolean) {
  const minGap = 24;
  const { left, right, top, bottom } = bounds;
  const w = Math.max(0, right - left);
  const h = Math.max(0, bottom - top);
  const horizontal = Math.max(ring.left - left, right - ring.right) - minGap;
  const vertical = Math.max(ring.top - top, bottom - ring.bottom) - minGap;
  const phone = w <= 600 && h >= w;
  const landscape = w > h && h <= 500;
  const overlap = horizontal < 224 && vertical < 96;
  const side = overlap ? landscape : horizontal >= 224 &&
    (vertical < 96 || (!phone && (landscape || horizontal >= 360 || vertical < 200)));
  const width = side ? Math.min(376, overlap ? w / 2 : horizontal) : phone ? w : Math.min(w, 376);
  const limit = side ? h : overlap ? h / 2 : vertical;
  pixels(card.style, 'width', width);
  pixels(card.style, 'maxHeight', limit);
  const height = Math.min(limit, card.scrollHeight + 2 * card.clientTop);
  // Lengthen the connector only with space the fitted card doesn't need.
  const spare = side ? horizontal - width : vertical - height;
  const gap = minGap + clamp(spare, 0, 40);
  let x = clamp((ring.left + ring.right - width) / 2, left, right - width);
  let y = clamp((ring.top + ring.bottom - height) / 2, top, bottom - height);
  let path = '';
  if (overlap) {
    if (side) x = flipped ? left : right - width;
    else y = flipped ? top : bottom - height;
  } else if (side) {
    const after = right - ring.right >= ring.left - left;
    x = after ? ring.right + gap : ring.left - gap - width;
    const start = after ? ring.right : ring.left;
    const end = after ? x : x + width;
    const cy = (ring.top + ring.bottom) / 2;
    const mid = (start + end) / 2;
    const ey = dock(cy, y, height);
    path = `M ${start} ${cy} C ${mid} ${cy} ${mid} ${ey} ${end} ${ey}`;
  } else {
    const below = bottom - ring.bottom >= ring.top - top;
    y = below ? ring.bottom + gap : ring.top - gap - height;
    const start = below ? ring.bottom : ring.top;
    const end = below ? y : y + height;
    const cx = (ring.left + ring.right) / 2;
    const mid = (start + end) / 2;
    const ex = dock(cx, x, width);
    path = `M ${cx} ${start} C ${cx} ${mid} ${ex} ${mid} ${ex} ${end}`;
  }
  pixels(card.style, 'left', x);
  pixels(card.style, 'top', y);
  return { overlap, path };
}

function SpotlightLayer(props: TourSpotlightProps) {
  const id = createUniqueId();
  const [movable, setMovable] = createSignal(false);
  let layer!: HTMLDivElement;
  let ring!: HTMLDivElement;
  let connector!: SVGPathElement;
  let card!: HTMLDivElement;
  const shields: HTMLDivElement[] = [];
  let flipped = false;
  let launcher: HTMLButtonElement | undefined;
  const dismiss = () => {
    // Chromium can blur a focused portal child while it is still connected.
    // Return focus before dismissal, but never take it back from the target.
    if (launcher?.isConnected && card.contains(document.activeElement)) launcher.focus({ preventScroll: true });
    props.onClose();
  };

  onSettled(() => {
    let previous = document.activeElement;
    while (previous) {
      const inner: Element | null | undefined = previous.shadowRoot?.activeElement ??
        (previous as HTMLIFrameElement).contentDocument?.activeElement;
      if (!inner || inner === inner.ownerDocument.body) break;
      previous = inner;
    }
    // Portal teardown can detach the card before its child cleanup runs.
    let focused = false;
    const entered = () => { focused = true; };
    const left = () => { if (card.isConnected) focused = false; };
    card.addEventListener('focusin', entered);
    card.addEventListener('focusout', left);
    if (previous instanceof HTMLButtonElement && previous.matches('.operator-tour-button')) launcher = previous;
    if (!previous || previous === document.body || launcher) card.focus({ preventScroll: true });
    return () => {
      card.removeEventListener('focusin', entered);
      card.removeEventListener('focusout', left);
      const lostOnDetach = focused && !card.isConnected && document.activeElement === document.body;
      if ((lostOnDetach || card.contains(document.activeElement)) && previous?.isConnected && 'focus' in previous) {
        (previous as HTMLElement).focus({ preventScroll: true });
      }
    };
  });

  // DOM observations can rebuild the sequence without changing the step.
  const targetElement = createMemo(() => props.target);
  const stepIndex = createMemo(() => props.index);
  const stepLabel = () => `Step ${stepIndex() + 1} of ${props.count}`;
  createEffect(() => [targetElement(), stepIndex()] as const, ([target]) => {
    // Step geometry is fixed until the measured target or index changes.
    // Do not read the host's Show accessor from the effect or animation frame.
    const { inset, preventScroll } = untrack(() => ({ inset: props.inset, preventScroll: props.preventScroll }));
    flipped = false;
    card.scrollTop = 0;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      // A picker or discard dialog can open between the last mutation and
      // the next paint. Its Escape handler must win even during that frame.
      if (target.closest('.operator-management,.operator-dropdown') && (
        document.querySelector('.operator-discard[open], .operator-grant-picker [role=listbox]:not([hidden] *), .operator-role-help:not([hidden] *)')
        || (event.target instanceof Element && event.target.closest('#operator-search input'))
      )) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) dismiss();
    };
    const windows = new Set<Window>([window]);
    for (let win = target.ownerDocument.defaultView; win && win !== window; win = win.frameElement?.ownerDocument.defaultView ?? null) {
      windows.add(win);
    }
    for (const win of windows) win.addEventListener('keydown', escape, true);

    let frame: number;
    let drawing: Animation | undefined;
    const update = (initial = false) => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? window.innerWidth);
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const view = { left, top, right, bottom };
      const style = getComputedStyle(layer);
      const bounds = {
        left: left + (parseFloat(style.paddingLeft) || 12),
        top: top + (parseFloat(style.paddingTop) || 12),
        right: right - (parseFloat(style.paddingRight) || 12),
        bottom: bottom - (parseFloat(style.paddingBottom) || 12),
      };
      let visible = project(target, view);
      if (initial && !preventScroll && target.isConnected && (!visible || visible.clipped)) {
        target.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        visible = project(target, view);
      }
      const hole = visible ?? { left, top, right: left, bottom: top };
      // Four real hit surfaces, no padded click-through halo or synthetic clicks.
      box(shields[0], left, top, right, hole.top);
      box(shields[1], left, hole.bottom, right, bottom);
      box(shields[2], left, hole.top, hole.left, hole.bottom);
      box(shields[3], hole.right, hole.top, right, hole.bottom);
      if (ring.hidden !== !visible) ring.hidden = !visible;
      // Keep adjacent task actions visually separate without shrinking their tap areas.
      const padding = inset ? -Math.min(4, (hole.right - hole.left) / 8, (hole.bottom - hole.top) / 8) : 4;
      const highlight = {
        left: Math.max(left + 2, hole.left - padding), top: Math.max(top + 2, hole.top - padding),
        right: Math.min(right - 2, hole.right + padding), bottom: Math.min(bottom - 2, hole.bottom + padding),
      };
      box(ring, highlight.left, highlight.top, highlight.right, highlight.bottom);
      const { overlap, path } = place(card, bounds, highlight, flipped);
      setMovable(overlap);
      if (!visible || !path) {
        if (connector.hasAttribute('d')) connector.removeAttribute('d');
      } else if (connector.getAttribute('d') !== path) {
        connector.setAttribute('d', path);
      }
      if (initial && visible && path && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
        drawing = connector.animate?.([
          { strokeDashoffset: '1', strokeWidth: '3px' },
          { strokeDashoffset: '0', strokeWidth: '2px' },
        ], { duration: 320, easing: 'cubic-bezier(.2,.7,.3,1)' });
      }
      // Transforms, nested scrolling and keyboard panning need not resize either element.
      frame = requestAnimationFrame(() => update());
    };
    update(true);
    return () => {
      drawing?.cancel();
      cancelAnimationFrame(frame);
      for (const win of windows) win.removeEventListener('keydown', escape, true);
    };
  });

  return <div class="tour-spotlight" ref={layer} onClick={event => event.stopPropagation()}
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
    {Array.from({ length: 4 }, (_, i) => <div class="tour-shield" data-testid="tour-shield"
      aria-hidden="true" ref={node => { shields[i] = node; }} />)}
    <div class="tour-ring" aria-hidden="true" ref={ring} />
    <svg class="tour-connector" aria-hidden="true">
      <defs>
        <marker id={`${id}-port`} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="5" refY="5">
          <circle cx="5" cy="5" r="3.5" fill="var(--color-bg-tertiary)" stroke-dasharray="none" />
        </marker>
        <marker id={`${id}-join`} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="5" refY="5">
          <circle cx="5" cy="5" r="3.5" fill="var(--tour-accent)" stroke="none" />
        </marker>
      </defs>
      <path ref={connector} pathLength="1" marker-start={`url(#${id}-port)`} marker-end={`url(#${id}-join)`} />
    </svg>
    <div class="tour-card" role="dialog" tabindex={-1} ref={card}
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} onKeyDown={event => event.stopPropagation()}>
      <button type="button" class="tour-close" aria-label="Close tour" onClick={dismiss}>
        <Icon path={mdiClose} size={20} aria-hidden="true" />
      </button>
      <div aria-live="polite" aria-atomic="true">
        <div class="tour-heading" role="progressbar" aria-label={props.tour} aria-valuemin={0}
          aria-valuenow={stepIndex() + 1} aria-valuemax={props.count} aria-valuetext={stepLabel()}>
          <span class="tour-compass" aria-hidden="true">
            <svg viewBox="0 0 44 44" width="44" height="44" fill="none" stroke-width="2.5">
              <circle cx="22" cy="22" r="20" stroke="currentColor" />
              <circle cx="22" cy="22" r="20" stroke="var(--tour-accent)" stroke-linecap="round"
                transform="rotate(-90 22 22)" pathLength="1" stroke-dasharray={`${(stepIndex() + 1) / props.count} 1`} />
            </svg>
            <Icon path={mdiCompassOutline} size={24} />
          </span>
          <div>
            <span class="tour-identity">Guided tour</span>
            <div class="tour-progress"><strong>{props.tour}</strong><span>{stepLabel()}</span></div>
          </div>
        </div>
        <h2 id={`${id}-title`}>{props.title}</h2>
        <p id={`${id}-body`}>{props.body}</p>
      </div>
      <div class="tour-actions">
        <button type="button" class="tour-disable" onClick={() => props.onDisable()}>Turn off tours</button>
        <Show when={movable()}><button type="button" onClick={() => { flipped = !flipped; }}>Move tour</button></Show>
        <div class="tour-navigation">
          <button type="button" disabled={props.index === 0} onClick={() => props.onBack()}>Back</button>
          <button type="button" class="tour-next" onClick={() => props.onNext()}>
            {props.index === props.count - 1 ? 'Finish' : 'Next'}
            <Show when={props.index < props.count - 1}><Icon path={mdiArrowRight} size={18} aria-hidden="true" /></Show>
          </button>
        </div>
      </div>
    </div>
  </div>;
}

export default function TourSpotlight(props: TourSpotlightProps) {
  return <Portal><SpotlightLayer {...props} /></Portal>;
}
