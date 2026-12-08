export const REVIEWED_IMPECCABLE_NATIVE_ENGINES = Object.freeze({
  '4.3.1': '0.1.5',
  '4.4.0': '0.1.10',
  '4.5.0': '0.1.11',
  '4.6.0': '0.1.15',
  '4.7.0': '0.1.16',
  '4.8.0': '0.1.18',
  '4.8.2': '0.1.21',
  '4.9.1': '0.1.24',
  '4.10.0': '0.1.27',
});

export function reviewedImpeccableEngine(skillVersion) {
  return REVIEWED_IMPECCABLE_NATIVE_ENGINES[skillVersion];
}

// The managed skill dispatches only to a reviewed, versioned image-owned engine.
export function managedImpeccableLauncher(engineRoot = '/opt/codeflare/impeccable') {
  const reviewedEngines = [...new Set(Object.values(REVIEWED_IMPECCABLE_NATIVE_ENGINES))].join('|');
  const quotedRoot = `'${engineRoot.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
set -eu
command="\${1:-}"
if [ "$command" = skills ]; then command="\${2:-}"; fi
case "$command" in
  install|update|uninstall|link)
    echo "Impeccable is image-owned; runtime updates require Codeflare image review." >&2
    exit 1 ;;
esac
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
version=$(tr -d '[:space:]' < "$dir/VERSION")
case "$version" in
  ${reviewedEngines}) ;;
  *) echo "Unsupported Impeccable engine version: $version" >&2; exit 1 ;;
esac
engine_root=${quotedRoot}
engine="$engine_root/$version/impeccable"
if [ ! -x "$engine" ]; then
  echo "Impeccable engine $version is missing from this Codeflare image; update the image." >&2
  exit 127
fi
export IMPECCABLE_SKILL_DIR=$(CDPATH= cd -- "$dir/.." && pwd)
export IMPECCABLE_SELF="$0"
export IMPECCABLE_NO_SWITCH_SYNC=1
export IMPECCABLE_NO_UPDATE_CHECK=1
export IMPECCABLE_NO_TELEMETRY=1
export IMPECCABLE_PRO=off
exec "$engine" "$@"
`;
}
