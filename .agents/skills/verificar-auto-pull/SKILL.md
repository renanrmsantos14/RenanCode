---
name: verificar-auto-pull
description: "Verifica o pull automático em segundo plano do servidor (autoPullProjects e o laço autoPullOnFetchInterval). Use após mudar serverRuntimeStartup.ts, o intervalo de fetch automático ou os perfis de atividade em segundo plano."
---

# Verificar pull automático em segundo plano

## Cobre

- `apps/server/src/serverRuntimeStartup.ts`: `autoPullProjects` (quais checkouts recebem pull), `autoPullInterval` (piso de 5 min entre passadas) e o laço `autoPullOnFetchInterval`.
- O fetch de status das telas abertas (`VcsStatusBroadcaster.maybeAutoPull`) segue o intervalo do perfil e fica fora desta área.

## Preparar

- Local: `vp test run apps/server/src/serverRuntimeStartup.test.ts` (precisa de `vp i`). Sem `node_modules`, a suíte roda no CI do PR (`ci_logs`).
- Superfície real: o app instalado, perfil **Desempenho** (fetch a cada 15 s) e **Pull automático padrão** ligado. Ler `~/.t3/userdata/logs/server.trace.ndjson*` é só leitura; não abra o sqlite nem reinicie o servidor de quem está usando.

## Roteiro

1. Testes: `automatic pull only updates enabled, behind, clean default-branch checkouts` e `automatic pull waits at least five minutes between passes` passam.
2. Depois do release, com o app aberto há 15 min ou mais, conte os spans `autoPullProjects` do trace e o intervalo entre os inícios (`startTimeUnixNano`). Esperado: cerca de 300 s entre passadas, no perfil Desempenho. Antes da correção eram ~26 s, com ~13 processos `git` por segundo (auditoria de 02/12/2026).
3. Na mesma janela, os `runGitCommand` cuja raiz é `autoPullProjects` caem na mesma proporção: menos de 1 por segundo.

## Casos de borda

- Fetch automático em 0 (perfil Economia de bateria): o laço só volta a ler a configuração e não faz pull.
- Desligar o fetch durante a espera de 5 min: a passada seguinte não roda, porque o valor é lido de novo depois da espera.
- Intervalo de fetch maior que 5 min (Personalizado): vale o intervalo configurado.
