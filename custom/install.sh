#!/bin/sh
# Install t3-custom script only (next step: t3-custom setup).
set -eu

ROOT="${HOME}/.local/share/t3-custom"
BIN_DIR="${HOME}/.local/bin"
INSTALLED="${ROOT}/installed/t3-custom"
LINK="${BIN_DIR}/t3-custom"
TAG_FILE="${ROOT}/installed.tag"
FORK_REFS="https://api.github.com/repos/carleft/t3code/git/matching-refs/tags/custom/v"
FORK_RAW="https://raw.githubusercontent.com/carleft/t3code"
TMP=""

cleanup() {
  [ -n "$TMP" ] && rm -f "$TMP"
}
trap cleanup EXIT

require() {
  if [ "$1" != "1" ]; then
    echo "t3-custom 安装失败 — $2" >&2
    exit 1
  fi
}

# macOS Apple Silicon only
require "$(uname -s 2>/dev/null | grep -c '^Darwin$')" "当前仅支持 macOS"
require "$(uname -m 2>/dev/null | grep -c '^arm64$')" "当前仅支持 Apple Silicon (arm64)"

tmp="$(mktemp -t t3-custom.XXXXXX)"
TMP="$tmp"

# Resolve latest custom/vX.Y.Z-N tag via matching-refs (no 30-tag pagination cap).
if command -v python3 >/dev/null 2>&1; then
  TAG="$(
    python3 - "$FORK_REFS" <<'PY'
import json, re, sys, urllib.request

api = sys.argv[1]
pat = re.compile(r"^custom/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-(0|[1-9][0-9]*)$")

def key(tag):
    m = pat.fullmatch(tag)
    if not m:
        return None
    return tuple(int(x) for x in m.groups())

req = urllib.request.Request(api, headers={"Accept": "application/vnd.github+json", "User-Agent": "t3-custom-install"})
with urllib.request.urlopen(req, timeout=60) as resp:
    data = json.load(resp)
tags = []
for item in data:
    ref = item.get("ref", "")
    name = ref.removeprefix("refs/tags/")
    k = key(name)
    if k:
        tags.append((k, name))
if not tags:
    sys.exit("找不到 custom/v* 标签")
tags.sort(key=lambda x: x[0])
print(tags[-1][1])
PY
  )" || require 0 "无法从 GitHub API 解析 custom/v* 标签"
else
  require 0 "需要 python3 以解析版本标签"
fi

curl -fsSL --proto '=https' --proto-redir '=https' \
  --connect-timeout 12 --max-time 120 \
  "${FORK_RAW}/${TAG}/custom/t3-custom" -o "$tmp"

python3 -m py_compile "$tmp"

python3 "$tmp" setup -h >/dev/null 2>&1 ||
  require 0 "标签 ${TAG} 的 t3-custom 尚不支持 6 命令 CLI（缺少 setup）；请等待包含新版 CLI 的 custom/v* 标签"

if [ -e "$LINK" ] || [ -L "$LINK" ]; then
  if [ ! -L "$LINK" ] || [ "$(readlink "$LINK")" != "$INSTALLED" ]; then
    require 0 "已有其他 t3-custom 命令: $LINK"
  fi
fi

mkdir -p "${ROOT}/installed"
chmod 700 "$ROOT" "${ROOT}/installed" 2>/dev/null || true
umask 077
staging="$(mktemp "${ROOT}/installed/t3-custom.XXXXXX")"
cp "$tmp" "$staging"
chmod 700 "$staging"
mv -f "$staging" "$INSTALLED"

mkdir -p "$BIN_DIR"
if [ ! -L "$LINK" ]; then
  ln -s "$INSTALLED" "$LINK"
fi

tag_staging="$(mktemp "${ROOT}/installed.tag.XXXXXX")"
printf '%s\n' "$TAG" >"$tag_staging"
mv -f "$tag_staging" "$TAG_FILE"

echo "已从标签 ${TAG} 安装 t3-custom → ${LINK}"
if ! command -v t3-custom >/dev/null 2>&1; then
  echo "提示: 将 ${BIN_DIR} 加入 PATH，或直接使用 ${LINK}"
fi
echo "下一步: 在 macOS 系统终端运行 t3-custom setup（或先 t3-custom status 查看状态）"