---
name: verificar-runs-github
description: "Verifica a página Runs (/actions) que replica a aba Actions do GitHub: lista com barra de workflows, run com Summary (grafo e annotations) e jobs à esquerda, e job com log por step. Use após mudar GitHubActionsApi (selectStepLogLines, stepLog, listWorkflows), ActionsService, contratos de actions, os componentes de apps/web/src/components/actions ou apps/mobile/src/features/actions."
---

# Verificar Runs do GitHub Actions

## Cobre

- `packages/source-control-github/src/server/GitHubActionsApi.ts`: runs, workflows, jobs, annotations, log do job (cache LRU, uma nova tentativa no redirect para o blob do Azure) e divisão por step em `selectStepLogLines`.
- `apps/server/src/actions/ActionsService.ts` e as RPCs `actions.*` de `packages/contracts/src/actions.ts`.
- Web: `apps/web/src/components/actions/**` (lista, `ActionsRunSummary`, `ActionsJobScreen`, `ActionsStepLog`, busca no log).
- Mobile: `apps/mobile/src/features/actions/**` (lista, run, job).
- Parser compartilhado do log: `packages/client-runtime/src/actionsLog.ts`.

## Preparar

- Local, sem servidor: `vp test run` em `src/server/GitHubActionsApi.test.ts` (dentro de `packages/source-control-github`), `src/actionsLog.test.ts` (em `packages/client-runtime`) e `src/actions/ActionsService.test.ts` (em `apps/server`). `ActionsPage.browser.test.tsx` só no CI.
- Real: `vp run dev` com `gh auth status` logado, projeto com remote no GitHub e runs recentes. Dados vêm do GitHub de verdade; Replay não cobre esta área.

## Roteiro

1. Lista: `/actions`, escolha o projeto. Aparecem os runs (título do commit, workflow #n, branch, tempo) e a barra de workflows; clicar num workflow filtra.
2. Run: abra um run concluído. Summary mostra "Triggered via", status, duração total, o grafo dos jobs (matrix agrupada com `n/n`) e Annotations com a contagem certa de errors/warnings/notices. Chip da branch não corta.
3. Job: abra um job. Steps com duração em segundos ("0s", nunca "1ms"). Expanda um step do meio: a 1ª linha é o `Run <comando>` do próprio step, não a última linha do step anterior. Steps `Post …` e `Complete job` têm linhas.
4. Busca no log: digite um termo presente; as linhas casadas aparecem destacadas e os steps sem resultado somem ou recolhem.
5. Job em andamento: o log mostra o estado pendente (o GitHub só libera o log quando o job termina) e atualiza sozinho ao terminar.
6. Erro: sem rede para o blob, a UI mostra o motivo ("Could not reach GitHub…"), não "The environment request failed.".
7. Mobile: as mesmas três telas no aparelho (`test-t3-mobile`).

## Casos de borda

- `started_at` do GitHub vem em segundos inteiros: no segundo de fronteira só a linha que abre o step (`##[group]`, `Post job cleanup.`, `Cleaning up orphan processes`) avança.
- Step com mais de `STEP_LOG_MAX_LINES` linhas: vêm as últimas, marcado como truncado.
- Repositório sem permissão ou com rate limit: erro por repositório na lista, sem derrubar os outros.
