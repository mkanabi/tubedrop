#!/usr/bin/env bash
# Removes the Tubedrop helper. Downloaded videos are not touched.
HOST_NAME="io.github.mkanabi.tubedrop"
if [[ "$(uname)" == "Darwin" ]]; then
  BASE="$HOME/Library/Application Support"
  rm -rf "$BASE/Tubedrop"
  for d in "Google/Chrome" "Chromium" "BraveSoftware/Brave-Browser" "Microsoft Edge"; do rm -f "$BASE/$d/NativeMessagingHosts/$HOST_NAME.json"; done
else
  BASE="${XDG_CONFIG_HOME:-$HOME/.config}"
  rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/tubedrop"
  for d in google-chrome chromium BraveSoftware/Brave-Browser microsoft-edge; do rm -f "$BASE/$d/NativeMessagingHosts/$HOST_NAME.json"; done
fi
echo "Tubedrop helper removed. You can now remove the extension from chrome://extensions."
