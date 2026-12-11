---
name: verificar-ui-card
description: "Verifica a ferramenta MCP ui_card (cartões interativos no chat: botões, escolha única/múltipla, checklist, formulário curto), o clique que envia a resposta na hora com a marca [card:id], os estados aberto/respondido/expirado e o cartão nativo do mobile. Use após mudar packages/shared/src/uiCard.ts, apps/server/src/mcp/toolkits/message/**, apps/web/src/components/chat/UiCardTimelineRow.tsx, a linha ui-card de MessagesTimeline.logic.ts, uiCardFromToolItem em toolOutput.ts apps/mobile/src/features/threads/ThreadUiCard.tsx ou uiCardStates em packages/client-runtime/src/work-log/threadFeed.ts."
---

# Verificar ui_card

## Cobre

- Shared: `readUiCard` (estrito: lista fora dos limites, rótulo repetido ou `kind` desconhecido rejeitam o cartão inteiro), `uiCardAnswerText`, `readUiCardAnswer` (lê a resposta de volta; texto editado devolve `undefined`), `isUiCardAnswer`, `uiCardResponseComplete`.
- Servidor: tool `ui_card` no MessageToolkit (Readonly, `alwaysLoad`, fora de clientes externos e subagentes), erro `invalid_request` com mensagem genérica; allowlist read-only no `ClaudeAdapterV2`; chave `t3UiCard` em `INLINE_WORK_OUTPUT` (ProjectionStore).
- Web: `UiCardTimelineRow.tsx` (B Expressivo), status derivado em `MessagesTimeline.logic.ts`, envio por `ctx.onSendAppMessage` (`dispatchMode: "queue"`), a fila da thread (`queueWorkflowAtom`) para reconhecer a resposta que ainda espera o turno.
- Mobile: `ThreadUiCard.tsx`, desenhado na linha `sent-message` com `uiCard`. Status vem por `UiCardContext` (a LegendList não re-renderiza linha montada por prop nova) e das mensagens na fila; envio por `onSendCommand` (outbox, funciona sem conexão). O mobile-nitro segue com o fallback em markdown.

## Roteiro

1. Testes: em `packages/shared`, `vp test run src/uiCard.test.ts`. No CI: `AgentContextBudget.test.ts` (lista `alwaysLoad` e `mcpToolListJsonBytes`) e os browser tests da timeline.
2. App real (`test-t3-app` ou nuvem com `prova-video-nuvem`), provedor Claude Haiku: "Use the ui_card tool to ask me which region to deploy to (North, South, East) as a single choice, then stop and wait." Repita com `actions` (Merge/Wait), `checklist` e `form` (texto obrigatório, número, select).
3. Cartão aberto: na escolha única, Tab entra uma vez e as setas mudam a opção; ícone do tipo, título, opções entram em cascata; "Send" desativado até a resposta ficar completa (obrigatório vazio ou número inválido mantém desativado).
4. Clicar/enviar: o botão apertado vira "Sending…", depois "✓ Answer sent" por ~1 s, depois o resumo (título e resposta). Nenhum balão de usuário aparece no chat. "Show details" abre as opções com a escolhida marcada (no formulário, campo e valor); "Hide details" fecha sem a conversa pular. Recarregar a página mantém o resumo. Com o agente ocupado (fila), o resumo continua ao rolar para longe e voltar ou trocar de thread; editar a resposta na fila faz o balão aparecer e o cartão mostra "Answered"; removê-la da fila reabre o cartão.
5. Expirado: com um cartão aberto, digite outra mensagem no composer e envie → selo "Expired", controles desativados.
6. Falha: cortar a rede e clicar → a mensagem "Couldn't send your answer" aparece dentro do cartão, que volta a aceitar clique com o que foi preenchido.
7. Convidado e painéis sem `canOperateThread`: cartão visível e congelado.
8. Mobile (aparelho): os quatro tipos; duplo toque envia uma vez; modo avião, responder e religar (a resposta sai uma vez); resposta removida da fila reabre o cartão com o que foi preenchido; pergunta do agente aberta desativa o cartão; o teclado não cobre o último campo do formulário; reabrir a thread não repete a entrada.
9. `evals/mcp-tool-use` caso `ui-cards.ndjson` quando mexer na descrição da tool.

## Limites

- Chat lateral (LinkedThreadPane) mostra o cartão desativado sem explicação.
- A resposta escondida não oferece "reverter para cá".
- A marca `[card:id]` fica oculta na fila do web; ao editar a fila ela aparece.
