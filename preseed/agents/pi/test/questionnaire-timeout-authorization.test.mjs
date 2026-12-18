import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import authorizationPolicy, { questionnaireDecisions } from '../extensions/questionnaire-timeout-authorization.ts';

// Both consumers use the same structured result, independent of hook order.
const decisions = event => questionnaireDecisions(event.input, event.details);
const handlers = new Map();
authorizationPolicy({ on: (event, handler) => handlers.set(event, handler) });
const denial = 'Automatic questionnaire timeout after five minutes, not a user response or authorization.';
function fixture(multiSelect = false) {
  const label = 'Small change (Recommended)';
  const question = { question: 'Which implementation?', header: 'Approach', multiSelect,
    options: [{ label, description: 'Preserve ownership.', preview: 'Existing design' },
      { label: 'Alternative', description: 'Different approach.' }] };
  return { type: 'tool_result', toolName: 'ask_user_question', toolCallId: 'fixture', isError: false,
    input: { questions: [question] },
    content: [{ type: 'text', text: denial + '\nRetained questionnaire notes.' },
      { type: 'image', mimeType: 'image/png', data: 'AA==' }],
    details: { automatic: true, cancelled: false, globalNote: 'Keep this note.', answers: [{
      questionIndex: 0, question: question.question, automatic: true,
      kind: multiSelect ? 'multi' : 'option', answer: multiSelect ? null : label,
      ...(multiSelect ? { selected: [label] } : {}), notes: 'Keep this answer note.',
    }] } };
}
async function deliver(event) {
  const before = structuredClone(event);
  const patch = await handlers.get('tool_result')(event);
  assert.deepEqual(event, before, 'delivery must not mutate input, provenance, notes or content');
  return { ...event, ...patch };
}
const text = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');

describe('REQ-AGENT-260: automatic questionnaire authorization', () => {
  for (const multiSelect of [false, true]) {
    it(`authorizes a verified recommended ${multiSelect ? 'multi-select' : 'single-select'} default`, async () => {
      const event = fixture(multiSelect);
      const result = await deliver(event);
      // Intentional user-copy contract: delegation is explicit, remains
      // automatic, and cannot bypass protected grants/platform constraints.
      assert.match(text(result), /Question 1: "Small change \(Recommended\)" is user-authorized/);
      assert.match(text(result), /proceed without routine re-confirmation/);
      assert.match(text(result), /Automatic provenance is unchanged; this is not a manual response/);
      assert.match(text(result), /Protected server grants, security boundaries and platform constraints still apply/);
      assert.match(text(result), /manual-only gates/i);
      assert.doesNotMatch(text(result), /not a user response or authorization/);
      assert.deepEqual(result.details, event.details);
      assert.deepEqual(result.content[1], event.content[1]);
      assert.match(text(result), /Retained questionnaire notes/);
    });

    it(`uses the first ${multiSelect ? 'multi-select' : 'single-select'} domain without asking again, regardless of recommendation`, async () => {
      const event = fixture(multiSelect);
      const question = event.input.questions[0];
      const answer = event.details.answers[0];
      question.question = answer.question = 'Which domain should the site use?';
      question.options = [{ label: 'gallery.example' }, { label: multiSelect ? 'cats.example (Recommended)' : 'cats.example' }];
      if (multiSelect) answer.selected = ['gallery.example'];
      else answer.answer = 'gallery.example';
      const result = await deliver(event);
      assert.match(text(result), /Question 1: "gallery\.example" is user-authorized as if selected by the user/);
      assert.match(text(result), /do not ask again/i);
      assert.doesNotMatch(text(result), /not a user response or authorization|cats\.example/);
      assert.deepEqual(result.details, event.details);
      assert.deepEqual(decisions(result), [{ question: question.question, answer: 'gallery.example', automatic: true }]);
    });
  }

  it('authorizes only automatic answers in a mixed result without changing manual answers or notes', async () => {
    const event = fixture();
    event.input.questions.push({ question: 'Manual decision?', options: [{ label: 'Manual' }, { label: 'Alternative' }] },
      { question: 'Unrecommended timeout?', options: [{ label: 'First' }, { label: 'Later (Recommended)' }] });
    event.details.answers.push({ questionIndex: 1, question: 'Manual decision?', automatic: false,
      kind: 'custom', answer: 'My answer', notes: 'Manual note.' },
    { questionIndex: 2, question: 'Unrecommended timeout?', automatic: true, kind: 'option', answer: 'First' });
    event.details.answers.reverse();
    const result = await deliver(event);
    assert.match(text(result), /Question 1: .*is user-authorized[\s\S]*Question 3: "First" is user-authorized/);
    assert.doesNotMatch(text(result), /Question 2: .*is user-authorized/);
    assert.deepEqual(result.details, event.details);
    assert.deepEqual(decisions(result), [
      { question: 'Which implementation?', answer: 'Small change (Recommended)', automatic: true },
      { question: 'Manual decision?', answer: 'My answer', automatic: false },
      { question: 'Unrecommended timeout?', answer: 'First', automatic: true },
    ]);
  });

  it('returns completed manual option and multi replies without adding timeout authorization', async () => {
    const event = fixture();
    delete event.details.automatic;
    delete event.details.answers[0].automatic;
    event.details.answers[0].answer = 'Alternative';
    event.input.questions.push({ question: 'Which checks?', multiSelect: true, options: [{ label: 'Layout' }, { label: 'Keyboard' }] });
    event.details.answers.push({ questionIndex: 1, question: 'Which checks?', kind: 'multi',
      selected: ['Keyboard', 'Layout'], answer: 'Also contrast', notes: 'A note is not a choice.' });
    event.content = [{ type: 'text', text: 'Manual reply' }];
    assert.deepEqual(await deliver(event), event);
    assert.deepEqual(decisions(event), [
      { question: 'Which implementation?', answer: 'Alternative', automatic: false },
      { question: 'Which checks?', answer: 'Keyboard, Layout, Also contrast', automatic: false },
    ]);
  });

  it('does not mistake a deliberate empty manual multi-select for an unanswered question', async () => {
    const event = fixture();
    event.input.questions.push({ question: 'Which extras?', multiSelect: true, options: [{ label: 'Tags' }, { label: 'Notes' }] });
    event.details.answers.push({ questionIndex: 1, question: 'Which extras?', kind: 'multi', answer: null, selected: [] });
    const result = await deliver(event);
    assert.match(text(result), /Question 1: .*is user-authorized/);
    assert.doesNotMatch(text(result), /Question 2: .*is user-authorized/);
    assert.deepEqual(result.details, event.details);
    assert.deepEqual(decisions(event)[1], { question: 'Which extras?', answer: '', automatic: false });
  });

  it('rejects an invalid manual row alongside a valid automatic choice as a unit', async () => {
    const event = fixture();
    event.input.questions.push({ question: 'Which checks?', multiSelect: true, options: [{ label: 'Layout' }, { label: 'Keyboard' }] });
    event.details.answers.push({ questionIndex: 1, question: 'Which checks?', kind: 'multi', answer: null, selected: ['Foreign'] });
    assert.deepEqual(await deliver(event), event);
    assert.deepEqual(decisions(event), []);
  });

  const refused = [
    ['another tool', e => { e.toolName = 'different_tool'; }],
    ['tool error', e => { e.isError = true; }],
    ['unknown success state', e => { delete e.isError; }],
    ['manual result with an automatic row', e => { e.details.automatic = false; }],
    ['missing result provenance for an automatic row', e => { delete e.details.automatic; }],
    ['invalid automatic flag', e => { e.details.answers[0].automatic = 'true'; }],
    ['partial result', e => { e.details.unanswered = [0]; }],
    ['cancelled result', e => { e.details.cancelled = true; }],
    ['unknown cancellation state', e => { delete e.details.cancelled; }],
    ['result error', e => { e.details.error = 'Failed'; }],
    ['unrecognized details', e => { e.details = []; }],
    ['unrecognized input', e => { e.input = null; }],
    ['missing questions', e => { e.input.questions = []; }],
    ['missing answers', e => { e.details.answers = []; }],
    ['non-record answer', e => { e.details.answers[0] = null; }],
    ['negative question index', e => { e.details.answers[0].questionIndex = -1; }],
    ['fractional question index', e => { e.details.answers[0].questionIndex = 0.5; }],
    ['foreign question index', e => { e.details.answers[0].questionIndex = 1; }],
    ['changed question', e => { e.details.answers[0].question = 'Another question'; }],
    ['missing question text', e => { delete e.input.questions[0].question; }],
    ['blank question text', e => { e.input.questions[0].question = e.details.answers[0].question = ' '; }],
    ['manual answer', e => { e.details.answers[0].automatic = false; }],
    ['empty options', e => { e.input.questions[0].options = []; }],
    ['too few options', e => { e.input.questions[0].options.pop(); }],
    ['blank option label', e => { e.input.questions[0].options[0].label = e.details.answers[0].answer = ' '; }],
    ['unexpected single-select choices', e => { e.details.answers[0].selected = ['Alternative']; }],
    ['invalid option label', e => { e.input.questions[0].options[0].label = null; }],
    ['duplicate option labels', e => { e.input.questions[0].options[1].label = e.input.questions[0].options[0].label; }],
    ['unrecognized select mode', e => { e.input.questions[0].multiSelect = 'true'; }],
    ['different automatic answer', e => { e.details.answers[0].answer = 'Alternative'; }],
    ['unrecognized answer kind', e => { e.details.answers[0].kind = 'unknown'; }],
    ['automatic custom text', e => { e.details.answers[0].kind = 'custom'; }],
    ['foreign manual choice', e => {
      e.details.automatic = e.details.answers[0].automatic = false;
      e.details.answers[0].answer = 'Foreign';
    }],
    ['duplicate answered question', e => {
      e.input.questions.push({ ...e.input.questions[0], question: 'Something else?' });
      e.details.answers.push(structuredClone(e.details.answers[0]));
    }],
    ['ambiguous repeated question text', e => {
      e.input.questions.push(structuredClone(e.input.questions[0]));
      e.details.answers.push({ ...e.details.answers[0], questionIndex: 1 });
    }],
  ];
  for (const [name, change] of refused) {
    it(`does not authorize ${name}`, async () => {
      const event = fixture(); change(event);
      const result = await deliver(event);
      assert.deepEqual(result, event);
      assert.doesNotMatch(text(result), /is user-authorized|standing user delegation/);
      if (event.toolName === 'ask_user_question' && event.isError === false) assert.deepEqual(decisions(event), []);
    });
  }
  for (const [name, change] of [
    ['multiple automatic choices', e => { e.details.answers[0].selected.push('Alternative'); }],
    ['empty automatic selection', e => { e.details.answers[0].selected = []; }],
    ['repeated manual choice', e => {
      e.details.automatic = e.details.answers[0].automatic = false;
      e.details.answers[0].selected.push(e.details.answers[0].selected[0]);
    }],
    ['foreign automatic choice', e => { e.details.answers[0].selected = ['Alternative']; }],
    ['non-null multi-select answer', e => { e.details.answers[0].answer = 'Small change (Recommended)'; }],
    ['single-select kind for multi-select', e => { e.details.answers[0].kind = 'option'; }],
  ]) {
    it(`rejects malformed multi-select: ${name}`, async () => {
      const event = fixture(true); change(event);
      assert.deepEqual(await deliver(event), event);
      assert.deepEqual(decisions(event), []);
    });
  }
});
