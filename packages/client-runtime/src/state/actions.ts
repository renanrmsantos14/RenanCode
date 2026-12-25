import type { ActionsRefreshEvent, ActionsStatus } from "@t3tools/contracts/actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type * as Persistence from "../platform/persistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Fallback while a run is going, for hosts without a webhook; the refreshes stream makes it prompt. */
const RUNS_REFRESH_INTERVAL_MS = 30_000;
const RUN_DETAIL_REFRESH_INTERVAL_MS = 15_000;

/** Whether a run, or a job, is still going and so worth polling. */
export const isActionsStatusActive = (status: ActionsStatus) =>
  status === "queued" || status === "in_progress" || status === "waiting";

const sameRepository = (
  event: ActionsRefreshEvent,
  ref: { readonly host: string; readonly repository: string },
) =>
  event.host.toLowerCase() === ref.host.toLowerCase() &&
  event.repository.toLowerCase() === ref.repository.toLowerCase();

/**
 * CI runs per environment: the runs list, one run with its jobs, a job's log tail, one step's log, a repository's workflows, and the
 * rerun and cancel commands. A query rereads when `refreshes` names its repository or run,
 * and polls only while a run is active; the UI mounts it only while the screen is visible.
 */
export function createActionsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const refreshes = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:actions:refreshes",
    tag: WS_METHODS.actionsSubscribeRefreshes,
  });
  // Changes only for an event `matches` accepts, so a query rereads only for its own runs.
  const signalFor = (
    environmentId: EnvironmentId,
    matches: (event: ActionsRefreshEvent) => boolean,
  ) => {
    let last: ActionsRefreshEvent | null = null;
    return Atom.make((get): unknown => {
      const event = Option.getOrUndefined(
        AsyncResult.value(get(refreshes({ environmentId, input: {} }))),
      );
      if (event !== undefined && event !== last && matches(event)) last = event;
      return last;
    });
  };
  return {
    runs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:runs",
      tag: WS_METHODS.actionsListRuns,
      refreshIntervalMs: RUNS_REFRESH_INTERVAL_MS,
      refreshWhile: (result) => result.runs.some((run) => isActionsStatusActive(run.status)),
      refreshTrigger: ({ environmentId, input }) =>
        signalFor(
          environmentId,
          (event) =>
            input.repositories === undefined ||
            input.repositories.some((ref) => sameRepository(event, ref)),
        ),
    }),
    runDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:run-detail",
      tag: WS_METHODS.actionsRunDetail,
      refreshIntervalMs: RUN_DETAIL_REFRESH_INTERVAL_MS,
      refreshWhile: (detail) => isActionsStatusActive(detail.run.status),
      refreshTrigger: ({ environmentId, input }) =>
        signalFor(
          environmentId,
          (event) =>
            sameRepository(event, input) &&
            (event.runId === undefined || event.runId === input.runId),
        ),
    }),
    jobLog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:job-log",
      tag: WS_METHODS.actionsJobLog,
    }),
    /**
     * One step's lines; `pending` until the job ends, so it polls until then. No refresh trigger:
     * a finished log never changes, and rereading it on every repository event would resend it.
     */
    stepLog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:step-log",
      tag: WS_METHODS.actionsStepLog,
      refreshIntervalMs: RUN_DETAIL_REFRESH_INTERVAL_MS,
      refreshWhile: (log) => log.state === "pending",
    }),
    workflows: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:actions:workflows",
      tag: WS_METHODS.actionsListWorkflows,
    }),
    refreshes,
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
