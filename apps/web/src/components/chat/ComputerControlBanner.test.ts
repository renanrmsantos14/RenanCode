import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  COMPUTER_CONTROL_WINDOW_MS,
  isComputerControlActive,
  lastComputerUseMs,
} from "./ComputerControlBanner";

const at = (ms: number) => DateTime.makeUnsafe(ms);

function toolRow(
  toolName: string,
  status: ThreadStructureTurnItem["status"],
  completedMs: number | null,
): { readonly item: ThreadStructureTurnItem } {
  return {
    item: {
      type: "dynamic_tool",
      toolName,
      status,
      input: {},
      completedAt: completedMs === null ? null : at(completedMs),
      updatedAt: at(completedMs ?? 0),
    } as unknown as ThreadStructureTurnItem,
  };
}

describe("lastComputerUseMs", () => {
  it("takes the latest computer_* call and ignores other tools", () => {
    expect(
      lastComputerUseMs([
        toolRow("mcp__t3-code__computer_click", "completed", 1_000),
        toolRow("mcp__t3-code__computer_screenshot", "completed", 5_000),
        toolRow("mcp__t3-code__device_screenshot", "completed", 9_000),
      ]),
    ).toBe(5_000);
  });

  it("counts a running call from its last update, so a stuck call does not pin the banner", () => {
    const row = toolRow("mcp__t3-code__computer_type", "running", null);
    expect(lastComputerUseMs([row])).toBe(0);
  });

  it("is null when the thread never used the screen", () => {
    expect(lastComputerUseMs([toolRow("mcp__t3-code__preview_open", "completed", 1)])).toBeNull();
  });
});

describe("isComputerControlActive", () => {
  it("stays on for the window after the last call", () => {
    expect(isComputerControlActive(10_000, 10_000 + COMPUTER_CONTROL_WINDOW_MS - 1)).toBe(true);
    expect(isComputerControlActive(10_000, 10_000 + COMPUTER_CONTROL_WINDOW_MS)).toBe(false);
    expect(isComputerControlActive(null, 0)).toBe(false);
  });
});
