#!/usr/bin/env bash
# Publish existing graphs once the workspace is ready to open. Only the Host supplies these local paths.
set -euo pipefail
home=$1
workspace=$2
runtime=${CODEFLARE_RUNTIME_ROOT:-/run/codeflare}
clone=${CODEFLARE_CLONE_RESTORE_FLAG_FILE:-}
manifest="$home/.graphify/global-manifest.json"
vault="$home/Vault/graphify-out/vault-graph.json"
command -v graphify >/dev/null 2>&1 || exit 0
ionice -c 3 -p "$$" 2>/dev/null || true

# Classic Vibe can be ready before the background repository restore finishes.
# Never keep the graph lock while waiting for Git.
if [[ -n "$clone" ]]; then
    end=$((SECONDS + 120))
    while [[ ! -e "$clone" && "$SECONDS" -lt "$end" ]]; do sleep 1; done
fi

exec 9>"$runtime/locks/graphify-global.lock"
flock -w 5 9
[[ ! -f "$vault" ]] || graphify global add "$vault" --as user_vault

# Re-read the active hint inside the writer lock. Do not select arbitrarily
# among checkouts or turn an incomplete restore into a graphless selection.
[[ -z "$clone" || -e "$clone" ]] || exit 1
workspace=$(realpath -e -- "$workspace" 2>/dev/null) || exit 0
checkout() { [[ -d "$1/.git" || -f "$1/.git" ]]; }
repo=''
if checkout "$workspace"; then
    repo=$workspace
else
    hint=$(head -n 1 "$home/.cache/codeflare-hooks/graphify-active-cwd" 2>/dev/null || true)
    if [[ -n "$hint" ]]; then
        candidate=$(realpath -e -- "$hint" 2>/dev/null || true)
        if [[ "$candidate" == "$workspace/"* ]] && checkout "$candidate"; then repo=$candidate; fi
    fi
    if [[ -z "$repo" ]]; then
        if [[ -n "$clone" && -f "$clone" && $(<"$clone") == issues ]]; then exit 0; fi
        for candidate in "$workspace"/*; do
            [[ -d "$candidate" && ! -L "$candidate" ]] && checkout "$candidate" || continue
            [[ -z "$repo" ]] || exit 0 # Ambiguous: let actual repo activity select it.
            repo=$candidate
        done
    fi
fi
[[ -n "$repo" ]] || exit 0

# Same manifest/tag/provenance rules as active-repo reconciliation.
graph="$repo/graphify-out/graph.json"
keep=''
if [[ -f "$graph" ]]; then
    [[ $(realpath -e -- "$graph") == "$graph" ]] || exit 1
    keep=${repo##*/}
fi
[[ "$keep" != user_vault ]] || exit 0
if [[ -f "$manifest" ]]; then
    stale=$(jq -r --arg keep "$keep" '.repos // {} | keys[] | select(. != "user_vault" and . != $keep)' "$manifest")
    while IFS= read -r tag; do
        [[ -z "$tag" ]] || graphify global remove "$tag"
    done <<< "$stale"
fi
[[ -n "$keep" ]] || exit 0
graphify global add "$graph" --as "$keep"
# Graphify skips equal hashes even when the checkout path changed.
if [[ -f "$manifest" ]]; then
    hash=$(sha256sum "$graph" | cut -c1-16)
    if jq -e --arg tag "$keep" --arg hash "$hash" --arg path "$graph" \
        '.repos[$tag].source_hash == $hash and .repos[$tag].source_path != $path' "$manifest" >/dev/null; then
        temp=$(mktemp "${manifest}.tmp.XXXXXX")
        trap 'rm -f -- "$temp"' EXIT
        jq --arg tag "$keep" --arg path "$graph" '.repos[$tag].source_path = $path' "$manifest" > "$temp"
        chmod --reference="$manifest" "$temp"
        mv -f -- "$temp" "$manifest"
    fi
fi
