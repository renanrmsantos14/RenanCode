import { describe, expect, it } from "vite-plus/test";

import {
  parseProjectSpec,
  parseSpecScenarios,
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
});
