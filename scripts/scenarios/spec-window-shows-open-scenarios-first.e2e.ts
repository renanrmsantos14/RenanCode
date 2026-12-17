import { test, WEB } from "./t3.ts";

const PASSED = Array.from(
  { length: 10 },
  (_, index) =>
    `| D${index + 1} | Usuário conclui a etapa ${index + 1} do fluxo de cadastro sem erro | passou | [cenário ${index + 1}](../../../scripts/scenarios/demo-${index + 1}.e2e.ts) |`,
);

const SPEC = [
  "# Spec · Demo",
  "",
  "| ID | Cenário | Estado | Prova |",
  "| --- | --- | --- | --- |",
  ...PASSED,
  "| D11 | Exportar o relatório mensal em PDF com o logotipo da empresa | em andamento | — |",
  "| D12 | Importar a planilha de clientes com colunas fora de ordem | falhou | importacao-clientes.e2e.ts falha na coluna CPF |",
  "| D13 | Enviar o resumo diário por e-mail às 7h | pendente | — |",
  "",
].join("\n");

test("The Spec window lists open scenarios first", WEB, async ({ t3, app, screen }) => {
  const project = await t3.project("demo", { "docs/features/demo/spec.md": SPEC });
  const thread = await t3.thread({ project, title: "Revisar a spec", messages: ["Start"] });
  await t3.open(thread);
  await screen.getByText("fixture turn complete", { exact: false }).waitFor();
  await screen.getByText("Spec 10/13").first().waitFor({ timeout: 60_000 });
  await screen.getByText("Spec 10/13").first().tap();
  await screen.getByText("Exportar o relatório mensal", { exact: false }).waitFor();
  await app.screenshot("spec-window-open");
  await screen.getByRole("button", /10 passou/).tap();
  await screen.getByText("etapa 1 do fluxo", { exact: false }).waitFor();
  await app.screenshot("spec-window-passed-shown");
});
