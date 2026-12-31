import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { HostPressure, HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveReportedProviderEnabled, type ServerSettings } from "@t3tools/contracts/settings";

export const DEFAULT_LOAD_BALANCING_WEIGHT = 50;

type CandidateProvider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "enabled" | "installed" | "status" | "auth" | "availability"
>;

/** Machines that can run a new task on the selected provider, before resource scoring. */
export function loadBalancingCandidateEnvironments<Id extends string>(input: {
  readonly candidates: ReadonlyArray<{
    readonly environmentId: Id;
    readonly projectId: ProjectId | null;
  }>;
  readonly environmentState: (environmentId: Id) =>
    | {
        readonly connected: boolean;
        readonly settings: Pick<
          ServerSettings,
          "providerInstances" | "projectSettingsOverrides"
        > | null;
      }
    | undefined;
  readonly weights: Readonly<Record<string, number>>;
  /** A thread context lives on one machine, so referencing one pins the task there. */
  readonly referencedContextEnvironmentIds: ReadonlyArray<string>;
  readonly providersByEnvironment: ReadonlyMap<Id, ReadonlyArray<CandidateProvider>>;
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly selectedDriver: ProviderDriverKind;
}): Id[] {
  return input.candidates
    .filter((candidate) => {
      const state = input.environmentState(candidate.environmentId);
      return (
        state?.connected === true &&
        (input.weights[candidate.environmentId] ?? DEFAULT_LOAD_BALANCING_WEIGHT) > 0 &&
        input.referencedContextEnvironmentIds.every((id) => id === candidate.environmentId) &&
        input.providersByEnvironment
          .get(candidate.environmentId)
          ?.some(
            (provider) =>
              (input.activeProviderInstanceId === null ||
                provider.instanceId === input.activeProviderInstanceId) &&
              provider.driver === input.selectedDriver &&
              (state.settings
                ? resolveReportedProviderEnabled(state.settings, candidate.projectId, provider)
                : provider.enabled) &&
              provider.installed &&
              provider.status !== "error" &&
              provider.auth.status !== "unauthenticated" &&
              provider.availability !== "unavailable",
          ) === true
      );
    })
    .map((candidate) => candidate.environmentId);
}

/** Memory, I/O and disk pressure stall turns; CPU only slows them. */
export function isHostOverloaded(pressure: HostPressure | null | undefined): boolean {
  return pressure?.memory === "severe" || pressure?.io === "severe" || pressure?.disk === "severe";
}

/**
 * Callers supply only connected machines hosting the project and selected provider.
 * `eligibleCount` is how many of them had fresh, usable resources to compete.
 */
export function chooseLoadBalancedEnvironmentWithReason(
  candidates: ReadonlyArray<{
    environmentId: string;
    resources: HostResourcesSnapshot | null;
    /** A machine already starved of memory, I/O or disk cannot take more work, whatever its CPU. */
    pressure?: HostPressure | null;
    /** Client receipt time avoids comparing clocks on different machines. */
    receivedAt?: number;
    weight: number;
    /** The environment descriptor's `alwaysOn`. */
    alwaysOn?: boolean | undefined;
  }>,
  now: number,
): { readonly environmentId: string; readonly eligibleCount: number } | null {
  let selected: string | null = null;
  let bestScore = 0;
  let eligibleCount = 0;
  // A machine that is often offline can leave in the middle of the work it is given.
  let selectedStays = false;
  for (const { environmentId, resources, pressure, receivedAt, weight, alwaysOn } of candidates) {
    if (isHostOverloaded(pressure)) continue;
    const sampledAt = receivedAt ?? resources?.sampledAt ?? 0;
    if (
      !resources ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      now - sampledAt > 15_000 ||
      sampledAt > now + 5_000 ||
      resources.cpuUtilization === null ||
      resources.cpuUtilization >= 0.95 ||
      resources.totalMemoryBytes <= 0 ||
      resources.cpuCount <= 0
    ) {
      continue;
    }
    if (resources.availableMemoryBytes <= resources.totalMemoryBytes * 0.05) continue;
    // Free memory in GiB, on a log scale so a large machine's memory cannot outweigh a busy CPU.
    const memoryAvailable = Math.log1p(resources.availableMemoryBytes / 1024 ** 3);
    // Above linear so a preferred machine keeps winning over a larger idle one.
    const score =
      weight ** 1.5 * resources.cpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
    eligibleCount += 1;
    const stays = alwaysOn !== false;
    if (stays === selectedStays ? score > bestScore : stays) {
      selected = environmentId;
      bestScore = score;
      selectedStays = stays;
    }
  }
  return selected === null ? null : { environmentId: selected, eligibleCount };
}

export function chooseLoadBalancedEnvironment(
  candidates: Parameters<typeof chooseLoadBalancedEnvironmentWithReason>[0],
  now: number,
): string | null {
  return chooseLoadBalancedEnvironmentWithReason(candidates, now)?.environmentId ?? null;
}
