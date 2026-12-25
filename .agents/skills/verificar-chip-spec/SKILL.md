---
name: verificar-chip-spec
description: "Verifica o chip REQs n/m do cabeçalho da thread: escolha da spec da thread, contagem dos requisitos atendidos (tabela de REQs, cenários com Estado e specs antigas) e releitura ao fim do turno e ao abrir a janela. Use após mudar SpecCoverageChip, specCoverage.logic ou o uso do chip no ChatHeader."
---

# Verificar o chip REQs

## Regras do produto

- O chip é da thread, não do projeto: mostra a feature cuja pasta `docs/features/<slug>/` mais turnos da thread alteraram. Antes do fim do primeiro turno (sem checkpoint), vale a pasta com mais arquivos no diff da branch. Com `docs/projeto.md`, soma os módulos listados nele.
- Sem spec da thread nem `docs/projeto.md`, ou sem nenhum REQ nem cenário, o chip não aparece. "REQs 0/0" é defeito.
- O chip conta requisitos (o que o cliente pediu), não cenários: `REQs n/m`. A spec lista os REQs numa tabela (`R1`…) e cada cenário aponta o seu na coluna REQ. REQ atendido = todos os cenários não retirados dele em `passou`; REQ sem cenário não está atendido; REQ só com cenários retirados sai da conta.
- Ícone do REQ na janela: `falhou` se algum cenário falhou; `em andamento` se algum está em andamento, `passou` ou `passou (local)` sem fechar todos; depois `não provado`; senão `pendente`. REQs escritos e nenhum cenário ainda: `REQs 0/n`, o chip não some.
- Spec sem REQs (formato anterior) continua com chip: cada cenário vale um REQ. Cenário que não aponta REQ conhecido aparece na janela em "Cenários sem requisito" e não entra no total.
- Só `passou` conta como feito. Spec antiga, sem coluna Estado, entra inteira como `não provado`.
- O resumo da janela (contagens e barra) usa a mesma unidade do chip.

## Testes rápidos

- `apps/web`: `vp test run src/components/chat/specCoverage.logic.test.ts`.
- Scenario (da raiz, ~40 s): `vp run scenarios scenarios/spec-chip-counts-requirements.e2e.ts --target web`; confira os prints `chip` e `requirements` em `scripts/.e2e/results/`.
- Dados reais: rode `specCoverage` sobre `docs/features/*/spec.md` de um projeto com specs antigas e confira que só arquivo sem cenários dá zero.

## No app (Scenario na nuvem, skill `prova-video-nuvem`)

1. Workspace com duas specs; a thread altera só uma. O chip mostra só ela, com o total certo.
2. Um turno troca um cenário para `passou`. O número sobe ao fim do turno, sem trocar de janela.
3. Altere o arquivo fora do turno e abra a janela do chip: ela mostra o valor novo.
4. No primeiro turno ainda em andamento, o agente cria e commita a spec: o chip aparece antes de o turno acabar.
5. Thread e branch sem spec alterada, sem `docs/projeto.md`: sem chip.
