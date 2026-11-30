---
name: verificar-caixa-decisoes
description: "Verifica a caixa de decisões (/decisoes): a fila única de perguntas e aprovações pendentes de todas as threads, respondida pelo teclado, o item Decisions com contagem na barra lateral e a entrada no command palette. Use após mudar packages/client-runtime/src/state/threadRequests.ts (deriveDecisionQueue), apps/web/src/state/threads.ts (decisionQueueAtom), apps/web/src/components/decisions/**, apps/web/src/routes/_chat.decisoes.tsx, SidebarChrome.tsx (SidebarDecisionsItem), ChildThreadApprovals.tsx (ChildApproval) ou QuestionsSidePanel.tsx."
---

# Verificar caixa de decisões

## Cobre

- `deriveDecisionQueue` lê `source.pendingRuntimeRequest` dos shells das threads (sem servidor novo): uma entrada por thread, mais antiga primeiro; fora ficam subagentes nativos, `auth_refresh` e threads arquivadas.
- Rota `/decisoes`: lista à esquerda (em cima no estreito), detalhe à direita com `QuestionsSidePanel` (pergunta) ou `ChildApproval` (aprovação). A resposta vai para a thread da entrada.
- Teclado: J/K ou setas movem; 1–9 escolhe e Enter envia (do próprio painel de pergunta); O abre a thread. Respondida, a entrada sai e a seleção fica na mesma posição.
- Barra lateral: item "Decisions" com contagem só quando há pendência (some com 0); o selo fica no `SidebarMenuItem`, fora do `overflow-hidden` do botão.
- Dicas de teclado só a partir de `md`.

## Testes rápidos

- `packages/client-runtime`: `vp test run src/state/threadRequests.test.ts`.
- `vp run i18n:check` na raiz.

## Roteiro manual (web, dev, Replay)

1. `vp run dev`, parear o navegador. Criar pendências: `node apps/server/src/bin.ts thread start --base-dir .t3 --provider devReplay --model question --title "<título>" <pasta-do-projeto> "go"` (2 projetos diferentes) e uma aprovação com `window.t3dev.replay("approval")` no navegador (precisa de runtime approval-required).
2. Barra lateral: item Decisions com o número de pendências, selo inteiro (não cortado).
3. Abrir `/decisoes` (item da barra ou command palette "Decisions"): lista com título, projeto e tempo; a mais antiga selecionada.
4. J/K muda a seleção. Na pergunta: `1` e Enter → toast de conclusão, a entrada some, a seleção avança, a thread fica Done.
5. Selecionar a aprovação: Decline/Approve; Approve → a entrada some e a thread termina.
6. Fila vazia: "Nothing waiting on you" e o item Decisions some da barra lateral.
7. Viewport 390×844: lista em cima, detalhe embaixo, sem dicas de teclado nem sobreposição com o selo de RAM.

## Casos de borda

- Anexos na resposta não são suportados pela fila; "Move to composer" abre a thread com a pergunta no composer.
- Ambiente sem escopo de operar: a pergunta aparece desabilitada.
