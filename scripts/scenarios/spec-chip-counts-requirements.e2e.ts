import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

const projeto = `# Projeto

## Módulos
| # | Módulo | Spec | Depende de |
|---|---|---|---|
| 1 | Reservas | [spec](features/reservas/spec.md) | — |
| 2 | Financeiro | [spec](features/financeiro/spec.md) | 1 |
`;

const reservas = `# Spec · Reservas

## Requisitos (REQs)
| ID | Requisito (o que o cliente pediu) |
|---|---|
| R1 | Reservar um carro pelo celular |
| R2 | Avisar o motorista da reserva |
| R3 | Cancelar sem ligar para a central |

## Cenários de aceite
| ID | REQ | Cenário (ação → resultado) | Estado | Prova |
|---|---|---|---|---|
| C1 | R1 | Escolher data e carro → reserva criada | passou | print |
| C2 | R1 | Data no passado → aviso | passou | teste |
| C3 | R2 | Reserva criada → motorista recebe mensagem | passou | print |
| C4 | R2 | Motorista sem telefone → aviso ao operador | em andamento | — |
`;

// A spec written before REQs existed: each scenario counts as one requirement.
const financeiro = `# Spec · Financeiro

## Cenários de aceite
| ID | Cenário (ação → resultado) | Estado | Prova |
|---|---|---|---|
| C1 | Fechar o mês → relatório gerado | passou | print |
| C2 | Repasse em atraso → alerta | pendente | — |
`;

test(
  "The thread chip counts the requirements the client asked for, not the scenarios",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("betinhos", {
      "docs/projeto.md": projeto,
      "docs/features/reservas/spec.md": reservas,
      "docs/features/financeiro/spec.md": financeiro,
    });
    const thread = await t3.thread({ project, title: "Reservas", messages: ["hello"] });
    await t3.open(thread);

    // R1 is met, R2 and R3 are not; the older spec adds 1 of 2.
    const chip = screen.getByRole("button", "REQs 2/5");
    await expect(chip).toBeVisible({ timeout: 120_000 });
    await app.screenshot("chip");
    await chip.tap();
    await expect(screen.getByText("Cancelar sem ligar para a central")).toBeVisible();
    await app.screenshot("requirements");
  },
);
