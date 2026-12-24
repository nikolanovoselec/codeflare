#!/usr/bin/env bash
# safe-graphify-update.sh - thin safety wrapper around upstream `graphify update`.
#
# Refresh graph.json and GRAPH_REPORT.md. Add --html only on request.
set -eu

CAP_KB="${GRAPHIFY_SAFE_RLIMIT_KB:-1500000}"
WORKERS="${GRAPHIFY_SAFE_WORKERS:-1}"

ulimit -v "$CAP_KB"
export GRAPHIFY_MAX_WORKERS="$WORKERS"
export GRAPHIFY_NO_TIPS=1
export GRAPHIFY_NO_AUTO_REFRESH=1

# Zero disables rendering. Upstream may remove graph.html on reconciliation.
limit=0
args=()
for arg in "$@"; do
    if [[ "$arg" == --html ]]; then
        # Incremental update returns before rendering when no files changed.
        export GRAPHIFY_FORCE=1
        limit="${GRAPHIFY_VIZ_NODE_LIMIT:-100000}"
    else
        args+=("$arg")
    fi
done
export GRAPHIFY_VIZ_NODE_LIMIT="$limit"

exec nice -n 19 timeout "${GRAPHIFY_BUILD_TIMEOUT:-600}" graphify update "${args[@]}"
