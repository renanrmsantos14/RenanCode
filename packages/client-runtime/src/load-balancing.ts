import {
  resolveProjectProviderInstanceEnabled,
  type HostResourcesSnapshot,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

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
                ? resolveProjectProviderInstanceEnabled(
                    state.settings,
                    candidate.projectId,
                    provider.instanceId,
                  )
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

/** Callers supply only connected machines hosting the project and selected provider. */
export function chooseLoadBalancedEnvironment(
  candidates: ReadonlyArray<{
    environmentId: string;
    resources: HostResourcesSnapshot | null;
    /** Client receipt time avoids comparing clocks on different machines. */
    receivedAt?: number;
    weight: number;
  }>,
  now: number,
): string | null {
  let selected: string | null = null;
  let bestScore = 0;
  for (const { environmentId, resources, receivedAt, weight } of candidates) {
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
    const memoryAvailable = resources.availableMemoryBytes / resources.totalMemoryBytes;
    if (memoryAvailable <= 0.05) continue;
    const score = weight * resources.cpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
    if (score > bestScore) {
      selected = environmentId;
      bestScore = score;
    }
  }
  return selected;
}
