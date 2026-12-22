import assert from 'node:assert/strict';
import test from 'node:test';
import { searchCapabilities } from '../../preseed/agents/pi/extensions/capability-helpers.ts';

// Native write tools share their opening description, unlike their operations.
const tools = [
  { name: 'memory_search', description: 'Search extended memory store for relevant entries.' },
  ...['memory_add', 'memory_replace', 'memory_remove'].map(name => ({ name,
    description: 'Save durable information to persistent memory that survives across sessions. User preferences and corrections.' })),
  { name: 'smart_save_memory', description: 'Save or resolve one durable project fact by ref.' },
  { name: 'smart_recall', description: "Search this project's memory in the local SQLite graph." },
  { name: 'session_search', description: 'Search indexed conversations.' },
];
const skills = [{ name: 'cloudflare-stack', description: 'Default Cloudflare stack for a new project without stated preferences.', filePath: '/stack/SKILL.md' }];

test('REQ-AGENT-096 AC2: distinguish durable memory actions from project continuity', () => {
  for (const [query, name] of [
    ['delete saved memory', 'memory_remove'], ['forget a preference', 'memory_remove'],
    ['recall saved preferences', 'memory_search'], ['remember a preference', 'memory_add'],
    ['save a preference', 'memory_add'],
    ['correct a saved preference', 'memory_replace'], ['project continuity', 'smart_recall'],
    ['search indexed conversations', 'session_search'],
  ]) {
    assert.equal(searchCapabilities({ query, tools, skills })[0]?.name, name, query);
  }
});

test('REQ-AGENT-096 AC2: only registered Hermes actions have distinct discovery purposes', () => {
  for (const [name, verb] of [['memory_search', /recall/i], ['memory_add', /remember/i], ['memory_replace', /correct/i], ['memory_remove', /forget/i]]) {
    const [match] = searchCapabilities({ query: `tool:${name}`, tools });
    assert.equal(match.name, name);
    assert.match(match.description, verb);
    assert.ok(!searchCapabilities({ query: name, tools: tools.filter(t => t.name !== name) }).some(t => t.name === name));
  }
});
