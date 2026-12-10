---
name: verificar-print-pagina
description: "Verifica o cartão do print de página local no chat web: o print salvo pelo preview_snapshot vira cartão com o host e o clique abre a página viva no navegador do painel. Use após mudar pageScreenshotNameSuffix/pageScreenshotUrl (packages/shared/src/preview.ts), linkPageScreenshots (wordsHast.ts), saveScreenshot (McpHttpServer.ts) ou PageScreenshotCaption (ChatMarkdownMedia.tsx)."
---

# Verificar cartão do print de página

O nome do PNG leva a página local (origem e caminho, sem query) em base64url: `browser-screenshot-….page-<b64>.png`. A web lê o nome e envolve a imagem num link. Pelo nome funciona com qualquer agente: instruir o modelo a escrever o link não funcionou com Haiku.

## Roteiro

1. `vp test run packages/shared/src/preview.test.ts`.
2. `vp run dev` em segundo plano e uma página estática qualquer em `127.0.0.1:<porta>`; pareie o navegador de preview.
3. Numa thread Haiku: "Abra http://127.0.0.1:<porta> no preview e me mostre um print". Se ele não embutir a imagem, peça com `![x](caminho absoluto)`.
4. Esperado: `.chat-markdown a img`, rodapé com host e "Open in integrated browser"; a largura não muda quando a imagem carrega.
5. Clique: o painel direito abre com a página viva, sem trocar a thread.
6. Print de site público: imagem comum, clique dá zoom.

## Limites

- Sem navegador integrado, convidado e mobile: imagem comum.
- A captura manual do desktop (`Manager.ts`) não leva a página no nome.
