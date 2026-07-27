#!/usr/bin/env sh
# Regenerates the committed install.sh from installerer.kdl; with --check,
# fails when it is stale instead of writing it. README tells users to curl
# install.sh from main, so a generator change that skips it ships stale bytes.
set -eu

generate() {
  bun packages/cli/src/node/main.ts generate --config installerer.kdl --out "$1"
}

if [ "${1:-}" = "--check" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  generate "$tmp/install.sh" >/dev/null
  if ! diff -u install.sh "$tmp/install.sh"; then
    echo "install.sh is out of sync with installerer.kdl. Run: bun run installer:generate" >&2
    exit 1
  fi
  echo "install.sh is in sync."
else
  generate install.sh
fi
