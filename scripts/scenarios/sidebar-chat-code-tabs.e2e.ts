import { test, WEB } from "./t3.ts";

test("Sidebar header and palette entries", WEB, async ({ t3, app, screen, browser }) => {
  const project = await t3.project("demo");
  const thread = await t3.thread({ project, title: "Fix login bug", messages: ["hello"] });
  await t3.open(thread);
  await screen.getByText("Fix login bug", { exact: true }).first().waitFor();
  await app.screenshot("1-sidebar-header");

  // Head only: the Chat tab is disabled here because the VM has no signed-in Claude.
  const chatTab = screen.getByRole("tab", "Chat");
  if ((await chatTab.count()) > 0) await chatTab.hover();
  await app.screenshot("2-chat-tab-hover");

  await browser.keyboard.press("Control+K");
  await screen.getByRole("dialog").waitFor();
  await app.screenshot("3-palette");
  await browser.keyboard.type("Go to");
  await app.screenshot("4-palette-go-to");
  await browser.keyboard.press("Control+A");
  await browser.keyboard.type("New thread in");
  await app.screenshot("5-palette-new-thread-in");
});
