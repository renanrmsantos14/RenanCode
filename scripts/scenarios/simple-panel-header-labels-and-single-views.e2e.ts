/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Simple panel header shows labels and extra views as it widens and reuses open views",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo", { "notes.txt": "Workspace notes" });
    const input = { project, title: "Simple panel", messages: ["Start"] };
    const thread = await t3.thread({ ...input, model: "default" }).catch((error: unknown) => {
      if (!String(error).includes("Model default is not advertised by provider devReplay.")) {
        throw error;
      }
      return t3.thread(input);
    });
    await browser.setViewport({ width: 1800, height: 900 });
    await t3.open(thread);
    await screen.getByRole("button", "Toggle right panel", { exact: true }).tap();
    const views = screen.getByRole("group", "Panel views");
    await views.waitFor();

    const headerRem = () =>
      browser.evaluate(() => {
        const el = Array.from(document.querySelectorAll("[data-right-panel-tabbar] div")).find(
          (node) => String((node as HTMLElement).className).includes("@container/views"),
        ) as HTMLElement;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return el.getBoundingClientRect().width / rem;
      });
    const resizeTo = async (targetRem: number) => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const current = await headerRem();
        if (Math.abs(current - targetRem) < 0.5) return current;
        const handle = await browser.evaluate(() => {
          const box = document
            .querySelector('[data-preview-panel-mode="inline"] > [role="separator"]')!
            .getBoundingClientRect();
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
          return { x: box.left + box.width / 2, y: box.top + 200, rem };
        });
        const dx = (current - targetRem) * handle.rem;
        await browser.mouse.move(handle.x, handle.y);
        await browser.mouse.down();
        await browser.mouse.move(handle.x + dx / 2, handle.y);
        await browser.mouse.move(handle.x + dx, handle.y);
        await browser.mouse.up();
      }
      return headerRem();
    };
    const visibleViewLabels = () =>
      browser.evaluate(() =>
        Array.from(
          document.querySelectorAll('[role="group"][aria-label="Panel views"] button[aria-label]'),
        )
          .filter((button) => (button as HTMLElement).offsetParent !== null)
          .map((button) => {
            const label = button.getAttribute("aria-label")!;
            const text = Array.from(button.querySelectorAll("span"))
              .filter((span) => (span as HTMLElement).offsetParent !== null)
              .map((span) => span.textContent)
              .join("");
            return text ? `${label}[text]` : label;
          }),
      );
    const surfaceCounts = () =>
      browser.evaluate(() => {
        const raw = localStorage.getItem("t3code:right-panel-state:v2");
        const state = raw ? JSON.parse(raw).state : null;
        const counts: Record<string, number> = {};
        for (const threadState of Object.values(state?.byThreadKey ?? {}) as {
          surfaces: { kind: string }[];
        }[]) {
          for (const surface of threadState.surfaces) {
            counts[surface.kind] = (counts[surface.kind] ?? 0) + 1;
          }
        }
        return counts;
      });

    const narrow = await resizeTo(17);
    console.log("narrow rem", narrow, await visibleViewLabels());
    await app.screenshot("1-narrow-icons-only");

    const medium = await resizeTo(23);
    console.log("medium rem", medium, await visibleViewLabels());
    await app.screenshot("2-medium-labels");

    const wide = await resizeTo(36);
    console.log("wide rem", wide, await visibleViewLabels());
    await app.screenshot("3-wide-extra-icons");

    await screen.getByRole("button", "Browser", { exact: true }).tap();
    await app.screenshot("4a-browser-open");
    console.log("after browser", await surfaceCounts());
    await screen.getByRole("button", "Terminal", { exact: true }).tap();
    await app.screenshot("4b-terminal-open");
    console.log("after terminal", await surfaceCounts());
    await screen.getByRole("button", "Browser", { exact: true }).tap();
    await app.screenshot("4c-browser-again");
    const afterBrowserAgain = await surfaceCounts();
    console.log("after browser again", afterBrowserAgain);
    await expect(screen.getByRole("button", "Browser", { exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(afterBrowserAgain.preview).toBe(1);

    await screen.getByRole("button", "More panel views").tap();
    await app.screenshot("5a-menu-open");
    await screen.getByRole("menuitem", /^Terminal/).tap();
    await app.screenshot("5b-terminal-from-menu");
    const afterMenu = await surfaceCounts();
    console.log("after menu terminal", afterMenu);
    await expect(screen.getByRole("button", "Terminal", { exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(afterMenu.terminal).toBe(1);
  },
);
