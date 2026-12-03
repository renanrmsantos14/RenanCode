---
name: verificar-webhook-pr
description: "Verifica o webhook do GitHub que relê na hora os PRs observados (watch de PR): hook criado/removido no repositório pelo servidor, entrega assinada pelo relay do T3 Connect e releitura no PullRequestWatchReactor. Use após mudar GitHubPullRequestWebhook, GitHubRepositoryWebhooks, gitHubRepositoryWebhooks do driver, RelayHookOrigin, a rota /api/hooks ou o refresh do reator."
---

# Verificar webhook de PR do GitHub

## Cobre

- `apps/server/src/pullRequest/GitHubPullRequestWebhook.ts`: token e assinatura HMAC, tradução dos eventos (`pull_request`, `pull_request_review`, `check_suite`, `check_run`, `status`, `workflow_run`) e `ping`.
- `apps/server/src/pullRequest/GitHubRepositoryWebhooks.ts` e `packages/source-control-github/src/server/gitHubRepositoryWebhooks.ts`: `ensure`/`remove` do hook, identificado pelo sufixo `/gh-pr/<token>` da URL; pausa de 1 h em 403/404/422.
- `apps/server/src/orchestration-v2/PullRequestWatchReactor.ts`: `refresh` (por número, por head da última leitura, ou o repositório inteiro no máximo a cada 30 s) e a manutenção dos hooks na varredura (reconferência a cada 1 h).
- `apps/server/src/relay/RelayHookOrigin.ts` e o ramo `gh-pr` de `apps/server/src/scheduledTasks/webhookRoute.ts`.
- O polling de 2 min continua como reserva e fica fora desta área.

## Preparar

- Local: `vp test run apps/server/src/pullRequest/GitHubPullRequestWebhook.test.ts apps/server/src/pullRequest/GitHubRepositoryWebhooks.test.ts packages/source-control-github/src/server/gitHubRepositoryWebhooks.test.ts` e `-t "refresh rereads only"` em `apps/server/src/orchestration-v2/runtimeLayer.test.ts` (precisa de `vp i`). Sem `node_modules`, a suíte roda no CI do PR (`ci_logs`).
- Superfície real: app com T3 Connect ativo, GitHub App com permissão **Webhooks: Read and write** no repositório, e um PR observado numa thread. Logs em `~/.t3/userdata/logs/server.trace.ndjson*` só leitura; não reinicie o servidor de quem está usando.

## Roteiro

1. Testes: tradução dos eventos, recusa de assinatura ausente/errada/malformada (401) e token errado (404), `ping` responde 200, eventos de outro repositório são aceitos; driver cria, atualiza (PATCH) e remove só o hook com o sufixo da máquina; reator relê só os PRs que o evento nomeia.
2. Real: observe um PR. Em até 2 min, `gh api repos/<owner>/<repo>/hooks` mostra um hook `web` cuja URL termina em `/gh-pr/<token>` (não publique o token). Em **Recent Deliveries** o `ping` volta 200.
3. Real: faça push no PR. O status do CI na thread muda em segundos, antes do próximo ciclo de 2 min; a entrega aparece com 202 `{"status":"accepted"}`.
4. Real: pare de observar o último PR do repositório. Na varredura seguinte o hook some da lista.

## Casos de borda

- Sem Connect (`relayHookBaseUrl` nulo): nenhum hook é criado e nada é lido do cofre por repositório; o polling segue.
- Política gerenciada `webhookTasks` negada: nem `ensure` nem a rota aceitam (403).
- Sem admin no repositório (403/404/422): o repositório fica 1 h em pausa; o watch continua por polling.
- `check_suite` sem `pull_requests` e head desconhecido: relê o repositório no máximo a cada 30 s.
- Hook apagado à mão: volta na reconferência de 1 h.
- Servidor reiniciado depois que o watch acabou: o hook antigo fica até o repositório ser observado de novo (eventos viram `ignored`).
