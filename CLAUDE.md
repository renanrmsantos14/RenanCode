@AGENTS.md

## Ambiente cloud (sessões cloud do Claude Code)

Sessão cloud = uma VM do Claude Code com um clone novo do GitHub, sem segredos nem dados da máquina do Renan. Ela gasta o limite do claude.ai do Renan.

- **Preparo da VM:** hook `SessionStart` (`.claude/hooks/session-start.sh` → `scripts/cloud-setup.sh`: Node do `engines`, pnpm, dependências). Só roda quando `CLAUDE_CODE_REMOTE=true`. Log em `/tmp/cloud-setup.log`; se o hook falhar, o resumo entra no contexto da sessão.
- **O que roda na VM:** código, `vp test run <arquivos>`, Scenarios e `scenarios:prove` com vídeo, e `vp run dev` com o provedor `Replay (dev)`.
- **Não dá para verificar lá:** login real, Connect/relay entre máquinas, desktop (Electron) e mobile em aparelho. Peça uma sessão local com o bloco ` ```t3-local-session ` (regra "Sessão local" do CLAUDE.md global da nuvem); sem retorno, diga que não foi provado.
- **Prova de UI web vai primeiro para a nuvem:** o agente local chama `t3_cloud_session_start` com a branch já publicada no GitHub e pede a skill `prova-video-nuvem` (prints e vídeo); o fim da sessão acorda a thread, que lê o resultado com `t3_thread_read`. Local (`test-t3-app`) só com login real, dado real ou várias máquinas.
- **Comandos proibidos na nuvem:** release e publicação (`fork-release-*`, `release*`, `publish-aur`, EAS), deploy do relay (`deploy-relay`), qualquer escrita no `~/.t3/userdata` e `gh workflow run` de release. Merge na `main` dispara release automático; só o Renan decide.
- **Nesta máquina local:** o hook global `block-heavy.py` barra typecheck, lint, suíte e build completos enquanto esta seção existir (vão para o CI ou a nuvem); teste de um arquivo (`vp test run <arquivo>`) continua local.
- **Roda na VM:** `bash scripts/cloud-setup.sh` (Node do `engines`, pnpm, `pnpm install --frozen-lockfile`) e, no piloto do PR #254, `scenarios:prove` (~100 s por lado, pico ~7 GB). Typecheck e suíte completa na VM: não verificado. Prova do hook na VM real: ver `verificar-ambiente-cloud`.
- **Sessões cloud nunca** publicam release nem escrevem no `~/.t3/userdata`.
