import { createEffect, createSignal, createUniqueId, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { mdiClose } from '@mdi/js';
import Icon from '../Icon';
import '../../styles/guided-tours.css';

interface TourSpotlightProps {
  target: HTMLElement;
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

function parentOf(node: Element): Element | null {
  if (node.assignedSlot || node.parentElement) return node.assignedSlot || node.parentElement;
  const root = node.getRootNode();
  return 'host' in root ? (root as ShadowRoot).host : null;
}

// Shadow descendants already report document coordinates. Cross each document
// boundary exactly once, clipping at the frame's inner edge before projecting.
function project(target: HTMLElement, view: Bounds) {
  let { left, top, right, bottom } = target.getBoundingClientRect();
  let node: Element = target;
  if (!target.isConnected) return;
  let clipped = false;
  while (true) {
    const doc = node.ownerDocument;
    // A control can scroll behind a pane header without leaving the viewport.
    for (let pane = parentOf(node); pane && pane !== doc.documentElement; pane = parentOf(pane)) {
      if (pane.scrollWidth <= pane.clientWidth && pane.scrollHeight <= pane.clientHeight) continue;
      const style = doc.defaultView?.getComputedStyle(pane);
      if (!style) continue;
      const rect = pane.getBoundingClientRect();
      const x = rect.left + pane.clientLeft;
      const y = rect.top + pane.clientTop;
      if (style.overflowX && style.overflowX !== 'visible') {
        clipped ||= left < x || right > x + pane.clientWidth;
        left = Math.max(left, x);
        right = Math.min(right, x + pane.clientWidth);
      }
      if (style.overflowY && style.overflowY !== 'visible') {
        clipped ||= top < y || bottom > y + pane.clientHeight;
        top = Math.max(top, y);
        bottom = Math.min(bottom, y + pane.clientHeight);
      }
    }
    if (doc === document) break;
    const frame = doc.defaultView?.frameElement as HTMLIFrameElement | null;
    if (!frame?.isConnected || frame.contentDocument !== doc) return;
    const box = frame.getBoundingClientRect();
    const width = frame.clientWidth || box.width;
    const height = frame.clientHeight || box.height;
    const sx = box.width / (frame.offsetWidth || box.width || 1);
    const sy = box.height / (frame.offsetHeight || box.height || 1);
    clipped ||= left < 0 || top < 0 || right > width || bottom > height;
    left = box.left + (frame.clientLeft + Math.max(0, left)) * sx;
    right = box.left + (frame.clientLeft + Math.min(width, right)) * sx;
    top = box.top + (frame.clientTop + Math.max(0, top)) * sy;
    bottom = box.top + (frame.clientTop + Math.min(height, bottom)) * sy;
    node = frame;
  }
  clipped ||= left < view.left || right > view.right || top < view.top || bottom > view.bottom;
  left = Math.max(left, view.left);
  top = Math.max(top, view.top);
  right = Math.min(right, view.right);
  bottom = Math.min(bottom, view.bottom);
  if (right > left && bottom > top) return { left, top, right, bottom, clipped };
}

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
  const height = Math.min(limit, card.scrollHeight + 2);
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

  onMount(() => {
    let previous = document.activeElement;
    while (previous) {
      const inner: Element | null | undefined = previous.shadowRoot?.activeElement ??
        (previous as HTMLIFrameElement).contentDocument?.activeElement;
      if (!inner || inner === inner.ownerDocument.body) break;
      previous = inner;
    }
    if (!previous || previous === document.body) card.focus({ preventScroll: true });
    onCleanup(() => {
      if (card.contains(document.activeElement) && previous?.isConnected && 'focus' in previous) {
        (previous as HTMLElement).focus({ preventScroll: true });
      }
    });
  });

  createEffect(on(() => [props.target, props.index] as const, ([target]) => {
    flipped = false;
    card.scrollTop = 0;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) props.onClose();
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
      if (initial && target.isConnected && (!visible || visible.clipped)) {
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
      // Only the visual border expands. Keep it inside the panned viewport,
      // even for controls that touch a screen edge.
      const highlight = {
        left: Math.max(left + 2, hole.left - 4), top: Math.max(top + 2, hole.top - 4),
        right: Math.min(right - 2, hole.right + 4), bottom: Math.min(bottom - 2, hole.bottom + 4),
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
    onCleanup(() => {
      drawing?.cancel();
      cancelAnimationFrame(frame);
      for (const win of windows) win.removeEventListener('keydown', escape, true);
    });
  }));

  return <div class="tour-spotlight" ref={layer} on:click={event => event.stopPropagation()}
    on:pointerdown={event => event.stopPropagation()} on:mousedown={event => event.stopPropagation()}>
    {Array.from({ length: 4 }, (_, i) => <div class="tour-shield" data-testid="tour-shield"
      aria-hidden="true" ref={node => { shields[i] = node; }} />)}
    <div class="tour-ring" aria-hidden="true" ref={ring} />
    <svg class="tour-connector" aria-hidden="true">
      <defs>
        <marker id={`${id}-port`} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="5" refY="5">
          <circle cx="5" cy="5" r="3.5" fill="var(--color-bg-tertiary)" stroke-dasharray="none" />
        </marker>
      </defs>
      <path ref={connector} pathLength="1" marker-start={`url(#${id}-port)`} />
    </svg>
    <div class="tour-card" role="dialog" tabIndex={-1} ref={card}
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} on:keydown={event => event.stopPropagation()}>
      <div class="tour-heading">
        <span>{props.tour}</span>
        <button type="button" aria-label="Close tour" on:click={() => props.onClose()}><Icon path={mdiClose} size={20} /></button>
      </div>
      <div aria-live="polite" aria-atomic="true">
        <span class="tour-progress">Step {props.index + 1} of {props.count}</span>
        <h2 id={`${id}-title`}>{props.title}</h2>
        <p id={`${id}-body`}>{props.body}</p>
      </div>
      <div class="tour-actions">
        <button type="button" class="tour-disable" on:click={() => props.onDisable()}>Turn off tours</button>
        <Show when={movable()}><button type="button" on:click={() => { flipped = !flipped; }}>Move tour</button></Show>
        <button type="button" disabled={props.index === 0} on:click={() => props.onBack()}>Back</button>
        <button type="button" class="tour-next" on:click={() => props.onNext()}>
          {props.index === props.count - 1 ? 'Finish' : 'Next'}
        </button>
      </div>
    </div>
  </div>;
}

export default function TourSpotlight(props: TourSpotlightProps) {
  return <Portal><SpotlightLayer {...props} /></Portal>;
}
