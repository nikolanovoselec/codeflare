// Managed Terminal Pi. The public ExtensionContext reports agent
// runs but not the awaited prompt preflight. Expose only that native counter;
// leave the installed package, stock pi-web, and other Pi processes untouched.
import { readFileSync, realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const preparedBoundary = 'this._promptPreflightCount++;let prepared;try{if(prepared=await this._preparePrompt(text,options),!prepared)return;if(this.isStreaming){await this._queuePrompt(prepared.text,prepared.images,options);return}await this._validateModelAndAuth()}finally{this._promptPreflightCount--}';
const profiles = {
  '1.7.0': ['chunk-Q6QBNASS.js', 'this._promptPreflightCount++;let trigger;try{trigger=await this._preparePrompt(text,options)}finally{this._promptPreflightCount--}'],
  '1.8.0': ['chunk-F5RK6SS3.js', preparedBoundary],
  '1.10.0': ['chunk-A6IMDCBN.js', preparedBoundary],
  '1.11.0': ['chunk-MQWENWES.js', preparedBoundary],
  '1.12.0': ['chunk-I52WLI6L.js', preparedBoundary],
};

// Workers inherit --import, but only the Classic CLI owns the prompt counter.
// Code Mode starts from a data URL and has no script path in argv[1].
if (isMainThread) installPromptPreflight();

function installPromptPreflight() {
  const bundle = dirname(realpathSync(process.argv[1]));
  const { version } = JSON.parse(readFileSync(join(bundle, '../../package.json'), 'utf8'));
  if (!Object.hasOwn(profiles, version)) throw new Error('Unreviewed managed Pi prompt preflight version');
  const [name, boundary] = profiles[version];
  const chunk = join(bundle, 'chunks', name);
  const url = pathToFileURL(chunk).href;
  const source = readFileSync(chunk, 'utf8');
  if (source.split(boundary).length !== 2) {
    throw new Error('Managed Pi prompt preflight boundary does not match the installed CLI');
  }
  const key = 'codeflare.pi.nativePromptPending';
  const probe = `globalThis[Symbol.for(${JSON.stringify(key)})]`;
  const adapted = source.replace(boundary, `${probe}(1);${boundary.slice(0, -1)};${probe}(-1)}`);
  let pending = 0;
  globalThis[Symbol.for(key)] = (delta = 0) => (pending += delta) > 0;
  registerHooks({
    load(moduleUrl, context, next) {
      if (moduleUrl === url) return { format: 'module', shortCircuit: true, source: adapted };
      return next(moduleUrl, context);
    },
  });
}
