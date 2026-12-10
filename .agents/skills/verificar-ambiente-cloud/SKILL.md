---
name: verificar-ambiente-cloud
description: "Verifica o preparo das sessões cloud do Claude Code: scripts/cloud-setup.sh, o hook SessionStart e o registro em .claude/settings.json. Use após mudar scripts/cloud-setup.sh, .claude/hooks/session-start.sh, .claude/settings.json, o campo engines/packageManager do package.json ou pnpm-lock.yaml."
---

# Verificar ambiente cloud

## Cobre

- `scripts/cloud-setup.sh`: Node do `engines`, corepack/pnpm, `pnpm install --frozen-lockfile`, PATH no `$CLAUDE_ENV_FILE`.
- `.claude/hooks/session-start.sh`: só roda com `CLAUDE_CODE_REMOTE=true`, log em `/tmp/cloud-setup.log`, sempre exit 0.
- `.claude/settings.json`: registro do hook (`startup|resume`, timeout 600 s).

## Preparar

- Use pasta e HOME descartáveis com sufixo do projeto, nunca o HOME real: `R=/tmp/cloud-renancode-repo H=/tmp/cloud-renancode-home`.
- Copie só o que o git conhece: `git ls-files -z | tar --null -T - -cf - | tar -x -C $R`.
- `free -m` antes: o `pnpm install` do monorepo precisa de ~2 GB de RAM e ~3 GB de disco; abaixo de 4 GB livres, pare.
- Rode com `env -i PATH=/usr/bin:/bin:<node22> HOME=$H CI=1`, para imitar a imagem da VM (Node 22, sem o Node do `engines`).

## Roteiro

1. `bash scripts/cloud-setup.sh` em HOME limpo → exit 0, baixa o Node do `engines` para `$H/.cache/node-v<versão>`, última linha `[cloud-setup] Pronto: Node v<engines>, pnpm …`.
2. Segunda execução → exit 0, sem baixar o Node de novo.
3. `CLAUDE_CODE_REMOTE=true CLAUDE_PROJECT_DIR=$R CLAUDE_ENV_FILE=/tmp/cloud-renancode-env HOME=$H bash .claude/hooks/session-start.sh` → exit 0, última linha `[cloud-setup] …`, o arquivo de ambiente tem um único `export PATH=` com o Node e `node_modules/.bin` (rode duas vezes: não duplica).
4. Sem `CLAUDE_CODE_REMOTE` → exit 0 e nenhuma saída.
5. Falha forçada (`CLAUDE_PROJECT_DIR` com `scripts/cloud-setup.sh` trocado por `exit 7`) → exit 0 e resumo `[cloud-setup] FALHOU`.
6. `jq . .claude/settings.json` → um `SessionStart` apontando para `$CLAUDE_PROJECT_DIR/.claude/hooks/session-start.sh`.

## Casos de borda

- Node da imagem (22) diferente do `engines`: o script baixa o do `engines` de nodejs.org; sem rede, falha com mensagem do `curl`.
- Electron não baixa binário no install (`allowBuilds.electron: false` em `pnpm-workspace.yaml`); se isso mudar, o CDN pode estar bloqueado na VM.
- Navegadores do Playwright ficam fora do setup (skill `prova-video-nuvem`).

## Evidência obrigatória

- Exit codes e a última linha de `/tmp/cloud-setup.log` (sem tokens).
- Prova final só numa sessão cloud nova depois do merge: `/tmp/cloud-setup.log` termina em `[cloud-setup] Pronto`. Ao abrir por `t3_cloud_session_start`, passe `baseBranch: "origin/main"`.

## Limites

- Sessão cloud não verifica login real, Connect/relay, desktop (Electron) nem mobile em aparelho.
- Não rode `vp run dev`, typecheck ou suíte completa nesta verificação.
