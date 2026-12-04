import {
  WS_METHODS,
  type ActionsRefreshEvent,
  type ActionsStatus,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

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
/** A burst of webhooks rereads a query once per this long, not once per event. */
const REFRESH_SIGNAL_MIN_MS = 3_000;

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
 * Changes only for an event `matches` accepts, and at most once per `REFRESH_SIGNAL_MIN_MS`:
 * an event inside the window waits for its end, so a burst of webhooks rereads a query once.
 */
export function createRefreshSignal(
  source: Atom.Atom<ActionsRefreshEvent | undefined>,
  matches: (event: ActionsRefreshEvent) => boolean,
): Atom.Atom<unknown> {
  let last: ActionsRefreshEvent | null = null;
  let pending: ActionsRefreshEvent | null = null;
  let emittedAt = Number.NEGATIVE_INFINITY;
  // @effect-diagnostics-next-line globalDate:off - Throttles by wall clock, outside an Effect runtime.
  const now = () => Date.now();
  const emit = () => {
    last = pending;
    pending = null;
    emittedAt = now();
    return last;
  };
  return Atom.make((get): unknown => {
    const event = get(source);
    if (event !== undefined && event !== last && matches(event)) pending = event;
    if (pending === null) return last;
    const wait = emittedAt + REFRESH_SIGNAL_MIN_MS - now();
    if (wait <= 0) return emit();
    // @effect-diagnostics-next-line globalTimers:off - A trailing edge outside an Effect runtime.
    const handle = setTimeout(() => {
      if (pending !== null) get.setSelf(emit());
    }, wait);
    get.addFinalizer(() => clearTimeout(handle));
    return last;
  });
}

/**
 * CI runs per environment: the runs list, one run with its jobs, a job's log tail, and the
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
  const signalFor = (
    environmentId: EnvironmentId,
    matches: (event: ActionsRefreshEvent) => boolean,
  ) =>
    createRefreshSignal(
      Atom.make((get) =>
        Option.getOrUndefined(AsyncResult.value(get(refreshes({ environmentId, input: {} })))),
      ),
      matches,
    );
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
