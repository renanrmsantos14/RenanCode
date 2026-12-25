---
name: verificar-bloco-eventos
description: "Verifica o bloco recolhido de eventos na timeline do chat web: eventos de rotina agrupam, e resposta com imagem, pedido ao usuário ou última da conversa fica visível. Use após mudar timelineEventGroups, TimelineEventGroupRow ou o kind event-group em MessagesTimeline.logic."
---

# Verificar o bloco de eventos

## Regras do produto

- Turno que começou por aviso (tarefa terminada, CI, compactação) e trouxe só rotina entra no bloco recolhido.
- Nunca entra: resposta com imagem, com pergunta ou pedido, card, HTML, plano, mensagem enviada ao usuário, turno com falha ou em andamento.
- A última resposta da conversa fica visível, e a última antes de cada mensagem do usuário também: enviar uma mensagem não pode esconder o que a pessoa estava lendo.
- O pedido é reconhecido pelo texto (interrogação em qualquer idioma; frases só em português e inglês). Na dúvida, mostre.
- O mobile não tem esse bloco.

## Testes rápidos

- `vp test run apps/web/src/components/chat/MessagesTimeline.logic.test.ts -t "event turn groups"`.

## No app (Scenario na nuvem, skill `prova-video-nuvem`)

1. Três tarefas terminadas (a 1ª só com texto, as outras duas com imagem) e um CI verde que termina em "Responda `ok`". O bloco mostra só 1 evento; as imagens e o pedido aparecem abertos.
2. Envie uma mensagem: o pedido continua visível acima dela.
3. Avisos de rotina seguidos: só o último aparece aberto, os anteriores ficam no bloco. Abrir o bloco e um evento mostra a resposta original.
