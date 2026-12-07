---
name: verificar-mobile-animacoes
description: "Verifica as transições curtas do app mobile (Android): crossfade das abas, fade do FAB Nova thread, entrada da tela da thread, estados vazios e de carregamento, banners e seções reveladas por switch. Use após mudar apps/mobile/src/lib/motion.ts, WorkspaceTabPanes.tsx, EmptyState.tsx, AndroidHomeFab.android.tsx ou entering/exiting em apps/mobile/src/features/**."
---

# Verificar transições do app mobile

## Cobre

- `apps/mobile/src/lib/motion.ts` (`MOTION_ENTER`, `MOTION_ENTER_UP`, `MOTION_EXIT`, `MOTION_LAYOUT`, todos com `ReduceMotion.System`).
- `WorkspaceTabPanes.tsx` (opacidade das abas animada no UI thread), `EmptyState.tsx`, `AndroidHomeFab.android.tsx`, `ThreadDetailScreen.tsx`, `NewTaskDraftScreen.tsx`, telas de Pull requests, `LabsCloudSections.tsx`.

## Roteiro automático

1. CI do PR verde (`ci_logs`): typecheck, lint e testes do mobile. Mocks de `react-native-reanimated` em testes precisam exportar o que os arquivos tocados importam.

## Roteiro em aparelho (Android)

Preparar: release instalado por `adb install -r` (ver memória adb-qr-celular) e gravação com `adb shell screenrecord --time-limit 20 /sdcard/v.mp4`.

1. Trocar Chats → Pulls → Usage → Chats: crossfade curto (~150 ms), sem piscar branco/preto e sem a aba anterior aparecer por cima depois.
2. Ao abrir o app, a aba inicial aparece sem fade.
3. Em Chats, o botão Nova thread surge com fade ao voltar de outra aba.
4. Abrir uma thread: o conteúdo entra com fade, sem flash.
5. Lista vazia (filtro sem resultado) e carregamento em Pulls: aparecem com fade.
6. Configurações do Android › Acessibilidade › Remover animações ligado: tudo troca seco, sem erro.

## Evidência obrigatória

- CI do PR; vídeo dos passos 1, 3 e 4 no aparelho.

## Limites

- Sem animação em listas grandes (feed da thread, linhas da lista de threads, linhas de PR) e nada em loop.
- A largura da pílula flutuante muda sem animação de propósito (view nativa + camada de blur medidas pelo mesmo estilo).
- `ThreadUndoNotice` e o toast do `ThreadFeed` ficaram de fora: o primeiro desmonta antes da saída tocar; o segundo tem mock de reanimated sem `reduceMotion` no teste.
