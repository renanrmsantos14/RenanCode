import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";

const runWaste = vi.hoisted(() => ({
  value: null as { items: unknown[]; model: string | null } | null,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readRunWasteInput: (() => runWaste.value) as never,
}));
// The real hook subscribes to the environment connection, which retries discovery forever here.
vi.mock(import("~/hooks/useSettings"), async (original) => {
  const { DEFAULT_UNIFIED_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    ...(await original()),
    useEnvironmentSettings: ((_environmentId: unknown, selector: (settings: unknown) => unknown) =>
      selector(DEFAULT_UNIFIED_SETTINGS)) as never,
  };
});

import { WasteReceipt } from "./WasteReceipt";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const runId = RunId.make("run");
let ordinal = 0;

function tool(toolName: string, input: unknown, outputBytes?: number): OrchestrationV2TurnItem {
  ordinal += 1;
  return {
    id: TurnItemId.make(`tool-${ordinal}`),
    threadId: threadRef.threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-30T00:00:00.000Z"),
    type: "dynamic_tool",
    toolName,
    input,
    ...(outputBytes === undefined ? {} : { outputOmitted: true, outputBytes }),
  };
}

const wastefulRun = [
  tool("Read", { file_path: "apps/web/src/App.tsx" }),
  tool("Read", { file_path: "apps/web/src/App.tsx" }),
  tool("Read", { file_path: "apps/web/src/App.tsx" }),
  tool("Read", { file_path: "logs/server.log" }, 48 * 1024),
  tool("Agent", { subagent_type: "Explore", prompt: "find the router" }),
];

const renderUnderResponse = () =>
  render(
    <div className="w-[380px] bg-background p-4 text-sm text-foreground">
      <p>The router now loads the settings page lazily.</p>
      <WasteReceipt threadRef={threadRef} runId={runId} />
    </div>,
    { router: false },
  );

describe("WasteReceipt", () => {
  it("shows nothing for a run without waste", async () => {
    runWaste.value = { items: [tool("Read", { file_path: "a.ts" })], model: "claude-opus-5-5" };
    await using screen = await renderUnderResponse();
    await expect
      .element(screen.getByText("The router now loads the settings page lazily."))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Waste receipt");
  });

  it("collapses findings into one line that opens to where and why", async () => {
    runWaste.value = { items: wastefulRun, model: "claude-opus-5-5" };
    await using screen = await renderUnderResponse();
    const trigger = screen.getByRole("button", { name: "Waste receipt: 3 findings" });
    await expect.element(trigger).toBeVisible();
    expect(screen.container.textContent).not.toContain("3 times");

    await userEvent.click(trigger);
    await expect.element(screen.getByRole("list")).toBeVisible();
    expect(screen.container.textContent).toContain("48.0 KB of output from");
    expect(screen.container.textContent).toContain("Read apps/web/src/App.tsx 3 times");
    expect(screen.container.textContent).toContain("ran the Explore search subagent");
  });
});
