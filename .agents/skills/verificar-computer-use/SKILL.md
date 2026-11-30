---
name: verificar-computer-use
description: Verifica o Computer Use dos agentes (ferramentas MCP computer_* que veem e controlam a tela do host), a setting "Computer use" em Configurações › Devices e a faixa "Agente controlando a tela" no chat. Use após mudar apps/server/src/computer/**, apps/server/src/mcp/toolkits/computer/**, packages/contracts/src/computer.ts, ComputerControlBanner ou os casos evals/mcp-tool-use/cases/computer-use.ndjson.
---

# Verificar Computer Use

Nunca clique nem digite no desktop real (`DISPLAY=:0`). Todo teste de entrada usa um Xvfb próprio.

1. Testes (Node 26, de `apps/server`, com `../../node_modules/.bin/vp test run`):
   `src/computer src/provider/AgentContextBudget.test.ts`
   - `ComputerBackend.test.ts`: redução do print (lado maior ≤ 1568), conversão print ↔ tela, parser de combos (`ctrl+s`, `ctrl++`, `cmd+c`, recusas), nomes do xdotool, detecção X11/Wayland/sem tela.
   - `WindowsComputerBackend.test.ts`: teclas Windows (caracteres pelo layout ativo, VKs nomeadas e estendidas, modificador sozinho), um só PowerShell por caminho absoluto reaproveitado entre pedidos, com entradas só como JSON em base64 (texto com `$(...)` não vira PowerShell); processo novo depois de timeout, queda, interrupção (resposta atrasada não vai para o pedido seguinte) e 2 min ocioso; leitura de pares e do JPEG em base64; erro de área de trabalho bloqueada.
   - `WindowsComputerBackend.integration.test.ts`: só roda no Windows (sonda o `powershell.exe` do System32); mede, captura e lê o cursor na tela real, sem clicar nem digitar. No Linux, provar no notebook Windows com `delegate_task` (`target.environmentId` do Betinhos-Renan) rodando `vp test run src/computer/WindowsComputerBackend.integration.test.ts` num checkout da branch, ou mandando ao script do backend linhas base64 de `{"op":"geometry"}`, `cursor`, `screenshot` e `key` só com Shift (VK 16) pelo stdin de um único processo; medir o tempo por pedido (esperado: dezenas de ms, print ~70 ms, 1º pedido ~0,5 s).
   - Vários monitores (Windows): `geometry` devolve a tela virtual inteira (`GetSystemMetrics(78/79)`), não só o primário. Com um monitor acima ou à esquerda, o print tem de mostrar os dois, e o `cursor` nunca fica negativo (a origem `76/77` é descontada). Conferir no notebook comparando `geometry` com a soma dos monitores em `[System.Windows.Forms.Screen]::AllScreens`.
   - `LinuxComputerBackend.integration.test.ts`: sobe Xvfb com `-displayfd` (display livre) e `xev`; confere JPEG 1568×980 de uma tela 1600×1000, clique, digitação, `ctrl+s`, rolagem e o erro de ferramenta ausente. Pula sozinho sem `Xvfb xdotool import xev` (`sudo apt install xvfb xdotool imagemagick x11-utils`).
   - Sem display: erro "no graphical display", sem travar.
2. Web (de `apps/web`): `vp test run src/components/chat/ComputerControlBanner.test.ts`.
3. Orçamento: mudou descrição ou schema → `AgentContextBudget.test.ts` falha; atualize `agentContextBudget.json` e marque o PR com `agent-context-increase`.
4. Eval: `cd evals && node mcp-tool-use/run.ts --cases mcp-tool-use/cases/computer-use.ndjson --dry-run` monta os 2 casos; a rodada paga exige chave.
5. App real (exige ~4 GB livres, skill `test-t3-app`): Configurações › Devices › "Computer use" ligado; nova sessão Claude (Replay não chama ferramentas reais) com o servidor dev rodando com `DISPLAY` de um Xvfb; peça um print e um clique. Esperado: linhas "Took a screenshot of the screen"/"Clicked on the screen" com ícone de computador e a faixa âmbar "Agent is controlling the screen" com Stop, que some 30 s depois da última chamada. Setting desligada: a ferramenta recusa pela capability `computer`.

Bordas: Wayland só captura (entrada recusada com mensagem); macOS responde "not available on … hosts yet"; o mobile mostra as linhas com ícone, sem faixa.
