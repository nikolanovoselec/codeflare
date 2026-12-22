import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import Evaluation from '../components/Evaluation.astro';
import Memory from '../components/Memory.astro';
import { SPINE } from '../content/site';
import { dom } from './_helpers/dom';

let html: string;
beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(Evaluation);
});

describe('Evaluation (REQ-LANDING-001)', () => {
  it('presents Codeflare’s five questions in order without JavaScript', () => {
    const section = dom(html).querySelector('section#evaluation.section--alt')!;
    expect(section.querySelector('.kicker')?.textContent).toBe('Eval Engineering');
    expect(section.querySelector('h2')?.textContent).toBe('The agent doesn’t get to grade its own work.');
    expect(section.querySelector('.lead')?.textContent).toContain('Codeflare');
    const stages = Array.from(section.querySelectorAll('ol > li'));
    expect(stages.map((stage) => stage.querySelector('strong')?.textContent)).toEqual([
      'Prompt', 'Context', 'Loop', 'Graph', 'Eval',
    ]);
    for (const stage of stages) expect(stage.textContent?.trim()).toMatch(/\w+\?$/);
  });

  it('distinguishes optional, isolated intent checks from pull request review', () => {
    const section = dom(html).querySelector('#evaluation')!;
    expect(section.textContent).toMatch(/validation is enabled.*lock.*task definition/i);
    expect(section.textContent).toMatch(/isolated validator.*sample.*changes/i);
    expect(section.textContent).toMatch(/without.*conversation.*tools/i);
    const foot = section.querySelector('.terminal-foot')!.textContent;
    expect(foot).toContain(SPINE.pr);
    expect(foot).toMatch(/separate.*review.*code.*spec.*docs/i);
  });

  it('shows the full payment scope correction and verdicts in one static terminal', () => {
    const body = dom(html);
    expect(body.querySelectorAll('.terminal')).toHaveLength(1);
    const gate = body.querySelector('.terminal.gate[data-proof]')!;
    const bar = gate.querySelector('.terminal-bar')!.textContent;
    expect(bar).toContain(SPINE.req);
    expect(bar).toContain(SPINE.ac);
    expect(bar).toMatch(/example/i);
    const rows = Array.from(gate.querySelectorAll('.gate-step'));
    expect(rows.map((row) => [
      row.querySelector('.gate-actor')?.textContent,
      row.querySelector('.gate-state')?.textContent,
    ])).toEqual([
      ['Task #14', 'locked'],
      ['Agent', 'submitted'],
      ['Validator', 'reopened'],
      ['Agent', 'corrected'],
      ['Validator', 'accepted'],
      ['Loop', 'advanced'],
    ]);
    const details = rows.map((row) => row.querySelector('.gate-text')!.textContent);
    expect(details[0]).toMatch(/payment.*same key.*original charge/i);
    expect(details[1]).toMatch(/payments.*refunds/i);
    expect(details[2]).toMatch(/scope expansion.*refund/i);
    expect(details[3]).toMatch(/removed.*refund/i);
    expect(details[4]).toMatch(/only payment/i);
    expect(details[5]).toMatch(/task #15/i);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([false, true])('preserves the fallback without reordering the correction (reduced: %s)', async (reduced) => {
    const body = dom(html);
    const order = () => Array.from(body.querySelectorAll('.gate-step'), (row) => row.textContent);
    const initial = order();
    vi.useFakeTimers();
    vi.stubGlobal('document', body.ownerDocument);
    // Use the shared proof script’s immediate-arm path, without IntersectionObserver.
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: reduced }),
      addEventListener: vi.fn(),
      setTimeout,
      setInterval,
    });
    await import('../scripts/proof');
    vi.advanceTimersByTime(4_000);
    expect(body.querySelector('.terminal')!.classList.contains('is-live')).toBe(!reduced);
    expect(order()).toEqual(initial);
  });
});

describe('Repeatable examples (REQ-LANDING-001)', () => {
  it.each(['evaluation', 'memory'])('replays %s at the shared pace, holds the result for four seconds and suspends offscreen', async (name) => {
    const { watchExample } = await import('../scripts/examples');
    const markup = name === 'evaluation' ? html : await (await AstroContainer.create()).renderToString(Memory);
    const gate = dom(markup).querySelector<HTMLElement>(`.${name}-gate`)!;
    const rows = Array.from(gate.querySelectorAll<HTMLElement>('.gate-step'));
    const initial = rows.map(row => row.textContent);
    const animations: Animation[] = [];
    for (const row of rows) {
      row.animate = (frames, options) => {
        const animation = {
          effect: { getKeyframes: () => frames, getTiming: () => options },
          playState: 'running',
          play() { this.playState = 'running'; },
          pause() { this.playState = 'paused'; },
          cancel() { this.playState = 'idle'; },
        };
        animations.push(animation as unknown as Animation);
        return animation as unknown as Animation;
      };
    }
    const visibility = watchExample(gate);
    visibility(true);
    const final = animations.at(-1)!;
    const timing = final.effect!.getTiming();
    const frames = (final.effect as KeyframeEffect).getKeyframes();
    const full = frames.find(frame => Number(frame.opacity) === 1)!;
    expect(timing.iterations).toBe(Infinity);
    expect(animations).toHaveLength(6);
    animations.forEach((animation, index) => {
      const effect = animation.effect as KeyframeEffect;
      const shown = effect.getKeyframes().find(frame => Number(frame.opacity) === 1)!;
      expect(shown.offset! * Number(effect.getTiming().duration)).toBeCloseTo(index * 1150 + 500);
    });
    expect((1 - full.offset!) * Number(timing.duration)).toBeCloseTo(4000);
    visibility(false);
    expect(animations.every(animation => animation.playState === 'paused')).toBe(true);
    visibility(true);
    expect(animations.every(animation => animation.playState === 'running')).toBe(true);
    expect(rows.map(row => row.textContent)).toEqual(initial);
  });
});
