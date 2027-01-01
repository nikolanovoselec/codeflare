import { describe, expect, it } from 'vitest';
import { parseApplicationDecision } from '../../operators/application-workflow';

// REQ-OPERATOR-048: opaque decisions use admitted runtime capacity, not a
// smaller application-specific checkpoint/context allowance.
describe('application workflow decision capacity', () => {
  const document = 'original application data '.repeat(4000);
  const decision = { kind: 'dispatch', checkpoint: { document },
    message: 'Continue the original work', instructions: 'Research', tools: [], context: { document } };

  it('retains complete opaque checkpoint and context above the former fixed allowance', () => {
    expect(parseApplicationDecision(decision, 256 * 1024)).toEqual(decision);
  });

  it('rejects a decision that exceeds its actual admitted capacity', () => {
    expect(() => parseApplicationDecision(decision, 32 * 1024)).toThrow('Application decision exceeds admitted capacity');
  });

  it('does not convert invalid JSON or unknown decision fields into accepted work', () => {
    expect(() => parseApplicationDecision({ ...decision, checkpoint: { invalid: NaN } }, 256 * 1024)).toThrow();
    expect(() => parseApplicationDecision({ ...decision, grant: 'caller-selected' }, 256 * 1024)).toThrow();
  });
});

describe('REQ-OPERATOR-230: private application decisions', () => {
  const dispatch = { kind: 'dispatch', checkpoint: { row: 1 }, context: { tag: 'release' }, instructions: 'Research releases',
    message: 'Find the release', tools: [{ name: 'read_release', description: 'Read one release' }] };
  it('accepts a single message and data-only read declarations', () => {
    expect(parseApplicationDecision(dispatch, 4096)).toEqual(dispatch);
  });
  it('only accepts the declared text query shape for parameterized reads', () => {
    const tools = [{ ...dispatch.tools[0], input: 'query' }];
    expect(parseApplicationDecision({ ...dispatch, tools }, 4096)).toMatchObject({ tools });
    for (const input of ['POST', { schema: {} }, false]) {
      expect(() => parseApplicationDecision({ ...dispatch, tools: [{ ...tools[0], input }] }, 4096)).toThrow();
    }
  });
  it.each([{ message: { kind: 'signal', body: 'steer', type: 'interrupt' } }, { message: '  ' }, { model: 'foreign' },
    { requestId: 'foreign' }, { tools: [...dispatch.tools, ...dispatch.tools] }, { tools: [{ name: 'finish', description: 'overwrite' }] }])(
    'rejects steering, identity and tool substitution (%#)', patch => {
      expect(() => parseApplicationDecision({ ...dispatch, ...patch }, 4096)).toThrow();
    });
});
