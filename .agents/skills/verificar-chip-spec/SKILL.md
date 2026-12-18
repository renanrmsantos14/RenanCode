---
name: verificar-chip-spec
description: "Verifica o chip Spec n/m do cabeçalho da thread: escolha da spec da thread, leitura dos cenários (tabela com Estado e specs antigas) e releitura ao fim do turno e ao abrir a janela. Use após mudar SpecCoverageChip, specCoverage.logic ou o uso do chip no ChatHeader."
---

# Verificar o chip Spec

## Regras do produto

- O chip é da thread, não do projeto: mostra a feature cuja pasta `docs/features/<slug>/` mais turnos da thread alteraram. Antes do fim do primeiro turno (sem checkpoint), vale a pasta com mais arquivos no diff da branch. Com `docs/projeto.md`, soma os módulos listados nele.
- Sem spec da thread nem `docs/projeto.md`, ou com zero cenários, o chip não aparece. "Spec 0/0" é defeito.
- Só `passou` conta como feito. Spec antiga, sem coluna Estado, entra inteira como `não provado`.

## Testes rápidos

- `apps/web`: `vp test run src/components/chat/specCoverage.logic.test.ts`.
- Dados reais: rode `parseSpecScenarios` sobre `docs/features/*/spec.md` de um projeto com specs antigas e confira que só arquivo sem cenários dá zero.

## No app (Scenario na nuvem, skill `prova-video-nuvem`)

1. Workspace com duas specs; a thread altera só uma. O chip mostra só ela, com o total certo.
2. Um turno troca um cenário para `passou`. O número sobe ao fim do turno, sem trocar de janela.
3. Altere o arquivo fora do turno e abra a janela do chip: ela mostra o valor novo.
4. No primeiro turno ainda em andamento, o agente cria e commita a spec: o chip aparece antes de o turno acabar.
5. Thread e branch sem spec alterada, sem `docs/projeto.md`: sem chip.
