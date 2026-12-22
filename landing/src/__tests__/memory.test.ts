import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import Memory from '../components/Memory.astro';
import { dom } from './_helpers/dom';

let section: HTMLElement;
beforeAll(async () => {
  const container = await AstroContainer.create();
  section = dom(await container.renderToString(Memory)).querySelector('#memory')!;
});

describe('Memory Engineering (REQ-LANDING-001)', () => {
  it('explains working, project and durable memory without promising perfect recall', () => {
    expect(section.querySelector('h2')?.textContent).toBe('Your agent starts where you left off.');
    expect(section.textContent).toMatch(/short-term.*medium-term.*long-term/is);
    expect(section.textContent).toMatch(/knowledge graph/i);
    expect(section.textContent).not.toMatch(/never forget|always remember/i);
  });

  it('shows why a retry failed and how a later session used the saved decision without motion', () => {
    const gate = section.querySelector('.terminal')!;
    expect(gate.querySelector('.terminal-bar')?.textContent).toMatch(/example/i);
    const events = Array.from(gate.querySelectorAll('.gate-step'), row => row.textContent?.trim());
    expect(events).toHaveLength(6);
    expect(events.join(' ')).toMatch(/new key.*twice.*same key.*consolidated.*linked.*recalled.*one charge/is);
    expect(gate.querySelector('[data-roll]')).toBeNull();
  });
});
