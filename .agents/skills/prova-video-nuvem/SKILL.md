---
name: prova-video-nuvem
description: Grava vídeo e prints de um fluxo do app web do RenanCode numa sessão cloud do Claude Code, escrevendo um Scenario e rodando `scenarios:prove` contra a main. Use numa sessão cloud quando a mudança de UI web precisar de prova ("grava um vídeo", "prova o fluxo", "teste de uso real", "manda os prints"), ou antes de dizer que uma mudança de UI está pronta e não houver preview do PR.
---

# Prova em vídeo na nuvem

O ambiente vem pronto pelo hook `SessionStart` (`scripts/cloud-setup.sh`: Node do `engines`, pnpm, dependências e `PLAYWRIGHT_BROWSERS_PATH`). O hook só roda quando a sessão abre dentro do RenanCode. Se `/tmp/cloud-setup.log` não existir ou não terminar em `[cloud-setup] Pronto` (por exemplo, sessão aberta em `/home/user` com vários repos), rode na raiz do repo:

```sh
CLAUDE_ENV_FILE=$HOME/.renancode-env bash scripts/cloud-setup.sh
```

e comece cada comando seguinte com `source ~/.renancode-env &&`, porque cada chamada do Bash é um shell novo.

## 1. Navegadores (uma vez por sessão, ~1 min)

O setup aponta `PLAYWRIGHT_BROWSERS_PATH` para `~/.cache/pw-scenarios`, longe dos navegadores da imagem que o `print-nuvem` usa. Instale pelo `playwright-core` de `scripts/`, que é a versão dos Scenarios (o `playwright` da raiz é outra versão e baixa o navegador errado):

```sh
(cd scripts && pnpm exec playwright-core install chromium-headless-shell ffmpeg)
```

## 2. Cenário

- Procure em `scripts/scenarios/*.e2e.ts` um cenário que já cubra o fluxo (`rg -l '<texto da tela>' scripts/scenarios`). Achou: use-o.
- Não achou: escreva `scripts/scenarios/<fluxo>.e2e.ts` seguindo a seção Scenarios de `docs/internals/15_testing.md`. Copie a estrutura de um cenário vizinho: `t3.project` e `t3.thread` antes de `t3.open(...)`, ações como um usuário faria e `app.screenshot("<rótulo>")` nos estados que importam. Nunca chame `agent.act`; o agente é o `Replay (dev)`, grátis.
- O cenário vai no mesmo commit da mudança.

## 3. Rodar

```sh
git fetch -q origin main
vp run scenarios:prove scripts/scenarios/<fluxo>.e2e.ts --base origin/main
```

Roda o cenário na `origin/main` e no `HEAD` (~2,5 min no total; pico de ~9 GB de RAM). `Not proven` só importa em correção de bug: ali o cenário precisa falhar na base e passar no head. Em feature ou cenário usado só para o vídeo, `Not proven` é esperado e a prova é o vídeo do head.

## 4. Mandar no chat

Os arquivos ficam em `scripts/.e2e/prove/{base,head}/results/` (`.webm` e `.png`), com o resumo em `scripts/.e2e/prove/proof.md`. Mande pelo `SendUserFile` o vídeo do `head` e os prints principais, com o do `base` quando o antes e depois ajudar. Não commite esses arquivos (`scripts/.e2e/` está no `.gitignore`).

## Limites

- Só web. iOS não roda na VM; desktop (Electron/IPC) e Android ficam fora dos Scenarios.
- Um `scenarios:prove` por vez.
- `--upload-command` (ghdrop) não existe na VM; os arquivos vão pelo chat.
