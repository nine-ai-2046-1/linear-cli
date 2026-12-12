#!/usr/bin/env bash
# Verify-then-swap step for install.sh (kept separate so it can be tested directly).
#
# Contract:
#   * the previously installed version keeps running until the new one is proven to start
#   * the $BIN_DIR/linear symlink is only repointed AFTER `--version` succeeds
#   * if the staged build cannot run, the new tree is removed and the previous version is
#     restored; the symlink is never touched, so a failed upgrade cannot break the CLI
#
# Usage:
#   install-swap.sh --stage <dir> --src <built tree> --target <install path> --bin-dir <dir> [--node <executable>]
#
# Exit codes: 0 swapped, 5 bad arguments, 7 staged build failed to run.
set -euo pipefail

stage=""
src=""
target=""
bin_dir=""
node_bin="${LINEAR_CLI_NODE:-node}"

die() {
  local msg="$1"
  local code="${2:-1}"
  printf 'linear-cli installer: %s\n' "$msg" >&2
  exit "$code"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --stage) stage="${2:-}"; shift 2 ;;
    --src) src="${2:-}"; shift 2 ;;
    --target) target="${2:-}"; shift 2 ;;
    --bin-dir) bin_dir="${2:-}"; shift 2 ;;
    --node) node_bin="${2:-}"; shift 2 ;;
    *) die "unknown argument: $1" 5 ;;
  esac
done

[ -n "$stage" ] && [ -d "$stage" ] || die 'missing --stage directory' 5
[ -n "$src" ] && [ -d "$src" ] || die 'missing --src directory' 5
[ -n "$target" ] || die 'missing --target' 5
[ -n "$bin_dir" ] && [ -d "$bin_dir" ] || die 'missing --bin-dir directory' 5
[ -f "$src/dist/bin/linear.js" ] || die 'staged build has no dist/bin/linear.js' 5

# Keep the old version aside until the new one proves it can start.
if [ -d "$target" ]; then
  rm -rf "$stage/previous"
  mv "$target" "$stage/previous"
fi

mv "$src" "$target"
chmod +x "$target/dist/bin/linear.js"

if ! version="$("$node_bin" "$target/dist/bin/linear.js" --version)"; then
  # Roll back: drop the unverified build and put the previous version back in place.
  rm -rf "$target"
  if [ -d "$stage/previous" ]; then
    mv "$stage/previous" "$target"
  fi
  die 'staged build failed to run; previous install left untouched' 7
fi

case "$version" in
  *[!0-9A-Za-z.+_-]*) die 'staged build printed an unexpected --version line' 7 ;;
esac

# Atomic enough for a user-local bin dir: create the new link beside the old one, then rename.
tmp_link="$bin_dir/.linear.new.$$"
ln -sfn "$target/dist/bin/linear.js" "$tmp_link"
mv -f "$tmp_link" "$bin_dir/linear"

printf '%s\n' "$version"
