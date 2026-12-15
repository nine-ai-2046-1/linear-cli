#!/usr/bin/env bash
# Public user-local bootstrap for the `linear` CLI.
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/nine-ai-2046-1/linear-cli/main/install.sh)"
#
# Design notes (kept deliberately close to the ADPC installer so both tools behave alike):
#   * no sudo, no system paths — everything lands under $HOME
#   * the ref is resolved to an immutable 40-char commit before downloading
#   * the archive is downloaded, built, verified, and only then swapped in
#   * installs are versioned ($XDG_DATA_HOME/linear-cli/<sha>) and $BIN_DIR/linear is a symlink,
#     so a failed upgrade never leaves a half-written CLI behind
set -euo pipefail

REPOSITORY="${LINEAR_CLI_REPOSITORY:-nine-ai-2046-1/linear-cli}"
REF_INPUT="${LINEAR_CLI_REF:-main}"
TOKEN="${LINEAR_CLI_GITHUB_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"
BIN_DIR="${LINEAR_CLI_BIN_DIR:-$HOME/.local/bin}"
LIB_BASE="${LINEAR_CLI_LIB_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/linear-cli}"
EXPECTED_SHA="${LINEAR_CLI_EXPECTED_SHA256:-}"
SOURCE_OVERRIDE="${LINEAR_CLI_SOURCE_URL:-}"

error() {
  local msg="$1"
  local code="${2:-1}"
  printf 'linear-cli installer: %s\n' "$msg" >&2
  exit "$code"
}

curl_fetch() {
  local out="$1"
  local url="$2"
  if [ -n "$TOKEN" ]; then
    curl --proto '=https' --tlsv1.2 -fsSL --retry 2 -H "Authorization: Bearer $TOKEN" --output "$out" "$url"
  else
    curl --proto '=https' --tlsv1.2 -fsSL --retry 2 --output "$out" "$url"
  fi
}

# --- preconditions -------------------------------------------------------------------------

command -v curl >/dev/null 2>&1 || error 'curl is required' 5
command -v tar >/dev/null 2>&1 || error 'tar is required' 5
command -v npm >/dev/null 2>&1 || error 'npm is required' 5
command -v node >/dev/null 2>&1 || error 'Node.js 20.19 or newer is required' 5

node_version="$(node -p 'process.versions.node')"
node_major="$(node -p 'process.versions.node.split(".")[0]')"
node_minor="$(node -p 'process.versions.node.split(".")[1]')"
if [ "${node_major}" -lt 20 ] || { [ "${node_major}" -eq 20 ] && [ "${node_minor}" -lt 19 ]; }; then
  error "Node.js 20.19 or newer is required (found ${node_version})" 5
fi

case "$REPOSITORY" in
  nine-ai-2046-1/linear-cli) ;;
  *) error 'unsupported repository override' 6 ;;
esac

case "$BIN_DIR" in /*) ;; *) error 'LINEAR_CLI_BIN_DIR must be absolute' 1 ;; esac
case "$LIB_BASE" in /*) ;; *) error 'LINEAR_CLI_LIB_DIR must be absolute' 1 ;; esac

mkdir -p -m 755 "$BIN_DIR"
mkdir -p -m 700 "$LIB_BASE"
LIB_BASE="$(cd "$LIB_BASE" && pwd -P)"

# --- locate the source ---------------------------------------------------------------------

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
fi

IS_LOCAL_GIT=0
LOCAL_HEAD=""
LOCAL_ROOT=""
if [ -z "$SOURCE_OVERRIDE" ] && [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/package.json" ] &&
  command -v git >/dev/null 2>&1 && git -C "$SCRIPT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
  IS_LOCAL_GIT=1
  LOCAL_HEAD="$(git -C "$SCRIPT_DIR" rev-parse --verify HEAD 2>/dev/null || true)"
  LOCAL_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
fi

resolve_immutable_ref() {
  local ref="$1"
  if [[ "$ref" =~ ^[0-9a-fA-F]{40}$ ]]; then
    printf '%s' "$ref"
    return 0
  fi
  local resolved=""
  if command -v git >/dev/null 2>&1; then
    resolved="$(git ls-remote "https://github.com/${REPOSITORY}.git" "refs/heads/${ref}" 2>/dev/null | awk 'NR==1 { print $1 }')" || true
  fi
  if [ -z "$resolved" ]; then
    if [ -n "$TOKEN" ]; then
      resolved="$(curl --proto '=https' --tlsv1.2 -fsSL -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.github.sha' \
        "https://api.github.com/repos/${REPOSITORY}/commits/${ref}" 2>/dev/null || true)"
    else
      resolved="$(curl --proto '=https' --tlsv1.2 -fsSL -H 'Accept: application/vnd.github.sha' \
        "https://api.github.com/repos/${REPOSITORY}/commits/${ref}" 2>/dev/null || true)"
    fi
  fi
  if [[ "$resolved" =~ ^[0-9a-fA-F]{40}$ ]]; then
    printf '%s' "$resolved"
    return 0
  fi
  return 1
}

stage="$(mktemp -d "${LIB_BASE%/}/.stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT HUP INT TERM
chmod 700 "$stage"
src="$stage/src"
mkdir "$src"

if [ -n "$SOURCE_OVERRIDE" ]; then
  case "$SOURCE_OVERRIDE" in
    https://github.com/${REPOSITORY}/archive/*.tar.gz) ;;
    *) error 'LINEAR_CLI_SOURCE_URL is not an allowed archive URL' 6 ;;
  esac
fi

if [ "$IS_LOCAL_GIT" = 1 ] && [ -n "$LOCAL_HEAD" ] && [ -n "$LOCAL_ROOT" ]; then
  REF="$LOCAL_HEAD"
  printf 'linear-cli installer: building local working tree at %s\n' "${REF:0:12}"
  tar -C "$LOCAL_ROOT" --exclude='.git' --exclude='node_modules' --exclude='dist' -cf - . | tar -C "$src" -xf -
  source_type="local"
else
  if [ -n "$SOURCE_OVERRIDE" ]; then
    REF="$(resolve_immutable_ref "$REF_INPUT")" || error "LINEAR_CLI_REF could not be resolved to a commit: ${REF_INPUT}" 6
    archive_url="$SOURCE_OVERRIDE"
  else
    REF="$(resolve_immutable_ref "$REF_INPUT")" || \
      error "LINEAR_CLI_REF could not be resolved to a commit (for private mirrors set GITHUB_TOKEN): ${REF_INPUT}" 6
    archive_url="https://github.com/${REPOSITORY}/archive/${REF}.tar.gz"
  fi

  printf 'linear-cli installer: fetching %s@%s\n' "$REPOSITORY" "${REF:0:12}"
  artifact="$stage/source.tar.gz"
  curl_fetch "$artifact" "$archive_url" || error "failed to download ${archive_url}" 6

  if [ -n "$EXPECTED_SHA" ]; then
    actual="$(shasum -a 256 "$artifact" 2>/dev/null | awk '{print $1}' || sha256sum "$artifact" | awk '{print $1}')"
    [ "$actual" = "$EXPECTED_SHA" ] || error 'archive checksum mismatch' 6
  fi

  tar -tzf "$artifact" | awk '/(^|\/)\.\.($|\/)/ || /^\// { exit 1 }' || error 'archive contains unsafe paths' 6
  tar -xzf "$artifact" -C "$src" --strip-components=1
  source_type="archive"
fi

# --- build, prune, install ------------------------------------------------------------------

printf 'linear-cli installer: installing dependencies\n'
( cd "$src" && npm ci --no-audit --no-fund >/dev/null )

printf 'linear-cli installer: building\n'
( cd "$src" && npm run build >/dev/null )

# Runtime only: the CLI needs @linear/sdk, commander and graphql; the build toolchain is not needed.
( cd "$src" && npm prune --omit=dev --no-audit --no-fund >/dev/null )

target="$LIB_BASE/${REF:0:12}"

# --- verify, then swap ----------------------------------------------------------------------
#
# The staged build must answer `--version` BEFORE $BIN_DIR/linear is repointed, and the previous
# version is restored if it does not. install-swap.sh owns that ordering so it can be tested.
# It is copied into the (immovable) staging dir first, because the source tree itself is moved.

if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/scripts/install-swap.sh" ]; then
  swap_candidate="$SCRIPT_DIR/scripts/install-swap.sh"
else
  swap_candidate="$src/scripts/install-swap.sh"
fi
[ -f "$swap_candidate" ] || error 'install-swap.sh is missing from the source tree' 6
cp "$swap_candidate" "$stage/install-swap.sh"

version="$(bash "$stage/install-swap.sh" --stage "$stage" --src "$src" --target "$target" --bin-dir "$BIN_DIR")" || \
  error 'installed CLI failed to run; previous version left in place' 7

printf 'linear-cli installer: installed %s (%s, %s)\n' "$version" "${REF:0:12}" "$source_type"
printf '  binary : %s -> %s\n' "$BIN_DIR/linear" "$target/dist/bin/linear.js"
printf '  version: %s\n' "$version"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) printf 'Note: add %s to your PATH (e.g. export PATH="%s:$PATH").\n' "$BIN_DIR" "$BIN_DIR" ;;
esac
