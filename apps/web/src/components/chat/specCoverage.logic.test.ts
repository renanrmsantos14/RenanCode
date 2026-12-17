import { describe, expect, it } from "vite-plus/test";

import { parseProjectSpec, parseSpecScenarios, specProgress } from "./specCoverage.logic";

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
