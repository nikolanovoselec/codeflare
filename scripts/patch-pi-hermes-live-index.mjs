#!/usr/bin/env node
// Qualify the exact locked Hermes build before writing any package files.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = process.argv[2];
if (!pkg || JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version !== '0.13.0') {
  throw new Error('Unsupported Hermes version: review the live index patch before updating the pin');
}
const reviewed = {
  'src/handlers/child-process-watchdog.mjs': '040f4b9f963ef2ed7850d47cb457368333e0f76b6086b81f3f13ae4de4e52d3b',
  'src/handlers/sync-markdown-memories.ts': 'dca297e7467d4b9bd22ba9b570ca5cc62185053008139e957af34b30dacde91f',
  'src/index.ts': 'b684f8cc536f60fc2c77210ed6b837d750fd0da1de87b34629ad00acd554c2cd',
  'src/store/session-parser.ts': 'e83f2894585f395b6e692f96bab97639e79a90015251dec2ed43af0b916e7c80',
  'src/store/session-indexer.ts': '158a56fbb96218af1326c183a2f58d5ffb3875a7d830a899d7633afb9f7c64e7',
  'src/store/session-search.ts': 'd3ca27865a52ffbf287f48daa82a8d33fdb940458c12dd33211a3740f3e89f8b',
  'src/store/sqlite-memory-store.ts': 'bb8ebc23e6f415b9a9ab46c8efce13e7d259c95d664f5f95bef54d5ce2832476',
  'src/tools/skill-tool.ts': '7c7fe5ca6ef9d1ee2d097a4e300bb1cea7f776e2330495d2dfd9bc91d1f36cf6',
  'src/constants.ts': '1eb169eedab4b0c5dec6729b85f3c6b02fe1d7fa441b3588849eca7ed83d07d1',
  'src/store/skill-store.ts': 'b2be395196a748f0ff058efc7ed358f2d4b5944dc175c9bfbf7f618814071232',
};
const files = {};
for (const [file, hash] of Object.entries(reviewed)) {
  const path = join(pkg, file);
  if (!lstatSync(path).isFile()) throw new Error(`Hermes ${file} is not a regular file`);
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
const additions = {};
for (const file of ['hermes-live-index.mjs', 'hermes-live-index-worker.mjs']) {
  const target = `src/handlers/codeflare-${file.replace(/^hermes-/, '')}`;
  if (existsSync(join(pkg, target))) throw new Error(`Hermes patch destination already exists: ${target}`);
  additions[target] = readFileSync(new URL(file, import.meta.url), 'utf8');
}
let main = files['src/index.ts'];
// Only the admitted session's working Markdown may seed its project store.
main = change(main, 'import { migrateLegacyProjectMemoryDirs } from "./project-memory-migration.js";\n', '');
main = change(main, `  // Keep project memory available for users upgrading from the old
  // ~/.pi/agent/<project>/ layout. This is non-destructive: legacy folders
  // remain in place while entries are copied/merged into projects-memory/.
  if (!lazy) migrateLegacyProjectMemoryDirs(agentRoot, config.projectsMemoryDir);
`, '');
main = change(main, '    if (lazy) migrateLegacyProjectMemoryDirs(agentRoot, config.projectsMemoryDir);\n', '');
main = change(main, 'indexSessionFromFile, pruneEphemeralReviewSessions', 'isLiveIndexIncomplete, pruneEphemeralReviewSessions');
main = change(main, main.split('\n').find(line => line.startsWith('import { scheduleLiveSessionIndex,')),
  'import { createLiveIndex } from "./handlers/codeflare-live-index.mjs";');
main = change(main, 'const liveIndexState: SessionLiveIndexState = { inProgress: false, promise: null };',
  'const liveIndex = createLiveIndex(path.join(globalDir, "sessions.db"), (error) => console.warn(`⚠️ Live session indexing failed: ${error}`));');
main = change(main, `scheduleLiveSessionIndex(dbManager, ctx.sessionManager, {
      state: liveIndexState,
      // A close is teardown noise, not a failure; real errors still warn.
      onError: (err) => reportLiveSessionIndexError(err, (message) => console.warn(message)),
    });`, 'liveIndex.enqueue(ctx.sessionManager.getSessionFile(), ctx.sessionManager.getSessionId());');
main = change(main, '      scheduleSessionBackfill(dbManager, sessionsDir, {', `      const current = sessionContext?.sessionManager;
      const input = current?.getSessionFile();
      if (current && input && isLiveIndexIncomplete(dbManager, input)) {
        liveIndex.enqueue(input, current.getSessionId());
      }
      scheduleSessionBackfill(dbManager, sessionsDir, {`);
const start = main.indexOf('    // First, before anything is closed: no further live-index timer');
const end = main.indexOf('\n  });', start);
if (start < 0 || end < 0) throw new Error('Hermes shutdown boundary changed');
main = main.slice(0, start) + `    liveIndex.stop();
    try {
      await initialization.close();
      const ready = !lazy || initialization.isReady();
      await measureLifecycle("shutdown.index-waits", () => Promise.all([
        waitForSessionBackfill(SESSION_BACKFILL_SHUTDOWN_TIMEOUT_MS, backfillState),
        liveIndex.close(ready ? ctx.sessionManager.getSessionFile() : undefined, ctx.sessionManager.getSessionId()),
      ]));
    } finally {
      try { await liveIndex.close(); }
      finally {
        databaseClosed = true;
        try { measureLifecycleSync("shutdown.database-close", () => dbManager.close()); }
        catch { /* Best effort only. */ }
      }
    }` + main.slice(end);
// Skills belong to the bucket owner, not to the configured session fact store.
main = change(main, 'globalSkillsDir: path.join(globalDir, "skills"),',
  'globalSkillsDir: path.join(agentRoot, "pi-hermes-memory", "skills"),');
main = change(main, '    piGlobalSkillsDir: path.join(agentRoot, "skills"),', `    piGlobalSkillsDir: path.join(agentRoot, "skills"),
    loadedSkillPath: (name) => pi.getCommands().find(command => command.source === "skill" && command.name === \`skill:\${name}\`)?.sourceInfo.path,`);
main = change(main, 'import { detectProject, detectProjectSkills } from "./project.js";',
  'import { detectProject } from "./project.js";');
main = change(main, `export function resolveProjectSkillDiscovery(
  skillStore: SkillStore,
  projectsMemoryDir: string | undefined,
  cwd?: string,
): { skillPaths: string[] } {
  const detected = detectProjectSkills(projectsMemoryDir, cwd);
  skillStore.setProjectContext(detected.name, detected.skillsDir);

  // Pi auto-discovers its own \`~/.pi/agent/skills/\`, but this extension keeps
  // its generated skills in a directory of its own so users can audit, wipe, or
  // ignore them without touching skills they installed themselves (#126). Both
  // of ours must therefore be contributed here.
  const skillPaths = [skillStore.getGlobalSkillsDir()];
  if (detected.skillsDir) skillPaths.push(detected.skillsDir);
  return { skillPaths };
}

export function registerProjectSkillDiscoveryHandler(
  pi: Pick<ExtensionAPI, "on">,
  skillStore: SkillStore,
  projectsMemoryDir: string | undefined,
): void {
  pi.on("resources_discover", async (event, _ctx) => {
    return resolveProjectSkillDiscovery(skillStore, projectsMemoryDir, (event as { cwd?: string }).cwd);
  });
}

`, '');
main = change(main, `  const refreshSkillProjectContext = (cwd?: string) => {
    const resource = resolveProjectSkillDiscovery(skillStore, config.projectsMemoryDir, cwd);
    return {
      name: skillStore.getProjectName(),
      skillsDir: skillStore.getProjectSkillsDir(),
      resource,
    };
  };

`, '');
main = change(main, `    refreshSkillProjectContext(ctx.cwd);
    if (config.skillsEnabled) {
      await skillStore.migrateLegacySkills();
      await skillStore.ensureDiscoveredRoots();
    }
  });

  if (config.skillsEnabled) registerProjectSkillDiscoveryHandler(pi, skillStore, config.projectsMemoryDir);`,
  `    if (config.skillsEnabled) await skillStore.ensureDiscoveredRoots();
  });

  if (config.skillsEnabled) {
    pi.on("resources_discover", () => ({ skillPaths: [skillStore.getGlobalSkillsDir()] }));
  }`);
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
- 'project': procedures tied to this repo's paths, scripts, architecture, deploy flow, or conventions. Written to ~/.pi/agent/projects-memory/<project>/skills/<slug>/SKILL.md.`,
  `- 'global' and 'project': both write to ~/.pi/agent/pi-hermes-memory/skills/<slug>/SKILL.md, shared by the same bucket owner's sessions across repositories when policy permits. Pi's governed skills take precedence; a name already used there is rejected. Describe repository applicability in the skill's description.`);
// Hermes serializes doc.name on revision, which may differ from Pi's current name.
const shadowGuard = (revising = false) => `    if (await this.findShadowingPiGlobalSkill(doc.piName, doc.path)${revising ? ` ||
        (doc.name !== doc.piName && await this.findShadowingPiGlobalSkill(doc.name, doc.path))` : ''}) {
      return { success: false, error: "A governed skill has this name; the learned copy was not changed." };
    }

`;
let skillStore = change(files['src/store/skill-store.ts'], '  piGlobalSkillsDir?: string;',
  '  piGlobalSkillsDir?: string;\n  loadedSkillPath?: (name: string) => string | undefined;');
skillStore = change(skillStore, '  constructor(options: SkillStoreOptions = {}) {', '  constructor(private readonly options: SkillStoreOptions = {}) {');
skillStore = change(skillStore, 'findShadowingPiGlobalSkill(slug: string)',
  'findShadowingPiGlobalSkill(slug: string, destination = path.join(this.globalSkillsDir, slug, "SKILL.md"))');
skillStore = change(skillStore, `    if (path.resolve(this.piGlobalSkillsDir) === path.resolve(this.globalSkillsDir)) return null;
    const candidate = path.join(this.piGlobalSkillsDir, slug, "SKILL.md");
    return await exists(candidate) ? candidate : null;`, `    const winner = this.options.loadedSkillPath?.(slug);
    return winner && path.resolve(winner) !== path.resolve(destination) ? winner : null;`);
skillStore = change(skillStore, '    const sectionHeader = `## ${sectionName}`;', `${shadowGuard(true)}    const sectionHeader = \`## \${sectionName}\`;`);
skillStore = change(skillStore, '    const newDescription = description || doc.description;', `${shadowGuard(true)}    const newDescription = description || doc.description;`);
skillStore = change(skillStore, '\n    await fs.unlink(doc.path);', `\n${shadowGuard()}    await fs.unlink(doc.path);`);
// Use Pi's identity for the shadow check, not for management or serialization.
skillStore = change(skillStore, 'import * as fs from "node:fs/promises";',
  'import * as fs from "node:fs/promises";\nimport { parseFrontmatter as parsePiFrontmatter } from "@earendil-works/pi-coding-agent";');
skillStore = change(skillStore, 'interface SkillStoreOptions {',
  'type ManagedSkillDocument = SkillDocument & { piName: string };\n\ninterface SkillStoreOptions {');
skillStore = change(skillStore, 'async loadSkill(skillId: string): Promise<SkillDocument | null>',
  'async loadSkill(skillId: string): Promise<ManagedSkillDocument | null>');
skillStore = change(skillStore, 'async readLocation(location: SkillLocation): Promise<SkillDocument | null>',
  'async readLocation(location: SkillLocation): Promise<ManagedSkillDocument | null>');
skillStore = change(skillStore, '      const skillName = meta.name?.trim() || location.slug;', `      const skillName = meta.name?.trim() || location.slug;
      let piName = skillName;
      try {
        const name = parsePiFrontmatter(raw).frontmatter.name;
        piName = typeof name === "string" && name ? name : path.basename(path.dirname(location.path));
      } catch { /* Invalid Pi metadata does not make the Hermes document uneditable. */ }`);
skillStore = change(skillStore, '        name: skillName,', '        name: skillName,\n        piName,');
const parser = change(files['src/store/session-parser.ts'],
  "  const content = readUtf8WithoutBom(filePath);\n  const lines = content.split('\\n').filter(line => line.trim());",
  "  return parseSessionText(readUtf8WithoutBom(filePath), types);\n}\n\nexport function parseSessionText(content: string, types?: readonly string[]): ParsedSession | null {\n  const lines = stripLeadingBom(content).split('\\n').filter(line => line.trim());");
// Backfill must not expose partial worker rows or publish a stale file receipt.
let indexer = change(files['src/store/session-indexer.ts'], 'function storedSessionFileMatches(', `export function isLiveIndexIncomplete(dbManager: DatabaseManager, filePath: string): boolean {
  return getStoredSessionFileMetadata(dbManager, filePath)?.size === -1;
}

function storedSessionFileMatches(`);
indexer = change(indexer, '  const indexResult = indexSessionFromFile(dbManager, file);', `  if (isLiveIndexIncomplete(dbManager, file)) {
    result.sessionsSkipped++;
    return;
  }
  const indexResult = indexSessionFromFile(dbManager, file);`);
indexer = change(indexer, '  const writeSession = () => {', `  let stale = false;
  const writeSession = () => {
    if (metadata) {
      const current = getSessionFileMetadata(metadata.path);
      if (isLiveIndexIncomplete(dbManager, metadata.path) || current.size !== metadata.size || current.mtimeMs !== metadata.mtimeMs) {
        stale = true;
        return;
      }
    }`);
indexer = change(indexer, 'skipped: Boolean(existingSession) && !added && !removed', 'skipped: stale || (Boolean(existingSession) && !added && !removed)');
const search = change(files['src/store/session-search.ts'], '    const conditions: string[] = [];',
  '    const conditions = ["NOT EXISTS (SELECT 1 FROM session_files sf WHERE sf.session_id = m.session_id AND sf.size = -1)"];');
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
for (const [file, source] of Object.entries(additions)) writeFileSync(join(pkg, file), source, { flag: 'wx' });
writeFileSync(join(pkg, watchdog), watched);
writeFileSync(join(pkg, 'src/handlers/sync-markdown-memories.ts'), syncMarkdown);
writeFileSync(join(pkg, 'src/index.ts'), main);
writeFileSync(join(pkg, 'src/store/session-parser.ts'), parser);
writeFileSync(join(pkg, 'src/store/session-indexer.ts'), indexer);
writeFileSync(join(pkg, 'src/store/session-search.ts'), search);
writeFileSync(join(pkg, 'src/store/sqlite-memory-store.ts'), memoryStore);
writeFileSync(join(pkg, 'src/tools/skill-tool.ts'), skillTool);
writeFileSync(join(pkg, 'src/constants.ts'), skillGuidance);
writeFileSync(join(pkg, 'src/store/skill-store.ts'), skillStore);
console.log('Prepared Hermes live transcript index worker and owner-wide skills (0.13.0)');
