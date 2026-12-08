---
name: verificar-mobile-menu-flutuante
description: "Verifica o vidro do mobile Android (estilo One UI): pílula de abas, botão Nova thread, composer e flutuantes do chat, barra de seleção e menus suspensos, com refração real no Android 13+, blur no 12 e sólido abaixo. Use após mudar T3GlassModule.kt, apps/mobile/src/components/ui/{NativeGlass,GlassSurface,AndroidAnchoredMenu}*, src/lib/glass-material.ts, apps/mobile/src/features/layout/workspace/{AndroidWorkspaceNavigation,WorkspaceRootScreen.android,android-workspace-navigation-colors,floating-workspace-tabs}*, AdaptiveWorkspaceLayout.tsx, T3WorkspaceNavigationModule.kt, ScrollComposeButton.android.tsx, AndroidHomeFab.android.tsx ou floating-working-control.tsx."
---

# Verificar vidro do mobile (Android, One UI)

## Cobre

- `T3GlassModule.kt`: `T3GlassTarget` grava os filhos num `RenderNode`; `T3Glass` desenha o fundo (Android 13+: shader AGSL com refração na borda, miolo fosco; Android 12: blur + tint + aro; abaixo: sólido). `src/lib/glass-material.ts` guarda o material.
- `NativeGlass.android.tsx` (`GlassTarget`, `NativeGlass`, `GlassBackdropScope`). Regra dura: o vidro nunca é descendente do alvo que lê; é irmão dele. Alvos podem ser aninhados.
- Pílula de abas: `AndroidWorkspaceNavigation.android.tsx`, `GlassBlurTarget` em `WorkspaceRootScreen.android.tsx` e `AdaptiveWorkspaceLayout.tsx`, `T3WorkspaceNavigationModule.kt` (`floatingTabs`: pílula transparente, só o indicador).
- Botão Nova thread: `ScrollComposeButton.android.tsx` (`glassTarget`) e o alvo aninhado em `AndroidHomeFab.android.tsx`.
- Chat e lista: `GlassSurface.tsx` (vidro só com alvo no contexto e One UI), `ThreadDetailScreen.tsx` (feed é o alvo), `floating-working-control.tsx`, `HomeScreen.tsx` (lista é o alvo da barra de seleção).
- Menus: `App.tsx` (navegador dentro de um alvo, `OverlayGlassTargetContext`) e `AndroidAnchoredMenu.android.tsx` (no One UI, Android 12+, sempre in-window).

## Roteiro automático

1. CI do PR verde (`ci_logs`): typecheck, lint e testes. O CI de PR **não compila Kotlin**.
2. Compilar o APK da branch sem publicar release:
   `gh workflow run fork-release-android.yml -R renanrmsantos14/RenanCode --ref <branch> -f publish=false`.
   O APK sai como artefato do run (`gh run download <id> -R renanrmsantos14/RenanCode`). Sem `-f publish=false` o run publica um release real e os apps instalados atualizam: não faça isso de branch.

## Roteiro em aparelho (Android 13+)

Preparar: instalar o APK do artefato por `adb install -r` (POCO X5 Pro pareado por QR). Settings › Aparência › estilo One UI. Um erro de compilação do shader aparece em `adb logcat | grep -i -E "T3Glass|RuntimeShader|AGSL"`.

1. Pílula em Chats com lista longa e em Settings: o que rola por trás aparece desfocado no miolo e dobrado na borda (refração), sem aro em degradê nem brilho por cima. Tema claro e escuro: rótulos legíveis, selecionado e não selecionado.
2. Botão Nova thread: redondo, tingido com a cor de destaque, ícone legível, abre a nova thread; some com o teclado.
3. Chat com thread longa: composer, controle "Trabalhando", botão de ir ao fim e popover de comandos (`/`) em vidro; digitar, enviar, parar e rolar continuam funcionando; o feed não muda de tamanho nem de posição. Abrir pelo menos duas threads **já sincronizadas**, três vezes cada: as mensagens aparecem em todas. Thread que ainda está sincronizando esconde o defeito do feed vazio (a lista monta depois do layout do alvo).
4. Lista de threads: selecionar várias e conferir a barra de seleção em vidro, com as ações funcionando.
5. Menu de filtro da lista (e um menu da barra do topo): abre em vidro ancorado ao botão, dentro da área segura; toque fora fecha; Voltar fecha (ou volta um nível do submenu); item executa; menu longo rola.
6. Rolagem rápida da lista e do chat no POCO sem engasgo, medida: `adb shell dumpsys gfxinfo <pacote> reset`, 10 rolagens, `adb shell dumpsys gfxinfo <pacote>`. Vale a linha `Janky frames` (a `legacy` não): sem vidro fica perto de 0,5%; acima de ~5% o vidro regrediu (o defeito de redesenhar o fundo por vidro dava 38%).
7. Trocar de aba: o indicador desliza; com "Remover animações" ligado, pula seco. Fonte do sistema no máximo: a pílula mostra só ícones.
8. Estilo Material: nada muda (FAB estendido, menus em popup nativo, superfícies sólidas). Android 12: blur + aro, sem refração. Android 11 ou anterior: sólido, sem crash, menus em popup nativo.

## Evidência obrigatória

- CI do PR e o run do APK; em aparelho, prints dos passos 1 a 5 (claro e escuro no 1) e um vídeo curto do passo 6.

## Limites

- iOS não muda (Liquid Glass nativo) e `apps/mobile-nitro` não usa este vidro. Sem animação em loop no vidro.
- Tablet/split view: a pílula não aparece; a barra de seleção da sidebar fica sólida (sem alvo).
- A apresentação in-window do menu não isola o foco do TalkBack como o popup nativo fazia.
- Provado no POCO X5 Pro (Android 14) em 08/12/2026. Android 12 e Android 11 ou anterior seguem sem aparelho de prova.
- `T3GlassTargetView` herda de `ExpoView`, que é um `LinearLayout`: um alvo com mais de um filho precisa manter o `onMeasure`/`onLayout` anulados, senão o Android enfileira os filhos e o segundo sai da tela.
