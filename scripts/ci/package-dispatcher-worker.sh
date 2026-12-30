#!/usr/bin/env bash
# Both checks and delivery serialize the exact current environment config. This
# step receives no secrets and does not upload the candidate to Cloudflare.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $# == 1 && -f $1 && -z ${DISPATCHER_RESUME_TEST:-} ]]
export NO_COLOR=1 WRANGLER_SEND_METRICS=false
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
python3 -c 'import json,sys,tomllib; json.dump(tomllib.load(sys.stdin.buffer),sys.stdout)' < "$1" > wrangler.worker-input.json
npm ls --all @flue/runtime @flue/sdk @flue/vite agents @earendil-works/pi-ai @earendil-works/pi-durable \
  @earendil-works/chord @modelcontextprotocol/client @cloudflare/vite-plugin workerd wrangler
node --input-type=module -e "import { verifyInstalledSdk } from './scripts/ci/dispatcher-package.mjs'; verifyInstalledSdk()"
node_modules/.bin/vite build --config vite.config.ts
node scripts/ci/verify-dispatcher-worker.mjs
node_modules/.bin/wrangler deploy --dry-run --no-bundle --config wrangler.dispatcher.json \
  --outfile "$work/worker.multipart" 2>&1 | tee "$work/dry-run.log"
node scripts/ci/verify-dispatcher-worker.mjs upload "$work/worker.multipart"
node scripts/ci/check-bundle-size.mjs "$work/dry-run.log"
