---
name: verificar-mobile-cabecalho-thread
description: "Verifica o cabeçalho da thread no app mobile Android: barra só com Git e ⋮ no celular, Terminal e Arquivos dentro do ⋮, subtítulo com projeto e PR/checks, e a barra flutuante de vidro no One UI. Use após mudar apps/mobile/src/features/threads/ThreadHeader.tsx, ThreadGitControls*, ThreadGlassBar*, thread-floating-header.tsx, ThreadScreenHost.tsx, o subtítulo em ThreadRouteScreen.tsx, AppBar.android.tsx ou AndroidScreenHeader.android.tsx."
---

# Verificar o cabeçalho da thread no mobile

## Cobre

- `apps/mobile/src/features/threads/ThreadHeader.tsx`: no celular (sem split view) Arquivos é `overflowOnly` e o menu Terminal é `overflow`; em split view os dois voltam para a barra.
- `apps/mobile/src/components/ui/AppBar.android.tsx` e `AndroidScreenHeader.android.tsx`: menus com `overflow` viram submenu do ⋮; botões de menu vêm antes do ⋮ em toda AppBar do Android; com busca inline todo menu é botão.
- `threadHeaderPullRequestLabel` (`ThreadGitControls.logic.ts`) e o subtítulo em `ThreadRouteScreen.tsx`: com PR vinculado `projeto · PR #N · estado` (checks enquanto aberto; mesmo PR da linha da lista); sem PR `projeto · máquina · origem`. Vale também no iOS.
- `ThreadGlassBar.android.tsx`, `thread-floating-header.tsx` e `ThreadScreenHost.tsx`: no Android com navegação One UI e sem split view, a thread aberta troca a AppBar por uma barra flutuante de vidro (voltar, pílula do título com a marca dos checks, cápsula com Git e ⋮) desenhada sobre o feed. Rascunho, fallback (carregando/erro), split view e os outros estilos de navegação continuam com a AppBar em fluxo.

## Preparar ambiente

- Aparelho Android pareado por QR do adb (POCO) com o APK de prova (`fork-release-android.yml` com `publish=false`), ou `test-t3-mobile`. Uma thread com PR aberto com checks, uma com PR mesclado e uma sem PR.

## Roteiro automático

1. `cd apps/mobile && vp test run src/state/use-thread-pr.test.ts` (Node 26): o caso "labels the thread bar…" cobre sem PR, mesclado, aberto, checks falhando e sem snapshot.
2. CI do PR verde (`ci_logs`): `AppBar.android.test.tsx` e `ThreadScreenHost.test.tsx` só rodam lá (precisam de `jsdom`). Hook novo no `ThreadScreenOutlet` exige mock correspondente em `ThreadScreenHost.test.tsx`.

## Roteiro em aparelho (ainda não executado; promover quando rodar)

1. Abrir uma thread no celular: a barra mostra voltar, título, Git e ⋮, nesta ordem; o título cabe bem mais que antes.
2. ⋮: lista Terminal (com seta), Arquivos, Compartilhar com convidado e Abrir no Devin.
3. ⋮ → Terminal: abre o submenu com as sessões e os scripts; tocar numa sessão abre o terminal; voltar retorna ao ⋮.
4. ⋮ → Arquivos abre a tela de arquivos; nela (e em Settings, anexo, zip) o ⋮ é o último botão da barra.
5. Thread com PR aberto e CI rodando: subtítulo `projeto · PR #N · Checks pending`, e muda sozinho quando o CI termina.
6. Thread com PR mesclado: `projeto · PR #N · Merged`. Thread sem PR: `projeto · máquina`.
7. Tablet ou split view: Arquivos, Git e Terminal continuam como botões, com o ⋮ por último.
8. iOS: toolbar igual à de antes; só o subtítulo muda.
9. Android com navegação One UI, celular, thread aberta: voltar, pílula do título e cápsula Git + ⋮ flutuam em vidro; o feed rola por baixo com o degradê no topo e a primeira mensagem não fica escondida atrás da barra. Com PR, a pílula mostra a marca dos checks ao lado do subtítulo.
10. Mesmo aparelho: rascunho (thread nova), thread carregando e split view mostram a AppBar comum; trocar o estilo de navegação nas configurações volta à AppBar comum na thread aberta.
11. Fonte do sistema no máximo: título e subtítulo cabem na pílula, e o aviso de ação Git em andamento não fica por baixo da barra.
