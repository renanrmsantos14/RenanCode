import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { WasteReceiptRules } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { deriveWasteReceipt } from "./wasteReceipt.ts";

const decodeRules = Schema.decodeSync(WasteReceiptRules);
const rules = decodeRules({});
let ordinal = 0;

function base(id: string) {
  ordinal += 1;
  return {
    id: TurnItemId.make(id),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-30T00:00:00.000Z"),
  };
}

function tool(toolName: string, input: unknown, outputBytes?: number): OrchestrationV2TurnItem {
  return {
    ...base(`tool-${ordinal}`),
    type: "dynamic_tool",
    toolName,
    input,
    ...(outputBytes === undefined ? {} : { outputOmitted: true, outputBytes }),
  };
}

function command(input: string, outputBytes?: number): OrchestrationV2TurnItem {
  return {
    ...base(`command-${ordinal}`),
    type: "command_execution",
    input,
    ...(outputBytes === undefined ? {} : { outputOmitted: true, outputBytes }),
  };
}

function edit(): OrchestrationV2TurnItem {
  return { ...base(`edit-${ordinal}`), type: "file_change", fileName: "/repo/App.tsx" };
}

describe("deriveWasteReceipt", () => {
  it("flags the same file and range read three times, not different ranges", () => {
    const read = () => tool("Read", { file_path: "/repo/App.tsx" });
    const items = [
      read(),
      read(),
      read(),
      tool("Read", { file_path: "/repo/big.ts", offset: 1, limit: 50 }),
      tool("Read", { file_path: "/repo/big.ts", offset: 51, limit: 50 }),
      tool("Read", { file_path: "/repo/big.ts", offset: 101, limit: 50 }),
      edit(),
    ];
    expect(deriveWasteReceipt({ items, model: "claude-sonnet-5-5", rules })).toEqual([
      { kind: "repeated-read", target: "/repo/App.tsx", count: 3 },
    ]);
  });

  it("does not count a read after an edit of the same file as repeated", () => {
    const read = () => tool("Read", { file_path: "/repo/App.tsx" });
    const editTool = () => tool("Edit", { file_path: "repo/App.tsx", old_string: "a" });
    expect(
      deriveWasteReceipt({
        items: [read(), edit(), read(), editTool(), read(), edit()],
        model: null,
        rules,
      }),
    ).toEqual([]);
    expect(
      deriveWasteReceipt({ items: [read(), read(), read(), edit(), read()], model: null, rules }),
    ).toEqual([{ kind: "repeated-read", target: "/repo/App.tsx", count: 3 }]);
  });

  it("counts identical shell reads as repeated reads", () => {
    const items = [
      command("cat src/a.ts"),
      command("cat src/a.ts"),
      command("cat src/a.ts"),
      edit(),
    ];
    expect(deriveWasteReceipt({ items, model: null, rules })).toEqual([
      { kind: "repeated-read", target: "cat src/a.ts", count: 3 },
    ]);
  });

  it("flags large output and says whether it was already filtered", () => {
    const items = [
      command("pnpm test", 48 * 1024),
      command("pnpm test | tail -40", 40 * 1024),
      command("ls", 1024),
      tool("Read", { file_path: "/repo/huge.json" }, 64 * 1024),
      { ...tool("Read", { file_path: "/repo/shot.png" }, 900 * 1024), outputHasImage: true },
      edit(),
    ] as OrchestrationV2TurnItem[];
    expect(deriveWasteReceipt({ items, model: null, rules })).toEqual([
      { kind: "large-output", target: "pnpm test", bytes: 48 * 1024, filtered: false },
      { kind: "large-output", target: "pnpm test | tail -40", bytes: 40 * 1024, filtered: true },
      { kind: "large-output", target: "Read /repo/huge.json", bytes: 64 * 1024, filtered: false },
    ]);
  });

  it("flags a search subagent run on a heavy model, including the inherited one", () => {
    const items = [
      tool("Agent", { subagent_type: "Explore", prompt: "find x" }),
      tool("Agent", { subagent_type: "Explore", prompt: "find x again" }),
      tool("Agent", { subagent_type: "Explore", model: "haiku", prompt: "find y" }),
      tool("Agent", { subagent_type: "general-purpose", prompt: "build z" }),
      edit(),
    ];
    expect(deriveWasteReceipt({ items, model: "claude-opus-5-5", rules })).toEqual([
      { kind: "heavy-model-subagent", model: "claude-opus-5-5", subagent: "Explore" },
    ]);
  });

  it("flags a heavy-model turn that only read and searched", () => {
    const items = [
      tool("Grep", { pattern: "x" }),
      tool("Glob", { pattern: "*.ts" }),
      tool("Read", { file_path: "/a" }),
      tool("Read", { file_path: "/b" }),
      command("rg -n foo src"),
    ];
    expect(deriveWasteReceipt({ items, model: "claude-opus-5-5", rules })).toEqual([
      { kind: "heavy-model-search", model: "claude-opus-5-5", tools: 5 },
    ]);
    expect(deriveWasteReceipt({ items, model: "claude-haiku-5-5", rules })).toEqual([]);
    expect(
      deriveWasteReceipt({ items: [...items, edit()], model: "claude-opus-5-5", rules }),
    ).toEqual([]);
  });

  it("follows edited thresholds and the off switch", () => {
    const items = [tool("Read", { file_path: "/a" }), tool("Read", { file_path: "/a" })];
    const strict = decodeRules({ repeatedReads: 2 });
    expect(deriveWasteReceipt({ items, model: null, rules })).toEqual([]);
    expect(deriveWasteReceipt({ items, model: null, rules: strict })).toEqual([
      { kind: "repeated-read", target: "/a", count: 2 },
    ]);
    expect(
      deriveWasteReceipt({ items, model: null, rules: { ...strict, enabled: false } }),
    ).toEqual([]);
  });
});
