#!/usr/bin/env bash
# PreToolUse hook: blocks local builds, test runs, type-checks, lints,
# and dev servers. The codeflare container is resource-constrained; CPU-intensive
# tooling crashes the session. Tests/builds run in CI (GitHub Actions),
# not locally.
#
# Detection covers Bash, mcp__context-mode__ctx_execute (shell), and
# mcp__context-mode__ctx_batch_execute. Pattern matches against the
# command body, so chained pipelines (`prep && npm test`) and
# subshells (`bash -c "npm test"`) are both caught.
#
# Bypass methods (USER-ONLY -- the assistant MUST NEVER create the
# sentinel; doing so is itself a violation of the no-local-builds rule):
#
#   - touch /tmp/local-build-bypass     # one-shot, consumed on use
#   - LOCAL_BUILD_BYPASS_FILE=...       # per-test sentinel path override
#                                       # (used by the test harness so
#                                       # tests stay hermetic from any
#                                       # real /tmp/local-build-bypass)
#
# The block emits a JSON `{decision: "block", reason: ...}` per the
# Claude Code PreToolUse hook contract, which surfaces as a STOP with
# the supplied reason text and prevents the tool call from executing.

# Read the full stdin payload (Claude Code passes tool invocation JSON).
INPUT=$(cat)

# Identify the tool. We only care about shell-bearing tools.
TOOL_NAME=$(echo "$INPUT" | jq -r '.tool_name // empty' 2>/dev/null)
[ -z "$TOOL_NAME" ] && exit 0

# Extract the command body. Different MCP tools carry it under
# different keys; we normalise to one string for pattern matching.
case "$TOOL_NAME" in
  Bash)
    CMD=$(echo "$INPUT" | jq -r '.tool_input.command // empty' 2>/dev/null)
    ;;
  mcp__context-mode__ctx_execute|mcp__context-mode__ctx_execute_file)
    # Only shell invocations can be local builds. JavaScript / Python
    # / etc. payloads can mention these strings in inert ways.
    LANG=$(echo "$INPUT" | jq -r '.tool_input.language // empty' 2>/dev/null)
    case "$LANG" in shell|sh|bash|zsh|dash|ksh|fish) ;; *) exit 0 ;; esac
    CMD=$(echo "$INPUT" | jq -r '.tool_input.code // empty' 2>/dev/null)
    ;;
  mcp__context-mode__ctx_batch|mcp__context-mode__ctx_batch_execute)
    # Each entry has its own .command; concatenate so a single batch
    # cannot smuggle a build by hiding it among other commands.
    CMD=$(echo "$INPUT" | jq -r '.tool_input.commands[]? | if type == "string" then . else .command // empty end' 2>/dev/null)
    ;;
  *)
    exit 0
    ;;
esac

[ -z "$CMD" ] && exit 0

# Lint and packaging commands need quotes intact across physical lines.
COMMAND_SOURCE=$CMD

# Strip shell comments before pattern matching. A comment like
# "# typecheck via tsc has been my CI failure" mentions a build-tool
# binary innocently; we must not block on that. Awk strips everything
# from the first whitespace-prefixed `#` to end of line, leaving
# real commands intact. (We do NOT attempt to strip string literals;
# `echo "npm test"` will still block, which is fine — anyone running
# that command in a real shell IS executing it.)
CMD=$(printf '%s\n' "$CMD" | awk '{ sub(/[[:space:]]+#.*$/, ""); sub(/^#.*$/, ""); print }')
[ -z "$CMD" ] && exit 0

# The managed safe-local-check wrapper is the sole assistant-usable exception.
# It enforces its own analyzer allowlist, fixed Operator packager and deadlines. Accept one standalone invocation, optionally after one `cd`; shell
# composition stays blocked so the wrapper cannot hide a later unrestricted command.
SAFE_WRAPPER='(~|[$]HOME|/home/[^/]+)/\.(claude/skills|pi/agent/skills)/safe-local-checks/scripts/safe-local-check\.mjs'
if [[ "$CMD" != *$'\n'* ]] \
  && printf '%s' "$CMD" | grep -qE "^[[:space:]]*(cd[[:space:]]+[^;&|<>(){}\`]+[[:space:]]*&&[[:space:]]*)?node[[:space:]]+[\"']?${SAFE_WRAPPER}[\"']?([[:space:]][^;&|<>(){}\`]*)?$"; then
  # The tuned wrapper's analyzer modes pass argv through unchanged. Contain
  # those targets here using the real hook cwd and canonical Git root.
  CHECK_CWD=$(printf '%s' "$INPUT" | jq -r '.cwd // empty' 2>/dev/null)
  [ -n "$CHECK_CWD" ] || CHECK_CWD=$PWD
  if node - "$CMD" "$CHECK_CWD" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { execFileSync } = require('node:child_process');
// Decode argv without splitting escaped whitespace or quoted separators.
const words = [];
let word = '', quote = '', started = false;
const source = process.argv[2];
for (let index = 0; index < source.length; index++) {
  const char = source[index];
  if (char === '\\' && quote !== "'") {
    if (index + 1 >= source.length) process.exit(1);
    word += source[++index]; started = true; continue;
  }
  if (quote) { if (char === quote) quote = ''; else word += char; started = true; continue; }
  if (char === "'" || char === '"') { quote = char; started = true; continue; }
  if (/\s/.test(char)) {
    if (started) words.push(word);
    word = ''; started = false; continue;
  }
  word += char; started = true;
}
if (quote) process.exit(1);
if (started) words.push(word);
const node = words[0] === 'cd' ? 3 : 0;
if (words[node] !== 'node') process.exit(1);
const mode = words[node + 2];
if (!['oxlint', 'eslint', 'biome', 'prettier', 'shellcheck', 'actionlint'].includes(mode)) process.exit(0);
function canonical(value, cwd) {
  if (/[\$`*?\[\]{}]/u.test(value)) throw new Error('unresolved analyzer path');
  if (value.startsWith('~')) {
    if (value !== '~' && !value.startsWith('~/')) throw new Error('unresolved home path');
    value = `${homedir()}${value.slice(1)}`;
  }
  let current = path.isAbsolute(value) ? path.sep : fs.realpathSync(cwd);
  for (const component of value.split(path.sep)) {
    if (!component || component === '.') continue;
    if (component === '..') { current = path.dirname(current); continue; }
    const candidate = path.resolve(current, component);
    try { current = fs.realpathSync(candidate); }
    catch (error) { if (error.code !== 'ENOENT') throw error; current = candidate; }
  }
  return current;
}
try {
  let cwd = fs.realpathSync(process.argv[3]);
  if (words[0] === 'cd') {
    if (node !== 3 || words[2] !== '&&') throw new Error('invalid cd');
    cwd = canonical(words[1], cwd);
  }
  const root = fs.realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  const targets = [];
  let positionalOnly = false;
  for (const argument of words.slice(node + (mode === 'biome' ? 4 : 3))) {
    if (argument === '--' && !positionalOnly) { positionalOnly = true; continue; }
    if (positionalOnly || !argument.startsWith('-')) targets.push(argument);
    else if (argument.includes('=')) targets.push(argument.slice(argument.indexOf('=') + 1));
    else if (/^-[^-].+/u.test(argument)) targets.push(argument.slice(2));
  }
  for (const target of [cwd, ...targets]) {
    const rel = path.relative(root, canonical(target, cwd));
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('outside repository');
  }
} catch { process.exit(1); }
NODE
  then
    exit 0
  fi
  # Keep the existing user-only consume-on-use override; never silently grant
  # the wrapper exception when containment or its prerequisites fail.
  CONTAINMENT_FAILED=true
fi

# USER-only bypass sentinel. One-shot: consumed on use so the bypass
# is intentional and visible (re-running the command requires creating
# the sentinel again, which only the user can do).
BYPASS_FILE="${LOCAL_BUILD_BYPASS_FILE:-/tmp/local-build-bypass}"
if [ -f "$BYPASS_FILE" ]; then
  rm -f "$BYPASS_FILE" 2>/dev/null || true
  exit 0
fi

if [ "${CONTAINMENT_FAILED:-false}" = true ]; then
  jq -n '{decision:"block", reason:"Managed analyzer containment failed: checked paths must remain inside the canonical repository."}'
  exit 0
fi

# Most patterns match a local-build/test/lint binary at start of line.
# Direct lint and packaging commands also check shell boundaries. This
# is a heuristic — TRUE command-position detection requires a shell
# parser to distinguish `cd /foo && npm test` (real invocation) from
# `echo "cd /foo && npm test"` (string literal). The line-start anchor
# is the cheapest reliable bound: it correctly handles all standalone
# commands and multi-line scripts, while accepting two known misses:
#
#   1. Same-line chained commands (`git add && npm test`) — won't fire.
#      User typically runs the build standalone anyway.
#   2. Build commands inside heredoc / multi-line string literals that
#      happen to start at column 0 — false positive. Rare; bypass
#      with `touch /tmp/local-build-bypass` if it bites.
#
# CMDPOS = start-of-line plus optional leading whitespace.
CMDPOS='(^|\n)[[:space:]]*'
# Skip complete quoted arguments before a separator. Double-quoted command
# substitutions still execute; command -v/-V only look up names.
CMD_DOUBLE='([^"\\]|\\.)*'
CMD_BOUNDARY="^(([^\"'\\\\]|\\\\.|'[^']*'|\"${CMD_DOUBLE}\")*[;&|()])?"
CMD_OPTION='(-n[[:space:]]+[-+]?[0-9]+|(-u|--unset)[[:space:]]+[A-Za-z_][A-Za-z0-9_]*|-[^[:space:];&|()]*)'
CMD_PREFIX="([A-Za-z_][A-Za-z0-9_]*=[^[:space:];&|()]*|command([[:space:]]+(-p|--))*|([^[:space:];&|()]*/)?(exec|env|time|sudo|builtin|nice)([[:space:]]+${CMD_OPTION})*)"
# Neither the starter script nor the image packager is a direct shell entry point.
CMD_PATH="[\"']?([^[:space:];&|()<>]*/)?"
# The scanner normalizes each unquoted redirection to > followed by its
# target. Skip only those words, never a different script and its arguments.
REDIRECT_WORD="([^[:space:];&|()<>\"'\\\\]|\\\\.|'[^']*'|\"${CMD_DOUBLE}\")+"
PACKAGE_GAP="[[:space:]]+(>${REDIRECT_WORD}[[:space:]]+)*"
NODE_PACKAGE="node[\"']?${PACKAGE_GAP}${CMD_PATH}(package|private-build)\\.mjs"
PROJECT_PACKAGE="(npm|pnpm|yarn|bun)[\"']?${PACKAGE_GAP}(run${PACKAGE_GAP})?[\"']?package"
# A captured command may redirect before the interpreter or between prefixes.
DIRECT_PATTERN="${CMD_BOUNDARY}[[:space:]]*((${CMD_PREFIX}|>${REDIRECT_WORD})[[:space:]]+)*${CMD_PATH}(shellcheck|actionlint|${NODE_PACKAGE}|${PROJECT_PACKAGE})[\"']?([[:space:];&|)]|$)"

PATTERNS=(
  # Test runners (binaries that are the first word of a command).
  "${CMDPOS}vitest([[:space:]]|$)"
  "${CMDPOS}jest([[:space:]]|$)"
  "${CMDPOS}mocha([[:space:]]|$)"
  "${CMDPOS}pytest([[:space:]]|$)"
  "${CMDPOS}playwright[[:space:]]+test"
  "${CMDPOS}node[[:space:]]+--test"
  "${CMDPOS}node[[:space:]]+--check([[:space:]]|$)"
  "${CMDPOS}bun[[:space:]]+test"
  # npm / npx wrappers. The `npx` form must permit arbitrary flags
  # between `npx` and the tool name (e.g. `npx -y oxlint@1.66.0`,
  # `npx -p pkg vitest`, `npx --no-install vitest`) — earlier the
  # pattern required `npx <tool>` immediately adjacent and a `-y`
  # slipped past, letting the assistant run oxlint locally.
  #
  # NOTE: use `.*` (not `[^\n]*`). Inside a POSIX bracket expression
  # `\n` is the two literal characters backslash and `n`, not the
  # newline escape — `[^\n]*` would falsely reject any flag containing
  # the letter `n` (e.g. `--no-install`, `--include-node`). `grep -E`
  # matches per-line, so newlines never appear in the haystack
  # mid-match, making `.*` the correct primitive here.
  "${CMDPOS}npx[[:space:]]+(.*[[:space:]])?(vitest|jest|mocha|tsc|oxlint|eslint|shellcheck|actionlint|biome|@biomejs/biome|prettier|playwright)([[:space:]@]|$)"
  "${CMDPOS}npx[[:space:]]+(((-p|--package)[[:space:]]+[^[:space:]]+|-[^[:space:]]+)[[:space:]]+)*(-c|--call)(=|[[:space:]])[\"']?(biome|@biomejs/biome)([[:space:]\"']|$)"
  "${CMDPOS}npx[[:space:]]+(.*[[:space:]])?wrangler[[:space:]]+(dev|build|deploy)"
  "${CMDPOS}npm[[:space:]]+test([[:space:]]|$)"
  "${CMDPOS}npm[[:space:]]+run[[:space:]]+(test|build|dev|typecheck|lint|knip|check|e2e)"
  "${CMDPOS}pnpm[[:space:]]+test"
  "${CMDPOS}pnpm[[:space:]]+run[[:space:]]+(test|build|dev|typecheck|lint)"
  "${CMDPOS}yarn[[:space:]]+test"
  "${CMDPOS}yarn[[:space:]]+(build|dev|typecheck|lint)"
  # Any malformed or shell-composed managed wrapper invocation. A valid
  # standalone wrapper already exited above; everything else stays blocked.
  "${CMDPOS}node[[:space:]]+[\"']?${SAFE_WRAPPER}([\"']|[[:space:]]|$)"
  # Direct compiler / linter / formatter binaries
  "${CMDPOS}tsc([[:space:]]|$)"
  "${CMDPOS}oxlint([[:space:]]|$)"
  "$DIRECT_PATTERN"
  "${CMDPOS}eslint([[:space:]]|$)"
  "${CMDPOS}biome([[:space:]]|$)"
  "${CMDPOS}prettier([[:space:]]|$)"
  # Wrangler dev/build/deploy (deploy goes through CI/Actions)
  "${CMDPOS}wrangler[[:space:]]+(dev|build|deploy)"
  # Cargo / Go builds and tests
  "${CMDPOS}cargo[[:space:]]+(test|build|check|run)"
  "${CMDPOS}go[[:space:]]+(test|build|run)"
)

for pat in "${PATTERNS[@]}"; do
  input=$CMD
  if [[ $pat == "$DIRECT_PATTERN" ]]; then
    # Consume escaped pairs together so only an unpaired backslash joins
    # lines. Preserve quoted hashes; a real comment ends at the newline.
    input=$(printf '%s\n' "$COMMAND_SOURCE" | LC_ALL=C awk '
      # Keep commands inside a redirect expansion in separate grep records
      # without splitting the surrounding interpreter and its entrypoint.
      function emit(text) {
        if (capture) commands[capture] = commands[capture] text
        else printf "%s", text
      }
      BEGIN { boundary = 1; depth = 0 }
      {
        for (i = 1; i <= length($0); i++) {
          c = substr($0, i, 1)
          # A continuation contributes no character between $ and (.
          escaped = c == "\\" && quote != "\047"
          if (escaped && i == length($0)) next
          # In 2>&1>out the 1 is the first target, not a new descriptor.
          descriptor = boundary && !target && c ~ /[0-9]/
          # An inner redirect can run right up to a closing backtick.
          closes = !quote && depth && c == closer[depth]
          opens = (pendingDollar && c == "(") || (target && quote != "\047" && c == "`" && !closes)
          pendingDollar = (quote == "\"" || (target && !quote)) && c == "$"
          if (escaped) {
            if (!params) emit(substr($0, i, 2))
            i++; boundary = 0
            continue
          }
          # Reduce the whole parameter expansion to one word fragment. Its
          # diagnostic may contain spaces, punctuation or nested expansions.
          if (quote != "\047" && target && c == "$" && substr($0, i+1, 1) == "{") {
            if (!params) emit("x")
            # Nested commands may have their own redirected defaults.
            params++; paramQuote[depth, params] = quote
            if (quote) quotedParams[depth]++
            quote = ""
            i++; boundary = pendingDollar = 0
            continue
          }
          if (params && !opens) {
            if (c == quote) quote = ""
            else if (!quote && (c == "\"" || (c == "\047" && !quotedParams[depth]))) quote = c
            else if (!quote && c == "}") {
              quote = paramQuote[depth, params]
              if (quote) quotedParams[depth]--
              delete paramQuote[depth, params]; params--
            }
            continue
          }
          if (!quote && boundary && c == "#") break
          # Give the inner command its own grep record. Only the matching
          # unquoted close ends it and resumes the outer quoted argument.
          if (opens) {
            outer[++depth] = quote
            closer[depth] = c == "`" ? "`" : ")"
            if (target) {
              if (!params) emit("x")
              suspended[depth] = params; params = target = 0; capture++
            }
            quote = ""; boundary = 1
            emit("(\n")
            continue
          }
          if (!quote && depth && c == "(") {
            outer[++depth] = ""; closer[depth] = ")"
          } else if (closes) {
            quote = outer[depth]
            if (depth in suspended) {
              emit(")\n"); capture--
              params = suspended[depth]; delete suspended[depth]; depth--
              target = 1; boundary = 0
              continue
            }
            depth--
            if (quote) emit("\n" quote)
          } else if (c == quote) quote = ""
          else if (!quote && (c == "\047" || c == "\"")) quote = c
          if (!quote && (c ~ /[<>&]/ || descriptor) &&
              match(substr($0, i), /^(&>>?|[0-9]*(>>|[<>]&|>\||<>|<<<|<<-?|[<>]))[ \t]*/)) {
            emit(" >")
            i += RLENGTH - 1; boundary = target = 1
            continue
          }
          boundary = !quote && c ~ /[[:space:];&|()<>]/
          if (boundary) target = 0
          emit(c)
        }
        pendingDollar = 0
        if (params) next
        emit(";")
        boundary = 1; target = 0
      }
      END { for (level in commands) print "\n" commands[level] }')
  fi
  if echo "$input" | grep -qE "$pat"; then
    REASON="BLOCKED. Direct local builds, tests, type-checks, lints, and dev servers are prohibited. For bounded read-only lint or syntax checks, load the safe-local-checks skill and use its managed wrapper. Push and verify everything else with CI. USER bypass: touch /tmp/local-build-bypass (one-shot, USER-only; the assistant must never create this)."
    jq -n --arg r "$REASON" '{decision:"block", reason:$r}' 2>/dev/null
    exit 0
  fi
done

exit 0
