---
name: verificar-sessao-local-nuvem
description: Verifica que uma sessão Claude cloud consegue pedir uma sessão local pelo bloco t3-local-session, que o pedido vira card (web, mobile e mobile-nitro) e começa sozinho na máquina menos carregada, que aprovar cria a thread local na worktree da branch cloud e que o resultado volta para a nuvem. Use após mudar apps/server/src/claudeCloud/CloudLocalSessionRequests*, localSessionRequest*, a nota anexada em ClaudeCloudSessions, o turn item local_session_request ou os LocalSessionRequestCard.
---

# Verificar sessão local pedida pela nuvem

Só prova de verdade com sessão cloud real (conta Claude logada); Replay e a VM cloud não geram o espelho.

1. Suba `vp run dev` (skill `test-t3-app`) com cópia de `statev2.sqlite` e `settings.json` mínimo; a branch do projeto precisa estar no GitHub.
2. Inicie uma thread "Claude cloud" e peça: `Peça ao RenanCode uma sessão local que rode "git status" e devolva a saída.` A primeira mensagem leva a nota que ensina o bloco ` ```t3-local-session ` com `{task, reason, model?}`.
3. Esperado no app: card "Executar uma sessão local?" com Tarefa, Motivo e Modelo solicitado (padrão Sonnet); em 2–30 s (mais rápido quanto menos carregada a máquina; 90 s com pressão severa) a máquina manda `t3-local-session-result <id> accepted on <rótulo> [<environmentId>]` e abre a sessão sozinha.
4. Sessão local: thread filha, runtime `full-access` (nenhum pedido de permissão), na worktree da branch `claude/...` (ou da base se a branch não existir); ao fim de cada run o resultado volta à nuvem e o card vira "Aprovado" com "Abrir sessão local".
5. Recusar ainda funciona se clicado antes do atraso acabar: a nuvem recebe `declined` e nenhuma máquina reivindica.
6. Duas máquinas ligadas à mesma conta: só uma roda. As duas podem mandar `accepted on …`; a primeira na ordem de eventos da nuvem vence e o card da outra vira "Respondido em outra máquina". Confira que só uma thread local nasceu (sidebar das duas máquinas).
7. Mobile (`apps/mobile` e `apps/mobile-nitro`): o mesmo card aparece e responde; sem aparelho, registre "não provado em aparelho".
8. Limpeza: arquive as threads de teste e encerre o dev server pelo PID/tarefa que você iniciou.
