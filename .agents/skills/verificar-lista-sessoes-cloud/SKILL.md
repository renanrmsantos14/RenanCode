---
name: verificar-lista-sessoes-cloud
description: Verifica que uma sessão Claude cloud aparece uma vez só na lista de threads (web e mobile), com ícone de nuvem, mesmo com várias máquinas espelhando a mesma sessão, e que a sessão iniciada por um agente (t3_cloud_session_start) fica dentro da sessão mãe como subagente. Use após mudar dedupeClaudeCloudThreads, a linhagem criada em ClaudeCloudSessions.start/syncSession, omitIdleSubagentShells, steadyNavigationThreadShellsAtom do mobile, o filtro de ambiente de buildThreadListV2Items ou o rótulo de máquina de ThreadListV2Row / SidebarThreadRow.
---

# Verificar lista de sessões cloud

Cada ambiente logado na mesma conta Claude espelha a mesma sessão com o mesmo id `claude-cloud:<id>`. A lista junta as cópias no cliente.

## Cobre

- `dedupeClaudeCloudThreads` (packages/client-runtime/src/state/claudeCloud.ts): fica a cópia com run ativo, depois a com run, depois a de ambiente preferido (web: o primário; mobile: os conectados). Com `preferredFirst`, o ambiente preferido vem antes do run (paleta do mobile e menções do composer).
- Run ativo só conta para cópia de ambiente conectado (opção `connected` do dedupe, passada pela Home do mobile e pela `Sidebar.tsx` do web): cópia em cache de máquina desligada não esconde a cópia viva das outras.
- Mobile: `steadyNavigationThreadShellsAtom` (apps/mobile/src/state/threads.ts) alimenta Home, sidebar e a tela de reordenar; `buildThreadListV2Items` deixa sessão cloud passar pelo filtro de ambiente; `ThreadListV2Row` mostra ícone de nuvem e "Cloud".
- Mobile, outras listas: paleta de comandos (`CommandPalette.tsx`, cópia de ambiente conectado), arquivadas (`buildArchivedThreadGroups`) e a linha selecionada da sidebar no tablet (`useSidebarRowThreadKey` + `listedCloudSessionEnvironmentAtom`).
- Web e mobile: menções de thread no composer (`matchComposerThreadItems`), preferindo a cópia do ambiente do composer.
- Mobile, arquivadas: desarquivar ou excluir uma sessão cloud age na cópia arquivada de cada ambiente (`archivedThreadCopies` + `useArchivedThreadListActions`).
- Triagem entre cópias (`acrossCloudCopies` em packages/client-runtime/src/state/threadCommands.ts): Settled, reabrir, Snooze e acordar numa sessão cloud vão para a cópia de cada ambiente salvo que tem a sessão; ambiente offline recebe pela fila de triagem quando reconecta. Pin, arquivar e auto-settle do servidor ficam por cópia (arquivar já sincroniza pela nuvem).
- Reparo do Settled (`planCloudSettleRepairs` + `createClaudeCloudSettleRepair` em packages/client-runtime/src/state/claudeCloudSettleRepair.ts, montado junto do `snapshotAtom` de `createThreadEnvironmentAtoms`): cópia aberta de uma sessão que outro ambiente tem como Settled mais recente recebe Settled sozinha. Vale para cópia listada e para cópia que saiu do shell do outro ambiente (só os 25 settled mais novos vêm no shell; aí o cliente lê com `getThreadFamily`). Não mexe em cópia reaberta depois, trabalhando ou de ambiente desconectado.
- Sessão iniciada por agente: o handler de `t3_cloud_session_start` passa a thread chamadora para `ClaudeCloudSessions.start`, e `syncSession` cria (ou corrige, se o poller espelhou antes) a thread com `lineage` de subagente e o `rootThreadId` da mãe. Só essa máquina sabe da mãe; as outras espelham a sessão como thread solta. Por isso o servidor nunca omite do shell uma sessão cloud subagente parada (`omitIdleSubagentShellsWith` e `shellSubscriberThreadIds`), e o dedupe prefere a cópia subagente, que some de todas as listas. Sessão aberta pelo usuário continua solta.
- Aviso de fim: a sessão iniciada por agente é uma tarefa delegada da mãe. `start` grava em `forkedFrom` o id da tarefa, e a primeira mensagem (`recordSubagentFollowup`) cria a tarefa; fim, falha ou interrupção do run acorda a mãe como em qualquer `delegate_task`, e o Stop da mãe para a sessão.
- Web: `Sidebar.tsx` chama o dedupe com o ambiente primário; `SidebarThreadRow` mostra o ícone de nuvem. A paleta de comandos (`useCommandPaletteThreadItems`) usa a mesma escolha, mostra "Cloud" e deixa a sessão aberta fora de "Recentes".

## Testes

```bash
export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PWD/node_modules/.bin:$PATH
(cd packages/client-runtime && vp test run src/state/claudeCloud.test.ts src/state/claudeCloudSettleRepair.test.ts src/composerThreadItems.test.ts src/state/threadCommands.test.ts -t "Claude cloud session|local thread|planCloudSettleRepairs|dedupeClaudeCloudThreads")
(cd apps/server && vp test run src/mcp/toolkits/cloud/handlers.test.ts src/orchestration-v2/ShellStream.test.ts src/orchestration-v2/DelegatedCompletionDelivery.test.ts -t "caller's project|omitIdleSubagentShells|cloud session")
(cd apps/mobile && vp test run src/features/threads/threadListV2.test.ts src/features/archive/archivedThreadList.test.ts)
```

## No app (precisa de 2+ máquinas na mesma conta Claude)

1. Com desktop e notebook pareados e uma sessão cloud existente, abra a lista de threads no web e no celular (skills `test-t3-app` / `test-t3-mobile`).
2. Esperado: uma linha por sessão cloud, com ícone de nuvem; no celular o rótulo é "Cloud"/"Nuvem", não o nome da máquina.
3. Celular, filtro por máquina: a sessão cloud continua na lista em qualquer máquina filtrada.
4. Desligue a máquina cuja cópia estava listada: a linha continua e abre pela cópia de uma máquina conectada.
5. Dê Settled numa sessão cloud no celular, abra o web do desktop e do notebook (e reinicie o app): a sessão segue em Settled em todos. Com uma máquina desligada, ela fica em Settled ao voltar.
6. Com uma sessão cloud Settled só numa máquina (a outra estava desligada), ligue a outra e abra o app conectado às duas: em alguns segundos a cópia aberta vira Settled sem ação, e a sessão não volta para a lista ativa.
7. Mande uma mensagem numa sessão cloud pelo desktop e desligue o desktop com o run em andamento. No celular, a sessão não fica presa em "trabalhando": aparece o estado da cópia de uma máquina conectada.
8. Numa thread, peça ao agente para iniciar uma sessão cloud (`t3_cloud_session_start`). Esperado: ela não aparece no sidebar de nenhuma máquina conectada e aparece no painel de relações (subagentes) da thread mãe, abrindo e aceitando mensagem. Depois que a sessão termina e fica parada, continua fora do sidebar.
9. No mesmo teste, encerre o turno da mãe sem esperar. Esperado: ao terminar a sessão cloud, a mãe acorda sozinha com o resultado.

## Lacunas conhecidas

- Reiniciar o servidor com a sessão cloud trabalhando encerra a tarefa como interrompida e acorda a mãe, embora a nuvem siga trabalhando.
- Sessão cloud que nunca termina não tem limite de tempo: a mãe não é acordada.
- Sessão cloud de agente: num cliente que não está conectado à máquina que a iniciou, a cópia espelhada aparece solta. Sessões criadas antes desta mudança continuam soltas.

- O reparo só roda num cliente conectado aos dois ambientes ao mesmo tempo; ambiente que o aparelho não tem salvo fica de fora.
- O reparo cobre só Settled. Reabrir, Snooze e Pin continuam dependendo do repasse feito na hora da ação.
- Relógios diferentes entre máquinas podem inverter "quem triou por último".
- Arquivadas do mobile: se o ambiente de alguma cópia estiver fora do ar, a ação falha nela (alerta) e a linha volta como essa cópia.
- Paleta (web e mobile): escolher a sessão cloud já aberta pode trocar para a cópia listada de outro ambiente.
