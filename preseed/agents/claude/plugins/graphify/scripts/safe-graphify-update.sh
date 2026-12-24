#!/usr/bin/env bash
# safe-graphify-update.sh - drop-in replacement for `graphify update <path>`
# that pins single-worker AST extraction and caps virtual memory so a
# runaway rebuild dies with ENOMEM instead of OOM-killing the whole
# container session.
#
# Reason for existing:
#   The codeflare container is limited CPU, 3.2 GB RAM, no swap. A bare
#   `graphify update .` on a dense ~700-file codebase has been observed
#   to take down the entire Claude session by exhausting memory before
#   the kernel could intervene gracefully. Measured peak on graphify
#   0.8.16 + codeflare: 445 MB with GRAPHIFY_MAX_WORKERS=1, well under
#   the cap below; a hypothetical multi-worker run or a future regression
#   would still be bounded by RLIMIT_AS rather than crashing the session.
#
# Tuning knobs (env overrides, all optional):
#   GRAPHIFY_SAFE_RLIMIT_KB  default 1500000  (1.5 GB virtual-memory cap;
#                                              leaves ~1.7 GB headroom on
#                                              a 3.2 GB container; measured
#                                              codeflare peak on 0.8.16 is
#                                              445 MB, so 3.4x actual headroom)
#   GRAPHIFY_SAFE_WORKERS    default 1        (AST extraction subprocess
#                                              count; 1 is safest on a
#                                              resource-constrained container)
#
# Forwards all arguments except the wrapper-only --html to `graphify update`, so any flag the underlying CLI
# accepts (`--force`, `--no-cluster`, etc.) works unchanged.
#
# Usage:
#   safe-graphify-update.sh .                       # graph and report only
#   safe-graphify-update.sh . --html                # also request graph.html
#   safe-graphify-update.sh . --no-cluster          # forwarded flag
#   GRAPHIFY_SAFE_RLIMIT_KB=2000000 safe-graphify-update.sh .  # raise cap to 2 GB

# set -e: fail closed. If `ulimit -v` can't apply the cap (e.g. the
# parent's existing RLIMIT_AS is lower and bash refuses to raise it),
# the wrapper aborts BEFORE exec'ing graphify - never silently leave
# the unsafe path open.
set -eu

CAP_KB="${GRAPHIFY_SAFE_RLIMIT_KB:-1500000}"
WORKERS="${GRAPHIFY_SAFE_WORKERS:-1}"

# RLIMIT_AS cap; inherited by the exec'd graphify child. If graphify
# tries to allocate past it, malloc/mmap returns ENOMEM and graphify
# crashes cleanly - the parent shell (and session) survive.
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

exec nice -n 19 graphify update "${args[@]}"
