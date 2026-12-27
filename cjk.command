#!/bin/zsh
set -eu
cd -- "${0:A:h}"

if [[ ! -f package.json && -d .git && "$(git config --bool core.sparseCheckout)" == true ]]; then
  print '正在恢复当前版本的 cjk 源码…'
  git sparse-checkout disable
fi
if [[ ! -f config/scripts/development/launch/run-orca-cjk.mjs ]]; then
  print -u2 '请在 cjk 仓库根目录启动。'
  exit 1
fi

toolchain="$HOME/.local/share/orca-cjk/toolchain"
export PATH="$toolchain/node_modules/.bin:$PATH"
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major === 24 && minor >= 16 ? 0 : 1)' 2>/dev/null ||
   [[ "$(pnpm --version 2>/dev/null)" != 12.18.0 || "$(bun --version 2>/dev/null)" != 1.5.0 ]]; then
  if ! command -v npm >/dev/null; then
    for candidate in "$HOME"/.nvm/versions/node/v*/bin(NOn) /opt/homebrew/bin /usr/local/bin; do
      if [[ -x "$candidate/npm" ]]; then
        export PATH="$toolchain/node_modules/.bin:$candidate:$PATH"
        break
      fi
    done
  fi
  if ! command -v npm >/dev/null; then
    print -u2 '需要 npm 来安装 cjk 工具链，请先安装 Node.js。'
    exit 1
  fi
  print '正在为 cjk 安装指定版本的 Node、pnpm 和 Bun…'
  npm install --prefix "$toolchain" --no-audit --no-fund node@24.16.0 pnpm@12.18.0 bun@1.5.0
  rehash
fi

if [[ ! -d node_modules/electron/dist || ! -x node_modules/.bin/electron-vite ||
      ! -d node_modules/quickjs-emscripten-core || ! -d node_modules/@jitl/quickjs-singlefile-cjs-release-sync ]]; then
  print '正在安装并编译工作台依赖…'
  pnpm install --frozen-lockfile
fi
exec pnpm run dev:cjk "$@"
