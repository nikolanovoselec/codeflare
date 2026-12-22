import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import Delivery from '../components/Delivery.astro';
import { dom } from './_helpers/dom';

let section: HTMLElement;
let flow: HTMLElement;
let text: string;

beforeAll(async () => {
  const container = await AstroContainer.create();
  const body = dom(await container.renderToString(Delivery));
  section = body.querySelector<HTMLElement>('section#delivery')!;
  flow = section.querySelector<HTMLElement>('.terminal[data-proof]')!;
  text = flow.textContent?.replace(/\s+/g, ' ') ?? '';
});

describe('Agentic Delivery (REQ-LANDING-001)', () => {
  it('presents one static proof for software and infrastructure under the delivery heading', () => {
    expect(section.querySelector('.kicker')?.textContent).toBe('Agentic Delivery');
    expect(section.querySelector('h2')?.textContent).toBe('From intent to verified delivery.');
    expect(section.querySelector('.lead')?.textContent).toMatch(/code.*infrastructure/i);
    expect(section.querySelectorAll('.terminal')).toHaveLength(1);
    expect(flow.querySelector('.terminal-bar')).not.toBeNull();
    expect(flow.querySelector('.terminal-foot')?.textContent).toMatch(/approved hosts.*service health/i);
    expect(flow.querySelector('[data-roll], [data-typeline], script')).toBeNull();
  });

  it('takes intent through the dependency graph and distinguishes reopening a task from advancing ready work', () => {
    expect(text).toMatch(/Human intent.*Goal.*Specification.*Tasks & Graphs.*Autonomous execution/);
    expect(text).toMatch(/Validator.*when enabled.*Reopen.*execution.*Accept.*Loop advances ready work/i);
    const reopen = flow.querySelector('[role="img"][aria-label*="Validator"]');
    expect(reopen?.getAttribute('aria-label')).toMatch(/Validator.*back to .*execution/i);
  });

  it('routes accepted fixes through execution and a fresh review before the delivery gates', () => {
    expect(text).toMatch(/Launch independent review.*code.*spec.*docs.*Triage.*Remediation/i);
    expect(text).toMatch(/Remediation.*accepted fixes.*execution.*relaunch review/i);
    const retry = flow.querySelector('[role="img"][aria-label*="Remediation"]');
    expect(retry?.getAttribute('aria-label')).toMatch(/Remediation.*back to .*execution.*review/i);
    expect(text).toMatch(/Remediation.*no accepted fixes remain.*CI must pass.*human approval.*delivery.*verify the outcome/i);
  });
});
