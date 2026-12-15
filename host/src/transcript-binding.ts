/** Shared by the live Host and the Worker's saved-object metadata lookup. All
 * returned paths are home-relative; no caller opens a transcript for reading. */
export interface TranscriptSource {
  home: string;
  cwd: string;
  sessionId: string;
  mode: 'classic' | 'herdr';
  agent: 'pi' | 'claude';
}

/** Match the launchers' configured primary, not a secondary pane or custom command. */
export function transcriptAgent(tabs: readonly { id: string; command: string }[]): TranscriptSource['agent'] | undefined {
  if (!Array.isArray(tabs)) return;
  const primary = tabs.filter(tab => tab?.id === '1');
  if (primary.length !== 1) return;
  const command = primary[0].command;
  if (command === 'pi') return 'pi';
  if (command === 'claude' || command === 'claude --dangerously-skip-permissions') return 'claude';
}

type Binding = { directory: string; file: string } | { directory: string; piId: string };
const piId = /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/;
const claudeId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** Pi IDs can themselves contain underscores. Match after the FIRST separator. */
export function piTranscriptId(file: string): string | undefined {
  const match = /^[a-zA-Z0-9.-]+_([a-zA-Z0-9_.-]+)\.jsonl$/.exec(file);
  if (match && !file.includes('.conflict') && piId.test(match[1])) return match[1];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Native Herdr restores its own pane registrations, not a Classic ID file.
 * Focus/order is not identity. Multiple candidates cannot attest the primary. */
function herdrRegistration(text: string, agent: string) {
  const saved: unknown = JSON.parse(text);
  if (!record(saved) || saved.version !== 3 || !Array.isArray(saved.workspaces)) return;
  let found: Record<string, unknown> | undefined;
  for (const workspace of saved.workspaces) {
    if (!record(workspace) || !Array.isArray(workspace.tabs)) return;
    for (const tab of workspace.tabs) {
      if (!record(tab) || !record(tab.panes)) return;
      for (const pane of Object.values(tab.panes)) {
        if (!record(pane)) return;
        const ref = pane.agent_session;
        if (ref == null) continue;
        if (!record(ref)) return;
        if (ref.agent !== agent) continue;
        if (found || ref.source !== `herdr:${agent}`) return;
        found = ref;
      }
    }
  }
  return found;
}

export async function resolveTranscriptBinding(
  { home, cwd, mode, sessionId, agent }: TranscriptSource,
  read: (key: string, limit: number) => Promise<string | undefined>,
): Promise<Binding | undefined> {
  if (!/^[a-z0-9]{8,24}$/.test(sessionId) || (mode !== 'classic' && mode !== 'herdr')) return;
  const root = `.codeflare/${mode}/sessions/cf-${sessionId}`;
  const directory = agent === 'pi'
    ? `.pi/agent/sessions/--${cwd.slice(1).replace(/[\\/:]/g, '-')}--`
    : `.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}`;
  let id = (mode === 'classic' || agent === 'pi') ? (await read(`${root}/agent-session-id`, 256))?.trim() : undefined;
  if (mode === 'herdr' && id === undefined) {
    const text = await read(`${root}/session.json`, 64 * 1024);
    if (!text) return;
    const ref = herdrRegistration(text, agent);
    if (!ref || typeof ref.value !== 'string') return;
    if (ref.kind === 'path') {
      const prefix = `${home}/${directory}/`;
      if (!ref.value.startsWith(prefix)) return;
      const file = ref.value.slice(prefix.length);
      if (agent === 'pi' ? !piTranscriptId(file) : !file.endsWith('.jsonl') || !claudeId.test(file.slice(0, -6))) return;
      return { directory, file };
    }
    if (ref.kind !== 'id') return;
    id = ref.value;
  }
  if (!id) return;
  if (agent === 'pi') return piId.test(id) ? { directory, piId: id } : undefined;
  if (claudeId.test(id)) return { directory, file: `${id}.jsonl` };
}
