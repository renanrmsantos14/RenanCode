---
name: verificar-preset-chat
description: "Verifica a aba Chat (threads leves do Claude no projeto gerenciado Chats) separada da aba Code: seletor Chat · Code na barra, tela de conversa sem projeto, perfil leve do ClaudeAdapter (1º token e contexto), Virar agente, paleta/atalhos e mobile. Use após mudar ManagedProjectFolders, leanChatQueryOptions no ClaudeAdapter, useChatProject, SidebarThreadHeader, sidebarTabBus, BecomeAgentMenu, DraftHeroHeadline ou apps/mobile/src/features/threads/chatMode.ts e apps/mobile/src/features/home/HomeTabSwitch.tsx."
---

# Verificar aba Chat

## Roteiro

1. Servidor isolado (`test-t3-app`) com `--home-dir=<pasta fora do repo> --no-seed` (home dentro do checkout esconde o projeto Chats) e o Claude logado; Replay (dev) serve só para o layout.
2. Web, barra: a linha de cima tem o seletor Chat · Code, a busca e os ícones (sem "Threads" nem setas). Na aba Chat a lista mostra só as conversas, sem projetos nem "Mostrar mais"; sem conversas, "No chats yet" + "New chat". A aba Code não lista chats. A busca filtra só a aba ativa.
3. Novo chat: hero "What's on your mind?", placeholder "Ask anything", composer sem `@ files`, `/ commands` e sem o selo de permissões; esforço Low.
4. Mande "Capital da Austrália?" três vezes, em chats novos. 1º token ≤ ~4 s; contexto do 1º turno (input + cache) < 5k tokens no medidor ou no log do servidor.
5. Troque de aba e volte: cada aba reabre a última conversa/thread aberta nela.
6. Virar agente: o menu tem o cabeçalho "Continue as an agent"; escolha um projeto: a thread nasce na aba Code com as mensagens do chat, sem título repetido no divisor e sem "on <máquina>" quando é a mesma máquina; o chat original segue no Chat.
7. Paleta: "Go to Chat" / "Go to Code" trocam a aba; nenhum "New thread in Chats". Atalhos `sidebar.tabChat` / `sidebar.tabCode` (sem padrão; configure em Settings › Keybindings) fazem o mesmo.
8. Sem Claude disponível: o segmento Chat fica desabilitado com tooltip do motivo (web); no mobile, o estado vazio mostra "Chats need Claude".
9. Mobile (Android/iOS e barra lateral do tablet): seletor Chat · Code no topo da Home, lista filtrada por aba, "+" abre chat ou thread conforme a aba, composer do chat sem menu de comandos, Virar agente nos ajustes da thread.

## Limites

- Só o Claude tem perfil leve. O seletor trava em Claude na interface; o servidor não recusa outro provedor numa thread do Chats.
- Keep-warm não roda para threads do Chats (proposital).
- Nitro mobile: não suportado.
- Mobile: tarefas pendentes não são filtradas por aba; a aba Chat da barra do tablet ainda agrupa por prateleiras.
