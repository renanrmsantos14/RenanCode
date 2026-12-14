/// <reference lib="dom" />
import { test, WEB } from "./t3.ts";

test(
  "The Machines rail popover shows each connected machine's load",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("machines-popover");
    const thread = await t3.thread({ project, title: "Machine load", messages: ["Hello"] });
    await browser.emulateMedia({ colorScheme: "light" });
    await t3.open(thread);

    await browser.locator("[data-rail-machines]").first().click();
    await screen.getByText("Machines", { exact: true }).last().waitFor();
    // Host resources arrive after the popover opens.
    await screen
      .getByText("Memory", { exact: true })
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => {});
    await app.screenshot("machines-popover");

    const memory = screen.getByText("Memory", { exact: true }).first();
    if (await memory.isVisible().catch(() => false)) {
      await memory.hover();
      await screen
        .getByRole("tooltip")
        .last()
        .waitFor({ timeout: 5_000 })
        .catch(() => {});
      await app.screenshot("machines-popover-memory-tooltip");
    }
  },
);
