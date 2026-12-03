---
name: verificar-recibo-desperdicio
description: "Verifica o recibo de desperdício sob a resposta do agente (leitura repetida, saída grande sem filtro, modelo pesado em busca). Use após mudar wasteReceipt em client-runtime, WasteReceipt.tsx, readRunWasteInput, outputBytes no WireProjection ou WasteReceiptRules em contracts/settings."
---

# Verificar recibo de desperdício

## Cobre

- Servidor: `outputBytes` em `projectTurnItemForWire` (o tamanho sobrevive à saída omitida e não muda ao reprojetar).
- Regras: `WasteReceiptRules` em `packages/contracts/src/settings.ts`, lidas de `wasteReceipt` no `settings.json` do servidor.
- Cliente: `deriveWasteReceipt` (client-runtime), `readRunWasteInput` e `WasteReceipt` sob a meta da resposta.

## Roteiro

1. Testes: `vp test run apps/server/src/orchestration-v2/WireProjection.test.ts packages/client-runtime/src/work-log/wasteReceipt.test.ts` e, em `apps/web`, `vp test run --project browser src/components/chat/WasteReceipt.browser.test.tsx`.
2. App real: `vp run dev --no-seed`, thread com Opus pedindo "leia App.tsx três vezes e rode `cat` num arquivo de 50 KB".
3. Ao fim do turno: linha "Waste receipt: N findings" sob a resposta; clicar abre os achados com onde e por quê. Durante o streaming, nada aparece.
4. Turno sem desperdício: nenhuma linha. Ler, editar e ler de novo o mesmo arquivo também não conta como leitura repetida (o `cat` pelo shell continua contando).
5. Em `.t3/userdata/settings.json` do worktree, `"wasteReceipt": { "repeatedReads": 2 }` muda o resultado sem rebuild; `"enabled": false` some com o recibo.
6. Recarregar a thread: o recibo volta igual (vem de `outputBytes`, não da saída).

## Limites

- Mobile não mostra o recibo; a lógica em client-runtime está pronta para ele.
- Sem RAM para o dev server, o teste de navegador é a prova de tela; diga que falta o app real.
