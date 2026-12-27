const readingPauseSeconds = 1.5;

/** Keep the same DOM and animation timelines when the comparison moves into the dialog. */
export function comparisons(strip: HTMLElement, dialog: HTMLDialogElement, toggle: HTMLButtonElement,
  next: () => void, refresh: () => void) {
  const doc = strip.ownerDocument;
  const narrow = doc.defaultView!.matchMedia('(max-width: 750px)');
  const touchView = () => narrow.matches || doc.defaultView!.matchMedia('(pointer: coarse)').matches;
  function holdDesktop() {
    if (touchView()) return;
    manual = true;
    fade?.cancel();
    clock?.pause();
  }
  let choice: number | undefined;
  let manual = false;
  let clock: Animation | undefined;
  let fade: Animation | undefined;
  let lastShot: HTMLElement | undefined;
  let enlarged: HTMLElement | undefined;
  let phoneSplit: number | undefined;
  const stages = Array.from(strip.querySelectorAll<HTMLElement>('.comparison'));
  let current: HTMLElement[] = [];
  let animations: Animation[] = [];
  const progress = strip.querySelector<HTMLElement>('.track span')!;
  let typing: ReturnType<typeof typePrompts> | undefined;
  let selecting: HTMLElement | undefined;

  function containsSelection(stage: HTMLElement) {
    const selection = doc.getSelection();
    return selection && !selection.isCollapsed && stage.contains(selection.anchorNode);
  }

  // Keep the selected characters stable, including across the loop boundary.
  doc.addEventListener('selectionchange', () => {
    const selected = stages.find(containsSelection);
    if (selected === selecting) return;
    selecting = selected;
    refresh();
  });

  const guides = Array.from(strip.querySelectorAll<SVGGElement>('[data-guide]'), group => ({
    group, blue: !!group.closest('[data-track=blue]'), points: group.dataset.guide!.split(' ').map(Number),
  }));

  function render(stage: HTMLElement, value = (stage === enlarged ? phoneSplit : undefined) ?? choice ?? (narrow.matches ? 100 : 50)) {
    const slider = stage.querySelector<HTMLElement>('[role=slider]')!;
    const unit = stage.classList.contains('phones') ? 'cqw' : '%';
    stage.style.setProperty('--divider', `${value}${unit}`);
    const slant = Math.min(7, value, 100 - value);
    stage.style.setProperty('--slant', `${slant}${unit}`);
    // Never leave half a label or a detached line on the opposite side.
    if (guides.length && stage.contains(guides[0].group)) {
      for (const { group, blue, points } of guides) {
        let clipped = false;
        for (let i = 0; i < points.length; i += 2) {
          const edge = 9.6 * (value + slant * (points[i + 1] / 300 - 1));
          if (blue ? points[i] < edge + 2 : points[i] > edge - 2) { clipped = true; break; }
        }
        group.toggleAttribute('hidden', clipped);
      }
    }
    slider.setAttribute('aria-valuenow', String(value));
    const ide = stage.hasAttribute('data-ide');
    slider.setAttribute('aria-valuetext', ide ? `${value}% light, ${100 - value}% dark` : `${value}% coral, ${100 - value}% blue`);
  }

  for (const stage of stages) {
    const links = Array.from(stage.querySelectorAll('a'));
    let opener: HTMLAnchorElement;
    const candidates = new Map<HTMLImageElement, string>();
    const link = links[0];
    const surface = links.length > 1 ? stage : link;
    const slider = stage.querySelector<HTMLElement>('[role=slider]')!;
    const figure = stage.closest('figure')!;
    const fallback = figure.querySelector('figcaption a') as HTMLAnchorElement;
    const value = () => Number(slider.getAttribute('aria-valuenow'));
    const choose = (amount: number) => {
      holdDesktop();
      const split = Math.min(100, Math.max(0, Math.round(amount)));
      if (stage === enlarged && phoneSplit !== undefined) phoneSplit = split;
      else choice = split;
      stages.forEach(item => render(item));
    };
    render(stage);
    stage.dataset.ready = '';
    slider.hidden = false;
    const zoomable = typeof dialog.showModal === 'function';
    if (fallback) fallback.hidden = zoomable;
    for (const item of links) {
      item.draggable = false;
      const poster = item.querySelector('img')!;
      if (item.dataset.opening && !poster.naturalWidth) {
        item.dataset.pending = '';
        const ready = () => { delete item.dataset.pending; };
        poster.addEventListener('load', ready, { once: true });
        poster.addEventListener('error', ready, { once: true });
      }
    }

    slider.addEventListener('focus', holdDesktop);
    slider.addEventListener('keydown', event => {
      const target = { ArrowLeft: value() - 5, ArrowDown: value() - 5, ArrowRight: value() + 5,
        ArrowUp: value() + 5, Home: 0, End: 100 };
      if (!Object.hasOwn(target, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      choose(target[event.key as keyof typeof target]);
    });
    let drag: { id: number; previous?: number; start: number; x: number; y: number; grip: boolean; moved: boolean } | undefined;
    let suppressClick = false;
    stage.addEventListener('pointerdown', event => {
      if (drag || event.button > 0) return;
      suppressClick = false;
      const grip = slider.contains(event.target as Node);
      if (!grip && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || containsSelection(stage))) return;
      drag = { id: event.pointerId, previous: phoneSplit ?? choice, start: value(),
        x: event.clientX, y: event.clientY, grip, moved: false };
      if (grip) {
        slider.setPointerCapture(event.pointerId);
        holdDesktop();
      }
    });
    stage.addEventListener('dragstart', event => { if (drag) event.preventDefault(); });
    stage.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      if (!drag.grip && !drag.moved) {
        const dy = event.clientY - drag.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
        if (Math.abs(dx) <= Math.abs(dy) || containsSelection(stage)) {
          drag = undefined;
          return;
        }
        surface.setPointerCapture(event.pointerId);
      }
      const rect = surface.getBoundingClientRect();
      if (!rect.width) return;
      drag.moved = true;
      // Only the grip tracks the absolute pointer. Anywhere else, keep the
      // starting offset so placing a finger on the image never jumps the split.
      choose(drag.grip ? (event.clientX - rect.left) / rect.width * 100 : drag.start + dx / rect.width * 100);
    });
    stage.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      suppressClick = drag.moved && !drag.grip;
      drag = undefined;
    });
    const cancel = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      if (stage === enlarged && phoneSplit !== undefined) phoneSplit = drag.previous;
      else choice = drag.previous;
      drag = undefined;
      stages.forEach(item => render(item));
    };
    stage.addEventListener('pointercancel', cancel);
    stage.addEventListener('lostpointercapture', event => {
      // Touch initially captures the child under the finger, then transfers
      // capture to the comparison when a horizontal gesture is recognized.
      if (event.target === slider || event.target === surface) cancel(event);
    });
    for (const item of links) item.addEventListener('click', event => {
      if (suppressClick && event.detail) {
        suppressClick = false;
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !zoomable) return;
      if (containsSelection(stage)) { event.preventDefault(); return; }
      const rect = surface.getBoundingClientRect();
      if (rect.width && value() > 0 && value() < 100 && (event.detail || event.clientX)) {
        const edge = value() + Math.min(7, value(), 100 - value()) * (2 * (event.clientY - rect.top) / rect.height - 1);
        choose((event.clientX - rect.left) / rect.width * 100 < edge ? 100 : 0);
        if (!touchView()) { event.preventDefault(); return; }
      }
      event.preventDefault();
      if (enlarged) return;
      clock?.pause();
      opener = item;
      figure.style.minHeight = `${figure.offsetHeight}px`;
      if (links.length > 1) {
        // The wide divider crosses three phones. Zoom only the chosen phone.
        if (!narrow.matches) phoneSplit = (links.indexOf(item) + .5) * 100 > value() * links.length ? 0 : 100;
        for (const sibling of links) sibling.hidden = sibling !== item;
      }
      enlarged = stage;
      for (const image of item.querySelectorAll('img[srcset]')) {
        candidates.set(image, image.srcset);
        image.removeAttribute('srcset');
      }
      dialog.append(stage, toggle);
      dialog.showModal();
      refresh();
    });
    dialog.addEventListener('close', () => {
      if (enlarged !== stage) return;
      enlarged = undefined;
      phoneSplit = undefined;
      for (const [image, srcset] of candidates) image.srcset = srcset;
      candidates.clear();
      for (const sibling of links) sibling.hidden = narrow.matches && sibling !== opener;
      figure.prepend(stage);
      figure.style.minHeight = '';
      strip.append(toggle);
      opener.focus({ preventScroll: true });
    });
  }

  function still(link: HTMLAnchorElement) {
    const stage = link.parentElement!;
    const links = Array.from(stage.querySelectorAll('a:not([hidden])'));
    const split = Number(stage.querySelector('[role=slider]')!.getAttribute('aria-valuenow'));
    const blue = (links.indexOf(link) + .5) * 100 > split * links.length;
    return (blue && link.querySelector<HTMLImageElement>('img[aria-hidden]')) || link.querySelector('img')!;
  }

  function sync(active: boolean, paused: boolean, reduced: boolean) {
    const stage = enlarged ?? strip.querySelector<HTMLElement>('figure:not([hidden]) .comparison');
    const links = Array.from(stage?.querySelectorAll<HTMLElement>('a:not([hidden])') ?? []);
    // Changing phone shots keeps the same figure, but replaces the active timeline.
    if (current.length && (reduced || current.length !== links.length || current.some((link, i) => link !== links[i]))) {
      animations.forEach(animation => animation.cancel());
      animations = [];
      typing?.stop();
      typing = undefined;
      clock = undefined;
      fade = undefined;
      current[0].parentElement!.querySelectorAll<HTMLElement>('[data-track]').forEach(track => { track.hidden = true; });
      current = [];
    }
    if (!stage || !links.length) return;
    if (touchView()) manual = false;
    render(stage);
    const visible = (active || !!enlarged) && !doc.hidden;
    const playing = visible && !paused && !reduced && selecting !== stage;
    if (visible || !doc.defaultView!.IntersectionObserver) {
      for (const link of links) {
        const template = link.querySelector('template')!;
        if (template.content.childElementCount) template.after(template.content);
      }
    }
    if (playing && !current.length) {
      current = links;
      // Grouped phones share the longest visible story; Chat and Tasks keep
      // their shorter cycle when shown alone.
      const duration = Math.max(...links.map(link => Number(link.dataset.seconds))) * 1000;
      for (const link of links) {
        for (const track of link.querySelectorAll<HTMLElement>('[data-track]')) {
          track.hidden = false;
          animateSession(track, animations, duration);
        }
      }
      clock = progress.closest('[hidden]') ? stage.animate([], { duration })
        : progress.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration });
      // Exit follows the progress clock. Entrance is independent so a manual
      // change still fades in after the visitor has held the desktop split.
      fade = stage.animate([
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 1 - 420 / duration, easing: 'ease-in-out' },
        { opacity: 0, offset: 1 },
      ], { duration, fill: 'forwards' });
      animations.push(fade);
      if (lastShot && lastShot !== links[0] && !enlarged) {
        animations.push(stage.animate([
          { opacity: 0, transform: 'translateY(12px)' },
          { opacity: 1, transform: 'none' },
        ], { duration: 560, easing: 'cubic-bezier(.22,.61,.36,1)' }));
      }
      lastShot = links[0];
      clock.onfinish = () => {
        if (!manual && !dialog.open && !doc.hidden && current === links) next();
      };
      animations.push(clock);
      typing = typePrompts(links, animations[0], duration);
    }
    for (const animation of animations) {
      if (animation === fade && (manual || enlarged)) animation.cancel();
      else if (!playing || (animation === clock && (manual || enlarged))) animation.pause();
      else if (animation.playState !== 'finished') {
        if (animation === fade && animation.playState === 'idle') animation.currentTime = clock?.currentTime ?? 0;
        animation.play();
      }
    }
    typing?.play(playing);
  }
  return { sync, still, resume: () => { manual = false; } };
}

// Each cue uses the same document timeline. Moving the stage into the dialog
// or pausing it does not create a new set of animations.
function animateSession(track: HTMLElement, animations: Animation[], duration: number) {
  const timing = { duration, iterations: Infinity };
  const ease = 'cubic-bezier(.2,.7,.2,1)';
  const seconds = duration / 1000;
  const position = (t: number) => t / seconds;
  for (const node of track.querySelectorAll<HTMLElement | SVGElement>('[data-at]')) {
    // Guide, draft and placeholder swap atomically on the typing clock.
    if (node.closest('.phone-editor')) continue;
    const start = position(Number(node.dataset.at));
    const end = position(Number(node.closest<HTMLElement>('[data-until]')?.dataset.until ?? seconds));
    const hidden = { opacity: 0, visibility: 'hidden' };
    const shown = { opacity: 1, visibility: 'visible', transform: 'none' };
    if (node.hasAttribute('data-panel')) {
      // Match the app's short slide without fading text or the top stroke.
      animations.push(node.animate([
        ...(start ? [{ ...hidden, offset: 0, easing: 'step-end' }] : []),
        { ...shown, transform: 'translateY(calc(8 * var(--unit)))', offset: start, easing: 'ease-out' },
        { ...shown, offset: start + 200 / duration, easing: 'step-end' },
        { ...hidden, offset: end }, { ...hidden, offset: 1 },
      ], timing));
      continue;
    }
    const entry = 'ownerSVGElement' in node || node.matches('.border-status, .veil, .spot') ? 'none' : 'translateY(.32em)';
    // A replacement count and its rows must change in the same frame.
    // Fading both sides to zero leaves a blank popup at the handoff.
    if (node.matches('.task-head > span > span, .task-list > .task-row, .active-first, .agents, .agents > .job, .count > span')) {
      animations.push(node.animate([
        ...(start ? [{ ...hidden, offset: 0, easing: 'step-end' }] : []),
        { ...shown, offset: start, easing: 'step-end' }, { ...hidden, offset: end },
        ...(end < 1 ? [{ ...hidden, offset: 1 }] : []),
      ], timing));
      continue;
    }
    animations.push(node.animate([
      ...(start === 0 ? [{ ...shown, offset: 0 }] : [
        { ...hidden, offset: 0 },
        { ...hidden, offset: start, transform: entry, easing: ease },
        { ...shown, offset: Math.min(start + .016, (start + end) / 2) },
      ]),
      // Ongoing output cuts straight to the next frame; only timed dismissals fade.
      ...(end === 1 ? [{ ...shown, offset: 1 }] : [
        { ...shown, offset: Math.max(end - .009, (start + end) / 2) },
        { ...hidden, offset: end }, { ...hidden, offset: 1 },
      ]),
    ], timing));
  }
  for (const label of track.querySelectorAll<HTMLElement>('[data-sweep]')) {
    animations.push(label.animate([{ backgroundPosition: '100% 0' }, { backgroundPosition: '0% 0' }],
      { duration: 9600, iterations: Infinity, direction: label.dataset.sweep === 'vibe' ? 'reverse' : 'normal' }));
  }
  const pointer = track.querySelector('[data-dashboard-pointer]');
  if (pointer) {
    // Cursor coordinates use the same 100 x 62.5 space as the artwork.
    const path: [number, number, number, number?][] = [[0,30,29]];
    if (track.dataset.track === 'coral') path.push(
      [.5,30,29,.76], [.7,30,29], [1.6,67,39], [6,67,39],
      [7,5.2,3.45], [7.2,5.2,3.45,.76], [7.45,5.2,3.45],
      [8.6,46.4,23.9], [8.8,46.4,23.9,.76], [9,46.4,23.9],
      [10,57,29], [11,53,29], [11.2,53,29,.76], [11.4,53,29], [12.4,38,36], [seconds,38,36],
    );
    else path.push(
      // The Dashboard mode picker sits three 44px action slots closer to Settings.
      [1.9,83,3.45], [2.2,83,3.45,.76], [2.4,83,3.45], [3.5,79.3,7.55],
      [4.2,79.3,10.1], [4.6,79.3,10.1,.76], [4.8,79.3,10.1], [5.5,58,43], [8.45,58,43],
      [9.2,83,3.45], [9.4,83,3.45,.76], [9.6,83,3.45],
      [10.5,79.3,7.55], [11.1,79.3,7.55,.76], [11.3,79.3,7.55],
      [12.1,94.2,3.45], [12.3,94.2,3.45,.76], [12.5,94.2,3.45],
      // Measured in the native drawer: Session Defaults (1060,691), Close (1246,26).
      [13.35,88,35], [14.4,82.8,54], [14.65,82.8,54,.76], [14.85,82.8,54],
      [15.55,93,18], [16.5,93,45.4], [17.3,93,45.4], [17.9,97.34,2.03],
      [18,97.34,2.03,.76], [18.2,97.34,2.03], [19.15,30,29], [19.35,30,29,.76], [19.55,30,29], [20.15,65,34], [seconds,65,34],
    );
    // Keep the tip planted through each click and release before moving on.
    const ripples = path.flatMap(([at,x,y,scale]) => {
      if (!scale) return [];
      const center = `translate(${x}cqw,${y}cqw) translate(-50%,-50%)`;
      return [
        { opacity: 0, transform: `${center} scale(.3)`, offset: at / seconds },
        { opacity: .85, transform: `${center} scale(.4)`, offset: (at + .04) / seconds, easing: ease },
        { opacity: 0, transform: `${center} scale(1.4)`, offset: (at + .48) / seconds },
      ];
    });
    animations.push(track.querySelector('[data-click]')!.animate(ripples, timing));
    animations.push(pointer.animate(path.map(([t,x,y,scale = 1]) => ({
      offset: t / seconds, transform: `translate(${x}cqw,${y}cqw) scale(${scale})`, easing: ease,
    })), timing));
    for (const [target,start,end,closed] of [
      ['[data-settings]',12.3,18,'translateX(101%)'],
    ] as const) {
      const overlay = track.querySelector(target);
      if (!overlay) continue;
      const hidden = { opacity: 0, transform: closed };
      const open = { opacity: 1, transform: 'none' };
      animations.push(overlay.animate([
        { ...hidden, offset: 0 }, { ...hidden, offset: start / seconds, easing: ease },
        { ...open, offset: (start + .4) / seconds }, { ...open, offset: end / seconds, easing: ease },
        // Hold closed through reset instead of interpolating back to the visible base style.
        { ...hidden, offset: (end + .4) / seconds }, { ...hidden, offset: 1 },
      ], timing));
    }
  }
  // Follow the existing leader from the label to its control. The parent
  // fades the whole annotation out before the stroke resets on the next loop.
  for (const line of track.querySelectorAll<SVGPathElement>('path[data-trace]')) {
    const start = Number(line.dataset.trace) / seconds;
    animations.push(line.animate([
      { strokeDashoffset: '1', offset: 0 },
      { strokeDashoffset: '1', offset: start, easing: 'ease-in-out' },
      { strokeDashoffset: '0', offset: start + .033 },
      { strokeDashoffset: '0', offset: 1 },
    ], timing));
  }
  for (const icon of track.querySelectorAll<HTMLElement>('.spinner')) {
    animations.push(icon.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(1turn)' }],
      { duration: 850, iterations: Infinity }));
  }
  for (const node of track.querySelectorAll<HTMLElement>('[data-scroll]')) {
    const [start, distance] = node.dataset.scroll!.split(' ').map(Number);
    animations.push(node.animate([
      { transform: 'none', offset: 0 },
      { transform: 'none', offset: start / seconds, easing: ease },
      { transform: `translateY(-${distance}cqw)`, offset: (start + .85) / seconds },
      { transform: `translateY(-${distance}cqw)`, offset: 1 },
    ], timing));
  }
}

// Drafts are timed backward from the last keystroke. Replies name their
// start time. Precompute beats so pause, seek and replay never resample jitter.
function typingBeats(source: string, cue: number, input: boolean, characterMs: number) {
  const beats: number[] = [];
  let time = 0;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (input) {
      const delay = 72 + (i * 13 + char.charCodeAt(0)) % 19;
      time += delay + (/[.,?]/.test(char) ? 48 : char === ' ' ? 9 : 0);
      beats.push(time);
    } else {
      // Stream small groups, pausing briefly between clauses.
      time += /[.,:;]/.test(char) ? 58 : characterMs;
      beats.push(Math.ceil(time / 68) * 68);
    }
  }
  return beats.map(beat => cue * 1000 + beat - (input ? time : 0));
}

/** Append real characters without replacing the text node under the cursor. */
function typePrompts(links: HTMLElement[], timeline: Animation, duration: number) {
  const seconds = duration / 1000;
  const win = links[0].ownerDocument.defaultView!;
  // One clock for every visible phone; hidden siblings must not advance in zoom.
  const fields = (selector: string) => links.flatMap(link => Array.from(link.querySelectorAll<HTMLElement>(selector)));
  // Unsent turns and future output must not take up terminal rows.
  const rows = fields('[data-feed] > [data-at]').map(node => ({ node, at: Number(node.dataset.at) * 1000 }));
  // Visibility alone still lays out future lines and extends the reply rail.
  const history = fields('.phone-editor [data-at], .messages [data-at], .task-history [data-at], .task-list > [data-at], .agents > [data-at]').map(node => ({
    node, start: Number(node.dataset.at) * 1000, end: Number(node.dataset.until ?? seconds) * 1000,
  }));
  const tracks = fields('[data-track]');
  const clocks = fields('[data-elapsed]');
  const spinners = fields('[data-spinner]');
  const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const prompts = fields('[data-type]').map(node => {
    const cue = Number(node.dataset.type);
    const input = node.hasAttribute('data-input');
    const sent = input ? node.closest('[data-track]')!.querySelector(`[data-submit="${cue}"]`) : null;
    // The transcript owns the copy; move it between editor and history at Send.
    const source = sent?.textContent ?? node.textContent ?? '';
    if (sent) sent.textContent = '';

    const text = node.ownerDocument.createTextNode('');
    node.replaceChildren(text);
    const stream = node.hasAttribute('data-stream') ? node : null;
    // Anatomy keeps the finished draft visible throughout the label tour.
    const finish = input ? Number(node.dataset.finish ?? cue - readingPauseSeconds) : cue;
    // Let the other phones keep streaming while the reviewers finish.
    const characterMs = node.hasAttribute('data-through-cut')
      ? Math.max(23, (duration - cue * 1000) / source.length)
      : node.closest('.messages') ? 18 : 23;
    const beats = typingBeats(source, finish, input, characterMs);
    return { text, source, sent, stream, submit: cue * 1000, beats };
  });
  let frame = 0;
  function tick() {
    const elapsed = Number(timeline.currentTime ?? 0) % duration;
    for (const track of tracks) track.toggleAttribute('data-blink', elapsed % 1000 >= 550);
    for (const { node, at } of rows) {
      if (node.hidden !== (elapsed < at)) node.hidden = elapsed < at;
    }
    for (const { node, start, end } of history) {
      const hidden = elapsed < start || elapsed >= end;
      if (node.hidden !== hidden) node.hidden = hidden;
    }
    const glyph = frames[Math.floor(elapsed / 80) % frames.length];
    for (const icon of spinners) if (icon.textContent !== glyph) icon.textContent = glyph;
    for (const clock of clocks) {
      const value = `${Math.max(0, Math.floor(elapsed / 1000 - Number(clock.dataset.elapsed)))}s`;
      if (clock.textContent !== value) clock.textContent = value;
    }
    for (const { text, source, beats, sent, stream, submit } of prompts) {
      if (sent) {
        const posted = elapsed >= submit;
        if (posted !== !!sent.textContent) sent.textContent = posted ? source : '';
        if (posted) {
          if (text.length) text.data = '';
          continue;
        }
      }
      let count = text.length;
      while (count && beats[count - 1] > elapsed) count--;
      while (count < beats.length && beats[count] <= elapsed) count++;
      if (stream && stream.hidden !== (count === 0)) stream.hidden = count === 0;
      if (count < text.length) text.deleteData(count, text.length - count);
      if (count > text.length) text.appendData(source.slice(text.length, count));
    }
    frame = win.requestAnimationFrame(tick);
  }
  function play(enabled: boolean) {
    if (enabled && !frame && (clocks.length || prompts.length)) tick();
    if (!enabled && frame) {
      win.cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  return { play, stop() {
    play(false);
    for (const track of tracks) track.removeAttribute('data-blink');
    for (const { text, source, sent } of prompts) {
      if (sent) sent.textContent = source;
      else text.data = source;
    }
  } };
}
