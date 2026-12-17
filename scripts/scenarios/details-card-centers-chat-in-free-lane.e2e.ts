/// <reference lib="dom" />
// oxlint-disable effecttsgo/node-builtin-import -- The scenario logs measured gaps for the PR proof.
import * as NodeFS from "node:fs";

import { test, WEB } from "./t3.ts";

const LOG = process.env.DETAILS_LANE_LOG;

test(
  "Open details card leaves the chat centered in the free lane",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({
      project,
      title: "Details lane",
      messages: [
        "Summarize the project layout in a few lines.",
        "Now list the main entry points of the web app and what each one does.",
      ],
    });
    await browser.setViewport({ width: 1920, height: 1080 });
    await t3.open(thread);
    const toggle = screen.getByRole("button", "Toggle thread details panel", { exact: true });
    await toggle.waitFor({ timeout: 120_000 });
    const card = browser.locator("[data-thread-details-card]").first();
    // Waits for the card's open/close transition so the measured layout is the resting one.
    const settle = () =>
      browser.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)).then(
          () => null,
        ),
      );
    const ensureOpen = async () => {
      if ((await card.count()) === 0) await toggle.tap();
      await card.waitFor();
      await settle();
    };
    const measure = async (label: string) => {
      const gaps = await browser.evaluate(() => {
        const rect = (selector: string) =>
          document.querySelector(selector)?.getBoundingClientRect() ?? null;
        const canvas = rect("[data-chat-canvas]");
        const details = rect("[data-thread-details-card]");
        const composer = rect("[data-chat-composer-main-surface]");
        const rows = [...document.querySelectorAll("[data-chat-canvas] [data-timeline-row-kind]")]
          .map((row) => row.getBoundingClientRect())
          .filter((box) => box.width > 0);
        const chat = rows.length
          ? {
              left: Math.min(...rows.map((box) => box.left)),
              right: Math.max(...rows.map((box) => box.right)),
            }
          : null;
        const gap = (box: { left: number; right: number } | null) =>
          canvas && box
            ? {
                left: Math.round(box.left - canvas.left),
                right: Math.round((details ? details.left : canvas.right) - box.right),
              }
            : null;
        return {
          viewport: window.innerWidth,
          canvas: canvas && { left: Math.round(canvas.left), right: Math.round(canvas.right) },
          card: details && { left: Math.round(details.left), width: Math.round(details.width) },
          composer: gap(composer),
          chat: gap(chat),
        };
      });
      if (LOG) {
        NodeFS.appendFileSync(
          LOG,
          `${JSON.stringify({ app: process.env.T3_SCENARIO_APP_DIR, label, ...gaps })}\n`,
        );
      }
    };

    await ensureOpen();
    await measure("1920-open");
    await app.screenshot("1920-card-open");

    await toggle.tap();
    await card.waitFor({ state: "detached" });
    await settle();
    await measure("1920-closed");
    await app.screenshot("1920-card-closed");
    await toggle.tap();
    await ensureOpen();
    await app.screenshot("1920-card-reopened");

    await browser.setViewport({ width: 1300, height: 1080 });
    await ensureOpen();
    await measure("1300-open");
    await app.screenshot("1300-card-open");
  },
);
