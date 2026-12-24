#!/usr/bin/env bash
# Independent npm trees and the disposable fixture image can prepare together.
set -euo pipefail

image=''
if [[ -n "$PI_WEB_LANE" ]]; then
  base=$(awk '$1 == "FROM" && NF == 2 && $2 ~ /^mirror[.]gcr[.]io\/library\/node:/ { print $2 }' Dockerfile)
  [[ "$base" =~ ^mirror\.gcr\.io/library/node:[^@[:space:]]+@sha256:[0-9a-f]{64}$ ]]
  image=$base
fi

# Run children outside conditional lists so errexit applies to every command.
(
  cd preseed/agents/pi
  npm ci --ignore-scripts --prefer-offline --no-audit --no-fund
  node ../../../scripts/patch-rpiv-host-peers.mjs node_modules
  node ../../../scripts/patch-rpiv-todo-completion.mjs node_modules/@juicesharp/rpiv-todo
  node ../../../scripts/patch-rpiv-advisor-picker.mjs node_modules/@juicesharp/rpiv-advisor
) &
pids=("$!")
(
  cd image/pi-web
  npm ci --omit=dev --omit=peer --prefer-offline --no-audit --no-fund
  if [[ "$PI_WEB_LANE" == services ]]; then node ../../scripts/ci/smoke-pi-web-candidate.mjs; fi
  node prepare-client.mjs
  if [[ "$PI_WEB_LANE" == services ]]; then
    node static-client.mjs "$RUNNER_TEMP/pi-browser"
    node static-client.mjs
    node ../../scripts/ci/check-pi-web-static.mjs "$RUNNER_TEMP/pi-browser"
  fi
) &
pids+=("$!")

if [[ "$PI_WEB_LANE" == handoff ]]; then
  image="pi-web-handoff:${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
  docker build --tag "$image" - <<DOCKERFILE &
FROM $base
RUN apt-get update && apt-get install -y --no-install-recommends git python3 && rm -rf /var/lib/apt/lists/*
DOCKERFILE
  pids+=("$!")
elif [[ -n "$image" ]]; then
  # Resolve the same digest docker run would pull, alongside both npm trees.
  (docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image") &
  pids+=("$!")
fi

status=0
for pid in "${pids[@]}"; do wait "$pid" || status=$?; done
if (( status != 0 )); then exit "$status"; fi
if [[ -n "$image" ]]; then echo "image=$image" >> "$GITHUB_OUTPUT"; fi
