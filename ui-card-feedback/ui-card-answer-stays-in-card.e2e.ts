// @effect-diagnostics nodeBuiltinImport:off -- Seed a local recording for the dev Replay agent.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const CARDS = {
  actions: {
    id: "mergeask",
    kind: "actions",
    title: "PR #370 is ready. Merge it now?",
    actions: [{ label: "Merge", primary: true }, { label: "Wait" }],
  },
  choice: {
    id: "regionpick",
    kind: "choice",
    title: "Which region should I deploy to?",
    options: [
      { label: "North", description: "Closest to most users" },
      { label: "South" },
      { label: "East" },
    ],
  },
  checklist: {
    id: "checksrun",
    kind: "checklist",
    title: "Which checks should run before release?",
    items: [{ label: "Unit tests", checked: true }, { label: "Lint" }, { label: "E2E" }],
  },
  form: {
    id: "releaseform",
    kind: "form",
    title: "Release details",
    fields: [
      { label: "Release name", type: "text", required: true },
      { label: "Build number", type: "number" },
      { label: "Channel", type: "select", options: ["Beta", "Stable"], initial: "Beta" },
    ],
  },
  failing: {
    id: "notesfail",
    kind: "choice",
    title: "Where should the release notes go?",
    options: [{ label: "Changelog" }, { label: "Blog" }],
  },
  queued: {
    id: "queuepick",
    kind: "choice",
    title: "Announce the release where?",
    options: [{ label: "Email" }, { label: "Chat" }],
  },
} as const;

const update = (value: object, afterMs?: number) => ({
  type: "emit_inbound",
  ...(afterMs === undefined ? {} : { afterMs }),
  frame: {
    kind: "notification",
    method: "session/update",
    params: { sessionId: "<session-id>", update: value },
  },
});
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const card = (value: { readonly id: string }) =>
  update({
    sessionUpdate: "tool_call",
    toolCallId: value.id,
    kind: "other",
    title: "ui_card",
    status: "completed",
    rawInput: value,
    rawOutput: { structuredContent: { t3UiCard: value } },
    _meta: { serverId: "t3-code", toolName: "ui_card" },
  });
const turn = (...frames: ReadonlyArray<object>) => [
  { type: "expect_outbound", frame: { kind: "request", method: "session/prompt" } },
  ...frames,
  {
    type: "emit_inbound",
    frame: { kind: "response", method: "session/prompt", result: { stopReason: "end_turn" } },
  },
];
// Keeps the last turn running long enough to queue an answer behind it.
const busy = Array.from({ length: 12 }, () =>
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking… " } }, 2_000),
);

const transcript = [
  ...turn(say("First a decision on the PR."), card(CARDS.actions)),
  ...turn(say("Merged."), card(CARDS.choice)),
  ...turn(say("Region noted."), card(CARDS.checklist)),
  ...turn(say("Checks noted."), card(CARDS.form)),
  ...turn(say("Release noted."), card(CARDS.failing)),
  ...turn(say("Notes noted."), card(CARDS.queued), ...busy, say("Done checking.")),
]
  .map((entry) => JSON.stringify(entry))
  .join("\n");

test(
  "Answering an interactive card confirms it in the card instead of posting a message",
  WEB,
  async ({ t3, app, screen, browser }) => {
    // Fails the first answer to the failing card after a short hold, like a dropped connection.
    await browser.addInitScript(() => {
      const send = WebSocket.prototype.send;
      let failed = false;
      WebSocket.prototype.send = function (data) {
        if (!failed && typeof data === "string" && data.includes("[card:notesfail]")) {
          const request = [JSON.parse(data)].flat().find((entry) => entry?._tag === "Request");
          if (request !== undefined) {
            failed = true;
            setTimeout(() => {
              const exit = {
                _tag: "Exit",
                requestId: request.id,
                exit: { _tag: "Failure", cause: [{ _tag: "Die", defect: "Connection lost" }] },
              };
              this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(exit) }));
            }, 1_500);
            return;
          }
        }
        return send.call(this, data);
      };
    });

    const replayAgent = await NodeFSP.readFile(
      new URL("../../apps/server/scripts/dev-replay-agent.ts", import.meta.url),
      "utf8",
    );
    const project = await t3.project("demo", {
      "replay/dev-replay-agent.ts": replayAgent,
      "replay/dev-replay/showcase_transcript.ndjson": transcript,
    });
    const instanceId = ProviderInstanceId.make("scenario-ui-card-agent");
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        yield* client["server.updateSettings"]({
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId,
            instance: {
              driver: ProviderDriverKind.make("acpRegistry"),
              displayName: "UI card fixture",
              enabled: true,
              config: {
                source: "local",
                commandPath: process.execPath,
                commandArgs: [NodePath.join(project, "replay/dev-replay-agent.ts")],
              },
            },
          },
        });
      }).pipe(Effect.scoped),
    );
    const { cli } = makeState(T3_HOME);
    const started = await runPromise(
      cli([
        "thread",
        "start",
        project,
        "Help me ship the release.",
        "--title",
        "Release with cards",
        "--provider",
        instanceId,
        "--model",
        "default",
        "--wait",
        "--json",
      ]),
    );
    const { threadId } = JSON.parse(started.stdout) as { threadId: string };
    await t3.open({ threadId });

    const sent = screen.getByRole("status").filter({ hasText: "Answer sent" });
    const summaryOf = (title: string, answer: string) =>
      browser.locator(
        `section:has(h3:text-is(${JSON.stringify(title)})) p:text-is(${JSON.stringify(answer)})`,
      );
    // The answer's own text (`South · Which region…`, `Release name: …`) would only be in a bubble.
    const noBubbleOrTag = async (answerText: string) => {
      await expect(screen.getByText(answerText, { exact: false })).toHaveCount(0);
      await expect(screen.getByText("[card:", { exact: false })).toHaveCount(0);
    };

    // actions
    await screen.getByRole("button", "Merge", { exact: true }).waitFor({ timeout: 60_000 });
    await app.screenshot("1-actions-open");
    await screen.getByRole("button", "Merge", { exact: true }).tap();
    await sent.waitFor();
    await app.screenshot("2-actions-answer-sent");
    await summaryOf(CARDS.actions.title, "Merge").waitFor();
    await screen.getByText("Merged.", { exact: true }).waitFor({ timeout: 30_000 });
    await app.screenshot("2-actions-summary");
    await noBubbleOrTag("Merge · PR #370");

    // choice
    await screen.getByRole("radio", /^South/).tap();
    await app.screenshot("1-choice-open");
    await screen.getByRole("button", "Send", { exact: true }).tap();
    await sent.waitFor();
    await app.screenshot("2-choice-answer-sent");
    await summaryOf(CARDS.choice.title, "South").waitFor();
    await screen.getByText("Region noted.", { exact: true }).waitFor({ timeout: 30_000 });
    await app.screenshot("2-choice-summary");
    await noBubbleOrTag("South · Which region");
    await screen.getByRole("button", "Show details", { exact: true }).nth(1).tap();
    await app.screenshot("3-choice-details");
    await screen.getByRole("button", "Hide details", { exact: true }).tap();
    await expect(screen.getByRole("button", "Hide details", { exact: true })).toHaveCount(0);

    // checklist
    await screen.getByRole("checkbox", /^E2E/).tap();
    await app.screenshot("1-checklist-open");
    await screen.getByRole("button", /^Send 2 items/).tap();
    await sent.waitFor();
    await app.screenshot("2-checklist-answer-sent");
    await summaryOf(CARDS.checklist.title, "Unit tests, E2E").waitFor();
    await screen.getByText("Checks noted.", { exact: true }).waitFor({ timeout: 30_000 });
    await app.screenshot("2-checklist-summary");
    await noBubbleOrTag("- E2E");

    // form
    await screen.getByLabel(/^Release name/).fill("Spring release");
    await screen.getByLabel(/^Build number/).fill("42");
    await app.screenshot("1-form-open");
    await screen.getByRole("button", "Send", { exact: true }).tap();
    await sent.waitFor();
    await app.screenshot("2-form-answer-sent");
    await summaryOf(CARDS.form.title, "Spring release · 42 · Beta").waitFor();
    await screen.getByText("Release noted.", { exact: true }).waitFor({ timeout: 30_000 });
    await app.screenshot("2-form-summary");
    await noBubbleOrTag("Release name: Spring release");
    await screen.getByRole("button", "Show details", { exact: true }).last().tap();
    await app.screenshot("3-form-details");
    await screen.getByRole("button", "Hide details", { exact: true }).tap();

    // reload keeps the summaries
    await browser.reload();
    await summaryOf(CARDS.form.title, "Spring release · 42 · Beta").waitFor({ timeout: 30_000 });
    await summaryOf(CARDS.actions.title, "Merge").waitFor();
    await app.screenshot("4-after-reload");
    await noBubbleOrTag("Release name: Spring release");

    // failure keeps the pick and offers a retry
    await screen.getByRole("radio", /^Blog/).tap();
    await screen.getByRole("button", "Send", { exact: true }).tap();
    await screen.getByRole("button", "Sending…", { exact: true }).waitFor();
    await app.screenshot("5-failing-sending");
    await screen.getByRole("alert").filter({ hasText: "Couldn't send your answer" }).waitFor();
    await expect(screen.getByRole("radio", /^Blog/)).toHaveAttribute("aria-checked", "true");
    await app.screenshot("5-failing-error-in-card");
    await screen.getByRole("button", "Send", { exact: true }).tap();
    await sent.waitFor();
    await summaryOf(CARDS.failing.title, "Blog").waitFor();
    await screen.getByText("Notes noted.", { exact: true }).waitFor({ timeout: 30_000 });
    await noBubbleOrTag("Blog · Where should");

    // a queued answer shows the summary; removing it reopens the card
    await screen.getByRole("radio", /^Chat/).tap();
    await screen.getByRole("button", "Send", { exact: true }).tap();
    await summaryOf(CARDS.queued.title, "Chat").waitFor();
    await app.screenshot("6-queued-summary");
    await expect(screen.getByText("[card:", { exact: false })).toHaveCount(0);
    await screen.getByRole("button", "Remove queued message").first().tap();
    await screen.getByRole("radio", /^Chat/).waitFor();
    await expect(summaryOf(CARDS.queued.title, "Chat")).toHaveCount(0);
    await app.screenshot("6-queue-removed-card-reopens");
  },
);
