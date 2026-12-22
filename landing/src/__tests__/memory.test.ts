import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, it } from 'vitest';
import Memory from '../components/Memory.astro';
import { dom } from './_helpers/dom';

let section: HTMLElement;
beforeAll(async () => {
  const container = await AstroContainer.create();
  section = dom(await container.renderToString(Memory)).querySelector('#memory')!;
});

describe('Memory Engineering (REQ-LANDING-021)', () => {
  it('explains working, project and durable memory without promising perfect recall', () => {
    expect(section.querySelector('h2')?.textContent).toBe('Your agent remembers why.');
    expect(section.textContent).toMatch(/short-term.*medium-term.*long-term/is);
    const intro = section.querySelector('.lead')!.textContent;
    expect(intro).toMatch(/web checkout.*mobile.*decision.*test/is);
    expect(section.textContent).toMatch(/knowledge graph.*decisions.*tests/is);
    expect(section.textContent).toMatch(/automatically.*recall/is);
    expect(section.textContent).not.toMatch(/advanced mode|normal mode|session mode|shut(?:s |)down/i);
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
