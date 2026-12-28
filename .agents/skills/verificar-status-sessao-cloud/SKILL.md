---
name: verificar-status-sessao-cloud
description: Verifica que uma sessão Claude cloud iniciada pelo composer mostra Working e depois Done (thread e sidebar) desde o primeiro turno, e que perguntas/aprovações pendentes da nuvem viram cartões nativos respondíveis. Use após mudar ClaudeCloudSessions.start/respond, ClaudeCloudQueryRunner, o espelho syncSession, o stream SSE (eventNames/watchSession) em apps/server/src/claudeCloud, ou o efeito claude-cloud.respond.
---

# Verificar status da sessão cloud

O primeiro prompt precisa passar por `message.dispatch` para virar run; é o run que gera Working/Done.

1. Suba `vp run dev` na worktree (skill `test-t3-app`). Com a base acima de 500 MiB, copie só `~/.t3/userdata/settings.json` para `.t3/userdata/`.
2. A branch do projeto precisa existir no GitHub (senão o start dá `branch-not-pushed`).
3. No composer de uma thread nova: chip de ambiente → "Claude cloud". Envie `Teste T3 (pode arquivar). Responda só: oi. Não use ferramentas.`
4. Esperado: a URL vira `/claude-cloud:cse_...`, aparece "Working for Ns" na thread e um item "Working" na sidebar. Em até ~1 min chega "oi", o botão de parar volta a ser enviar e a thread sai de Working.
5. Prompt aparece uma única vez (sem duplicata espelhada).
6. Limpeza: menu de contexto da thread → "Archive thread" (arquiva a sessão no claude.ai pela conta da thread). Encerre o dev server pelo PID/tarefa que você iniciou.

## Espelho em tempo real (SSE)

Sessões em execução ou com evento nos últimos 30 min ganham um stream `GET /v1/code/sessions/<id>/events/stream` (`last-event-id` = última sequência sincronizada); cada `client_event` acorda o sync.

7. Com uma sessão rodando no claude.ai, compare a chegada no SSE com as linhas novas de `orchestration_events` (`stream_id = 'claude-cloud:<id>'`, banco `.t3/userdata/statev2.sqlite` aberto em `mode=ro`). Esperado: 1–3 s, picos de ~7 s quando um sync já estava em curso. Acima de 5 s fixo indica que voltou ao polling.
8. `.t3/userdata/logs/server.trace.ndjson`: `ClaudeCloudSessions.syncOnce` abaixo de ~2,5 s. No log do dev, nenhum `Could not sync a Claude cloud session` (era `EventStoreAppendEventsError` por id duplicado de ferramenta em execução).

O `last_event_at` da lista não acompanha cada evento; por isso sessão em execução nunca cai no atalho "sem mudanças".

Falha típica: thread aparece sem Working e a resposta surge só via espelho → o prompt voltou a ir embutido no POST de criação.

## Subagentes da nuvem

Cada `Agent`/`Task` da sessão cloud vira thread filha somente leitura, como no Claude local. A linha da mãe é um item `subagent` (título `Agent: <description> · N tools · <última ferramenta>`) com `childThreadId` determinístico (`cloudSubagentIds`: hash de sessão + `tool_use_id`), então duas máquinas escrevem a mesma filha sem duplicar. A filha recebe o prompt, o texto e as ferramentas dos frames com aquele `parent_tool_use_id`, e o resultado no fim. `TaskStop`, `SendMessage` e `Monitor` continuam fora; subagente dentro de subagente aparece como ferramenta comum na filha.

9a. Numa sessão espelhada, peça: `Use um subagente para listar os arquivos .md da raiz e resumir em uma linha.` Esperado: a linha `Agent: ...` aparece na mãe com a filha embaixo; a filha mostra o prompt, o texto e as ferramentas enquanto rodam; ao fim a filha conclui sozinha com o resultado.
9a'. Peça um subagente em segundo plano (`run_in_background: true`) e deixe o turno da mãe acabar. Esperado: o "Async agent launched" não encerra nada; a linha e a filha seguem "rodando" com as ferramentas do subagente, e só concluem no `task_notification` dele (ou quando ele some de `background_tasks_changed`).
9b. Pare ou arquive a sessão com o subagente rodando: filha, linha da mãe e ferramentas abertas ficam "interrompido".
9c. Reinicie o servidor com a sessão e o subagente rodando: a recuperação cancela as linhas, e o próximo sync as devolve a "rodando". Sessão parada continua cancelada (sem backfill de sessões antigas).

Testes: `ClaudeCloudSessions.test.ts` ("splits a subagent's frames...", "links a subagent launch...", "writes each child message and tool once...", "settles the child...", "rewrites a cloud subagent that restart recovery cancelled", "keeps a background subagent running past its launch ACK...").

## Pedidos pendentes (`can_use_tool`)

O espelho transforma cada `control_request` `can_use_tool` aberto em pedido nativo com `responseCapability: { type: "claude_cloud" }`: AskUserQuestion vira cartão de pergunta, o resto vira aprovação. Ids determinísticos (`claude-cloud:runtime-request:<thread>:<request_id>`), então duas máquinas espelhando a mesma sessão não duplicam. O pedido fecha quando aparece `control_response` com `behavior`, `tool_result` do mesmo `tool_use_id` ou `control_cancel_request`. O snapshot `pending_permission_requests` não fecha nada.

Responder pelo RenanCode enfileira `claude-cloud.respond` (sem turno aberto), que faz `POST /v1/code/sessions/<id>/events` com o mesmo `control_response` do app claude.ai (uuid fixo por pedido). Recusar/cancelar manda `behavior: "deny"`. Se o log já tem resposta (outro cliente respondeu) ou o POST dá 409, não posta de novo. Falha definitiva → `runtime-request.delivery.fail` reabre o pedido e mostra o erro.

9. Numa sessão cloud espelhada, peça: `Use AskUserQuestion para me perguntar uma cor (Azul ou Verde) e depois responda só a cor.` Esperado: cartão de pergunta no painel; a ferramenta aparece em espera, não "interrompida".
10. Responda pelo RenanCode. Esperado: o cartão fecha, a nuvem continua e responde a cor; no claude.ai a pergunta some.
11. Repita respondendo pelo claude.ai: o cartão no RenanCode fecha sozinho no próximo sync, sem POST.
12. Peça um comando que exija aprovação (`rm` de arquivo temporário) e recuse: a nuvem recebe `deny` e segue.
13. Filha cloud de uma tarefa delegada com pergunta pendente: `t3_thread_wait` da mãe volta `status: "waiting"` sem `next`, e o selo de espera aparece na linha da mãe.
14. Numa sessão **iniciada pelo RenanCode** (turno ainda aberto, quem espera é o `ClaudeCloudQueryRunner`), repita o passo 9 e responda pelo app do Claude. Esperado: o cartão fecha em ~1 s como respondido, com a resposta escolhida, e nunca como cancelado no fim do turno.

Testes: `apps/server/src/claudeCloud/ClaudeCloudSessions.test.ts` ("cloud permission asks"), `orchestration-v2/runtimeLayer.test.ts` ("posts a cloud answer..."), `orchestration-v2/EffectWorker.test.ts` ("reopens a cloud answer..."), `mcp/OrchestratorMcpService.test.ts` ("cloud child's pending ask") e `packages/client-runtime/src/state/threadShell.test.ts`/`threadRequests.test.ts`. Runner live: `orchestration-v2/Adapters/ClaudeAdapterV2.test.ts` ("in the Claude app as resolved").

## Imagens no PR aberto pela nuvem

O agente cloud escreve `![alt](url)` no corpo do PR, mas o link chega ao GitHub embrulhado em crases duplas dentro dos parênteses (aparece como texto). Quando o espelho vincula o PR da branch da sessão, o RenanCode lê o corpo e, só para arquivos de imagem do próprio repositório (`github.com/<dono>/<repo>/blob/…`), reescreve em `![alt](…/blob/<sha da head>/…?raw=true)` com o token do usuário. Roda uma vez, no vínculo.

15. Numa sessão cloud, peça um PR com um print commitado na branch. Esperado: depois do próximo sync, o corpo do PR no GitHub mostra a imagem, com a URL fixada no SHA; link de outro repositório ou arquivo não-imagem fica igual.

Teste: `ClaudeCloudSessions.test.ts` ("cloud PR image links").

## Vínculo dos PRs da sessão cloud

O espelho lê o log da sessão e vincula todo PR que o agente abre ou acompanha: `gh pr create`, POST em `repos/<dono>/<repo>/pulls` por `gh api` ou curl, mutation `createPullRequest`, ferramenta `*create_pull_request` e `subscribe_pr_activity` do próprio Claude cloud. Com a sessão parada, ele também vincula o PR aberto da branch da sessão, mesmo que a thread já tenha outro PR (a nuvem reaproveita a branch de PR em PR).

16. Numa sessão cloud, peça dois PRs em sequência na mesma branch (faça o merge do primeiro antes) e um PR noutro repositório. Esperado: os três aparecem em `list_thread_pull_requests` da thread, com `source: agent`. Se desvincular um, ele não volta no sync seguinte.
17. Repita o 16 conversando pelo composer de uma máquina cujo clone tem remote `upstream` além do `origin` (caso do RenanDock no Windows). Esperado: o PR aparece em `list_thread_pull_requests` dessa máquina e das outras. A máquina que conduz o turno não tem o que espelhar, por isso é a que mais facilmente fica sem o vínculo.

Teste: `ClaudeCloudSessions.test.ts` ("GitHub API or watched by the cloud agent").

## Projeto da sessão com vários repositórios

O app Android do Claude manda a lista acumulada de repositórios, sempre na mesma ordem, então o primeiro não diz em qual a sessão trabalha. O espelho põe a thread no projeto do repositório mais citado pelos caminhos `/home/user/<repo>` das chamadas de ferramenta (`cloudSessionPlacement`); empate ou nenhuma chamada fica no primeiro da lista.

18. No app Android, abra uma sessão cuja lista tenha 2+ repositórios com projeto no RenanCode e peça trabalho num que não seja o primeiro. Esperado: no sync seguinte às primeiras chamadas, a thread está no projeto desse repositório, e o PR aberto da branch dela é vinculado.
19. Mova essa thread à mão para outro projeto e deixe a sessão trabalhar mais. Esperado: ela fica onde você pôs, também depois de reiniciar o app.

Teste: `ClaudeCloudSessions.test.ts` ("puts a session in the project it works in when the app lists every repository").

## Ordem do que a nuvem faz sozinha

Itens que a sessão cloud produz sem turno do T3 (`runId: null`) entram depois do último run da thread (`appendRunlessTurnItems` no write do espelho → `afterLatestRun` no `TurnItemPositionStore`). Antes caíam na faixa 0..999999 e apareciam acima da última resposta do T3, com a aprovação pendente fora da tela.

9. Prova rápida: `vp test run apps/server/src/orchestration-v2/TurnItemPositionStore.test.ts` (caso "places run-less items after the thread's latest run").
10. No app: numa thread cloud que já teve um turno do T3, deixe a sessão agir sozinha no claude.ai (ex.: uma tarefa agendada que acorda a sessão). Esperado: a mensagem nova e qualquer cartão de aprovação aparecem no fim da timeline, abaixo da última resposta do T3. No banco (`mode=ro`), `orchestration_v2_turn_item_positions.ordinal` desses itens ≥ `ordinal do último run × 1 000 000`.

Itens já espelhados mantêm a posição antiga; só os novos entram no fim.
