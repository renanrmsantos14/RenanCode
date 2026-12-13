---
name: verificar-barra-lateral
description: "Verifica a barra estreita da esquerda do app web: contador de threads esperando você, botão de atualização e ícone Máquinas. Use após mudar apps/web/src/components/sidebar/ (AppRail, MachinesRailItem, RailDot, threadsAwaitingUser, SidebarUpdatePill, SidebarUpdateCapsule, SidebarHostPressureWarning ou SidebarChrome)."
---

# Verificar barra lateral

## Roteiro

1. Escreva um Scenario temporário (não commitar) em `scripts/scenarios/` com duas threads em aprovação (modelo `approval`), um provedor com versão antiga e um segundo servidor pareado em Settings › Environments.
2. Na barra: Threads com o contador igual ao número de threads esperando você (9+ acima de nove), seta de atualização acima de Máquinas.
3. Passe o mouse na seta: o texto diz o que será atualizado. O rodapé da lista não repete o botão.
4. Clique em Máquinas: cada máquina com estado; o link abre Settings › Environments.
5. Pare o segundo servidor: a linha vira "Reconnecting" e a bolinha continua âmbar.

## Limites

- Ao abrir Settings o modal esconde a barra da árvore de acessibilidade: não procure botões dela ali.
- A lista do celular não tem barra; o rodapé dela mantém a atualização.
