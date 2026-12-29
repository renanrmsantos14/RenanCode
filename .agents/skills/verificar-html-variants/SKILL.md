---
name: verificar-html-variants
description: "Verifica a ferramenta MCP html_variants, o bloco Comparar e decidir (escolher, recolher) e a tela cheia de render HTML com o chat ao lado (web, mobile, convidado). Use após mudar packages/shared/src/htmlRender.ts, apps/server/src/htmlRender/**, apps/server/src/mcp/toolkits/html/**, apps/web/src/components/chat/HtmlVariantsTimelineRow.tsx, chat/HtmlRenderFrame.tsx, chat/HtmlRenderDialog.tsx, files/AttachmentFilePreview.tsx (zoom do render), files/BrowserDocumentFrame.tsx, review/useHtmlFullscreenChat.ts, review/MockupViewer.tsx, review/useMockupViewer.ts, review/HtmlVariantStage.tsx, guest/GuestHtmlRender.tsx, chat/ReadOnlyThreadTimeline.tsx, a linha html-variants da timeline apps/mobile/src/lib/htmlVariantChoice.ts, apps/mobile/src/features/threads/HtmlRenderWebView.tsx ou apps/mobile-nitro/src/features/thread/HtmlRender.tsx."
---

# Verificar html_variants

## Cobre

- Servidor: `HtmlRender.publishVariants`, `mcp/toolkits/html/{tools,handlers}.ts`, rota do convidado com `?variant=`.
- Shared: `findHtmlVariantChoice` / `htmlVariantChoiceTag` (escolha reconhecida no histórico, em qualquer idioma e na forma antiga `Continue with variant`).
- Web: `HtmlVariantsTimelineRow.tsx` (rádios, "Choose X", linha recolhida, "Show all"), `MessagesTimeline.logic.ts` (`choice`), `chat/review/useHtmlFullscreenChat.ts` + `ChatView.tsx` (tela cheia com chat), `FullscreenChatToggleControl` na `WorkspaceTitlebarControls`.
- Visualizador ao vivo: `chat/review/{MockupViewer,useMockupViewer,HtmlVariantStage}` (web/desktop), ligado em `ChatView.tsx` e, para o convidado, em `ReadOnlyThreadTimeline.tsx` (`renderHtmlVariantStage`) com `GuestHtmlRender fill`.
- Bloco `html_render`: `HtmlRenderFrame.tsx` (moldura, legenda com ícone, título, "New tab" e "Full screen"; esqueleto estático; erro com "Try again"); `caption={false}` dentro das células de variações. Tela cheia em diálogo: `HtmlRenderDialog.tsx` (barra no topo com título, zoom −/%/+, "New tab", fechar). Tela cheia no painel: `AttachmentFilePreview.tsx` + `BrowserDocumentFrame` (`zoom`).
- Limite: de 2 a 26 opções (`HTML_VARIANTS_MAX`, letras A–Z).
- Mobile: legenda do bloco (`ThreadHtmlRender`, "Nova aba" abre o navegador, "Tela cheia" abre `ThreadAttachment`) e o mesmo em `apps/mobile-nitro/src/features/thread/HtmlRender.tsx`; `lib/htmlVariantChoice.ts`, `threadActivity.ts`, `ThreadHtmlVariants` em `HtmlRenderWebView.tsx` (seletor de letras `HtmlVariantSelector.tsx`, título, "Escolher X"), galeria em tela cheia `HtmlVariantsGallery.tsx`, `findHtmlVariantAnswer` em `client-runtime/state/pendingUserInput` (qual pergunta recebe a escolha), botão Chat em `features/files/AttachmentFileScreen.tsx`.

## Roteiro

1. Testes: `node_modules/.bin/vp test run packages/shared/src/htmlRender.test.ts apps/server/src/htmlRender apps/server/src/guest` e, dentro de `apps/web`, `vp test run src/components/chat/HtmlVariantsTimelineRow.browser.test.tsx src/components/chat/HtmlRenderFrame.browser.test.tsx src/components/chat/review/MockupViewer.browser.test.tsx src/components/guest/GuestPage.browser.test.tsx src/session-logic.test.ts`; dentro de `apps/mobile`, `vp test run src/lib/htmlVariantChoice.test.ts src/lib/threadActivity.test.ts`.
2. App real: `vp run dev --no-seed` em segundo plano; copie `~/.t3/userdata/settings.json` para `.t3/userdata/` (senão só aparece Codex). Abra a URL de pareamento do log.
3. Thread com Claude Haiku 5.5 (ou Replay): "Use the html_variants tool to show me 3 options for a login screen mockup. Make one a fixed 440px-wide mobile mockup. Then stop and wait for my choice." (ou `node apps/server/src/bin.ts thread start --base-dir .t3 --provider claudeAgent --model claude-haiku-5-5 <projeto> "<msg>"`).
4. Bloco: 3 células lado a lado (coluna ≥ 600 px), mockup de 440 px reduzido sem corte, "Choose" desativado até marcar um rádio. "Choose B" envia na hora a mensagem `I chose B (<rótulo>):` (pt-BR: `Escolhi B …`); com pergunta pendente do agente, responde a pergunta (sem opção correspondente, preenche o composer como resposta, sem enviar); clique duplo envia uma vez só. Sem permissão de operar (convidado), o botão não aparece.
5. Enviar → o bloco vira uma linha: miniatura, "You chose B · rótulo", nota, "Show all"; "Show all" reabre e mostra "Collapse". Recarregar mantém recolhido.
6. Tela cheia (botão no canto da célula ou de um `html_render`): painel maximizado com coluna de chat (~26 rem) e composer utilizável. No topo à direita, "Hide chat"/"Show chat": esconder zera a coluna e grava `t3code:html-fullscreen-chat-hidden=true` no localStorage; mostrar volta. Esc ou "Restore panel size" sai.
   6b. Bloco `html_render`: moldura com borda; legenda embaixo com título, "New tab" (abre a página no navegador do sistema, URL assinada renovada) e "Full screen", desativados enquanto carrega. Carregando: esqueleto parado (sem animação). Erro (desligar o servidor ou expirar a URL): "Unable to load <título>" + "Try again". Tela cheia: barra no topo com título, −/100%/+ (o % volta a 100), "New tab" e fechar; o mesmo zoom aparece nas ações do painel maximizado.
7. Largura < 768 px (`preview_resize` pixel-7): render ocupa a tela, chat numa folha inferior com alça "Chat"; tocar abre a folha com o composer.
8. Mobile (precisa de Device hub ligado, test-t3-mobile), com 3 variações e duas perguntas abertas, a 1ª sobre elas:
   - Bloco: seletor A/B/C na largura toda, rótulo embaixo e "Escolher A"; arrastar ou tocar na letra troca seletor, rótulo e botão juntos. Com mais letras do que cabem (48 px cada), o seletor rola até a atual.
   - Tocar no mockup abre a galeria naquela opção; arrastar ou tocar na letra troca seletor e título; rolagem vertical até o fim da página. "Interagir" passa os toques ao mockup e trava o arrasto; "Arrastar" volta. Voltar do Android fecha. Girar o aparelho mantém a opção.
   - Recolha as perguntas e escolha: o cartão sobe na próxima pergunta sem resposta; sem nenhuma, a resposta é enviada. Escolher de novo muda a 1ª resposta, não a 2ª. Sem opção correspondente, a escolha vira texto na pergunta e o cartão sobe nela.
   - Sem pergunta aberta, a escolha é enviada na hora e o bloco recolhe. Tela cheia de um `html_render` → botão "Chat" no cabeçalho abre o feed com composer, Voltar retorna ao render.
9. Visualizador (web/desktop): seletor Uma · Comparar · Todas no topo. Comparar (só ≥ 768 px e 2+ opções): dois iframes lado a lado, cada lado com suas letras (a do outro lado desativada) e "Choose X"; ←/→ trocam o lado direito. Todas: grade de miniaturas ao vivo (`inert`, n iframes); clicar abre Uma naquela opção. Com 6 opções, a faixa de letras do bloco rola. Clicar numa célula só marca o rádio; o botão "Open X" do cabeçalho da célula (ou a tela cheia do quadro) abre o visualizador na opção. Topo: seletor Uma · Comparar · Todas, título, "Choose X", esconder chat, "Close"; as letras A…F ficam nas miniaturas do rodapé (modo Uma) e em cada lado (Comparar). No modo Uma, só um iframe no DOM (`document.querySelectorAll('iframe')` dentro do visualizador). ←/→ e o seletor trocam; com foco no composer ou dentro do mockup as setas não trocam. "Choose B" envia a escolha na hora e fecha o visualizador; o bloco recolhe quando a mensagem chega. Rodapé com miniaturas (letra + rótulo, sem iframe). Esc fecha; trocar de thread fecha; o painel direito volta como estava. Em < 768 px o chat vira folha inferior.
10. Convidado: compartilhar a thread; variações visíveis, sem "Choose"; o mesmo visualizador abre pelo botão "Open X" e pelas setas, sem "Choose X".

## Dicas

- `preview_snapshot` é enorme; prefira `preview_evaluate` com `innerText` e `getBoundingClientRect`.
- Cliques via `preview_act` expiram com a aba oculta; use `element.click()` no `preview_evaluate`.
- Lado a lado exige `variantes × 200 px` de largura (`MIN_CELL_WIDTH`); abaixo disso vira faixa com rolagem e botões A/B/C.
- Os controles do topo com o painel maximizado vêm de `WorkspaceTitlebarControls`, não do `layoutControls` do painel.

## Limites

- Comparar e Todas montam 2 e n iframes: medir CPU com 10+ opções.
- Mobile não tem Comparar, Todas nem zoom. No Android o WebView fica com todo arrasto horizontal, por isso a galeria só repassa toques ao mockup em "Interagir".
- Antigravity/ACP (recuperação só reconstrói `html_render`) não coberto.
