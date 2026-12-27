#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="$HOME/.local/share/orca-cjk/toolchain/node_modules/.bin:$PATH"

if ! command -v pnpm >/dev/null || ! command -v node >/dev/null; then
  print -u2 '请先安装仓库指定的 Node 和 pnpm，详见 docs/development.md。'
  exit 1
fi
if [[ ! -d node_modules/electron ]]; then
  print -u2 '首次启动前请在 Orca-CJK 目录执行 pnpm install --frozen-lockfile。'
  exit 1
fi

exec pnpm run dev:cjk "$@"
