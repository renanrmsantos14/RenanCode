import { describe, expect, it } from "vite-plus/test";

import {
  newTaskAutoEnvironmentOffered,
  resolveNewTaskDestination,
  resolveNewTaskEnvironmentSelection,
} from "./new-task-environment-routing";

describe("newTaskAutoEnvironmentOffered", () => {
  const base = {
    machineCount: 2,
    isScratch: false,
    loadBalancingEnabled: true,
    taskRoutingOffered: false,
  };

  it("offers balancing across two or more machines when enabled", () => {
    expect(newTaskAutoEnvironmentOffered(base)).toBe(true);
    expect(newTaskAutoEnvironmentOffered({ ...base, machineCount: 1 })).toBe(false);
    expect(newTaskAutoEnvironmentOffered({ ...base, loadBalancingEnabled: false })).toBe(false);
    expect(newTaskAutoEnvironmentOffered({ ...base, isScratch: true })).toBe(false);
  });

  it("offers cloud routing even with one machine", () => {
    expect(
      newTaskAutoEnvironmentOffered({
        ...base,
        machineCount: 1,
        loadBalancingEnabled: false,
        taskRoutingOffered: true,
      }),
    ).toBe(true);
  });
});

describe("resolveNewTaskEnvironmentSelection", () => {
  it("starts on Automatic only when it is offered", () => {
    expect(
      resolveNewTaskEnvironmentSelection({
        stored: null,
        autoOffered: true,
        claudeCloudAvailable: false,
      }),
    ).toBe("automatic");
    expect(
      resolveNewTaskEnvironmentSelection({
        stored: null,
        autoOffered: false,
        claudeCloudAvailable: true,
      }),
    ).toBe("machine");
  });

  it("keeps an explicit machine pick", () => {
    expect(
      resolveNewTaskEnvironmentSelection({
        stored: "machine",
        autoOffered: true,
        claudeCloudAvailable: true,
      }),
    ).toBe("machine");
  });

  it("drops choices the machine no longer offers", () => {
    expect(
      resolveNewTaskEnvironmentSelection({
        stored: "claude-cloud",
        autoOffered: true,
        claudeCloudAvailable: false,
      }),
    ).toBe("automatic");
    expect(
      resolveNewTaskEnvironmentSelection({
        stored: "automatic",
        autoOffered: false,
        claudeCloudAvailable: false,
      }),
    ).toBe("machine");
  });
});

describe("resolveNewTaskDestination", () => {
  const base = {
    selection: "automatic" as const,
    taskRoutingOffered: true,
    claudeProviderSelected: true,
    hasAttachments: false,
    hasThreadContexts: false,
    hasExistingWorktree: false,
  };

  it("sends a Claude cloud pick to the cloud", () => {
    expect(resolveNewTaskDestination({ ...base, selection: "claude-cloud" })).toEqual({
      kind: "cloud",
    });
    expect(
      resolveNewTaskDestination({
        ...base,
        selection: "claude-cloud",
        taskRoutingOffered: false,
        claudeProviderSelected: false,
      }),
    ).toEqual({ kind: "cloud" });
  });

  it("blocks a Claude cloud pick with attachments", () => {
    expect(
      resolveNewTaskDestination({ ...base, selection: "claude-cloud", hasAttachments: true }),
    ).toEqual({ kind: "blocked", reason: "attachments" });
  });

  it("asks for a placement when Automatic may route to the cloud", () => {
    expect(resolveNewTaskDestination(base)).toEqual({ kind: "suggest-placement" });
  });

  it("keeps Automatic on a machine when cloud routing cannot apply", () => {
    for (const patch of [
      { taskRoutingOffered: false },
      { claudeProviderSelected: false },
      { hasAttachments: true },
      { hasThreadContexts: true },
      { hasExistingWorktree: true },
    ]) {
      expect(resolveNewTaskDestination({ ...base, ...patch })).toEqual({ kind: "machine" });
    }
  });

  it("keeps a machine pick on that machine", () => {
    expect(resolveNewTaskDestination({ ...base, selection: "machine" })).toEqual({
      kind: "machine",
    });
  });
});
