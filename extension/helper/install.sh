#!/usr/bin/env bash
# Tubedrop helper installer for macOS and Linux.
# Installs yt-dlp in a private Python environment and registers the helper
# with Chrome, Chromium, Brave and Edge for the current user.
set -euo pipefail

HOST_NAME="io.github.mkanabi.tubedrop"
DEFAULT_ID="epbediiikioglomoknadgefojkolfnoi"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

EXTRA_IDS=()
for arg in "$@"; do
  case "$arg" in
    --extension-id=*) EXTRA_IDS+=("${arg#*=}") ;;
    *) echo "Unknown option: $arg"; exit 1 ;;
  esac
done

step() { printf '\n\033[36m> %s\033[0m\n' "$1"; }
ok() { printf '  \033[32m%s\033[0m\n' "$1"; }
warn() { printf '  \033[33m%s\033[0m\n' "$1"; }

if [[ "$(uname)" == "Darwin" ]]; then
  INSTALL_DIR="$HOME/Library/Application Support/Tubedrop"
  BASE="$HOME/Library/Application Support"
  TARGETS=(
    "$BASE/Google/Chrome/NativeMessagingHosts"
    "$BASE/Chromium/NativeMessagingHosts"
    "$BASE/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    "$BASE/Microsoft Edge/NativeMessagingHosts"
  )
else
  INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/tubedrop"
  BASE="${XDG_CONFIG_HOME:-$HOME/.config}"
  TARGETS=(
    "$BASE/google-chrome/NativeMessagingHosts"
    "$BASE/chromium/NativeMessagingHosts"
    "$BASE/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    "$BASE/microsoft-edge/NativeMessagingHosts"
  )
fi

echo "Tubedrop helper setup"

step "Looking for Python 3.9 or newer"
PYTHON=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 &&
     "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
    PYTHON="$(command -v "$candidate")"
    break
  fi
done
if [[ -z "$PYTHON" ]]; then
  echo "  Python 3.9+ is required. Install it (macOS: brew install python, Ubuntu: sudo apt install python3 python3-venv) and run this again." >&2
  exit 1
fi
ok "Using $PYTHON"

step "Installing yt-dlp into $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
if [[ ! -x "$INSTALL_DIR/venv/bin/python" ]]; then
  if ! "$PYTHON" -m venv "$INSTALL_DIR/venv"; then
    echo "  Could not create a Python environment. On Debian/Ubuntu run: sudo apt install python3-venv" >&2
    exit 1
  fi
fi
"$INSTALL_DIR/venv/bin/python" -m pip install --disable-pip-version-check -q -U pip "yt-dlp[default]"
ok "yt-dlp $("$INSTALL_DIR/venv/bin/python" -c 'import yt_dlp; print(yt_dlp.version.__version__)')"

step "Installing the helper"
cp "$HERE/tubedrop_host.py" "$INSTALL_DIR/"
LAUNCHER="$INSTALL_DIR/tubedrop_host"
cat > "$LAUNCHER" <<SCRIPT
#!/bin/sh
exec "$INSTALL_DIR/venv/bin/python" -u "$INSTALL_DIR/tubedrop_host.py" "\$@"
SCRIPT
chmod +x "$LAUNCHER"

ORIGINS="\"chrome-extension://$DEFAULT_ID/\""
for id in "${EXTRA_IDS[@]+"${EXTRA_IDS[@]}"}"; do
  [[ "$id" == "$DEFAULT_ID" ]] && continue
  ORIGINS="$ORIGINS, \"chrome-extension://$id/\""
done
MANIFEST="{
  \"name\": \"$HOST_NAME\",
  \"description\": \"Tubedrop download helper\",
  \"path\": \"$LAUNCHER\",
  \"type\": \"stdio\",
  \"allowed_origins\": [$ORIGINS]
}"
ok "Helper at $LAUNCHER"

step "Registering with your browsers"
for dir in "${TARGETS[@]}"; do
  # Only register with browsers that are installed (their config folder exists).
  if [[ -d "$(dirname "$dir")" ]]; then
    mkdir -p "$dir"
    printf '%s\n' "$MANIFEST" > "$dir/$HOST_NAME.json"
    ok "$dir"
  fi
done

step "Checking ffmpeg (needed for HD video and MP3) and Deno (needed by yt-dlp for YouTube)"
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.deno/bin"
command -v ffmpeg >/dev/null && ok "ffmpeg found" || warn "ffmpeg not found. Install it: macOS 'brew install ffmpeg', Ubuntu 'sudo apt install ffmpeg'. Without it, videos are limited to 360p."
command -v deno >/dev/null && ok "Deno found" || warn "Deno not found. Install it: 'curl -fsSL https://deno.land/install.sh | sh' or 'brew install deno'."

printf "\n\033[32mAll set. The Tubedrop settings page updates by itself (or press 'Check again').\033[0m\n"
