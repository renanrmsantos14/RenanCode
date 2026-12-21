import { describe, expect, it } from "vite-plus/test";

import {
  parseProjectSpec,
  parseSpecScenarios,
  specCoverage,
  specProgress,
  threadSpecPath,
} from "./specCoverage.logic";

describe("specCoverage.logic", () => {
  it("lê a tabela, ignora linhas malformadas e conta só `passou`", () => {
    const scenarios = parseSpecScenarios(`
# Spec · Exemplo

| ID | Cenário (ação → resultado) | Estado | Prova |
|---|---|---|---|
| C1 | a \\| b → c | Passou | [print](x.png) |
| C2 | d → e | passou (local) | — |
| C3 | f → g | EM ANDAMENTO | — |
| C4 | h → i | Não provado | — |
| C5 | sem estado válido | talvez | — |
| C6 | curta |
| C7 | j → k | retirado | — |
`);
    expect(scenarios.map((s) => [s.id, s.state])).toEqual([
      ["C1", "passou"],
      ["C2", "passou (local)"],
      ["C3", "em andamento"],
      ["C4", "não provado"],
      ["C7", "retirado"],
    ]);
    expect(scenarios[0]?.text).toBe("a | b → c");
    expect(specProgress(scenarios)).toEqual({ passed: 1, total: 4 });
  });

  it("conta como não provado o cenário de spec antiga, em lista ou em tabela sem Estado", () => {
    const scenarios = parseSpecScenarios(`
## Objetivo
1. não é cenário
## Cenários de aceite (ação → resultado)
1. Abrir o mês → pessoas
   aparecem
   - detalhe que não entra
- B2: Gerar pagantes → recusa
### Cenários da rodada 2
| # | Ação → resultado |
|---|---|
| 2 | Filtrar → só o mês |
### Rodada 3
| # | Ação | Resultado |
|---|---|---|
| 1b | Fechar o mês | parcelas travam |
## Dados
2. também não é cenário
`);
    expect(scenarios.map((s) => [s.id, s.text, s.state])).toEqual([
      ["1", "Abrir o mês → pessoas aparecem", "não provado"],
      ["B2", "Gerar pagantes → recusa", "não provado"],
      ["2", "Filtrar → só o mês", "não provado"],
      ["1b", "Fechar o mês → parcelas travam", "não provado"],
    ]);
  });

  it("escolhe a spec que a thread mais mexeu, mesmo depois de um merge da base", () => {
    const turn = (...paths: string[]) => ({ files: paths.map((path) => ({ path })) });
    expect(
      threadSpecPath([
        turn("docs/features/rh/estado.md"),
        turn("docs/features/rh/spec.md", "apps/x.ts"),
        turn("docs/features/abas/spec.md", "docs/features/rh/estado.md"),
      ]),
    ).toBe("docs/features/rh/spec.md");
    expect(threadSpecPath([turn("apps/x.ts")])).toBeNull();
  });

  it("lê módulos do projeto, inclusive os sem spec, e os requisitos sem cenário", () => {
    const project = parseProjectSpec(`
## Módulos
| # | Módulo | Spec | Depende de |
|---|---|---|---|
| 1 | Login | [spec](features/login/spec.md) | — |
| 2 | Relatórios | ainda não | 1 |

## Requisitos do projeto sem módulo ainda
- exportar PDF
- enviar e-mail
`);
    expect(project.modules).toEqual([
      { name: "Login", specPath: "docs/features/login/spec.md" },
      { name: "Relatórios", specPath: null },
    ]);
    expect(project.requirementsWithoutScenario).toBe(2);
  });

  it("conta REQs atendidos: todos os cenários do REQ em `passou`", () => {
    const coverage = specCoverage(`
## Requisitos (REQs)
| ID | Requisito (o que o cliente pediu) |
|---|---|
| R1 | filtrar por motorista |
| R2 | exportar a lista |
| R3 | avisar o financeiro |
| R4 | imprimir |
| R5 | enfileirar |

## Cenários de aceite
| ID | REQ | Cenário (ação → resultado) | Estado | Prova |
|---|---|---|---|---|
| C1 | R1 | filtra Carlos → só as dele | passou | print |
| C2 | r1, R2 | exporta filtrado → CSV | passou | print |
| C3 | R2 | exporta vazio → aviso | falhou | — |
| C4 | R4 | imprime → PDF | retirado | — |
| C5 | — | solto → nada | pendente | — |
| C6 | R5 | envia → fila | passou (local) | — |
`);
    expect(coverage.requirements.map((r) => [r.id, r.state, r.scenarios.length])).toEqual([
      ["R1", "passou", 2],
      ["R2", "falhou", 2],
      ["R3", "pendente", 0],
      ["R4", "retirado", 1],
      ["R5", "em andamento", 1],
    ]);
    expect(coverage.progress).toEqual({ passed: 1, total: 4 });
    expect(coverage.unlinked.map((s) => s.id)).toEqual(["C5"]);
    expect(coverage.scenarios[1]?.text).toBe("exporta filtrado → CSV");
  });

  it("spec sem REQs: cada cenário vale um requisito", () => {
    const coverage = specCoverage(`
| ID | Cenário | Estado | Prova |
|---|---|---|---|
| C1 | a → b | passou | — |
| C2 | c → d | pendente | — |
`);
    expect(coverage.requirements).toEqual([]);
    expect(coverage.progress).toEqual({ passed: 1, total: 2 });
  });

  it("REQs escritos e nenhum cenário ainda: 0 de n, não some", () => {
    const coverage = specCoverage(`
## Requisitos
| ID | Requisito |
|---|---|
| R1 | filtrar |
| R2 | exportar |
`);
    expect(coverage.progress).toEqual({ passed: 0, total: 2 });
  });

  it("cenário retirado não segura o REQ, e o ID do REQ pode ter hífen", () => {
    const coverage = specCoverage(`
## Requisitos
| ID | Requisito |
|---|---|
| REQ-01 | filtrar |

## Cenários
| ID | REQ | Cenário | Estado | Prova |
|---|---|---|---|---|
| C1 | REQ-01 | a → b | passou | — |
| C2 | REQ-01 | c → d | retirado | — |
`);
    expect(coverage.requirements.map((r) => [r.id, r.state])).toEqual([["REQ-01", "passou"]]);
    expect(coverage.progress).toEqual({ passed: 1, total: 1 });
  });

  it("lê REQs fora do modelo: título numerado, ID em negrito ou repetido, REQ após Estado", () => {
    const coverage = specCoverage(`
## 2. Requisitos
| ID | Requisito |
|---|---|
| **R1** | filtrar |
| \`R2\` | exportar |
| R2 | exportar de novo |
| R3 | imprimir |

### Cenários de aceite
| ID | Cenário | Estado | REQ | Prova |
|---|---|---|---|---|
| C1 | a → b | passou | **R1** | print.png |
| C2 | c → d | passou | R1/R2 | — |
`);
    expect(coverage.requirements.map((r) => [r.id, r.state, r.scenarios.length])).toEqual([
      ["R1", "passou", 2],
      ["R2", "passou", 1],
      ["R3", "pendente", 0],
    ]);
    expect(coverage.progress).toEqual({ passed: 2, total: 3 });
    expect(coverage.unlinked).toEqual([]);
    expect(coverage.scenarios[0]).toMatchObject({ text: "a → b", proof: "print.png" });
  });
});
