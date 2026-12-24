// Optional preload for the offline image probe only. Local inspector session,
// no listening port, source changes, expression evaluation or captured values.
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { pathToFileURL } from 'node:url';

export async function observeStages(file, stages, report) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const points = Object.entries(stages).map(([label, prefix]) => {
    const matches = lines.flatMap((line, index) => line.trimStart().startsWith(prefix) ? [index] : []);
    if (matches.length !== 1) throw new Error(`Missing or ambiguous diagnostic stage: ${label}`);
    return { label, lineNumber: matches[0] };
  });
  const session = new Session();
  session.connect();
  try {
    await session.post('Debugger.enable');
    const ids = [];
    for (const { lineNumber } of points) {
      const { breakpointId } = await session.post('Debugger.setBreakpointByUrl', { url: pathToFileURL(file).href, lineNumber });
      ids.push(breakpointId);
    }
    let previous;
    let next = 0;
    const durations = {};
    session.on('Debugger.paused', ({ params }) => {
      const now = performance.now();
      const matched = params.hitBreakpoints?.includes(ids[next]);
      void session.post('Debugger.resume');
      if (!matched) return;
      if (next) durations[points[next - 1].label] = Math.round(now - previous);
      previous = now;
      if (++next === points.length) {
        session.disconnect();
        report(durations);
      }
    });
  } catch (error) {
    session.disconnect();
    throw error;
  }
}

const entry = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/server/sessiond.js';
if (process.argv[1] === entry && process.env.PI_OFFLINE === '1' && process.env.CODEFLARE_PI_WEB_DAEMON === '1') {
  await observeStages(entry, {
    packages: 'await reconcileAutoInstallablePiPackages(',
    projects: 'const initialProjects = await projects.list(',
    plugins: 'const serverPlugins = await createServerPluginRuntime(',
    preferences: 'const pins = new SessionPinStore(',
    auth: 'const auth = await AuthService.create(',
    globalExtensions: 'await bootstrapAndFreezeGlobalExtensionProviders(',
    runtime: 'const catalogRefresher = new ModelCatalogRefresher(',
    interventions: 'await sessions.restoreInterventionState(',
    activation: 'auth.subscribe((change) => { sessions.applyAuthChange(change);',
    done: 'registerSessionDaemonRoutes(runtime);',
  }, timings => writeFileSync('/tmp/pi-web-stages.json', JSON.stringify(timings), { flag: 'wx', mode: 0o600 }));
}
