import { writeFile } from 'node:fs/promises';
import { dispatcherOAuthSource } from './dispatcher-oauth.mjs';

await writeFile(new URL('../src/operators/dispatcher-oauth.generated.mjs', import.meta.url), await dispatcherOAuthSource());
