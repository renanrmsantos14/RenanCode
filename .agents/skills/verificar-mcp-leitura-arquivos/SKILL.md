---
name: verificar-mcp-leitura-arquivos
description: Verifica a ferramenta MCP t3_file_read (cliente externo lê imagem, texto ou metadados de um arquivo do host) e as recusas de caminho. Use após mudar apps/server/src/mcp/toolkits/attachment/fileRead.ts, o layerFileRead em attachment/handlers.ts, FileReadTool em attachment/tools.ts ou o registerImageTool/registerFileRead em McpHttpServer.ts.
---

# Verificar leitura de arquivos pelo MCP (t3_file_read)

A ferramenta é registrada à parte (`layerFileReadToolkit`) porque imagem precisa sair como bloco `image` do MCP, não como JSON. Exige acesso Supervised ou Full (`McpToolAccess.writes`).

1. Testes rápidos (Node 26, de `apps/server`, com `./node_modules/.bin/vp`):
   `vp test run src/mcp/toolkits/attachment/fileRead.test.ts src/mcp/McpHttpServer.test.ts src/provider/AgentContextBudget.test.ts`
   - `fileRead.test.ts`: raízes (attachments, worktrees, projeto, `<claude-uid>/<projeto>/<sessão>/scratchpad/`), `..`, symlinks para fora e para dentro, segredos (`.ssh`, `.env*`, `.envrc`, `id_*`, `.pem`, `.config/gh`…), estado do T3 fora de `attachments`, caminho relativo/inexistente/pasta, mais de 20 MB, fatiamento de linhas.
   - `McpHttpServer.test.ts` "returns an attachment image to an outside client as MCP image content": POST real em `/mcp`, bloco `image` com o base64 do PNG; `settings.json` do stateDir recusado.
2. Orçamento: se a descrição ou o schema mudar, `AgentContextBudget.test.ts` falha; atualize `agentContextBudget.json` e marque o PR com `agent-context-increase`.
3. App real (quando houver cliente externo pareado, ex. Claude Duet): reinicie o servidor do T3 com o código novo, reconecte o cliente MCP e peça para ler um print em `~/.t3/userdata/attachments/<arquivo>.png`. Esperado: a imagem aparece no cliente. Peça `~/.ssh/config`: esperado recusa "That folder holds keys or credentials.". Cliente Read only: recusa.

Bordas: imagem cujo base64 passa de 5 MB (~3,75 MB cru) volta só com metadados e `note`; texto acima de 200 mil caracteres vem com `truncated: true`.
