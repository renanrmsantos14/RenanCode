---
name: verificar-mobile-pastas-projeto
description: "Verifica no app mobile as linhas dentro das pastas de projeto (Boring sidebar): seguem o layout de Thread rows (máquina, PR, branch, provedor) e a opção Linhas compactas nas pastas. Use após mudar folderSidebarRowLayout, useFolderThreadRowLayout, a variante folder de ThreadListRow (mobile ou nitro) ou boringSidebarCompactRows."
---

# Verificar as linhas das pastas no mobile

## Cobre

- `folderSidebarRowLayout` em `packages/client-runtime/src/threadRowLayout.ts`: o layout de Thread rows sem ícone e nome do projeto, que já estão no cabeçalho da pasta.
- `apps/mobile`: `useFolderThreadRowLayout` (`thread-row-layout.ts`), `ThreadListRow` (`thread-list-items.tsx`), lista da Home e barra lateral do tablet.
- `apps/mobile-nitro`: `folderRowLayout` no `HomeScreen.tsx` e `folderCard` no `ThreadListRow.tsx`.
- Preferência `boringSidebarCompactRows` (padrão desligado), em Settings → Labs, visível só com a Boring sidebar ligada.

## Roteiro automático

1. CI do PR verde: typecheck, `i18n:check` e o teste de preferências do Nitro (ida e volta de `boringSidebarCompactRows`).

## Roteiro em aparelho (ainda não executado; promover quando rodar)

Preparar: 2+ ambientes salvos e uma thread com PR linkado.

1. Settings → Labs → ligar Boring sidebar: aparece "Linhas compactas nas pastas", desligada.
2. Home: a linha na pasta mostra título, status, máquina, PR e provedor, alinhada ao nome do projeto, sem ícone de projeto.
3. Tocar no número do PR abre o PR, não a thread.
4. Settings → Thread rows: esconder Pull request e mostrar Branch; as linhas das pastas mudam junto.
5. Ligar "Linhas compactas nas pastas": volta a uma linha com título e status.
6. Selecionar várias threads: caixa de seleção alinhada ao título, sem sobrepor texto.
7. Linhas simples ligadas (só `apps/mobile`): título, ícone da máquina e hora em uma linha.
8. Tablet: mesmos passos na barra lateral, inclusive a linha selecionada.
