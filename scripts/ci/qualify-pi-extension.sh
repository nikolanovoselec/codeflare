#!/usr/bin/env bash
set -euo pipefail

if [[ "$PKG" == pi-smart-compact || "$PKG" == pi-smart-session || "$PKG" == pi-smart-memory ]]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  # The suite applies the same image transform to a copy of the exact candidate.
  [[ "$(node -p 'require("./preseed/agents/pi/package.json").dependencies[process.env.PKG]')" == "$LAT" ]]
  node --test host/__tests__/pi-smart-compact-repair.test.js
fi
if [ "$PKG" = '@narumitw/pi-goal' ]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  node scripts/patch-pi-goal-review-control.mjs \
    "$LAT" preseed/agents/pi/node_modules/@narumitw/pi-goal
fi
if [ "$PKG" = '@narumitw/pi-plan-mode' ]; then
  node --input-type=module <<'NODE'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const version = process.env.LAT;
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Invalid Plan Mode candidate version');
const lock = JSON.parse(readFileSync('preseed/agents/pi/package-lock.json', 'utf8'));
const candidate = lock.packages?.['node_modules/@narumitw/pi-plan-mode'];
const archive = readFileSync(`host/__fixtures__/narumitw-pi-plan-mode-${version}.tgz`);
const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
if (candidate?.version !== version || candidate.integrity !== integrity) {
  throw new Error('Locked Plan Mode candidate does not match the reviewed archive');
}
NODE
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  node scripts/patch-pi-plan-mode-tool-policy.mjs \
    "$LAT" preseed/agents/pi/node_modules/@narumitw/pi-plan-mode
fi
if [ "$PKG" = '@dumbmice/pi-todo-loop' ]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  node scripts/patch-pi-todo-loop-default-pause.mjs preseed/agents/pi/node_modules/@dumbmice/pi-todo-loop
  node --test host/__tests__/pi-todo-loop-default-pause.test.js
fi
# Load the same fixed entrypoints the image warms. A successful npm install
# alone cannot prove these packages still load under the locked Pi SDK.
case "$PKG" in
  @gotgenes/pi-subagents) entry=src/index.ts ;;
  @calesennett/pi-codex-fast) entry=extensions/codex-fast.ts ;;
  pi-evaluate) entry=extensions/evaluate.ts ;;
  pi-open-tui) entry=extensions/open-tui/index.ts ;;
  pi-web-access) entry=dist/index.js ;;
  *) entry= ;;
esac
if [[ -n "$entry" ]]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  deps=preseed/agents/pi/node_modules
  if [[ "$PKG" == '@gotgenes/pi-subagents' ]]; then
    node scripts/patch-pi-subagents-notifications.mjs "$deps/$PKG"
  fi
  (
    scratch=$(mktemp -d)
    trap 'rm -rf -- "$scratch"' EXIT
    mkdir -p "$scratch/jiti"
    TMPDIR="$scratch" HOME="$scratch" PI_CODING_AGENT_DIR="$scratch/agent" \
      PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 \
      node scripts/verify-pi-lockstep.mjs --warm-jiti-entrypoints \
        "$deps/.bin/pi" "$scratch/jiti" "$deps/$PKG/$entry"
  )
fi
case "$PKG" in
  @juicesharp/rpiv-advisor|@juicesharp/rpiv-ask-user-question|@juicesharp/rpiv-todo)
    (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
    (cd preseed/npm-tools && npm ci --ignore-scripts --no-audit --no-fund)
    node scripts/patch-rpiv-todo-completion.mjs preseed/agents/pi/node_modules/@juicesharp/rpiv-todo
    # The shared verifier repairs Todo/advisor/questionnaire host peers
    # and requires the candidate to match the reviewed Advisor picker and questionnaire transforms.
    # Both SDKs must load the prepared trio before any branch is pushed.
    node scripts/verify-rpiv-host-peers.mjs preseed/agents/pi/node_modules
    node scripts/verify-rpiv-host-peers.mjs preseed/agents/pi/node_modules preseed/npm-tools/node_modules
    ;;
esac
npm ci --no-audit --no-fund --silent
if [ "$PKG" = '@narumitw/pi-goal' ]; then
  GOAL_CANDIDATE="$LAT" node --test host/__tests__/pi-goal-review-control-patch.test.js
  (cd preseed/npm-tools && npm ci --ignore-scripts --no-audit --no-fund)
  # Goal lives only in the prewarm tree. Both Pi installations must load
  # that same transformed entrypoint and independently replay their cache.
  for sdk in preseed/agents/pi preseed/npm-tools; do
    (
      scratch=$(mktemp -d)
      trap 'rm -rf -- "$scratch"' EXIT
      mkdir -p "$scratch/jiti"
      TMPDIR="$scratch" HOME="$scratch" PI_CODING_AGENT_DIR="$scratch/agent" \
        PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 \
        node scripts/verify-pi-lockstep.mjs --warm-jiti-entrypoints \
          "$sdk/node_modules/.bin/pi" "$scratch/jiti" preseed/agents/pi/node_modules/@narumitw/pi-goal/src/index.ts
    )
  done
fi
if [ "$PKG" = '@narumitw/pi-plan-mode' ]; then
  PLAN_MODE_CANDIDATE="$LAT" node --test host/__tests__/pi-plan-mode-policy-patch.test.js
  (
    scratch=$(mktemp -d)
    trap 'rm -rf -- "$scratch"' EXIT
    mkdir -p "$scratch/jiti"
    deps=preseed/agents/pi/node_modules
    TMPDIR="$scratch" HOME="$scratch" PI_CODING_AGENT_DIR="$scratch/agent" \
      PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 \
      node scripts/verify-pi-lockstep.mjs --warm-jiti-entrypoints \
        "$deps/.bin/pi" "$scratch/jiti" "$deps/@narumitw/pi-plan-mode/dist/index.ts"
  )
fi
if [ "$PKG" = 'pi-mcp-adapter' ]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  # Qualify this regenerated candidate before artifacts/commit/push.
  node scripts/qualify-pi-mcp.mjs
fi
if [ "$PKG" = 'pi-hermes-memory' ]; then
  (cd preseed/agents/pi && npm ci --ignore-scripts --no-audit --no-fund)
  # The same image transform must accept the candidate and pass behavioral
  # worker/SQLite and managed foreground qualification before publishing.
  node --test host/__tests__/pi-hermes-package.test.js host/__tests__/pi-hermes-live-index.test.js host/__tests__/pi-hermes-native.test.js
fi
