import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import Delivery from '../components/Delivery.astro';
import { dom } from './_helpers/dom';

let section: HTMLElement;
let flow: HTMLElement;
let stages: HTMLElement[];

function text(element: Element) {
  return element.textContent?.replace(/\s+/g, ' ').trim();
}

beforeAll(async () => {
  const container = await AstroContainer.create();
  const body = dom(await container.renderToString(Delivery));
  section = body.querySelector<HTMLElement>('section#delivery')!;
  flow = section.querySelector<HTMLElement>('[data-proof]')!;
  stages = Array.from(flow.querySelectorAll<HTMLElement>('ol > li'));
});

describe('Agentic Delivery (REQ-LANDING-018)', () => {
  it('explains both release paths in a single frameless graph without scripting', () => {
    expect(section.querySelector('.kicker')?.textContent).toBe('Agentic Delivery');
    expect(section.querySelector('h2')?.textContent).toBe('From intent to verified delivery.');
    expect(section.querySelector('.lead')?.textContent).toMatch(/agentic engineering engine.*software delivery.*infrastructure engineering.*operations/i);
    expect(section.querySelector('a[href="#workspace"]')).not.toBeNull();
    expect(section.querySelector('.terminal, .terminal-bar, .terminal-foot')).toBeNull();
    expect(flow.querySelector('ol')?.getAttribute('aria-label')).toBe('codeflare · delivery graph');
    expect(section.querySelector('[data-roll], [data-typeline], script')).toBeNull();
  });

  it('reads from Define through execution and review to Release with CI and approval before delivery', () => {
    const lists = Array.from(section.querySelectorAll('ol'));
    expect(lists).toHaveLength(3);
    const [define, graph, release] = lists;
    expect(flow.contains(define)).toBe(false);
    expect(flow.contains(graph)).toBe(true);
    expect(flow.contains(release)).toBe(false);
    expect(section.querySelector(`#${define.getAttribute('aria-labelledby')}`)?.textContent).toBe('Define');
    expect(Array.from(define.children, text)).toEqual(['Human intent', 'Goal', 'Specification', 'Tasks & Graphs']);
    expect(stages.map((stage) => text(stage.querySelector('h3')!))).toEqual([
      '01 Autonomous execution', '02 Validator', '03 Independent review', '04 Triage',
    ]);
    expect(text(stages[0])).toContain('Agents build and test against the acceptance criteria.');
    expect(section.querySelector(`#${release.getAttribute('aria-labelledby')}`)?.textContent).toBe('Release');
    expect(Array.from(release.children, text)).toEqual([
      'CI must pass', 'Human approval', 'Delivery', 'Verify the outcome',
    ]);
  });

  it('distinguishes reopening a drifting task from advancing ready work in the optional Validator', () => {
    const validator = stages[1];
    expect(text(validator)).toMatch(/when enabled.*sample.*request/i);
    expect(text(validator)).toMatch(/Reopen\s*Task drifted from scope\.\s*Accept\s*Loop can start the next ready task\./);
    expect(flow.querySelectorAll('[role="img"]')).toHaveLength(2);
    expect(validator.querySelector('[role="img"]')?.getAttribute('aria-label')).toMatch(/Validator.*back to .*execution/i);
    const outcomes = Array.from(validator.querySelectorAll('strong'));
    expect(outcomes.map(text)).toEqual(['Reopen', 'Accept']);
    for (const outcome of outcomes) {
      expect(outcome.querySelector('svg[aria-hidden="true"][width="16"][height="16"]')).not.toBeNull();
    }
  });

  it('uses the same Reopen arrow for both returns, distinct from the accept check', () => {
    const [reopen, accept, remediation, clear] = Array.from(flow.querySelectorAll('strong'));
    const icon = (outcome: Element) => outcome.querySelector('svg[aria-hidden="true"][width="16"][height="16"] path')?.getAttribute('d');
    expect(icon(reopen)).toBeTruthy();
    expect(icon(remediation)).toBe(icon(reopen));
    expect(icon(clear)).toBe(icon(accept));
    expect(icon(remediation)).not.toBe(icon(clear));
  });

  it('routes accepted fixes through execution and a fresh review until triage is clear', () => {
    expect(text(stages[2])).toContain('Isolated reviewers check code, specs and docs in parallel.');
    const triage = stages[3];
    expect(text(triage)).toContain('Decide which findings to fix.');
    expect(text(triage)).toMatch(/Remediation\s*Apply fixes and repeat the review\.\s*No accepted fixes remain/);
    expect(triage.querySelector('[role="img"]')?.getAttribute('aria-label')).toMatch(/Remediation.*back to .*execution.*review/i);
  });
});
