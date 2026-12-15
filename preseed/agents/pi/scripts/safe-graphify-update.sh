#!/usr/bin/env bash
# safe-graphify-update.sh - thin safety wrapper around upstream `graphify update`.
#
# Mirrors Codeflare's Claude wrapper: no custom extraction, no custom graph
# rewriting, no post-build normalization. The only local behavior is bounding
# worker count, virtual memory and runtime so upstream Graphify can fail cleanly in the
# resource-constrained Codeflare container.
#
# Upstream `graphify update` writes the official unlabeled graph/report/HTML.
# Optional community labeling may regenerate them through
# local-graphify-labels.sh apply; callflow.html is exported separately in either
# path.
set -eu

CAP_KB="${GRAPHIFY_SAFE_RLIMIT_KB:-1500000}"
WORKERS="${GRAPHIFY_SAFE_WORKERS:-1}"

ulimit -v "$CAP_KB"
export GRAPHIFY_MAX_WORKERS="$WORKERS"
export GRAPHIFY_NO_TIPS=1
export GRAPHIFY_NO_AUTO_REFRESH=1
export GRAPHIFY_VIZ_NODE_LIMIT="${GRAPHIFY_VIZ_NODE_LIMIT:-100000}"

nice -n 19 timeout "${GRAPHIFY_BUILD_TIMEOUT:-600}" graphify update "$@"

echo "safe-graphify-update: official unlabeled graph/report/HTML generated; export callflow.html directly or optionally apply local community labels"
