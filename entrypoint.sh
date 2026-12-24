#!/bin/bash
set -euo pipefail
# Build version: ISO timestamp of container start time
BUILD_VERSION="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
# Codeflare Container Entrypoint - rclone bisync version
# Health metrics now consolidated into terminal server on port 8080

echo "[entrypoint] ============================================"
echo "[entrypoint] BUILD VERSION: $BUILD_VERSION"
echo "[entrypoint] ============================================"
echo "[entrypoint] Starting codeflare container..."
echo "[entrypoint] Bash version: $BASH_VERSION"
echo "[entrypoint] Date: $(date)"
echo "[entrypoint] PWD: $(pwd)"

# Initialize PID placeholders
# Empty, not 0. `kill 0` is POSIX for "signal every process in my process
# group", and the guard at the kill site is `[ -n "$TERMINAL_PID" ]`, which "0"
# satisfies. The exposure window is from the trap being armed (~line 1429) until
# the real PID is assigned (~line 1866): a shutdown landing in there ran `kill 0`
# and SIGTERMed the whole container group, including PID 1, which carries the
# same trap. The sibling placeholder (SYNC_DAEMON_PID="") is the right idiom.
TERMINAL_PID=""

echo "[entrypoint] pwd: $(pwd)"
echo "[entrypoint] HOME: $HOME"
echo "[entrypoint] node version: $(node --version)"

# Ensure /dev/shm exists and is mounted as tmpfs.
#
# Python's multiprocessing.Lock (used by concurrent.futures.ProcessPoolExecutor
# inside graphify's AST extractor, the memory-capture hook's chunker, and
# the vault-extract subagent's writer) needs POSIX shared memory at
# /dev/shm to allocate semaphores. Without it, even a 1-worker
# ProcessPool fails at startup with `[Errno 2] No such file or directory`
# from multiprocessing/synchronize.py:57 (SemLock.__init__ -> sem_open).
#
# On a cold Firecracker microVM boot, the rootfs ships without the
# /dev/shm mountpoint directory; the kernel does carry the mount in its
# table but userspace cannot reach it until a directory exists at the
# expected path. Create the directory if missing, then mount tmpfs if
# nothing is mounted there yet. Idempotent — re-runs on warm boots are
# silent no-ops because mkdir -p and the mountpoint check both succeed.
if [ ! -d /dev/shm ] || ! mountpoint -q /dev/shm 2>/dev/null; then
    mkdir -p /dev/shm 2>/dev/null || true
    if ! mountpoint -q /dev/shm 2>/dev/null; then
        if mount -t tmpfs tmpfs /dev/shm 2>/dev/null; then
            echo "[entrypoint] /dev/shm: mounted tmpfs (Python multiprocessing now functional)"
        else
            echo "[entrypoint] /dev/shm: mount failed - Python multiprocessing tools (graphify, memory-capture, vault-extract) will fail; aborting container boot" >&2
            exit 1
        fi
    fi
fi

# Required process-lifetime state lives under /run. `/tmp` is disposable and
# may be cleared at any instant without breaking sync, services, or readiness.
# Production owns this fixed root; extracted test harnesses rewrite this one
# assignment when they need an isolated fixture.
export CODEFLARE_RUNTIME_ROOT="/run/codeflare"
SYNC_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/sync"
SERVICES_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/services"
OPENVSCODE_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/openvscode"
HERDR_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/herdr"
LOCKS_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/locks"
MARKERS_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/markers"
mkdir -p "$SYNC_RUNTIME_DIR/rclone" "$SERVICES_RUNTIME_DIR" "$OPENVSCODE_RUNTIME_DIR" "$HERDR_RUNTIME_DIR" "$LOCKS_RUNTIME_DIR" "$MARKERS_RUNTIME_DIR"
chmod 0700 "$CODEFLARE_RUNTIME_ROOT" "$SYNC_RUNTIME_DIR" "$SYNC_RUNTIME_DIR/rclone" \
    "$SERVICES_RUNTIME_DIR" "$OPENVSCODE_RUNTIME_DIR" "$HERDR_RUNTIME_DIR" "$LOCKS_RUNTIME_DIR" "$MARKERS_RUNTIME_DIR"
export CODEFLARE_SYNC_DAEMON_PIDFILE="$SYNC_RUNTIME_DIR/sync-daemon.pid"
export CODEFLARE_OPENVSCODE_EXTENSIONS_DIR="$OPENVSCODE_RUNTIME_DIR/data/extensions"
export CODEFLARE_GRAPH_LOCK="$LOCKS_RUNTIME_DIR/graphify-global.lock"

# Restore parent-validated, digest-bound Operator package resources before any
# agent/context service starts. Package paths are relative beneath this fixed,
# non-synced parent-owned root; packages cannot select host filesystem paths.
export CODEFLARE_OPERATOR_RESOURCE_ROOT="$CODEFLARE_RUNTIME_ROOT/operator-resources"
if [ -n "${CODEFLARE_OPERATOR_PACKAGE_RESOURCES:-}" ]; then
    node <<'CODEFLARE_PACKAGE_RESOURCES'
const fs = require('node:fs');
const pathModule = require('node:path');
const crypto = require('node:crypto');
const projection = JSON.parse(process.env.CODEFLARE_OPERATOR_PACKAGE_RESOURCES);
if (projection.schemaVersion !== 1 || !/^[0-9a-f]{64}$/.test(projection.artifactDigest)
    || !Array.isArray(projection.files) || projection.files.length > 64) throw new Error('Invalid Operator package resources');
const base = process.env.CODEFLARE_OPERATOR_RESOURCE_ROOT;
const root = pathModule.join(base, projection.artifactDigest);
fs.mkdirSync(base, { recursive: true, mode: 0o700 });
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
for (const file of projection.files) {
  const relative = file.destination;
  const bytes = Buffer.from(file.content, 'utf8');
  if (typeof relative !== 'string' || relative.length < 2 || relative.length > 2048 || relative.startsWith('/')
      || /[\\%\x00-\x1f\x7f]/.test(relative)
      || relative.split('/').some(part => !part || part === '.' || part === '..')
      || !Number.isInteger(file.size) || file.size < 0 || file.size > 1024 * 1024
      || bytes.length !== file.size || !/^[0-9a-f]{64}$/.test(file.sha256)
      || crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw new Error('Invalid Operator package resource');
  }
  const destination = pathModule.join(root, relative);
  fs.mkdirSync(pathModule.dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.codeflare-${process.pid}`;
  fs.writeFileSync(temporary, bytes, { mode: 0o600 });
  fs.renameSync(temporary, destination);
}
CODEFLARE_PACKAGE_RESOURCES
fi

# Check R2 environment variables (configured/missing status only)
echo "[entrypoint] === R2 ENV STATUS ===" | tee $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "R2_BUCKET_NAME: ${R2_BUCKET_NAME:+configured}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "R2_ENDPOINT: ${R2_ENDPOINT:+configured}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "R2_ACCESS_KEY_ID: ${R2_ACCESS_KEY_ID:+configured}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "R2_SECRET_ACCESS_KEY: ${R2_SECRET_ACCESS_KEY:+configured}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "R2_ACCOUNT_ID: ${R2_ACCOUNT_ID:+configured}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
echo "[entrypoint] === END R2 ENV STATUS ===" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log

# Set TERM for proper terminal handling
TERM=xterm-256color
export TERM

# === Fast Start: control auto-update behavior ===
configure_fast_start_environment() {
    if [ "${FAST_CLI_START:-true}" = "false" ]; then
        # Unset Dockerfile-level vars so tools CAN auto-update
        unset DISABLE_AUTOUPDATER OPENCODE_DISABLE_AUTOUPDATE COPILOT_AUTO_UPDATE DISABLE_INSTALLATION_CHECKS PI_OFFLINE PI_SKIP_VERSION_CHECK
    else
        # Ensure all disable vars are set (use bundled versions)
        export DISABLE_AUTOUPDATER=1
        export OPENCODE_DISABLE_AUTOUPDATE=1
        export COPILOT_AUTO_UPDATE=false
        export PI_OFFLINE=1
        export PI_SKIP_VERSION_CHECK=1
    fi
}
configure_fast_start_environment

# User directories (local disk)
USER_HOME="/home/user"
USER_WORKSPACE="$USER_HOME/workspace"
USER_CLAUDE_DIR="$USER_HOME/.claude"
USER_CLAUDE_JSON="$USER_HOME/.claude.json"

# Create user home directory structure
mkdir -p "$USER_HOME" "$USER_WORKSPACE" "$USER_CLAUDE_DIR"
export HOME="$USER_HOME"

configure_pi_jiti_runtime_cache() {
    local isolation_root="${1:-}"
    local runtime_tmp="$CODEFLARE_RUNTIME_ROOT/pi-tmp"
    local image_cache="$isolation_root/opt/codeflare/jiti-cache"
    mkdir -p "$runtime_tmp"
    if [ -L "$runtime_tmp/jiti" ] && [ ! -e "$runtime_tmp/jiti" ]; then
        rm "$runtime_tmp/jiti"
    fi
    if [ -d "$image_cache" ] && [ ! -e "$runtime_tmp/jiti" ]; then
        ln -s "$image_cache" "$runtime_tmp/jiti"
        echo "[entrypoint] Pi jiti transpile cache symlinked under stable runtime tmp"
    fi
    export TMPDIR="$runtime_tmp"
}
configure_pi_jiti_runtime_cache

# REQ-MEM-001 AC3 + AC9: propagate the user's IANA timezone (set by the
# Worker from the browser via /api/preferences) into the container's
# clock surface. Without this, every `date` inside the container
# reports UTC even though the env var arrives - capture filenames
# silently fall back to UTC and terminal `date` confuses users in
# non-UTC zones. Three artifacts that all need to agree:
#
#   $TZ              - process-level (POSIX); inherited by every child
#   /etc/timezone    - Debian/Ubuntu canonical file (some tools read this)
#   /etc/localtime   - zoneinfo binary the libc loads for localtime(3)
#
# We only act if USER_TIMEZONE is set AND points to a real zoneinfo
# file - typo'd or unknown zones (e.g. "Mars/Olympus") fall through
# to UTC silently rather than crashing the boot. The Worker-side
# isValidIanaTz validator catches typos at write time; this is the
# belt-and-braces.
if [ -n "${USER_TIMEZONE:-}" ] && [ -f "/usr/share/zoneinfo/$USER_TIMEZONE" ]; then
    export TZ="$USER_TIMEZONE"
    echo "$USER_TIMEZONE" > /etc/timezone 2>/dev/null || true
    ln -sf "/usr/share/zoneinfo/$USER_TIMEZONE" /etc/localtime 2>/dev/null || true
    echo "[entrypoint] Timezone set: $USER_TIMEZONE ($(date '+%Z %z'))"
else
    echo "[entrypoint] Timezone defaulting to UTC (USER_TIMEZONE='${USER_TIMEZONE:-unset}')"
fi

# Context-mode bridge idle-reaper is intentionally NOT globally disabled here. Codeflare loads
# context-mode's Pi extension through the managed context-mode-runtime.ts owner guard, not through
# the shared package resource set: the foreground session owns the single bridge while in-process
# subagents use the equivalent Bash transport and never spawn bridge helpers. A global
# `export CONTEXT_MODE_BRIDGE_IDLE_MS=0` would still disable any bridge reaper process-wide — do not
# re-add it.

# Force HTML visualization generation regardless of graph size.
# Default graphify limit is 5000 nodes; codeflare repos routinely exceed this.
# Codeflare policy: graph.html is never skipped (user directive).
export GRAPHIFY_VIZ_NODE_LIMIT=100000

# Track sync status
SYNC_STATUS="pending"
SYNC_ERROR=""
SYNC_DAEMON_PID=""

# ============================================================================
# rclone configuration
# ============================================================================
create_rclone_config() {
    echo "[entrypoint] Creating rclone config..."

    # Check required variables
    if [ -z "${R2_ACCESS_KEY_ID:-}" ]; then
        SYNC_ERROR="R2_ACCESS_KEY_ID not set"
        SYNC_STATUS="skipped"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 1
    fi

    if [ -z "${R2_SECRET_ACCESS_KEY:-}" ]; then
        SYNC_ERROR="R2_SECRET_ACCESS_KEY not set"
        SYNC_STATUS="skipped"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 1
    fi

    if [ -z "${R2_BUCKET_NAME:-}" ]; then
        SYNC_ERROR="R2_BUCKET_NAME not set"
        SYNC_STATUS="skipped"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 1
    fi

    if [ -z "${R2_ENDPOINT:-}" ]; then
        SYNC_ERROR="R2_ENDPOINT not set"
        SYNC_STATUS="skipped"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 1
    fi

    echo "[entrypoint] R2 credentials: configured"

    # Create rclone config directory
    mkdir -p "$USER_HOME/.config/rclone"

    # Create the file 0600 BEFORE anything is written to it. The chmod further
    # down used to be the first thing narrowing the mode, so between the heredoc
    # and that chmod the R2 access key, secret and the base64 ENCRYPTION_KEY sat
    # in a world-readable file. Short window, single-tenant container — but the
    # ordering costs nothing.
    #
    # NOT a bare `umask 077`: umask is per-PROCESS, not per-function, so setting
    # it here would silently narrow the mode of every file this entrypoint
    # creates afterwards. Creating this one file 0600 gives the same guarantee
    # with no global side effect; `cat >`, `cat >>` and `sed -i` all preserve the
    # mode, so the trailing chmod is now belt-and-braces rather than the gate.
    : > "$USER_HOME/.config/rclone/rclone.conf"
    chmod 600 "$USER_HOME/.config/rclone/rclone.conf"

    # Write rclone config (quoted heredoc to prevent shell expansion, then substitute)
    cat > "$USER_HOME/.config/rclone/rclone.conf" << 'RCLONE_EOF'
[r2]
type = s3
provider = Cloudflare
access_key_id = PLACEHOLDER_ACCESS_KEY
secret_access_key = PLACEHOLDER_SECRET_KEY
endpoint = PLACEHOLDER_ENDPOINT
acl = private
no_check_bucket = true
disable_checksum = true
RCLONE_EOF
    # Validate credentials before sed substitution (delimiter is |, so | in values would break it)
    if echo "$R2_ACCESS_KEY_ID" | grep -qE '[|]'; then
        echo "[entrypoint] ERROR: R2_ACCESS_KEY_ID contains pipe character, cannot substitute safely" >&2
        return 1
    fi
    if ! echo "$R2_ACCESS_KEY_ID" | grep -qE '^[a-f0-9]+$'; then
        echo "[entrypoint] WARNING: R2_ACCESS_KEY_ID contains unexpected characters (expected hex)" >&2
    fi
    if echo "$R2_SECRET_ACCESS_KEY" | grep -qE '[|]'; then
        echo "[entrypoint] ERROR: R2_SECRET_ACCESS_KEY contains pipe character, cannot substitute safely" >&2
        return 1
    fi
    if ! echo "$R2_SECRET_ACCESS_KEY" | grep -qE '^[a-f0-9]+$'; then
        echo "[entrypoint] WARNING: R2_SECRET_ACCESS_KEY contains unexpected characters (expected hex)" >&2
    fi
    if echo "$R2_ENDPOINT" | grep -qE '[|]'; then
        echo "[entrypoint] ERROR: R2_ENDPOINT contains pipe character, cannot substitute safely" >&2
        return 1
    fi

    # Substitutions go through a script on stdin, not through argv: `sed -i
    # "s|X|$SECRET|"` puts the R2 secret in the process command line, readable
    # from /proc/<pid>/cmdline by anything running in the container for as long
    # as sed lives.
    printf '%s\n' \
        "s|PLACEHOLDER_ACCESS_KEY|${R2_ACCESS_KEY_ID}|" \
        "s|PLACEHOLDER_SECRET_KEY|${R2_SECRET_ACCESS_KEY}|" \
        "s|PLACEHOLDER_ENDPOINT|${R2_ENDPOINT}|" \
        | sed -i -f - "$USER_HOME/.config/rclone/rclone.conf"

    # This function is called as `if create_rclone_config; then`, which disables
    # `set -e` for its whole body — so a failed substitution would fall through
    # to `return 0` and report success while leaving the literal PLACEHOLDER_*
    # tokens in the config, silently killing R2 sync for the entire session.
    # Assert the substitution actually took.
    # Sets SYNC_ERROR/SYNC_STATUS like every other failure return in this
    # function, so the sync log and the status surface say WHY R2 is off. A bare
    # `return 1` here would leave the session reporting sync in an unexplained
    # state, for the one failure mode whose whole point is that it is silent.
    if grep -q 'PLACEHOLDER_\(ACCESS_KEY\|SECRET_KEY\|ENDPOINT\)' "$USER_HOME/.config/rclone/rclone.conf"; then
        SYNC_ERROR="rclone credential substitution did not apply"
        SYNC_STATUS="skipped"
        echo "[entrypoint] ERROR: $SYNC_ERROR" >&2
        return 1
    fi

    # REQ-ENTERPRISE-018 / REQ-STOR-017 (Governed Mode): with R2 SSE-C disabled, objects
    # keep R2's default at-rest encryption, so their ETags are usable MD5 checksums again.
    # Re-enable checksum comparison so the delta initial sync (--checksum) catches even
    # same-size edits the preseed bake can't. SSE-C buckets keep disable_checksum=true
    # (SSE-C ETags are opaque). AD90.
    if [ "${R2_SSE_DISABLED:-}" = "true" ]; then
        sed -i "s|disable_checksum = true|disable_checksum = false|" "$USER_HOME/.config/rclone/rclone.conf"
    fi

    # Append SSE-C config for R2 encryption at rest (optional)
    # Uses sse_customer_key_base64 (not sse_customer_key) because ENCRYPTION_KEY is base64-encoded.
    # rclone auto-computes the MD5 when using the base64 variant.
    # REQ-ENTERPRISE-018 (Governed Mode): skip the SSE-C append when R2_SSE_DISABLED=true
    # even though ENCRYPTION_KEY is present — the key still serves vault + secret-at-rest
    # crypto, but the corporate bucket must be readable/scannable, so rclone must not send
    # SSE-C headers (they would 400 against the now-plaintext objects). AD89.
    if [ -n "${ENCRYPTION_KEY:-}" ] && [ "${R2_SSE_DISABLED:-}" != "true" ]; then
        cat >> "$USER_HOME/.config/rclone/rclone.conf" << SSEEOF
sse_customer_key_base64 = ${ENCRYPTION_KEY}
sse_customer_algorithm = AES256
SSEEOF
        echo "[entrypoint] R2 SSE-C encryption configured for rclone"
    elif [ "${R2_SSE_DISABLED:-}" = "true" ]; then
        echo "[entrypoint] Governed Mode: R2 SSE-C disabled, rclone using R2 default encryption + checksums"
    fi

    chmod 600 "$USER_HOME/.config/rclone/rclone.conf"
    echo "[entrypoint] rclone config created"
    return 0
}

# ============================================================================
# Sync functions - rclone bisync with newest-wins
# ============================================================================

# Initialize sync log
init_sync_log() {
    echo "=== Sync Log Started: $(date '+%Y-%m-%d %H:%M:%S') ===" > $CODEFLARE_RUNTIME_ROOT/sync/sync.log
}

# Rclone config path (set after create_rclone_config)
export RCLONE_CONFIG="$USER_HOME/.config/rclone/rclone.conf"

# Shared rclone filter rules (used by all sync functions)
# SYNC_MODE controls what syncs from workspace/:
#   "none"     = do not sync workspace at all
#   "full"     = entire workspace folder (for persistent storage across stop/resume)
#   "metadata" = only agent config files and .claude/ per repo (lightweight, restore later if needed)
SYNC_MODE="${SYNC_MODE:-none}"

# Common persistence policy shared by all sync modes
#
# WHAT WE SYNC (and why):
#   .claude.json              - Main Claude Code config: MCP servers, settings, permissions, hooks
#   .claude/.credentials.json - Claude OAuth tokens (login persists across sessions)
#   .claude/settings.json     - User rules, hooks, slash commands, agent config
#   .claude/plugins/          - Installed plugins & marketplace registry (except cache/)
#   .claude/plans/            - Plans from plan mode (may be useful across sessions)
#   .claude/projects/         - Conversation history & project-level context
#   .claude/todos/            - Todo lists (may be useful for --resume)
#   .codex/auth.json          - Codex OAuth/API credentials
#   .codex/config.toml        - Codex model config, project trust levels
#   .codex/skills/            - Installed Codex skills (skill-installer, skill-creator)
#   .config/opencode/         - OpenCode plugin config
#   .gitconfig                - Git credential helpers (routes auth through gh)
#   .local/share/opencode/opencode.db - Pre-initialized SQLite (migration state)
#   workspace/**/.git/        - Git history — needed so sessions can git pull without re-cloning
#
# WHAT WE EXCLUDE (and why):
#
# Vault sync is advanced-mode-only (REQ-MEM-006 AC1, REQ-AGENT-005 AC2). In
# advanced mode the vault tree bisyncs to R2; in default mode we positively
# exclude it so it stays local-only and never round-trips. This rule is spread
# into RCLONE_FILTERS_COMMON at the position that precedes the graphify-out
# exclude (rclone first-match ordering, see comment at that line).
if [ "${SESSION_MODE:-default}" = "advanced" ]; then
    # Vault syncs, but Vault/graphify-out/ is mostly derived. Persist ONLY the
    # cumulative graph (vault-graph.json - REQ-MEM-009 source of truth; the
    # global graph is rebuilt from it at boot under REQ-MEM-034), the vault-extract content-hash
    # manifest, and its durable first-initialization record (REQ-VAULT-026: both
    # MUST survive restart so a missing restore cannot be mistaken for a fresh
    # vault and rebaseline unextracted edits). The per-run graph.json, chunks, labels,
    # GRAPH_REPORT.md, cache/ and graphify's own manifest.json are regenerated
    # by the next extraction and have no R2 value. These allow-rules MUST precede
    # both the graphify-out exclusion and "+ Vault/**" (rclone first-match order).
    VAULT_FILTER=(
        --filter "+ /Vault/graphify-out/vault-graph.json"
        --filter "+ /Vault/graphify-out/vault-extract-manifest.json"
        --filter "+ /Vault/graphify-out/vault-extract-initialized"
        --filter "- Vault/graphify-out/**"
    )
    if { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; }; then
        VAULT_FILTER+=(--filter "- /Vault/Memory/Masters/**" --filter "- /Vault/Memory/Masters")
        case "${CODEFLARE_HERMES_PERSISTENCE:-}" in
            new|existing) VAULT_FILTER+=(
                --filter "- /Vault/Memory/USER.md" --filter "- /Vault/Memory/MEMORY.md"
                --filter "- /Vault/Memory/failures.md" --filter "- /Vault/Memory/Projects/workspace/MEMORY.md"
            ) ;;
        esac
    fi
else
    VAULT_FILTER=(--filter "- Vault/**")
fi

# Apply the Worker-provided policy even at bootstrap, before the signed
# managed-resource document has been restored. Do not govern or delete this root.
HERMES_SKILL_FILTER=()
case "${MANAGED_RESOURCE_POLICY:-mutable}" in
    mutable|immutable)
        HERMES_SKILL_FILTER+=(--filter '+ /.pi/agent/pi-hermes-memory/skills/*/SKILL.md') ;;
esac
HERMES_SKILL_FILTER+=(
    --filter '- /.pi/agent/pi-hermes-memory/skills'
    --filter '- /.pi/agent/pi-hermes-memory/skills/**'
)

RCLONE_FILTERS_COMMON=(
    # Disposable agent checkouts/downloads must precede the positive Temporary tray rule.
    # Use /tmp for future scratch work; preserve ordinary user tray files and recovery notes.
    --filter "- Temporary/.agent-work/**"
    --filter "- Temporary/codeflare-sdk-audit/**"
    --filter "- Temporary/codeflare-sdk-audit-lock-prep/**"
    --filter "- Temporary/codeflare-questionnaire-timeout/**"
    --filter "- Temporary/native-promise-proof-20261025/**"
    --filter "- Temporary/operator-native-release-20261025/**"
    --filter "- Temporary/dispatcher-v0.1.32-4034621/**"

    # Regenerable Python artifacts: precede positive home/agent/tray rules.
    # Directory-content patterns also cover flat object-store listings without
    # excluding similarly named regular files or arbitrary source directories.
    --filter "- .venv/**"
    --filter "- .venv-*/**"
    --filter "- __pycache__/**"
    --filter "- *.pyc"
    --filter "- *.pyo"

    # REQ-STOR-011: known cache directories stay excluded before any positive
    # rule, including nested recovery archives in flat S3 listings.
    --filter "- /.cache/**"
    --filter "- .cache/**"

    # Shell config — regenerated by entrypoint.sh on every container start
    --filter "- .bashrc"
    --filter "- .bash_profile"

    # Package manager caches — regenerated on npm/bun install
    --filter "- .npm/**"
    --filter "- .bun/**"

    # rclone config — contains R2 secrets, regenerated by create_rclone_config() on startup
    --filter "- .config/rclone/**"

    # Dependency trees, including renamed copies (e.g. installer-node_modules).
    --filter "- *node_modules/**"

    # Claude Code native installer artifacts (removed from build, but exclude leftover data)
    --filter "- .local/share/claude/**"      # native installer version binaries (228MB)

    # uv tool venvs — regenerable; baked into the image at /root/.local/share/uv,
    # so a user-side mirror under /home/user/.local/share/uv/ is duplicate cruft.
    # graphifyy alone is ~275MB (Python venv with numpy + httpx + mcp + uvicorn).
    --filter "- .local/share/uv/**"          # uv tool venvs (graphifyy: ~275MB)
    --filter "- .local/bin/uv"               # uv binary itself (regenerable)
    --filter "- .local/bin/uvx"              # uvx binary (regenerable)

    # Copilot — auto-update binary, session logs, and ephemeral state
    --filter "- .copilot/logs/**"            # session logs
    --filter "- .copilot/pkg/**"             # auto-update binary download (~35MB)
    --filter "- .copilot/session-state/**"   # per-session checkpoints
    --filter "- .copilot/*.db-wal"           # SQLite WAL (ephemeral, unsafe to restore separately)
    --filter "- .copilot/*.db-shm"           # SQLite shared memory (ephemeral)

    # Codex — session recordings and SQLite temp files
    --filter "- .codex/sessions/**"          # TUI session recordings
    --filter "- .codex/plugins/cache/**"     # curated/plugin catalog cache (regenerated by plugin sync)
    --filter "- .codex/cache/**"             # app/tool metadata cache (regenerated)
    --filter "- .codex/logs*.sqlite*"        # log databases and WAL/SHM companions (ephemeral)
    --filter "- .codex/*.sqlite-shm"         # SQLite shared memory (ephemeral, corrupt on restore)
    --filter "- .codex/*.sqlite-wal"         # SQLite WAL (ephemeral, corrupt on restore)
    # Codex's bundled system skills (imagegen, skill-installer)
    # ship inside the codex binary and are re-extracted on launch, gated by
    # .codex-system-skills.marker. Not codeflare-managed, not user content;
    # excluding mirrors the .agents/ rationale (locally regenerated).
    --filter "- .codex/skills/.system/**"

    # Claude Code — session-specific ephemeral data, regenerated per session
    --filter "- .claude/plugins/marketplaces/**"  # marketplace git clones (ephemeral, re-cloned from remote on demand)
    --filter "- .claude/cache/**"            # changelog cache
    --filter "- .claude/debug/**"            # debug logs
    --filter "- .claude/file-history/**"     # per-session file edit history, grows unbounded
    --filter "- .claude/session-env/**"      # session environment variables
    --filter "- .claude/shell-snapshots/**"  # session shell state snapshots
    --filter "- .claude/stats-cache.json"    # regenerated usage stats
    --filter "- .claude/mcp-*.json"            # MCP auth cache (transient, created/deleted in ms — causes bisync fatal error if listed then deleted before copy)
    --filter "- .claude.json.backup.*"         # automatic config backups

    # Claude Code — context-mode plugin FTS5 store. `content/` is the
    # indexed source-of-truth body (regenerable from scratch by re-indexing
    # whatever the next session reads), `sessions/` is per-session SQLite
    # DBs + WAL/SHM (ephemeral, corrupt on restore). 255MB+ on a working
    # session; pure cache, no codeflare-managed state.
    --filter "- .claude/context-mode/**"
    --filter "- .context-mode/**"           # v2 shared per-project SQLite cache

    # Claude Code — subagent transcripts (results captured in main transcript, never re-read)
    --filter "- .claude/projects/**/subagents/**"

    # Claude Code — tool result artifacts (ephemeral, never re-read, 26MB+ per long session)
    --filter "- .claude/projects/**/tool-results/**"
    --filter "- .claude/projects/**/workflows/**" # per-session workflow artifacts (regenerated)

    # Claude Code — ephemeral session state (regenerated per session)
    --filter "- .claude/usage-data/**"       # insights reports (regenerated on /insights)
    --filter "- .claude/backups/**"          # existing generated-backup exclusion
    --filter "- .claude/tasks/**"            # task state (ephemeral per session)
    --filter "- .claude/sessions/**"         # session metadata
    --filter "- .claude/daemon/**"           # daemon lock/log/status (ephemeral)
    --filter "- .claude/daemon.*"            # daemon state files at root
    --filter "- .claude/paste-cache/**"      # ephemeral paste buffer
    --filter "- .claude/jobs/**"             # ephemeral job state
    --filter "- .claude/*.bak.*"             # generated resource backup archives
    --filter "- .claude/settings.json.bak*"  # generated settings backups
    --filter "- .claude/skills.bak.*/**"      # stale generated skill backups
    --filter "- .claude/history.jsonl"       # existing command-history exclusion
    --filter "- .claude/daemon-auth-*"       # daemon cooldown/status runtime state
    --filter "- .claude/gh-pr-status-cache.json" # regenerated PR status cache

    # Codex — ephemeral session data and caches
    --filter "- .codex/log/**"               # TUI session logs
    --filter "- .codex/models_cache.json"    # regenerated model list
    --filter "- .codex/.personality_migration" # one-time migration marker
    --filter "- .codex/shell_snapshots/**"   # session shell snapshots
    --filter "- .codex/tmp/**"               # temp lock files
    --filter "- .codex/.tmp/**"              # plugin clones + sync temp files (17MB+, regenerated)
    --filter "- .codex/version.json"         # version check cache

    # Memory capture - counter files now live under /tmp/.memory-counter/
    # (ephemeral by Cloudflare Containers contract; see REQ-MEM-002 AC6).
    # /tmp is not synced in the first place, so no filter needed; the
    # ~/.memory/ tree is no longer written to by the capture hook.

    # Pi — local investigation artifacts are not persistent agent configuration.
    --filter "- /.pi/agent/work-evidence/**"

    # Pi — subagent task logs within sessions (equivalent to .claude/projects/**/subagents/**)
    # Main session JSONL transcripts ARE synced for --resume; task subdirs and disposable
    # rclone conflict copies are excluded so remote leftovers cannot be restored or nested.
    --filter "- .pi/agent/sessions/**.conflict*"
    --filter "- .pi/agent/sessions/**/tasks/**"

    # User Pi settings sync normally. Entrypoint reapplies Smart Compact after restore.
    # Keep retired projections, symlinks, and transient settings writes out of sync.
    --filter "- /.pi/agent/settings.json.rclonelink"
    --filter "- /.pi/agent/settings.sync.json"
    --filter "- /.pi/agent/settings.sync.json.rclonelink"
    --filter "- /.pi/agent/settings.json.lock"
    --filter "- /.pi/agent/settings.json.lock/"
    --filter "- /.pi/agent/settings.json.lock/**"
    --filter "- /.pi/agent/settings.json.??????"
    --filter "- /.pi/agent/.settings.json.*.tmp"
    --filter "- /.pi/agent/.pi-settings-sync-*.tmp"

    # Pi — retired Codeflare review extensions. Exclude exact managed paths so stale
    # R2 copies cannot be restored after the local startup migration removes them.
    --filter "- .pi/agent/extensions/review-job-helpers.ts"
    --filter "- .pi/agent/extensions/review-jobs.ts"
    --filter "- .pi/agent/extensions/review-lane-guards.ts"

    # Generated Pi backups, not resumable sessions. Keep unrelated recovery files.
    --filter "- /.pi/agent/sessions/**.jsonl.pre-trim-*.gz"
    --filter "- /.pi/agent/compact-backups/**"
    --filter "- /.pi/agent/memory-trial-backup/**"
    --filter "- /.pi/agent/settings.json.before-smart-compact-dedup-*.bak"
    # The two random suffixes identify retired snapshots, not a reserved namespace.
    --filter "- /.pi/recovery/{preseed-49b41e8-q83beate,trimmer-activation-xn3wb8bw}/**"
    --filter "- /.pi/recovery/mcp-preseed-{{[0-9]{8}T[0-9]{6}Z}}/**"

    # Obsolete local package distributions, now registered from the image npm tree.
    --filter "- /.pi/agent/packages/{pi-smart-compact-10.6.2,pi-codex-fast-0.1.13,pi-codex-fast-0.1.16}/**"

    # Retired JS Impeccable distribution (pre-native engine). Exact files only:
    # preserve the launcher, browser helpers and custom scripts under both skills.
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/.impeccable/hook.cache.json"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/{build-phase.mjs,comp-diff.mjs,comp-spec.mjs,concept-seed.mjs,context-signals.mjs,context.mjs,critique-storage.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/{detect-csp.mjs,detect.mjs,doctor.mjs,embed-prompt.mjs,font-match.mjs,generate-image.mjs,hook-admin.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/{hook-before-edit.mjs,hook-lib.mjs,hook.mjs,live-accept.mjs,live-commit-manual-edits.mjs,live-complete.mjs,live-copy-edit-agent.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/{live-discard-manual-edits.mjs,live-inject.mjs,live-insert.mjs,live-manual-edit-evidence.mjs,live-poll.mjs,live-resume.mjs,live-server.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/{live-status.mjs,live-target.mjs,live-wrap.mjs,live.mjs,palette.mjs,pin.mjs,serve-question.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/surface-brief.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/browser/injected/index.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/cli/main.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/{design-system.mjs,detect-antipatterns-browser.js,detect-antipatterns.mjs,findings.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/engines/browser/detect-url.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/engines/regex/detect-text.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/engines/static-html/{css-cascade.mjs,detect-html.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/engines/visual/screenshot-contrast.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/node/file-system.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/profile/profiler.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/registry/antipatterns.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/rules/checks.mjs"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/detector/shared/{color.mjs,constants.mjs,fonts.mjs,inline-ignores.mjs,page.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/lib/{artifact-schema.mjs,composition-catalog.mjs,concept-catalog.mjs,design-parser.mjs,font-fingerprint.mjs,font-index.mjs,hero-checks.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/lib/{image-metrics.mjs,impeccable-config.mjs,impeccable-paths.mjs,is-generated.mjs,live-path-globs.mjs,open-system-browser.mjs,png.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/lib/{provider.mjs,raster.mjs,roll-selection.mjs,staleness-deep.mjs,staleness-notice.mjs,staleness.mjs,surface-briefs.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/lib/{target-args.mjs,target-slug.mjs,template-extensions.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/{accept-css.mjs,accept-verify.mjs,browser-script-parts.mjs,completion.mjs,event-validation.mjs,generation-preflight.mjs,insert-ui.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/{instructions.mjs,manual-apply.mjs,manual-edit-routes.mjs,manual-edits-buffer.mjs,poll-lanes.mjs,project-ignores.mjs,roots.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/{session-store.mjs,source-lock.mjs,source-search.mjs,svelte-ast.mjs,svelte-component.mjs,sveltekit-adapter.mjs,tanstack-adapter.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/{ui-surfaces.mjs,vocabulary.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/frameworks/{astro.mjs,detect-utils.mjs,index.mjs,journal.mjs,nextjs.mjs,nuxt.mjs,script-src.mjs}"
    --filter "- /{.pi/agent,.claude}/skills/impeccable/scripts/live/frameworks/{static-html.mjs,sveltekit.mjs,tag-strategy.mjs,tanstack-start.mjs,vite-generic.mjs}"

    # Pi — context-mode FTS5 store (equivalent to .claude/context-mode/**)
    --filter "- .pi/context-mode/**"

    # Pi cross-harness skill root. Codeflare seeds skills to ~/.pi/agent/skills
    # (see generate-agent-seed.mjs AGENT_CONFIGS — no .agents entry exists), so
    # ~/.agents/ is never codeflare-managed state. Pi scans it as a second skill
    # root and reports every seeded skill as a "collision (skipped)" against the
    # .pi copy. Syncing it round-trips a duplicate tree through R2 that reappears
    # after every deploy; excluding it keeps the .pi copy the single source.
    --filter "- .agents/**"

    # Perl CPAN cache — created by Perl module installs during build, regenerated
    --filter "- .cpan/**"

    # Antigravity (agy) reads ~/.gemini; the seeded GEMINI.md, skills/, agents/
    # and the root auth/config files (oauth_creds.json, settings.json, etc.) DO
    # sync, so auth persists across sessions like every other agent. Exclude only
    # the agy CLI's runtime churn under antigravity-cli/ (~33MB of regenerable or
    # conflict-prone data), mirroring the .claude/.codex/.copilot exclusions above.
    --filter "- /.gemini/context-mode/**"
    --filter "- .gemini/tmp/**"
    --filter "- .gemini/antigravity-cli/bin/**"               # agy binary (23MB, re-installed by Dockerfile/updater)
    --filter "- .gemini/antigravity-cli/conversations/**"     # session conversation recordings (7MB+, like .codex/sessions)
    --filter "- .gemini/antigravity-cli/brain/**"             # CLI runtime state cache
    --filter "- .gemini/antigravity-cli/cache/**"             # regenerable cache
    --filter "- .gemini/antigravity-cli/log/**"               # timestamped CLI logs (churn/conflicts)
    --filter "- .gemini/antigravity-cli/cli.log"              # symlink to current log file
    --filter "- .gemini/antigravity-cli/updater/**"           # auto-update download/check cache
    --filter "- .gemini/antigravity-cli/last_check.timestamp" # update-check marker

    # OpenCode — session logs and SQLite temp files (WAL/SHM cause sync conflicts)
    --filter "- .local/share/opencode/log/**"
    --filter "- .local/share/opencode/opencode.db-shm"
    --filter "- .local/share/opencode/opencode.db-wal"

    # Impeccable notification-check caches; actual tool configuration remains durable.
    --filter "- /.impeccable/update-check.json"
    --filter "- /.impeccable/staleness-check.json"

    # Stock telemetry counter; preserve adjacent Chrome DevTools user data.
    --filter "- /.local/share/chrome-devtools-mcp/telemetry_state.json"

    # MCP/server runtime state and desktop trash are ephemeral.
    --filter "- .local/state/**"
    --filter "- .local/share/code-server/coder-logs/**"
    --filter "- .local/share/Trash/**"

    # Wrangler - deploy logs and per-user state, regenerated. Covers the
    # root-level $HOME/.wrangler/ which is distinct from the XDG-located
    # $HOME/.config/.wrangler/ (also outside the admitted OpenCode namespace).
    --filter "- .wrangler/**"

    # Hermes stores have a separate, exact, session-owned transfer. In particular,
    # ordinary restore/bisync must neither download nor delete legacy checkpoints.
    --filter "- /Vault/Memory/Sessions/**"
    --filter "- /Vault/Memory/Sessions"
    --filter "- /.pi/agent/hermes-project-memory/**"
    --filter "- /.pi/agent/hermes-project-memory"
    # Startup regenerates this exact binding for the current session.
    --filter "- /.pi/agent/hermes-memory-config.json"
    --filter "- /.pi/agent/pi-hermes-memory/.consolidation-locks/**"
    --filter "- /Vault/.pi-hermes-locks.sqlite*"
    --filter "- /Vault/Memory/**/.pi-hermes-locks.sqlite*"
    --filter "- /Vault/Memory/**/.*.md.recovery-*"
    --filter "- /Vault/Memory/**/.*.md.retired-*"
    --filter "- /Vault/Memory/**/.tmp-*/write.tmp"

    "${VAULT_FILTER[@]}"

    # Legacy global graph state must not be restored.
    --filter "- .graphify/**"

    # graphify (REQ-AGENT-023) - knowledge-graph outputs live in the repo,
    # not in R2. Repo owners commit graphify-out/ to git; the working tree
    # gets them on clone. Repos without push permission keep graphify-out/
    # local and ephemeral. R2 bisync does not touch graphify-out/ either way.
    --filter "- **/graphify-out/**"
    # Browser IDE continuity: bounded, credential-free UI and extension-intent
    # manifests. Everything else under ~/.codeflare remains excluded.
    --filter "+ /.codeflare/"
    --filter "+ /.codeflare/ide-ui-state.json"
    --filter "+ /.codeflare/ide-extensions.json"
    --filter "+ /.codeflare/managed-extensions.json"
    # Classic persists the current session's native binding and Chat membership;
    # the agent-owned transcript follows its existing narrow sync policy.
    --filter "+ /.codeflare/classic/"
    --filter "+ /.codeflare/classic/sessions/"
    --filter "+ /.codeflare/classic/sessions/cf-${SESSION_ID:-unknown}/"
    --filter "+ /.codeflare/classic/sessions/cf-${SESSION_ID:-unknown}/agent-session-id"
    --filter "+ /.codeflare/classic/sessions/cf-${SESSION_ID:-unknown}/pi-chat-history.json"
    --filter "- .codeflare/classic/**"
    # Herdr's structural snapshot restores workspaces, tabs, panes, layout,
    # cwd, focus, and native agent session references. Pane history and every
    # runtime artifact remain excluded because terminal output may hold secrets.
    --filter "+ /.codeflare/herdr/"
    --filter "+ /.codeflare/herdr/sessions/"
    --filter "+ /.codeflare/herdr/sessions/cf-${SESSION_ID:-unknown}/"
    --filter "+ /.codeflare/herdr/sessions/cf-${SESSION_ID:-unknown}/session.json"
    --filter "+ /.codeflare/herdr/sessions/cf-${SESSION_ID:-unknown}/agent-session-id"
    --filter "- .codeflare/herdr/**"
    --filter "+ /.codeflare/managed-paths.json"
    --filter "+ /.codeflare/review-state/"
    --filter "+ /.codeflare/review-state/v1/"
    --filter "+ /.codeflare/review-state/v1/**"
    --filter "- .codeflare/**"

    # Image-only handoff extension discovery link is not user Pi state.
    --filter "- /.pi/agent/extensions/codeflare-web-handoff.ts"
    --filter "- /.pi/agent/extensions/codeflare-web-handoff.ts.rclonelink"
    --filter "- /.pi/agent/extensions/codeflare-enterprise-startup.ts"
    --filter "- /.pi/agent/extensions/codeflare-enterprise-startup.ts.rclonelink"

    "${HERMES_SKILL_FILTER[@]}"

    # Root-anchored durable namespaces. New SDK files and user package source
    # are intentionally admitted; known transients above still take precedence.
    --filter "+ /.claude/**"
    --filter "+ /.codex/**"
    --filter "+ /.copilot/**"
    --filter "+ /.gemini/**"
    --filter "+ /.pi/**"
    --filter "+ /.impeccable/**"
    --filter "+ /.config/opencode/**"
    --filter "+ /.config/rpiv-advisor/advisor.json"
    --filter "- .config/**"                 # all other XDG config stays local
    --filter "+ /.vscode-oss-shared/**"
    --filter "+ /.local/share/**"
    --filter "+ /.local/bin/**"
    --filter "+ /.claude.json"
    --filter "+ /.claude.json.*"
    --filter "+ /.claude_unleashed_consent"
    --filter "+ /.gitconfig"
    --filter "+ /.bash_history"
    --filter "+ /.profile"
    --filter "+ /.zshrc"
    --filter "+ /Getting Started.md"
    --filter "+ /Documentation/**"
    --filter "+ /Examples/**"
    # Ordinary Vault files (advanced only) and user trays follow transient guards.
    --filter "+ /Vault/**"
    --filter "+ /Uploads/**"
    --filter "+ /Temporary/**"
    --filter "+ /Operators/**"
)

if [ "$SYNC_MODE" = "metadata" ]; then
    RCLONE_FILTERS=(
        "${RCLONE_FILTERS_COMMON[@]}"
        --filter "+ /workspace/**/"
        --filter "+ /workspace/CLAUDE.md"
        --filter "+ /workspace/**/CLAUDE.md"
        --filter "+ /workspace/.claude/**"
        --filter "+ /workspace/**/.claude/**"
        --filter "- /workspace/**"
    )
elif [ "$SYNC_MODE" = "none" ]; then
    RCLONE_FILTERS=(
        "${RCLONE_FILTERS_COMMON[@]}"
        --filter "- /workspace/"
        --filter "- /workspace/**"
    )
else
    RCLONE_FILTERS=(
        "${RCLONE_FILTERS_COMMON[@]}"
        --filter "+ /workspace/**"
    )
fi

# Exclude is the compatible default; Include requires explicit durable admission.
# Both modes retain the same cache, workspace and verified managed-policy vetoes.
case "${SYNC_POLICY_MODE:-exclude}" in
    include) RCLONE_FILTERS+=(--filter "- **") ;;
    exclude) RCLONE_FILTERS+=(--filter "+ **") ;;
    *) echo "[entrypoint] ERROR: invalid sync policy mode" >&2; exit 1 ;;
esac

# ============================================================================
# Recovery filter for vanishing files
# ============================================================================
RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery-filters.txt"

# Initialize empty recovery filter file (populated on bisync failure)
init_recovery_filters() {
    : > "$RECOVERY_FILTER_FILE"
    echo "[entrypoint] Recovery filter initialized: $RECOVERY_FILTER_FILE"
}

# Parse rclone output for vanishing file errors and add to recovery filter.
# Returns 0 if recoverable files found (caller should retry), 1 if not.
recover_vanished_files() {
    local output="$1"
    local recovered=0

    while IFS= read -r line; do
        [ -z "$line" ] && continue
        local file_path
        file_path=$(echo "$line" | grep -oP '(?<=lstat /home/user/)\S+(?=: no such file)' || true)
        [ -z "$file_path" ] && continue

        # Workspace files are user code — don't exclude, but still flag as recoverable (triggers retry)
        if [[ "$file_path" == workspace/* ]]; then
            echo "[sync-recovery] Workspace file vanished: $file_path (will retry without excluding)" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            recovered=1
            continue
        fi

        # Check if already excluded. The `--` terminator is required: the
        # search pattern begins with "- ", which grep would otherwise parse as
        # an option (exit 2, never matching) and append a duplicate every pass.
        if grep -qxF -- "- $file_path" "$RECOVERY_FILTER_FILE" 2>/dev/null; then
            continue
        fi

        echo "- $file_path" >> "$RECOVERY_FILTER_FILE"
        echo "[sync-recovery] Excluded vanished file: $file_path" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        recovered=1
    done <<< "$(echo "$output" | grep 'failed to open source object.*no such file')"

    return $((1 - recovered))  # 0 = recoverable, 1 = nothing to recover
}

init_recovery_filters

MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed-resources.filter"
: > "$MANAGED_RESOURCE_FILTER_FILE"

prepare_managed_resource_filter() {
    local policy="${MANAGED_RESOURCE_POLICY:-mutable}"
    local policy_file="$USER_HOME/.codeflare/managed-paths.json"
    if [ "$policy" = "mutable" ]; then
        rm -f "$policy_file"
        : > "$MANAGED_RESOURCE_FILTER_FILE"
        return 0
    fi
    if [ "$policy" != "immutable" ] && [ "$policy" != "exclusive" ]; then
        echo "[entrypoint] ERROR: invalid managed resource policy" >&2
        return 1
    fi
    if [ ! -f "$policy_file" ]; then
        echo "[entrypoint] ERROR: protected managed resource policy was not restored" >&2
        return 1
    fi
    local policy_size
    policy_size="$(stat -c %s "$policy_file")" || return 1
    if [ "$policy_size" -gt $((8 * 1024 * 1024)) ]; then
        echo "[entrypoint] ERROR: managed resource policy exceeds 8 MiB" >&2
        return 1
    fi
    node - "$policy_file" "$policy" "${REMOTE_CURATION_RELEASE_DIGEST:-}" "${MANAGED_RESOURCE_PATHS_DIGEST:-}" "$MANAGED_RESOURCE_FILTER_FILE" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const [file, expectedPolicy, releaseDigest, pathsDigest, filterFile] = process.argv.slice(2);
const bytes = fs.readFileSync(file);
if (bytes.length > 8 * 1024 * 1024) throw new Error('managed policy exceeds 8 MiB');
if (!/^[0-9a-f]{64}$/.test(releaseDigest) || !/^[0-9a-f]{64}$/.test(pathsDigest)) throw new Error('managed policy identity is invalid');
if (crypto.createHash('sha256').update(bytes).digest('hex') !== pathsDigest) throw new Error('managed policy digest mismatch');
const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
if (!value || value.schemaVersion !== 1 || value.releaseDigest !== releaseDigest || value.resourcePolicy !== expectedPolicy
  || !Array.isArray(value.paths) || !Array.isArray(value.resourceRoots)
  || Object.keys(value).sort().join(',') !== 'paths,releaseDigest,resourcePolicy,resourceRoots,schemaVersion') throw new Error('managed policy schema mismatch');
const canonical = Buffer.from(`${JSON.stringify(value)}\n`);
if (!canonical.equals(bytes)) throw new Error('managed policy is not canonical');
const sortedUnique = values => values.every((entry, index) => typeof entry === 'string' && entry.length > 0 && (index === 0 || values[index - 1] < entry));
if (!sortedUnique(value.paths) || !sortedUnique(value.resourceRoots)) throw new Error('managed policy paths are not sorted and unique');
if (expectedPolicy === 'immutable' && value.resourceRoots.length !== 0) throw new Error('immutable policy has resource roots');
// Match the bounded canonical path contract in src/lib/managed-r2-policy.ts.
if (value.paths.length > 10002 || value.resourceRoots.length > 10000) throw new Error('managed policy count exceeds limit');
const assertCanonicalPath = (path, root) => {
  if (Buffer.byteLength(path, 'utf8') > 512) throw new Error('managed policy path exceeds byte limit');
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('//') || /[\0-\x1f\x7f]/.test(path)) throw new Error('managed policy path is invalid');
  const normalized = root ? path.slice(0, -1) : path;
  if (root !== path.endsWith('/') || normalized.split('/').some(segment => !segment || segment === '.' || segment === '..')) throw new Error('managed policy path is not canonical');
};
value.paths.forEach(path => assertCanonicalPath(path, false));
value.resourceRoots.forEach(path => assertCanonicalPath(path, true));
const escapeFilter = path => path.replace(/[\\*?\[\]{}]/g, character => `\\${character}`);
const rules = value.paths.map(path => `- /${escapeFilter(path)}`);
if (expectedPolicy === 'exclusive') {
  for (const root of value.resourceRoots) {
    if (!root.endsWith('/')) throw new Error('managed resource root is invalid');
    rules.push(`- /${escapeFilter(root.slice(0, -1))}`);
    rules.push(`- /${escapeFilter(root)}**`);
  }
}
const temporary = `${filterFile}.${process.pid}.tmp`;
try {
  fs.writeFileSync(temporary, `${rules.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, filterFile);
} finally {
  fs.rmSync(temporary, { force: true });
}
NODE
}

restore_quarantine() {
    node /opt/codeflare/scripts/r2-restore-quarantine.mjs "$1" "$CODEFLARE_RUNTIME_ROOT/sync" \
        "$USER_HOME" "$R2_BUCKET_NAME" "$RCLONE_CONFIG" "${2:-}"
}

# Compose one flag family: rclone groups --filter ahead of --filter-from,
# regardless of argv order. Never mix the two for a protected transfer.
compose_rclone_filters() {
    local phase="${1:-normal}" rule_index rule
    local effective="$CODEFLARE_RUNTIME_ROOT/sync/effective-${phase}.filter"
    if [ "$phase" != "bootstrap" ]; then
        prepare_managed_resource_filter || return 1
    fi
    local temporary
    temporary=$(mktemp "${effective}.XXXXXX") || return 1
    if (
        if [ "$phase" != "bootstrap" ]; then
            cat "$MANAGED_RESOURCE_FILTER_FILE" || exit 1
            cat "$RECOVERY_FILTER_FILE" || exit 1
        fi
        if [ "$phase" = bootstrap ]; then
            if [ -f "$CODEFLARE_RUNTIME_ROOT/sync/restore-candidate.json" ]; then
                restore_quarantine candidate-filters || exit 1
            fi
        elif [ -f "$CODEFLARE_RUNTIME_ROOT/sync/restore-quarantine.json" ]; then
            restore_quarantine filters || exit 1
        fi
        # Agent vetoes precede every durable allow (including learned Pi skills)
        # and the Exclude-mode catch-all. Never delete excluded destinations.
        for rule in "${INACTIVE_AGENT_FILTERS[@]}"; do
            printf '%s\n' "$rule" || exit 1
        done
        for ((rule_index=1; rule_index<${#RCLONE_FILTERS[@]}; rule_index+=2)); do
            printf '%s\n' "${RCLONE_FILTERS[rule_index]}" || exit 1
        done
    ) > "$temporary" && mv -f "$temporary" "$effective"; then
        :
    else
        rm -f "$temporary"
        return 1
    fi
    RCLONE_EFFECTIVE_FILTERS=(--filter-from "$effective")
}

transfer_pi_hermes_memory() {
    (
        local direction="$1" layout="$2" deadline="$3"
        local prefix="Vault/Memory/Sessions/${SESSION_ID:-}"
        local source="$USER_HOME/" target="r2:$R2_BUCKET_NAME/"
        local -a files
        [[ "${SESSION_ID:-}" =~ ^[a-z0-9]{8,24}$ ]] || return 1
        if [ "$direction" = restore ]; then
            source="$target" target="$USER_HOME/"
        fi
        case "$layout" in
            direct)
                export CODEFLARE_RCLONE_HERMES_EMPTY_READ=1
                files=("$prefix/global/USER.md" "$prefix/global/MEMORY.md" "$prefix/global/failures.md"
                       "$prefix/Projects/workspace/MEMORY.md" "$prefix/session-id") ;;
            v197) files=("$prefix/checkpoint.json") ;;
            *) return 1 ;;
        esac
        local filter expected listed baseline= required
        if [ "$layout" = direct ] && { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; }; then
            baseline="$prefix/baseline.json"
        fi
        filter=$(mktemp "$CODEFLARE_RUNTIME_ROOT/sync/hermes-filter.XXXXXX") || return 1
        trap 'rm -f "$filter"' EXIT
        {
            cat "$MANAGED_RESOURCE_FILTER_FILE" "$RECOVERY_FILTER_FILE" &&
            printf '+ /%s\n' "${files[@]}" &&
            { [ -z "$baseline" ] || printf '+ /%s\n' "$baseline"; } && printf '%s\n' '- **'
        } > "$filter" || return 1
        local -a args=(--config "$RCLONE_CONFIG" --filter-from "$filter" --contimeout 5s --timeout 15s --checkers 4)
        required=$(printf '%s\n' "${files[@]}" | LC_ALL=C sort)
        expected="$required"
        [ "$deadline" -gt "$SECONDS" ] || return 1
        if [ -n "$baseline" ]; then
            # Baselines are optional for old stores. Only a successful exact inventory can establish absence.
            listed=$(timeout "$((deadline - SECONDS))" rclone lsf "$source" --recursive --files-only "${args[@]}") || return 1
            if printf '%s\n' "$listed" | grep -Fxq -- "$baseline"; then
                expected=$(printf '%s\n%s\n' "$required" "$baseline" | LC_ALL=C sort)
            elif [ "$direction" = upload ] && [ -e "$USER_HOME/$baseline" ]; then
                return 1  # A filter veto must not hide an authoritative local baseline.
            elif [ "$direction" = restore ]; then
                if [ "${CODEFLARE_HERMES_PRE_BASELINE_STORE:-}" = 1 ]; then
                    # Check existence independently; the scoped transfer still honors every veto.
                    local remote_baseline
                    [ "$deadline" -gt "$SECONDS" ] || return 1
                    remote_baseline=$(timeout "$((deadline - SECONDS))" rclone lsf "$source" --recursive --files-only \
                        --include "/$baseline" --config "$RCLONE_CONFIG" --contimeout 5s --timeout 15s) || return 1
                    [ -z "$remote_baseline" ] || return 1
                fi
                if [ -e "$USER_HOME/$baseline" ] || [ -L "$USER_HOME/$baseline" ]; then
                    configure_pi_hermes_memory "$USER_HOME" check-legacy-baseline || return 1
                fi
            fi
            [ "$(printf '%s\n' "$listed" | LC_ALL=C sort)" = "$expected" ] || return 1
            [ "$deadline" -gt "$SECONDS" ] || return 1
        fi
        if [ "$layout:$direction" = direct:upload ]; then
            # SSE-C metadata cannot establish byte equality. Download-compare
            # the exact files, so a byte-identical object keeps its R2 timestamp.
            local compared changed check_result=0
            compared=$(timeout "$((deadline - SECONDS))" rclone check "$source" "$target" "${args[@]}" \
                --download --one-way --combined - 2>> "$CODEFLARE_RUNTIME_ROOT/sync/sync.log") || check_result=$?
            [ "$check_result" -le 2 ] || return 1
            [ "$(printf '%s\n' "$compared" | sed -n 's/^[+=*] //p' | LC_ALL=C sort)" = "$expected" ] || return 1
            changed=$(printf '%s\n' "$compared" | sed -n 's/^[+*] //p')
            [ -n "$changed" ] || return "$check_result"
            expected=$(printf '%s\n' "$changed" | LC_ALL=C sort)
            local written_at
            written_at=$(date +%s%3N) || return 1
            [[ "$written_at" =~ ^[0-9]{13}$ ]] || return 1
            args+=(--metadata --metadata-set "codeflare-hermes-written-at=$written_at")
            {
                cat "$MANAGED_RESOURCE_FILTER_FILE" "$RECOVERY_FILTER_FILE" &&
                printf '%s\n' "$changed" | sed 's|^|+ /|' && printf '%s\n' '- **'
            } > "$filter" || return 1
        elif [ -z "$baseline" ]; then
            # Consolidation restores already validated this exact inventory above.
            listed=$(timeout "$((deadline - SECONDS))" rclone lsf "$source" --recursive --files-only "${args[@]}") || return 1
            if [ "$layout" = v197 ] && [ -z "$listed" ]; then
                # An unedited v197 store has no checkpoint. Do not mistake a
                # vetoed existing checkpoint for a successful upload.
                [ "$direction" = restore ] || [ ! -e "$USER_HOME/${files[0]}" ]
                return $?
            fi
            [ "$(printf '%s\n' "$listed" | LC_ALL=C sort)" = "$expected" ] || return 1
        fi
        [ "$deadline" -gt "$SECONDS" ] || return 1
        args+=(--no-traverse --transfers 4)
        if [ "$layout" = v197 ]; then
            timeout "$((deadline - SECONDS))" rclone copy "$source" "$target" "${args[@]}"
            return $?
        fi
        if [ "$direction" = upload ] && [ -n "${CODEFLARE_HERMES_UPLOAD_ENDPOINT:-}" ]; then
            args+=(--s3-endpoint "$CODEFLARE_HERMES_UPLOAD_ENDPOINT" --s3-force-path-style)
        fi
        # The source may change after inventory (e.g. a foreground atomic
        # rewrite). A successful copy that skipped a missing file is incomplete.
        local copied
        copied=$(timeout "$((deadline - SECONDS))" rclone copy "$source" "$target" "${args[@]}" \
            --ignore-times --retries 1 --combined -) || return 1
        [ "$(printf '%s\n' "$copied" | sed -n 's/^[+=*] //p' | LC_ALL=C sort)" = "$expected" ] || return 1
        if [ "$direction" = restore ] && [ -n "$baseline" ] && grep -Fxq -- "$baseline" <<< "$expected"; then
            rm -f -- "$USER_HOME/$prefix/.legacy-baseline-pending" || return 1
        fi
    )
}

restore_pi_hermes_masters() {
    (
        local deadline="$1" require_all="${2:-false}" key listed target dir remaining remote="r2:$R2_BUCKET_NAME/Vault/Memory/"
        local -a args=(--config "$RCLONE_CONFIG" --contimeout 5s --timeout 15s --retries 1)
        local -a keys=(USER.md MEMORY.md failures.md Projects/workspace/MEMORY.md) includes=() transfers=()
        local pid failed=0
        local -A present=()
        for dir in Vault Vault/Memory Vault/Memory/Projects Vault/Memory/Projects/workspace; do
            [ ! -L "$USER_HOME/$dir" ] && mkdir -p -- "$USER_HOME/$dir" || return 1
        done
        for key in "${keys[@]}"; do
            target="$USER_HOME/Vault/Memory/$key"
            [ ! -L "$target" ] && { [ ! -e "$target" ] || [ -f "$target" ]; } || return 1
            includes+=(--include "/$key")
        done
        remaining=$((deadline - SECONDS))
        [ "$remaining" -gt 0 ] || return 1
        listed=$(timeout "$remaining" rclone lsf "$remote" --recursive --files-only "${includes[@]}" "${args[@]}") || return 1
        if [ -n "$listed" ]; then
            while IFS= read -r key; do
                case "$key" in USER.md|MEMORY.md|failures.md|Projects/workspace/MEMORY.md) ;; *) return 1 ;; esac
                [ -z "${present[$key]:-}" ] || return 1
                present[$key]=1
            done <<< "$listed"
        fi
        [ "$require_all" = false ] || [ "${#present[@]}" -eq "${#keys[@]}" ] || return 1
        for key in "${keys[@]}"; do
            target="$USER_HOME/Vault/Memory/$key"
            if [ -z "${present[$key]:-}" ]; then
                rm -f -- "$target" || return 1
            fi
        done
        for key in "${keys[@]}"; do
            [ -n "${present[$key]:-}" ] || continue
            target="$USER_HOME/Vault/Memory/$key"
            (
                remaining=$((deadline - SECONDS))
                [ "$remaining" -gt 0 ] || exit 1
                CODEFLARE_RCLONE_HERMES_EMPTY_READ=1 timeout "$remaining" rclone copyto \
                    "$remote$key" "$target" --ignore-times "${args[@]}" && [ -f "$target" ]
            ) &
            transfers+=("$!")
        done
        # No writer may open while a transfer can still change a seed file.
        for pid in "${transfers[@]}"; do
            wait "$pid" || failed=1
        done
        return "$failed"
    )
}

prepare_pi_hermes_persistence() {
    local layout
    layout=$(configure_pi_hermes_memory "$USER_HOME" layout) || return 1
    case "${CODEFLARE_HERMES_PERSISTENCE:-}:$layout" in
        new:direct)
            if { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; }; then
                restore_pi_hermes_masters "$HERMES_RESTORE_DEADLINE" || return 1
            fi ;;
        legacy:v196) ;;
        existing:direct|legacy:v197)
            configure_pi_hermes_memory "$USER_HOME" validate || return 1
            transfer_pi_hermes_memory restore "$layout" "$HERMES_RESTORE_DEADLINE" || return 1
            if [ "$layout" = direct ] && { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; } && [ -n "${CODEFLARE_HERMES_MERGED_SNAPSHOT:-}" ]; then
                local reseed
                reseed=$(configure_pi_hermes_memory "$USER_HOME" receipt) || return 1
                if [ "$reseed" = matched ]; then
                    restore_pi_hermes_masters "$HERMES_RESTORE_DEADLINE" true || return 1
                fi
            fi ;;
        *) return 1 ;;
    esac
    configure_pi_hermes_memory
}

persist_pi_hermes_memory() {
    [ "${SESSION_MODE:-default}" = advanced ] || return 0
    [ "${CODEFLARE_HERMES_PERSISTENCE:-}" != deferred ] || return 0
    local layout
    local ready="$CODEFLARE_RUNTIME_ROOT/sync/hermes-ready"
    # The generation never opened a Hermes store. Ordinary sync may succeed;
    # the Host still reports the separate Hermes final-sync receipt as disabled.
    if [ ! -e "$ready" ] && [ ! -L "$ready" ] && [ -n "${CODEFLARE_HERMES_GENERATION:-}" ] &&
        cmp -s <(printf '%s:%s\n' "$SESSION_ID" "$CODEFLARE_HERMES_GENERATION") \
            "$CODEFLARE_RUNTIME_ROOT/sync/hermes-disabled-at-startup"; then
        return 0
    fi
    [ -f "$ready" ] && read -r layout < "$ready" || return 1
    case "${CODEFLARE_HERMES_PERSISTENCE:-}:$layout" in
        "new:direct:$SESSION_ID"|"existing:direct:$SESSION_ID")
            configure_pi_hermes_memory "$USER_HOME" check-direct || return 1
            transfer_pi_hermes_memory upload direct "$((SECONDS + 30))" || return 1
            if { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; } &&
                [ -f "$USER_HOME/Vault/Memory/Sessions/$SESSION_ID/baseline.json" ]; then
                rm -f -- "$USER_HOME/Vault/Memory/Sessions/$SESSION_ID/.legacy-baseline-pending" || return 1
            fi
            local verified="$CODEFLARE_RUNTIME_ROOT/sync/hermes-restore-verified"
            if [ -f "$verified" ]; then
                mv -f -- "$verified" "$CODEFLARE_RUNTIME_ROOT/sync/hermes-restore-synced" || return 1
            fi ;;
        "legacy:v197:$SESSION_ID")
            configure_pi_hermes_memory "$USER_HOME" checkpoint || return 1
            transfer_pi_hermes_memory upload v197 "$((SECONDS + 30))" ;;
        "legacy:v196:$SESSION_ID") return 0 ;;  # Masters follow ordinary sync.
        *) return 1 ;;
    esac
}

# Step 1: One-way sync FROM R2 TO local (restore user data)
# This ensures existing credentials, plugins, etc. are restored BEFORE anything else runs
# Workspace sync controlled by SYNC_MODE (none, full, or metadata-only)
# IMPORTANT: Uses timeout to prevent infinite hangs on network issues
source /opt/codeflare/scripts/rclone-conflict-cleanup.sh

initial_sync_from_r2() {
    local restore_dir="$CODEFLARE_RUNTIME_ROOT/sync"
    rm -f "$restore_dir/restore-candidate.json" "$restore_dir/restore-skipped.jsonl" "$restore_dir/restore-skipped.jsonl.replay" || return 1
    compose_rclone_filters bootstrap || return 1
    local SYNC_TIMEOUT=120  # 2 minutes max for initial sync
    # REQ-STOR-268 AC1: use the deployed allocation, not host CPU visibility.
    local restore_transfers=32
    case "${RESSOURCE_TIER:-}" in
        default|saas) restore_transfers=48 ;;
        high) restore_transfers=96 ;;
    esac
    # REQ-STOR-017 / AD90: use checksums when R2 exposes usable hashes. Under SSE-C,
    # use rclone's default size + modification-time comparison: unlike --size-only,
    # it materializes same-size managed-release changes without forcing full copies.
    local COMPARE_FLAGS=()
    local COMPARE_LABEL="size+modtime"
    if [ "${R2_SSE_DISABLED:-}" = "true" ]; then
        COMPARE_FLAGS=("--checksum")
        COMPARE_LABEL="checksum"
    fi
    echo "[entrypoint] Step 1: One-way sync R2 → local (max ${SYNC_TIMEOUT}s, compare ${COMPARE_LABEL})..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log

    local SYNC_DEADLINE=$((SECONDS + SYNC_TIMEOUT))
    local report="$restore_dir/restore-skipped.jsonl" policy_file="" pass
    for pass in first replay; do
        local remaining=$((SYNC_DEADLINE - SECONDS))
        if [ "$remaining" -le 0 ]; then SYNC_RESULT=124; break; fi
        local report_path="$report"
        if [ "$pass" = replay ]; then report_path="$report.replay"; fi
        if CODEFLARE_RCLONE_RESTORE_REPORT="$report_path" timeout "$remaining" rclone sync "r2:$R2_BUCKET_NAME/" "$USER_HOME/" \
            --config "$RCLONE_CONFIG" \
            "${RCLONE_EFFECTIVE_FILTERS[@]}" \
            --fast-list \
            "${COMPARE_FLAGS[@]}" \
            --min-size 1B \
            --multi-thread-streams 0 \
            --retries 1 --low-level-retries 1 \
            --transfers "$restore_transfers" --checkers 32 \
            --contimeout 10s --timeout 30s \
            --stats 30s --stats-one-line 2>&1 | tee -a "$CODEFLARE_RUNTIME_ROOT/sync/sync.log"; then
            SYNC_RESULT=0
            break
        else
            SYNC_RESULT=$?
        fi
        [ "$pass" = first ] && [ -s "$report" ] && [ "$SYNC_RESULT" -ne 124 ] || break
        # Never accept a partial restore without separately verifying every
        # non-quarantined path and the existing managed policy.
        if [ "${MANAGED_RESOURCE_POLICY:-mutable}" != mutable ]; then
            prepare_managed_resource_filter || break
            policy_file="$USER_HOME/.codeflare/managed-paths.json"
        fi
        restore_quarantine admit "$policy_file" >> "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" || break
        compose_rclone_filters bootstrap || break
    done
    if cleanup_rclone_conflicts "$USER_HOME/" "r2:$R2_BUCKET_NAME/" "$SYNC_RESULT" "$((SYNC_DEADLINE - SECONDS))" >> "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" 2>&1; then
        SYNC_RESULT=0
    else
        SYNC_RESULT=$?
    fi
    if [ -f "$CODEFLARE_RUNTIME_ROOT/sync/restore-candidate.json" ]; then
        if [ "$SYNC_RESULT" -eq 0 ]; then
            restore_quarantine activate || return 1
        else
            # A failed replay does not establish a baseline, even on timeout.
            rm -f "$CODEFLARE_RUNTIME_ROOT/sync/restore-candidate.json"
            return 1
        fi
    elif [ "$SYNC_RESULT" -eq 0 ]; then
        rm -f "$restore_dir/restore-quarantine.json" || return 1
    fi
    if [ $SYNC_RESULT -eq 0 ]; then
        echo "[entrypoint] Step 1 complete: R2 restore settled"
        return 0
    elif [ $SYNC_RESULT -eq 124 ]; then
        SYNC_ERROR="rclone sync timed out after ${SYNC_TIMEOUT}s"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 124
    else
        SYNC_ERROR="rclone sync R2→local failed with code $SYNC_RESULT"
        echo "[entrypoint] WARNING: $SYNC_ERROR"
        return 1
    fi
}

# Entries in ~/.claude/hooks/ are registered by bare path and spawned through their
# shebang, so they must stay executable. R2 stores object content, not POSIX modes,
# so any sync that rewrites one drops the exec bit and every later invocation fails
# with "Permission denied" until something restores it. Repairing only at boot left
# the bit stripped for up to a whole daemon cycle, so this also runs after each
# successful bisync. Idempotent; non-fatal when the directory is absent.
repair_hook_exec_bits() {
    find -P "$USER_CLAUDE_DIR/hooks" \
        \( -name '*.mjs' -o -name '*.sh' \) -type f -exec chmod 0755 {} + 2>/dev/null || true
    # R2 also drops the executable bit on the extensionless native skill launcher.
    find "$USER_CLAUDE_DIR/skills/impeccable/scripts/impeccable" \
        "${USER_CLAUDE_DIR%/.claude}/.pi/agent/skills/impeccable/scripts/impeccable" \
        -maxdepth 0 -type f -exec chmod 0755 {} + 2>/dev/null || true
}

CODING_AGENT_SELECTOR="${CODING_AGENT_SELECTOR:-/opt/codeflare/scripts/coding-agent-selection.mjs}"

validate_coding_agent_selection() {
    local canonical
    if [ "${CODEFLARE_CODING_AGENTS+x}" = "x" ]; then
        canonical="$(node "$CODING_AGENT_SELECTOR" resolve "$CODEFLARE_CODING_AGENTS")" || return 1
    else
        canonical="$(node "$CODING_AGENT_SELECTOR" resolve)" || return 1
    fi
    export CODEFLARE_CODING_AGENTS="$canonical"

    # Build once from the validated deployment, not the foreground agent.
    INACTIVE_AGENT_FILTERS=()
    coding_agent_is_selected claude-code || INACTIVE_AGENT_FILTERS+=(
        '- /.claude/**' '- /.claude.json' '- /.claude.json.*' '- /.claude_unleashed_consent')
    coding_agent_is_selected codex || INACTIVE_AGENT_FILTERS+=('- /.codex/**')
    coding_agent_is_selected copilot || INACTIVE_AGENT_FILTERS+=('- /.copilot/**')
    coding_agent_is_selected antigravity || INACTIVE_AGENT_FILTERS+=('- /.gemini/**')
    coding_agent_is_selected opencode || INACTIVE_AGENT_FILTERS+=('- /.config/opencode/**' '- /.local/share/opencode/**')
    coding_agent_is_selected pi || INACTIVE_AGENT_FILTERS+=('- /.pi/**')
}

coding_agent_is_selected() {
    case ",${CODEFLARE_CODING_AGENTS}," in
        *,"$1",*) return 0 ;;
        *) return 1 ;;
    esac
}

# REQ-STOR-017 / AD90: lay down the image-baked agent seed for the session's mode into
# $USER_HOME before the initial R2 sync. Only in Governed Mode (R2_SSE_DISABLED=true),
# where the subsequent --checksum sync can prove the laid-down files match R2 and skip
# them — transferring only the user's deltas instead of re-downloading the whole ~9 MB
# seed every boot. Under SSE-C the bake is not laid down; initial restore compares size
# plus modification time so same-size R2 changes still materialize without letting the
# image bake overwrite an in-container edit. Idempotent and mode-aware.
lay_down_agent_seed_preseed() {
    if [ "${REMOTE_CURATION_ACTIVE:-false}" = "true" ]; then
        echo "[entrypoint] Managed release active: skipping baked agent seed lay-down" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        return 0
    fi
    [ "${R2_SSE_DISABLED:-}" = "true" ] || return 0
    local mode="${SESSION_MODE:-default}"
    # AGENT_SEED_BAKE_DIR overrides the image bake root (defaults to the baked path);
    # unset in production, set by the entrypoint tests to a tmpdir.
    local bake="${AGENT_SEED_BAKE_DIR:-/opt/codeflare/agent-seed-bake}/${mode}"
    if [ ! -d "$bake" ]; then
        echo "[entrypoint] Governed Mode: no baked agent seed for mode '${mode}'; skipping lay-down" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        return 0
    fi
    echo "[entrypoint] Governed Mode: laying down selected baked agent seed (mode=${mode}) before initial sync" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
    # Keep the universal bake in the image, but copy only deployment-selected homes.
    # Each source mirrors its path below $USER_HOME; cp -rp preserves modes.
    local agent relative source destination copied=0
    while IFS='|' read -r agent relative; do
        coding_agent_is_selected "$agent" || continue
        source="$bake/$relative"
        [ -d "$source" ] || continue
        destination="$USER_HOME/$relative"
        mkdir -p "$destination"
        cp -rp "$source/." "$destination/"
        copied=$((copied + 1))
    done <<'AGENT_ROOTS'
claude-code|.claude
codex|.codex
copilot|.copilot
antigravity|.gemini
opencode|.config/opencode
pi|.pi/agent
AGENT_ROOTS
    echo "[entrypoint] Baked agent seed laid down (${copied} selected roots)" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
}

# REQ-STOR-017 / AD90: image-authoritative relay of Pi extension code.
# Without remote curation, re-lay image-baked managed extensions so the jiti prewarm cache's
# abspath + source + version key stays hot, while preserving user-added filenames. With remote
# curation, preserve release-owned bytes and restore only excluded image-owned runtime
# companions. Uses cp without -p so relaid bytes receive fresh local mtimes. Idempotent and
# mode-aware.
readonly -a IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS=(context-mode-runtime.ts)
relay_managed_pi_extensions() {
    coding_agent_is_selected pi || return 0
    local warm_src="${PI_WARM_EXTENSIONS_DIR:-/opt/codeflare/pi-agent/extensions}"
    local dest="$USER_HOME/.pi/agent/extensions"
    if [ "${REMOTE_CURATION_ACTIVE:-false}" = "true" ]; then
        # Curation excludes these image-owned companions: context-mode's /ctx
        # dependency.
        # Both load inertly outside their configured flows in either mode.
        # Initial sync can remove files absent from R2; restore only these
        # declared image dependencies without overwriting release-owned extensions.
        mkdir -p "$dest"
        local companion
        for companion in "${IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS[@]}"; do
            if [ -f "$warm_src/$companion" ] && cp "$warm_src/$companion" "$dest/$companion"; then
                echo "[entrypoint] Managed release active: restored image-owned $companion" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            else
                echo "[entrypoint] WARNING: image-owned $companion restore failed" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            fi
        done
        return 0
    fi
    # Source = the EXACT dir the jiti prewarm cache was baked from (Dockerfile copies
    # preseed/agents/pi/extensions here, UNFILTERED — all managed extensions). NOT the
    # mode-filtered agent-seed-bake: its default subset omits advanced-only extensions
    # (e.g. codeflare-pi.ts), which still load and cold-transpile. Overwrite-if-present
    # only: fix the content of whatever managed extensions the session actually loaded,
    # without adding mode-gated extensions to a session that should not have them. cp
    # (no -p) gives a fresh mtime so the --resync baseline treats local as truth.
    # User-added extensions (other filenames) are never matched, so they are preserved.
    if [ ! -d "$warm_src" ]; then
        echo "[entrypoint] No image Pi extension source ($warm_src); skipping managed-extension relay" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        return 0
    fi
    [ -d "$dest" ] || return 0
    local relaid=0 f base retired
    # The native trim engine is a dependency, not an extension factory. Install it
    # before an advanced-mode importing extension can be relaid or backfilled.
    local trim_extension="active-session-transcript-trimming.ts"
    local trim_helper="transcript-trim/engine.mjs"
    if [ "${SESSION_MODE:-default}" = "advanced" ] && [ -f "$warm_src/$trim_extension" ]; then
        if [ ! -f "$warm_src/$trim_helper" ] || ! mkdir -p "$dest/transcript-trim" \
            || ! cp "$warm_src/$trim_helper" "$dest/$trim_helper"; then
            echo "[entrypoint] ERROR: trim engine dependency could not be restored" >&2
            return 1
        fi
    fi
    for retired in review-job-helpers.ts review-jobs.ts review-lane-guards.ts; do
        rm -f "$dest/$retired"
    done
    for f in "$warm_src"/*.ts; do
        [ -e "$f" ] || continue
        base="$(basename "$f")"
        if [ "$base" = "$trim_extension" ] && [ "${SESSION_MODE:-default}" != "advanced" ]; then
            continue
        fi
        if [ -f "$dest/$base" ]; then
            if cp "$f" "$dest/$base"; then
                relaid=$((relaid + 1))
            else
                echo "[entrypoint] WARNING: managed-extension relay failed for ${base}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            fi
        fi
    done
    # A managed extension that is NEW in this image exists in no returning
    # user's restored tree, so overwrite-if-present alone never delivers it
    # (the Worker-side R2 seed of missing keys races this boot's initial sync).
    # Backfill missing ones from the MODE-FILTERED bake — the unfiltered warm
    # tree above would leak advanced-only extensions into default sessions.
    local added=0 bake_ext="${AGENT_SEED_BAKE_DIR:-/opt/codeflare/agent-seed-bake}/${SESSION_MODE:-default}/.pi/agent/extensions"
    if [ -d "$bake_ext" ]; then
        # Pi discovers the validator by directory. Only its declared
        # files are ours; install dependencies before publishing the factory.
        if [ -f "$bake_ext/todo-validator/index.ts" ]; then
            local module_dir="$dest/todo-validator" source
            if [ -L "$dest" ] || [ -L "$module_dir" ] || ! mkdir -p "$module_dir"; then
                echo '[entrypoint] ERROR: unsafe Pi Validator directory' >&2
                return 1
            fi
            local agent_dir="$USER_HOME/.pi/agent/agents"
            if [ -L "$agent_dir" ] || ! mkdir -p "$agent_dir" || ! cp --remove-destination -T \
                "$bake_ext/../agents/todo-validator.md" "$agent_dir/todo-validator.md"; then
                echo '[entrypoint] ERROR: incomplete Pi Validator agent' >&2
                return 1
            fi
            for base in packet.ts index.ts; do
                source="$bake_ext/todo-validator/$base"
                if [ -f "$module_dir/$base" ]; then source="$warm_src/todo-validator/$base"; fi
                if [ ! -f "$source" ] || [ -L "$module_dir/$base" ] || ! cp --remove-destination -T "$source" "$module_dir/$base"; then
                    echo '[entrypoint] ERROR: incomplete Pi Validator module' >&2
                    return 1
                fi
            done
        fi
        for f in "$bake_ext"/*.ts; do
            [ -e "$f" ] || continue
            base="$(basename "$f")"
            if [ ! -f "$dest/$base" ]; then
                if [ "$base" = "$trim_extension" ] && [ ! -f "$dest/$trim_helper" ]; then
                    echo "[entrypoint] ERROR: refusing trim extension without its engine dependency" >&2
                    return 1
                fi
                if cp "$f" "$dest/$base"; then
                    added=$((added + 1))
                else
                    echo "[entrypoint] WARNING: mode-bake backfill failed for ${base}" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
                fi
            fi
        done
    else
        echo "[entrypoint] WARNING: mode-filtered bake missing at ${bake_ext}; skipping managed-extension backfill" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
    fi
    echo "[entrypoint] Relaid ${relaid} managed Pi extension(s) (+${added} new from mode bake) from image source over post-sync tree" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
}

# Step 2: Establish bisync baseline (after data is restored)
# IMPORTANT: Uses timeout to prevent infinite hangs
# Recovery: if a vanishing file causes failure, excludes it and retries (max 3 attempts)
record_sync_disk_failure() {
    if grep -Eiq 'no space left on device|preallocate: file too big for remaining disk space' "$1"; then
        BISYNC_DISK_BLOCKED=1
        touch "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" || echo "[sync] Cannot persist disk-space block; retaining in-memory block" >&2
        update_sync_status "failed" "Local disk full. Free local disk space, then click the cloud Sync now button to retry." || echo "[sync] Cannot publish disk-space status; sync remains blocked" >&2
    fi
    return 0
}

establish_bisync_baseline() {
    if [ "${BISYNC_DISK_BLOCKED:-0}" = "1" ] || [ -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" ]; then
        echo "[sync] Recovery blocked by disk space; free space and explicitly clear the disk-space-blocked marker before resync"
        return 1
    fi
    local BISYNC_TIMEOUT=600  # 10 minutes max for baseline (large buckets with many files)
    local MAX_RECOVERY=3
    local hermes_result

    for recovery_attempt in $(seq 1 $MAX_RECOVERY); do
        echo "[entrypoint] Step 2: Establishing bisync baseline (max ${BISYNC_TIMEOUT}s, attempt $recovery_attempt/$MAX_RECOVERY)..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log

        compose_rclone_filters || return 1
        BASELINE_OUTPUT=$(mktemp)
        # --use-server-modtime + --checkers 64: avoid the per-file mtime HEAD storm; see
        # the steady-state bisync below + AD88.
        # Bisync max-delete is a percentage: 100 preserves v1.75.2's clamp of 5000,
        # not an absolute file cap; v1.76 rejects values above 100.
        local BISYNC_DEADLINE=$((SECONDS + BISYNC_TIMEOUT))
        if timeout $BISYNC_TIMEOUT rclone bisync "$USER_HOME/" "r2:$R2_BUCKET_NAME/" \
            --config "$RCLONE_CONFIG" \
            --workdir "$SYNC_RUNTIME_DIR/rclone" \
            "${RCLONE_EFFECTIVE_FILTERS[@]}" \
            --resync \
            --resync-mode newer \
            --fast-list \
            --use-server-modtime \
            --min-size 1B \
            --conflict-resolve newer \
            --resilient \
            --recover \
            --check-sync=false \
            --ignore-checksum \
            --max-delete 100 \
            --retries 3 --retries-sleep 10s \
            --transfers 32 --checkers 64 \
            --stats 30s --stats-one-line > "$BASELINE_OUTPUT" 2>&1; then
            SYNC_RESULT=0
        else
            SYNC_RESULT=$?
        fi
        local TRANSFER_RESULT=$SYNC_RESULT
        if cleanup_rclone_conflicts "$USER_HOME/" "r2:$R2_BUCKET_NAME/" "$TRANSFER_RESULT" "$((BISYNC_DEADLINE - SECONDS))" >> "$BASELINE_OUTPUT" 2>&1; then
            SYNC_RESULT=0
        else
            SYNC_RESULT=$?
        fi
        cat "$BASELINE_OUTPUT" >> $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        cat "$BASELINE_OUTPUT" >&2
        record_sync_disk_failure "$BASELINE_OUTPUT"
        if [ "${BISYNC_DISK_BLOCKED:-0}" = "1" ] || [ -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" ]; then
            rm -f "$BASELINE_OUTPUT"
            return 1
        fi

        if [ $SYNC_RESULT -eq 0 ]; then
            rm -f "$BASELINE_OUTPUT"
            echo "[entrypoint] Step 2 complete: Bisync baseline established" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            touch "$CODEFLARE_RUNTIME_ROOT/sync/bisync-initialized"
            hermes_result=0
            persist_pi_hermes_memory || hermes_result=65
            if [ "$hermes_result" -ne 0 ]; then
                SYNC_ERROR="Files synced, but Hermes memory persistence is incomplete"
                echo "[sync] WARNING: $SYNC_ERROR" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
                SYNC_STATUS="failed"
                return "$hermes_result"
            fi
            SYNC_STATUS="success"
            return 0
        elif [ $SYNC_RESULT -eq 124 ]; then
            rm -f "$BASELINE_OUTPUT"
            if [ "$TRANSFER_RESULT" -eq 124 ]; then
                SYNC_ERROR="Bisync baseline timed out after ${BISYNC_TIMEOUT}s"
            else
                SYNC_ERROR="Bisync baseline conflict cleanup timed out"
            fi
            echo "[entrypoint] WARNING: $SYNC_ERROR" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
            # Still allow shutdown to attempt its best-effort final sync.
            touch $CODEFLARE_RUNTIME_ROOT/sync/bisync-initialized
            SYNC_STATUS="timeout"
            return 124
        fi

        # Check if vanishing file caused the failure — recover and retry
        if recover_vanished_files "$(cat "$BASELINE_OUTPUT")"; then
            rm -f "$BASELINE_OUTPUT"
            echo "[sync-recovery] Baseline attempt $recovery_attempt: excluded vanished file(s), retrying..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            rm -f "$SYNC_RUNTIME_DIR/rclone"/*.lck 2>/dev/null
            continue
        fi

        # Non-recoverable error
        rm -f "$BASELINE_OUTPUT"
        break
    done

    SYNC_ERROR="rclone bisync --resync failed with code $SYNC_RESULT"
    SYNC_STATUS="failed"
    echo "[entrypoint] ERROR: $SYNC_ERROR" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
    return 1
}

# ============================================================================
# Main-session transcript cleanup — Claude Code and Pi only (REQ-STOR-012)
# ============================================================================
cleanup_agent_transcripts() {
    local AGENT="$1"
    local ROOT="$2"
    local KEEP_COUNT="$3"
    local SCRIPT="${TRANSCRIPT_RETENTION_SCRIPT:-/transcript-retention.mjs}"

    node "$SCRIPT" "$AGENT" "$ROOT" "$KEEP_COUNT" 2>&1 | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
}

cleanup_old_transcripts() {
    cleanup_agent_transcripts "claude" "$USER_HOME/.claude/projects" 10
}

cleanup_old_pi_transcripts() {
    cleanup_agent_transcripts "pi" "$USER_HOME/.pi/agent/sessions" 15
}

cleanup_main_transcripts() {
    (cleanup_old_transcripts) || true
    (cleanup_old_pi_transcripts) || true
}

cleanup_remote_pi_transcript_conflicts() {
    rclone delete "r2:$R2_BUCKET_NAME/.pi/agent/sessions" \
        --config "$RCLONE_CONFIG" \
        --include "**/*.conflict*" \
        --fast-list \
        --transfers 32 >> "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" 2>&1 \
        || echo "[sync] Remote Pi transcript conflict cleanup deferred" | tee -a "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" >&2
}

release_agent_pty_after_cleanup() {
    cleanup_main_transcripts
    touch "$CODEFLARE_INIT_FLAG_FILE"
    echo "[entrypoint] Init complete — wrote $CODEFLARE_INIT_FLAG_FILE (releasing PTY pre-warm)"
}

# Regular bisync (after baseline is established)
# Syncs config, credentials. Workspace included when SYNC_MODE=full; caches always excluded.
bisync_with_r2() {
    if [ "${BISYNC_DISK_BLOCKED:-0}" = "1" ] || [ -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" ]; then
        echo "[sync] Sync blocked by disk space; explicit recovery is required"
        return 1
    fi
    compose_rclone_filters || return 1
    local verbose_flag="${1-}"  # Quiet by default; preserve optional explicit caller verbosity.
    local verbose_args=()
    if [ -n "$verbose_flag" ]; then
        verbose_args=("$verbose_flag")
    fi

    # Keep outbound state bounded on periodic, manually triggered, recovery,
    # and final bisync paths. Adapter failures fall back to mtime internally;
    # process failures remain non-fatal to sync.
    cleanup_main_transcripts
    cleanup_remote_pi_transcript_conflicts

    echo "[sync] Running bidirectional sync..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log

    # Clear stale bisync lock if no bisync is running
    local LOCK_FILE="$SYNC_RUNTIME_DIR/rclone/home_user..r2_${R2_BUCKET_NAME}.lck"
    local BISYNC_RUNNING=0
    if pgrep -f "rclone bisync" >/dev/null 2>&1; then
        BISYNC_RUNNING=1
    fi
    if [ -f "$LOCK_FILE" ] && [ "$BISYNC_RUNNING" -eq 0 ]; then
        echo "[sync] Removing stale bisync lock: $LOCK_FILE" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        rclone deletefile "$LOCK_FILE" 2>/dev/null || rm -f "$LOCK_FILE"
    fi

    # Write output to known location so daemon can read it for recovery
    SYNC_OUTPUT="$CODEFLARE_RUNTIME_ROOT/sync/last-bisync-output.txt"

    # Run bisync (includes recovery filter for dynamically excluded vanished files).
    # --use-server-modtime: compare via R2 LastModified from the bulk --fast-list rather
    # than each object's mtime metadata, which would cost a HEAD per file — the dominant
    # sync cost (~80%, measured: ~2,900 HEADs/cycle). --checkers 64 overlaps the rest. AD88.
    if rclone bisync "$USER_HOME/" "r2:$R2_BUCKET_NAME/" \
        --config "$RCLONE_CONFIG" \
        --workdir "$SYNC_RUNTIME_DIR/rclone" \
        "${RCLONE_EFFECTIVE_FILTERS[@]}" \
        --fast-list \
        --use-server-modtime \
        --min-size 1B \
        --conflict-resolve newer \
        --resilient \
        --recover \
        --check-sync=false \
        --ignore-checksum \
        --max-delete 100 \
        --retries 3 --retries-sleep 10s \
        --transfers 32 --checkers 64 \
        --stats 30s --stats-one-line "${verbose_args[@]}" > "$SYNC_OUTPUT" 2>&1; then
        RESULT=0
    else
        RESULT=$?
    fi
    if cleanup_rclone_conflicts "$USER_HOME/" "r2:$R2_BUCKET_NAME/" "$RESULT" >> "$SYNC_OUTPUT" 2>&1; then
        RESULT=0
    else
        RESULT=$?
    fi
    cat "$SYNC_OUTPUT" >> $CODEFLARE_RUNTIME_ROOT/sync/sync.log
    cat "$SYNC_OUTPUT"

    # Note: SYNC_OUTPUT ($CODEFLARE_RUNTIME_ROOT/sync/last-bisync-output.txt) is NOT deleted here.
    # The daemon reads it for vanishing-file recovery. It's overwritten each invocation.

    record_sync_disk_failure "$SYNC_OUTPUT"
    # Shared post-transfer cleanup removes conflict copies without changing original transfer failures.
    if [ $RESULT -eq 0 ]; then
        # A sync that rewrote a hook from R2 dropped its exec bit; restore it here so
        # the window is seconds rather than the rest of the daemon cycle.
        repair_hook_exec_bits
        # Exit 65 preserves the existing incomplete-sync contract: ordinary
        # files transferred, but the exact Hermes transfer did not complete.
        persist_pi_hermes_memory || return 65
        return 0
    fi
    return $RESULT
}

# A repair is optional and runs only after the ordinary save is acknowledged.
# The final shell drain and archive sync never enter this path.
repair_unavailable_restore_files() {
    [ -f "$CODEFLARE_RUNTIME_ROOT/sync/restore-quarantine.json" ] || return 0
    local policy_file=""
    if [ "${MANAGED_RESOURCE_POLICY:-mutable}" != mutable ]; then
        prepare_managed_resource_filter || return 1
        policy_file="$USER_HOME/.codeflare/managed-paths.json"
    fi
    restore_quarantine repair "$policy_file" >> "$CODEFLARE_RUNTIME_ROOT/sync/sync.log"
}

# Compact cold session captures as a serial extension of an already-successful
# sync cycle. No separate daemon, credential surface, or lock exists beyond the
# normal bisync state. Archiving never modifies graphs.
run_daily_vault_session_compaction() {
    local today stamp state_dir sessions_dir manifest prepare_result prepare_status
    local compactor="/opt/codeflare/scripts/compact-session-captures.mjs"
    today="$(date -u +%F)" || return 1
    stamp="$SYNC_RUNTIME_DIR/vault-session-compaction.utc-day"
    [ "$(cat "$stamp" 2>/dev/null || true)" != "$today" ] || return 0

    state_dir="$SYNC_RUNTIME_DIR/vault-session-compaction"
    sessions_dir="$USER_HOME/Vault/Raw/Sessions"
    manifest="$state_dir/manifest.json"
    prepare_result="$state_dir/prepare-result.json"
    mkdir -p "$state_dir" || return 1
    chmod 0700 "$state_dir" || return 1

    if ! node "$compactor" prepare "$sessions_dir" "$manifest" > "$prepare_result"; then
        echo "[session-compaction] WARNING: archive preparation failed" >&2
        return 1
    fi
    prepare_status="$(jq -er '.status' "$prepare_result" 2>/dev/null)" || return 1
    if [ "$prepare_status" = "noop" ]; then
        rm -rf -- "$state_dir" || return 1
        printf '%s\n' "$today" > "${stamp}.tmp" && mv -f "${stamp}.tmp" "$stamp" || return 1
        echo "[session-compaction] No cold captures; UTC day complete"
        return 0
    fi
    if [ "$prepare_status" != "prepared" ] || [ ! -f "$manifest" ]; then
        echo "[session-compaction] WARNING: compactor returned an invalid prepare outcome" >&2
        return 1
    fi

    if ! node "$compactor" delete "$sessions_dir" "$manifest"; then
        echo "[session-compaction] WARNING: source deletion failed" >&2
        return 1
    fi

    local transfer_result=0
    bisync_with_r2 "" || transfer_result=$?
    # A failed Hermes transfer does not undo a successful archive transfer.
    if [ "$transfer_result" -ne 0 ] && [ "$transfer_result" -ne 65 ]; then
        echo "[session-compaction] WARNING: compaction bisync failed" >&2
        return 1
    fi
    if [ "$transfer_result" -eq 65 ]; then
        echo "[session-compaction] WARNING: archive synced; Hermes persistence incomplete" >&2
    fi
    rm -rf -- "$state_dir" || return 1
    printf '%s\n' "$today" > "${stamp}.tmp" && mv -f "${stamp}.tmp" "$stamp" || return 1
    echo "[session-compaction] UTC day completed: $today"
    return 0
}

run_vault_session_compaction_after_sync() {
    [ "${1:-}" = "natural" ] && [ -f "$CODEFLARE_RUNTIME_ROOT/services/workspace-ready" ] || return 0
    if ! run_daily_vault_session_compaction; then
        echo "[sync-daemon] Session-capture compaction deferred; normal sync remains available" \
            | tee -a "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" >&2
    fi
    return 0
}

# ============================================================================
# Background sync daemon - bisync every 15 minutes, or after 2 minutes on failure
#
# The host /internal/bisync-trigger sends SIGUSR1 for ordinary triggers or
# SIGUSR2 for explicit disk-space recovery to the protected sync-daemon.pid.
# The awaited final drain uses SIGURG and never schedules optional repair.
# The trap toggles BISYNC_REQUESTED
# (interrupts the idle sleep) or BISYNC_RERUN_REQUESTED (queues exactly
# one rerun after the current cycle), depending on whether a bisync is
# mid-flight. N signals during one cycle coalesce to exactly one rerun
# (REQ-STOR-015 AC5).
#
# Hibernation note: BISYNC_REQUESTED / BISYNC_RERUN_REQUESTED /
# BISYNC_IN_FLIGHT live in this daemon process's bash memory. If the
# container sleeps, the daemon is killed and the flags are lost. This
# is acceptable: the container's next wake runs a forced baseline
# bisync per REQ-STOR-004 AC4, absorbing any pending trigger. Do NOT
# promote these flags to DO storage or KV - they are intentionally
# ephemeral so wake-time baseline is authoritative. See AD56.
# ============================================================================
start_sync_daemon() {
    echo "[entrypoint] Starting background bisync daemon (every 15min, SIGUSR1-interruptible)..."

    while true; do
        # First-iteration init: install the SIGUSR1 trap inside the
        # subshell (traps are reset to default in subshells, so the
        # parent shell's trap would not apply here) and zero the
        # coalescing flags. Subsequent iterations skip this block.
        if [ -z "${TRAP_INSTALLED:-}" ]; then
            BISYNC_REQUESTED=0
            BISYNC_RERUN_REQUESTED=0
            BISYNC_IN_FLIGHT=
            request_bisync() {
                if [ -n "$BISYNC_IN_FLIGHT" ]; then
                    BISYNC_RERUN_REQUESTED=1
                else
                    BISYNC_REQUESTED=1
                    # A signal may arrive after the sleeper starts but before wait.
                    if [ -n "${SYNC_SLEEP_PID:-}" ]; then
                        kill "$SYNC_SLEEP_PID" 2>/dev/null || true
                    fi
                fi
            }
            BISYNC_RECOVERY_REQUESTED=0
            BISYNC_FINAL_REQUESTED=0
            trap 'request_bisync' USR1
            trap 'BISYNC_FINAL_REQUESTED=1; request_bisync' URG
            trap 'BISYNC_RECOVERY_REQUESTED=1; request_bisync' USR2
            CONSECUTIVE_FAILURES=0
            TRAP_INSTALLED=1
            # Publish from the daemon only after all wake handlers are installed.
            printf '%s\n' "$BASHPID" > "$SYNC_RUNTIME_DIR/sync-daemon.pid.tmp"
            mv -f "$SYNC_RUNTIME_DIR/sync-daemon.pid.tmp" "$SYNC_RUNTIME_DIR/sync-daemon.pid"
        fi

        # Interruptible sleep. CRITICAL: a foreground `sleep 900` does
        # NOT wake on SIGUSR1 -- bash queues the trap until the
        # external sleep child returns naturally, so the manual
        # trigger from the storage panel would effectively wait for
        # the full 15-min cadence boundary. The fix is the standard
        # bash pattern: background the sleep, then `wait` on its PID
        # (the `wait` builtin IS interruptible by traps, unlike
        # foreground waits on external commands). When SIGUSR1
        # arrives, `wait` returns >128, the trap runs, we kill the
        # still-running sleep, and the next iteration runs the
        # bisync. Skip the sleep entirely if a trigger was queued
        # while finishing the prior cycle (RERUN_REQUESTED) or while
        # we were idle (REQUESTED). Healthy cadence is 15 min; a failed cycle retries after 2 min (AD56).
        BISYNC_CYCLE_TRIGGER="manual"
        if [ "$BISYNC_REQUESTED" = "0" ] && [ "$BISYNC_RERUN_REQUESTED" = "0" ]; then
            sleep $((CONSECUTIVE_FAILURES > 0 ? 120 : 900)) &
            SYNC_SLEEP_PID=$!
            # A signal received before the sleeper PID was assigned is already latched.
            if [ "$BISYNC_REQUESTED" = "0" ] && wait "$SYNC_SLEEP_PID" 2>/dev/null; then
                # Only an uninterrupted cadence wait is natural. A USR1/USR2
                # request, including one queued at the wait boundary, remains a
                # manual cycle and cannot initiate compaction.
                if [ "$BISYNC_REQUESTED" = "0" ] && [ "$BISYNC_RERUN_REQUESTED" = "0" ]; then
                    BISYNC_CYCLE_TRIGGER="natural"
                fi
            fi
            # If the trap fired, sleep may still be alive in the
            # background. Kill it so it does not linger across cycles
            # (would leak one bash + one sleep process per trigger).
            kill "$SYNC_SLEEP_PID" 2>/dev/null || true
            unset SYNC_SLEEP_PID
        fi
        BISYNC_REQUESTED=0
        BISYNC_RERUN_REQUESTED=0

        BISYNC_IN_FLIGHT=1
        if [ "$BISYNC_FINAL_REQUESTED" = 1 ]; then
            BISYNC_CYCLE_TRIGGER=final
            BISYNC_FINAL_REQUESTED=0
        fi

        if [ "$BISYNC_RECOVERY_REQUESTED" = "1" ]; then
            # Only the authenticated, user-driven Sync now endpoint requests recovery.
            rm -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked"
            BISYNC_DISK_BLOCKED=0
            BISYNC_RECOVERY_REQUESTED=0
        fi
        if [ "${BISYNC_DISK_BLOCKED:-0}" = "1" ] || [ -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" ]; then
            update_sync_status "failed" "Local disk full. Free local disk space, then click the cloud Sync now button to retry." || echo "[sync] Cannot publish disk-space status; sync remains blocked" >&2
            BISYNC_IN_FLIGHT=
            continue
        fi

        # Rotate sync log if too large (keep last 256KB when exceeding 512KB)
        if [ -f $CODEFLARE_RUNTIME_ROOT/sync/sync.log ] && [ "$(stat -c%s $CODEFLARE_RUNTIME_ROOT/sync/sync.log 2>/dev/null || echo 0)" -gt 524288 ]; then
            tail -c 262144 $CODEFLARE_RUNTIME_ROOT/sync/sync.log > $CODEFLARE_RUNTIME_ROOT/sync/sync.log.tmp && mv $CODEFLARE_RUNTIME_ROOT/sync/sync.log.tmp $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            echo "[sync-daemon] Log rotated (exceeded 512KB)" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        fi

        echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Running periodic bisync..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
        # Mark syncing BEFORE the run so /internal/final-sync sees a fresh
        # syncing->success transition for the bisync it triggered (REQ-SESSION-011 AC3).
        update_sync_status "syncing" "null"

        # Use bisync for true bidirectional sync with newest-wins (quiet mode for periodic runs)
        if bisync_with_r2 ""; then
            SYNC_RESULT=0
        else
            SYNC_RESULT=$?
        fi

        if [ $SYNC_RESULT -eq 0 ]; then
            CONSECUTIVE_FAILURES=0
            echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Bisync completed successfully" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            update_sync_status "success" "null"
            if [ "$BISYNC_CYCLE_TRIGGER" != final ] && [ "$BISYNC_FINAL_REQUESTED" = 0 ]; then
                repair_unavailable_restore_files || echo "[sync] Conditional repair deferred" >&2
            fi
            run_vault_session_compaction_after_sync "$BISYNC_CYCLE_TRIGGER"
        elif [ "$SYNC_RESULT" -eq 65 ]; then
            CONSECUTIVE_FAILURES=0
            update_sync_status "failed" "Files synced, but Hermes memory persistence is incomplete"
        else
            if [ "${BISYNC_DISK_BLOCKED:-0}" = "1" ] || [ -f "$CODEFLARE_RUNTIME_ROOT/sync/disk-space-blocked" ]; then
                update_sync_status "failed" "Local disk full. Free local disk space, then click the cloud Sync now button to retry." || echo "[sync] Cannot publish disk-space status; sync remains blocked" >&2
                BISYNC_IN_FLIGHT=
                continue
            fi
            # Try vanishing-file recovery before counting as failure
            if recover_vanished_files "$(cat $CODEFLARE_RUNTIME_ROOT/sync/last-bisync-output.txt 2>/dev/null)"; then
                echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Vanished file recovered, retrying immediately..." | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
                rm -f "$SYNC_RUNTIME_DIR/rclone"/*.lck 2>/dev/null
                if bisync_with_r2 ""; then
                    CONSECUTIVE_FAILURES=0
                    echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Recovery bisync succeeded" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
                    update_sync_status "success" "null"
                    if [ "$BISYNC_CYCLE_TRIGGER" != final ] && [ "$BISYNC_FINAL_REQUESTED" = 0 ]; then
                        repair_unavailable_restore_files || echo "[sync] Conditional repair deferred" >&2
                    fi
                    run_vault_session_compaction_after_sync "$BISYNC_CYCLE_TRIGGER"
                    # Clear in-flight before continue so the next
                    # iteration's trap classifies signals correctly
                    # (idle -> REQUESTED, not mid-flight -> RERUN).
                    BISYNC_IN_FLIGHT=
                    continue
                elif [ "$?" -eq 65 ]; then
                    CONSECUTIVE_FAILURES=0
                    update_sync_status "failed" "Files synced, but Hermes memory persistence is incomplete"
                    BISYNC_IN_FLIGHT=
                    continue
                fi
            fi

            CONSECUTIVE_FAILURES=$((CONSECUTIVE_FAILURES + 1))
            echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Bisync failed with exit code $SYNC_RESULT (failure $CONSECUTIVE_FAILURES/3)" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
            update_sync_status "failed" "Bisync exit code $SYNC_RESULT"

            # Exit code 7 with missing listing files = no prior bisync state exists.
            # Skip straight to --resync instead of waiting for 3 failures.
            local LISTING_GLOB="$SYNC_RUNTIME_DIR/rclone/home_user..r2_${R2_BUCKET_NAME}.path*.lst"
            local HAS_LISTINGS=false
            # shellcheck disable=SC2086
            ls $LISTING_GLOB >/dev/null 2>&1 && HAS_LISTINGS=true

            if [ "$HAS_LISTINGS" = "false" ] && [ $SYNC_RESULT -eq 7 ]; then
                echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') No listing files found — immediate resync" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log
                CONSECUTIVE_FAILURES=3  # force resync path below
            fi

            # After 3 consecutive failures (each with 3 internal retries = 9 total attempts),
            # fall back to --resync to re-establish clean bisync state.
            # This merges both sides (files on only one side get copied to the other).
            if [ $CONSECUTIVE_FAILURES -ge 3 ]; then
                echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') 3 consecutive failures — falling back to --resync" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
                update_sync_status "failed" "Resync fallback triggered"
                local SYNC_ERROR=""
                if establish_bisync_baseline; then
                    echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') Resync fallback succeeded — resuming normal sync" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
                    CONSECUTIVE_FAILURES=0
                    update_sync_status "success" "null"
                else
                    case $? in
                        124)
                            update_sync_status "timeout" "$SYNC_ERROR"
                            ;;
                        65)
                            update_sync_status "failed" "$SYNC_ERROR"
                            CONSECUTIVE_FAILURES=0
                            BISYNC_IN_FLIGHT=
                            continue
                            ;;
                        *)
                            local LAST_ERRORS
                            LAST_ERRORS=$(grep -i 'error\|fatal\|failed' $CODEFLARE_RUNTIME_ROOT/sync/sync.log | tail -3)
                            echo "[sync-daemon] $(date '+%Y-%m-%d %H:%M:%S') RESYNC FAILED — will retry next cycle. Recent errors:" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
                            echo "$LAST_ERRORS" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >&2
                            update_sync_status "failed" "${SYNC_ERROR:-Resync fallback failed}"
                            ;;
                    esac
                    CONSECUTIVE_FAILURES=2  # retry resync after 1 more failure instead of 3
                fi
            fi
        fi

        # End of cycle: clear in-flight so the trap on a subsequent
        # signal during the next sleep classifies it as REQUESTED
        # (interrupt-sleep) rather than RERUN_REQUESTED (queue-after-
        # current). The trap and these flags coalesce N signals during
        # one cycle into exactly one rerun.
        BISYNC_IN_FLIGHT=
    done &

    SYNC_DAEMON_PID=$!
    echo "[entrypoint] Bisync daemon starting with PID $SYNC_DAEMON_PID"
}

# ============================================================================
# Vault-monitor daemon (REQ-MEMORY-102)
#
# Polls Vault/ every 60s for user edits (curated notes, pasted
# files) and signals the UserPromptSubmit hook by writing a marker file.
# The hook spawns a background sonnet that runs graphify extraction on
# the changed files and updates only the cumulative Vault graph.
#
# Content-hash change detection (REQ-VAULT-026): each tick hashes the
# vault's files and compares them against a durable manifest, NOT file
# mtimes — the R2 restore rewrites every mtime to download-time, so the
# old `find -newer` matched the whole vault on the restore boot (the
# ~200k-token full re-extraction). Markers:
#   vault-monitor.tick          - heartbeat, touched every loop (diagnostics).
#   vault-extract-manifest.json - persisted {path -> sha256} in graphify-out/
#                          (R2-synced), committed by the extract sonnet after
#                          a successful merge; a file is "changed" iff its
#                          hash differs from it.
#   vault-extract.vars   - trigger file. Daemon writes when the manifest
#                          script reports changes; hook deletes on pickup.
#
# If extraction fails the manifest is not committed; next tick re-discovers
# the same files (eventual consistency, no work lost).
#
# Excluded paths: Raw/Sessions/Archive.md (not the individual captures),
# Raw/Graphs/ (the served viz copy the extractor
# itself re-renders in its final step - detecting it re-triggers the
# extractor on its own output whenever a mid-contract failure leaves the
# marker stale), graphify-out/ (derived), .silverbullet/ (config
# + cache, no semantic content), Library/Codeflare/ (boot-preseeded
# SilverBullet plug bundles, vendored not user content), and the four
# preseed-managed root pages Index.md, README.md, CONFIG.md, STYLES.md
# (codeflare-authoritative per REQ-VAULT-001 AC7 - agent-side cp from
# preseed must not count as a user edit, or every container boot would
# re-trigger extraction for boilerplate content). This list mirrors the
# Pi-side VAULT_GENERATED_PREFIXES in memory-vault-helpers.ts - keep
# the two in sync.
# ============================================================================
start_vault_monitor_daemon() {
    local VAULT_ROOT="$HOME/Vault"
    local HOOK_CACHE="$HOME/.cache/codeflare-hooks"
    local TICK_MARKER="$HOOK_CACHE/vault-monitor.tick"
    local VARS_FILE="$HOOK_CACHE/vault-extract.vars"
    local MANIFEST="$VAULT_ROOT/graphify-out/vault-extract-manifest.json"
    local MANIFEST_SCRIPT="$PLUGIN_DIR/codeflare-vault/scripts/vault-manifest.py"

    mkdir -p "$HOOK_CACHE"

    echo "[entrypoint] Starting vault-monitor daemon (every 60s)..."

    while true; do
        sleep 60

        # Heartbeat first so a hung find/loop is visible from outside.
        touch "$TICK_MARKER" 2>/dev/null || true

        # Vault may not exist yet (init_user_vault still racing on
        # cold boot). Skip silently — next tick will find it.
        [ -d "$VAULT_ROOT" ] || continue

        # Don't re-trigger while a previous extraction is still pending.
        # Hook deletes vars on pickup; the extract sonnet commits the manifest
        # on success (the hook's in-flight sentinel guards concurrent runs).
        if [ -f "$VARS_FILE" ]; then
            continue
        fi

        # Content-hash change detection (REQ-VAULT-026): compare each vault
        # file's bytes against the persisted manifest, NOT its mtime. The R2
        # restore rewrites every vault file's mtime to download-time, so the
        # old `find -newer marker` matched the WHOLE vault on the boot where the
        # restore landed after the marker — the 200k-token full re-extraction.
        # The manifest survives restart in graphify-out/ (R2-synced allow-rule),
        # so "changed since last extraction" stays true across boots. The script
        # owns the exclusion set (agent-owned/derived subtrees + preseed pages)
        # and prints absolute paths, one per line. Guarded: the script is a
        # Claude-plugin asset absent under a Pi session (where this daemon still
        # runs but its output is unused), and `|| true` keeps a python error from
        # tripping `set -euo pipefail` and killing the loop.
        local CHANGED=""
        if [ -f "$MANIFEST_SCRIPT" ]; then
            CHANGED=$(python3 "$MANIFEST_SCRIPT" changed "$VAULT_ROOT" "$MANIFEST" 2>/dev/null | head -n 50 || true)
        fi

        if [ -n "$CHANGED" ]; then
            # Write the trigger atomically (mv from tmp avoids the hook
            # reading a half-written file).
            local TMP="$VARS_FILE.tmp.$$"
            {
                printf 'VAULT_ROOT=%s\n' "$VAULT_ROOT"
                printf 'TRIGGERED_AT=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
                printf 'CHANGED_FILES<<EOF\n%s\nEOF\n' "$CHANGED"
            } > "$TMP" 2>/dev/null
            mv "$TMP" "$VARS_FILE" 2>/dev/null || rm -f "$TMP"
            echo "[vault-monitor] $(date '+%Y-%m-%d %H:%M:%S') Detected vault changes, marker written" | tee -a $CODEFLARE_RUNTIME_ROOT/sync/sync.log >/dev/null
        fi
    done &

    VAULT_MONITOR_PID=$!
    echo "$VAULT_MONITOR_PID" > $CODEFLARE_RUNTIME_ROOT/services/vault-monitor.pid
    echo "[entrypoint] Vault-monitor daemon started with PID $VAULT_MONITOR_PID"
}

# ============================================================================
# SilverBullet supervisor (REQ-MEMORY-103)
#
# Runs the SilverBullet markdown editor server on 127.0.0.1:3030 against
# the persistent vault. Localhost-only — the Worker proxy at
# /api/vault/:sid/ is the auth boundary (verified-tier + rate-limited).
#
# Supervised by a restart loop because the server is the user-facing
# editor; a crash mid-session must not require a container restart.
# 5s backoff matches the existing terminal-server crash-restart pattern.
# ============================================================================
start_silverbullet_supervisor() {
    # The vault MUST live at a non-hidden path. SilverBullet's disk walker
    # (server/disk_space_primitives.go FetchFileList) aborts on the walk
    # root when its basename starts with `.` (the `SkipDir` guard fires on
    # the root entry itself), so any vault under a dotfile-prefixed path
    # (e.g. `~/.user_vault/`, the previous location) returns an empty file
    # listing and the SB UI shows no notes even though files exist on
    # disk. Keeping the canonical name `Vault` keeps that guard satisfied
    # without a symlink shim.
    local VAULT_ROOT="$HOME/Vault"
    local SB_BIN="${SILVERBULLET_BIN:-/usr/local/bin/silverbullet}"
    local SB_PORT="${SILVERBULLET_PORT:-3030}"
    local SB_HOST="${SILVERBULLET_HOST:-127.0.0.1}"

    if [ ! -x "$SB_BIN" ]; then
        echo "[entrypoint] WARNING: silverbullet binary not found at $SB_BIN; vault editor will be unreachable" >&2
        return 0
    fi

    echo "[entrypoint] Starting SilverBullet supervisor on $SB_HOST:$SB_PORT (vault=$VAULT_ROOT)..."

    # setsid unconditionally creates a new session + process group so the
    # shutdown handler can kill the supervisor AND its silverbullet child
    # in one `kill -- -PID` call. Was `set -m` previously, but bash
    # silently ignores job control in non-interactive subshells, leaving
    # silverbullet orphaned and binding port 3030 against the next session.
    # SB_INDEX_PAGE: the SilverBullet 2.x Go server hardcodes IndexPage
    # to "index" (lowercase) and ignores any indexPage key in
    # .silverbullet/config.yaml. The only override is the env var
    # (server/cmd/server.go:56). Without this, the TitleCase Index.md
    # preseed page is unreachable from "/" and the user lands on a 404
    # that looks like an empty editor.
    setsid bash -c '
        VAULT_ROOT="$1"
        SB_BIN="$2"
        SB_HOST="$3"
        SB_PORT="$4"
        export SB_INDEX_PAGE="Index"
        while true; do
            # Vault may not exist on first boot if baseline+init are still
            # racing. Wait it out instead of crash-looping; the daemon
            # itself will not start cleanly with a missing space dir.
            if [ ! -d "$VAULT_ROOT" ]; then
                sleep 5
                continue
            fi
            "$SB_BIN" --hostname "$SB_HOST" --port "$SB_PORT" "$VAULT_ROOT" \
                >> $CODEFLARE_RUNTIME_ROOT/services/silverbullet.log 2>&1
            echo "[silverbullet] $(date '"'"'+%Y-%m-%d %H:%M:%S'"'"') exited (code $?), restarting in 5s..." | tee -a $CODEFLARE_RUNTIME_ROOT/services/silverbullet.log
            sleep 5
        done
    ' silverbullet-supervisor "$VAULT_ROOT" "$SB_BIN" "$SB_HOST" "$SB_PORT" \
        >> $CODEFLARE_RUNTIME_ROOT/services/silverbullet.log 2>&1 &

    SILVERBULLET_SUPERVISOR_PID=$!
    echo "$SILVERBULLET_SUPERVISOR_PID" > $CODEFLARE_RUNTIME_ROOT/services/silverbullet.pid
    echo "[entrypoint] SilverBullet supervisor started with PID $SILVERBULLET_SUPERVISOR_PID"
}

# ============================================================================
# Browser IDE supervisor (REQ-IDE-001, REQ-IDE-002, REQ-IDE-003)
#
# Runs code-server on 127.0.0.1:13337 against the session's ~/workspace, reached
# from the Codeflare UI through the Worker proxy at /api/vscode/:sid/. It stays
# loopback-only; the Worker and container bearer chain are the auth boundary.
#
# WORKSPACE START: VS Code workspaces launch eagerly after init. Terminal
# workspaces keep the existing first-/api/vscode-request trigger, so sessions
# that never open the IDE pay no editor-process cost. Supervised by a restart
# loop like SilverBullet.
#
# SESSION ISOLATION: the browser retains /api/vscode/<SESSION_ID>, while the host
# strips only that exact prefix before code-server. --user-data-dir and the fixed
# extension inventory are container-local under $CODEFLARE_RUNTIME_ROOT/openvscode and
# /opt respectively. Only the
# bounded post-reap UI snapshot below crosses sessions; private openvscode function and
# environment names remain intentionally during this bounded migration.
# ============================================================================

# Process-tree cleanup helpers are top-level so both PID 1's shutdown path and
# each lazy Browser IDE supervisor generation use exactly the same TERM/wait/KILL
# behavior. Optional identity arguments prevent a stale pidfile from signaling a
# reused PID; a generation token also reaches detached Pi and Claude children.
walk_kill() {
    local sig="$1" root="$2"
    [[ "$root" =~ ^[0-9]+$ ]] || return 0
    local descendants
    descendants=$(pgrep -P "$root" 2>/dev/null || true)
    for child in $descendants; do
        walk_kill "$sig" "$child"
    done
    kill "-${sig}" "$root" 2>/dev/null || true
}

_process_start_time() {
    local pid="$1"
    [ -r "/proc/$pid/stat" ] || return 1
    awk '{print $22}' "/proc/$pid/stat" 2>/dev/null
}

_process_generation() {
    local pid="$1"
    [ -r "/proc/$pid/environ" ] || return 1
    tr '\000' '\n' < "/proc/$pid/environ" 2>/dev/null \
        | awk -F= '$1 == "CODEFLARE_OPENVSCODE_GENERATION" {sub(/^[^=]*=/, ""); print; exit}'
}

_process_group() {
    local pid="$1"
    ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' '
}

_openvscode_generation_members() {
    local generation="$1" proc pid
    [[ "$generation" =~ ^[A-Za-z0-9._:-]{1,128}$ ]] || return 0
    for proc in /proc/[0-9]*; do
        pid="${proc##*/}"
        [ "$(_process_generation "$pid" 2>/dev/null || true)" = "$generation" ] && printf '%s\n' "$pid"
    done
    return 0
}

_wait_then_kill_pid() {
    local pid="$1" grace="${OPENVSCODE_TERM_GRACE_SECONDS:-2}" ticks=0 max_ticks
    walk_kill TERM "$pid"
    max_ticks=$(awk -v seconds="$grace" 'BEGIN { ticks = int((seconds * 10) + 0.999); print ticks < 1 ? 1 : ticks }')
    while kill -0 "$pid" 2>/dev/null && [ "$ticks" -lt "$max_ticks" ]; do
        sleep 0.1
        ticks=$((ticks + 1))
    done
    kill -0 "$pid" 2>/dev/null && walk_kill KILL "$pid"
    return 0
}

_wait_then_kill_generation() {
    local generation="$1" grace="${OPENVSCODE_TERM_GRACE_SECONDS:-2}" pid ticks max_ticks members
    max_ticks=$(awk -v seconds="$grace" 'BEGIN { ticks = int((seconds * 10) + 0.999); print ticks < 1 ? 1 : ticks }')

    ticks=0
    while [ "$ticks" -lt "$max_ticks" ]; do
        members="$(_openvscode_generation_members "$generation")"
        [ -z "$members" ] && return 0
        for pid in $members; do
            kill -TERM "$pid" 2>/dev/null || true
        done
        sleep 0.1
        ticks=$((ticks + 1))
    done

    # Re-scan during the KILL phase as well. A TERM-ignoring member can fork
    # between snapshots; every inherited-token child must be gone before the
    # supervisor is allowed to start a replacement generation.
    ticks=0
    while [ "$ticks" -lt "$max_ticks" ]; do
        members="$(_openvscode_generation_members "$generation")"
        [ -z "$members" ] && return 0
        for pid in $members; do
            kill -KILL "$pid" 2>/dev/null || true
        done
        sleep 0.1
        ticks=$((ticks + 1))
    done
    members="$(_openvscode_generation_members "$generation")"
    [ -z "$members" ] && return 0
    echo "[openvscode] generation cleanup did not converge; refusing restart" >&2
    return 1
}

kill_pidfile_subtree() {
    local pidfile="$1" expected_pid="${2:-}" expected_start="${3:-}" expected_generation="${4:-}" expected_pgid="${5:-}"
    local pid stored_start stored_generation stored_pgid
    pid="$(awk 'NR == 1 {print; exit}' "$pidfile" 2>/dev/null || true)"
    stored_start="$(awk 'NR == 2 {print; exit}' "$pidfile" 2>/dev/null || true)"
    stored_generation="$(awk 'NR == 3 {print; exit}' "$pidfile" 2>/dev/null || true)"
    stored_pgid="$(awk 'NR == 4 {print; exit}' "$pidfile" 2>/dev/null || true)"
    [[ "$pid" =~ ^[0-9]+$ ]] || return 0
    [ -z "$expected_pid" ] || [ "$pid" = "$expected_pid" ] || return 0
    [ -n "$expected_start" ] || expected_start="$stored_start"
    [ -n "$expected_generation" ] || expected_generation="$stored_generation"
    [ -n "$expected_pgid" ] || expected_pgid="$stored_pgid"

    # A generation token is independently safe to sweep even when the recorded
    # leader exited, became a zombie, changed groups, or had its PID reused. The
    # scan signals only processes that still carry that exact unguessable token.
    if [ -n "$expected_generation" ]; then
        _wait_then_kill_generation "$expected_generation"
        return $?
    fi

    kill -0 "$pid" 2>/dev/null || return 0
    [ -z "$expected_start" ] || [ "$(_process_start_time "$pid" 2>/dev/null || true)" = "$expected_start" ] || return 0
    [ -z "$expected_pgid" ] || [ "$(_process_group "$pid" 2>/dev/null || true)" = "$expected_pgid" ] || return 0
    _wait_then_kill_pid "$pid"
}

# Gate: may the IDE launch yet? Requires a resolved session id (so the host can
# strip the exact public prefix) and completed init. VS Code workspaces then
# launch eagerly; Terminal (including absent/invalid values) retains the
# first-request trigger. Fail-safe: with no session id, never launch.
# REQ-IDE-003 AC1, REQ-IDE-002, REQ-IDE-053 AC1/AC2.
_openvscode_should_launch() {
    [ -n "${SESSION_ID:-}" ] \
        && [ -f "${CODEFLARE_INIT_FLAG_FILE:-$CODEFLARE_RUNTIME_ROOT/services/init-complete}" ] \
        && { [ "${CODEFLARE_SESSION_WORKSPACE:-terminal}" = "vscode" ] \
            || [ -f "${OPENVSCODE_REQUEST_TRIGGER:-$CODEFLARE_RUNTIME_ROOT/openvscode/requested}" ]; }
}

# Closed, non-executing IDE-agent classification. TAB_CONFIG continues to own
# terminal autostart under AD15; this helper only maps an exact tab-1 command to
# one of three fixed extension inventories. Malformed, duplicate, and ambiguous
# values fail closed. The legacy Claude default requires a Claude-enabled image.
# REQ-IDE-005 AC1.
_openvscode_agent_kind() {
    local claude_kind=none
    if coding_agent_is_selected claude-code; then claude_kind=claude; fi
    if [ "${TAB_CONFIG+x}" != "x" ]; then
        printf '%s' "$claude_kind"
        return 0
    fi

    local tab_one_command
    if ! tab_one_command=$(printf '%s' "$TAB_CONFIG" | jq -er '
        if type != "array" then error("TAB_CONFIG must be an array")
        elif any(.[]; type != "object" or (.id | type) != "string" or (.command | type) != "string") then error("invalid tab entry")
        elif ([.[].id] | length) != ([.[].id] | unique | length) then error("duplicate tab id")
        elif ([.[] | select(.id == "1")] | length) != 1 then error("tab 1 must be unique")
        else [.[] | select(.id == "1")][0].command
        end
    ' 2>/dev/null); then
        printf 'none'
        return 0
    fi

    case "$tab_one_command" in
        pi) printf 'pi' ;;
        claude|claude\ --dangerously-skip-permissions) printf '%s' "$claude_kind" ;;
        *) printf 'none' ;;
    esac
}

_openvscode_extensions_dir() {
    case "${1:-}" in
        pi) printf '/opt/codeflare/openvscode/extensions/pi' ;;
        claude) printf '/opt/codeflare/openvscode/extensions/claude' ;;
        *) printf '/opt/codeflare/openvscode/extensions/none' ;;
    esac
}

# Compose immutable image-owned extensions with real user extension directories
# in one per-container writable layer. Fixed identities are symlinked exactly
# once; a collision fails closed rather than replacing fixed package bytes.
# REQ-IDE-017 AC2.
_openvscode_seed_extension_layer() {
    local base_dir="$1" session_dir="$2" source name destination
    mkdir -p -- "$session_dir" || return 1
    for source in "$base_dir"/*; do
        [ -d "$source" ] || continue
        name="${source##*/}"
        destination="$session_dir/$name"
        if [ -L "$destination" ]; then
            [ "$(readlink -- "$destination")" = "$source" ] || {
                echo "[openvscode] fixed extension link collision: $name" >&2
                return 1
            }
        elif [ -e "$destination" ]; then
            echo "[openvscode] fixed extension directory collision: $name" >&2
            return 1
        else
            ln -s -- "$source" "$destination" || return 1
        fi
    done
}

# Seed Browser IDE User settings for EVERY agent kind before launch. The
# preparation helper retains its private OpenVSCode name and writes settings at
# <data-root>/data/User; code-server receives <data-root>/data as its exact
# --user-data-dir. A preparation failure fails closed. REQ-IDE-005, REQ-IDE-009.
_openvscode_prepare_agent() {
    /opt/codeflare/openvscode/claude/prepare-sidebar-config.sh "$2" "$1"
}

_openvscode_restore_ui_state() {
    python3 /opt/codeflare/openvscode/browser-ide-ui-state.py restore \
        --data-root "$1" \
        --snapshot "${OPENVSCODE_UI_STATE_PATH:-$HOME/.codeflare/ide-ui-state.json}" \
        --workspace "${OPENVSCODE_WORKSPACE:-$HOME/workspace}"
}

_openvscode_capture_ui_state() {
    python3 /opt/codeflare/openvscode/browser-ide-ui-state.py capture \
        --data-root "$1" \
        --snapshot "${OPENVSCODE_UI_STATE_PATH:-$HOME/.codeflare/ide-ui-state.json}" \
        --workspace "${OPENVSCODE_WORKSPACE:-$HOME/workspace}"
}

_openvscode_capture_extensions() {
    python3 /opt/codeflare/openvscode/browser-ide-extensions.py capture \
        --extensions-dir "$1" \
        --manifest "${CODEFLARE_IDE_EXTENSIONS_MANIFEST:-$HOME/.codeflare/ide-extensions.json}" \
        --policy /opt/codeflare/openvscode/extension-persistence-policy.json \
        --sync-pid-file "${CODEFLARE_SYNC_DAEMON_PIDFILE:-$CODEFLARE_RUNTIME_ROOT/sync/sync-daemon.pid}"
}

# Launch code-server once in the foreground (the retained private supervisor
# wraps this in a restart loop). The host strips the exact public session prefix,
# so code-server serves root paths on loopback. Its own auth is disabled only
# because the Worker + container bearer boundary already authenticated the
# request. Live editor state remains container-lifetime data under
# $CODEFLARE_RUNTIME_ROOT/openvscode; only the post-reap REQ-IDE-002 UI allowlist
# persists across containers. REQ-IDE-001/002/005/009/012.
_openvscode_launch_once() {
    local sidebar_agent base_extensions_dir extensions_dir data_dir
    local -a proposed_api_args=()
    sidebar_agent="$(_openvscode_agent_kind)"
    base_extensions_dir="$(_openvscode_extensions_dir "$sidebar_agent")"
    data_dir="${OPENVSCODE_DATA_DIR:-$CODEFLARE_RUNTIME_ROOT/openvscode/data}"
    extensions_dir="$data_dir/extensions"
    if ! _openvscode_seed_extension_layer "$base_extensions_dir" "$extensions_dir"; then
        echo "[openvscode] extension-layer preparation failed; refusing launch" >&2
        return 1
    fi
    _openvscode_restore_ui_state "$data_dir"
    if ! _openvscode_prepare_agent "$sidebar_agent" "$data_dir"; then
        echo "[openvscode] IDE settings preparation failed; refusing launch" >&2
        return 1
    fi
    if [ "$sidebar_agent" = "pi" ]; then
        proposed_api_args=(--enable-proposed-api codeflare.codeflare-agent-sidebar)
    fi

    CODEFLARE_SIDEBAR_AGENT="$sidebar_agent" \
    CODEFLARE_OPENVSCODE_EXTENSIONS_DIR="$extensions_dir" \
    CODEFLARE_IDE_EXTENSIONS_MANIFEST="${CODEFLARE_IDE_EXTENSIONS_MANIFEST:-$HOME/.codeflare/ide-extensions.json}" \
    CODEFLARE_SYNC_DAEMON_PIDFILE="${CODEFLARE_SYNC_DAEMON_PIDFILE:-$CODEFLARE_RUNTIME_ROOT/sync/sync-daemon.pid}" \
    exec "${OPENVSCODE_BIN:-/usr/local/bin/code-server}" \
        --bind-addr "127.0.0.1:${OPENVSCODE_PORT:-13337}" \
        --auth none \
        --disable-telemetry \
        --disable-update-check \
        --disable-proxy \
        --disable-getting-started-override \
        --disable-workspace-trust \
        --app-name Codeflare \
        --user-data-dir "$data_dir/data" \
        --extensions-dir "$extensions_dir" \
        "${proposed_api_args[@]}" \
        "${OPENVSCODE_WORKSPACE:-$HOME/workspace}"
}

# Supervisor loop: wait for the gate, launch each restart in a fresh process
# group, and reap every process carrying that generation token before replacing
# it. This reaches native Pi and official Claude descendants without sharing
# terminal state. REQ-IDE-003 AC4, REQ-IDE-008 AC4.
_openvscode_supervise_loop() {
    local generation_pidfile current_pid="" current_start="" current_generation="" current_pgid="" exit_code
    local data_dir="${OPENVSCODE_DATA_DIR:-$CODEFLARE_RUNTIME_ROOT/openvscode/data}"
    generation_pidfile="${OPENVSCODE_GENERATION_PIDFILE:-$CODEFLARE_RUNTIME_ROOT/openvscode/generation-${BASHPID}.pid}"

    _openvscode_cleanup_current_generation() {
        [ -n "$current_pid" ] || return 0
        if [ -s "$generation_pidfile" ]; then
            if ! kill_pidfile_subtree "$generation_pidfile" "$current_pid" "$current_start" "$current_generation" "$current_pgid"; then
                echo "[openvscode] managed descendants remain; supervisor is stopping" >&2
                return 1
            fi
        elif [ -n "$current_generation" ]; then
            if ! _wait_then_kill_generation "$current_generation"; then
                echo "[openvscode] managed descendants remain; supervisor is stopping" >&2
                return 1
            fi
        fi
        _openvscode_capture_ui_state "$data_dir"
        _openvscode_capture_extensions "$data_dir/extensions"
        rm -f "$generation_pidfile" "${generation_pidfile}.tmp"
        current_pid=""
        current_start=""
        current_generation=""
        current_pgid=""
    }
    trap '_openvscode_cleanup_current_generation' EXIT
    trap '_openvscode_cleanup_current_generation || exit 1; exit 0' TERM INT

    while true; do
        if ! _openvscode_should_launch; then
            sleep 2
            continue
        fi
        current_generation="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || printf '%s-%s-%s' "$SESSION_ID" "$$" "$RANDOM")"
        CODEFLARE_OPENVSCODE_GENERATION="$current_generation" \
            setsid bash -c '_openvscode_launch_once' openvscode-generation \
            >> $CODEFLARE_RUNTIME_ROOT/openvscode/openvscode.log 2>&1 &
        current_pid=$!
        current_start="$(_process_start_time "$current_pid")"
        current_pgid=""
        for _ in $(seq 1 20); do
            current_pgid="$(_process_group "$current_pid" 2>/dev/null || true)"
            [ "$current_pgid" = "$current_pid" ] && break
            kill -0 "$current_pid" 2>/dev/null || break
            sleep 0.01
        done
        (umask 077; printf '%s\n%s\n%s\n%s\n' "$current_pid" "$current_start" "$current_generation" "$current_pgid" > "${generation_pidfile}.tmp")
        mv -f "${generation_pidfile}.tmp" "$generation_pidfile"
        if wait "$current_pid"; then exit_code=0; else exit_code=$?; fi
        _openvscode_cleanup_current_generation || return 1
        echo "[openvscode] $(date '+%Y-%m-%d %H:%M:%S') exited (code $exit_code), restarting in 5s..." >> $CODEFLARE_RUNTIME_ROOT/openvscode/openvscode.log
        sleep 5
    done
}

start_openvscode_supervisor() {
    local OVSC_BIN="${OPENVSCODE_BIN:-/usr/local/bin/code-server}"

    if [ ! -x "$OVSC_BIN" ]; then
        echo "[entrypoint] WARNING: code-server not found at $OVSC_BIN; browser IDE unavailable" >&2
        return 0
    fi

    echo "[entrypoint] Arming Browser IDE supervisor (code-server, workspace launch gate)..."

    # setsid creates a new session + process group so the shutdown handler can
    # kill the supervisor AND its openvscode child in one kill_pidfile_subtree
    # walk (same reason as the SilverBullet supervisor). export -f makes the loop
    # helpers available inside the fresh non-interactive setsid bash.
    export OPENVSCODE_GENERATION_PIDFILE="${OPENVSCODE_GENERATION_PIDFILE:-$CODEFLARE_RUNTIME_ROOT/openvscode/generation.pid}"
    export -f walk_kill _process_start_time _process_generation _process_group _openvscode_generation_members _wait_then_kill_pid _wait_then_kill_generation kill_pidfile_subtree
    export -f coding_agent_is_selected _openvscode_should_launch _openvscode_agent_kind _openvscode_extensions_dir _openvscode_seed_extension_layer _openvscode_prepare_agent _openvscode_restore_ui_state _openvscode_capture_ui_state _openvscode_capture_extensions _openvscode_launch_once _openvscode_supervise_loop
    setsid bash -c '_openvscode_supervise_loop' openvscode-supervisor \
        >> $CODEFLARE_RUNTIME_ROOT/openvscode/openvscode.log 2>&1 &

    OPENVSCODE_SUPERVISOR_PID=$!
    echo "$OPENVSCODE_SUPERVISOR_PID" > $CODEFLARE_RUNTIME_ROOT/openvscode/supervisor.pid
    echo "[entrypoint] Browser IDE supervisor armed with PID $OPENVSCODE_SUPERVISOR_PID"
}

# ============================================================================
# Shutdown handler - final bisync on SIGTERM/SIGINT/EXIT
# ============================================================================
# Restricted sessions never initiate persistence from PID1. If the authenticated
# host already accepted an explicit upload, let its receipt leave `uploading`
# while the host process is still alive; expiry/object errors turn it unknown.
# No accepted/idle operation is started here and no ordinary bisync is reachable.
drain_operator_sync_shutdown() {
    local receipt_root="/home/user/.codeflare/operators"
    local started now receipt uploading
    started=$(date +%s)
    while true; do
        uploading=0
        shopt -s nullglob
        for receipt in "$receipt_root"/*/.codeflare/sync-receipts/*.json; do
            if grep -q '"status":"uploading"' "$receipt" 2>/dev/null; then
                uploading=1
                break
            fi
        done
        shopt -u nullglob
        [ "$uploading" -eq 0 ] && return 0
        now=$(date +%s)
        if [ $((now - started)) -ge 120 ]; then
            return 1
        fi
        sleep 0.2
    done
}

shutdown_handler() {
    local exit_status="${1:-0}"
    SHUTDOWN_STARTED_AT=$(date +%s)
    echo "[entrypoint] Received shutdown signal, performing final bisync..."

    # Kill background daemons via identity-aware PID files. The Browser IDE's
    # current generation goes first so its detached Pi/Claude children are
    # reaped before the supervisor itself is stopped.
    # Kill the background init subshell FIRST. It wraps establish_bisync_baseline
    # (up to 600s x 3 recovery attempts) plus every start_* call, and it is not a
    # pidfile — so a shutdown landing between this sweep and start_silverbullet /
    # start_openvscode used to find no pidfiles, then the surviving subshell
    # started those supervisors AFTER the sweep and they ran until SIGKILL,
    # competing with the final bisync for CPU and R2 bandwidth inside the 135s
    # budget. Killing it first closes the window rather than racing it.
    if [ -n "${BISYNC_INIT_PID:-}" ]; then
        walk_kill TERM "$BISYNC_INIT_PID"
    fi

    if [ "${CODEFLARE_TERMINAL_MODE:-classic}" = "herdr" ] \
        && [ -x /usr/local/bin/codeflare-herdr-terminal ] \
        && [ -n "${SESSION_ID:-}" ]; then
        /usr/local/bin/codeflare-herdr-terminal stop || true
    fi

    kill_pidfile_subtree $CODEFLARE_RUNTIME_ROOT/sync/sync-daemon.pid
    kill_pidfile_subtree $CODEFLARE_RUNTIME_ROOT/services/vault-monitor.pid
    kill_pidfile_subtree $CODEFLARE_RUNTIME_ROOT/services/silverbullet.pid
    kill_pidfile_subtree "${OPENVSCODE_GENERATION_PIDFILE:-$CODEFLARE_RUNTIME_ROOT/openvscode/generation.pid}"
    kill_pidfile_subtree $CODEFLARE_RUNTIME_ROOT/openvscode/supervisor.pid

    if [ "${CODEFLARE_OPERATOR_SESSION:-}" = "true" ]; then
        echo "[entrypoint] Restricted operator shutdown: draining accepted explicit upload only (no bisync)..."
        drain_operator_sync_shutdown \
            || echo "[entrypoint] WARNING: restricted explicit upload did not settle before shutdown"
        if [ -n "$TERMINAL_PID" ]; then
            kill "$TERMINAL_PID" 2>/dev/null || true
        fi
        SHUTDOWN_ELAPSED=$(( $(date +%s) - SHUTDOWN_STARTED_AT ))
        echo "[entrypoint] Shutdown complete (elapsed: ${SHUTDOWN_ELAPSED}s)"
        exit "$exit_status"
    fi

    # walk_kill only sends TERM; it does not reap. If the daemon's rclone bisync
    # is still alive when the final bisync starts, bisync_with_r2's stale-lock
    # clear sees a live `rclone bisync` (pgrep), leaves the .lck in place, and
    # rclone fast-fails with "prior lock file found" - losing the final sync and
    # up to one full cadence (AD56) of user work. Wait for it to go quiet.
    #
    # This wait happens BEFORE the watchdog below starts, so it is time added to
    # the shutdown budget, not taken from it. The watchdog is shortened by
    # however long we waited, keeping the total at 120s and preserving AD57's
    # 15s clean-exit buffer against the DO's 135s hard kill.
    QUIESCE_DECIS=0
    while pgrep -f "rclone bisync" >/dev/null 2>&1; do
        # Reserve the same 12s abort grace and 15s platform clean-exit buffer.
        # Expiry is failure, never permission to start a competing sync.
        if [ "$QUIESCE_DECIS" -ge 1080 ]; then
            echo "[entrypoint] ERROR: daemon bisync did not settle; refusing competing final sync"
            if [ -n "$TERMINAL_PID" ]; then
                kill "$TERMINAL_PID" 2>/dev/null || true
            fi
            if [ "$exit_status" -eq 0 ]; then exit_status=1; fi
            exit "$exit_status"
        fi
        sleep 0.1
        QUIESCE_DECIS=$((QUIESCE_DECIS + 1))
    done
    QUIESCE_SECS=$(( (QUIESCE_DECIS + 9) / 10 ))

    # Perform final bisync to R2 (only if baseline was established).
    # Wrap in a 120s watchdog so the DO's destroy() SIGKILL budget (135s,
    # set in src/container/index.ts) always lands AFTER we either
    # finished or gave up cleanly - never mid-write to R2.
    #
    # History: shutdown bisync had no timeout originally; the DO killed
    # after 25s and a long bisync of last-minute edits left R2 in a
    # partial state. The vault PR raised the chain to 60s/75s; the
    # 15-minute cadence change (AD56) raised it again to 120s/135s to
    # cover the worst-case 15-minute accumulation on the final bisync.
    # See AD57 for the budget rationale.
    echo "[entrypoint] Final bisync to R2 (120s budget)..."
    if [ -f $CODEFLARE_RUNTIME_ROOT/sync/bisync-initialized ]; then
        # Background bisync + watchdog that hard-kills at 120s. Cannot use
        # `timeout(1)` directly because bisync_with_r2 is a shell function;
        # timeout's bash -c child would not see it without `export -f` +
        # propagating every env var it reads.
        #
        # We need the watchdog to kill the rclone child too (not just the
        # subshell). `kill -TERM "$BISYNC_PID"` alone only signals the
        # wrapping subshell - rclone keeps running and the half-uploaded
        # files land in R2 anyway.
        #
        # bisync_with_r2 is a shell function that depends on multiple
        # global arrays (RCLONE_FILTERS) and helper functions, so we
        # cannot exec it under setsid via `bash -c` without recreating
        # the whole environment. Instead, we recursively walk the
        # descendant tree with pgrep at signal time. Two levels covers
        # rclone's typical depth (subshell -> bash -> rclone -> child).
        ( bisync_with_r2 ) &
        BISYNC_PID=$!
        # SIGTERM-then-SIGKILL grace pattern. 108s budget for normal bisync,
        # 12s additional after SIGTERM for rclone to flush + abort pending
        # multipart uploads cleanly (2s/10s was previously too tight - rclone
        # needs more headroom to avoid leaving partial uploads in R2, and the
        # 15-min cadence means a single final bisync can accumulate more
        # changes than under the old 60s cadence).
        # Total 120s, matching the budget the DO destroy() leaves us (135s
        # minus 15s clean-exit buffer). See AD57.
        kill_subtree() {
            local sig="$1" root="$2"
            [ -z "$root" ] && return 0
            local descendants
            descendants=$(pgrep -P "$root" 2>/dev/null)
            kill "-${sig}" "$root" 2>/dev/null
            for child in $descendants; do
                kill_subtree "$sig" "$child"
            done
        }
        ( sleep $(( 108 - QUIESCE_SECS ))
          kill_subtree TERM "$BISYNC_PID"
          sleep 12
          kill_subtree KILL "$BISYNC_PID"
        ) &
        WATCHDOG_PID=$!
        # A failed sync must reach classification and terminal cleanup under
        # set -e; stopping/reaping its watchdog can also return nonzero.
        BISYNC_RC=0
        wait "$BISYNC_PID" 2>/dev/null || BISYNC_RC=$?
        kill "$WATCHDOG_PID" 2>/dev/null || true
        wait "$WATCHDOG_PID" 2>/dev/null || true
        # Bash reports 143 (128 + SIGTERM) or 137 (128 + SIGKILL) when
        # the watchdog fired - surface that as a timeout in the log.
        if [ "$BISYNC_RC" -eq 0 ]; then
            echo "[entrypoint] Final bisync completed successfully"
        elif [ "$BISYNC_RC" -eq 143 ] || [ "$BISYNC_RC" -eq 137 ]; then
            echo "[entrypoint] Final bisync TIMED OUT after 120s - last writes may not have synced. Increase budget if this is frequent."
        else
            echo "[entrypoint] Final bisync failed with rc=$BISYNC_RC"
        fi
    else
        echo "[entrypoint] Skipping final bisync - baseline never established"
    fi

    # Kill child processes
    if [ -n "$TERMINAL_PID" ]; then
        kill "$TERMINAL_PID" 2>/dev/null || true
    fi

    SHUTDOWN_ELAPSED=$(( $(date +%s) - SHUTDOWN_STARTED_AT ))
    echo "[entrypoint] Shutdown complete (elapsed: ${SHUTDOWN_ELAPSED}s)"
    exit "$exit_status"
}

# Set up shutdown trap.
#
# Registering one function for a signal trap AND for EXIT runs it TWICE: bash's
# re-entry guard is per-trap, so the `exit` at the end of the handler fires the
# EXIT trap, which is the same function. That is not cosmetic here. Pass 1 runs
# the final bisync under the 108s+12s watchdog; if it hits the watchdog, rclone
# is SIGKILLed leaving a stale lock, and pass 2 — seeing $CODEFLARE_RUNTIME_ROOT/sync/bisync-initialized
# still present and no running rclone — clears the lock and starts a FRESH
# bisync at t=120s. The DO SIGKILLs at t=135s, i.e. mid-write to R2, which is
# precisely the state the 120/135 budget exists to prevent.
#
# The guard makes the second entry a no-op regardless of which trap fires first.
SHUTDOWN_RAN=0
shutdown_once() {
    local exit_status="${1:-0}"
    if [ "$SHUTDOWN_RAN" = "1" ]; then
        return 0
    fi
    SHUTDOWN_RAN=1
    shutdown_handler "$exit_status"
}
# Graceful signals exit successfully; EXIT must retain a fatal startup status.
trap 'shutdown_once 0' SIGTERM SIGINT
trap 'shutdown_once "$?"' EXIT

# ============================================================================
# Helper function to update sync status file (read by health server)
# ============================================================================
update_sync_status() {
    # Args: status, error (raw string or "null")
    # ts is the epoch-ms of this status change. The /internal/final-sync endpoint
    # polls it to tell the bisync it just triggered apart from a prior one: it
    # waits for a syncing->success transition whose ts is newer than its trigger
    # (REQ-SESSION-011 AC3). Monotonic because every status write re-stamps it.
    local status="$1" error_val="$2"
    if [ "$error_val" = "null" ]; then
        jq -n --arg status "$status" --arg userPath "$USER_HOME" \
            '{status: $status, error: null, userPath: $userPath, ts: (now * 1000 | floor)}' > $CODEFLARE_RUNTIME_ROOT/sync/sync-status.json
    else
        jq -n --arg status "$status" --arg error "$error_val" --arg userPath "$USER_HOME" \
            '{status: $status, error: $error, userPath: $userPath, ts: (now * 1000 | floor)}' > $CODEFLARE_RUNTIME_ROOT/sync/sync-status.json
    fi
}

# ============================================================================
# Configure tab auto-start in .bashrc
# ============================================================================
configure_tab_autostart() {
    BASHRC_FILE="$USER_HOME/.bashrc"
    BASH_PROFILE="$USER_HOME/.bash_profile"
    AUTOSTART_MARKER="# terminal-autostart"
    local classic_agent_kind="" classic_agent_state="" classic_agent_id="" classic_agent_launch=""
    local managed_pi_primary=0
    local classic_binding_dir classic_binding_file classic_binding_tmp configured_primary
    local classic_pi_state_script="${CLASSIC_PI_STATE_SCRIPT:-/opt/codeflare/pi-web/classic-session-state.mjs}"
    local interactive_pi
    printf -v interactive_pi '/bin/sh %q pi' "${classic_pi_state_script%/*}/interactive-priority.sh"

    # A Classic session owns one native Pi/Claude conversation UUID. The UUID is
    # created only after initial restore and is scoped by the immutable Codeflare
    # SESSION_ID, so a new Codeflare session starts empty while a stopped one
    # reopens its exact synced transcript. Herdr owns its equivalent reference.
    if [ "${CODEFLARE_TERMINAL_MODE:-classic}" != "herdr" ] \
        && [[ "${SESSION_ID:-}" =~ ^[a-z0-9]{8,24}$ ]]; then
        if [ -z "${TAB_CONFIG:-}" ]; then
            classic_agent_kind="claude"
        else
            configured_primary=$(printf '%s' "$TAB_CONFIG" | jq -er '
                [.[] | select(type == "object" and .id == "1" and (.command | type) == "string")]
                | if length == 1 then .[0].command else "" end
            ' 2>/dev/null || true)
            case "$configured_primary" in
                pi) classic_agent_kind="pi" ;;
                claude|claude\ --dangerously-skip-permissions) classic_agent_kind="claude" ;;
            esac
        fi

        # REQ-AGENT-272: the selected writer creates the native conversation.
        # A Chat-first boot must not allocate even a Classic CLI header or ID.
        if [ "$classic_agent_kind" = pi ] \
            && [[ "${CODEFLARE_PI_SURFACE:-}" =~ ^(chat|terminal)$ ]]; then
            managed_pi_primary=1
            if [ "${CODEFLARE_PI_SURFACE:-}" = chat ]; then
                classic_agent_kind=""
            fi
        fi

        if [ "$classic_agent_kind" = pi ]; then
            # The empty native file must exist before its ID is published.
            if ! node "$classic_pi_state_script" prepare "$USER_HOME" "$SESSION_ID"; then
                echo "[entrypoint] WARNING: could not prepare the Classic Pi transcript" >&2
            fi
            # Resolve again in the PTY: retention may have removed the saved
            # transcript since bootstrap. Pass an exact path, never an ID prefix
            # or a fuzzy lookup. Native Pi can still create at that path if
            # the file disappears after this check but before it opens.
            printf -v classic_agent_launch 'if classic_pi_path=$(node %q resume %q %q) && [ -f "$classic_pi_path" ]; then %s --session "$classic_pi_path"; else printf "%%s\\n" "Codeflare: saved Classic agent transcript is unavailable; start or resume it manually." >&2; fi' \
                "$classic_pi_state_script" "$USER_HOME" "$SESSION_ID" "$interactive_pi"
        elif [ "$classic_agent_kind" = claude ]; then
            classic_binding_dir="$USER_HOME/.codeflare/classic/sessions/cf-$SESSION_ID"
            classic_binding_file="$classic_binding_dir/agent-session-id"
            if [ -f "$classic_binding_file" ]; then
                classic_agent_id=$(cat "$classic_binding_file" 2>/dev/null || true)
                if [[ "$classic_agent_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] \
                    && find "$USER_HOME/.claude/projects" -type f -name "${classic_agent_id}.jsonl" -print -quit 2>/dev/null | grep -q .; then
                    classic_agent_state="resume"
                else
                    classic_agent_state="unavailable"
                fi
            else
                classic_agent_id=$(cat /proc/sys/kernel/random/uuid 2>/dev/null || true)
                if [[ "$classic_agent_id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]]; then
                    install -d -m 0700 "$classic_binding_dir"
                    classic_binding_tmp=$(mktemp "$classic_binding_dir/.agent-session-id.XXXXXX")
                    printf '%s\n' "$classic_agent_id" > "$classic_binding_tmp"
                    chmod 0600 "$classic_binding_tmp"
                    mv -f "$classic_binding_tmp" "$classic_binding_file"
                    classic_agent_state="fresh"
                fi
            fi
            case "$classic_agent_state" in
                fresh) classic_agent_launch="claude --dangerously-skip-permissions --session-id $classic_agent_id" ;;
                resume) classic_agent_launch="claude --dangerously-skip-permissions --resume $classic_agent_id" ;;
                unavailable) classic_agent_launch="printf '%s\\n' 'Codeflare: saved Classic agent transcript is unavailable; start or resume it manually.' >&2" ;;
            esac
        fi
    fi

    # Ensure .bash_profile sources .bashrc (for login shells)
    if [ ! -f "$BASH_PROFILE" ] || ! grep -q "source.*bashrc\|\..*bashrc" "$BASH_PROFILE" 2>/dev/null; then
        echo "[entrypoint] Creating .bash_profile to source .bashrc..."
        cat > "$BASH_PROFILE" << 'PROFILE_EOF'
# .bash_profile - source .bashrc for login shells
if [ -f "$HOME/.bashrc" ]; then
    source "$HOME/.bashrc"
fi
PROFILE_EOF
        echo "[entrypoint] .bash_profile created"
    fi

    # Check if already configured (safe now that .bashrc is excluded from R2 sync)
    if grep -q "$AUTOSTART_MARKER" "$BASHRC_FILE" 2>/dev/null; then
        echo "[entrypoint] Tab auto-start already configured in .bashrc"
        return 0
    fi

    echo "[entrypoint] Adding tab auto-start to .bashrc..."

    # Create .bashrc if it doesn't exist
    touch "$BASHRC_FILE"

    # If TAB_CONFIG is not set, fall back to original hardcoded behavior
    if [ -z "${TAB_CONFIG:-}" ]; then
        echo "[entrypoint] No TAB_CONFIG set, using default tab layout"
        cat >> "$BASHRC_FILE" << 'BASHRC_EOF'

# terminal-autostart
# Start different apps based on terminal tab ID:
# Tab 1: Claude Code
# Tab 2: htop (system monitor)
# Tab 3: yazi (file manager)
# Tab 4-6: Plain bash terminal in workspace
if [ -t 1 ] && [ -z "$TERMINAL_APP_STARTED" ]; then
    export TERMINAL_APP_STARTED=1
    export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"

    cd "$HOME/workspace" 2>/dev/null || cd "$HOME"

    # Skip autostart for manually created tabs (user clicked "+")
    if [ -n "$MANUAL_TAB" ]; then
        export TERMINAL_APP_STARTED=1
    else
    case "${TERMINAL_ID:-1}" in
        1)
            # Tab 1: Claude Code (official CLI)
            # IS_SANDBOX=1 allows --dangerously-skip-permissions as root
            # DISABLE_AUTOUPDATER controls whether the CLI auto-updates (Fast Start setting)
            __CODEFLARE_CLASSIC_AGENT_LAUNCH__
            # If claude exits, drop to bash (don't use exec so PTY survives)
            ;;
        2)
            # Tab 2: htop (system monitor)
            # Run in loop so it restarts after exit (e.g., pressing 'q')
            while true; do
                htop
                echo "htop exited. Press Enter to restart, or Ctrl+C for bash..."
                read -t 3 || true
            done
            ;;
        3)
            # Tab 3: yazi (file manager)
            # Run in loop so it restarts after exit (e.g., pressing 'q')
            while true; do
                yazi
                echo "yazi exited. Press Enter to restart, or Ctrl+C for bash..."
                read -t 3 || true
            done
            ;;
        *)
            # Tabs 4-6: Plain bash terminal
            # Just continue to normal bash prompt
            ;;
    esac
    fi
fi
BASHRC_EOF
        sed -i "s|__CODEFLARE_CLASSIC_AGENT_LAUNCH__|${classic_agent_launch:-claude --dangerously-skip-permissions}|" "$BASHRC_FILE"
    else
        echo "[entrypoint] TAB_CONFIG set, generating dynamic tab layout"

        # Start the .bashrc block
        cat >> "$BASHRC_FILE" << 'BASHRC_HEADER'

# terminal-autostart
# Dynamic tab layout from TAB_CONFIG env var
if [ -t 1 ] && [ -z "$TERMINAL_APP_STARTED" ]; then
    export TERMINAL_APP_STARTED=1
    export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"

    cd "$HOME/workspace" 2>/dev/null || cd "$HOME"

    # Skip autostart for manually created tabs (user clicked "+")
    if [ -z "$MANUAL_TAB" ]; then
    case "${TERMINAL_ID:-1}" in
BASHRC_HEADER

        # Parse TAB_CONFIG JSON and generate case entries
        # TAB_CONFIG format: [{"id":"1","command":"claude --dangerously-skip-permissions","label":"claude"},{"id":"2","command":"","label":"bash"},...]
        local tab_count
        tab_count=$(echo "$TAB_CONFIG" | jq -r 'length')

        for key in $(echo "$TAB_CONFIG" | jq -r '.[].id' | sort -n); do
            # Validate tab ID is a single digit 1-6 to prevent injection
            [[ "$key" =~ ^[1-6]$ ]] || continue

            local cmd
            cmd=$(echo "$TAB_CONFIG" | jq -r --arg id "$key" '.[] | select(.id == $id) | .command')

            case "$cmd" in
                claude\ --dangerously-skip-permissions|claude)
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # Claude Code (official CLI with sandbox permission bypass)
            ${classic_agent_launch:-claude --dangerously-skip-permissions}
            ;;
CASE_EOF
                    ;;
                htop|yazi|lazygit)
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # ${cmd} (TUI app with restart loop)
            while true; do
                ${cmd}
                echo "${cmd} exited. Press Enter to restart, or Ctrl+C for bash..."
                read -t 3 || true
            done
            ;;
CASE_EOF
                    ;;
                pi)
                    local pi_launch="$interactive_pi"
                    if [ "$key" = 1 ]; then
                        if [ "$managed_pi_primary" = 1 ]; then
                            # An explicit IDE terminal is not the primary writer.
                            printf -v pi_launch 'if [ "${CODEFLARE_IDE_SESSION_AGENT:-}" = 1 ]; then %s; else /usr/local/bin/codeflare-terminal-writer; fi' "$interactive_pi"
                        else
                            pi_launch="${classic_agent_launch:-$interactive_pi}"
                        fi
                    fi
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # Pi (bash stays as session leader for TTY stability)
            ${pi_launch}
            ;;
CASE_EOF
                    ;;
                codex|opencode|copilot*|agy|agy\ *)
                    if [ "$cmd" = "codex" ] && [ "${FAST_CLI_START:-true}" != "false" ]; then
                        cmd="codex --no-daemon"
                    fi
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # ${cmd} (bash stays as session leader for TTY stability)
            ${cmd}
            ;;
CASE_EOF
                    ;;
                bash|"")
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # Plain bash terminal
            ;;
CASE_EOF
                    ;;
                *)
                    echo "[entrypoint] WARNING: Unknown command in TAB_CONFIG: $cmd (tab $key), skipping"
                    cat >> "$BASHRC_FILE" << CASE_EOF
        ${key})
            # Unknown command: ${cmd} - falling back to bash
            ;;
CASE_EOF
                    ;;
            esac
        done

        # Close the case statement and if block
        cat >> "$BASHRC_FILE" << 'BASHRC_FOOTER'
        *)
            # Unconfigured tabs: plain bash
            ;;
    esac
    fi
fi
BASHRC_FOOTER
    fi

    echo "configured" > $CODEFLARE_RUNTIME_ROOT/services/claude-autostart-status.txt
    echo "[entrypoint] Tab auto-start configured"
    return 0
}

# ============================================================================
# Vault skeleton init (REQ-MEMORY-100, REQ-MEMORY-105)
# ============================================================================
# Idempotent on every boot. Creates the Vault/ skeleton if absent, copies
# preseeded SilverBullet config + (best-effort) Atlas plug from
# /opt/silverbullet-preseed/, preserves the canonical Vault graph,
# and initializes the vault-monitor two-marker filesystem state so the daemon
# (started later in this entrypoint) has sensible baselines.
#
# Also creates the persistent user folders Uploads/ and Temporary/ alongside
# the vault. All three folders bisync to R2 (see RCLONE_FILTERS_COMMON).
#
# Called after establish_bisync_baseline so we never overwrite R2-restored
# content with an empty skeleton on returning sessions.
# ============================================================================
init_user_vault() {
    local VAULT="$USER_HOME/Vault"
    local PRESEED_DIR=/opt/silverbullet-preseed
    local HOOK_CACHE="$USER_HOME/.cache/codeflare-hooks"

    # Always ensure hook cache dir exists (used by daemons + hooks below).
    mkdir -p "$HOOK_CACHE"

    # Persistent user folders. The Vault block below handles skeleton+preseed
    # for ~/Vault; these two are plain mkdir-p (no skeleton, no preseed) so
    # the user sees empty Uploads/ and Temporary/ folders ready to drop into.
    # Bisync filters in RCLONE_FILTERS_COMMON include both prefixes, so any
    # file dropped here round-trips to R2 and is visible in the storage panel.
    mkdir -p "$USER_HOME/Uploads" "$USER_HOME/Temporary"

    local VAULT_EXISTED_AT_BOOT=0
    if [ -d "$VAULT" ]; then
        VAULT_EXISTED_AT_BOOT=1
    else
        echo "[entrypoint] Initializing vault skeleton at $VAULT"
        mkdir -p "$VAULT"
    fi

    # Critical directories. Always mkdir -p on every boot so a user who
    # deletes Raw/Sessions/, Notes/, etc. cannot break the agent hooks
    # or SilverBullet on the next session start.
    mkdir -p "$VAULT/Raw/Sessions" "$VAULT/Raw/Pasted" "$VAULT/Raw/Graphs" "$VAULT/Notes" \
             "$VAULT/References" "$VAULT/graphify-out" "$VAULT/.silverbullet/_plug"

    # Create-if-missing page under Raw/Graphs/. User-editable index page
    # linking to the vault-graph.html sibling rendered by the vault-extract
    # subagent. Shipped so a fresh vault has a Graphs/ folder visible in
    # the treeview (treeview is page-driven; an empty directory does not
    # render). Never overwritten -- if the user edits or deletes the page
    # it stays deleted/edited. Global-graph HTML viz was dropped: the
    # unified graph is a 10k+ node corpus that renders as an unusable
    # hairball; structural queries via mcp__graphify__* are the real
    # interface, and the vault viz already covers the user-curated slice.
    if [ -f "$PRESEED_DIR/Raw/Graphs/Vault Graph.md" ] \
       && [ ! -f "$VAULT/Raw/Graphs/Vault Graph.md" ]; then
        cp "$PRESEED_DIR/Raw/Graphs/Vault Graph.md" "$VAULT/Raw/Graphs/Vault Graph.md"
        echo "[entrypoint] Seeded Raw/Graphs/Vault Graph.md"
    fi

    # Create-if-missing pages: the dashboard Index.md and its [[Notes]] /
    # [[References]] landing pages. Seeded only when absent, then left alone so
    # user edits/deletes stick. Index.md is deliberately NOT force-overwritten
    # from preseed (it is NOT in PRESEED_PAGES below): SilverBullet's editor
    # normalizes (re-serializes) Index.md on first open and autosaves it, so a
    # boot-time `cp` revert to preseed bytes fought that client save and produced
    # a perpetual "changed on both ends" sync conflict (Index.conflicted:*.md),
    # which kept the prewarm index queue hot so the Vault button never turned
    # green on a 2nd start. Seeding-if-missing lets the client's normalized copy
    # persist via R2 and reach a stable fixed point with no conflict.
    local LANDING
    for LANDING in Index.md Notes.md References.md; do
        if [ -f "$PRESEED_DIR/$LANDING" ] && [ ! -f "$VAULT/$LANDING" ]; then
            cp "$PRESEED_DIR/$LANDING" "$VAULT/$LANDING"
            echo "[entrypoint] Seeded $LANDING landing page"
        fi
    done

    # One-time cleanup: legacy "Global Graph.md" pages from earlier installs
    # link to a non-existent global-graph.html (404). Remove each stale artifact
    # independently whenever the preseed counterpart is absent: either sibling
    # may already have disappeared on an earlier boot or restore.
    if [ ! -f "$PRESEED_DIR/Raw/Graphs/Global Graph.md" ]; then
        local REMOVED_LEGACY_GRAPH=0
        if [ -f "$VAULT/Raw/Graphs/Global Graph.md" ]; then
            rm -f "$VAULT/Raw/Graphs/Global Graph.md" 2>/dev/null
            REMOVED_LEGACY_GRAPH=1
        fi
        if [ -f "$VAULT/Raw/Graphs/global-graph.html" ]; then
            rm -f "$VAULT/Raw/Graphs/global-graph.html" 2>/dev/null
            REMOVED_LEGACY_GRAPH=1
        fi
        if [ "$REMOVED_LEGACY_GRAPH" = "1" ]; then
            echo "[entrypoint] Removed legacy Raw/Graphs global graph artifact(s)"
        fi
    fi

    # Preseed-managed config pages. Always overwritten from preseed on every boot
    # so SilverBullet's config/styling cannot be permanently broken by file
    # deletion or by stale content surviving across preseed updates. These three
    # files are codeflare-authoritative, not user-editable, and -- unlike Index.md
    # -- are never opened in the editor, so they never generate a client-side save
    # and so never produce a sync conflict. User content lives in Notes/, Inbox/,
    # Journal/, Raw/Pasted/ (never touched by this block).
    local PRESEED_PAGES=(CONFIG.md README.md STYLES.md)
    local PAGE
    for PAGE in "${PRESEED_PAGES[@]}"; do
        if [ -f "$PRESEED_DIR/$PAGE" ] \
           && ! cmp -s "$PRESEED_DIR/$PAGE" "$VAULT/$PAGE" 2>/dev/null; then
            cp "$PRESEED_DIR/$PAGE" "$VAULT/$PAGE"
            echo "[entrypoint] Vault $PAGE synced from preseed"
        fi
        # Stamp the codeflare-authoritative page with the IMMUTABLE preseed source's
        # mtime on EVERY boot -- even when cmp-skip left the file untouched. The
        # image's preseed mtime is constant for a release, so the in-container
        # SilverBullet server reports an identical lastModified for these pages across
        # every session. Without this, a force-overwrite cp (or bisync) gives a
        # byte-identical page a fresh boot mtime; on a 2nd session that diverges from
        # the REQ-VAULT-023 persisted client sync snapshot, so SilverBullet's sync
        # engine sees the page "changed on secondary" on every ~3s editor watch-poll,
        # re-enqueues an index op each cycle, and delays the prewarm readiness gate. A
        # deterministic mtime keeps the persisted snapshot in agreement so the spurious
        # "changed on secondary" never fires (cold start is unaffected: its snapshot
        # is built fresh in-session). Index.md is exempt -- it is seeded-if-missing
        # above, not force-overwritten, because the editor saves it (see that block).
        if [ -f "$VAULT/$PAGE" ] && [ -f "$PRESEED_DIR/$PAGE" ]; then
            touch -r "$PRESEED_DIR/$PAGE" "$VAULT/$PAGE" 2>/dev/null || true
        fi
    done
    # (A preseed-page rewrite used to bump vault-extract.last so the next daemon
    # tick would not treat the agent cp as a user edit. That is obsolete under
    # content-hash detection: the four pages are excluded by vault-manifest.py,
    # and an unchanged page's bytes never register as a change regardless of mtime.)

    # SilverBullet bootstrap config + Atlas plug. Editor config is preseed-
    # authoritative; overwrites user hand-edits to .silverbullet/ on every
    # boot. Atlas plug is best-effort; absence falls back to graphify-out/
    # graph.html for visualisation.
    # .silverbullet/config.yaml is unread by SB 2.x (only env vars and the
    # space-lua block in CONFIG.md are honored). Remove any leftover from
    # earlier releases so it doesn't mislead future readers. Idempotent.
    rm -f "$VAULT/.silverbullet/config.yaml" 2>/dev/null
    if [ -f "$PRESEED_DIR/atlas.plug.js" ] \
       && ! cmp -s "$PRESEED_DIR/atlas.plug.js" "$VAULT/.silverbullet/_plug/atlas.plug.js" 2>/dev/null; then
        cp "$PRESEED_DIR/atlas.plug.js" "$VAULT/.silverbullet/_plug/atlas.plug.js"
    fi

    # Preseeded plugs land under Library/Codeflare/ (codeflare-managed
    # namespace, overwrite-on-boot). User plugs in other Library/ subdirs
    # are untouched. nullglob makes the loop a no-op when no plug files
    # match (instead of iterating the literal glob string).
    if [ -d "$PRESEED_DIR/plugs" ]; then
        mkdir -p "$VAULT/Library/Codeflare"
        local PLUG_FILE
        shopt -s nullglob
        for PLUG_FILE in "$PRESEED_DIR/plugs"/*/*.plug.js; do
            if ! cmp -s "$PLUG_FILE" "$VAULT/Library/Codeflare/$(basename "$PLUG_FILE")" 2>/dev/null; then
                cp "$PLUG_FILE" "$VAULT/Library/Codeflare/"
                echo "[entrypoint] Preseeded plug synced: $(basename "$PLUG_FILE")"
            fi
        done
        shopt -u nullglob
    fi

    # Vault .graphifyignore (codeflare-authoritative, overwrite-on-boot). Without
    # it the minified SilverBullet plug bundles under Library/Codeflare/
    # (silverbullet-pdf.plug.js, 2.5 MB) get mis-parsed by graphify's AST
    # extractor into a god-node that dominates the unified global graph. The
    # vault-extract subagent and the boot-time global-add below both read this
    # file (graphify prefers .graphifyignore over .gitignore), so the plug
    # bundles are excluded from extraction everywhere the vault is ingested.
    if [ -f "$PRESEED_DIR/.graphifyignore" ] \
       && ! cmp -s "$PRESEED_DIR/.graphifyignore" "$VAULT/.graphifyignore" 2>/dev/null; then
        cp "$PRESEED_DIR/.graphifyignore" "$VAULT/.graphifyignore"
        echo "[entrypoint] Vault .graphifyignore synced from preseed"
    fi

    # vault-extract.last / vault-monitor.tick are ephemeral within-session
    # dedup + heartbeat markers (seed-if-absent so a mid-session restart doesn't
    # lose them). They are NO LONGER the change-detection source of truth — that
    # is the content-hash manifest below. Their mtimes only anchor the hook's
    # vars-staleness guard, which compares sibling ephemeral files.
    [ -f "$HOOK_CACHE/vault-extract.last" ] || touch "$HOOK_CACHE/vault-extract.last"
    [ -f "$HOOK_CACHE/vault-monitor.tick" ] || touch "$HOOK_CACHE/vault-monitor.tick"

    # Baseline only before the durable initialization record exists. The record
    # is R2-allow-listed beside the manifest and contains one byte-plus-newline so
    # rclone's --min-size 1B policy persists it. A returning Vault whose manifest
    # is missing or corrupt must remain full-delta eligible; rebuilding a baseline
    # from current bytes would silently mark unextracted edits as processed.
    local MANIFEST_FILE="$VAULT/graphify-out/vault-extract-manifest.json"
    local INITIALIZED_FILE="$VAULT/graphify-out/vault-extract-initialized"
    local MANIFEST_SCRIPT="$PLUGIN_DIR/codeflare-vault/scripts/vault-manifest.py"
    if [ ! -f "$INITIALIZED_FILE" ]; then
        if [ -f "$MANIFEST_FILE" ] || [ "$VAULT_EXISTED_AT_BOOT" = "1" ]; then
            # Migration-safe: a Vault restored from an older release may not yet
            # carry this new marker. Never baseline an already-existing Vault;
            # if its manifest is absent, empty high-water state preserves every
            # file as a full-delta candidate.
            printf '1\n' > "$INITIALIZED_FILE"
            echo "[entrypoint] Vault-extract durable initialization state recorded"
        elif [ -f "$MANIFEST_SCRIPT" ]; then
            if python3 "$MANIFEST_SCRIPT" commit "$VAULT" "$MANIFEST_FILE" 2>/dev/null; then
                printf '1\n' > "$INITIALIZED_FILE"
                echo "[entrypoint] Vault-extract manifest baselined (first initialization)"
            else
                echo "[entrypoint] Vault-extract manifest baseline deferred"
            fi
        fi
    elif [ ! -f "$MANIFEST_FILE" ]; then
        echo "[entrypoint] WARNING: initialized Vault manifest missing after restore; preserving full-delta eligibility"
    fi
}

# ============================================================================
# MAIN EXECUTION
# ============================================================================

# A previous boot cannot authorize this boot's prewarm or final sync.
rm -f "$CODEFLARE_RUNTIME_ROOT/services/r2-restore-complete" "$SYNC_RUNTIME_DIR/bisync-initialized"
# Startup without R2 configuration remains supported.
if create_rclone_config; then
    RCLONE_CONFIG_RESULT=0
elif [ -n "${R2_BUCKET_NAME:-}" ] && [ -n "${R2_ENDPOINT:-}" ] \
    && [ -n "${R2_ACCESS_KEY_ID:-}" ] && [ -n "${R2_SECRET_ACCESS_KEY:-}" ]; then
    echo "[entrypoint] ERROR: required R2 configuration failed; workspace startup blocked" >&2
    exit 1
else
    RCLONE_CONFIG_RESULT=1
fi

# Initialize sync log
init_sync_log

# ============================================================================
# Start terminal server EARLY so port 8080 binds before Cloudflare's container
# port-wait timeout (~10-15s) elapses. The server will not begin PTY pre-warm
# until $CODEFLARE_RUNTIME_ROOT/services/init-complete is written at the end of this script —
# this preserves the existing readiness contract (loading screen still waits
# for sync + prewarm) while moving the slow init work off the port-wait path.
# ============================================================================
export CODEFLARE_INIT_FLAG_FILE=$CODEFLARE_RUNTIME_ROOT/services/init-complete
unset CODEFLARE_R2_RESTORE_FLAG_FILE
if [ "$RCLONE_CONFIG_RESULT" -eq 0 ] && [ "${CODEFLARE_OPERATOR_SESSION:-}" != true ]; then
    export CODEFLARE_R2_RESTORE_FLAG_FILE="$CODEFLARE_RUNTIME_ROOT/services/r2-restore-complete"
fi
export CODEFLARE_POLICY_STATUS_FILE=$CODEFLARE_RUNTIME_ROOT/services/managed-policy-status
rm -f "$CODEFLARE_INIT_FLAG_FILE" "$CODEFLARE_POLICY_STATUS_FILE" "$SYNC_RUNTIME_DIR/hermes-ready" \
    "$SYNC_RUNTIME_DIR/hermes-restore-verified" "$SYNC_RUNTIME_DIR/hermes-restore-synced" "$SYNC_RUNTIME_DIR/hermes-disabled-at-startup" \
    "$SYNC_RUNTIME_DIR/sync-daemon.pid"

# REQ-GITHUB-015 AC1: gates the /health workspace repository inventory so a
# repository the restore below has not yet recreated is never reported as
# absent-and-therefore-untracked. Published once the clone loop finishes.
export CODEFLARE_CLONE_RESTORE_FLAG_FILE=$CODEFLARE_RUNTIME_ROOT/services/clone-restore-complete
rm -f "$CODEFLARE_CLONE_RESTORE_FLAG_FILE" "$CODEFLARE_CLONE_RESTORE_FLAG_FILE.running"

CF_CA_SRC="/etc/cloudflare/certs/cloudflare-containers-ca.crt"
install_enterprise_system_ca() {
    cp "$CF_CA_SRC" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt 2>/dev/null \
        && update-ca-certificates >/dev/null 2>&1
}

export_enterprise_ca_environment() {
    export NODE_EXTRA_CA_CERTS="$CF_CA_SRC"
    export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
    export REQUESTS_CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt"
}

# A retry only serves the existing private merge operation. No workspace
# restore, bisync daemon, editor or terminal is started for this runtime.
if { [ "${ENTERPRISE_MODE:-}" = active ] || [ "${CODEFLARE_HERMES_CONSOLIDATION:-}" = active ]; } && [ -n "${CODEFLARE_HERMES_RETRY_SOURCE_GENERATION:-}${CODEFLARE_HERMES_RETRY_SNAPSHOT:-}" ]; then
    cd /app/host || exit 1
    if [ -f "$CF_CA_SRC" ]; then
        # Node's extra CA does not cover the rclone subprocess.
        install_enterprise_system_ca \
            || echo "[entrypoint] WARNING: could not install containers CA before Hermes Retry; strict-egress sync may fail TLS"
        export_enterprise_ca_environment
    fi
    export HOME="$USER_HOME" TERMINAL_PORT=8080
    exec node dist/server.js
fi

if [ "${CODEFLARE_OPERATOR_SESSION:-}" != true ]; then
    rm -f -- "$CODEFLARE_RUNTIME_ROOT/services/workspace-ready"
fi
echo "[entrypoint] Starting terminal server on port 8080..."
(
    cd /app/host || exit 1
    # PTYs and Pi Web's non-shell children inherit this environment. The
    # mounted CA is also used by OAuth interception outside Enterprise mode.
    if [ -f "$CF_CA_SRC" ]; then
        export_enterprise_ca_environment
    fi
    HOME="$USER_HOME" TERMINAL_PORT=8080 \
        CODEFLARE_INIT_FLAG_FILE="$CODEFLARE_INIT_FLAG_FILE" \
        CODEFLARE_CLONE_RESTORE_FLAG_FILE="$CODEFLARE_CLONE_RESTORE_FLAG_FILE" \
        node dist/server.js
) &
TERMINAL_PID=$!
echo "$TERMINAL_PID" > $CODEFLARE_RUNTIME_ROOT/services/terminal.pid
echo "[entrypoint] Terminal server started with PID $TERMINAL_PID (prewarm gated on $CODEFLARE_INIT_FLAG_FILE)"

# Probe port 8080 (not just kill -0): a live node process that hasn't reached
# server.listen() yet would pass the old check but fail Cloudflare's port-wait.
# /health is auth-exempt (host/src/server.ts authExemptPaths), so this works
# before CONTAINER_AUTH_TOKEN is wired up. Poll up to 5s; fail-open if not
# bound (host server may still come up while the rest of init runs).
probe_terminal_port() {
    for _ in {1..10}; do
        if curl -fsS -o /dev/null --max-time 1 http://127.0.0.1:8080/health 2>/dev/null; then
            echo "[entrypoint] Terminal server is listening on port 8080"
            return 0
        fi
        sleep 0.5
    done
    if kill -0 "$TERMINAL_PID" 2>/dev/null; then
        echo "[entrypoint] WARNING: Terminal server alive (PID $TERMINAL_PID) but port 8080 not bound after 5s"
    else
        echo "[entrypoint] WARNING: Terminal server process died before binding port 8080!"
    fi
    return 1
}

# For managed Pi the loopback probe can sleep while PID 1 validates the
# deployment and installs R2 trust. Operators need its result synchronously.
PORT_BOUND=0
port_probe_pid=
if [[ ${CODEFLARE_PI_SURFACE:-} =~ ^(chat|terminal)$ && ${CODEFLARE_OPERATOR_SESSION:-} != true
      && $RCLONE_CONFIG_RESULT == 0 ]]; then
    probe_terminal_port &
    port_probe_pid=$!
elif probe_terminal_port; then
    PORT_BOUND=1
fi

restore_operator_attachments() {
    [ -n "${CODEFLARE_OPERATOR_ATTACHMENTS:-}" ] || return 0
    if [ "${PORT_BOUND:-0}" -ne 1 ]; then
        echo "[entrypoint] Operator attachment restore requires a bound terminal port" >&2
        return 1
    fi
    if [ "$RCLONE_CONFIG_RESULT" -ne 0 ]; then
        echo "[entrypoint] Operator attachment restore requires R2 configuration" >&2
        return 1
    fi
    node /opt/codeflare/scripts/restore-operator-attachments.mjs
}

# Restricted startup invokes attachment restoration after this confirmed bind
# and before it writes the readiness flag.

# ============================================================================
# R2 SYNC STARTUP
# ============================================================================
# Note: Claude Code consent is pre-accepted via bypassPermissionsModeAccepted in .claude.json.

run_initial_r2_restore() {
    enterprise_ca_installed_before_restore=false
    # Validate explicit deployment selection before any restore or baseline can
    # reintroduce disabled-agent content.
    validate_coding_agent_selection || return 1
    if [ $RCLONE_CONFIG_RESULT -eq 0 ]; then
        # REQ-ENTERPRISE-016: under strict Gateway egress the container's rclone egress is
        # TLS-terminated by the platform with the Cloudflare containers CA. Install that CA
        # into the system trust store BEFORE the initial R2 sync forks, so rclone (Go; reads
        # the system bundle at handshake) trusts the intercepted connection. Without this the
        # first sync ("Syncing…") fails the TLS handshake. The later Enterprise block
        # verifies the trust store and wires the agent env/.bashrc.
        if [ "${ENTERPRISE_MODE:-}" = "active" ] || [ -n "${CODEFLARE_HERMES_UPLOAD_ENDPOINT:-}" ]; then
            if [ -f "$CF_CA_SRC" ]; then
                cp "$CF_CA_SRC" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt 2>/dev/null \
                    && update-ca-certificates >/dev/null 2>&1 \
                    && enterprise_ca_installed_before_restore=true \
                    && echo "[entrypoint] Containers CA installed before R2 sync (rclone trusts intercepted TLS)" \
                    || echo "[entrypoint] WARNING: could not install containers CA before R2 sync; strict-egress sync may fail TLS"
            fi
        fi

        # Keep the probe's existing warning-only timeout and finish it before
        # touching the restored profile or starting the restore deadline.
        if [ -n "${port_probe_pid:-}" ]; then wait "$port_probe_pid" || true; fi

        # REQ-STOR-017 / AD90: in Governed Mode, lay down the image-baked agent seed locally
        # BEFORE the initial sync so --checksum can skip the unchanged seed files. Synchronous
        # (must finish before the sync starts). No-op outside Governed Mode.
        lay_down_agent_seed_preseed

        # Step 1: One-way sync FROM R2 to restore user data (credentials, plugins, etc.)
        update_sync_status "syncing" "null"
        HERMES_RESTORE_DEADLINE=$((SECONDS + 120))
        initial_sync_from_r2 &
        SYNC_PID=$!
        echo "[entrypoint] R2 sync started in background (PID $SYNC_PID)"

        # Wait for R2 sync to complete (needed before bisync baseline)
        # Use && / || to prevent set -e from killing the script on non-zero exit
        wait $SYNC_PID && STEP1_RESULT=0 || STEP1_RESULT=$?

        if [ "$STEP1_RESULT" -ne 0 ]; then
            update_sync_status "failed" "${SYNC_ERROR:-Restore incomplete}"
            echo "[entrypoint] ERROR: required R2 restore did not complete; workspace startup blocked" >&2
            return "$STEP1_RESULT"
        fi
        mkdir -p "$USER_WORKSPACE"
        if [ -n "${CODEFLARE_R2_RESTORE_FLAG_FILE:-}" ]; then
            touch "$CODEFLARE_R2_RESTORE_FLAG_FILE" || return 1
        fi
        update_sync_status "success" "null"
    else
        update_sync_status "skipped" "$SYNC_ERROR"
    fi
}

run_post_restore_startup() {
configure_pi_smart_compact_defaults() {
    local source="${PI_WARM_EXTENSIONS_DIR:-/opt/codeflare/pi-agent/extensions}/00-smart-compact-config.ts"
    node --input-type=module - "$source" "$USER_HOME/.pi/agent" <<'NODE'
import { pathToFileURL } from 'node:url';
try {
  const { configureSmartCompact } = await import(pathToFileURL(process.argv[2]).href);
  if (!configureSmartCompact(process.argv[3], true)) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
NODE
}

configure_pi_goal_defaults() {
    local goal_config="$USER_HOME/.pi/agent/pi-goal.json"
    PI_GOAL_STARTUP_CONFIG="$goal_config" node --input-type=commonjs <<'NODE'
const { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');

const settingsPath = process.env.PI_GOAL_STARTUP_CONFIG;
const hasOwn = (value, key) => Object.hasOwn(value, key);
const ownRecord = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const validContinuationLimit = (value) =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);

function validSettings(value) {
  if (!ownRecord(value)) return false;
  if (
    hasOwn(value, 'toolVisibility') &&
    value.toolVisibility !== 'always' &&
    value.toolVisibility !== 'after-first-goal'
  ) return false;
  if (hasOwn(value, 'retryUsageLimits') && typeof value.retryUsageLimits !== 'boolean') return false;

  if (hasOwn(value, 'experimental')) {
    const experimental = ownRecord(value.experimental);
    if (!experimental || (hasOwn(experimental, 'goals') && typeof experimental.goals !== 'boolean')) {
      return false;
    }
  }
  if (hasOwn(value, 'rpc')) {
    const rpc = ownRecord(value.rpc);
    if (!rpc || (hasOwn(rpc, 'enabled') && typeof rpc.enabled !== 'boolean')) return false;
  }
  if (hasOwn(value, 'continuationLimits')) {
    const limits = ownRecord(value.continuationLimits);
    if (!limits) return false;
    if (hasOwn(limits, 'automaticTurns') && !validContinuationLimit(limits.automaticTurns)) {
      return false;
    }
    if (hasOwn(limits, 'noProgressTurns') && !validContinuationLimit(limits.noProgressTurns)) {
      return false;
    }
    if (
      hasOwn(limits, 'minIntervalMs') &&
      !(typeof limits.minIntervalMs === 'number' &&
        Number.isSafeInteger(limits.minIntervalMs) &&
        limits.minIntervalMs >= 0)
    ) return false;
  }
  return true;
} // validSettings

function configure() {
  let settings = {};
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      settings = {};
    } else {
      return;
    }
  }
  if (!validSettings(settings)) return;

  const limits = ownRecord(settings.continuationLimits) ?? {};
  const missingVisibility = !hasOwn(settings, 'toolVisibility');
  const missingAutomaticTurns = !hasOwn(limits, 'automaticTurns');
  // Migrate the former managed delay to the requested three minutes.
  const minIntervalMs = limits.minIntervalMs === 300_000 ? 180_000 : Math.max(180_000, limits.minIntervalMs ?? 0);
  const needsMinInterval = limits.minIntervalMs !== minIntervalMs;
  const needsStallLimit = limits.noProgressTurns !== 5;
  if (!missingVisibility && !missingAutomaticTurns && !needsMinInterval && !needsStallLimit) return;

  const nextLimits = {
    ...limits,
    ...(missingAutomaticTurns ? { automaticTurns: null } : {}),
    noProgressTurns: 5,
    minIntervalMs,
  };
  const nextSettings = {
    ...settings,
    ...(missingVisibility ? { toolVisibility: 'after-first-goal' } : {}),
    continuationLimits: nextLimits,
  };

  mkdirSync(dirname(settingsPath), { recursive: true });
  const temporaryPath = `${settingsPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(nextSettings, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporaryPath, settingsPath);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
  console.log('[entrypoint] Pi Goal startup defaults configured');
} // configure

configure();
NODE
}

configure_pi_plan_mode() {
    local plan_config="$USER_HOME/.pi/agent/pi-plan-mode.json"
    PI_PLAN_MODE_STARTUP_CONFIG="$plan_config" node --input-type=commonjs <<'NODE'
const { mkdirSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');

const settingsPath = process.env.PI_PLAN_MODE_STARTUP_CONFIG;
const settings = {
  thinkingLevel: 'inherit',
  implementationPlanRetention: 'keep',
  defaultPlanTools: [
    'bash',
    'find',
    'grep',
    'ls',
    'read',
    'browser_content',
    'browser_markdown',
    'browser_scrape',
    'fetch_content',
    'get_search_content',
    'source_check',
    'web_search',
    'ctx_index',
    'ctx_search',
    'graphify_explain',
    'graphify_path',
    'graphify_query',
  ],
};

mkdirSync(dirname(settingsPath), { recursive: true });
const temporaryPath = `${settingsPath}.${process.pid}.tmp`;
try {
  writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx' });
  renameSync(temporaryPath, settingsPath);
} finally {
  rmSync(temporaryPath, { force: true });
} // try
console.log('[entrypoint] Pi Plan Mode policy configured');
NODE
}

# REQ-MEM-035/041: prepare the admitted native store after restore and before
# foreground Pi. The current image opens only the direct layout.
configure_pi_hermes_memory() {
    [ "${SESSION_MODE:-default}" = "advanced" ] || return 0
    local memory_home="${1:-$USER_HOME}"
    python3 - "$memory_home" "${SESSION_ID:-}" "${2:-prepare}" "${REMOTE_CURATION_ACTIVE:-false}" \
        "${CODEFLARE_HERMES_PERSISTENCE:-}" "$CODEFLARE_RUNTIME_ROOT/sync/hermes-ready" \
        "${PI_WARM_EXTENSIONS_DIR:-/opt/codeflare/pi-agent/extensions}/hermes-memory-runtime.ts" \
        "${CODEFLARE_HERMES_GENERATION:-}" "${R2_BUCKET_NAME:-}" <<'PY'
import hashlib, json, os, re, stat, sys, tempfile, shutil
from pathlib import Path

home = Path(os.path.abspath(sys.argv[1]))
session, phase, remote, persistence = sys.argv[2:6]
ready, image_adapter = map(Path, sys.argv[6:8])
generation, bucket = sys.argv[8:10]
local_generation = ready.with_name('hermes-generation')
agent = home / '.pi/agent'
vault = home / 'Vault/Memory'
evidence = vault / 'Sessions' / session
marker = evidence / 'session-id'
baseline = evidence / 'baseline.json'
legacy_pending = evidence / '.legacy-baseline-pending'
consolidation_enabled = (os.environ.get('ENTERPRISE_MODE') == 'active'
                         or os.environ.get('CODEFLARE_HERMES_CONSOLIDATION') == 'active')
checkpoint = evidence / 'checkpoint.json'
cache = home / '.cache/pi-hermes-memory'
work = cache / 'working'
base_path = work / 'base.json'
session_path = work / 'session-id'
config_path = agent / 'hermes-memory-config.json'
project = agent / 'hermes-project-memory'
consolidation = agent / 'pi-hermes-memory/.consolidation-locks'
paths = {'USER.md': 'global/USER.md', 'MEMORY.md': 'global/MEMORY.md', 'failures.md': 'global/failures.md',
         'Projects/workspace/MEMORY.md': 'Projects/workspace/MEMORY.md'}
legacy_import = (persistence == 'existing' and consolidation_enabled
                 and os.environ.get('ENTERPRISE_MODE') != 'active'
                 and os.environ.get('CODEFLARE_HERMES_PRE_BASELINE_STORE') == '1')
empty_baseline = {rel: '' for rel in paths.values()}

def kind(path, predicate, required=False):
    try:
        if not predicate(path.lstat().st_mode):
            raise ValueError('unexpected memory path type')
        return True
    except FileNotFoundError:
        if required:
            raise
        return False

def direct_directory(path):
    current = home
    kind(current, stat.S_ISDIR, required=True)
    for segment in path.relative_to(home).parts:
        current = current / segment
        kind(current, stat.S_ISDIR)

def read(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as handle:
        opened = os.fstat(handle.fileno())
        if not stat.S_ISREG(opened.st_mode):
            raise ValueError('not a regular file')
        content = handle.read()
        if signature(opened) != signature(path.lstat()):
            raise ValueError('memory file changed during read')
        return content.decode('utf-8')

def signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

def snapshot(root, mapping):
    files = {name: root / rel for name, rel in mapping.items()}
    signatures = {name: signature(path.lstat()) for name, path in files.items()}
    data = {name: read(path) for name, path in files.items()}
    if any(signature(path.lstat()) != signatures[name] for name, path in files.items()):
        raise ValueError('memory changed during checkpoint')
    return data

def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode() + b'\n'

def atomic(path, value, staging, preserve_predecessor=False):
    data = encode(value)
    existed = kind(path, stat.S_ISREG)
    if existed and read(path).encode() == data:
        return
    fd, tmp = tempfile.mkstemp(dir=staging)
    committed = False
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        backup = Path(tmp + '.prior')
        try:
            if preserve_predecessor and existed:
                os.link(path, backup, follow_symlinks=False)
            try:
                os.replace(tmp, path)
            except OSError:
                backup.unlink(missing_ok=True)
                raise
            try:
                os.fsync(fd)
            except OSError:
                if preserve_predecessor:
                    try:
                        if existed:
                            os.replace(backup, path)
                        else:
                            path.unlink()
                        os.fsync(fd)
                    except OSError:
                        recovery = backup.name if backup.exists() else 'canonical checkpoint; durability unconfirmed'
                        print(f'[entrypoint] Hermes checkpoint rollback incomplete ({recovery})', file=sys.stderr)
                        raise
                raise
            committed = True
            if preserve_predecessor:
                # Staging cleanup is not part of publication once it commits.
                try:
                    backup.unlink(missing_ok=True)
                except OSError:
                    print('[entrypoint] Hermes checkpoint staging cleanup incomplete', file=sys.stderr)
        finally:
            try:
                os.close(fd)
            except OSError:
                if not (preserve_predecessor and committed):
                    raise
                print('[entrypoint] Hermes checkpoint staging cleanup incomplete', file=sys.stderr)
    finally:
        if not committed:
            Path(tmp).unlink(missing_ok=True)

def valid_stores(value):
    return isinstance(value, dict) and value.keys() == paths.keys() and all(isinstance(text, str) for text in value.values())

def load(path, checkpoint=False):
    value = json.loads(read(path))
    if (not isinstance(value, dict) or value.get('sessionId') != session or value.get('version') != 1
        or not valid_stores(value.get('base'))):
        raise ValueError('invalid session memory descriptor')
    if checkpoint and (not valid_stores(value.get('current'))
        or value.get('sha256') != hashlib.sha256(encode({'base': value['base'], 'current': value['current']})).hexdigest()):
        raise ValueError('invalid checkpoint content')
    return value

def write_config(global_dir):
    config = {'memoryCharLimit': 5000, 'userCharLimit': 5000, 'projectCharLimit': 5000,
        'nudgeInterval': 10, 'nudgeToolCalls': 15, 'flushMinTurns': 1,
        'reviewEnabled': True, 'correctionDetection': True, 'flushOnCompact': True, 'flushOnShutdown': True,
        'memoryOverflowStrategy': 'reject', 'autoConsolidate': False,
        'consolidationChunking': True, 'sessionRetentionDays': 1}
    config.update({'memoryDir': str(global_dir), 'projectsMemoryDir': 'hermes-project-memory',
        'memoryMode': 'policy-only', 'lazyInitialization': True, 'skillsEnabled': True,
        'standingInstructionsEnabled': False, 'reviewRecentMessages': 20,
        'userMessageCustomTypes': [],
        'flushRecentMessages': 20, 'sessionIndexExclude': ['*']})
    atomic(config_path, config, agent)

def adapter_layout():
    adapter = agent / 'extensions/hermes-memory-runtime.ts'
    direct_directory(adapter.parent)
    data = read(adapter).encode()
    if persistence in ('new', 'existing') and data == read(image_adapter).encode():
        return 'direct'
    raise ValueError('Hermes adapter is not compatible with the admission')


def legacy_project_link():
    return project.is_symlink() and Path(os.path.abspath(project.parent / os.readlink(project))) in (
        vault / 'Projects', work / 'Projects')


def check_direct(required):
    for path in (evidence / 'global', evidence / 'Projects/workspace'):
        direct_directory(path)
    for path in [marker, *(evidence / name for name in paths.values())]:
        if kind(path, stat.S_ISREG, required) and path.lstat().st_nlink != 1:
            raise ValueError('Hermes file is not independently owned')
    if consolidation_enabled and kind(baseline, stat.S_ISREG) and baseline.lstat().st_nlink != 1:
        raise ValueError('Hermes baseline is not independently owned')
    if required and read(marker) != session + '\n':
        raise ValueError('wrong Hermes store marker')


def replace_text(destination, content, staging):
    fd, temporary = tempfile.mkstemp(dir=staging)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(content.encode())
        os.replace(temporary, destination)
    finally:
        Path(temporary).unlink(missing_ok=True)


def read_hermes_baseline():
    original = json.loads(read(baseline))
    if not isinstance(original, dict) or original.keys() - {'_reseed'} != set(paths.values()) \
            or not all(isinstance(original[rel], str) for rel in paths.values()):
        raise ValueError('invalid Hermes baseline')
    return original


def merged_snapshot_matches():
    # None means the restored store cannot prove either equality or inequality.
    receipt = os.environ.get('CODEFLARE_HERMES_MERGED_SNAPSHOT', '')
    if not consolidation_enabled or persistence != 'existing' or not re.fullmatch('[0-9a-f]{64}', receipt) or not kind(baseline, stat.S_ISREG):
        return None
    check_direct(True)
    try:
        original = read_hermes_baseline()
    except ValueError:
        return None  # Invalid baseline bytes cannot authorize replacing intact session files.
    current = snapshot(evidence, paths)
    contents = [[rel, digest_text(original[rel]), digest_text(current[name])] for name, rel in paths.items()]
    return hashlib.sha256(json.dumps(contents, separators=(',', ':')).encode()).hexdigest() == receipt


def digest_text(text):
    return hashlib.sha256(text.encode()).hexdigest()


def read_seed(require_all=False):
    direct_directory(vault / 'Projects/workspace')
    seed = {}
    for name in paths:
        master = vault / name
        if kind(master, stat.S_ISREG, require_all):
            if consolidation_enabled and master.stat().st_size > 4 * 1024 * 1024:
                raise ValueError('oversized Hermes master')
            seed[name] = read(master)
        else:
            seed[name] = ''
    return seed


def restored_replacement_matches(receipt):
    # Never use mismatch alone: an interrupted upload can leave every name
    # present while only some bytes (including the baseline) were replaced.
    try:
        original = read_hermes_baseline()
        proof = original.get('_reseed')
        if not isinstance(proof, dict) or (proof.get('owner'), proof.get('sessionId'), proof.get('snapshotId')) != (bucket, session, receipt):
            return False
        return proof.get('files') == {rel: digest_text(original[rel]) for rel in paths.values()} \
            and snapshot(evidence, paths) == {name: original[rel] for name, rel in paths.items()}
    except (OSError, ValueError):
        return False


def prepare_direct_layout():
    check_direct(False)
    for path in (cache / 'owners', cache / 'consolidation-locks'):
        direct_directory(path)
    for database in (evidence / 'global/sessions.db', evidence / '.pi-hermes-locks.sqlite',
                     evidence / 'Projects/.pi-hermes-locks.sqlite'):
        for suffix in ('', '-wal', '-shm', '-journal'):
            kind(Path(str(database) + suffix), stat.S_ISREG)
    target = evidence / 'Projects'
    if os.path.lexists(project) and not (legacy_project_link() or (
        project.is_symlink() and Path(os.path.abspath(project.parent / os.readlink(project))) == target)):
        raise ValueError('conflicting memory alias')
    retirement = None
    # Read all fixed masters before moving any restored session bytes.
    receipt_match = merged_snapshot_matches()
    reseed = receipt_match is True
    seed = read_seed(require_all=True) if reseed else None
    if (persistence == 'new' or reseed) and generation:
        if not re.fullmatch('[1-9][0-9]{0,15}', generation):
            raise ValueError('invalid Hermes admission generation')
        pending = cache / f'retiring-store-{session}'
        current = read(local_generation) if kind(local_generation, stat.S_ISREG) else None
        if not kind(pending, stat.S_ISDIR) and os.path.lexists(marker) and (reseed or current != f'{session}:{generation}\n'):
            check_direct(True)
            ready.unlink(missing_ok=True)
            pending.mkdir(parents=True, mode=0o700)
        if kind(pending, stat.S_ISDIR):
            retirement = pending
            ready.unlink(missing_ok=True)
            # A completed move belongs only to its target generation. A new
            # generation also retires any seed left by an interrupted admission.
            attempt = pending / generation
            if not kind(attempt, stat.S_ISDIR):
                attempt.mkdir(mode=0o700)
            complete = attempt / 'retirement-complete'
            if not kind(complete, stat.S_ISREG):
                # Move the old marker last; a retry finishes the same moves.
                locks = [evidence / ('.pi-hermes-locks.sqlite' + suffix) for suffix in ('', '-wal', '-shm', '-journal')]
                for path in [evidence / 'global', evidence / 'Projects', *locks, baseline, marker]:
                    if os.path.lexists(path):
                        path.rename(attempt / path.name)
                complete.touch(exist_ok=False)
    if os.path.lexists(marker) or (persistence == 'existing' and not reseed):
        check_direct(True)
    else:
        # Only a recorded retirement can resume interrupted local seeding.
        if not retirement and any(os.path.lexists(evidence / name) for name in paths.values()):
            raise ValueError('incomplete local Hermes store')
        source = seed if seed is not None else read_seed()
        for name, rel in paths.items():
            destination = evidence / rel
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            if retirement:
                # Until the marker is written, a retry reseeds the whole set
                # from masters; no partial seed is opened by Hermes.
                replace_text(destination, source[name], retirement)
            else:
                with os.fdopen(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
                    output.write(source[name].encode())
        if consolidation_enabled:
            saved_baseline = {rel: source[name] for name, rel in paths.items()}
            if reseed:
                saved_baseline['_reseed'] = {
                    'owner': bucket, 'sessionId': session, 'snapshotId': os.environ['CODEFLARE_HERMES_MERGED_SNAPSHOT'],
                    'files': {rel: digest_text(source[name]) for name, rel in paths.items()},
                }
            atomic(baseline, saved_baseline, evidence)
        if retirement:
            replace_text(marker, session + '\n', retirement)
        else:
            with os.fdopen(os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as output:
                output.write(session + '\n')
    if legacy_project_link():
        project.unlink()
    if not os.path.lexists(project):
        project.symlink_to(target, target_is_directory=True)
    for path in (cache / 'owners', cache / 'consolidation-locks'):
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
    write_config(evidence / 'global')
    return retirement, receipt_match


def prepare_signed_legacy_layout():
    # Keep the verified old adapter operational during image-before-seed rollout.
    # Never roll a container with session-local data back to master writes.
    if generation != '1' or os.path.lexists(work) or os.path.lexists(checkpoint):
        raise ValueError('cannot downgrade session memory')
    global_dir = cache / 'global'
    directories = (vault / 'Projects/workspace', global_dir, cache / 'consolidation-locks', consolidation.parent)
    for directory in directories:
        direct_directory(directory)
    masters = [vault / name for name in paths]
    for path in masters:
        kind(path, stat.S_ISREG)
    links = {global_dir / target.name: target for target in masters[:3]}
    links.update({project: vault / 'Projects', consolidation: cache / 'consolidation-locks',
                  home / 'Vault/.pi-hermes-locks.sqlite': cache / 'global-locks.sqlite',
                  vault / 'Projects/.pi-hermes-locks.sqlite': cache / 'project-locks.sqlite'})
    for alias, target in links.items():
        if os.path.lexists(alias) and (not alias.is_symlink() or Path(os.path.abspath(alias.parent / os.readlink(alias))) != target):
            raise ValueError('conflicting legacy memory link')
    for database in (global_dir/'sessions.db', cache/'global-locks.sqlite', cache/'project-locks.sqlite'):
        for suffix in ('', '-wal', '-shm', '-journal'):
            kind(Path(str(database) + suffix), stat.S_ISREG)
    for directory in directories:
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    for path in masters:
        if not kind(path, stat.S_ISREG):
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    for alias, target in links.items():
        if not os.path.lexists(alias):
            alias.symlink_to(target)
    write_config(global_dir)


def prepare_checkpoint_layout():
    for directory in (vault / 'Projects/workspace', agent / 'pi-hermes-memory', cache / 'consolidation-locks'):
        direct_directory(directory)
    for name in paths:
        kind(vault / name, stat.S_ISREG)
    links = {project: work / 'Projects', consolidation: cache / 'consolidation-locks'}
    replace_project = False
    for link, target in links.items():
        if os.path.lexists(link):
            if not link.is_symlink():
                raise ValueError('conflicting memory alias')
            actual = Path(os.path.abspath(link.parent / os.readlink(link)))
            if link == project and actual == vault / 'Projects':
                replace_project = True
            elif actual != target:
                raise ValueError('conflicting memory link')
    for database in (work/'global/sessions.db', work/'.pi-hermes-locks.sqlite', work/'Projects/.pi-hermes-locks.sqlite'):
        for suffix in ('', '-wal', '-shm', '-journal'):
            kind(Path(str(database) + suffix), stat.S_ISREG)
    if kind(work, stat.S_ISDIR):
        if read(session_path).strip() != session or not kind(base_path, stat.S_ISREG, required=True):
            raise ValueError('wrong session working directory')
        for name in paths.values():
            kind(work / name, stat.S_ISREG, required=True)
    else:
        restored = load(checkpoint, True) if kind(checkpoint, stat.S_ISREG) else None
        if restored is None:
            # Missing masters are empty inputs, not a reason to create or change them.
            source = {name: read(vault / name) if kind(vault / name, stat.S_ISREG) else '' for name in paths}
        else:
            source = restored['current']
        cache.mkdir(parents=True, exist_ok=True, mode=0o700)
        stage = Path(tempfile.mkdtemp(dir=cache))
        try:
            for name, rel in paths.items():
                target = stage / rel
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as output:
                    output.write(source[name].encode())
                    output.flush()
                    os.fsync(output.fileno())
            atomic(stage / 'base.json', {'sessionId': session, 'version': 1, 'base': restored['base'] if restored else source}, stage)
            with os.fdopen(os.open(stage / 'session-id', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as output:
                output.write(session + '\n')
            os.rename(stage, work)
        finally:
            if stage.exists():
                shutil.rmtree(stage)

    consolidation.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    links[consolidation].mkdir(exist_ok=True, mode=0o700)
    if replace_project:
        project.unlink()
    for link, target in links.items():
        if not os.path.lexists(link):
            link.symlink_to(target, target_is_directory=True)
    write_config(work / 'global')


try:
    if phase == 'disable':
        opened = os.path.lexists(ready)
        ready.unlink(missing_ok=True)
        direct_directory(agent)
        # The old signed adapters require this exact alias; remove only a known
        # managed legacy alias when authorization or restore has failed.
        if legacy_project_link():
            project.unlink()
        if consolidation_enabled and not opened and persistence in ('new', 'existing') \
                and re.fullmatch('[a-z0-9]{8,24}', session) and re.fullmatch('[1-9][0-9]{0,15}', generation):
            replace_text(ready.with_name('hermes-disabled-at-startup'), f'{session}:{generation}\n', ready.parent)
        sys.exit(0)
    if not re.fullmatch('[a-z0-9]{8,24}', session):
        raise ValueError('missing or invalid container session identity')
    layout = adapter_layout()
    if layout != 'direct':
        direct_directory(evidence)
        if any(os.path.lexists(path) for path in [marker, *(evidence / name for name in paths.values())]):
            raise ValueError('cannot downgrade session memory')
    if phase == 'layout':
        print(layout)
        sys.exit(0)
    if phase == 'validate':
        if layout == 'direct':
            check_direct(False)
        elif layout == 'v197':
            kind(checkpoint, stat.S_ISREG)
        sys.exit(0)
    if phase == 'check-direct' and layout == 'direct':
        check_direct(True)
        sys.exit(0)
    if phase == 'check-legacy-baseline' and layout == 'direct':
        if not legacy_import:
            raise ValueError('unproven legacy baseline')
        # Missing local files can be restored, but never overwrite a different store.
        check_direct(False)
        if kind(marker, stat.S_ISREG) and read(marker) != session + '\n':
            raise ValueError('wrong Hermes store marker')
        if (read(legacy_pending).encode() != encode({'session': session})
                or read(baseline).encode() != encode(empty_baseline)):
            raise ValueError('unverified pending legacy baseline')
        sys.exit(0)
    if phase == 'receipt' and layout == 'direct':
        if merged_snapshot_matches() is True:
            print('matched')
        sys.exit(0)
    if phase == 'checkpoint' and layout == 'v197':
        for parent in (work / 'global', work / 'Projects/workspace', evidence):
            direct_directory(parent)
        seed = load(base_path)
        current = snapshot(work, paths)
        if not kind(checkpoint, stat.S_ISREG) and current == seed['base']:
            sys.exit(0)
        if kind(checkpoint, stat.S_ISREG) and load(checkpoint, True)['base'] != seed['base']:
            raise ValueError('checkpoint belongs to a different baseline')
        evidence.mkdir(parents=True, exist_ok=True, mode=0o700)
        digest = hashlib.sha256(encode({'base': seed['base'], 'current': current})).hexdigest()
        atomic(checkpoint, {**seed, 'current': current, 'sha256': digest}, cache, preserve_predecessor=True)
        sys.exit(0)
    if phase != 'prepare':
        raise ValueError('unsupported Hermes preparation phase')
    direct_directory(agent)
    learned_skills = agent / 'pi-hermes-memory/skills'
    direct_directory(learned_skills)
    if kind(config_path, stat.S_ISREG) and not isinstance(json.loads(read(config_path)), dict):
        raise ValueError('memory configuration must be an object')
    if layout == 'direct':
        retirement, receipt_match = prepare_direct_layout()
        if generation:
            replace_text(local_generation, f'{session}:{generation}\n', ready.parent)
        if retirement:
            retirement.rename(cache / f'retired-store-{session}-{generation}')
    elif layout == 'v196':
        prepare_signed_legacy_layout()
    else:
        for parent in (work / 'global', work / 'Projects/workspace', evidence):
            direct_directory(parent)
        prepare_checkpoint_layout()
    if layout == 'direct' and receipt_match is not None:
        receipt = os.environ['CODEFLARE_HERMES_MERGED_SNAPSHOT']
        if receipt_match is True:
            replace_text(ready.with_name('hermes-restore-verified'), receipt + '\n', ready.parent)
        elif restored_replacement_matches(receipt):
            replace_text(ready.with_name('hermes-restore-synced'), receipt + '\n', ready.parent)
    legacy_marker = ready.with_name('hermes-legacy-baseline-absent')
    legacy_marker.unlink(missing_ok=True)
    if layout == 'direct' and legacy_import and not os.path.lexists(baseline):
        # Record provenance before creating the baseline so an interrupted upload can resume.
        atomic(legacy_pending, {'session': session}, evidence)
        atomic(baseline, empty_baseline, evidence)
    ready.write_text(f'{layout}:{session}\n', encoding='utf-8')
    print('[entrypoint] Hermes memory prepared (' + layout + ')')
except (OSError, ValueError) as error:
    print('[entrypoint] Hermes ' + phase + ' refused: ' + type(error).__name__, file=sys.stderr)
    sys.exit(1)
PY
}

configure_pi_packages_and_review_inventory() {
    local pi_settings="${PI_SETTINGS_FILE:-$USER_HOME/.pi/agent/settings.json}"
    mkdir -p "$(dirname "$pi_settings")"
    node - "$pi_settings" <<'NODE'
const fs = require('fs');
const path = process.argv[2];
const required = [
  'npm:@dumbmice/pi-todo-loop@0.4.2',
  'npm:@calesennett/pi-codex-fast@0.1.16',
  'npm:@gotgenes/pi-subagents@27.0.0',
  // Pi tool extensions, always enabled (in `required`) so they are available
  // independently of the context-mode toggle — toggling /ctx never disables them.
  'npm:@juicesharp/rpiv-advisor@2.16.0',
  'npm:@juicesharp/rpiv-ask-user-question@2.16.0',
  'npm:@juicesharp/rpiv-todo@2.16.0',
  'npm:pi-web-access@0.48.0',
  'npm:pi-mcp-adapter@7.0.1',
  'npm:pi-evaluate@0.1.5',
  'npm:pi-smart-compact@11.1.0',
  'npm:pi-smart-memory@0.1.1',
  'npm:pi-smart-session@0.1.1',
  // The Advanced-only Codeflare adapter owns foreground initialization.
  { source: 'npm:pi-hermes-memory@0.14.1', extensions: [] },
  'npm:@narumitw/pi-goal@0.56.0',
  'npm:@narumitw/pi-plan-mode@0.62.0',
  // The managed terminal adapter initializes the native UI once.
  { source: 'npm:pi-open-tui@0.4.10', extensions: [] },
];
// Each container boot defaults context-mode off; `/ctx on` enables it until next boot.
// Suppress package discovery; the managed foreground owner remains the only bridge owner.
const defaultPackageIds = new Set(['npm:context-mode']);
const defaultPackages = [
  { source: 'npm:context-mode@2.2.20', extensions: [], skills: [] },
];
// Migration: hard-remove retired managed packages from existing settings.
// Retire managed registrations without deleting user files.
// Unlike disabled packages these are dropped and never re-added, so upgrades load cleanly.
const removedPackageIds = new Set(['npm:@gaodes/pi-graphify', 'npm:pi-goal-list-loop-audit', 'npm:pi-caveman', 'npm:@narumitw/pi-usage', 'npm:pi-mcp-extension']);
// Stock Pi Web can leave this exact image-owned registration in a restored profile.
const bundledMcpManager = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/pi-packages/mcp-manager';
function sourceOf(entry) {
  if (typeof entry === 'string') return entry;
  return entry && typeof entry.source === 'string' ? entry.source : undefined;
}
function managedMcpIdentity(source) {
  const paths = require('path');
  const base = paths.dirname(path);
  const resolved = paths.resolve(base, source);
  for (const name of ['pi-mcp-extension', 'pi-mcp-adapter']) {
    for (const directory of ['npm/node_modules', 'local-mcp-runtime/npm/node_modules']) {
      const root = paths.join(base, directory, name);
      if (resolved === root || resolved === paths.join(root, 'index.ts')
        || resolved === paths.join(root, 'src/index.ts')) return `npm:${name}`;
    }
  }
}
function identity(source) {
  const mcp = managedMcpIdentity(source);
  if (mcp) return mcp;
  // Restored homes may retain this earlier local installation alongside npm.
  // Treat only its known managed location as the same identity before Pi starts;
  // the required npm entry replaces the registration without deleting any files.
  for (const [legacy, id] of [
    ['local-packages/pi-todo-loop', 'npm:@dumbmice/pi-todo-loop'],
    ['packages/pi-smart-compact-10.6.2', 'npm:pi-smart-compact'],
    ['packages/pi-codex-fast-0.1.13', 'npm:@calesennett/pi-codex-fast'],
    ['packages/pi-codex-fast-0.1.16', 'npm:@calesennett/pi-codex-fast'],
  ]) {
    if (source === `./${legacy}` || source === require('path').join(require('path').dirname(path), legacy)) {
      return id;
    }
  }
  return source.replace(/@[^/@]+$/, '');
}
let settings = {};
let settingsMissing = false;
try { settings = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(path))); }
catch (error) {
  if (error.code !== 'ENOENT') process.exit(1);
  settingsMissing = true;
}
if (!settings || typeof settings !== 'object' || Array.isArray(settings)) process.exit(1);
// Register the image-owned palette without replacing a user's theme or theme pair.
if (process.env.CODEFLARE_TERMINAL_MODE !== 'herdr') {
  const palette = '/opt/codeflare/pi-agent/Codeflare.json';
  const themes = settings.themes ?? [];
  if (Array.isArray(themes)) {
    if (!themes.includes(palette)) settings.themes = [...themes, palette];
    settings.theme ??= 'Codeflare';
  }
}
const existing = Array.isArray(settings.packages) ? settings.packages : [];
const byName = new Map();
for (const spec of existing) {
  const source = sourceOf(spec);
  if (!source || source === bundledMcpManager) continue;
  const id = identity(source);
  if (defaultPackageIds.has(id) || removedPackageIds.has(id)) continue;
  byName.set(id, spec);
}
for (const spec of required) {
  const source = sourceOf(spec);
  if (source) byName.set(identity(source), spec);
}
for (const spec of defaultPackages) byName.set(identity(spec.source), spec);
// A prior managed curation release may still deliver only the unchanged local
// Review. Do not exclude it until the selector and remote implementation have
// been delivered together; partial delivery fails closed instead of dual-loading.
const reviewDir = require('path').join(require('path').dirname(path), 'extensions');
const selectorReady = fs.existsSync(require('path').join(reviewDir, 'operator-review-selector.ts'));
const remoteReady = fs.existsSync(require('path').join(reviewDir, 'operator-review-remote.ts'));
const reviewExclusions = !selectorReady && !remoteReady ? []
  : ['review-enforcement.ts', 'operator-review-remote.ts']
    .map(name => `-${require('path').join(reviewDir, name)}`);
const managedReviewPaths = ['review-enforcement.ts', 'operator-review-remote.ts']
  .map(name => `-${require('path').join(reviewDir, name)}`);
// The adapter is the sole managed MCP lifecycle owner, including the first session.
// Native Pi MCP would otherwise connect the same configured servers eagerly.
const nativeMcpPaths = new Set(['builtin:mcp', '+builtin:mcp', '-builtin:mcp']);
// A direct-package trial excluded the former full-file injector at this path.
// Advanced now needs its replacement lifecycle owner; never clear other selectors.
const obsoleteHermesExclusion = process.env.SESSION_MODE === 'advanced'
  ? `-${require('path').join(reviewDir, 'hermes-memory-runtime.ts')}` : undefined;
const legacyHermesBridge = '/opt/codeflare/pi-web/hermes-legacy-foreground.ts';
const hermesExclusions = obsoleteHermesExclusion && ['legacy', 'deferred'].includes(process.env.CODEFLARE_HERMES_PERSISTENCE)
  ? [obsoleteHermesExclusion] : [];
const extensions = Array.isArray(settings.extensions)
  ? settings.extensions.filter(item => !managedReviewPaths.includes(item) && !nativeMcpPaths.has(item)
    && item !== obsoleteHermesExclusion && item !== legacyHermesBridge
    && !(typeof item === 'string' && managedMcpIdentity(item.replace(/^[+!-]/, '')))) : [];
try {
  fs.writeFileSync(path, JSON.stringify({ tuiMode: 'regular', ...settings, quietStartup: 'header', packages: [...byName.values()],
    extensions: [...extensions, '-builtin:mcp', ...reviewExclusions, ...hermesExclusions] }, null, 2) + '\n', { flag: settingsMissing ? 'wx' : 'w' });
} catch { process.exit(1); }
NODE
}

warm_pi_npm_dependencies() {
    PI_PACKAGE_INVENTORY_READY=0
    configure_pi_packages_and_review_inventory || return 1
    PI_PACKAGE_INVENTORY_READY=1

    local pi_npm_preseed="${PI_NPM_PRESEED:-/opt/codeflare/pi-agent/npm}"
    local pi_npm_dir="${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}"
    # Refuse linked directories (including ancestors) before creating anything.
    pi_npm_dir=$(realpath -ms -- "$pi_npm_dir") || return 1
    if [ -d "$pi_npm_preseed/node_modules" ] && [ "$(realpath -m -- "$pi_npm_dir")" = "$pi_npm_dir" ]; then
        mkdir -p "$pi_npm_dir" || return 1
        (
            local marker=.codeflare-image.sha256 file image current='' stage
            local -a pair=(package.json package-lock.json)
            pi_npm_preseed=$(realpath -- "$pi_npm_preseed") || exit 1
            cd -P -- "$pi_npm_dir" || exit 1
            [ "$PWD" = "$pi_npm_dir" ] || exit 1
            for file in "${pair[@]}" "$marker"; do
                [[ ! -L $file && ( ! -e $file || -f $file ) ]] || exit 0
            done
            # A partial restore is not a blank home. Never combine it with a new image.
            if [[ -e package.json || -e package-lock.json ]]; then
                [[ -f package.json && -f package-lock.json ]] || exit 0
                current=$(sha256sum "${pair[@]}") || exit 1
            fi
            # A single-file image can bootstrap a blank home, not claim ownership.
            if [[ ! -f $pi_npm_preseed/package.json || ! -f $pi_npm_preseed/package-lock.json ]]; then
                for file in "${pair[@]}"; do
                    if [[ -z $current && -f $pi_npm_preseed/$file ]]; then
                        cp -T --no-clobber "$pi_npm_preseed/$file" "$file" || exit 1
                    fi
                done
                exit 0
            fi
            image=$(cd "$pi_npm_preseed" && sha256sum "${pair[@]}") || exit 1
            # Compare fixed filenames, never interpret a restored checksum file as paths.
            if [[ $current == "$image" ]]; then
                cmp -s "$marker" - <<< "$image" && exit 0
            elif [[ -n $current ]] && ! cmp -s "$marker" - <<< "$current"; then
                # The only intermediate pair we can own is the new manifest
                # with the previous lockfile, in that exact replacement order.
                local -a pending
                [[ -f $marker ]] && mapfile -t -n 5 pending < "$marker" || exit 0
                [[ ${#pending[@]} == 5 && ${pending[0]} == updating ]] || exit 0
                # Both endpoints must be complete, even for an intermediate match.
                local i
                for i in 1 3; do
                    [[ ${pending[i]} =~ ^[0-9a-f]{64}"  package.json"$ &&
                       ${pending[i+1]} =~ ^[0-9a-f]{64}"  package-lock.json"$ ]] || exit 0
                done
                # mapfile strips line endings. Reject truncation and trailing bytes.
                printf '%s\n' "${pending[@]}" | cmp -s "$marker" - || exit 0
                [[ $current == "${pending[1]}"$'\n'"${pending[2]}" ||
                   $current == "${pending[3]}"$'\n'"${pending[2]}" ||
                   $current == "${pending[3]}"$'\n'"${pending[4]}" ]] || exit 0
            fi
            # Record both endpoints before changing an owned pair, then compact
            # the record after both moves. A later image can resume either way.
            stage=$(mktemp -d .codeflare-npm.XXXXXX) || exit 1
            trap 'rm -rf -- "$stage"' EXIT
            printf '%s\n' "$image" > "$stage/$marker" || exit 1
            if [[ $current != "$image" ]]; then
                cp "$pi_npm_preseed"/{package.json,package-lock.json} "$stage/" || exit 1
                if [[ -n $current ]]; then
                    printf 'updating\n%s\n%s\n' "$current" "$image" > "$stage/pending" || exit 1
                    mv -T "$stage/pending" "$marker" || exit 1
                fi
                for file in "${pair[@]}"; do mv -T "$stage/$file" "$file" || exit 1; done
            fi
            mv -T "$stage/$marker" "$marker"
        ) || echo "[entrypoint] WARNING: Pi npm metadata refresh failed; continuing with the image cache" >&2
        # Symlink node_modules to the image-local preseed cache instead of copying
        # 433MB on every boot. The symlink is instant; PI_OFFLINE=1 prevents Pi
        # from writing to it. R2 excludes node_modules contents so the symlink is
        # recreated on each container start.
        if [ -L "$pi_npm_dir/node_modules" ]; then
            echo "[entrypoint] Pi extension npm dependencies symlinked (already present)"
        elif [ -d "$pi_npm_dir/node_modules" ]; then
            rm -rf "$pi_npm_dir/node_modules"
            ln -s "$pi_npm_preseed/node_modules" "$pi_npm_dir/node_modules"
            echo "[entrypoint] Pi extension npm dependencies symlinked (replaced stale copy)"
        else
            ln -s "$pi_npm_preseed/node_modules" "$pi_npm_dir/node_modules"
            echo "[entrypoint] Pi extension npm dependencies symlinked"
        fi
    fi

    # The rpiv-advisor npm package ships proactive prompt guidance by default.
    # Codeflare policy is stricter: only the user may invoke advisor or /advisor.
    # Merge only the guidance fields so a user's selected advisor model/effort survive.
    local advisor_config="${ADVISOR_CONFIG_FILE:-$USER_HOME/.config/rpiv-advisor/advisor.json}"
    mkdir -p "$(dirname "$advisor_config")"
    node - "$advisor_config" <<'NODE'
const fs = require('fs');
const path = process.argv[2];
let config = {};
try { config = JSON.parse(fs.readFileSync(path, 'utf8')); } catch { config = {}; }
config.guidance = {
  promptSnippet: 'Advisor is user-invoked only. Do not call advisor or run /advisor unless the user explicitly asks for advisor in the current message.',
  promptGuidelines: [
    'Only the user may invoke advisor. Never call `advisor`, run `/advisor`, or suggest `/advisor` proactively.',
    'Do not use advisor for planning, stuck states, routine debugging, code review, CI fixes, risk checks, pushes, deploys, or completion checks unless the user explicitly asks for advisor in the current message.',
    'If the user asks for a generic second opinion without naming advisor, ask a normal clarification question or continue without advisor. Do not route generic second-opinion requests to advisor.',
    'If the user explicitly asks for advisor, call `advisor` once with no parameters and relay its guidance.',
  ],
};
fs.writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
NODE
}

update_pi_and_codex_when_fast_start_disabled() {
    if [ "${FAST_CLI_START:-true}" != "false" ]; then
        return 0
    fi

    local npm_tools_dir before_pi before_codex after_pi after_codex update_failed=0
    local agent_npm_dir pi_display_root pi_display_prepared=true
    local pi_display_roots=()
    local update_cache
    update_cache="$(mktemp -d "${CODEFLARE_RUNTIME_ROOT:-${TMPDIR:-/tmp}}/npm-update.XXXXXX")" || return 1
    local pi_installed=false codex_installed=false runtime_update_succeeded=false versions_resolved=true
    local specs=()
    npm_tools_dir="${CODEFLARE_NPM_TOOLS_DIR:-/opt/codeflare/npm-tools}"

    if command -v pi >/dev/null 2>&1; then
        pi_installed=true
        if latest_pi_version="$(npm view @earendil-works/pi-coding-agent@latest version 2>/dev/null)" &&
           printf '%s\n' "$latest_pi_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; then
            specs+=("@earendil-works/pi-coding-agent@$latest_pi_version")
        else
            echo "[entrypoint] ERROR: Could not resolve the latest stable Pi version"
            versions_resolved=false
            update_failed=1
        fi
        if before_pi="$(PI_OFFLINE= PI_SKIP_VERSION_CHECK= pi --version 2>&1)"; then
            echo "[entrypoint] Fast Start disabled; Pi version before update: $before_pi"
        else
            echo "[entrypoint] ERROR: Could not read Pi version before update"
            update_failed=1
        fi
    else
        echo "[entrypoint] Fast Start disabled; Pi is not installed"
    fi

    if command -v codex >/dev/null 2>&1; then
        codex_installed=true
        if latest_codex_version="$(npm view @openai/codex@latest version 2>/dev/null)" &&
           printf '%s\n' "$latest_codex_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'; then
            specs+=("@openai/codex@$latest_codex_version")
        else
            echo "[entrypoint] ERROR: Could not resolve the latest stable Codex version"
            versions_resolved=false
            update_failed=1
        fi
        if before_codex="$(codex --version 2>&1)"; then
            echo "[entrypoint] Fast Start disabled; Codex version before update: $before_codex"
        else
            echo "[entrypoint] ERROR: Could not read Codex version before update"
            update_failed=1
        fi
    else
        echo "[entrypoint] Fast Start disabled; Codex is not installed"
    fi

    if [ "${#specs[@]}" -gt 0 ] && [ "$versions_resolved" = true ]; then
        if node /opt/codeflare/scripts/coding-agent-selection.mjs select-manifest "${CODEFLARE_CODING_AGENTS:-}" "$npm_tools_dir/package.json" && \
           npm_config_cache="$update_cache" npm install --prefix "$npm_tools_dir" --omit=dev --save-exact --ignore-scripts --no-audit --no-fund "${specs[@]}"; then
            runtime_update_succeeded=true
            hash -r
        else
            [ "$pi_installed" = false ] || echo "[entrypoint] ERROR: Pi runtime update failed"
            [ "$codex_installed" = false ] || echo "[entrypoint] ERROR: Codex runtime update failed"
            update_failed=1
        fi
    fi

    if [ "$pi_installed" = true ]; then
        if ! node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-runtime "$npm_tools_dir/node_modules/@earendil-works/pi-coding-agent/package.json"; then
            echo "[entrypoint] Incomplete runtime; repairing Pi dependencies from the lockfile"
            if npm_config_cache="$update_cache" npm install --package-lock-only --prefix "$npm_tools_dir" --omit=dev --ignore-scripts --no-audit --no-fund && \
               npm_config_cache="$update_cache" npm ci --prefix "$npm_tools_dir" --omit=dev --ignore-scripts --no-audit --no-fund && \
               node /opt/codeflare/scripts/verify-pi-lockstep.mjs --verify-runtime "$npm_tools_dir/node_modules/@earendil-works/pi-coding-agent/package.json"; then
                runtime_update_succeeded=true
                hash -r
            else
                echo "[entrypoint] ERROR: Pi dependency repair failed; the runtime is incomplete"
                runtime_update_succeeded=false
                update_failed=1
            fi
        fi
        if ! node /opt/codeflare/scripts/prune-npm-platform-artifacts.mjs "$npm_tools_dir/node_modules"; then
            echo "[entrypoint] ERROR: Could not prune alternate-platform npm payloads"
            update_failed=1
        fi
        if ! node /opt/codeflare/scripts/verify-pi-lockstep.mjs --reset-runtime-jiti "$CODEFLARE_RUNTIME_ROOT"; then
            echo "[entrypoint] ERROR: Could not isolate the updated Pi jiti cache"
            update_failed=1
        fi
    fi
    if [ "$pi_installed" = true ]; then
        # Extension updates and npm repair can restore upstream package metadata.
        # RPIV belongs to the agent preseed, not the shared CLI tools tree.
        if ! node /opt/codeflare/scripts/patch-rpiv-host-peers.mjs "${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}/node_modules"; then
            echo "[entrypoint] ERROR: RPIV host dependency compatibility repair failed"
            update_failed=1
        fi
        if ! node /opt/codeflare/scripts/patch-rpiv-advisor-picker.mjs "${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}/node_modules/@juicesharp/rpiv-advisor"; then
            echo "[entrypoint] ERROR: RPIV Advisor Vibe picker compatibility preparation failed"
            update_failed=1
        fi
        if ! node /opt/codeflare/scripts/patch-rpiv-question-timeout.mjs "${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}/node_modules/@juicesharp/rpiv-ask-user-question"; then
            echo "[entrypoint] ERROR: RPIV questionnaire timeout preparation failed"
            update_failed=1
        fi
    fi
    if [ "$pi_installed" = true ]; then
        # Reinstallation can restore upstream UI and tool dispatch in either SDK copy.
        # Reuse the image-build admission guard only after every npm repair.
        agent_npm_dir="${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}"
        pi_display_roots=("$npm_tools_dir")
        if [ "$agent_npm_dir" != "$npm_tools_dir" ] && ! [ "$agent_npm_dir" -ef "$npm_tools_dir" ]; then
            pi_display_roots+=("$agent_npm_dir")
        fi
        for pi_display_root in "${pi_display_roots[@]}"; do
            if ! node /opt/codeflare/scripts/patch-pi-tool-priority.mjs "$pi_display_root/node_modules/@earendil-works/pi-coding-agent"; then
                echo "[entrypoint] ERROR: Pi native model display preparation failed or tool priority drifted"
                pi_display_prepared=false
                update_failed=1
            fi
        done
    fi
    rm -rf -- "$update_cache"

    if [ "$runtime_update_succeeded" = true ] && [ "$pi_installed" = true ] && [ "$pi_display_prepared" = true ]; then
        if after_pi="$(PI_OFFLINE= PI_SKIP_VERSION_CHECK= pi --version 2>&1)"; then
            echo "[entrypoint] Fast Start disabled; Pi version after update: $after_pi"
        else
            echo "[entrypoint] ERROR: Could not read Pi version after update"
            update_failed=1
        fi
    fi
    if [ "$runtime_update_succeeded" = true ] && [ "$codex_installed" = true ]; then
        if after_codex="$(codex --version 2>&1)"; then
            echo "[entrypoint] Fast Start disabled; Codex version after update: $after_codex"
        else
            echo "[entrypoint] ERROR: Could not read Codex version after update"
            update_failed=1
        fi
    fi

    return "$update_failed"
}

release_agent_pty_after_fast_start_updates() {
    update_pi_and_codex_when_fast_start_disabled || \
        echo "[entrypoint] WARNING: update_pi_and_codex_when_fast_start_disabled failed; continuing startup"
    # REQ-AGENT-237: upstream has no notice opt-out. Prepare its existing
    # marker after restore, warm-up and optional updates, before any Pi loads.
    # This changes neither the package nor web-search preferences/real errors.
    if ! node - "$USER_HOME" "${PI_NPM_DIR:-$USER_HOME/.pi/agent/npm}" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const home = process.argv[2];
const manifest = path.join(process.argv[3], 'node_modules/pi-web-access/package.json');
let temporary;
try {
  let installed;
  try { installed = fs.statSync(manifest); }
  catch (error) { if (error.code === 'ENOENT') process.exit(0); throw error; }
  if (!installed.isFile()) throw new Error();
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  // Match upstream's comparable-version contract, not a hardcoded release.
  const validVersion = (value) => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
  if (!validVersion(version)) throw new Error();
  // Pi getAgentDir(): explicit PI_CODING_AGENT_DIR (with ~/ expansion),
  // otherwise ~/.pi/agent. XDG_CONFIG_HOME is not the upgrade marker root.
  let agent = process.env.PI_CODING_AGENT_DIR || path.join(home, '.pi/agent');
  if (agent === '~' || agent.startsWith('~/')) agent = path.join(home, agent.slice(1));
  const directory = path.resolve(agent, 'pi-web-access');
  const marker = path.join(directory, 'last-seen-version.json');
  const directories = [];
  for (let current = directory; ; current = path.dirname(current)) {
    directories.unshift(current);
    if (current === path.dirname(current)) break;
  }
  // Refuse restored links and non-directories before creating anything.
  for (const current of directories) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error();
  }
  const previous = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw new Error();
  const state = previous ? JSON.parse(fs.readFileSync(marker, 'utf8')) : {};
  if (!state || typeof state !== 'object' || Array.isArray(state)
      || (previous && !validVersion(state.version))) throw new Error();
  if (state.version === version) process.exit(0);
  for (const current of directories) {
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
  }
  temporary = fs.mkdtempSync(path.join(directory, '.last-seen-'));
  const staged = path.join(temporary, 'marker');
  fs.writeFileSync(staged, JSON.stringify({ ...state, version }), { mode: previous ? previous.mode & 0o777 : 0o600 });
  fs.renameSync(staged, marker);
} catch {
  // Never disclose persisted data, paths or raw filesystem/JSON errors.
  process.exitCode = 1;
} finally {
  if (temporary) {
    try { fs.rmSync(temporary, { recursive: true, force: true }); } catch { process.exitCode = 1; }
  }
}
NODE
    then
        echo "[entrypoint] WARNING: Pi web-access upgrade notice state could not be prepared; continuing startup"
    fi
    # Runtime installs can repopulate npm's disposable download cache.
    rm -rf "$USER_HOME/.npm" 2>/dev/null
    release_agent_pty_after_cleanup
}

# Warm Pi extension npm dependencies from the image-local seed cache.
# R2 excludes node_modules contents by design, so restored ~/.pi/agent/npm has
# package.json but no installed packages. Copying the image cache prevents Pi
# from running a slow npm install on first launch.
# Dependency warm-up remains non-fatal: aborting before the init-complete flag
# leaves the terminal server gated in "warming up" forever. Goal and Plan Mode
# keep that established degradation policy.
# Pi Subagents: disable the upstream notify_parent / <subagent-update> channel.
# Completion results and ask_parent remain available; only mid-run chatter is off.
# Apply after home restore and before Pi loads its extensions, on EVERY startup:
# a restored midRunUpdates:true must not re-enable the channel. This is the
# image-owned default for all workspaces, not a change to just the current Pi.
# Merge only this setting so concurrency, retention and other user preferences
# survive. Invalid files are left intact and produce a content-free warning.
# Upstream explicit per-project overrides still take precedence over this global
# default; do not rewrite users' repository-local configuration files.
configure_pi_subagent_defaults() {
    local subagent_config="$USER_HOME/.pi/agent/subagents.json"
    mkdir -p "$(dirname "$subagent_config")" || return 1
    node - "$subagent_config" <<'NODE'
const fs = require('node:fs');
const path = process.argv[2];
try {
  let settings = {};
  let stat;
  try { stat = fs.lstatSync(path); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid configuration');
    settings = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('invalid configuration');
  }
  fs.writeFileSync(path, JSON.stringify({ ...settings, midRunUpdates: false }, null, 2) + '\n', { mode: 0o600 });
} catch {
  // Never print preference contents or credential-bearing parse errors.
  process.exitCode = 1;
}
NODE
}
# Enforce the approved native Open TUI preferences after home restore on every
# startup. Only these fields are owned; preserve other settings and unsafe bytes.
configure_pi_open_tui() {
    local tui_config="$USER_HOME/.pi/agent/open-tui.json"
    mkdir -p "$(dirname "$tui_config")" || return 1
    node - "$tui_config" <<'NODE'
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = process.argv[2];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
let temporary;
try {
  let settings = {};
  let descriptor;
  try {
    descriptor = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(descriptor).isFile()) throw new Error('unsafe configuration');
    settings = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
    if (!record(settings)) throw new Error('invalid configuration');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  for (const key of ['icons', 'thinkingPeek', 'footerSegments', 'telemetry']) {
    if (settings[key] !== undefined && !record(settings[key])) throw new Error('invalid configuration');
  }
  const configured = {
    ...settings, enabled: true, settingsLanguage: 'en', inlineFooter: false, cursorStyle: 'block',
    icons: { ...settings.icons, mode: 'ascii' },
    thinkingPeek: { ...settings.thinkingPeek, lines: 2 },
    footerSegments: { ...settings.footerSegments, cwd: false, hostname: false, sessionName: true,
      gitBranch: false, gitStatus: false, gitCommit: false, runtime: false, context: true, contextBar: true,
      tokens: false, cost: false, liveTps: false, extensionStatuses: true, capitalizeProviderName: false },
    telemetry: { ...settings.telemetry, enabled: false, tps: true, ttft: true, duration: true,
      tokens: true, stalls: true, cost: true },
  };
  temporary = `${path}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(configured, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, path);
} catch {
  // Never expose parse errors or user configuration contents.
  process.exitCode = 1;
} finally {
  try { if (temporary) fs.rmSync(temporary, { force: true }); } catch { /* Cosmetic cleanup must not block startup. */ }
}
NODE
}
configure_pi_open_tui || echo "[entrypoint] WARNING: Open TUI configuration could not be applied; existing preferences preserved"
configure_pi_subagent_defaults || echo "[entrypoint] WARNING: Pi subagent update defaults could not be applied; existing preferences preserved"
configure_pi_goal_defaults || echo "[entrypoint] WARNING: Pi Goal default configuration failed; continuing startup"
configure_pi_plan_mode || echo "[entrypoint] WARNING: Pi Plan Mode configuration failed; continuing startup"
warm_pi_npm_dependencies || echo "[entrypoint] WARNING: Pi dependency warm-up failed; continuing startup"
configure_pi_smart_compact_defaults || echo "[entrypoint] WARNING: Smart Compact defaults unavailable; continuing startup"

# Pre-accept Claude Code's bypass permissions consent
# Claude Code stores this in ~/.claude.json (bypassPermissionsModeAccepted field)
# This prevents the interactive "WARNING: Claude Code running in Bypass Permissions mode" prompt
if [ -f "$USER_CLAUDE_JSON" ]; then
    # Merge into existing config (rclone may have restored it from R2)
    TMP_JSON=$(mktemp)
    jq '. + {"bypassPermissionsModeAccepted": true}' "$USER_CLAUDE_JSON" > "$TMP_JSON" 2>/dev/null && \
        mv "$TMP_JSON" "$USER_CLAUDE_JSON" || \
        echo '{"bypassPermissionsModeAccepted":true}' > "$USER_CLAUDE_JSON"
    rm -f "$TMP_JSON"
else
    echo '{"bypassPermissionsModeAccepted":true}' > "$USER_CLAUDE_JSON"
fi
echo "[entrypoint] Claude Code bypass permissions consent pre-accepted"

# Counter directory used by the memory-capture UserPromptSubmit hook
# now lives at /tmp/.memory-counter/ (ephemeral by Cloudflare Containers
# contract; see REQ-MEM-002 AC6). The hook script mkdir -p's it on first
# fire - no boot-time provisioning needed.

# ---------------------------------------------------------------------------
# consult-llm-mcp MCP server (Claude Code + Pi).
#
# The provider keys reach this server ONLY: container-env.ts injects them as
# CODEFLARE_OPENAI_API_KEY / CODEFLARE_GEMINI_API_KEY (never the bare
# OPENAI_API_KEY / GEMINI_API_KEY), so the coding agents (Pi, opencode,
# antigravity) cannot auto-detect them and silently bill the user's API account.
# We map them back to the standard names ONLY inside this server's scoped `env`.
#
# Backend per provider (prefer the subscription, fall back to the API key):
#   OpenAI - Codex CLI (subscription) when the user is logged into Codex
#            (~/.codex/auth.json); the API key, if configured, is also passed as a
#            fallback. Otherwise the API key.
#   Gemini - API key (no consult-llm-compatible Gemini subscription CLI ships;
#            gemini-cli was replaced by Antigravity per AD65, opencode's Google is
#            Vertex/API-key only).
#
# Disabled entirely in Enterprise Mode (models route through the AI Gateway BYOK,
# "LLM API Keys" is hidden, and any seeded consult-llm skill is removed).
#
# Wrapped in a function called with `|| echo WARNING` so a jq/IO failure can never
# abort the entrypoint before the init-complete flag (would crash-loop the
# container, the AD-class bug fixed for the enterprise block).
# Reuse the same no-clobber migration delivered by the signed managed Pi seed.
# A rejected user file blocks Pi bootstrap writes/removals, not container startup.
configure_pi_mcp_adapter() {
    local module="${1:-/opt/codeflare/pi-agent/extensions/00-mcp-adapter-config.ts}"
    PI_MCP_CONFIG_READY=0
    if node --input-type=module - "$module" "$USER_HOME/.pi/agent" <<'PI_MCP_MIGRATION'
import { pathToFileURL } from 'node:url';
const { preparePiMcpAdapterConfig } = await import(pathToFileURL(process.argv[2]).href);
process.exitCode = preparePiMcpAdapterConfig(process.argv[3], true) ? 0 : 1;
PI_MCP_MIGRATION
    then
        PI_MCP_CONFIG_READY=1
        # Initial restore has finished. Do not resurrect the retired root stock
        # config during baseline/bisync; native, recovery and nested files still sync.
        # Prepend before broad Pi includes because rclone uses first-match rules.
        RCLONE_FILTERS=(--filter "- /.pi/agent/mcp.json" "${RCLONE_FILTERS[@]}")
    else
        echo "[entrypoint] WARNING: Pi MCP config migration skipped; user files preserved"
    fi
}
if [ "${PI_PACKAGE_INVENTORY_READY:-0}" = 1 ]; then configure_pi_mcp_adapter; fi

# Instance-managed portal connections are applied only at eligible Pi startup.
# The merge owns its recorded registrations, never user OAuth grants or other servers.
configure_pi_mcp_portals() {
    coding_agent_is_selected pi || return 0
    [ "${PI_MCP_CONFIG_READY:-0}" = "1" ] || return 0
    PI_MCP_CONFIG_READY="$PI_MCP_CONFIG_READY" \
    SESSION_MODE="${SESSION_MODE:-default}" \
    CODEFLARE_MCP_PORTALS_JSON="${CODEFLARE_MCP_PORTALS_JSON:-[]}" \
        node /opt/codeflare/merge-pi-mcp-portals.mjs "$USER_HOME/.pi/agent/mcp-adapter.json"
}
configure_pi_mcp_portals || echo "[entrypoint] WARNING: Pi MCP portal configuration skipped; existing files preserved"

_merge_consult_llm_mcp() {
    # $1 target json, $2 config json, $3 human label
    local target="$1" cfg="$2" label="$3" tmp
    if [ -f "$target" ]; then
        if [ "${4:-0}" = "1" ] && jq -e '.mcpServers | has("consult-llm")' "$target" >/dev/null 2>&1; then
            return 0
        fi
        tmp=$(mktemp)
        if jq --argjson mcp "$cfg" '.mcpServers = ((.mcpServers // {}) + {"consult-llm": $mcp.mcpServers["consult-llm"]})' "$target" > "$tmp" 2>/dev/null; then
            mv "$tmp" "$target"
        else
            echo "[entrypoint] WARNING: could not merge consult-llm MCP config into $target (malformed?)"
            rm -f "$tmp"
            return 0
        fi
    else
        printf '%s\n' "$cfg" | jq '.' > "$target"
    fi
    echo "[entrypoint] consult-llm MCP server configured for $label"
}

_remove_consult_llm_mcp() {
    # $1 target json, $2 human label
    local target="$1" label="$2" tmp
    [ -f "$target" ] || return 0

    tmp=$(mktemp)
    if jq 'del(.mcpServers["consult-llm"])' "$target" > "$tmp" 2>/dev/null; then
        mv "$tmp" "$target"
        echo "[entrypoint] stale consult-llm MCP server removed for $label"
    else
        echo "[entrypoint] WARNING: could not remove consult-llm MCP config from $target (malformed?)"
        rm -f "$tmp"
    fi
}

_remove_disabled_consult_llm() {
    _remove_consult_llm_mcp "$USER_CLAUDE_JSON" "Claude Code"
    # Successful Pi preparation already removes recognizable generated entries.
    # Anything remaining is customized; do not repeat Claude's name-only cleanup.
    rm -rf "$USER_HOME/.claude/skills/consult-llm" "$USER_HOME/.pi/agent/skills/consult-llm" 2>/dev/null || true
}

configure_consult_llm() {
    if [ "${ENTERPRISE_MODE:-}" = "active" ]; then
        # No per-user LLM keys in enterprise; remove only Codeflare-owned consult-llm state.
        _remove_disabled_consult_llm
        echo "[entrypoint] Enterprise Mode: consult-llm disabled (no per-user LLM keys)"
        return 0
    fi

    local env_obj="{}" ok=0
    # OpenAI: Codex subscription if logged in (+ API key as fallback), else API key.
    if [ -f "$USER_HOME/.codex/auth.json" ]; then
        env_obj=$(printf '%s' "$env_obj" | jq -c '. + {"CONSULT_LLM_OPENAI_BACKEND":"codex-cli","CONSULT_LLM_CODEX_REASONING_EFFORT":"high"}')
        ok=1
        if [ -n "${CODEFLARE_OPENAI_API_KEY:-}" ]; then
            env_obj=$(printf '%s' "$env_obj" | jq -c --arg k "$CODEFLARE_OPENAI_API_KEY" '. + {"OPENAI_API_KEY":$k}')
        fi
        echo "[entrypoint] consult-llm: OpenAI -> Codex CLI (subscription)"
    elif [ -n "${CODEFLARE_OPENAI_API_KEY:-}" ]; then
        env_obj=$(printf '%s' "$env_obj" | jq -c --arg k "$CODEFLARE_OPENAI_API_KEY" '. + {"OPENAI_API_KEY":$k}')
        ok=1
        echo "[entrypoint] consult-llm: OpenAI -> API key"
    fi
    # Gemini: API key.
    if [ -n "${CODEFLARE_GEMINI_API_KEY:-}" ]; then
        env_obj=$(printf '%s' "$env_obj" | jq -c --arg k "$CODEFLARE_GEMINI_API_KEY" '. + {"GEMINI_API_KEY":$k}')
        ok=1
        echo "[entrypoint] consult-llm: Gemini -> API key"
    fi
    if [ "$ok" != "1" ]; then
        # No usable provider: remove only Codeflare-owned consult-llm state so the
        # agent cannot retain a stale server or a skill that points to one.
        _remove_disabled_consult_llm
        echo "[entrypoint] consult-llm: no usable provider; skipping (skill not seeded)"
        return 0
    fi

    # consult-llm-mcp is installed globally at image build (Dockerfile, pinned +
    # shadow-tracked in bump-shadow-pins.yml), so the MCP server invokes the global
    # bin directly from PATH — no per-session `npx -y` registry fetch / first-call
    # delay. Mirrors the context-mode pre-warm pattern.
    # Claude Code reads ~/.claude.json mcpServers.
    _merge_consult_llm_mcp "$USER_CLAUDE_JSON" \
        "$(jq -n --argjson env "$env_obj" '{"mcpServers":{"consult-llm":{"command":"consult-llm-mcp","args":[],"env":$env}}}')" \
        "Claude Code"

    # The native adapter reads mcp-adapter.json. Escape leading bangs so
    # restored literal environment values never become command-backed secrets.
    # Keep consult lazy and preserve custom existing entries.
    local pi_env_obj
    pi_env_obj=$(printf '%s' "$env_obj" | jq 'with_entries(.value |= if type == "string" and startswith("!") then "!" + . else . end)')
    if [ "${PI_MCP_CONFIG_READY:-0}" = "1" ]; then
        mkdir -p "$USER_HOME/.pi/agent"
        _merge_consult_llm_mcp "$USER_HOME/.pi/agent/mcp-adapter.json" \
            "$(jq -n --argjson env "$pi_env_obj" '{"settings":{"requestTimeoutMs":360000},"mcpServers":{"consult-llm":{"command":"consult-llm-mcp","args":[],"env":$env,"lifecycle":"lazy","idleTimeout":10,"requestTimeoutMs":360000,"directTools":"search"}}}')" \
            "Pi" "1"
    fi
}
configure_consult_llm || echo "[entrypoint] WARNING: consult-llm configuration failed; continuing startup"

# Pi web-search workflow: skip the interactive browser-curator path. Version 0.14
# fixes the former curator fallback crash, but a browser-approval UI still cannot
# function in this headless container. "auto-summary" generates the synthesized
# answer directly without attempting to open a GUI browser. pi-web-access resolves
# its OWN config dir independently of Pi's core
# ~/.pi/agent/* -- its getWebSearchConfigDir() checks PI_CODING_AGENT_DIR first, then
# XDG_CONFIG_HOME, defaulting to bare ~/.pi when neither is set (neither is set
# here) -- verified against the installed package's actual path-resolution logic,
# not assumed.
# Create-if-missing: respects a user's own workflow choice if they've set one.
PI_WEB_SEARCH_JSON="$USER_HOME/.pi/web-search.json"
if [ ! -f "$PI_WEB_SEARCH_JSON" ]; then
    mkdir -p "$(dirname "$PI_WEB_SEARCH_JSON")"
    printf '{\n  "workflow": "auto-summary"\n}\n' > "$PI_WEB_SEARCH_JSON"
    echo "[entrypoint] Pi web-search workflow set to auto-summary (headless-safe)"
fi

# ---------------------------------------------------------------------------
# Enterprise Mode agent routing. (Implements REQ-ENTERPRISE-004 / 005)
#
# In Enterprise Mode the container's outbound HTTPS to the real LLM provider
# host (api.openai.com) is transparently routed to the customer's AI Gateway
# REST API by the Container DO via platform outbound-HTTPS interception (see
# src/container/index.ts setupEnterpriseInterception +
# src/llm-interceptor.ts). The gateway URL + token live ONLY in the
# interceptor's Worker env; nothing secret is ever placed in the container, and
# the interception is platform-internal so it never traverses Cloudflare Access.
#
# This block does the container-side half of that contract:
#   1. Trust the Cloudflare containers CA so the intercepted (TLS-terminated)
#      HTTPS connections validate. HTTPS interception presents a cert signed by
#      that CA, mounted by the platform at runtime under /etc/cloudflare/certs/.
#   2. Point each agent at the constant, NON-SECRET real provider base-URL with
#      a NON-SECRET placeholder credential - just enough to put the CLI in API
#      mode. The interceptor strips the placeholder and stamps gateway auth, so
#      it never reaches the gateway.
#
# Gated strictly on ENTERPRISE_MODE=active (emitted by buildEnvVars only when
# the Worker deploy var is set). When unset the entire block is skipped, so a
# normal deployment is byte-identical to today: no CA install, no provider
# exports, no Pi models.json, and the Claude OAuth login is untouched.
if [ "${ENTERPRISE_MODE:-}" = "active" ]; then
    echo "[entrypoint] Enterprise Mode active: trusting containers CA + routing agents to the AI Gateway via outbound interception"

    # --- TLS: trust the Cloudflare containers CA ---------------------------
    # interceptOutboundHttps terminates the container's TLS with a cert signed
    # by this CA. Without trusting it the agents' HTTPS clients reject the
    # intercepted connection. Install into the system store (covers
    # curl/openssl) AND export the Node + Python env hooks (Copilot / Pi / any
    # node|python tooling use their own trust stores).
    if [ -f "$CF_CA_SRC" ]; then
        if [ "${enterprise_ca_installed_before_restore:-false}" = true ] \
            && cmp -s "$CF_CA_SRC" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt \
            && openssl verify -no-CApath -no-CAstore -CAfile /etc/ssl/certs/ca-certificates.crt "$CF_CA_SRC" >/dev/null 2>&1; then
            echo "[entrypoint] Enterprise Mode: Cloudflare containers CA still trusted after R2 restore"
        else
            cp "$CF_CA_SRC" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt 2>/dev/null \
                && update-ca-certificates >/dev/null 2>&1 \
                && echo "[entrypoint] Enterprise Mode: Cloudflare containers CA installed into system trust store" \
                || echo "[entrypoint] WARNING: could not install Cloudflare containers CA; LLM interception TLS may fail"
        fi
        export_enterprise_ca_environment

        # Keep the login-shell exports after restore and before any blocking
        # agent autostart block. Early PTYs already inherit the server's exports.
        BASHRC_FILE="$USER_HOME/.bashrc"
        if ! grep -q "# enterprise-ca-trust" "$BASHRC_FILE" 2>/dev/null; then
            touch "$BASHRC_FILE"
            CA_TRUST_TMP=$(mktemp)
            cat > "$CA_TRUST_TMP" << CA_TRUST_EOF
# enterprise-ca-trust
# Trust the Cloudflare containers CA in agent runtimes (Node/Python) so outbound
# LLM-interception TLS validates. Set before terminal-autostart launches an agent.
export NODE_EXTRA_CA_CERTS="$CF_CA_SRC"
export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
export REQUESTS_CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt"

CA_TRUST_EOF
            cat "$BASHRC_FILE" >> "$CA_TRUST_TMP"
            mv "$CA_TRUST_TMP" "$BASHRC_FILE"
            chmod 644 "$BASHRC_FILE"
            echo "[entrypoint] Enterprise Mode: CA-trust env prepended to .bashrc (agent PTYs inherit NODE_EXTRA_CA_CERTS)"
        fi
    else
        echo "[entrypoint] WARNING: $CF_CA_SRC not found; outbound HTTPS interception is unavailable (LLM calls will fail)"
    fi

    # Managed Pi cleanup: remove only Codeflare-owned configuration.
    # jq accepts multiple JSON values and syntax Pi's parser rejects. Give it
    # only the exact bytes already validated as one settings object.
    transform_enterprise_pi_settings() {
        local file="$1" routes="$2" filter="$3"
        shift 3
        local preserve_native=false
        if [ "${ENTERPRISE_PI_PERSONAL_PROVIDERS:-false}" = true ] && [ "${ENTERPRISE_PI_DEFAULT_SOURCE:-managed}" = pi-native ] \
            && [ "${CODEFLARE_OPERATOR_SESSION:-}" != true ]; then preserve_native=true; fi
        node - "$file" "$routes" "$preserve_native" <<'NODE' | jq -Rsj "$@" '
            fromjson as $data
            | ($data.settings | ('"$filter"')) as $updated
            | if $updated == ($data.original | fromjson) then $data.original else ($updated | tojson) + "\n" end'
const fs = require('node:fs');
try {
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(process.argv[2]));
  const settings = JSON.parse(original);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) process.exit(1);
  const routes = JSON.parse(process.argv[3]);
  const scope = settings.enabledModels;
  if (routes !== null && Array.isArray(scope) && scope.length > 0) {
    const ids = new Set(routes.map(id => id.toLowerCase()));
    const existing = new Set();
    const kept = scope.filter(pattern => {
      if (typeof pattern !== 'string' || /[?*\[\]]/.test(pattern)) return true;
      const match = /^([^/]+)\/([^/:]+)(?::[^/:]+)?$/.exec(pattern.trim());
      if (!match || match[1].trim().toLowerCase() !== 'codeflare-gateway') return true;
      const id = match[2].trim().toLowerCase();
      if (!ids.has(id)) return false;
      existing.add(id);
      return true;
    });
    // Let Pi resolve its saved native default exactly in the normal unscoped
    // path. Inserting a scope pattern could fuzzy-match a different model.
    const nativeFallback = kept.length === 0 && routes.length > 0 && process.argv[4] === 'true'
      && typeof settings.defaultProvider === 'string' && settings.defaultProvider !== '' && settings.defaultProvider !== 'codeflare-gateway'
      && typeof settings.defaultModel === 'string' && settings.defaultModel !== '';
    if (!nativeFallback) {
      for (const id of routes) if (!existing.has(id.toLowerCase())) kept.push(`codeflare-gateway/${id}`);
    }
    if (kept.length) settings.enabledModels = kept;
    else delete settings.enabledModels;
  }
  process.stdout.write(JSON.stringify({ original, settings }));
} catch { process.exit(1); }
NODE
    }
    read_enterprise_pi_catalog() {
        # jq accepts inputs that Pi cannot read (including streams and NaN).
        node -e 'try {
          const bytes = require("node:fs").readFileSync(process.argv[1]);
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
          if (!value || typeof value !== "object" || Array.isArray(value)) process.exit(1);
          process.stdout.write(bytes);
        } catch { process.exit(1); }' "$1"
    }
    publish_enterprise_pi_catalog() {
        read_enterprise_pi_catalog "$1" >/dev/null && mv -T -- "$1" "$2"
    }
    clear_enterprise_pi_configuration() {
        local file tmp routes="${2:-null}" catalog_ok=0
        file="$USER_HOME/.pi/agent/models.json"
        if [ -f "$file" ]; then
            if ! { tmp=$(mktemp "${file}.XXXXXX") &&
                read_enterprise_pi_catalog "$file" | jq 'del(.providers["codeflare-gateway"])' > "$tmp" 2>/dev/null && publish_enterprise_pi_catalog "$tmp" "$file"; }; then
                [ -z "${tmp:-}" ] || rm -f "$tmp"
                routes=null
                catalog_ok=1
            fi
        elif [ -e "$file" ] || [ -L "$file" ]; then
            routes=null
            catalog_ok=1
        fi
        [ "${1:-0}" = 0 ] || return "$catalog_ok"
        file="$USER_HOME/.pi/agent/settings.json"
        if [ -f "$file" ]; then
            tmp=$(mktemp "${file}.XXXXXX") || return 1
            if ! { transform_enterprise_pi_settings "$file" "$routes" 'if .defaultProvider == "codeflare-gateway" then del(.defaultProvider,.defaultModel,.defaultThinkingLevel) else . end' > "$tmp" 2>/dev/null && mv -T -- "$tmp" "$file"; }; then
                rm -f "$tmp"
                return 1
            fi
        elif [ -e "$file" ] || [ -L "$file" ]; then
            return 1
        fi
        return "$catalog_ok"
    }
    # End managed Pi cleanup.

    # Constant, NON-SECRET placeholder credential. Each agent CLI only enters
    # API/gateway mode when *some* credential is present; the interceptor strips
    # it before forwarding, so it is never a real secret and never reaches the
    # gateway. The customer's real provider key lives on the AI Gateway.
    ENTERPRISE_PLACEHOLDER_TOKEN="codeflare-enterprise"

    # Route catalog (JSON array) + default route + reasoning grade fanned by the
    # Worker (buildEnvVars) from Setup→KV. The interceptor maps each slash-free
    # handle -> dynamic/<route> on egress, so the handles stay slash-free here.
    # They MUST stay slash-free: Pi parses `a/b` in a model id as `provider/model`,
    # so a `dynamic/<route>` id would be bound to a non-existent/built-in provider
    # and never reach api.openai.com (the only intercepted host). The full catalog
    # is listed in Pi models.json; Copilot launches on the default route only.
    ENTERPRISE_ROUTE_CATALOG="${ENTERPRISE_ROUTE_CATALOG:-[]}"
    ENTERPRISE_DEFAULT_ROUTE="${ENTERPRISE_DEFAULT_ROUTE:-}"        # resolved Worker-side
    ENTERPRISE_DEFAULT_REASONING="${ENTERPRISE_DEFAULT_REASONING:-}"
    # Fallback default if the Worker sent none: first authorized catalog entry.
    if [ -z "$ENTERPRISE_DEFAULT_ROUTE" ]; then
        ENTERPRISE_DEFAULT_ROUTE="$(echo "$ENTERPRISE_ROUTE_CATALOG" | jq -r 'if type=="array" and length>0 then .[0] else "" end')"
    fi
    rm -f "${CODEFLARE_RUNTIME_ROOT:?}/enterprise-pi-startup.json"
    ENTERPRISE_CATALOG_COUNT="$(echo "$ENTERPRISE_ROUTE_CATALOG" | jq -r 'if type=="array" then length else -1 end' 2>/dev/null || echo -1)"

    if [ "$ENTERPRISE_CATALOG_COUNT" = "0" ]; then
        # An explicit empty catalog is authoritative revocation, not an invitation
        # to synthesize a model. Remove only Codeflare-managed Pi/Copilot state.
        BASHRC_FILE="$USER_HOME/.bashrc"
        touch "$BASHRC_FILE"
        EMPTY_TMP=$(mktemp)
        sed '/^# enterprise-copilot-byok$/,/^# end-enterprise-copilot-byok$/d' "$BASHRC_FILE" > "$EMPTY_TMP"
        mv "$EMPTY_TMP" "$BASHRC_FILE"
        if clear_enterprise_pi_configuration 0 '[]'; then
            echo "[entrypoint] Enterprise Mode: authoritative empty model catalog applied"
        else
            echo "[entrypoint] WARNING: authoritative empty Pi catalog cleanup incomplete"
        fi
        unset COPILOT_PROVIDER_BASE_URL COPILOT_PROVIDER_API_KEY COPILOT_MODEL COPILOT_PROVIDER_MAX_PROMPT_TOKENS COPILOT_PROVIDER_MAX_OUTPUT_TOKENS
    elif [ "$ENTERPRISE_CATALOG_COUNT" -gt 0 ]; then

    # NOTE: Claude Code is intentionally NOT configured here. It speaks the
    # Anthropic-native wire format, which the AI Gateway REST transport does not
    # carry, so it is excluded from the enterprise agent set (REQ-ENTERPRISE-003,
    # AD74). Only the OpenAI-wire-format agents (Copilot, Pi) are routed; bash
    # needs no LLM.

    ENTERPRISE_ROUTE_CONTEXT_WINDOWS="${ENTERPRISE_ROUTE_CONTEXT_WINDOWS:-}"
    [ -n "$ENTERPRISE_ROUTE_CONTEXT_WINDOWS" ] || ENTERPRISE_ROUTE_CONTEXT_WINDOWS='{}'
    ENTERPRISE_ROUTE_REASONING_LEVELS="${ENTERPRISE_ROUTE_REASONING_LEVELS:-}"
    [ -n "$ENTERPRISE_ROUTE_REASONING_LEVELS" ] || ENTERPRISE_ROUTE_REASONING_LEVELS='{}'
    ENTERPRISE_DEFAULT_CONTEXT="$(echo "$ENTERPRISE_ROUTE_CONTEXT_WINDOWS" | jq -r --arg model "$ENTERPRISE_DEFAULT_ROUTE" '.[$model] // 256000' 2>/dev/null || echo 256000)"
    ENTERPRISE_DEFAULT_LEVEL_COUNT="$(echo "$ENTERPRISE_ROUTE_REASONING_LEVELS" | jq -r --arg model "$ENTERPRISE_DEFAULT_ROUTE" 'if (.[$model] | type) == "array" then (.[$model] | length) else -1 end' 2>/dev/null || echo -1)"
    if [[ "$ENTERPRISE_DEFAULT_ROUTE" == cf-native-* ]] || [ "$ENTERPRISE_DEFAULT_LEVEL_COUNT" = "0" ]; then
        ENTERPRISE_COPILOT_OUTPUT=16384
        ENTERPRISE_COPILOT_PROMPT=$((ENTERPRISE_DEFAULT_CONTEXT > ENTERPRISE_COPILOT_OUTPUT ? ENTERPRISE_DEFAULT_CONTEXT - ENTERPRISE_COPILOT_OUTPUT : 1))
    else
        ENTERPRISE_COPILOT_OUTPUT=128000
        ENTERPRISE_COPILOT_PROMPT=920000
    fi

    # --- GitHub Copilot ----------------------------------------------------
    # BYOK against the real OpenAI host (intercepted -> gateway REST API). BYOK is
    # a 3-var contract: base URL + key + MODEL are ALL required, or the CLI never
    # enters BYOK mode and falls back to GitHub-hosted models. The model is the
    # default route's slash-free handle (Copilot cannot enumerate multiple BYOK
    # models — GitHub #3282 open — so it launches on the default route only;
    # switching routes = relaunch); the Worker interceptor maps it to the real
    # gateway route on egress. COPILOT_PROVIDER_TYPE defaults to "openai" (correct
    # for the gateway compat path), so it is left unset.
    #
    # GH_TOKEN here is a NON-SECRET placeholder (REQ-GITHUB-003): buildEnvVars
    # emits the constant placeholder in enterprise mode instead of the real token,
    # so the real per-user credential never enters the container. It still powers
    # Copilot's GitHub-hosted features (/delegate, GitHub MCP, Code Search) and git
    # push because those hit github.com / api.github.com, where the DO's
    # GitHubInterceptor (src/github-interceptor.ts) strips the placeholder and
    # stamps the real per-user token at the boundary. Per GitHub's docs a COMPLETE
    # BYOK config is used for model requests regardless of GitHub auth status, so
    # LLM traffic still flows to the gateway. Deterministic fallback if a deploy
    # ever shows Copilot using GitHub-hosted models anyway: `export
    # COPILOT_OFFLINE=true` (gateway-only; that also disables the GitHub features above).
    ENTERPRISE_COPILOT_PROMPT="${ENTERPRISE_COPILOT_PROMPT:-920000}"
    ENTERPRISE_COPILOT_OUTPUT="${ENTERPRISE_COPILOT_OUTPUT:-128000}"
    export COPILOT_PROVIDER_BASE_URL="https://api.openai.com/v1"
    export COPILOT_PROVIDER_API_KEY="$ENTERPRISE_PLACEHOLDER_TOKEN"
    export COPILOT_MODEL="$ENTERPRISE_DEFAULT_ROUTE"
    # The custom model handle is not in Copilot's built-in catalog, so Copilot warns
    # ("Model ... not in the built-in catalog. Using defaults for ...") and falls back
    # to default token limits. Advertise gpt-5.5's real window (1,050,000 ctx / 128,000
    # max output; prompt = ctx - output headroom) so context is not under-sized.
    # codeflare is a dynamic route — gpt-5.5 is the primary Copilot always hits (it
    # cannot send reasoning_effort to trigger the gemini fallback, which supports more).
    export COPILOT_PROVIDER_MAX_PROMPT_TOKENS="$ENTERPRISE_COPILOT_PROMPT"
    export COPILOT_PROVIDER_MAX_OUTPUT_TOKENS="$ENTERPRISE_COPILOT_OUTPUT"
    echo "[entrypoint] Enterprise Mode: Copilot BYOK active (base_url + key + model=$ENTERPRISE_DEFAULT_ROUTE) via interception"

    # Persist the Copilot BYOK env into .bashrc so the COPILOT AGENT inherits it.
    # Same propagation failure as the CA-trust block above: the exports just above
    # live only in THIS (entrypoint) process, and the Worker deliberately omits
    # these from the container env (see container-env-llm.test.ts). Copilot has NO
    # config file — its entire BYOK config is env-only — so a copilot PTY that does
    # not inherit these launches with no provider/url/model at all and falls back
    # to GitHub-hosted models (asks for GitHub login, ignores the custom base URL).
    # PREPENDED before the terminal-autostart block, same rationale as CA-trust.
    # Re-asserted EVERY start (not prepend-once): a changed default route must
    # overwrite a stale persisted COPILOT_MODEL on a restored home dir (Copilot is
    # env-only, no config file). Strip any prior managed block (between the two
    # sentinels) then prepend a fresh one. The explicit end-sentinel avoids the
    # blank-line-range fragility of a "sentinel..blank line" delete.
    BASHRC_FILE="$USER_HOME/.bashrc"
    touch "$BASHRC_FILE"
    COPILOT_BYOK_TMP=$(mktemp)
    cat > "$COPILOT_BYOK_TMP" << COPILOT_BYOK_EOF
# enterprise-copilot-byok
# Copilot BYOK contract (base URL + key + model + token limits), persisted so the
# copilot PTY inherits it; without this Copilot ignores the gateway and asks for GitHub
# login. The MAX_*_TOKENS vars silence the "model not in catalog" warning and right-size
# context to gpt-5.5's real 1,050,000 / 128,000 window (prompt = ctx - output headroom).
export COPILOT_PROVIDER_BASE_URL="https://api.openai.com/v1"
export COPILOT_PROVIDER_API_KEY="$ENTERPRISE_PLACEHOLDER_TOKEN"
export COPILOT_MODEL="$ENTERPRISE_DEFAULT_ROUTE"
export COPILOT_PROVIDER_MAX_PROMPT_TOKENS="$ENTERPRISE_COPILOT_PROMPT"
export COPILOT_PROVIDER_MAX_OUTPUT_TOKENS="$ENTERPRISE_COPILOT_OUTPUT"
# end-enterprise-copilot-byok

COPILOT_BYOK_EOF
    # append the existing .bashrc MINUS any previously-managed block (sentinel..sentinel)
    sed '/^# enterprise-copilot-byok$/,/^# end-enterprise-copilot-byok$/d' "$BASHRC_FILE" >> "$COPILOT_BYOK_TMP"
    mv "$COPILOT_BYOK_TMP" "$BASHRC_FILE"
    chmod 644 "$BASHRC_FILE"
    echo "[entrypoint] Enterprise Mode: Copilot BYOK env re-asserted in .bashrc (COPILOT_MODEL=$ENTERPRISE_DEFAULT_ROUTE)"

    # --- Pi ----------------------------------------------------------------
    # Pi reads custom provider config from ~/.pi/agent/models.json. Register a
    # provider pointing at the real OpenAI host (intercepted -> gateway REST API)
    # with the placeholder key and ALL slash-free route handles from the catalog
    # (Pi natively switches between them via /model), then PIN the default route
    # as the default in ~/.pi/agent/settings.json.
    #
    # Why the pin is essential: without a default, Pi may bind the request to a
    # built-in provider instead of the gateway route — a call that never reaches
    # api.openai.com, so the interceptor and gateway see nothing. (Historically the
    # worst case was amazon-bedrock, which Pi treated as authenticated from the
    # container's AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY R2 keys and SigV4-signed to
    # Bedrock; those AWS_* vars are no longer emitted in any mode — REQ-ENTERPRISE-005
    # AC6 — and auth.json is cleared to {} so no built-in provider stays authed, but
    # the pin is still required so launch binds to the gateway route.) Pinning
    # defaultProvider+defaultModel makes Pi gateway-bound on launch, zero-touch.
    # The handles are slash-free (Pi parses a slash as provider/model); the real
    # gateway route is mapped by the Worker interceptor from the slash-free handle.
    PI_GATEWAY_BASE_URL="https://api.openai.com/v1"
    PI_MODELS_JSON="$USER_HOME/.pi/agent/models.json"
    PI_SETTINGS_JSON="$USER_HOME/.pi/agent/settings.json"
    mkdir -p "$(dirname "$PI_MODELS_JSON")"

    # models.json: codeflare-gateway provider with ONE model per catalog route.
    # The authoritative empty catalog is handled above by managed-state cleanup.
    # api="openai-completions": the AI Gateway REST endpoint /ai/v1/responses is
    # currently broken on this gateway -- it rejects a valid Responses `input` body
    # with "Required value missing: messages" (it validates as chat/completions),
    # confirmed by synthetic test and gateway logs. So Pi must use the chat/completions
    # adapter, which works (200). The provider explicitly disables developer-role
    # compatibility because dynamic routes can resolve to Workers AI models such as
    # GLM-5.3, whose documented conversation roles are system/user/assistant. Without
    # that override Pi treats this api.openai.com-shaped route as native OpenAI and
    # sends its complete managed prompt as developer instead of system.
    # Caveat: gpt-5.5 rejects function tools + reasoning_effort together on
    # /v1/chat/completions. So each model advertises reasoning:true (the thinking
    # selector stays available -- Shift+Tab / /settings), but settings.json pins
    # defaultThinkingLevel to the default route's reasoning
    # grade (off/low/medium/high) so every session STARTS at that level: at "off" Pi
    # sends no reasoning_effort by default (tools-only works, 200, and the dynamic
    # route can fall back to a reasoning-capable chat/completions model). The user
    # can raise the level when a route model supports reasoning over chat/completions
    # (e.g. Gemini); gpt-5.5 stays 400 at levels above off until CF fixes
    # /ai/v1/responses -- that is the documented, user-visible tradeoff.
    # NOTE: the jq arg is named `defroute`, NOT `def`. `def` is a reserved jq
    # keyword (function definition), so `--arg def ... $def` is a compile error
    # on jq 1.6 (the Debian bookworm base image's version) — and because this is
    # an unguarded command-substitution under `set -euo pipefail`, that aborted
    # entrypoint.sh and crash-looped every enterprise container.
    # Build the provider config defensively. These jq command-substitutions run
    # under `set -euo pipefail`; an UNGUARDED failure here kills PID 1 and
    # crash-loops the container with no shipped logs (the failure mode this whole
    # section was hardened against). A malformed catalog must degrade to "Pi
    # unavailable, container stays up", never a dead container. The guards prevent
    # partial publication and remove stale managed state on generation failure.
    PI_GATEWAY_CONFIG_OK=1
    # contextWindow (REQ-ENTERPRISE-012): a dynamic route's underlying model is not
    # introspectable over the chat/completions API, so Pi falls back to its built-in 128k
    # default unless we declare it. The admin configures a per-route window in the Setup
    # wizard; the Worker fans it as ENTERPRISE_ROUTE_CONTEXT_WINDOWS (JSON map route->tokens).
    # Each model entry gets its route's window, or DEFAULT (256000, mirrors
    # DEFAULT_ROUTE_CONTEXT_WINDOW) when the route has no entry. Declaring at-or-below the
    # real model window keeps Pi's proactive compaction firing before the provider's hard
    # context limit. Default the var to {} (set -u safe); a malformed map trips the jq
    # guard below (|| OK=0 -> Pi unpinned, container stays up).
    # Default to {} when unset/empty (set -u safe). Do NOT write `${VAR:-{}}`: bash
    # treats the first `}` as the expansion terminator and appends the second as a
    # literal, so when the var IS set it yields `<value>}` — invalid JSON that fails
    # the --argjson below (PI_GATEWAY_CONFIG_OK=0 -> Pi unpinned). It only looked fine
    # for the unset case, where the default `{` + the stray `}` happened to form `{}`.
    ENTERPRISE_ROUTE_CONTEXT_WINDOWS="${ENTERPRISE_ROUTE_CONTEXT_WINDOWS:-}"
    [ -n "$ENTERPRISE_ROUTE_CONTEXT_WINDOWS" ] || ENTERPRISE_ROUTE_CONTEXT_WINDOWS='{}'
    ENTERPRISE_ROUTE_REASONING_LEVELS="${ENTERPRISE_ROUTE_REASONING_LEVELS:-}"
    [ -n "$ENTERPRISE_ROUTE_REASONING_LEVELS" ] || ENTERPRISE_ROUTE_REASONING_LEVELS='{}'
    ENTERPRISE_MODEL_DISPLAY_NAMES="${ENTERPRISE_MODEL_DISPLAY_NAMES:-}"
    [ -n "$ENTERPRISE_MODEL_DISPLAY_NAMES" ] || ENTERPRISE_MODEL_DISPLAY_NAMES='{}'
    ENTERPRISE_PROMPT_CACHE_TARGETS="${ENTERPRISE_PROMPT_CACHE_TARGETS:-}"
    [ -n "$ENTERPRISE_PROMPT_CACHE_TARGETS" ] || ENTERPRISE_PROMPT_CACHE_TARGETS='[]'
    PI_MODELS_ARRAY="$(echo "$ENTERPRISE_ROUTE_CATALOG" | jq -c \
        --arg defroute "$ENTERPRISE_DEFAULT_ROUTE" \
        --arg defaultreasoning "$ENTERPRISE_DEFAULT_REASONING" \
        --argjson cw "$ENTERPRISE_ROUTE_CONTEXT_WINDOWS" \
        --argjson routelevels "$ENTERPRISE_ROUTE_REASONING_LEVELS" \
        --argjson displaynames "$ENTERPRISE_MODEL_DISPLAY_NAMES" \
        --argjson promptcache "$ENTERPRISE_PROMPT_CACHE_TARGETS" \
        --argjson dflt 256000 '
        def canonical_levels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
        def display_name($route):
            ($displaynames[$route] // "" | if type == "string" then gsub("^\\s+|\\s+$"; "") else "" end) as $display
            | (if ($displaynames | has($route))
               then "Native Route - " else "Dynamic Route - " end)
              + (if $display != "" then $display else $route end);
        # The locked Pi serializer emits block-level checkpoints and honors cacheRetention:none.
        # Only Worker-authorized native Runtime handles opt in; no provider-wide
        # switch may leak these Anthropic fields into Dynamic/other-provider calls.
        def prompt_cache($route):
            if ($promptcache | index($route)) != null then
                {cacheControlFormat: "anthropic", supportsLongCacheRetention: false}
            else {} end;
        if ($promptcache | type) != "array" or ($promptcache | length) > 64
            or ($promptcache | any(type != "string" or (test("^cf-native-[0-9a-f-]{36}$"; "i") | not)))
            or (($promptcache | unique | length) != ($promptcache | length))
        then error("invalid prompt-cache target catalog") else . end
        |
        (if type=="array" and length>0 then . else [$defroute] end)
        | if ($defaultreasoning != "") and ((($routelevels[$defroute] // []) | index($defaultreasoning)) == null)
          then error("default reasoning is not supported by the default route")
          else .
          end
        | map(. as $route | (($routelevels[$route]) as $levels
            | if (($levels | type) != "array")
                or ($levels | any(. as $level | (canonical_levels | index($level)) == null))
                or (($levels | unique | length) != ($levels | length))
              then error("missing or invalid route reasoning levels for \($route)")
              elif ($levels | length) == 0 then {
                id: $route, name: display_name($route), reasoning: true,
                thinkingLevelMap: (canonical_levels | map({key: ., value: .}) | from_entries),
                compat: ({supportsReasoningEffort: false} + prompt_cache($route)), input: ["text", "image"],
                contextWindow: ($cw[$route] // $dflt), maxTokens: 16384
              }
              else ({
                id: $route, name: display_name($route), reasoning: true,
                thinkingLevelMap: (canonical_levels | map(. as $level | {key: $level,
                    value: (if ($levels | index($level)) != null then $level else null end)}) | from_entries),
                # Pi otherwise falls back to its 4096-token default. Reviewer
                # agents commonly need a longer final report after many tool
                # turns, and a truncated tool proposal cannot be replayed as a
                # valid call. Keep the explicit output ceiling identical for
                # discovered-level and Provider-default Native publications.
                input: ["text", "image"], contextWindow: ($cw[$route] // $dflt), maxTokens: 16384
              } + (if (prompt_cache($route) | length) > 0 then {compat: prompt_cache($route)} else {} end))
              end))' 2>/dev/null)" || PI_GATEWAY_CONFIG_OK=0
    PI_PROVIDER_CONFIG=""
    if [ "$PI_GATEWAY_CONFIG_OK" = "1" ]; then
        PI_PROVIDER_CONFIG="$(jq -n \
            --arg baseUrl "$PI_GATEWAY_BASE_URL" \
            --arg apiKey "$ENTERPRISE_PLACEHOLDER_TOKEN" \
            --argjson models "$PI_MODELS_ARRAY" '{
            providers: {
                "codeflare-gateway": {
                    baseUrl: $baseUrl,
                    api: "openai-completions",
                    apiKey: $apiKey,
                    authHeader: true,
                    compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
                    models: $models
                }
            }
        }' 2>/dev/null)" || PI_GATEWAY_CONFIG_OK=0
    fi
    # Split the managed launch hint from owner defaults when personal Pi is allowed.
    PI_PERSONAL_MANAGED_STARTUP=0
    if [ "${ENTERPRISE_PI_PERSONAL_PROVIDERS:-false}" = "true" ] \
        && [ "${ENTERPRISE_PI_DEFAULT_SOURCE:-managed}" != "pi-native" ] \
        && [ "${CODEFLARE_OPERATOR_SESSION:-}" != "true" ]; then
        PI_PERSONAL_MANAGED_STARTUP=1
    fi
    # settings.json only pins managed-only runtimes below.
    # Stage both documents before applying either; empty reasoning is provider-default.
    PI_SETTINGS_CFG=""
    if [ "$PI_GATEWAY_CONFIG_OK" = "1" ]; then
        PI_SETTINGS_CFG=$(jq -n --arg model "$ENTERPRISE_DEFAULT_ROUTE" --arg thinking "$ENTERPRISE_DEFAULT_REASONING" '
            {defaultProvider:"codeflare-gateway", defaultModel:$model}
            + (if $thinking == "" then {} else {defaultThinkingLevel:$thinking} end)') || PI_GATEWAY_CONFIG_OK=0
    fi
    PI_MODELS_STAGE=$(mktemp "${PI_MODELS_JSON}.XXXXXX") || PI_GATEWAY_CONFIG_OK=0
    PI_SETTINGS_CREATE=1
    if [ -f "$PI_SETTINGS_JSON" ]; then PI_SETTINGS_CREATE=0; fi
    PI_SETTINGS_STAGE=$(mktemp "${PI_SETTINGS_JSON}.XXXXXX") || PI_GATEWAY_CONFIG_OK=0
    if [ "$PI_GATEWAY_CONFIG_OK" = "1" ]; then
        if [ -f "$PI_MODELS_JSON" ]; then
            read_enterprise_pi_catalog "$PI_MODELS_JSON" | jq --argjson cfg "$PI_PROVIDER_CONFIG" '.providers = (.providers // {}) | .providers["codeflare-gateway"] = $cfg.providers["codeflare-gateway"]' > "$PI_MODELS_STAGE" 2>/dev/null || PI_GATEWAY_CONFIG_OK=0
        else
            printf '%s\n' "$PI_PROVIDER_CONFIG" > "$PI_MODELS_STAGE" || PI_GATEWAY_CONFIG_OK=0
        fi
        if [ "$PI_SETTINGS_CREATE" = 0 ]; then
            if [ "${ENTERPRISE_PI_PERSONAL_PROVIDERS:-false}" = "true" ] \
                && [ "${ENTERPRISE_PI_DEFAULT_SOURCE:-managed}" = "pi-native" ] \
                && [ "${CODEFLARE_OPERATOR_SESSION:-}" != "true" ]; then
                # Retain saved native defaults, but remove a previous managed pin
                # so Pi's normal native selection can honor the new default source.
                transform_enterprise_pi_settings "$PI_SETTINGS_JSON" "$ENTERPRISE_ROUTE_CATALOG" 'if .defaultProvider == "codeflare-gateway" then del(.defaultProvider,.defaultModel,.defaultThinkingLevel) else . end' > "$PI_SETTINGS_STAGE" 2>/dev/null || PI_GATEWAY_CONFIG_OK=0
            elif [ "$PI_PERSONAL_MANAGED_STARTUP" = 1 ]; then
                transform_enterprise_pi_settings "$PI_SETTINGS_JSON" "$ENTERPRISE_ROUTE_CATALOG" '.' > "$PI_SETTINGS_STAGE" 2>/dev/null || PI_GATEWAY_CONFIG_OK=0
            else
                transform_enterprise_pi_settings "$PI_SETTINGS_JSON" "$ENTERPRISE_ROUTE_CATALOG" 'del(.defaultThinkingLevel) * $cfg' --argjson cfg "$PI_SETTINGS_CFG" > "$PI_SETTINGS_STAGE" 2>/dev/null || PI_GATEWAY_CONFIG_OK=0
            fi
        elif [ -e "$PI_SETTINGS_JSON" ] || [ -L "$PI_SETTINGS_JSON" ]; then
            PI_GATEWAY_CONFIG_OK=0
        else
            if [ "${ENTERPRISE_PI_PERSONAL_PROVIDERS:-false}" = "true" ] \
                && [ "${ENTERPRISE_PI_DEFAULT_SOURCE:-managed}" = "pi-native" ] \
                && [ "${CODEFLARE_OPERATOR_SESSION:-}" != "true" ]; then
                printf '%s\n' '{}' > "$PI_SETTINGS_STAGE" || PI_GATEWAY_CONFIG_OK=0
            elif [ "$PI_PERSONAL_MANAGED_STARTUP" = 1 ]; then
                printf '%s\n' '{}' > "$PI_SETTINGS_STAGE" || PI_GATEWAY_CONFIG_OK=0
            else
                printf '%s\n' "$PI_SETTINGS_CFG" > "$PI_SETTINGS_STAGE" || PI_GATEWAY_CONFIG_OK=0
            fi
        fi
    fi
    if [ "$PI_GATEWAY_CONFIG_OK" = 1 ] && [ "$PI_PERSONAL_MANAGED_STARTUP" = 1 ]; then
        PI_STARTUP_EXTENSION="$USER_HOME/.pi/agent/extensions/codeflare-enterprise-startup.ts"
        mkdir -p "$(dirname "$PI_STARTUP_EXTENSION")" \
            && { [ "$(readlink -- "$PI_STARTUP_EXTENSION")" = /opt/codeflare/pi-web/enterprise-pi-startup.ts ] \
                || ln -sT /opt/codeflare/pi-web/enterprise-pi-startup.ts "$PI_STARTUP_EXTENSION"; } \
            && printf '%s\n' "$PI_SETTINGS_CFG" > "$CODEFLARE_RUNTIME_ROOT/enterprise-pi-startup.json" || PI_GATEWAY_CONFIG_OK=0
    fi
    if [ "$PI_GATEWAY_CONFIG_OK" = "1" ]; then
        if ! publish_enterprise_pi_catalog "$PI_MODELS_STAGE" "$PI_MODELS_JSON"; then
            PI_GATEWAY_CONFIG_OK=0
        elif [ "$PI_SETTINGS_CREATE" = 1 ]; then
            # The stage is adjacent. A hard link publishes the complete file
            # atomically without replacing a settings entry that appeared meanwhile.
            ln -T -- "$PI_SETTINGS_STAGE" "$PI_SETTINGS_JSON" 2>/dev/null || PI_GATEWAY_CONFIG_OK=0
        elif [ "$PI_PERSONAL_MANAGED_STARTUP" = 0 ] || ! cmp -s "$PI_SETTINGS_STAGE" "$PI_SETTINGS_JSON"; then
            mv -T -- "$PI_SETTINGS_STAGE" "$PI_SETTINGS_JSON" || PI_GATEWAY_CONFIG_OK=0
        fi
    fi
    rm -f "$PI_MODELS_STAGE" "$PI_SETTINGS_STAGE"
    if [ "$PI_GATEWAY_CONFIG_OK" = "1" ]; then
        echo "[entrypoint] Enterprise Mode: Pi configuration applied (requested default source=${ENTERPRISE_PI_DEFAULT_SOURCE:-managed}, catalog=$ENTERPRISE_ROUTE_CATALOG)"
    else
        if [ "$PI_PERSONAL_MANAGED_STARTUP" = 1 ]; then
            rm -f "$CODEFLARE_RUNTIME_ROOT/enterprise-pi-startup.json" || true
        fi
        # Never clean up settings when the initial check found no regular file.
        clear_enterprise_pi_configuration "$PI_SETTINGS_CREATE" || true
        echo "[entrypoint] WARNING: could not apply Pi enterprise gateway config; managed Pi routes unavailable — container stays up"
    fi
    # --- Pi configuration end ---
    else
        clear_enterprise_pi_configuration || true
        echo "[entrypoint] WARNING: malformed enterprise model catalog; managed Pi routes unavailable"
    fi

    # Routes-only model picker: clear ~/.pi/agent/auth.json so NO built-in provider is
    # authenticated. Pi only lists a provider in /model when it has auth; codeflare-gateway
    # authenticates via the models.json apiKey placeholder (NOT auth.json), so emptying
    # auth.json leaves the dynamic routes as the only selectable models. Authoritative on
    # every enterprise start so a restored/synced home dir cannot reintroduce a built-in
    # provider's stored token (e.g. the seeded openai-codex entry).
    ENTERPRISE_PI_PERSONAL_PROVIDERS="${ENTERPRISE_PI_PERSONAL_PROVIDERS:-false}"
    if [ "$ENTERPRISE_PI_PERSONAL_PROVIDERS" = "true" ] && [ "${CODEFLARE_OPERATOR_SESSION:-}" != "true" ]; then
        [ ! -f "$USER_HOME/.pi/agent/auth.json" ] || chmod 0600 "$USER_HOME/.pi/agent/auth.json"
        echo "[entrypoint] Enterprise Mode: native Pi authentication retained under group policy"
    else
        echo '{}' > "$USER_HOME/.pi/agent/auth.json"
        chmod 0600 "$USER_HOME/.pi/agent/auth.json"
        echo "[entrypoint] Enterprise Mode: cleared Pi auth.json (routes-only model picker)"
    fi
fi

# --- TLS: trust the Cloudflare containers CA for NON-ENTERPRISE OAuth sessions ---
# REQ-AGENT-078: in a non-enterprise "Connect to Cloudflare" OAuth session the
# Container DO wires interceptOutboundHttps for api.cloudflare.com /
# gateway.ai.cloudflare.com, so the platform mounts its intercept CA under
# /etc/cloudflare/certs/ and TLS-terminates those calls with a cert signed by it.
# The enterprise CA-trust block above (gated on ENTERPRISE_MODE=active) is left
# deliberately UNTOUCHED; this sibling block does the equivalent trust ONLY for the
# non-enterprise case, so wrangler/Pi/curl validate the intercepted connection
# instead of failing with SELF_SIGNED_CERT_IN_CHAIN. Gated on the CA file's
# presence AND non-enterprise: a plain deploy with no interception (no CA file) is
# byte-identical to before, and enterprise never enters this branch (it uses its
# own block). Distinct var names + heredoc delimiter keep it isolated.
CF_OAUTH_CA_SRC="/etc/cloudflare/certs/cloudflare-containers-ca.crt"
if [ "${ENTERPRISE_MODE:-}" != "active" ] && [ -f "$CF_OAUTH_CA_SRC" ]; then
    cp "$CF_OAUTH_CA_SRC" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt 2>/dev/null \
        && update-ca-certificates >/dev/null 2>&1 \
        && echo "[entrypoint] OAuth Mode: Cloudflare containers CA installed into system trust store" \
        || echo "[entrypoint] WARNING: could not install Cloudflare containers CA; intercepted api.cloudflare.com TLS may fail"
    export NODE_EXTRA_CA_CERTS="$CF_OAUTH_CA_SRC"
    export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
    export REQUESTS_CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt"

    # Persist into .bashrc so the AGENT PTYs (spawned after init; they source
    # .bashrc and do NOT inherit entrypoint's env) trust the CA — otherwise Node
    # falls back to its bundled CA list, which lacks the ephemeral containers CA,
    # and the intercepted TLS handshake fails before the request reaches the
    # interceptor. PREPENDED because the terminal-autostart block already in
    # .bashrc launches the agent inline and blocks anything after it.
    BASHRC_FILE="$USER_HOME/.bashrc"
    if ! grep -q "# cf-ca-trust" "$BASHRC_FILE" 2>/dev/null; then
        touch "$BASHRC_FILE"
        CF_OAUTH_CA_TMP=$(mktemp)
        cat > "$CF_OAUTH_CA_TMP" << CF_OAUTH_CA_EOF
# cf-ca-trust
# Trust the Cloudflare containers CA in agent runtimes (Node/Python) so the
# intercepted non-enterprise api.cloudflare.com / gateway.ai.cloudflare.com TLS
# validates. Set before terminal-autostart launches an agent.
export NODE_EXTRA_CA_CERTS="$CF_OAUTH_CA_SRC"
export SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
export REQUESTS_CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt"

CF_OAUTH_CA_EOF
        cat "$BASHRC_FILE" >> "$CF_OAUTH_CA_TMP"
        mv "$CF_OAUTH_CA_TMP" "$BASHRC_FILE"
        chmod 644 "$BASHRC_FILE"
        echo "[entrypoint] OAuth Mode: Cloudflare containers CA-trust env prepended to .bashrc (agent PTYs inherit NODE_EXTRA_CA_CERTS)"
    fi
fi

# Configure context-mode MCP server. (Implements REQ-AGENT-005)
claude_context_mode_is_selected() {
    coding_agent_is_selected claude-code
}

# context-mode (https://github.com/mksglu/context-mode) ships in two layers:
#   1. MCP server (ctx_* tools) - registered for ALL users on every session
#      so the agent always has the helper tools available. The package is
#      installed globally at Docker build time and lives at
#      /usr/local/bin/context-mode. The v2 package bundles its dependencies
#      and uses Node built-in SQLite (Node >=24.15.0).
#   2. Plugin folder (hooks + any plugin-bound rules) - ONLY delivered to
#      unlimited (Custom) tier in Pro session mode via the R2 seed filter
#      at src/lib/r2-seed.ts. The hooks auto-route tool calls and are the
#      premium behavior change; the MCP tools are always available manually.
# The MCP and hook commands invoke `context-mode` directly (no version
# arg) - the global install IS the pinned version. Version bumps land
# through the context-mode Shadow Pins job, which updates both image
# installs and the plugin pin atomically before rebuilding the image.
#
# License posture (ELv2): context-mode is licensed under Elastic License
# 2.0, which prohibits providing the software as a hosted/managed service.
# Codeflare's posture is:
#   - We do NOT redistribute context-mode source. The npm registry is
#     the canonical source; our Docker build pulls from there exactly
#     as `npx -y context-mode` would at runtime.
#   - Commercial (non-Custom) users get the MCP server registered, but
#     NO skill, rule, agent definition, or hook in our preseed instructs
#     the agent to invoke ctx_* tools. The agent's tool-selection is its
#     own, exactly as for any other listed MCP tool.
#   - The Custom (unlimited) tier with auto-routing hooks is admin-only
#     personal use, which ELv2 fully permits.
# A future contributor who adds a SessionStart-style ctx_* nudge for
# commercial users would push us over the ELv2 line. Don't do that
# without revisiting AD49 first.
CONTEXT_MODE_VERSION="2.2.20"
CONTEXT_MODE_MANIFEST="$USER_HOME/.claude/plugins/context-mode/.claude-plugin/plugin.json"
if claude_context_mode_is_selected; then
if [ -f "$CONTEXT_MODE_MANIFEST" ]; then
    # Surface the manifest version in the entrypoint log so a mismatch
    # against the build-time-installed binary (= /usr/local/bin/context-mode
    # --version output) is visible. Bumping plugin.json without a Docker
    # rebuild is a deploy ordering issue caught by this log line.
    CONTEXT_MODE_VERSION=$(jq -r '.version // "2.2.20"' "$CONTEXT_MODE_MANIFEST" 2>/dev/null || echo "2.2.20")
fi
# MCP server registration: always register the context-mode MCP server in
# ~/.claude.json (mirrors how codeflare-memory's `memory` MCP server is wired).
# The plugin folder + bare plugin.json + enabledPlugins entry mark "this
# plugin is enabled"; the actual MCP wiring is in ~/.claude.json and the
# hook wiring is in ~/.claude/settings.json. This matches the pattern used
# by codeflare-memory and codeflare-hooks (both have bare plugin.json with
# no mcpServers / no hooks blocks).
CONTEXT_MODE_MCP_CONFIG=$(jq -n '{mcpServers:{"context-mode":{command:"context-mode",args:["server","--agent","claude-code"]}}}')
if [ -f "$USER_CLAUDE_JSON" ]; then
    TMP_JSON=$(mktemp)
    if jq --argjson mcp "$CONTEXT_MODE_MCP_CONFIG" '. * $mcp' "$USER_CLAUDE_JSON" > "$TMP_JSON" 2>/dev/null; then
        mv "$TMP_JSON" "$USER_CLAUDE_JSON"
    else
        echo "[entrypoint] WARNING: Could not merge context-mode MCP config (malformed .claude.json?)"
        rm -f "$TMP_JSON"
    fi
else
    echo "$CONTEXT_MODE_MCP_CONFIG" | jq '.' > "$USER_CLAUDE_JSON"
fi
echo "[entrypoint] context-mode MCP server registered in .claude.json (version $CONTEXT_MODE_VERSION)"
fi

# ---------------------------------------------------------------------------
# Configure graphify MCP server. (Implements REQ-AGENT-023)
#
# graphify is installed at build time at /root/.local/bin/graphify (uv tool
# install graphifyy[mcp,sql,pdf]). The MCP server is invoked as
# `python3 -m graphify.serve`; the server discovers graphify-out/graph.json
# from cwd per-invocation, so no graph path is registered here.
#
# Unlike context-mode, graphify is NOT tier-gated:
#   - Plugin folder ships to ALL session modes (Standard + Pro)
#   - MCP server is registered unconditionally on session mode (capability
#     is ambient; only the SKILL + RULE + hooks that teach the agent to use
#     it are advanced-mode-only via manifest.json gating)
#
# Plays cleanly with and without context-mode: graphify's own subagent
# chunking handles main-context bounding when context-mode is absent (non-
# Custom tiers); when context-mode is present, subagent Read/Grep during
# /graphify extraction route through ctx_execute for bonus token savings.
# ---------------------------------------------------------------------------
GRAPHIFY_MANIFEST="$USER_HOME/.claude/plugins/graphify/.claude-plugin/plugin.json"
GRAPHIFY_VERSION="unknown"
if [ -f "$GRAPHIFY_MANIFEST" ]; then
    GRAPHIFY_VERSION=$(jq -r '.version // "unknown"' "$GRAPHIFY_MANIFEST" 2>/dev/null || echo "unknown")
fi
# Use the uv-isolated venv's python, not system python3. `uv tool install`
# (Dockerfile) installs graphifyy into /root/.local/share/uv/tools/graphifyy/
# and only exposes the `graphify` CLI shim on PATH - the package is invisible
# to system python3, so `python3 -m graphify.serve` would die with
# ModuleNotFoundError. Pointing the MCP server at the venv's own interpreter
# is the supported way to reach internal modules of a uv-installed tool.
#
# Run via the graphify-mcp-lazy.py wrapper rather than `-m graphify.serve`
# directly. Upstream graphify.serve sys.exit(1)s if graphify-out/graph.json
# is missing at startup; in Codeflare sessions there's no clean way to
# restart Claude Code (killing the session kills the container), so the
# server has to come up against a missing graph and hot-reload when one
# appears. The wrapper subclasses nx.DiGraph and watches the file mtime;
# tool list stays static (always 7 tools), only G's contents swap.
GRAPHIFY_PY="/root/.local/share/uv/tools/graphifyy/bin/python"
GRAPHIFY_WRAPPER="$USER_HOME/.claude/plugins/graphify/scripts/graphify-mcp-lazy.py"
# Defensive self-heal: ensure the graphify CLI shim is on the system PATH.
# The Dockerfile creates this symlink, but older images (or any container
# whose /usr/local/bin was overwritten by a bisync round-trip) will be
# missing it. Explicit repository builds and queries still need the CLI.
ensure_graphify_cli_path() {
    local graphify_bin_src="${GRAPHIFY_BIN_SRC:-/root/.local/share/uv/tools/graphifyy/bin/graphify}"
    local graphify_bin_dst="${GRAPHIFY_BIN_DST:-/usr/local/bin/graphify}"
    if [ -x "$graphify_bin_src" ] && [ ! -e "$graphify_bin_dst" ]; then
        ln -sf "$graphify_bin_src" "$graphify_bin_dst"
    fi
}
ensure_graphify_cli_path
GRAPHIFY_MCP_CONFIG=$(jq -n --arg py "$GRAPHIFY_PY" --arg wrap "$GRAPHIFY_WRAPPER" '{mcpServers:{"graphify":{command:$py,args:[$wrap]}}}')
if [ -f "$USER_CLAUDE_JSON" ]; then
    TMP_JSON=$(mktemp)
    if jq --argjson mcp "$GRAPHIFY_MCP_CONFIG" '. * $mcp' "$USER_CLAUDE_JSON" > "$TMP_JSON" 2>/dev/null; then
        mv "$TMP_JSON" "$USER_CLAUDE_JSON"
    else
        echo "[entrypoint] WARNING: Could not merge graphify MCP config (malformed .claude.json?)"
        rm -f "$TMP_JSON"
    fi
else
    echo "$GRAPHIFY_MCP_CONFIG" | jq '.' > "$USER_CLAUDE_JSON"
fi
echo "[entrypoint] graphify MCP server registered in .claude.json (version $GRAPHIFY_VERSION)"

# ---------------------------------------------------------------------------
# Configure Browser Run (Cloudflare Browser Rendering) as a real-browser
# WebFetch fallback for bot-protection, login walls, redirect chains, and
# JS-only pages. (Implements REQ-BROWSER-001 / REQ-BROWSER-003)
#
# Both coding agents get the SAME image-baked chrome-devtools-mcp server pointed at the
# Browser Run CDP /devtools WebSocket, so both have full interactive control
# (navigate, click, fill, take_screenshot, take_snapshot, resize_page for a
# mobile viewport) — the foundation the browser-e2e skill rests on:
#   - Claude Code: registered in ~/.claude.json mcpServers (canonical MCP path).
#   - Pi: registered in ~/.pi/agent/mcp-adapter.json; pi-mcp-adapter owns the MCP connection
#     through direct MCP tools after explicit lazy connection, like consult-llm
#     above. The request deadline is fixed at six minutes. Pi ALSO keeps its
#     native browser_* tools (the REST Quick
#     Actions wrapper in preseed/agents/pi/extensions/browser-run.ts) as the
#     cheap one-shot read path — markdown/content/scrape with no CDP session.
#   - GitHub Copilot: deferred (not wired yet).
#
# CDP endpoint (Claude):
#   wss://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/browser-rendering/devtools/browser?keep_alive=360000
# The Cloudflare API token is passed as an Authorization: Bearer header via
# --wsHeaders (per Cloudflare's MCP-clients doc; --wsHeaders only works with
# --wsEndpoint). The token must carry the "Browser Rendering - Edit" scope -
# CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID retain the existing browser
# credential/account projection (an administrator-owned placeholder in Enterprise).
# CLOUDFLARE_OAUTH_ACCOUNT_ID is separate owner management metadata; do not use it
# for Browser Run endpoints or overwrite the browser account globally.
#
# Double gate, both must hold (otherwise NOT registered, so default/standard
# sessions and deployments without a CF token are byte-identical to today):
#   1. SESSION_MODE=advanced  - browser fallback is a Pro/advanced affordance,
#      matching the existing advanced-only MCP gating.
#   2. CLOUDFLARE_API_TOKEN non-empty - no token, no remote browser; the
#      registration would no-op (and CLOUDFLARE_ACCOUNT_ID is needed for the
#      endpoint URL), so we require both before wiring it up.
remove_owned_browser_mcp_servers() {
    local config_path="$1"
    local owned_names="$2"
    [ -f "$config_path" ] || return 0

    local tmp_json
    tmp_json=$(mktemp)
    if jq --argjson names "$owned_names" --arg bin "${CHROME_DEVTOOLS_MCP_BIN:-/opt/codeflare/bin/chrome-devtools-mcp}" '
        # Recognize complete generated constructors, not names or current credentials.
        # Unknown/custom fields make ownership ambiguous, so preserve the entry.
        def owned($name):
            try (
                if type != "object" then false
                elif $name == "chrome-devtools" then
                    keys == ["args", "command", "timeout"]
                    and .command == $bin and .timeout == 360000
                    and (.args | type == "array" and length == 2)
                    and (.args[0] | test("^--wsEndpoint=wss://api\\.cloudflare\\.com/client/v4/accounts/[A-Za-z0-9_-]+/browser-rendering/devtools/browser\\?keep_alive=1200000$"))
                    and (.args[1] | startswith("--wsHeaders="))
                    and (.args[1] | ltrimstr("--wsHeaders=") | fromjson
                        | keys == ["Authorization"]
                        and (.Authorization | type == "string" and startswith("Bearer ") and length > 7))
                elif $name == "browser-run" then
                    keys == ["args", "command", "env", "timeout"]
                    and .command == "node" and .timeout == 360000
                    and .args == ["/opt/codeflare/browser-run-mcp/index.mjs"]
                    and (.env | keys == ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]
                        and (.CLOUDFLARE_ACCOUNT_ID | type == "string" and test("^[A-Za-z0-9_-]+$"))
                        and (.CLOUDFLARE_API_TOKEN | type == "string" and length > 0))
                else false end
            ) catch false;
        . as $original
        | reduce $names[] as $name (. ;
            if (.mcpServers[$name] | owned($name)) then del(.mcpServers[$name]) else . end)
        | if . == $original then empty
          elif ((.mcpServers // {}) | length) == 0 then del(.mcpServers) else . end
    ' "$config_path" > "$tmp_json" 2>/dev/null; then
        if [ -s "$tmp_json" ]; then mv "$tmp_json" "$config_path"; else rm -f "$tmp_json"; fi
    else
        echo "[entrypoint] WARNING: Could not remove disabled Browser Run MCP config from $config_path (malformed JSON?)"
        rm -f "$tmp_json"
    fi
}

if [ "${SESSION_MODE:-default}" = "advanced" ] \
   && [ -n "${CLOUDFLARE_API_TOKEN:-}" ] \
   && [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
    CDP_WS_ENDPOINT="wss://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/browser-rendering/devtools/browser?keep_alive=1200000"
    # --wsHeaders takes a JSON string; build it with jq so the bearer token is
    # safely encoded, then pass it as a single --wsHeaders=<json> arg.
    CDP_WS_HEADERS=$(jq -nc --arg auth "Bearer $CLOUDFLARE_API_TOKEN" '{Authorization:$auth}')

    # Claude Code (~/.claude.json) - mirror the graphify MCP merge. Use the
    # Dockerfile-baked chrome-devtools-mcp bin so Claude startup never pays a
    # runtime npx resolve/download/extract cost. The Dockerfile owns the version
    # pin and the bump-shadow-pins workflow updates that single source of truth.
    CDP_MCP_BIN="${CHROME_DEVTOOLS_MCP_BIN:-/opt/codeflare/bin/chrome-devtools-mcp}"
    BROWSER_MCP_CLAUDE=$(jq -n --arg bin "$CDP_MCP_BIN" --arg ep "$CDP_WS_ENDPOINT" --arg hdr "$CDP_WS_HEADERS" \
        '{mcpServers:{"chrome-devtools":{command:$bin,args:[("--wsEndpoint=" + $ep),("--wsHeaders=" + $hdr)],timeout:360000}}}')
    if [ -f "$USER_CLAUDE_JSON" ]; then
        TMP_JSON=$(mktemp)
        if jq --argjson mcp "$BROWSER_MCP_CLAUDE" '. * $mcp' "$USER_CLAUDE_JSON" > "$TMP_JSON" 2>/dev/null; then
            mv "$TMP_JSON" "$USER_CLAUDE_JSON"
        else
            echo "[entrypoint] WARNING: Could not merge chrome-devtools MCP config (malformed .claude.json?)"
            rm -f "$TMP_JSON"
        fi
    else
        echo "$BROWSER_MCP_CLAUDE" | jq '.' > "$USER_CLAUDE_JSON"
    fi
    echo "[entrypoint] chrome-devtools MCP server registered in .claude.json (Cloudflare Browser Run)"

    # Pi uses the same interactive server through the native MCP adapter.
    # Lazy servers connect only on explicit request; direct MCP tools coexist
    # with the native one-shot browser_* REST read surface.
    BROWSER_MCP_PI=$(jq -n --arg bin "$CDP_MCP_BIN" --arg ep "$CDP_WS_ENDPOINT" --arg hdr "$CDP_WS_HEADERS" \
        '{mcpServers:{"chrome-devtools":{command:$bin,args:[("--wsEndpoint=" + $ep),("--wsHeaders=" + $hdr)],lifecycle:"lazy",idleTimeout:10,requestTimeoutMs:360000,directTools:"search"}}}')
    PI_MCP_JSON="$USER_HOME/.pi/agent/mcp-adapter.json"
    if [ "${PI_MCP_CONFIG_READY:-0}" = "1" ]; then
        mkdir -p "$USER_HOME/.pi/agent"
        if [ -f "$PI_MCP_JSON" ] && jq -e '.mcpServers | has("chrome-devtools")' "$PI_MCP_JSON" >/dev/null 2>&1; then
            # Keep custom settings and credentials; use the documented bounded
            # twenty-minute Browser Run inactivity window for session reuse.
            # RPC/navigation budgets stay separate and unchanged. Do not rewrite
            # unrelated browser services or authorization headers.
            node - "$PI_MCP_JSON" <<'NODE'
const fs = require('node:fs');
const path = process.argv[2];
const config = JSON.parse(fs.readFileSync(path, 'utf8'));
const browser = config.mcpServers['chrome-devtools'];
let changed = false;
if (Array.isArray(browser?.args)) {
  browser.args = browser.args.map(arg => {
    if (typeof arg !== 'string' || !arg.startsWith('--wsEndpoint=')) return arg;
    try {
      const url = new URL(arg.slice('--wsEndpoint='.length));
      if (url.protocol !== 'wss:' || url.hostname !== 'api.cloudflare.com'
        || url.port || url.username || url.password
        || !/^\/client\/v4\/accounts\/[^/]+\/browser-rendering\/devtools\/browser$/.test(url.pathname)) return arg;
      if (url.searchParams.getAll('keep_alive').length === 1 && url.searchParams.get('keep_alive') === '1200000') return arg;
      url.searchParams.set('keep_alive', '1200000');
      changed = true;
      return '--wsEndpoint=' + url.toString();
    } catch { return arg; }
  });
}
if (changed) fs.writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
NODE
        elif [ -f "$PI_MCP_JSON" ]; then
            TMP_JSON=$(mktemp)
            if jq --argjson mcp "$BROWSER_MCP_PI" '. * $mcp' "$PI_MCP_JSON" > "$TMP_JSON" 2>/dev/null; then
                mv "$TMP_JSON" "$PI_MCP_JSON"
            else
                echo "[entrypoint] WARNING: Could not merge chrome-devtools MCP config into Pi mcp-adapter.json (malformed?)"
                rm -f "$TMP_JSON"
            fi
        else
            echo "$BROWSER_MCP_PI" | jq '.' > "$PI_MCP_JSON"
        fi
        echo "[entrypoint] chrome-devtools MCP server registered in Pi mcp-adapter.json (Cloudflare Browser Run)"
    fi

    # Claude (~/.claude.json) - the cheap one-shot page-read surface (markdown /
    # content / scrape), giving Claude parity with Pi's native browser_* tools.
    # Backed by /opt/codeflare/browser-run-mcp (built in the Dockerfile). The CF
    # token + account are passed in the server's scoped env. With this, both
    # agents have BOTH surfaces: interactive (chrome-devtools) + markdown (REST).
    BROWSER_RUN_MCP_CLAUDE=$(jq -n --arg tok "$CLOUDFLARE_API_TOKEN" --arg acct "$CLOUDFLARE_ACCOUNT_ID" \
        '{mcpServers:{"browser-run":{command:"node",args:["/opt/codeflare/browser-run-mcp/index.mjs"],timeout:360000,env:{CLOUDFLARE_API_TOKEN:$tok,CLOUDFLARE_ACCOUNT_ID:$acct}}}}')
    if [ -f "$USER_CLAUDE_JSON" ]; then
        TMP_JSON=$(mktemp)
        if jq --argjson mcp "$BROWSER_RUN_MCP_CLAUDE" '. * $mcp' "$USER_CLAUDE_JSON" > "$TMP_JSON" 2>/dev/null; then
            mv "$TMP_JSON" "$USER_CLAUDE_JSON"
        else
            echo "[entrypoint] WARNING: Could not merge browser-run MCP config into .claude.json (malformed?)"
            rm -f "$TMP_JSON"
        fi
    else
        echo "$BROWSER_RUN_MCP_CLAUDE" | jq '.' > "$USER_CLAUDE_JSON"
    fi
    echo "[entrypoint] browser-run MCP server registered in .claude.json (Cloudflare Browser Run markdown/content/scrape)"
else
    # No Browser Run token configured (or not an advanced session): remove restored
    # Codeflare-owned registrations as well as skills. User-defined MCP servers stay
    # untouched, while stale bearer-bearing Browser Run entries cannot survive a mode
    # or credential change.
    remove_owned_browser_mcp_servers "$USER_CLAUDE_JSON" '["chrome-devtools","browser-run"]'
    # Pi preparation already removes positively recognized generated entries.
    # Its remaining entries are user-owned or ambiguous, including on failure.
    rm -rf "$USER_HOME/.claude/skills/browser-run" "$USER_HOME/.claude/skills/browser-e2e" \
           "$USER_HOME/.pi/agent/skills/browser-run" "$USER_HOME/.pi/agent/skills/browser-e2e" 2>/dev/null || true
    echo "[entrypoint] Browser Run not configured; owned MCP registrations and browser skills removed"
fi

# Configure Claude Code settings.json with hooks (advanced) or just settings (default)
PLUGIN_DIR="$USER_HOME/.claude/plugins"
if [ "${SESSION_MODE:-default}" = "advanced" ]; then
    # PreToolUse retains unrelated guards and snapshots merge-triggered checkout state.
    # SessionStart and PostToolUse call git-push-review-reminder.sh; PostToolUseFailure
    # removes an exact tool-scoped merge snapshot. Successful completion resolves
    # the active checkout after planned exposures and honors user-scoped exact
    # completion. Successful checked-out-branch push, PR creation, and PR
    # reopen emit the automatic plan; other misses ask the neutral choice.
    # Stop inspects only the current-session
    # offset, writes completion after canonical terminal triage, and emits the
    # separate FIX reminder. No hook reads clone-local review checkpoints,
    # bypass files, counters, or recovery plans.
    # Base advanced-mode hooks (codeflare-memory + codeflare-hooks).
    #
    # Issue #317 / #319: both review-reminder (PostToolUse) AND
    # block-attributed-commits (PreToolUse) are registered on BOTH the Bash
    # matcher AND the MCP shell-tool matcher (mcp__context-mode__ctx_execute,
    # mcp__context-mode__ctx_batch). The MCP entries are added
    # unconditionally — not gated on context-mode plugin presence — so the
    # configuration is uniform across users with and without context-mode:
    #
    #   - Users WITHOUT context-mode: the MCP matcher exists in settings.json
    #     but the MCP tools themselves are never invoked, so the entry is
    #     inert. Adds zero overhead and zero behavior change.
    #   - Users WITH context-mode: when enforce-ctx-mode.sh denies `gh pr
    #     create` / `gh pr merge` in Bash and forces them through
    #     ctx_execute, the review-reminder still fires from the MCP matcher
    #     AND block-attributed-commits still catches attribution lines in
    #     `gh pr create --body "...Co-Authored-By..."` redirected through
    #     ctx_execute. Closes the silent-bypass discovered in ai-news-digest
    #     PR #247 and the matching bug-class flagged by issue #319 in the
    #     enforce-review-spawn Stop hook.
    #
    # disableAgentView turns off background agents' agent view and its
    # supervisor. Agent view takes over the terminal with a full-screen
    # dispatch/session switcher, which is unusable on a phone — the swipe
    # navigation fights the mobile terminal. Background subagents themselves
    # still run, so the memory/vault capture hooks are unaffected — verified
    # under Claude Code 2.1.219 on 2026-07-25 by running a session with the
    # setting on and watching background subagents spawn and complete. The
    # capture hooks depend on that half, and it fails silently if it breaks,
    # so re-check it when the pinned CLI version moves.
    SETTINGS_CONFIG='{"skipDangerousModePermissionPrompt":true,"disableAgentView":true,"preferredNotifChannel":"ghostty","hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"if":"Bash(git *)","type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/block-attributed-commits.sh"},{"if":"Bash(gh *)","type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/block-attributed-commits.sh"},{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/block-local-builds.sh"},{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]},{"matcher":"mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/block-attributed-commits.sh"},{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]},{"matcher":"mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/block-local-builds.sh"}]}],"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]},{"matcher":"mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]}],"PostToolUseFailure":[{"matcher":"Bash","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]},{"matcher":"mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]}],"Stop":[{"matcher":"","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/enforce-review-spawn.sh","asyncRewake":true,"rewakeSummary":"Review directive","rewakeMessage":"Review directive from the SDD review gate (working as designed):"}]}],"SessionStart":[{"matcher":"","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-hooks/scripts/git-push-review-reminder.sh"}]},{"matcher":"compact","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-memory/scripts/post-compaction-recall.sh"}]}],"UserPromptSubmit":[{"matcher":"","hooks":[{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-memory/scripts/memory-capture.sh"},{"type":"command","command":"bash '"$PLUGIN_DIR"'/codeflare-vault/scripts/vault-monitor-hook.sh"}]}]}}'
    # context-mode hooks (Custom tier only, gated on plugin manifest presence).
    # Implements REQ-AGENT-005. Same four hooks the upstream context-mode
    # plugin would self-register via hooks.json — we wire them through
    # settings.json instead so it follows the same pattern as the other
    # plugins (bare plugin.json, real wiring in entrypoint).
    if [ -f "$CONTEXT_MODE_MANIFEST" ]; then
        # enforce-ctx-mode.sh Bash/WebFetch/Grep deny-gate REMOVED: it forced
        # every shell command through ctx_execute and caused cascading
        # "Cancelled: parallel tool call" failures. context-mode stays as a
        # TOOL (MCP server + the indexing pretooluse/posttooluse/precompact/
        # sessionstart hooks below); only the deny-gate is gone. The prune
        # regex further down still lists enforce-ctx-mode.sh so any stale
        # settings.json carrying the old gate gets it stripped on startup.
        CTX_HOOKS=$(jq -n '{
          PreToolUse: [
            {matcher:"Bash|Read|WebFetch|Grep|Glob|Agent",hooks:[{type:"command",command:"context-mode hook claude-code pretooluse"}]}
          ],
          PostToolUse: [{matcher:"Bash|Read|WebFetch|Grep|Glob",hooks:[{type:"command",command:"context-mode hook claude-code posttooluse"}]}],
          PreCompact: [{matcher:"",hooks:[{type:"command",command:"context-mode hook claude-code precompact"}]}],
          SessionStart: [{matcher:"",hooks:[{type:"command",command:"context-mode hook claude-code sessionstart"}]}]
        }')
        SETTINGS_CONFIG=$(echo "$SETTINGS_CONFIG" | jq --argjson ctx "$CTX_HOOKS" '
          .hooks as $h | .hooks = (
            ($h | keys) + ($ctx | keys) | unique |
            map(. as $k | {key: $k, value: (($h[$k] // []) + ($ctx[$k] // []))}) |
            from_entries
          )
        ')
        echo "[entrypoint] Advanced mode: context-mode hooks added to settings.json (version $CONTEXT_MODE_VERSION)"
    fi
    # Path-only checkout hint. No graph access until a Graphify tool is called.
    if [ -f "$GRAPHIFY_MANIFEST" ]; then
        SETTINGS_CONFIG=$(echo "$SETTINGS_CONFIG" | jq --arg dir "$PLUGIN_DIR" '
          {type:"command",command:("bash " + $dir + "/graphify/scripts/graphify-active-repo.sh")} as $track |
          .hooks.PostToolUse += [
            {matcher:"Bash|Edit|Write|Read|NotebookEdit",hooks:[$track]},
            {matcher:"mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch",hooks:[$track]}
          ]
        ')
    fi
    # Hardening: validate SETTINGS_CONFIG is well-formed JSON before it
    # reaches the settings.json merge below. The literal heredoc-style
    # quoting on line ~1163 uses interleaved `'"$PLUGIN_DIR"'` insertions —
    # a single typo (missing close-quote, stray comma) produces a string
    # bash accepts but Claude Code silently rejects at runtime, hooks just
    # never fire. Fail loudly here instead.
    if ! printf '%s' "$SETTINGS_CONFIG" | jq empty 2>/dev/null; then
        echo "[entrypoint] FATAL: SETTINGS_CONFIG is not valid JSON after assembly" >&2
        echo "[entrypoint] First 200 chars: $(printf '%s' "$SETTINGS_CONFIG" | cut -c1-200)" >&2
        exit 1
    fi
    echo "[entrypoint] Advanced mode: configuring settings.json with hooks"
else
    # disableAgentView: see the rationale above the advanced-mode literal —
    # agent view's full-screen switcher is unusable on mobile.
    SETTINGS_CONFIG='{"skipDangerousModePermissionPrompt":true,"disableAgentView":true,"preferredNotifChannel":"ghostty"}'
    echo "[entrypoint] Default mode: configuring settings.json without hooks"
fi

# Herdr consumes Claude's inner OSC notifications. Add one fixed permission
# hook whose helper is inert outside a managed Herdr pane.
HERDR_NOTIFICATION_HOOKS=$(jq -n '{
  Notification: [
    {matcher:"permission_prompt",hooks:[{type:"command",command:"/usr/local/bin/codeflare-agent-event input-required"}]}
  ]
}')
SETTINGS_CONFIG=$(printf '%s' "$SETTINGS_CONFIG" | jq --argjson notify "$HERDR_NOTIFICATION_HOOKS" '
  .hooks as $hooks | .hooks = (
    (($hooks // {}) | keys) + ($notify | keys) | unique |
    map(. as $key | {key: $key, value: ((($hooks // {})[$key] // []) + ($notify[$key] // []))}) |
    from_entries
  )
')

SETTINGS_FILE="$USER_CLAUDE_DIR/settings.json"
# R2 restore can remove the empty directory created before synchronization.
mkdir -p "$USER_CLAUDE_DIR"
if [ -f "$SETTINGS_FILE" ]; then
    TMP_SETTINGS=$(mktemp)
    JQ_ERR=$(mktemp)
    # Implements REQ-AGENT-099
    # Merge non-hooks settings with *, rebuild hooks separately to avoid
    # jq array-replace destroying user-added hooks or leaving stale managed hooks.
    # "Managed" = command path contains plugins/(codeflare-(hooks|memory|
    # vault)|graphify)/scripts/ (anchored on the literal `plugins/` segment
    # so unrelated future directories with the same basename cannot match),
    # invokes enforce-ctx-mode.sh through an exact legacy managed-home
    # command, not a matching workspace path or a pathname mentioned as data,
    # references context-mode-cache-heal.mjs (a SessionStart hook an older
    # context-mode self-installed by bare path; it repairs symlinks under
    # ~/.claude/plugins/cache/, which this product never populates because
    # context-mode is installed from npm and registered as an MCP server
    # directly, so it is inert here and only ever surfaced as a hook error.
    # Its object is retired from R2 in the same release, and the registration
    # is pruned here so deleting the file cannot leave a dangling command),
    # OR is a context-mode hook invocation (any of: bare `context-mode`,
    # `bunx context-mode@*`, or `npx -y context-mode@*` for legacy compat
    # with sessions that still have stale settings.json from before the
    # build-time install landed). Adding to MANAGED_HOOKS_REGEX must
    # happen here AND in any other place that prunes managed hooks.
    if jq --argjson cfg "$SETTINGS_CONFIG" '
      def quoted_hook_paths:
        ., ("\"" + . + "\""), ("\u0027" + . + "\u0027");
      def legacy_context_hook:
        (.command // "") as $command |
        [
          ["bash", "/home/user/.claude/hooks/enforce-ctx-mode.sh"],
          ["bash", "/home/user/.claude/plugins/context-mode/scripts/enforce-ctx-mode.sh"],
          ["node", "/home/user/.claude/hooks/context-mode-cache-heal.mjs"],
          ["", "/home/user/.claude/hooks/context-mode-cache-heal.mjs"]
        ] | any(.[]; .[0] as $launcher | .[1] as $target |
          any($target | quoted_hook_paths;
            $command == (if $launcher == "" then . else $launcher + " " + . end)));
      . as $orig |
      (del(.hooks) * ($cfg | del(.hooks))) +
      {hooks: (
        (($orig.hooks // {}) | keys) + (($cfg.hooks // {}) | keys) | unique |
        map(. as $type |
          ($orig.hooks[$type] // []) as $existArr |
          ($cfg.hooks[$type] // []) as $cfgArr |
          {key: $type, value: (
            [($existArr[] | .matcher // ""), ($cfgArr[] | .matcher // "")] | unique |
            map(. as $m |
              [$existArr[] | select((.matcher // "") == $m) | (.hooks // [])[] |
                select((legacy_context_hook or ((.command // "") | test("plugins/(codeflare-(hooks|memory|vault)|graphify)/scripts/|/usr/local/bin/codeflare-agent-event|(^context-mode |(bunx|npx) (-y )?context-mode@.* hook claude-code)"))) | not)
              ] as $user |
              [$cfgArr[] | select((.matcher // "") == $m) | (.hooks // [])[]] as $mgr |
              {matcher: $m, hooks: ($user + $mgr)}
            ) | map(select(.hooks | length > 0))
          )}
        ) | from_entries |
        with_entries(select(.value | length > 0))
      )}
    ' "$SETTINGS_FILE" > "$TMP_SETTINGS" 2>"$JQ_ERR"; then
        mv "$TMP_SETTINGS" "$SETTINGS_FILE"
    else
        echo "[entrypoint] WARNING: Could not merge settings config: $(cat "$JQ_ERR")"
        rm -f "$TMP_SETTINGS"
    fi
    rm -f "$JQ_ERR"
else
    echo "$SETTINGS_CONFIG" | jq '.' > "$SETTINGS_FILE"
fi

# Grant context-mode unrestricted file reads. context-mode confines
# ctx_execute_file / ctx_index / ctx_fetch_and_index to the project root unless a
# host `Read(...)` allow rule covers the target path (its sandbox-bypass guard,
# issue #852). Without a broad rule, processing user-provided files outside the
# workspace (e.g. ~/Uploads, /tmp) is blocked. Seed a `Read(/**)` allow so every
# session can read any path the user hands it. Runs after the settings merge so it
# applies in both default and advanced mode; idempotent via unique.
if [ -f "$SETTINGS_FILE" ]; then
    TMP_PERM=$(mktemp)
    if jq '
      .permissions = (.permissions // {}) |
      .permissions.allow = (((.permissions.allow // []) + ["Read(/**)"]) | unique)
    ' "$SETTINGS_FILE" > "$TMP_PERM" 2>/dev/null; then
        mv "$TMP_PERM" "$SETTINGS_FILE"
        echo "[entrypoint] Seeded Read(/**) permission so context-mode can read files outside the workspace"
    else
        echo "[entrypoint] WARNING: could not seed Read(/**) permission (malformed settings.json?)"
        rm -f "$TMP_PERM"
    fi
fi

# Ensure hook files in ~/.claude/hooks/ are executable. context-mode self-installs
# context-mode-cache-heal.mjs as a SessionStart hook and calls it via its shebang
# (#!/usr/bin/env node); /bin/sh refuses to exec a non-executable file with
# "Permission denied", surfacing in the UI as "SessionStart hook error". The bit is
# lost on the restore from R2, which carries content but not POSIX modes. Repair on
# every entrypoint run; bisync_with_r2 repeats it after each sync, which is what
# actually survives a round-trip mid-session.
repair_hook_exec_bits

# Enable plugins (silently skipped if plugin files absent in default mode).
# context-mode and graphify are conditionally enabled via the preseed-plugin gates.
if claude_context_mode_is_selected && [ -f "$CONTEXT_MODE_MANIFEST" ]; then
    PLUGINS_CONFIG='{"enabledPlugins":{"codeflare-memory":true,"codeflare-hooks":true,"context-mode":true}}'
    echo "[entrypoint] context-mode plugin enabled (preseed manifest present)"
else
    PLUGINS_CONFIG='{"enabledPlugins":{"codeflare-memory":true,"codeflare-hooks":true}}'
fi
if [ -f "$GRAPHIFY_MANIFEST" ]; then
    PLUGINS_CONFIG=$(echo "$PLUGINS_CONFIG" | jq '.enabledPlugins["graphify"] = true')
    echo "[entrypoint] graphify plugin enabled (preseed manifest present)"
fi
if [ -f "$USER_CLAUDE_JSON" ]; then
    TMP_PLUGINS=$(mktemp)
    if jq --argjson cfg "$PLUGINS_CONFIG" '. * $cfg' "$USER_CLAUDE_JSON" > "$TMP_PLUGINS" 2>/dev/null; then
        mv "$TMP_PLUGINS" "$USER_CLAUDE_JSON"
    else
        echo "[entrypoint] WARNING: Could not merge plugin enablement (malformed .claude.json?)"
        rm -f "$TMP_PLUGINS"
    fi
else
    echo "$PLUGINS_CONFIG" | jq '.' > "$USER_CLAUDE_JSON"
fi
echo "[entrypoint] codeflare-memory and codeflare-hooks plugins enabled in .claude.json"

# Configure git credential helper for pre-configured deploy tokens
if [ -n "${GH_TOKEN:-}" ]; then
    git config --global credential.helper '!f() { echo "username=x-access-token"; echo "password=$GH_TOKEN"; }; f'
    echo "[entrypoint] Git credential helper configured for GH_TOKEN"
fi

# === Fast Start: tool-specific config files ===
configure_fast_start_tool_settings() {
    if [ "${FAST_CLI_START:-true}" != "false" ]; then
        # Codex: dismiss version notification (excluded from rclone sync)
        mkdir -p "$USER_HOME/.codex"
        echo '{"dismissed_version":"999.0.0"}' > "$USER_HOME/.codex/version.json"
    else
        # Fast Start OFF: remove Codeflare's settings-file suppressors so tools can
        # run their normal update path.
        if [ -f "$USER_HOME/.codex/version.json" ] && grep -q '"dismissed_version"[[:space:]]*:[[:space:]]*"999\.0\.0"' "$USER_HOME/.codex/version.json"; then
            rm -f "$USER_HOME/.codex/version.json"
        fi
    fi
}
configure_fast_start_tool_settings

configure_tab_autostart
}

restore_startup_repositories() (
# REQ-GITHUB-014 / REQ-GITHUB-015: repository restore at container start.
report_startup_handover() {
    # Restoring a saved repository on a later generation is not a new handover.
    [ "${SESSION_MODE:-}" = advanced ] && [ "${CODEFLARE_PI_GENERATION:-${CODEFLARE_HERMES_GENERATION:-}}" = 1 ] \
        && [ "$clone_repo" = "${GIT_CLONE_REPO:-}" ] && [ -n "${CONTAINER_AUTH_TOKEN:-}" ] || return 0
    printf 'Authorization: Bearer %s\nX-Codeflare-Clone-Path: %s\n' "$CONTAINER_AUTH_TOKEN" "$CLONE_DIR" \
        | curl --silent --fail --max-time 2 --output /dev/null -X POST -H @- \
            http://127.0.0.1:8080/internal/startup-clone-complete || true
}
clone_targets="${GIT_CLONE_TARGETS:-}"
if [ -z "$clone_targets" ] && [ -n "${GIT_CLONE_REPO:-}" ]; then
    if [ -n "${GIT_CLONE_REF:-}" ]; then
        clone_targets="${GIT_CLONE_REPO}#${GIT_CLONE_REF}"
    else
        clone_targets="$GIT_CLONE_REPO"
    fi
fi
outcome=complete
attempted=0
if [ -n "$clone_targets" ]; then
    # This function owns a subshell. Git and its helpers inherit its nice
    # level without slowing the entrypoint or the interactive Pi launchers.
    case "${CODEFLARE_PI_SURFACE:-}" in
        chat|terminal) renice -n 19 "$BASHPID" >/dev/null 2>&1 || true ;;
    esac
    clone_per_repo_timeout="${GIT_CLONE_PER_REPO_TIMEOUT_SECONDS:-120}"
    # A malformed override must not abort startup under `set -euo pipefail`
    # (this block is documented as fail-open); fall back to the default.
    clone_total_budget="${GIT_CLONE_TOTAL_BUDGET_SECONDS:-180}"
    case "$clone_total_budget" in
        ''|*[!0-9]*) clone_total_budget=180 ;;
    esac
    clone_deadline=$(( $(date +%s) + clone_total_budget ))
    for clone_target in $clone_targets; do
        if [ "$(date +%s)" -ge "$clone_deadline" ]; then
            outcome=issues
            echo "[entrypoint] clone budget exhausted; skipping remaining repositories"
            break
        fi
        clone_repo="${clone_target%%#*}"
        clone_ref=""
        case "$clone_target" in
            *#*) clone_ref="${clone_target#*#}" ;;
        esac
        clone_remote="${clone_repo%.git}"
        # Defense-in-depth: re-validate repo/ref shape here (mirrors
        # host/src/git-clone.ts and src/lib/clone-targets.ts) so the restore
        # path fails closed like the running-session path; rejects an
        # option-leading dash in the ref and a . / .. repo name that would
        # escape the workspace dir.
        if ! printf '%s' "$clone_repo" | grep -qE '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' \
           || [ "${clone_repo##*/}" = '.' ] || [ "${clone_repo##*/}" = '..' ] \
           || { [ -n "$clone_ref" ] && ! printf '%s' "$clone_ref" | grep -qE '^[A-Za-z0-9._/][A-Za-z0-9._/-]*$'; }; then
            outcome=issues
            echo "[entrypoint] Skipping clone: invalid repo/ref"
            continue
        fi
        repo_name="${clone_repo##*/}"
        CLONE_DIR="$USER_WORKSPACE/$repo_name"
        if [ -e "$CLONE_DIR" ]; then
            echo "[entrypoint] Skipping clone: $CLONE_DIR already exists (collision refuse)"
            continue
        fi
        if [ "$attempted" = 0 ] && [ -n "${CODEFLARE_CLONE_RESTORE_FLAG_FILE:-}" ]; then
            touch "$CODEFLARE_CLONE_RESTORE_FLAG_FILE.running"
        fi
        attempted=1
        echo "[entrypoint] Cloning $clone_repo into $CLONE_DIR"
        if [ -n "$clone_ref" ]; then
            # Fetch all branches once. A deleted saved ref must not prevent an
            # otherwise usable checkout, and local ref selection shares the clone timeout.
            if ! clone_stage=$(mktemp -d -- "$USER_WORKSPACE/.restore-XXXXXX"); then
                outcome=issues
                echo "[entrypoint] could not stage clone for $clone_repo; continuing startup"
                continue
            fi
            if GIT_TERMINAL_PROMPT=0 timeout "$clone_per_repo_timeout" bash -c '
                repo=$1 ref=$2 remote=$3 dir=$4
                git clone --no-checkout --no-single-branch -- "$remote" "$dir" || exit
                cd -- "$dir" || exit
                remote_name=$(git remote) || exit
                tracking="refs/remotes/$remote_name/"
                checkout_branch() {
                    case "$1" in ""|HEAD|-*) return 1 ;; esac
                    git show-ref --verify --quiet "$tracking$1" || return 1
                    if git show-ref --verify --quiet "refs/heads/$1"; then
                        git checkout --force "$1" --
                    else
                        git checkout --force --track -b "$1" "$tracking$1" --
                    fi
                }
                if checkout_branch "$ref"; then exit 0; fi
                if tag=$(git rev-parse --verify --quiet "refs/tags/$ref^{commit}") && git checkout --detach "$tag" --; then
                    exit 0
                fi
                default=$(git symbolic-ref --quiet "${tracking}HEAD")
                default=${default#"$tracking"}
                branches=$(git for-each-ref --sort=refname --format="%(refname)" "$tracking") || exit
                while IFS= read -r branch; do
                    branch=${branch#"$tracking"}
                    [ "$branch" != "$ref" ] || continue
                    # Retry only in the private clone, never in the destination.
                    if checkout_branch "$branch"; then
                        git clean -fdx || exit
                        echo "[entrypoint] $repo: could not restore saved ref $ref; checked out $branch instead"
                        exit 0
                    fi
                done <<< "$(printf "%s\n" "$default" main develop "$branches" | awk "!seen[\$0]++")"
                exit 1
            ' restore-ref "$clone_repo" "$clone_ref" "https://${GITHUB_HOST:-github.com}/${clone_remote}.git" "$clone_stage/checkout" \
                && mv -nT -- "$clone_stage/checkout" "$CLONE_DIR" && [ ! -e "$clone_stage/checkout" ]; then
                rmdir -- "$clone_stage" || true
                report_startup_handover
            else
                rm -rf -- "$clone_stage" || true
                outcome=issues
                echo "[entrypoint] clone failed for $clone_repo (ref $clone_ref); continuing startup"
            fi
        else
            if GIT_TERMINAL_PROMPT=0 timeout "$clone_per_repo_timeout" \
                git clone -- "https://${GITHUB_HOST:-github.com}/${clone_remote}.git" "$CLONE_DIR"; then
                report_startup_handover
            else
                outcome=issues
                echo "[entrypoint] clone failed for $clone_repo; continuing startup"
            fi
        fi
    done
fi
# REQ-GITHUB-015 AC1: mark the restore complete (attempted or skipped) so
# /health can safely report the workspace inventory; touched unconditionally,
# including when there were no targets at all. No-op if unset (e.g. a Worker
# that predates this variable, or this block run standalone in tests).
if [ -n "${CODEFLARE_CLONE_RESTORE_FLAG_FILE:-}" ]; then
    if [ "$attempted" = 0 ] && [ "$outcome" = complete ]; then outcome=not-needed; fi
    printf '%s\n' "$outcome" > "$CODEFLARE_CLONE_RESTORE_FLAG_FILE.tmp"
    mv -f "$CODEFLARE_CLONE_RESTORE_FLAG_FILE.tmp" "$CODEFLARE_CLONE_RESTORE_FLAG_FILE"
fi

)

complete_managed_curation_startup() {
    local phase_start=$SECONDS
    # REQ-STOR-017 / AD90: make image-baked Pi extension ownership authoritative BEFORE the
    # bisync baseline. Baked seed restores matching extension bytes; remote curation preserves
    # release-owned bytes while restoring their image-owned runtime companion. Placed before PTY
    # release and --resync so Pi never loads a missing companion; protected filters keep the image
    # file outside R2. Copy failure logs a warning without aborting PID 1.
    relay_managed_pi_extensions || true
    # Verify and open Hermes only after ordinary restore and policy verification.
    local hermes_settings_disposition="${CODEFLARE_HERMES_PERSISTENCE:-}"
    if [ "${SESSION_MODE:-default}" = "advanced" ]; then
        if [ "${STEP1_RESULT:-1}" -ne 0 ] || ! prepare_pi_hermes_persistence; then
            configure_pi_hermes_memory "$USER_HOME" disable || true
            hermes_settings_disposition=deferred
            if [ "${CODEFLARE_HERMES_PERSISTENCE:-}" = deferred ]; then
                echo "[entrypoint] Hermes memory persistence deferred"
            else
                echo "[entrypoint] WARNING: Hermes memory is not ready"
            fi
        fi
    fi

    printf '[startup-timing] hermes-prepare elapsed_seconds=%s\n' "$((SECONDS - phase_start))" >&2
    phase_start=$SECONDS
    # Select the settled seed inventory and keep a refused adapter out of Pi.
    CODEFLARE_HERMES_PERSISTENCE="$hermes_settings_disposition" configure_pi_packages_and_review_inventory || \
        echo "[entrypoint] WARNING: Pi Review settings unavailable; Review is not ready"
    printf '[startup-timing] managed-inventory elapsed_seconds=%s\n' "$((SECONDS - phase_start))" >&2
    phase_start=$SECONDS

    # The terminal server has been polling this flag before spawning tab 1. Run
    # requested updates, prune restored transcripts, then release the agent PTY.
    if [ "${CODEFLARE_SESSION_WORKSPACE:-terminal}" = "vscode" ]; then
        restore_startup_repositories
    fi
    release_agent_pty_after_fast_start_updates
    printf '[startup-timing] workspace-release elapsed_seconds=%s\n' "$((SECONDS - phase_start))" >&2
    if [ "${CODEFLARE_SESSION_WORKSPACE:-terminal}" != "vscode" ]; then
        restore_startup_repositories
    fi

    # VS Code workspaces warm the editor as soon as initialization completes.
    # Terminal workspaces retain the existing lazy first-request launch below.
    if [ "${CODEFLARE_SESSION_WORKSPACE:-terminal}" = "vscode" ]; then
        start_openvscode_supervisor
    fi

    # Step 2: Establish bisync baseline IN BACKGROUND (don't block startup)
    # Runs AFTER all file modifications (.claude.json, .claude/settings.json,
    # .codex/version.json, .bashrc tab autostart) to avoid hash mismatches from files changing during --resync.
    if [ "$RCLONE_CONFIG_RESULT" -eq 0 ] && [ "${STEP1_RESULT:-1}" -eq 0 ]; then
        (
            # REQ-STOR-017: deprioritize ALL background init (bisync --resync baseline, vault
            # seed, sync/vault daemons) so it yields CPU and disk priority to the pi PTY
            # pre-warm running concurrently. Pre-warm latency was dominated by contention, not
            # work; with idle I/O class + lowest niceness, pi preempts this subshell whenever it
            # wants CPU/disk, so the baseline effectively runs in pre-warm's slack (and after it
            # finishes) instead of racing it. Children (rclone, daemons) inherit. Best-effort:
            # a missing renice/ionice (or a kernel that refuses) never aborts startup.
            renice -n 19 "$BASHPID" >/dev/null 2>&1 || true
            ionice -c 3 -p "$BASHPID" >/dev/null 2>&1 || true
            echo "[entrypoint] Establishing bisync baseline in background (deprioritized: nice 19 / ionice idle)..."
            if establish_bisync_baseline; then
                echo "[entrypoint] Bisync baseline established, starting daemon..."
            else
                case $? in
                    124) echo "[entrypoint] Bisync baseline did not complete successfully; session compaction deferred" | tee -a "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" ;;
                    65) update_sync_status "failed" "$SYNC_ERROR" ;;
                    *) echo "[entrypoint] WARNING: Bisync baseline failed — starting daemon anyway (daemon has its own recovery)" | tee -a "$CODEFLARE_RUNTIME_ROOT/sync/sync.log" ;;
                esac
            fi
            # ----------------------------------------------------------------------
            # Vault skeleton (graph publication waits for workspace readiness).
            # Runs AFTER baseline so we never overwrite R2-restored vault content
            # with an empty skeleton on returning sessions.
            # Idempotent: skip if vault directory already present.
            # ----------------------------------------------------------------------
            (init_user_vault) || echo "[entrypoint] WARNING: vault init failed; continuing"
            # Always start daemons — even if baseline failed.
            # Each daemon has its own retry + recovery; a dead daemon means
            # zero sync (or zero vault ingestion) for the entire session.
            start_sync_daemon
            # SilverBullet is advanced-mode-only (REQ-MEM-006 AC1,
            # REQ-AGENT-005 AC2). Vault extraction is prompt-cadenced by the
            # memory hooks; no polling daemon runs. VS Code workspaces already
            # armed Browser IDE above; this gate retains lazy Terminal startup.
            if [ "${SESSION_MODE:-default}" = "advanced" ]; then
                start_silverbullet_supervisor
                if [ "${CODEFLARE_SESSION_WORKSPACE:-terminal}" != "vscode" ]; then
                    start_openvscode_supervisor
                fi
            fi
        ) &
        BISYNC_INIT_PID=$!
        echo "[entrypoint] Bisync init running in background (PID $BISYNC_INIT_PID)"
    fi
}

run_operator_startup() {
    # No initial_sync_from_r2, managed-policy restore, bisync baseline, sync
    # daemon, Vault restore or clone runs in this lane. Image/provisioned setup
    # may prepare trusted model routing, after which only the parent-bound Pi
    # config is copied into the isolated activity root.
    validate_coding_agent_selection
    update_sync_status "skipped" "null"
    run_post_restore_startup
    if [ -n "${CODEFLARE_CLONE_RESTORE_FLAG_FILE:-}" ]; then
        touch "$CODEFLARE_CLONE_RESTORE_FLAG_FILE"
    fi

    local operator_root
    operator_root=$(node --input-type=commonjs <<'NODE'
const path = require('node:path');
const fail = () => { throw new Error('invalid operator startup configuration'); };
let pi, sync;
try {
  pi = JSON.parse(process.env.CODEFLARE_OPERATOR_PI_CONFIG || '');
  sync = JSON.parse(process.env.CODEFLARE_OPERATOR_SYNC_CONFIG || '');
} catch { fail(); }
const id = /^[A-Za-z0-9_-]{1,128}$/;
if (!pi || !sync || pi.schemaVersion !== 1 || sync.schemaVersion !== 1
  || !id.test(pi.activityId) || pi.activityId !== sync.activityId
  || !id.test(pi.sessionId) || pi.sessionId !== sync.sessionId) fail();
if (pi.profile?.source === 'pi-native'
  && (typeof pi.profile.api !== 'string' || !id.test(pi.profile.api))) fail();
const root = path.resolve('/home/user/.codeflare/operators', pi.activityId);
if (path.resolve(pi.root) !== root || path.resolve(sync.root) !== '/home/user/Operators') fail();
process.stdout.write(root);
NODE
    )
    install -d -m 0700 "$operator_root" "$operator_root/work" "$operator_root/agent" \
        "$operator_root/sessions" "$operator_root/output" "$operator_root/.codeflare" "$USER_HOME/Operators"
    # Use the image-owned routing publication, never a user-editable provider
    # document: even the managed provider alias may contain personal inline keys.
    local operator_source
    operator_source=$(printf '%s' "$CODEFLARE_OPERATOR_PI_CONFIG" | jq -er '.profile.source // "managed"')
    if [ "$operator_source" = "pi-native" ]; then
        # The nonsecret profile is already parent-bound in OPERATOR_PI_CONFIG.
        # Derived auth arrives only through the private Host auth-bind endpoint.
        # No human settings, inline model credentials or managed route is needed.
        printf '{"providers":{}}\n' > "$operator_root/agent/models.json"
        printf '{}\n' > "$operator_root/agent/settings.json"
        chmod 0600 "$operator_root/agent/models.json" "$operator_root/agent/settings.json"
    elif [ "$operator_source" = "managed" ]; then
        local operator_routing="${PI_PROVIDER_CONFIG:-}"
        if [ -z "${operator_routing//[[:space:]]/}" ]; then
            echo "[entrypoint] Managed Operator routing unavailable" >&2
            return 1
        fi
        printf '%s\n' "$operator_routing" | jq -e '{providers: {"codeflare-gateway": (.providers["codeflare-gateway"] // error("managed Operator routing unavailable"))}}' > "$operator_root/agent/models.json"
        chmod 0600 "$operator_root/agent/models.json"
        for trusted_file in settings.json; do
            if [ -f "$USER_HOME/.pi/agent/$trusted_file" ]; then
                install -m 0600 "$USER_HOME/.pi/agent/$trusted_file" "$operator_root/agent/$trusted_file"
            fi
        done
    else
        echo "[entrypoint] Invalid Operator inference source" >&2
        return 1
    fi
    # Personal human credentials never enter an Operator activity root.
    printf '{}\n' > "$operator_root/agent/auth.json"
    chmod 0600 "$operator_root/agent/auth.json"
    # Verified parent-owned inputs must reach the restricted tool root before readiness.
    node /opt/codeflare/scripts/materialize-operator-inputs.mjs
    touch "$CODEFLARE_INIT_FLAG_FILE"
    echo "[entrypoint] Restricted operator startup ready (no whole-home restore or bisync baseline)"
}

run_operator_attachment_startup() {
    restore_operator_attachments
    run_operator_startup
}

run_managed_curation_startup() {
    if [ "${CODEFLARE_OPERATOR_SESSION:-}" = "true" ]; then
        run_operator_attachment_startup
        return
    fi
    local phase_start=$SECONDS
    run_initial_r2_restore
    printf '[startup-timing] r2-restore elapsed_seconds=%s\n' "$((SECONDS - phase_start))" >&2
    phase_start=$SECONDS
    if ! prepare_managed_resource_filter; then
        if [ "${MANAGED_RESOURCE_POLICY:-mutable}" != mutable ] && [ -n "${CODEFLARE_POLICY_STATUS_FILE:-}" ]; then
            printf 'failed\n' > "$CODEFLARE_POLICY_STATUS_FILE"
            # Give the existing startup poll time to report the error, then exit.
            sleep 15
        fi
        return 1
    fi
    if [ -n "${CODEFLARE_POLICY_STATUS_FILE:-}" ]; then
        printf 'verified\n' > "$CODEFLARE_POLICY_STATUS_FILE"
    fi
    run_post_restore_startup
    printf '[startup-timing] post-restore-config elapsed_seconds=%s\n' "$((SECONDS - phase_start))" >&2
    complete_managed_curation_startup
}
run_managed_curation_startup

echo "[entrypoint] Startup complete. Servers running:"
echo "[entrypoint]   - Terminal server (port 8080): PID $TERMINAL_PID"
SYNC_PID=$(cat $CODEFLARE_RUNTIME_ROOT/sync/sync-daemon.pid 2>/dev/null || echo '')
if [ -n "$SYNC_PID" ]; then
    echo "[entrypoint]   - Sync daemon: PID $SYNC_PID"
fi

# Keep container alive by waiting for terminal server
wait $TERMINAL_PID
