import {
  type ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { loadBalancingCandidateEnvironments } from "./load-balancing.ts";

const projectId = "project-a" as ProjectId;
const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const codexInstance = ProviderInstanceId.make("codex");

const provider = (overrides: Partial<ServerProvider> = {}) =>
  ({
    instanceId: codexInstance,
    driver: codex,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    availability: "available",
    ...overrides,
  }) as ServerProvider;

const select = (
  overrides: Partial<Parameters<typeof loadBalancingCandidateEnvironments<string>>[0]> = {},
) =>
  loadBalancingCandidateEnvironments<string>({
    candidates: [
      { environmentId: "a", projectId },
      { environmentId: "b", projectId },
    ],
    environmentState: () => ({ connected: true, settings: null }),
    weights: {},
    referencedContextEnvironmentIds: [],
    providersByEnvironment: new Map([
      ["a", [provider()]],
      ["b", [provider()]],
    ]),
    activeProviderInstanceId: null,
    selectedDriver: codex,
    ...overrides,
  });

describe("loadBalancingCandidateEnvironments", () => {
  it("keeps every ready machine and treats a missing weight as 50", () => {
    expect(select()).toEqual(["a", "b"]);
  });

  it("drops a machine with weight 0", () => {
    expect(select({ weights: { a: 0, b: 10 } })).toEqual(["b"]);
  });

  it("drops disconnected or unknown machines", () => {
    expect(
      select({
        environmentState: (id) => (id === "a" ? { connected: false, settings: null } : undefined),
      }),
    ).toEqual([]);
  });

  it("drops a machine without the selected provider ready", () => {
    expect(select({ selectedDriver: claude })).toEqual([]);
    expect(
      select({
        providersByEnvironment: new Map([
          ["a", [provider({ installed: false })]],
          ["b", [provider({ auth: { status: "unauthenticated" } as ServerProvider["auth"] })]],
        ]),
      }),
    ).toEqual([]);
  });

  it("matches the active provider instance when one is set", () => {
    expect(select({ activeProviderInstanceId: ProviderInstanceId.make("other") })).toEqual([]);
  });

  it("pins the task to the machine of a referenced thread context", () => {
    expect(select({ referencedContextEnvironmentIds: ["b"] })).toEqual(["b"]);
    expect(select({ referencedContextEnvironmentIds: ["a", "b"] })).toEqual([]);
  });
});
