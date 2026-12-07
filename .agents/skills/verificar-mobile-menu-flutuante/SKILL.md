---
name: verificar-mobile-menu-flutuante
description: "Verifica o menu de abas flutuante de vidro do Android (estilo One UI): pílula com ícone e rótulo sobre o conteúdo, blur real no Android 12+, fallback translúcido abaixo disso. Use após mudar apps/mobile/src/features/layout/workspace/{AndroidWorkspaceNavigation,WorkspaceRootScreen.android,android-workspace-navigation-colors,floating-workspace-tabs}*, AdaptiveWorkspaceLayout.tsx ou T3WorkspaceNavigationModule.kt."
---

# Verificar menu flutuante de vidro (Android)

## Cobre

- `T3WorkspaceNavigationModule.kt` (`floatingTabs`: pílula transparente; o rótulo some quando a altura não comporta).
- `AndroidWorkspaceNavigation.android.tsx` (camada de vidro: `BlurView` + tint; aro em degradê, brilho e indicador deslizante desenhados em Compose no `T3WorkspaceNavigationModule.kt`), `GlassBlurTarget` (alvo do desfoque, só com One UI e API 31+) em `WorkspaceRootScreen.android.tsx` (abas) e `AdaptiveWorkspaceLayout.tsx` (Settings compacta; sem alvo, a pílula fica sólida), `android-workspace-navigation-colors.ts` (`androidFloatingGlassColors`).

## Roteiro automático

1. CI do PR verde (`ci_logs`): typecheck, lint e build Android do módulo nativo.

## Roteiro em aparelho (Android; ainda não executado, promover quando rodar)

Preparar: `test-t3-mobile` (`vp run mobile:install android`, depois Metro). Settings › Aparência › estilo One UI.

1. Settings (lista passa por trás da pílula) e Chats com lista longa: a pílula mostra ícone + rótulo das 4 abas e o texto por trás aparece desfocado, nunca nítido (Android 12+). Atalho sem aparelho físico na mão: `adb` sem fio, `dumpsys activity -p <pacote> top` mostra `expo.modules.blur.ExpoBlurView` dentro da pílula quando o alvo chegou.
2. Tema claro e escuro: vidro no estilo das notificações do RenanDock (no escuro, véu quase transparente e borda clara; no claro, véu leitoso), conteúdo atrás ainda perceptível; rótulos legíveis, selecionado e não selecionado.
   - Aro e brilho: aro mais claro no topo que embaixo e um brilho suave no alto da pílula, nos dois temas.
   - Animação: ao trocar de aba o indicador desliza (mola curta, sem repique exagerado), ícone e rótulo trocam de cor em fade e a aba encolhe levemente ao toque. Com "Remover animações" ligado, o indicador pula seco.
   - Largura: em Chats com conexão a pílula deixa o espaço do Nova thread; em Pulls, Usage, Settings (ou sem conexão) ela vai até a margem direita, sem vão.
3. Fonte do sistema no máximo: a pílula mostra só ícones, sem rótulo cortado.
4. Teclado aberto: a pílula some. O botão Nova thread segue separado e funcionando.
5. Tablet/split view: pílula nos painéis com fundo translúcido sólido (sem blur); trocar entre split e tela cheia não recarrega a lista.
6. Estilo Material: sem mudança. Android < 12: fundo translúcido sem blur, sem crash.

## Evidência obrigatória

- CI do PR; em aparelho, prints dos passos 1 (claro e escuro), 2 (largura em Chats e Pulls) e 3.

## Limites

- iOS não muda (tab bar nativa). Sem animação em loop no vidro.
- Em 07/12/2026 (POCO X5 Pro, Android 14, release 2.5.197): nas Settings o texto atrás da pílula aparecia nítido, porque esse caminho não tinha alvo de desfoque.
