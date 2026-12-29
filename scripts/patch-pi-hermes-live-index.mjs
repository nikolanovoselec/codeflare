#!/usr/bin/env node
// Qualify the exact locked Hermes build before writing any package files.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const pkg = process.argv[2];
const manifest = pkg && JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
if (manifest?.name !== 'pi-hermes-memory' || manifest.version !== '0.15.0') {
  throw new Error('Unsupported Hermes version: review the live index patch before updating the pin');
}
const reviewed = {
  'src/config.ts': 'd1eb13942fb2392d20f028704040d327c50cf109a7cdb8eddf9d3946ad175e03',
  'src/types.ts': '3d072951bfd3fe08162c25cc2b412b335dfa7a82805843a704e4c382bb874487',
  'src/store/content-scanner.ts': 'a46471102fdf16cc1406ff6249f486d34e57eb04ab71ecdd773e2b893bc8193a',
  'src/store/standing-instructions.ts': 'a149bbd475f01f210f0b68ae2546427fed8bcc3cabaec46b402b644adc80de7b',
  'src/constants.ts': '4f1d0ba98a53fa8f365aa8d888b75f90ad9f63f99ffaab683b25382ecddf715c',
  'src/handlers/auto-consolidate.ts': '57859ef3e8ec98be2a2309dcef59cdc8cc3cb0486ab89a482bc5a6015a1bc4cf',
  'src/handlers/child-process-watchdog.mjs': '040f4b9f963ef2ed7850d47cb457368333e0f76b6086b81f3f13ae4de4e52d3b',
  'src/handlers/consolidation-sweep.ts': '8a38645f30713ebdc664ed41f1c9e6748243cde5049900a0a85227229e123371',
  'src/handlers/pi-child-process.ts': 'a53954a888e8b23132a387552176ab10d5a142a271a62f8bc8654be26fe34c50',
  'src/handlers/session-backfill.ts': 'ab65efc6527649d17c2a5cf7343a7aad1e18bd21b882cf5f61a8fcce02a1adce',
  'src/handlers/sync-markdown-memories.ts': '06627e2962619c030f129b7b924bbe2ba63c8a3df41d908e8a01d8680c31afad',
  'src/index.ts': '0bb01947add62bab4e2b78cf3fe9d3d339b8b97a1a5b14b5075a11169104b95a',
  'src/memory-initialization.ts': 'd56b98d112df9a73fa7622d8436123e885e92c89603ebf681b6be8e7d086b0bb',
  'src/project.ts': '6fc0188e8415d27fa35eda76d403c4ced319d1ee90b4562b39f4d9991096c3da',
  'src/store/db-integrity-worker.mjs': '899b1cebb898b25c49519d50bab6f1e8fd16e669561667ad1fbe56878724413e',
  'src/store/db.ts': 'd50b5c17c5c98a8af21fa8bbba36453274e91ae5c219e3b0fb1e9c125ca6d7ff',
  'src/store/entry-ledger.ts': 'cf4ff2b12843b2f128e6d4bc4518a510fa6e1a14cc488d17c3619bb741673328',
  'src/store/memory-store.ts': 'e6ef9bf4b1a197f5b016e9621ff770b883a5d7febab711bd9e7d99528374b012',
  'src/store/schema.ts': '5c4fe19b10be2986d7cab9784b7016ba68376aeb8dcdaeaceab60300af298a46',
  'src/store/session-checkpoint.ts': '709f45f674f475ec076dffe4e3d0d0cd2942a8035f36db6e06026da70e7640f5',
  'src/store/session-discovery.ts': '1e67169747b247b771a320d591c7ca44f92f4509a21c9c52541127ca80735eb0',
  'src/store/session-indexer.ts': '24459a79b54032311aad6e70ea98492ae5b28818fdb151df7f989b26937ecbee',
  'src/store/session-parser.ts': 'a3a816fe48973d1234060541dd32ff9741da35d0f2006f6befcd69571e1ba17d',
  'src/store/session-search.ts': '58b429c616829300a2d3202a5bbc57b37be3037ba5e18b0b8dee387848c6bd3e',
  'src/store/session-stream.ts': '46bddfbc5cd5025230e21f7cad28cdb28ce70faa76b8b52a08edfd86eab1c826',
  'src/store/skill-store.ts': '1566d6ee6924ced63e8f4078e165efec79123c28233d140b5e4b810b5f93eeb9',
  'src/store/skill-utils.ts': 'a3119d97d14d59f85017e4463e57e8cdf8ca7c85e218595d3c67b89bd2e3cc42',
  'src/store/sqlite-memory-store.ts': 'df25535bfe0cbd80c105ff7cf6fa2a2929bc5fb7049553636d70eb457c341ba3',
  'src/store/sqlite/node-driver.ts': 'ac70d4ace8bf550e7f4cb981056032d66568251c2e244e989099dfa1326b28d8',
  'src/store/sqlite/write-ahead-log.ts': '0ea88e8e012b03989fa5d2a291c95703d62528b5050b25bfb5732c1fac2b6040',
  'src/tools/memory-tool.ts': 'e6501de88a4c8a7f87f2b59863e7fc76fe58b196c2015531854af425e31ea1ea',
  'src/tools/skill-tool.ts': '7b7b6b21ed6367a264744a084a220d2e62b47e14ba6a43944ca7593b80110e63',
  'src/user-message.ts': '865f435dee4045e48a8a8f6229e212565d11df4a434d863e432790bf2b4844bd',
};
const files = {};
for (const [file, hash] of Object.entries(reviewed)) {
  const path = join(pkg, file);
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== resolve(path)) {
    throw new Error(`Hermes ${file} is not an owned regular file`);
  }
  const source = readFileSync(path, 'utf8');
  if (createHash('sha256').update(source).digest('hex') !== hash) {
    throw new Error(`Hermes ${file} source drift: review the live index patch`);
  }
  files[file] = source;
}
function change(src, from, to) {
  if (!src.includes(from) || src.indexOf(from) !== src.lastIndexOf(from)) throw new Error('Hermes live index boundary changed');
  return src.replace(from, to);
}
// All boundaries below are inside digest-qualified files. Keep the end marker.
function changeUntil(src, start, end, replacement = '') {
  const from = src.indexOf(start);
  const to = src.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error('Hermes live index boundary changed');
  return change(src, src.slice(from, to), replacement);
}
const additions = {};
for (const file of ['hermes-live-index.mjs', 'hermes-live-index-worker.mjs']) {
  const target = `src/handlers/codeflare-${file.replace(/^hermes-/, '')}`;
  if (lstatSync(join(pkg, target), { throwIfNoEntry: false })) throw new Error(`Hermes patch destination already exists: ${target}`);
  additions[target] = readFileSync(new URL(file, import.meta.url), 'utf8');
}
let main = files['src/index.ts'];
// Only the admitted session's working Markdown may seed its project store.
main = change(main, 'import { migrateLegacyProjectMemoryDirs } from "./project-memory-migration.ts";\n', '');
main = change(main, '    if (lazy) migrateLegacyProjectMemoryDirs(agentRoot, config.projectsMemoryDir);\n', '');
main = change(main, 'indexSessionFromFileAsync, pruneEphemeralReviewSessions', 'pruneEphemeralReviewSessions');
main = changeUntil(main, 'import { scheduleLiveSessionIndex,', '\n',
  'import { createLiveIndex } from "./handlers/codeflare-live-index.mjs";\nimport { existsSync } from "node:fs";');
main = change(main, 'const liveIndexState: SessionLiveIndexState = { inProgress: false, promise: null };',
  'const liveIndex = createLiveIndex(path.join(globalDir, "sessions.db"), (error) => console.warn(`⚠️ Live session indexing failed: ${error}`));');
main = changeUntil(main, '    scheduleLiveSessionIndex(dbManager, ctx.sessionManager, {', '\n  });',
  '    liveIndex.enqueue(ctx.sessionManager.getSessionFile(), ctx.sessionManager.getSessionId());');
// Initialize the bound transcript even when background maintenance is paused.
// No history import is pending under the managed all-history exclusion.
main = change(main, '      scheduleHistory();', `      const current = sessionContext?.sessionManager;
      const input = current?.getSessionFile();
      if (current && input && existsSync(input)) liveIndex.enqueue(input, current.getSessionId());
      if (config.sessionIndexExclude?.includes("*")) historyIncomplete = false;
      else scheduleHistory();`);
// Explicit history commands must not open a second database outside the store.
main = change(main, '    dbManager: globalDir === defaultGlobalDir ? dbManager : undefined,', '    dbManager,');
// Preserve upstream cancellation, maintenance teardown, sweep drain and lease
// release. Only the bound live worker may write the final transcript receipt.
main = change(main, 'makeTaskOwner, runAbortable', 'makeTaskOwner');
main = change(main, '    closeLiveSessionIndex(liveIndexState);', '    liveIndex.stop();');
main = changeUntil(main, '    await initialization.close();', '\n  }\n}', `    try {
      try { await initialization.close(); }
      finally {
        try { await sweeps.drain(SESSION_BACKFILL_SHUTDOWN_TIMEOUT_MS); }
        finally { await sweeps.close(); }
      }
      const ready = !lazy || initialization.isReady();
      await measureLifecycle("shutdown.index-waits", () => Promise.allSettled([
        waitForSessionBackfill(SESSION_BACKFILL_SHUTDOWN_TIMEOUT_MS, backfillState),
        liveIndex.close(ready ? ctx.sessionManager.getSessionFile() : undefined, ctx.sessionManager.getSessionId()),
      ]));
    } finally {
      try { await liveIndex.close(); }
      finally {
        databaseClosed = true;
        try { measureLifecycleSync("shutdown.database-close", () => dbManager.close()); }
        catch { /* best effort — never block shutdown */ }
      }
    }`);
// Skills belong to the bucket owner, not to the configured session fact store.
main = change(main, 'globalSkillsDir: path.join(globalDir, "skills"),',
  'globalSkillsDir: path.join(agentRoot, "pi-hermes-memory", "skills"),');
main = change(main, '    piGlobalSkillsDir: path.join(agentRoot, "skills"),', `    piGlobalSkillsDir: path.join(agentRoot, "skills"),
    loadedSkillPath: (name) => pi.getCommands().find(command => command.source === "skill" && command.name === \`skill:\${name}\`)?.sourceInfo.path,`);
main = change(main, 'import type { ProjectSkillsLocation } from "./types.ts";\n', '');
main = change(main, 'import { detectProject, detectProjectSkills }', 'import { detectProject }');
main = changeUntil(main, '/**\n * Whether Pi has trusted the current project.', 'export default function (pi: ExtensionAPI)');
main = changeUntil(main, '  const refreshSkillProjectContext =', '  // Project-scoped store:');
main = changeUntil(main, '    refreshSkillProjectContext(ctx.cwd,', '  // ── 2. Inject memory policy',
  `    if (config.skillsEnabled) await skillStore.ensureDiscoveredRoots();
  });

  if (config.skillsEnabled) {
    pi.on("resources_discover", () => ({ skillPaths: [skillStore.getGlobalSkillsDir()] }));
  }

`);
let skillTool = change(files['src/tools/skill-tool.ts'],
  'result = await store.create(name, description, createBodyResult.body, scope);',
  'result = await store.create(name, description, createBodyResult.body, "global");');
skillTool = change(skillTool, "Required for create. Use 'global' for portable procedures and 'project' for repo-specific workflows.",
  "Required for create. Both 'global' and 'project' save to the same owner-wide library.");
skillTool = change(skillTool, "Scope is required on create: choose scope='global' for transferable procedures and scope='project' when the workflow depends on this repo's paths, scripts, conventions, or deploy steps.",
  "Scope is required on create. Both inputs save owner-wide; describe repository applicability in the skill description.");
skillTool = change(skillTool, " or 'project:my-repo:release-app'", '');
let skillGuidance = change(files['src/constants.ts'],
  `Always pass scope explicitly on create: scope="global" for portable procedures, scope="project" for workflows tied to this repo's paths, scripts, architecture, deploy steps, or conventions.`,
  'Pass scope explicitly when creating a skill. Both inputs save to the same owner-wide library; use the description to identify relevant repositories.');
skillGuidance = change(skillGuidance, 'On create, scope is required: global for transferable workflows, project for repo-specific ones.',
  'On create, scope is required. Both inputs save to the same owner-wide library.');
skillGuidance = change(skillGuidance, "When creating a skill, scope is required: use global for portable workflows and project for procedures tied to this repo's paths, scripts, architecture, deploy steps, or conventions.",
  'When creating a skill, scope is required. Both inputs save to the same owner-wide library.');
skillGuidance = change(skillGuidance, `- 'global': transferable procedures that can be reused across repositories. Written to ~/.pi/agent/pi-hermes-memory/skills/<slug>/SKILL.md, this extension's own directory, kept separate from skills the user installed themselves. Pi also loads its own ~/.pi/agent/skills/ first, so a name already used there is rejected rather than silently shadowed.
- 'project': procedures tied to this repo's paths, scripts, architecture, deploy flow, or conventions. Written to ~/.pi/agent/projects-memory/<project>/skills/<slug>/SKILL.md by default, or to <worktreeTop>/.agents/skills/<slug>/SKILL.md when the user sets projectSkillsLocation to "repo" (committable, team-shared; Pi loads .agents/skills natively after the project is trusted, and writes there are refused until it is trusted).`,
  `- 'global' and 'project': both write to ~/.pi/agent/pi-hermes-memory/skills/<slug>/SKILL.md, shared by the same bucket owner's sessions across repositories when policy permits. Pi's governed skills take precedence; a name already used there is rejected. Describe repository applicability in the skill's description.`);

// Temporary backport: https://github.com/chandra447/pi-hermes-memory/pull/390
// Remove when the pinned release supplies equivalent direct instructions. A
// paraphrased replace can trip the sibling-fact guard and reject the whole plan.
// Specialize a copy at image build time; review, flush and correction share the original.
const schema = skillGuidance.match(/const DIRECT_MEMORY_OPERATIONS_SCHEMA = `([^`]+)`;/);
if (!schema) throw new Error('Hermes direct operation schema changed');
let directFields = change(schema[1], 'one operation object per entry', 'one object per operation');
directFields = change(directFields, '"add" | "replace" | "remove"', '"add" | "remove"');
directFields = change(directFields, 'required for add/replace', 'required for add');
directFields = change(directFields, 'required for replace/remove (substring match)',
  'required for remove (unique verbatim substring from one line of the original entry)');
const consolidationGuidance = changeUntil(skillGuidance, 'Express a merge as "remove" operations', '`;',
  `Use only "remove" and "add". To shorten one entry or merge several, emit one "remove" per original entry, then one "add" with the condensed facts. Include each original only once. If you cannot identify a source unambiguously, leave it unchanged.

Every operation MUST use the exact target given to you in the user message; do not touch any other target.

${directFields}`);

// Keep upstream's metadata-preserving rewrite and mutation lock. Check the
// current Pi name and Hermes's saved name inside that same critical section.
let skillStore = change(files['src/store/skill-store.ts'], '  piGlobalSkillsDir?: string;',
  '  piGlobalSkillsDir?: string;\n  loadedSkillPath?: (name: string) => string | undefined;');
skillStore = change(skillStore, '  constructor(options: SkillStoreOptions = {}) {', '  constructor(private readonly options: SkillStoreOptions = {}) {');
skillStore = change(skillStore, 'findShadowingPiGlobalSkill(slug: string)',
  'findShadowingPiGlobalSkill(slug: string, destination = path.join(this.globalSkillsDir, slug, "SKILL.md"))');
skillStore = change(skillStore, `    if (path.resolve(this.piGlobalSkillsDir) === path.resolve(this.globalSkillsDir)) return null;
    const candidate = path.join(this.piGlobalSkillsDir, slug, "SKILL.md");
    return await exists(candidate) ? candidate : null;`, `    const winner = this.options.loadedSkillPath?.(slug);
    return winner && path.resolve(winner) !== path.resolve(destination) ? winner : null;`);
skillStore = change(skillStore, '        return mutate(doc);', `        if (await this.findShadowingPiGlobalSkill(doc.piName, doc.path) ||
            (action === "update" && doc.name !== doc.piName && await this.findShadowingPiGlobalSkill(doc.name, doc.path))) {
          return { success: false, error: "A governed skill has this name; the learned copy was not changed." };
        }
        return mutate(doc);`);
// Use Pi's identity for the shadow check, not for management or serialization.
skillStore = change(skillStore, 'import * as fs from "node:fs/promises";',
  'import * as fs from "node:fs/promises";\nimport { parseFrontmatter as parsePiFrontmatter } from "@earendil-works/pi-coding-agent";');
skillStore = change(skillStore, 'interface SkillStoreOptions {',
  'type ManagedSkillDocument = SkillDocument & { piName: string };\n\ninterface SkillStoreOptions {');
skillStore = change(skillStore, 'async readLocation(location: SkillLocation): Promise<SkillDocument | null>',
  'async readLocation(location: SkillLocation): Promise<ManagedSkillDocument | null>');
skillStore = change(skillStore, '      const skillName = meta.name?.trim() || location.slug;', `      const skillName = meta.name?.trim() || location.slug;
      let piName = skillName;
      try {
        const name = parsePiFrontmatter(raw).frontmatter.name;
        piName = typeof name === "string" && name ? name : path.basename(path.dirname(location.path));
      } catch { /* Invalid Pi metadata does not make the Hermes document uneditable. */ }`);
skillStore = change(skillStore, '        name: skillName,', '        name: skillName,\n        piName,');
// The upstream wildcard excludes project folders only. In this profile no
// history (including top-level JSONL) may be scanned during initialization.
const parser = change(files['src/store/session-parser.ts'], '  const collect = (dir:',
  "  if (!projectDir && excludeDirs.includes('*')) return [];\n  const collect = (dir:");
// 0.15 has a separate async discovery pass. It must neither walk excluded
// history nor consider a worker's in-progress (-1) receipt stale.
let discovery = change(files['src/store/session-discovery.ts'], '  const excludes = options.excludeDirs ?? [];',
  `  const excludes = options.excludeDirs ?? [];
  if (!options.projectDir && excludes.includes('*')) return found;`);
discovery = change(discovery, '    return Boolean(\n      row\n', '    return row?.size === -1 || Boolean(\n      row\n');
// Share the streaming parser but lend it our O_NOFOLLOW descriptor. Live Pi
// records commit at a newline; a complete-looking tail can still be in flight.
let stream = change(files['src/store/session-stream.ts'], '  filePath: string,', '  filePath: string | number,');
// The patched 3.x tokenizer exposes a synchronous text-to-token batch API.
// A Node Transform can deliver after finish(), so consume each chunk inline.
stream = changeUntil(stream, 'interface ParserInstance {', 'export interface SearchEntry {', `type Tokenizer = (text: string) => symbol | { values: ParserToken[] };
let jsonParser: ((options: { packValues: boolean }) => Tokenizer) | undefined;

`);
stream = change(stream, '  destroy(): void;\n', '');
stream = change(stream, '  const parser = new (parserConstructor())({ packValues: false, packKeys: false });',
  `  jsonParser ??= createRequire(import.meta.url)('stream-json/core/parser.js').jsonParser;
  if (!jsonParser) throw new Error('stream-json tokenizer is unavailable');
  const parse = jsonParser({ packValues: false });
  const decoder = new TextDecoder('utf-8', { fatal: true });`);
stream = changeUntil(stream, "  parser.on('error'", '    switch (token.name)', '  function consume(token: ParserToken) {\n');
stream = changeUntil(stream, '  });\n\n  return {\n    write(chunk: Buffer)', '      const rawContent = text.value();', `  }

  function feed(text: string) {
    const batch = parse(text);
    if (typeof batch !== 'symbol') for (const token of batch.values) consume(token);
  }

  return {
    write(chunk: Buffer) {
      if (invalid) return;
      try { feed(decoder.decode(chunk, { stream: true })); } catch { invalid = true; }
    },
    finish(): SearchEntry | null {
      if (invalid) return null;
      try { feed(decoder.decode()); } catch { return null; }
      if (!complete || invalid) return null;
`);
stream = changeUntil(stream, '    destroy() {', '  };\n}\n\nexport interface SessionRecord');
stream = change(stream, '        record.destroy();\n', '');
stream = change(stream, '    record?.destroy();\n', '');
stream = change(stream, '  types?: readonly string[],\n): Generator<SessionRecord',
  '  types?: readonly string[],\n  onRead?: (size: number) => void,\n): Generator<SessionRecord');
stream = change(stream, '      if (read === 3 &&', '      onRead?.(read);\n      if (read === 3 &&');
stream = change(stream, '      if (!size) break;', '      onRead?.(size);\n      if (!size) break;');
stream = change(stream, "const fd = fs.openSync(filePath, 'r');",
  "const fd = typeof filePath === 'number' ? filePath : fs.openSync(filePath, 'r');");
stream = change(stream, '    if (entry) yield { entry, offset: position };',
  `    if (typeof filePath === 'string' && entry) yield { entry, offset: position };`);
stream = change(stream, '    fs.closeSync(fd);', "    if (typeof filePath === 'string') fs.closeSync(fd);");
// Both synchronous and asynchronous incremental scans use this predicate.
// A scan already staging rows must not publish over a live worker's receipt.
let indexer = change(files['src/store/session-indexer.ts'], '  return Boolean(row && row.size === metadata.size',
  '  return row?.size === -1 || Boolean(row && row.size === metadata.size');
indexer = change(indexer, '      let updated = 0;', `      if (getStoredSessionFileMetadata(dbManager, filePath)?.size === -1 ||
          !mutationDetected(filePath, stat, beforeFingerprint)) throw new Error('Session changed during indexing');
      let updated = 0;`);
indexer = change(indexer, `      db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);`,
  `      if (getStoredSessionFileMetadata(dbManager, filePath)?.size === -1) return;
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);`);
const search = change(files['src/store/session-search.ts'], '    const conditions: string[] = [];',
  '    const conditions = ["NOT EXISTS (SELECT 1 FROM session_files sf WHERE sf.session_id = m.session_id AND sf.size = -1)"];');
// Failure Markdown contains both scopes. Give each manual plan exactly one
// scope, including when identical text exists on both sides of the boundary.
let failureStore = change(files['src/store/memory-store.ts'],
  `getAllFailureEntries(): string[] {
    return this.failureEntries.map((e) => this.stripMetadata(e));`,
  `getAllFailureEntries(project?: string | null): string[] {
    return this.failureEntries.map(entry => this.decodeEntry(entry))
      .filter(entry => project === undefined || entry.project === project)
      .map(entry => entry.text);`);
// Hermes has no separate failure limit. Both scopes share one file with the
// same Host limit as MEMORY.md, so use the default memory limit without doubling it.
failureStore = change(failureStore,
  '    if (target === "failure") return this.config.memoryCharLimit * 2; // Failures get more space\n', '');
failureStore = change(failureStore,
  'const matches = plannedEntries.filter((entry) => this.stripMetadata(entry).includes(oldText));',
  `const matches = plannedEntries.filter(entry => {
          const decoded = this.decodeEntry(entry);
          return (target !== "failure" || decoded.project === (operation.project ?? null))
            && decoded.text.includes(oldText);
        });`);
// Temporary write-policy backport. Pass each store's setting, never a global
// switch: another Pi instance and prompt filtering must keep their own policy.
const types = change(files['src/types.ts'], 'export interface MemoryConfig {',
  'export interface MemoryConfig {\n  credentialScanning?: boolean;');
let config = change(files['src/config.ts'], '  autoConsolidate: true,',
  '  credentialScanning: true,\n  autoConsolidate: true,');
config = change(config, '      let hasLegacyAutoConsolidate = false;',
  '      if (parsed.credentialScanning === false) config.credentialScanning = false;\n      let hasLegacyAutoConsolidate = false;');
let scanner = change(files['src/store/content-scanner.ts'], 'function scanContent(content: string)',
  'function scanContent(content: string, credentialScanning = true)');
scanner = change(scanner, '  // Check secret patterns',
  '  // Only credential patterns are optional. All threat checks above still apply.\n  if (credentialScanning === false) return null;');
// Digest-pinned write sites only; retain the review read filter on stored text.
failureStore = failureStore.replaceAll(/const scanError = scanContent\((\w+)\);/g,
  'const scanError = scanContent($1, this.config.credentialScanning);');
skillStore = change(skillStore, 'interface SkillStoreOptions {',
  'interface SkillStoreOptions {\n  credentialScanning?: boolean;');
skillStore = skillStore.replaceAll(/const scanError = scanContent\((.+)\);/g,
  'const scanError = scanContent($1, this.options.credentialScanning);');
main = change(main, '  const skillStore = new SkillStore({',
  '  const skillStore = new SkillStore({\n    credentialScanning: config.credentialScanning,');
let standing = change(files['src/store/standing-instructions.ts'], '    private readonly legacyFilePath?: string,',
  '    private readonly legacyFilePath?: string,\n    private readonly credentialScanning = true,');
standing = change(standing, 'scanContent(instruction)', 'scanContent(instruction, this.credentialScanning)');
main = change(main, 'path.join(legacyGlobalDir, STANDING_FILE) : undefined)',
  'path.join(legacyGlobalDir, STANDING_FILE) : undefined, config.credentialScanning)');

let manual = change(files['src/handlers/auto-consolidate.ts'],
  'function entriesForTarget(store: MemoryStore, target: MemoryTarget)',
  'function entriesForTarget(store: MemoryStore, target: MemoryTarget, failureScope?: string | null)');
manual = change(manual, 'return store.getAllFailureEntries();', 'return store.getAllFailureEntries(failureScope);');
manual = change(manual, 'project: toolTarget === "project" ?', 'project: toolTarget === "project" || toolTarget === "failure" ?');
manual = change(manual, '  const entries = entriesForTarget(store, target);',
  `  const scopedFailure = target === "failure" && directCtx !== null;
  const failureScope = scopedFailure ? projectName ?? null : undefined;
  const entries = entriesForTarget(store, target, failureScope);`);
manual = change(manual, 'const refreshed = entriesForTarget(store, target);',
  'const refreshed = entriesForTarget(store, target, failureScope);');
// Child tools cannot express a failure scope. Use the leased direct path for
// this target; a rejected plan must never fall back to unscoped mutations.
manual = change(manual, 'const childAvailable = (deps.canRunChild ?? canRunMemoryChild)();',
  'const childAvailable = !scopedFailure && (deps.canRunChild ?? canRunMemoryChild)();');
manual = change(manual, '        toolTarget: ToolMemoryTarget;\n      }> = [',
  '        toolTarget: ToolMemoryTarget;\n        failureScope?: string | null;\n      }> = [');
manual = change(manual, '{ label: "failure", store, target: "failure", toolTarget: "failure" },',
  '{ label: "failure", store, target: "failure", toolTarget: "failure", failureScope: null },');
manual = change(manual, '      if (activeProjectStore) {\n        targets.push({',
  `      if (activeProjectStore) {
        if (activeProjectName && store.getAllFailureEntries(activeProjectName).length) {
          targets.push({ label: "failure:" + activeProjectName, store, target: "failure",
            toolTarget: "failure", failureScope: activeProjectName });
        }
        targets.push({`);
manual = change(manual, 'entriesForTarget(item.store, item.target);', 'entriesForTarget(item.store, item.target, item.failureScope);');
manual = change(manual, '          activeProjectName,\n          deps,',
  '          item.target === "failure" ? item.failureScope : activeProjectName,\n          deps,');
// A deferred WAL read transaction cannot upgrade after the transcript worker
// commits. Acquire the writer slot before taking the reconciliation snapshot.
const memoryStore = change(files['src/store/sqlite-memory-store.ts'],
  `    const transactional = db.transaction?.(reconcile);
    return transactional ? transactional() : reconcile();
  };

  try {
    // Corruption errors`,
  `    db.exec('BEGIN IMMEDIATE');
    try {
      const result = reconcile();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  };

  try {
    // Corruption errors`);
// Repair may enumerate admitted project files and prune orphan rows, never read the agent-root fallback.
let syncMarkdown = change(files['src/handlers/sync-markdown-memories.ts'], `  const resolvedAgentRoot = path.resolve(agentRoot);
  const resolvedGlobalDir = path.resolve(globalDir);
  const globalDirName = path.dirname(resolvedGlobalDir) === resolvedAgentRoot
    ? path.basename(resolvedGlobalDir)
    : null;
  if (fs.existsSync(agentRoot)) {
    for (const name of fs.readdirSync(agentRoot)) {
      if ((globalDirName && name === globalDirName) || name === projectsMemoryDir || name === 'skills' || name.startsWith('.')) continue;
      if (projects.has(name)) continue;
      if (!isSafeProjectName(name, resolvedAgentRoot)) continue;
      const memoryFile = resolveAuthoritativeMemoryFile(resolvedAgentRoot, name);
      if (memoryFile) {
        projects.set(name, memoryFile);
      }
    }
  }

`, '');
syncMarkdown = change(syncMarkdown, 'scanProjectDirs(agentRoot: string, globalDir: string,', 'scanProjectDirs(agentRoot: string,');
syncMarkdown = change(syncMarkdown, 'scanProjectDirs(agentRoot, globalDir, projectsMemoryDir)', 'scanProjectDirs(agentRoot, projectsMemoryDir)');
// Only this standalone watchdog and the memory child it launches, never
// Hermes's in-process extension or the interactive Pi invoking pi.exec.
const watchdog = 'src/handlers/child-process-watchdog.mjs';
const watched = change(files[watchdog], 'const child = spawn(command, args, {',
  `import { setPriority } from "node:os";
if (import.meta.main) setPriority(0, 19);
const child = spawn(command, args, {`);
// The upstream quick_check now runs in its own worker, not on the owner.
const integrityWorker = 'src/store/db-integrity-worker.mjs';
const integrity = change(files[integrityWorker], "import { parentPort, workerData } from 'node:worker_threads';",
  `import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { setPriority } from 'node:os';
if (process.platform === 'linux' && !isMainThread) setPriority(0, 19);`);
for (const [file, source] of Object.entries(additions)) writeFileSync(join(pkg, file), source, { flag: 'wx' });
writeFileSync(join(pkg, watchdog), watched);
writeFileSync(join(pkg, integrityWorker), integrity);
writeFileSync(join(pkg, 'src/handlers/sync-markdown-memories.ts'), syncMarkdown);
writeFileSync(join(pkg, 'src/index.ts'), main);
writeFileSync(join(pkg, 'src/config.ts'), config);
writeFileSync(join(pkg, 'src/types.ts'), types);
writeFileSync(join(pkg, 'src/store/content-scanner.ts'), scanner);
writeFileSync(join(pkg, 'src/store/standing-instructions.ts'), standing);
writeFileSync(join(pkg, 'src/store/session-parser.ts'), parser);
writeFileSync(join(pkg, 'src/store/session-discovery.ts'), discovery);
writeFileSync(join(pkg, 'src/store/session-stream.ts'), stream);
writeFileSync(join(pkg, 'src/store/session-indexer.ts'), indexer);
writeFileSync(join(pkg, 'src/store/session-search.ts'), search);
writeFileSync(join(pkg, 'src/store/memory-store.ts'), failureStore);
writeFileSync(join(pkg, 'src/handlers/auto-consolidate.ts'), manual);
writeFileSync(join(pkg, 'src/store/sqlite-memory-store.ts'), memoryStore);
writeFileSync(join(pkg, 'src/tools/skill-tool.ts'), skillTool);
writeFileSync(join(pkg, 'src/constants.ts'), consolidationGuidance);
writeFileSync(join(pkg, 'src/store/skill-store.ts'), skillStore);
console.log('Prepared Hermes live transcript index worker and owner-wide skills (0.15.0)');
