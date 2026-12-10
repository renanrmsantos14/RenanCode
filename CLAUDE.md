@AGENTS.md

## Ambiente cloud (sessões cloud do Claude Code)

Sessão cloud = uma VM do Claude Code com um clone novo do GitHub, sem segredos nem dados da máquina do Renan. Ela gasta o limite do claude.ai do Renan.

- **Preparo da VM:** hook `SessionStart` (`.claude/hooks/session-start.sh` → `scripts/cloud-setup.sh`: Node do `engines`, pnpm, dependências). Só roda quando `CLAUDE_CODE_REMOTE=true`. Log em `/tmp/cloud-setup.log`; se o hook falhar, o resumo entra no contexto da sessão.
- **O que roda na VM:** código, `vp test run <arquivos>`, Scenarios e `scenarios:prove` com vídeo, e `vp run dev` com o provedor `Replay (dev)`.
- **Não dá para verificar lá:** login real, Connect/relay entre máquinas, desktop (Electron) e mobile em aparelho. Peça uma sessão local com o bloco ` ```t3-local-session ` (regra "Sessão local" do CLAUDE.md global da nuvem); sem retorno, diga que não foi provado.
- **Prova de UI web vai primeiro para a nuvem:** o agente local chama `t3_cloud_session_start` com a branch já publicada no GitHub e pede a skill `prova-video-nuvem` (prints e vídeo); depois lê o resultado com `t3_thread_wait`/`t3_thread_read`. Local (`test-t3-app`) só com login real, dado real ou várias máquinas.
- **Sessões cloud nunca** publicam release nem escrevem no `~/.t3/userdata`.
