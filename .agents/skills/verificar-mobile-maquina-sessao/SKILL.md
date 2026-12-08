---
name: verificar-mobile-maquina-sessao
description: "Verifica no app mobile de qual máquina é cada sessão: ícone da máquina nas Linhas simples da lista e chip com ícone e nome acima do composer da thread. Use após mudar apps/mobile/src/features/threads/thread-row-layout.ts ou ComposerEnvironmentChip.tsx."
---

# Verificar a máquina da sessão no mobile

## Cobre

- `apps/mobile/src/features/threads/thread-row-layout.ts`: Linhas simples com `environment:compact` entre o título e a hora.
- `apps/mobile/src/features/threads/ComposerEnvironmentChip.tsx` e o encaixe em `ThreadComposer.tsx` (ao lado do medidor de uso).
- Regra, igual à lista: sessão cloud sempre mostra "Cloud"; máquina só com 2+ ambientes salvos; rascunho de nova tarefa não mostra o chip.

## Preparar ambiente

- Aparelho Android pareado por QR do adb (POCO) com o APK do release, ou `test-t3-mobile`. Precisa de 2+ ambientes salvos no app (ex.: notebook e desktop) e de uma sessão cloud.

## Roteiro automático

1. CI do PR verde (`ci_logs`), inclusive `i18n:check` (chave `bb489158d16a96bd` do texto de ajuda das Linhas simples) e a cobertura do React Compiler.

## Roteiro em aparelho (ainda não executado; promover quando rodar)

1. Settings → Thread rows → ligar "Linhas simples": cada linha mostra título, ícone da máquina e hora; o título encolhe com reticências e o ícone não some.
2. Máquina sem tipo definido no servidor: no lugar do ícone aparece o nome curto.
3. Sessão cloud na lista: ícone de nuvem.
4. Abrir uma thread: chip com ícone e nome da máquina acima do composer, à esquerda do medidor de uso, alinhado ao centro; em tela estreita o medidor corta com reticências sem passar da borda.
5. Abrir uma sessão cloud: chip "Cloud" com ícone de nuvem.
6. Nova tarefa (rascunho): sem chip.
7. Com só 1 ambiente salvo: chip e ícone somem (exceto em sessão cloud).
