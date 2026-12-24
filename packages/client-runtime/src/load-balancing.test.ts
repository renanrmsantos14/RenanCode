import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  CALM_HOST_PRESSURE,
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  chooseLoadBalancedEnvironmentWithReason,
  loadBalancingCandidateEnvironments,
} from "./load-balancing.ts";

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

describe("chooseLoadBalancedEnvironmentWithReason", () => {
  const now = 100_000;
  const resources = (cpuUtilization: number) =>
    ({
      sampledAt: now,
      cpuUtilization,
      cpuCount: 8,
      totalMemoryBytes: 16_000,
      availableMemoryBytes: 8_000,
    }) as HostResourcesSnapshot;
  const pressure = (overrides: Partial<HostPressure>): HostPressure => ({
    ...CALM_HOST_PRESSURE,
    ...overrides,
  });
  const choose = (aPressure: HostPressure | null = null) =>
    chooseLoadBalancedEnvironmentWithReason(
      [
        { environmentId: "a", resources: resources(0.1), pressure: aPressure, weight: 50 },
        { environmentId: "b", resources: resources(0.8), weight: 50 },
      ],
      now,
    );

  it("prefers the machine with more free CPU when there is no pressure", () => {
    expect(choose()).toEqual({ environmentId: "a", eligibleCount: 2 });
    expect(choose(null)).toEqual({ environmentId: "a", eligibleCount: 2 });
    expect(choose(CALM_HOST_PRESSURE)).toEqual({ environmentId: "a", eligibleCount: 2 });
  });

  it("drops a machine under severe memory pressure despite free CPU", () => {
    expect(choose(pressure({ memory: "severe" }))).toEqual({
      environmentId: "b",
      eligibleCount: 1,
    });
  });

  it("drops a machine under severe I/O pressure despite free CPU", () => {
    expect(choose(pressure({ io: "severe" }))).toEqual({ environmentId: "b", eligibleCount: 1 });
  });

  it("drops a machine under severe disk pressure", () => {
    expect(choose(pressure({ disk: "severe" }))).toEqual({ environmentId: "b", eligibleCount: 1 });
  });

  it("keeps a machine that is only under elevated pressure or severe CPU", () => {
    expect(choose(pressure({ memory: "elevated", io: "elevated", disk: "elevated" }))).toEqual({
      environmentId: "a",
      eligibleCount: 2,
    });
    expect(choose(pressure({ cpu: "severe" }))).toEqual({ environmentId: "a", eligibleCount: 2 });
  });

  it("returns null when every machine is under severe pressure", () => {
    expect(
      chooseLoadBalancedEnvironmentWithReason(
        [
          {
            environmentId: "a",
            resources: resources(0.1),
            pressure: pressure({ memory: "severe" }),
            weight: 50,
          },
          {
            environmentId: "b",
            resources: resources(0.1),
            pressure: pressure({ io: "severe" }),
            weight: 50,
          },
        ],
        now,
      ),
    ).toBeNull();
  });
});
