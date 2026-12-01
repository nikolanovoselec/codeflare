#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const safeId = /^[a-zA-Z0-9_-]{1,128}$/;

export function buildBrowserRunAttach(args, env) {
  if (args.length !== 1 || !safeId.test(args[0])) throw Error('Specify exactly one Browser Run session ID');
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  if (!account || !safeId.test(account) || !token?.trim()) throw Error('Configured Browser Run account and credential are required');
  return [
    `--wsEndpoint=wss://api.cloudflare.com/client/v4/accounts/${account}/browser-rendering/devtools/browser/${args[0]}`,
    `--wsHeaders=${JSON.stringify({ Authorization: `Bearer ${token}` })}`,
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = buildBrowserRunAttach(process.argv.slice(2), process.env);
    const child = spawn('/opt/codeflare/bin/chrome-devtools-mcp', args, { stdio: 'inherit' });
    child.on('error', () => { console.error('Could not launch the installed Chrome DevTools MCP'); process.exitCode = 1; });
    child.on('exit', (code) => { process.exitCode = code ?? 1; });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
