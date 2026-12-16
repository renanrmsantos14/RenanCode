/// <reference lib="dom" />
import { test, WEB } from "./t3.ts";

test("sidebar header search at three widths", WEB, async ({ t3, app, browser }) => {
  const project = await t3.project("demo");
  const thread = await t3.thread({ project, title: "Weekly notes", messages: ["Start"] });
  await t3.open(thread);
  const header = browser.locator('input[role="combobox"][aria-label^="Search "]');
  await header.waitFor();
  const width = () =>
    browser.evaluate(
      () => document.querySelector("[data-slot='sidebar-container']")!.getBoundingClientRect().width,
    );
  const shoot = async (label: string) => {
    await browser.mouse.move(900, 400);
    console.log("HDR", label, JSON.stringify(await browser.evaluate(() => {
      const c = document.querySelector(".\\@container")!.getBoundingClientRect();
      const input = document.querySelector('input[role="combobox"][aria-label^="Search "]')!.getBoundingClientRect();
      return { container: [c.x, c.y, c.width, c.height], input: [input.x, input.width] };
    })));
    await app.screenshot(`${label}-rest`);
    await browser.evaluate(() => {
      document.querySelector<HTMLInputElement>('input[role="combobox"][aria-label^="Search "]')!.focus();
      return null;
    });
    await browser.keyboard.type("abc");
    await app.screenshot(`${label}-focus-abc`);
    await browser.keyboard.press("Control+a");
    await browser.keyboard.press("Backspace");
    await browser.keyboard.press("Escape");
    await browser.evaluate(() => { (document.activeElement as HTMLElement)?.blur(); return null; });
  };
  const resizeTo = async (target: number) => {
    const rect = await browser.evaluate(() => {
      const r = document.querySelector("[aria-label='Resize Sidebar']")!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const w = await width();
    await browser.mouse.move(rect.x, rect.y);
    await browser.mouse.down();
    await browser.mouse.move(rect.x + (target - w) / 2, rect.y, { steps: 5 });
    await browser.mouse.move(rect.x + (target - w), rect.y, { steps: 5 });
    await browser.mouse.up();
    console.log("WIDTH", target, "->", await width());
  };
  console.log("WIDTH default", await width());
  await resizeTo(256);
  await shoot("w0-256");
  await resizeTo(320);
  await shoot("w1-320");
  await resizeTo(420);
  await shoot("w2-420");
});
