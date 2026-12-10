#!/usr/bin/env bash
# Prepara a VM das sessões cloud do Claude Code: Node do `engines`, pnpm do `packageManager` e dependências.
# Chamado por .claude/hooks/session-start.sh. Navegadores do Playwright ficam para quem precisa
# (skill prova-video-nuvem), para não atrasar toda sessão.
set -euo pipefail
cd "$(dirname "$0")/.."

want="$(node -p 'require("./package.json").engines.node' 2>/dev/null || sed -n 's/.*"node": "\([0-9.]*\)".*/\1/p' package.json | head -1)"
if [ "$(node -v 2>/dev/null)" != "v$want" ]; then
  dir="$HOME/.cache/node-v$want"
  if [ ! -x "$dir/bin/node" ]; then
    echo "baixando Node $want"
    rm -rf "$dir.tmp" "$dir.tar.xz"
    mkdir -p "$dir.tmp"
    # Arquivo em disco com retomada: uma conexão travada recomeça de onde parou.
    curl -fsSL --retry 5 --retry-all-errors -C - --connect-timeout 20 --max-time 120 \
      -o "$dir.tar.xz" "https://nodejs.org/dist/v$want/node-v$want-linux-x64.tar.xz"
    tar -xJf "$dir.tar.xz" -C "$dir.tmp" --strip-components=1
    rm -rf "$dir" "$dir.tar.xz"
    mv "$dir.tmp" "$dir"
  fi
  export PATH="$dir/bin:$PATH"
fi
corepack enable --install-directory "$(dirname "$(command -v node)")" >/dev/null 2>&1 || corepack enable
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

pnpm install --frozen-lockfile --prefer-offline

if [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qs "$PWD/node_modules/.bin" "$CLAUDE_ENV_FILE"; then
  echo "export PATH=\"$(dirname "$(command -v node)"):$PWD/node_modules/.bin:\$PATH\"" >> "$CLAUDE_ENV_FILE"
  echo "export COREPACK_ENABLE_DOWNLOAD_PROMPT=0" >> "$CLAUDE_ENV_FILE"
  echo "export PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/pw-scenarios" >> "$CLAUDE_ENV_FILE"
fi
echo "[cloud-setup] Pronto: Node $(node -v), pnpm $(pnpm -v), dependências instaladas."
