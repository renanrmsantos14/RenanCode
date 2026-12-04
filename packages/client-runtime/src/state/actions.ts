import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type * as Persistence from "../platform/persistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Query refresh while a run is still going; the refreshes stream makes it prompt, this is the floor. */
const RUNS_REFRESH_INTERVAL_MS = 30_000;

/**
 * CI runs per environment: the runs list, one run with its jobs, a job's log tail, and the
 * rerun and cancel commands. A client re-reads a query when `refreshes` names its repository.
 */
export function createActionsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  return {
    runs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:runs",
      tag: WS_METHODS.actionsListRuns,
      refreshIntervalMs: RUNS_REFRESH_INTERVAL_MS,
    }),
    runDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:run-detail",
      tag: WS_METHODS.actionsRunDetail,
      refreshIntervalMs: RUNS_REFRESH_INTERVAL_MS,
    }),
    jobLog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:job-log",
      tag: WS_METHODS.actionsJobLog,
    }),
    refreshes: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:actions:refreshes",
      tag: WS_METHODS.actionsSubscribeRefreshes,
    }),
    rerun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:actions:rerun",
      tag: WS_METHODS.actionsRerun,
      scheduler: commandScheduler,
    }),
    cancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:actions:cancel",
      tag: WS_METHODS.actionsCancel,
      scheduler: commandScheduler,
    }),
  };
}
