---
name: verificar-ci-logs
description: "Verifica a ferramenta MCP ci_logs: PR do fork só pelo número e logs de checks com a conexão caindo. Use após mudar locate() em pullRequests/handlers.ts ou readCheckLogs em GitHubPullRequestApi.ts."
---

# Verificar ci_logs

## Cobre

- `apps/server/src/mcp/toolkits/pullRequests/handlers.ts`: `locate()` resolve um número sem `repository`. Em fork, o projeto aponta para o `upstream`; um único PR da thread com esse número vence.
- `packages/source-control-github/src/server/GitHubPullRequestApi.ts`: `readCheckLogs` repete uma vez o download que cai e devolve `log: null` com o motivo, sem derrubar os outros logs.

## Preparar

- Local: `vp test run packages/source-control-github/src/server/GitHubPullRequestApi.test.ts` (precisa de `vp i`). Sem `node_modules`, a suíte roda no CI do PR (`ci_logs`).
- Superfície real: thread do projeto RenanCode (fork) com um PR aberto pela própria thread, depois do release.

## Roteiro

1. Teste `readCheckLogs` passa: job 17 cai uma vez e volta com log; job 18 cai sempre e vira `log: null` com "Could not reach GitHub"; job 19 vem com log.
2. Numa thread do RenanCode com PR criado por ela, chame `ci_logs` só com `number` e `check`: devolve os logs, sem "Could not resolve to a PullRequest".
3. Chame `ci_logs` com `repository` explícito: continua valendo o repositório informado.

## Casos de borda

- Dois PRs da thread com o mesmo número (repositórios diferentes): não adivinha, cai no repositório do projeto.
- Número que a thread nunca ligou: segue no repositório do projeto, como antes.
- Falha de login ou limite de uso: continua derrubando a chamada.
