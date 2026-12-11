---
name: verificar-ui-card
description: "Verifica a ferramenta MCP ui_card (cartões interativos no chat: botões, escolha única/múltipla, checklist, formulário curto), o clique que envia a resposta na hora com a marca [card:id], os estados aberto/respondido/expirado e o cartão nativo do mobile. Use após mudar packages/shared/src/uiCard.ts, apps/server/src/mcp/toolkits/message/**, apps/web/src/components/chat/UiCardTimelineRow.tsx, a linha ui-card de MessagesTimeline.logic.ts, uiCardFromToolItem em toolOutput.ts apps/mobile/src/features/threads/ThreadUiCard.tsx ou uiCardStatuses em packages/client-runtime/src/work-log/threadFeed.ts."
---

# Verificar ui_card

## Cobre

- Shared: `readUiCard` (estrito: lista fora dos limites, rótulo repetido ou `kind` desconhecido rejeitam o cartão inteiro), `uiCardAnswerText`, `isUiCardAnswer`, `uiCardResponseComplete`.
- Servidor: tool `ui_card` no MessageToolkit (Readonly, `alwaysLoad`, fora de clientes externos e subagentes), erro `invalid_request` com mensagem genérica; allowlist read-only no `ClaudeAdapterV2`; chave `t3UiCard` em `INLINE_WORK_OUTPUT` (ProjectionStore).
- Web: `UiCardTimelineRow.tsx` (B Expressivo), status derivado em `MessagesTimeline.logic.ts`, envio por `ctx.onSendAppMessage` (`dispatchMode: "queue"`), `sentCardIds` para não responder duas vezes após remontar.
- Mobile: `ThreadUiCard.tsx`, desenhado na linha `sent-message` com `uiCard`. Status vem por `UiCardContext` (a LegendList não re-renderiza linha montada por prop nova) e das mensagens na fila; envio por `onSendCommand` (outbox, funciona sem conexão). O mobile-nitro segue com o fallback em markdown.

## Roteiro

1. Testes: em `packages/shared`, `vp test run src/uiCard.test.ts`. No CI: `AgentContextBudget.test.ts` (lista `alwaysLoad` e `mcpToolListJsonBytes`) e os browser tests da timeline.
2. App real (`test-t3-app` ou nuvem com `prova-video-nuvem`), provedor Claude Haiku: "Use the ui_card tool to ask me which region to deploy to (North, South, East) as a single choice, then stop and wait." Repita com `actions` (Merge/Wait), `checklist` e `form` (texto obrigatório, número, select).
3. Cartão aberto: na escolha única, Tab entra uma vez e as setas mudam a opção; ícone do tipo, título, opções entram em cascata; "Send" desativado até a resposta ficar completa (obrigatório vazio ou número inválido mantém desativado).
4. Clicar/enviar: a mensagem do usuário sai na hora, sem a marca `[card:<id>]` à vista; o cartão vira "Answered" e perde a cascata. Com o agente ocupado (fila), o cartão continua respondido ao rolar para longe e voltar ou trocar de thread.
5. Expirado: com um cartão aberto, digite outra mensagem no composer e envie → selo "Expired", controles desativados.
6. Falha: cortar a rede e clicar → toast "Couldn't send your answer", cartão volta a aceitar clique.
7. Convidado e painéis sem `canOperateThread`: cartão visível e congelado.
8. Mobile (aparelho): os quatro tipos; duplo toque envia uma vez; modo avião, responder e religar (a resposta sai uma vez); resposta removida da fila reabre o cartão com o que foi preenchido; pergunta do agente aberta desativa o cartão; o teclado não cobre o último campo do formulário; reabrir a thread não repete a entrada.
9. `evals/mcp-tool-use` caso `ui-cards.ndjson` quando mexer na descrição da tool.

## Limites

- Chat lateral (LinkedThreadPane) mostra o cartão desativado sem explicação.
- Cancelar mostra "Answered" (não há selo próprio de cancelado).
- A marca `[card:id]` fica oculta na bolha e na fila do web; ao editar a fila ela aparece.
