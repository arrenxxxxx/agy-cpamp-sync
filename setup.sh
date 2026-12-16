#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
command -v node >/dev/null || { echo 'AGY Sync requires Node.js 22.13.0+' >&2; exit 1; }
node runtime.mjs
if (( $# > 0 )); then
  [[ $# = 1 && ( $1 = update || $1 = status || $1 = uninstall ) ]] || { echo 'Usage: bash setup.sh [update|status|uninstall]' >&2; exit 2; }
  exec node setup.mjs "$1"
fi
exec node setup.mjs install
