---
name: verificar-preset-chat
description: "Verifica o Novo chat (threads leves do Claude no projeto gerenciado Chats): botão e seção Chats na web e no mobile, perfil leve do ClaudeAdapter (1º token e contexto) e Virar agente. Use após mudar ManagedProjectFolders, leanChatQueryOptions no ClaudeAdapter, useChatProject, SidebarChatsHeader, BecomeAgentMenu ou apps/mobile/src/features/threads/chatMode.ts."
---

# Verificar preset Chat

## Roteiro

1. Servidor isolado (`test-t3-app`) com o Claude logado; Replay (dev) não serve para medir, só para o layout.
2. Web: o botão de Novo chat ao lado de Nova thread abre um rascunho no projeto Chats com Sonnet. A seção Chats fica no topo da barra, com "Mostrar mais" acima de 5 itens.
3. Mande "Capital da Austrália?" três vezes, em chats novos. 1º token ≤ ~4 s; o contexto do 1º turno (input + cache) < 5k tokens no medidor ou no log do servidor.
4. Peça "busque a previsão do tempo de SP": usa WebSearch. Peça "mostre um card com duas opções": usa ui_card. Bash, Read e Edit não existem no chat.
5. Virar agente → escolha um projeto: nasce uma thread no projeto com as mensagens do chat, perfil completo e o chat original intacto.
6. O projeto Chats não aparece em "Nova thread em…", na busca de projeto da paleta, no diálogo de workspace nem na página de PRs.
7. Mobile: "+" de Novo chat no cabeçalho, chip "Chat" no rascunho, troca de máquina mantém o chat, seção Chats na Home, Virar agente nos ajustes da thread.

## Limites

- Só o Claude tem perfil leve. O seletor trava em Claude na interface; o servidor não recusa outro provedor numa thread do Chats.
- Keep-warm não roda para threads do Chats (proposital).
- Nitro mobile: não suportado.
