// The Containers SDK can await or retry before launching the process. This
// wrapper runs on each native start, checks the exact bearer deadline, and
// replaces itself before the normal entrypoint or any session tool runs.
export const githubOAuthEntrypoint = ['/bin/bash', '-p', '-c', [
  'expires=${CODEFLARE_GITHUB_OAUTH_EXPIRES_AT_MS-}',
  'now=${EPOCHREALTIME/./}', // Bash epoch time with six fractional digits.
  'if [[ ! $now =~ ^[1-9][0-9]{5,18}$ || ! $expires =~ ^[1-9][0-9]{0,15}$ ]] || (( ${now:0:-3} >= expires )); then',
  '  unset GH_TOKEN',
  'fi',
  'unset CODEFLARE_GITHUB_OAUTH_EXPIRES_AT_MS',
  'exec "$@"',
].join('\n'), 'codeflare-github-oauth', '/entrypoint.sh'];
