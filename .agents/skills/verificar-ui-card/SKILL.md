---
name: verificar-ui-card
description: "Verifica a ferramenta MCP ui_card (cartões interativos no chat: botões, escolha única/múltipla, checklist, formulário curto), o clique que envia a resposta na hora com a marca [card:id], os estados aberto/respondido/expirado e o fallback em texto no mobile. Use após mudar packages/shared/src/uiCard.ts, apps/server/src/mcp/toolkits/message/**, apps/web/src/components/chat/UiCardTimelineRow.tsx, a linha ui-card de MessagesTimeline.logic.ts, uiCardFromToolItem em toolOutput.ts ou o fallback de cartão em packages/client-runtime/src/work-log/threadFeed.ts."
---

# Verificar ui_card

## Cobre

- Shared: `readUiCard` (estrito: lista fora dos limites, rótulo repetido ou `kind` desconhecido rejeitam o cartão inteiro), `uiCardAnswerText`, `isUiCardAnswer`, `uiCardResponseComplete`.
- Servidor: tool `ui_card` no MessageToolkit (Readonly, `alwaysLoad`, fora de clientes externos e subagentes), erro `invalid_request` com mensagem genérica; allowlist read-only no `ClaudeAdapterV2`; chave `t3UiCard` em `INLINE_WORK_OUTPUT` (ProjectionStore).
- Web: `UiCardTimelineRow.tsx` (B Expressivo), status derivado em `MessagesTimeline.logic.ts`, envio por `ctx.onSendAppMessage` (`dispatchMode: "queue"`), `sentCardIds` para não responder duas vezes após remontar.
- Mobile: só fallback em markdown via `sent-message` com o aviso "Answer this card in the web or desktop app." (cartão nativo fica para a Fase E).

## Roteiro

1. Testes: em `packages/shared`, `vp test run src/uiCard.test.ts`. No CI: `AgentContextBudget.test.ts` (lista `alwaysLoad` e `mcpToolListJsonBytes`) e os browser tests da timeline.
2. App real (`test-t3-app` ou nuvem com `prova-video-nuvem`), provedor Claude Haiku: "Use the ui_card tool to ask me which region to deploy to (North, South, East) as a single choice, then stop and wait." Repita com `actions` (Merge/Wait), `checklist` e `form` (texto obrigatório, número, select).
3. Cartão aberto: na escolha única, Tab entra uma vez e as setas mudam a opção; ícone do tipo, título, opções entram em cascata; "Send" desativado até a resposta ficar completa (obrigatório vazio ou número inválido mantém desativado).
4. Clicar/enviar: a mensagem do usuário sai na hora, sem a marca `[card:<id>]` à vista; o cartão vira "Answered" e perde a cascata. Com o agente ocupado (fila), o cartão continua respondido ao rolar para longe e voltar ou trocar de thread.
5. Expirado: com um cartão aberto, digite outra mensagem no composer e envie → selo "Expired", controles desativados.
6. Falha: cortar a rede e clicar → toast "Couldn't send your answer", cartão volta a aceitar clique.
7. Convidado e painéis sem `canOperateThread`: cartão visível e congelado.
8. Mobile (test-t3-mobile): o cartão aparece como mensagem do agente com título, opções em lista e o aviso para responder no web/desktop.
9. `evals/mcp-tool-use` caso `ui-cards.ndjson` quando mexer na descrição da tool.

## Limites

- Chat lateral (LinkedThreadPane) mostra o cartão desativado sem explicação.
- Cancelar mostra "Answered" (não há selo próprio de cancelado).
- A marca `[card:id]` fica oculta na bolha e na fila do web; no mobile e ao editar a fila ela aparece.
