/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "An image opened from a side chat reviews over the whole window",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({ project, title: "Main work", messages: ["Start"] });
    await browser.setViewport({ width: 1920, height: 1080 });
    await t3.open(thread);
    await screen.getByText("first fixture turn complete", { exact: false }).waitFor();

    const composer = screen.getByRole("textbox", "Message Main work");
    await composer.fill("/side look at this");
    await composer.press("Enter");
    const sidePane = browser.locator("[data-side-chat-pane]");
    await sidePane.getByText("fixture turn complete", { exact: false }).first().waitFor({
      timeout: 30_000,
    });

    await sidePane.getByRole("textbox").fill("What is in this screenshot?");
    await browser.evaluate(async () => {
      const canvas = new OffscreenCanvas(1600, 900);
      const context = canvas.getContext("2d")!;
      const gradient = context.createLinearGradient(0, 0, 1600, 900);
      gradient.addColorStop(0, "#2563eb");
      gradient.addColorStop(1, "#f59e0b");
      context.fillStyle = gradient;
      context.fillRect(0, 0, 1600, 900);
      context.fillStyle = "#ffffff";
      context.font = "bold 120px sans-serif";
      context.fillText("1600 x 900", 420, 490);
      const screenshot = await canvas.convertToBlob({ type: "image/png" });
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([screenshot], "screenshot.png", { type: "image/png" }));
      document
        .querySelector('[data-side-chat-pane] [contenteditable="true"]')!
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      return null;
    });
    await sidePane.getByRole("button", "Remove screenshot.png").waitFor();
    await sidePane.getByRole("textbox").press("Enter");
    const preview = browser.locator(
      '[data-side-chat-pane] [data-message-role="user"] [aria-label="Preview screenshot.png"]',
    );
    await preview.waitFor({ timeout: 30_000 });
    await app.screenshot("side-chat-before-opening-image");

    await preview.tap();
    const review = browser.locator('section[aria-label="Media review"]');
    await review.waitFor();
    await app.screenshot("image-review-opened-from-side-chat");
    const box = await review.boundingBox();

    await browser.locator('[aria-label="Close media review"]').tap();
    await review.waitFor({ state: "hidden" });
    await sidePane.getByRole("textbox").waitFor();
    await app.screenshot("side-chat-after-closing-image");

    expect(box?.width ?? 0).toBeGreaterThan(1800);
  },
);
