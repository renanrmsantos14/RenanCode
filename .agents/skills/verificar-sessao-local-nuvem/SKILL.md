---
name: verificar-sessao-local-nuvem
description: Verifica que uma sessão Claude cloud consegue pedir uma sessão local pelo bloco t3-local-session, que o pedido vira card de aprovação (web, mobile e mobile-nitro), que aprovar cria a thread local na worktree da branch cloud e que o resultado volta para a nuvem. Use após mudar apps/server/src/claudeCloud/CloudLocalSessionRequests*, localSessionRequest*, a nota anexada em ClaudeCloudSessions, o turn item local_session_request ou os LocalSessionRequestCard.
---

# Verificar sessão local pedida pela nuvem

Só prova de verdade com sessão cloud real (conta Claude logada); Replay e a VM cloud não geram o espelho.

1. Suba `vp run dev` (skill `test-t3-app`) com cópia de `statev2.sqlite` e `settings.json` mínimo; a branch do projeto precisa estar no GitHub.
2. Inicie uma thread "Claude cloud" e peça: `Peça ao RenanCode uma sessão local que rode "git status" e devolva a saída.` A primeira mensagem leva a nota que ensina o bloco ` ```t3-local-session ` com `{task, reason, model?}`.
3. Esperado no app: card "Executar uma sessão local?" com Tarefa, Motivo e Modelo solicitado (padrão Sonnet) e botões de aprovar e recusar; a thread conta como esperando o usuário.
4. Recusar: a nuvem recebe `t3-local-session-result <id> declined` e o card fecha como recusado.
5. Aprovar (repita com outro pedido): nasce uma thread local filha, runtime `approval-required`, na worktree da branch `claude/...` (ou da base se a branch não existir); a nuvem recebe `accepted` e, ao fim de cada run, o resultado. Card vira "Aprovado" com "Abrir sessão local".
6. Duas máquinas ligadas à mesma conta: o card da outra máquina passa a "Respondido em outra máquina" quando vê a mensagem `accepted`/`declined`.
7. Mobile (`apps/mobile` e `apps/mobile-nitro`): o mesmo card aparece e responde; sem aparelho, registre "não provado em aparelho".
8. Limpeza: arquive as threads de teste e encerre o dev server pelo PID/tarefa que você iniciou.
