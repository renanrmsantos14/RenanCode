---
name: verificar-web-animacoes
description: "Verifica as transições e animações da UI web: command palette, dialog/sheet, botão de enviar do composer, spinners e tokens de easing. Use após mudar apps/web/src/index.css, apps/web/src/components/ui/{command,dialog-styles,sheet,spinner}.tsx ou classes transition-*/animate-* em apps/web/src/components/**."
---

# Verificar animações da UI web

## Cobre

- Código: `apps/web/src/index.css` (tokens `--ease-*`, `@keyframes`, utilitários `visible-animate-spin`), `apps/web/src/components/ui/command.tsx`, `ui/dialog-styles.ts`, `ui/sheet.tsx`, `ui/spinner.tsx`, `apps/web/src/lib/visibleAnimation.ts`, e classes `transition-*`/`animate-*` nos componentes de chat, sidebar e preview.
- Telas: command palette (Ctrl+K), composer de thread, dialogs e sheets.

## Preparar ambiente

- Da raiz do repo, com `node_modules/.bin` no PATH: `vp run dev --no-seed > .t3/dev.log 2>&1` em segundo plano. Primeira subida leva ~40 s (build do Vite). Não use `| head`: o pipe fechado mata o servidor.
- Portas e pareamento: ler no `.t3/dev.log` a linha `[dev-runner] ... webPort=NNNN` e a linha `pairingUrl: http://localhost:NNNN/pair#token=...`. Abrir essa URL uma vez no navegador interno (`preview_start`). O token é um credencial local de dev: não cole em commit, skill ou resposta.
- Dados: o `.t3` da worktree já traz pelo menos um projeto e uma thread (a tela abre em "New thread"). Se não houver, criar um projeto pela palette.
- Test-t3-app (`.agents/skills/test-t3-app/SKILL.md`) é a referência geral de navegador.

## Roteiro

1. Esperar a splash (ícone T3) sumir e a thread aparecer com o composer "Ask anything…".
2. Pressionar `Ctrl+K`. Com a palette aberta, avaliar via `javascript_tool`:
   `getComputedStyle(document.querySelector('[data-slot=command-dialog-popup]')).transitionProperty` → `none`; idem para `[data-slot=command-dialog-backdrop]` → `none`. Fechar com `Escape`.
3. Botão de enviar: `getComputedStyle(document.querySelector('form button[type=submit]'))` → `transitionProperty` = `scale, background-color, box-shadow, filter`, `transitionTimingFunction` = `cubic-bezier(0.23, 1, 0.32, 1)`, `transitionDuration` = `0.15s`.
4. Dialog: na palette digitar `link pull` e Enter (abre "Link pull request", um `[data-slot=dialog-popup]`; "Settings" é rota, não dialog) e conferir `transitionProperty` = `scale, translate, opacity`, `transitionDuration` = `0.34s, 0.34s, 0.18s` e `transitionTimingFunction` = mola `linear(...)` em scale/translate e `ease-out` em opacity (com `data-ending-style`: `0.2s` nas três, quint em scale/translate); o backdrop `[data-slot=dialog-backdrop]` deve ter `transitionProperty` = `opacity`.
5. Entrada de mensagem: enviar uma mensagem na thread (provider `Replay (dev)`) e, logo após o envio, avaliar `getComputedStyle(document.querySelector('[data-timeline-row-id][data-enter]')).animationName` → `message-enter`, `animationDuration` = `0.34s`, `animationTimingFunction` = o `linear(...)` de `--ease-spring`; o keyframe `message-enter` começa em `translateY(16px) scale(0.9)` e a opacidade chega a 1 em 35%. Depois da animação (`animationend`) o atributo `data-enter` pode continuar no DOM, mas rolar a lista para longe e voltar (remount) ou trocar de thread e voltar não pode criar nenhuma linha com `data-enter` (`document.querySelectorAll('[data-enter]').length` → `0` após a volta).
6. Menus: abrir um menu (ex.: o menu de contexto de um projeto na sidebar) e, no mesmo frame da abertura, avaliar `getComputedStyle(document.querySelector('[data-slot=menu-popup][data-open]'))` → `animationName` = `popup-scale-in, popup-fade-in`, `animationDuration` = `0.34s, 0.18s`, `animationTimingFunction` = mola `linear(...)`, `ease-out`; os 5 primeiros filhos de `> div` têm `animationName` = `popup-item-in` com `animationDelay` 0, 45ms ... 180ms. O select (`[data-slot=select-popup]`) só faz `popup-fade-in`, sem escala nem cascata: a escala desalinha o item selecionado do gatilho. Na saída (`data-ending-style`): `scale` 0.96, `opacity` 0, `transitionDuration` = `0.2s`. A palette segue instantânea (passo 2).
7. Brilho do "Working": com uma resposta em andamento, `getComputedStyle(document.querySelector('.working-shine'))` → `animationName` = `working-shine`, `animationDuration` = `2.25s`, `animationTimingFunction` = `steps(5, end)`, `animationPlayState` = `running` com a linha na viewport. Com a aba oculta (ou a linha rolada para fora), `style.getPropertyValue('--visible-animation-state')` = `paused` no mesmo elemento.
8. Chevron e expansão: num grupo de trabalho, abrir uma entrada de tool call/raciocínio e avaliar o ícone dentro de `[aria-expanded=true]` (`svg.lucide-chevron-right`): `rotate` = `90deg`, `transitionDuration` = `0.18s`, `transitionTimingFunction` = o `linear(...)` da mola; o corpo (`.disclosure-enter`) tem `animationName` = `disclosure-enter`, `animationDuration` = `0.18s`. Folds de turno/tentativa usam o mesmo chevron único (sem trocar de ícone). A altura não é animada: o corpo só entra com fade.
9. Troca de thread: ao trocar de thread, `document.querySelector('.thread-switch-veil')` existe recém-montado com `animationName` = `thread-veil-out`, `animationDuration` = `0.18s`, `pointerEvents` = `none`; `document.querySelectorAll('[data-enter]').length` = `0` e o composer segue digitável.
10. Screenshot do estado final (palette aberta e thread) para a pasta de evidência.
11. Indicador de abas: em Settings > Diagnostics (ou o seletor Resumo/Código de um PR), `getComputedStyle(document.querySelector('[data-slot=toggle-group][data-variant=segmented]'), '::before')` → `transitionProperty` = `top, left, width, height`, `transitionDuration` = `0.34s`, `transitionTimingFunction` = a mola `linear(...)`, `opacity` = `1`; o item `[data-pressed]` tem `anchorName` = `--seg-active` e fundo transparente. Clicar noutro item e, 100 ms depois, o `::before` ainda está entre os dois (deslizando); em ~400 ms está sobre o novo item. Sem suporte a `anchor-scope` o destaque troca seco no próprio item (sem `::before`); grupos com `multiple` ou vertical não têm indicador.
12. Splash: recarregar com `Network` lento e, ao montar o app, `#boot-shell` ganha a classe `boot-shell-leaving` (`opacity` 0, `pointerEvents` none, `transitionDuration` = `0.2s`) com o app já clicável por baixo; o nó some do DOM no fim (≤ 400 ms). Com `prefers-reduced-motion: reduce` o nó some na hora, sem a classe.
13. Pausa de loops: com skeleton (`.motion-safe\:animate-skeleton`) ou pulse de status (`.motion-safe\:animate-status-pulse`) na tela, `getComputedStyle(el).animationPlayState` = `running`; com a aba oculta `document.documentElement.hasAttribute('data-document-hidden')` = `true` e o `animationPlayState` = `paused` (volta a `running` ao reexibir).
14. Bloco em streaming: com uma resposta chegando, `getComputedStyle(document.querySelector('.chat-markdown[data-streaming] > *')).transitionProperty` = `opacity, translate` (600 ms e `--duration-base`); o bloco novo sobe 6 px uma vez e a rolagem presa ao fim não treme. Voltar à thread não repete.
15. Entrada de tela: abrir Pull requests, Runs e Issues pela sidebar e trocar de seção em Settings: o elemento `.route-enter` recém-montado tem `animationName` = `route-enter`, `animationDuration` = `0.34s`; depois do fim, `getAnimations()` vazio e `transform`/`translate` = `none`.
16. Copiar: clicar em copiar numa mensagem, num bloco de código e no caminho de um diff: `svg.lucide-check` tem `animationName` = `icon-pop` (0.34s, mola) e o ícone de copiar volta sem animação.

## Casos de borda (ainda não executados; promover ao roteiro quando rodarem)

- Spinner com gate: em qualquer `<Spinner>` visível, `style.getPropertyValue('--visible-animation-state')` = `running` dentro da viewport e `paused` fora dela.
- `prefers-reduced-motion: reduce` (emular no navegador): spinners e pulses param (`motion-safe:` some), dialogs seguem abrindo sem erro; `message-enter`, `popup-scale-in` e `working-shine` não aparecem como `animationName` (→ `none`).
- Aba oculta: `document.visibilityState` ≠ `visible` → `--visible-animation-state` = `paused` nos spinners.
- Palette aberta e fechada em sequência rápida (3× Ctrl+K/Esc) sem elemento órfão no DOM (`querySelectorAll('[data-slot=command-dialog-popup]').length` ≤ 1).
- Linha "Working for …" com o agente trabalhando: três pontos em `.working-dots` com `animationName` = `working-dot-hop` e `animationTimingFunction` em `steps(3)`; fora da viewport ou com a aba oculta, `animationPlayState` = `paused`. Rótulos que já terminam em reticências ("Working...", "Setting up worktree…", "Compacting…") ficam sem os pontos.
- Grupo de passos recolhido: o cabeçalho mostra a seta à direita do resumo; ao abrir, a seta gira 90° e a lista entra com `disclosure-enter`; grupo com falha mostra o selo vermelho com X.
- Troca de texto: quando o título da thread muda (renomear), o `h2` do cabeçalho remonta com `animationName` = `swap-text-in`, uma vez só, com o título novo; cancelar o renomear com Esc não anima. O mesmo vale para o rótulo da linha viva ao trocar de ferramenta.
- Painel direito vazio ("Open a surface"): ao abrir, o título entra com `write-in` e as linhas sobem em cascata (`stagger-rise`, atraso de 40 ms por linha); ao fechar, nada reanima e o foco que estava numa linha volta para onde veio.

## Evidência obrigatória

- Screenshot da thread com a palette aberta; JSON dos computed styles dos passos 2–9; console sem erros (`read_console_messages onlyErrors`).

## Limites

- Fluidez em 120 Hz e custo de GPU só se medem com o Performance panel do DevTools num Chrome real; aqui a prova é de computed style, não de frames.
- Dialog aninhado (`--nested-dialogs`) e sheets mobile não têm atalho fácil nesta fixture; testar manualmente quando o diff os tocar.
