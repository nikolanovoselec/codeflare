#!/usr/bin/env bash
set -euo pipefail

install_packages() {
  sudo apt-get "$@" update -qq -o APT::Update::Error-Mode=any &&
    sudo apt-get "$@" install -y --no-install-recommends bubblewrap apparmor
}

install_cached_packages() {
  local bundle=$1 action=${2:-install} offline_dir unexpected
  local options
  [[ -d "$bundle/dists" && "$source_name" == ubuntu.sources ]] || return 1
  # Cache entries are inputs, not trusted APT state. Rebuild sources from the
  # runner's configuration, and never allow the restored repo to select a key.
  unexpected=$(find "$bundle" ! -type d ! -type f -print -quit) || return
  [[ -z "$unexpected" ]] || return 1
  offline_dir=$(mktemp -d "$source_dir/offline.XXXXXXXX") || return
  chmod 755 "$offline_dir" || return
  mkdir "$offline_dir/lists" "$offline_dir/archives" "$offline_dir/repository" || return
  # Keep published bytes untouched by APT's acquisition. The copy also puts
  # restores and new bundles under the same path that _apt can traverse.
  cp -R -- "$bundle/." "$offline_dir/repository/" || return
  chmod -R a+rX "$offline_dir/repository" || return
  sed -E \
    -e "s#https?://(archive|azure[.]archive|security)[.]ubuntu[.]com/ubuntu/?([[:space:]]|$)#file:$offline_dir/repository\\2#g" \
    -e '/^Types:[[:space:]]/a Targets: Packages' \
    "$routed_source" > "$offline_dir/ubuntu.sources" || return
  if grep -Eiq '^[[:space:]]*URIs:[[:space:]].*(https?:|mirror|ftp:|cdrom:)' "$offline_dir/ubuntu.sources"; then return 1; fi
  options=("${apt_options[@]}" -o "Dir::Etc::sourcelist=$offline_dir/ubuntu.sources"
    -o "Dir::State::lists=$offline_dir/lists" -o "Dir::Cache::archives=$offline_dir/archives"
    -o 'Dir::Cache::pkgcache=' -o 'Dir::Cache::srcpkgcache='
    -o 'Acquire::By-Hash=false' -o 'Acquire::CompressionTypes::Order::=xz'
    -o 'Acquire::Languages=none' -o 'Acquire::Check-Valid-Until=true'
    -o 'Acquire::AllowInsecureRepositories=false' -o 'APT::Get::AllowUnauthenticated=false')
  if [[ "$action" == update ]]; then
    sudo env LC_ALL=C apt-get "${options[@]}" update -qq -o APT::Update::Error-Mode=any
  else
    install_packages "${options[@]}"
  fi
}

verify_cached_index_rejection() {
  local bundle=$1 index output accepted=0
  index=$(find "$bundle/dists" -type f -name Packages.xz -print -quit) || return
  [[ -n "$index" ]] || return 1
  cp -- "$index" "$source_dir/original-index.xz" || return
  # Change a byte without altering file length, then ask real APT to update
  # in fresh lists. A tampered index must never reach package installation.
  printf '\000' | dd of="$index" bs=1 count=1 conv=notrunc status=none || return
  output=$(install_cached_packages "$bundle" update 2>&1) && accepted=1
  mv -- "$source_dir/original-index.xz" "$index" || return
  if [[ "$accepted" == 1 || "$output" != *'Hash Sum mismatch'* ]]; then
    echo 'APT did not verify rejection of the tampered Ubuntu index' >&2
    return 1
  fi
  echo 'APT rejected a tampered Ubuntu package index before installation'
}

install_routed_packages() {
  local route=$1 bundle archives
  local options=("${apt_options[@]}" -o "Dir::Etc::sourcelist=$route")
  if [[ "${SANDBOX_APT_CACHE_WRITE:-}" != 1 || -z "${SANDBOX_APT_CACHE_DIR:-}" || "$source_name" != ubuntu.sources ]]; then
    install_packages "${options[@]}"
    return
  fi

  sudo apt-get "${options[@]}" update -qq -o APT::Update::Error-Mode=any || return
  bundle=$(mktemp -d "$source_dir/bundle.XXXXXXXX") || return
  archives=$(mktemp -d "$source_dir/archives.XXXXXXXX") || return
  chmod 755 "$bundle" "$archives" || return
  if python3 "$(dirname "${BASH_SOURCE[0]}")/export-sandbox-apt-cache.py" "$bundle" "$archives" "${options[@]}" &&
     verify_cached_index_rejection "$bundle" && install_cached_packages "$bundle"; then
    echo 'Installed sandbox packages offline from newly verified Ubuntu repository'
    # Only publish a bundle after a real offline install accepted it.
    if [[ ! -e "$SANDBOX_APT_CACHE_DIR" ]]; then mv "$bundle" "$SANDBOX_APT_CACHE_DIR"; fi
    return 0
  fi
  echo 'Could not prepare an offline Ubuntu repository; continuing with verified official sources' >&2
  sudo apt-get "${options[@]}" install -y --no-install-recommends bubblewrap apparmor
}

if [[ "${RUNNER_ENVIRONMENT:-}" == 'github-hosted' ]]; then
  # Runner images keep Ubuntu packages in their own source file; other
  # preinstalled repositories are unrelated to the sandbox prerequisite.
  if [[ -n "${1:-}" ]]; then
    source_file=$1
  elif [[ -r /etc/apt/sources.list.d/ubuntu.sources ]]; then
    source_file=/etc/apt/sources.list.d/ubuntu.sources
  else
    source_file=/etc/apt/sources.list
  fi
  if ! sudo test -r "$source_file"; then
    echo 'official Ubuntu apt source unavailable' >&2
    exit 1
  fi
  # The runner's mirror+file route prioritizes azure.archive.ubuntu.com.
  # Use its official Ubuntu archive fallback directly, without changing the
  # image's suites, components or signature/keyring policy (including Signed-By).
  source_dir=$(mktemp -d /tmp/codeflare-sandbox-apt.XXXXXXXX)
  # APT owns its temporary lists and archive subdirectories after sudo.
  trap 'sudo rm -rf -- "$source_dir"' EXIT
  source_name=ubuntu.list
  if [[ "$source_file" == *.sources ]]; then source_name=ubuntu.sources; fi
  routed_source="$source_dir/$source_name"
  sudo sed \
    -e 's#mirror+file:/etc/apt/apt-mirrors\.txt\([[:space:]]\|$\)#https://archive.ubuntu.com/ubuntu/\1#g' \
    -e 's#http://azure\.archive\.ubuntu\.com/ubuntu/\([[:space:]]\|$\)#https://archive.ubuntu.com/ubuntu/\1#g' \
    "$source_file" > "$routed_source"
  # apt's unprivileged acquisition user must be able to read the copied source.
  chmod 755 "$source_dir"
  chmod 644 "$routed_source"
  apt_options=(-o 'Dir::Etc::sourceparts=-' -o 'Acquire::Retries=0' -o 'Acquire::https::Timeout=15' -o 'Acquire::http::Timeout=15')
  if [[ -n "${SANDBOX_APT_CACHE_DIR:-}" && -e "$SANDBOX_APT_CACHE_DIR" ]]; then
    if install_cached_packages "$SANDBOX_APT_CACHE_DIR"; then
      echo 'Installed sandbox packages offline from restored Ubuntu repository'
      exit 0
    fi
    echo 'Cached Ubuntu repository invalid or incomplete; using official sources' >&2
  fi
  if install_routed_packages "$routed_source"; then
    exit 0
  else
    primary_status=$?
  fi

  # Retry both index refresh and install using the runner's other official mirror.
  fallback_source="$source_dir/azure-$source_name"
  sed -e 's#https://archive\.ubuntu\.com/ubuntu/\([[:space:]]\|$\)#https://azure.archive.ubuntu.com/ubuntu/\1#g' \
    "$routed_source" > "$fallback_source"
  if cmp -s "$routed_source" "$fallback_source"; then exit "$primary_status"; fi
  chmod 644 "$fallback_source"
  echo 'Ubuntu archive setup failed; trying the official Azure Ubuntu mirror once' >&2
  install_routed_packages "$fallback_source"
else
  install_packages
fi
