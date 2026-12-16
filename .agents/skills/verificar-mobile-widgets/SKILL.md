---
name: verificar-mobile-widgets
description: "Verifica os widgets de tela inicial do mobile Android (Agent Activity e Subscription usage): dados publicados pelo app, toque abrindo o app e marcação de desatualizado pelo alarme T3WidgetExpiry com o app fechado. Use após mudar apps/mobile/src/widgets/*.android.*, agentActivityWidgetTimeline.ts, LocalAgentAlertsCoordinator.tsx, o módulo modules/t3-widget-expiry ou a entrada expo-widgets do app.config.ts."
---

# Verificar widgets do mobile (Android)

## Cobre

- `AgentActivityWidget.android.tsx`: layout Compose; marca as linhas em andamento como "Out of date" quando `Date.now() >= staleAt`.
- `publishAgentActivity.android.ts`: publica o snapshot com `staleAt` (10 min, `AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS`), agenda o alarme `T3WidgetExpiry` e republica quando o app vai para segundo plano. O toque usa o listener do app (o Android não tem `widgetURL`).
- `SubscriptionUsage.android.tsx` e `publishSubscriptionUsage.android.ts`: mesmo padrão de alarme para as cotas.

## Roteiro automático

1. CI do PR verde (`ci_logs`): typecheck, lint e `agentActivityWidgetTimeline.test.ts`. O CI de PR não compila Kotlin nem renderiza o widget.

## Roteiro em aparelho

Pelo release (ou APK de `fork-release-android.yml -f publish=false`, ver `verificar-mobile-menu-flutuante`):

1. Adicionar o widget "Agent Activity" na tela inicial. Sem ter aberto o app: "Open RenanCode to connect".
2. Abrir o app com um agente rodando e outro esperando aprovação, depois ir para a tela inicial: as duas linhas aparecem com o status certo.
3. Tocar no widget: o app abre na thread do topo.
4. Fechar o app (deslizar dos recentes) com um agente ainda rodando e esperar 10 min sem abrir: a linha vira "Out of date" e o título troca para "Out of date". Linhas concluídas ou com falha não mudam.
5. Abrir o app de novo e voltar para a tela inicial: o widget volta a mostrar o estado real.
6. Reiniciar o aparelho com um alarme pendente: depois do boot o widget ainda vira "Out of date" no horário.

## Evidência obrigatória

- CI do PR; prints dos passos 2 e 4 (antes e depois dos 10 min).
