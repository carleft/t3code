#!/bin/sh
set -eu
tmp=$(mktemp -t t3-custom.XXXXXX)
trap 'rm -f "$tmp"' EXIT
curl -fsSL --proto '=https' --proto-redir '=https' \
  https://raw.githubusercontent.com/carleft/t3code/t3-custom/custom/t3-custom \
  -o "$tmp"
python3 "$tmp" install
