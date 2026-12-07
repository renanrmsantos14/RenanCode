---
name: verificar-mobile-menu-flutuante
description: "Verifica o menu de abas flutuante de vidro do Android (estilo One UI): pílula com ícone e rótulo sobre o conteúdo, blur real no Android 12+, fallback translúcido abaixo disso. Use após mudar apps/mobile/src/features/layout/workspace/{AndroidWorkspaceNavigation,WorkspaceRootScreen.android,android-workspace-navigation-colors,floating-workspace-tabs}* ou T3WorkspaceNavigationModule.kt."
---

# Verificar menu flutuante de vidro (Android)

## Cobre

- `T3WorkspaceNavigationModule.kt` (`floatingTabs`: pílula transparente; o rótulo some quando a altura não comporta).
- `AndroidWorkspaceNavigation.android.tsx` (camada de vidro: `BlurView` + tint + borda), `WorkspaceRootScreen.android.tsx` (`GlassBlurTarget` só com One UI e API 31+), `android-workspace-navigation-colors.ts` (`androidFloatingGlassColors`).

## Roteiro automático

1. CI do PR verde (`ci_logs`): typecheck, lint e build Android do módulo nativo.

## Roteiro em aparelho (Android; ainda não executado, promover quando rodar)

Preparar: `test-t3-mobile` (`vp run mobile:install android`, depois Metro). Settings › Aparência › estilo One UI.

1. Chats com lista longa: a pílula mostra ícone + rótulo das 4 abas, flutua sobre a lista e o conteúdo rolando aparece desfocado por trás (Android 12+).
2. Tema claro e escuro: rótulos legíveis, selecionado e não selecionado; borda fina visível.
3. Fonte do sistema no máximo: a pílula mostra só ícones, sem rótulo cortado.
4. Teclado aberto: a pílula some. O botão Nova thread segue separado e funcionando.
5. Tablet/split view: pílula nos painéis com fundo translúcido sólido (sem blur); trocar entre split e tela cheia não recarrega a lista.
6. Estilo Material: sem mudança. Android < 12: fundo translúcido sem blur, sem crash.

## Evidência obrigatória

- CI do PR; em aparelho, prints dos passos 1 (claro e escuro) e 3.

## Limites

- iOS não muda (tab bar nativa). Sem animação em loop no vidro.
- Em 07/12/2026 o roteiro em aparelho não rodou: nenhum aparelho no `adb devices`.
