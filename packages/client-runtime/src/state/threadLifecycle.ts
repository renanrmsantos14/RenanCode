import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type {
  PendingThreadTriage,
  PendingThreadTriages,
} from "../platform/threadTriageOutboxStore.ts";
import {
  isBranchPullRequestLinkedElsewhere,
  shareBranchPullRequestLinks,
} from "../threadPullRequests.ts";
import { arrayElementsEqual, parseThreadKey, threadKey } from "./entities.ts";
import { type AtomCommand, provideAtomRuntime } from "./runtime.ts";
import type { EnvironmentThreadState } from "./threadState.ts";
import { getShellArrayReplacementIndex, replaceShellArrayAt } from "./shellReducer.ts";
import {
  applyPendingThreadUpdates,
  type PendingThreadUpdate,
  pendingThreadIds,
  ThreadCommandQueue,
  type ThreadShellUpdate,
} from "./threadCommandQueue.ts";
import { applyQueuedTriages, queuedThreadIds } from "./threadTriageOutbox.ts";

type Target<Input> = { readonly environmentId: EnvironmentId; readonly input: Input };

const EMPTY_PENDING: ReadonlyArray<PendingThreadUpdate> = [];
const EMPTY_QUEUED: PendingThreadTriages = [];

type Threads = OrchestrationV2ShellSnapshot["threads"];
type Thread = Threads[number];
type Filtered = { readonly source: Threads; readonly threads: Threads };
const releasedThreads = new WeakMap<Threads, Threads>();
const releasedRows = new WeakMap<Thread, Thread>();

function released(thread: Thread) {
  let row = releasedRows.get(thread);
  if (!row) releasedRows.set(thread, (row = { ...thread, branchPullRequest: null }));
  return row;
}

// Every input of the filter, for this row and for the links index the other rows read.
const sameLinkInputs = (left: Thread, right: Thread) =>
  left.id === right.id &&
  left.projectId === right.projectId &&
  left.worktreePath === right.worktreePath &&
  left.branchPullRequest === right.branchPullRequest &&
  left.pullRequests === right.pullRequests &&
  left.linkedPullRequest === right.linkedPullRequest;

/**
 * A streamed patch that replaced one row without touching its links keeps every row's result,
 * so only that slot of the previous result changes, and the replacement stays visible downstream.
 */
function replacedRow(previous: Filtered, source: Threads): Threads | undefined {
  const index = getShellArrayReplacementIndex(previous.source, source);
  if (index === undefined) return undefined;
  const before = previous.source[index];
  const thread = source[index];
  if (before === undefined || thread === undefined || !sameLinkInputs(before, thread)) {
    return undefined;
  }
  shareBranchPullRequestLinks(previous.source, source);
  if (previous.threads === previous.source) return source;
  const suppressed = previous.threads[index] !== before;
  const threads = replaceShellArrayAt(
    previous.threads,
    index,
    suppressed ? released(thread) : thread,
  );
  shareBranchPullRequestLinks(source, threads);
  return threads;
}

/** Drops each branch pull request that another thread on the same shared checkout linked. */
function withoutBranchPullRequestsLinkedElsewhere(source: Threads, previous: Filtered | undefined) {
  let threads = releasedThreads.get(source);
  if (threads === undefined) {
    threads = previous === undefined ? undefined : replacedRow(previous, source);
    if (threads === undefined) {
      threads = source.map((thread) => {
        const branch = thread.branchPullRequest;
        if (!branch || !isBranchPullRequestLinkedElsewhere(source, thread, branch)) return thread;
        return released(thread);
      });
      if (threads.every((thread, index) => thread === source[index])) threads = source;
      else shareBranchPullRequestLinks(source, threads);
    }
    releasedThreads.set(source, threads);
  }
  return threads;
}

/**
 * Atoms over `ThreadCommandQueue`: its queued and pending updates shown on top of
 * `sourceSnapshotAtom`, and commands that go through it.
 */
export function createOptimisticThreadLifecycle<R, E>(
  runtime: Atom.AtomRuntime<ThreadCommandQueue | R, E>,
  sourceSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  const streamAtom = <A>(
    stream: (queue: ThreadCommandQueue["Service"]) => Stream.Stream<A>,
    empty: A,
  ) =>
    Atom.map(
      runtime.atom(Stream.unwrap(Effect.map(ThreadCommandQueue, stream)), { initialValue: empty }),
      (result) => AsyncResult.getOrElse(result, () => empty),
    );
  const pendingAtom = Atom.family((environmentId: EnvironmentId) =>
    streamAtom((queue) => queue.pending(environmentId), EMPTY_PENDING),
  );
  // Reading it keeps the device's queued changes syncing while the environment is live.
  const queuedAtom = Atom.family((environmentId: EnvironmentId) =>
    streamAtom((queue) => queue.queued(environmentId), EMPTY_QUEUED),
  );

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: Filtered | undefined;
    return Atom.make((get) => {
      const snapshot = get(sourceSnapshotAtom(environmentId));
      if (snapshot === null) {
        previous = undefined;
        return snapshot;
      }
      const shown = applyPendingThreadUpdates(
        applyQueuedTriages(snapshot, get(queuedAtom(environmentId))),
        get(pendingAtom(environmentId)),
      );
      const threads = withoutBranchPullRequestsLinkedElsewhere(shown.threads, previous);
      previous = { source: shown.threads, threads };
      return threads === shown.threads ? shown : { ...shown, threads };
    });
  });

  // Until the durable snapshot catches up, an older pending update can still replace what shows.
  const pendingThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<ThreadId> =>
      pendingThreadIds(get(sourceSnapshotAtom(environmentId)), get(pendingAtom(environmentId))),
    ),
  );

  /** Threads with a change kept on the device until the environment is reachable. */
  const pendingSyncAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => queuedThreadIds(get(queuedAtom(environmentId)))),
  );

  const through = <Input extends { readonly threadId: ThreadId }, A, CE, B, BE>(
    command: AtomCommand<Target<Input>, A, CE>,
    run: (
      queue: ThreadCommandQueue["Service"],
      target: Target<Input>,
      sent: Effect.Effect<A, CE>,
    ) => Effect.Effect<B, BE>,
  ): AtomCommand<Target<Input>, B, BE | E> => ({
    label: command.label,
    run: (registry, target) =>
      ThreadCommandQueue.use((queue) => run(queue, target, command.run(registry, target))).pipe(
        provideAtomRuntime(registry, runtime),
      ),
  });
  const threadOf = (target: Target<{ readonly threadId: ThreadId }>) => ({
    environmentId: target.environmentId,
    threadId: target.input.threadId,
  });

  const wrap = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    update: (input: Input) => ThreadShellUpdate,
  ) =>
    through(command, (queue, target, sent) =>
      queue.optimistic(threadOf(target), update(target.input), sent),
    );

  const queueWhenOffline = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    toAction: (input: Input) => PendingThreadTriage["action"],
  ) =>
    through(command, (queue, target, sent) =>
      queue.queueWhenOffline(threadOf(target), toAction(target.input), sent),
    );

  const cancelQueued = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<Target<Input>, A, CE>,
    cancels: PendingThreadTriage["action"]["type"],
  ) =>
    through(command, (queue, target, sent) => queue.cancelQueued(threadOf(target), cancels, sent));

  return {
    snapshotAtom,
    pendingThreadIdsAtom,
    pendingSyncAtom,
    wrap,
    queueWhenOffline,
    cancelQueued,
  };
}

/**
 * Shows `update` while `run` is in flight. A rejected command drops it; an accepted one keeps it
 * until the source reports the command's commit sequence, so the change never flickers back.
 */
function runWithPendingUpdate<
  Item extends { sequence?: number },
  Source,
  A extends { readonly sequence: number },
  E,
>(
  registry: AtomRegistry.AtomRegistry,
  pendingAtom: Atom.Writable<ReadonlyArray<Item>>,
  sourceAtom: Atom.Atom<Source>,
  caughtUp: (source: Source, sequence: number) => boolean,
  update: Item,
  run: Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  const remove = () =>
    registry.update(pendingAtom, (current) => current.filter((item) => item !== update));
  const confirm = (sequence: number) => {
    update.sequence = sequence;
    registry.update(pendingAtom, (current) => [...current]);
    const reconcile = (source: Source) => {
      if (caughtUp(source, sequence)) {
        remove();
        unsubscribe();
      }
    };
    const unsubscribe = registry.subscribe(sourceAtom, reconcile);
    reconcile(registry.get(sourceAtom));
  };
  return Effect.suspend(() => {
    registry.update(pendingAtom, (current) => [...current, update]);
    return run.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => (Exit.isSuccess(exit) ? confirm(exit.value.sequence) : remove())),
      ),
    );
  });
}

type RuntimeRequestResolution = Partial<
  Pick<OrchestrationV2RuntimeRequest, "decision" | "feedback" | "answers">
>;

interface PendingRuntimeResponse {
  readonly requestId: RuntimeRequestId;
  readonly resolution: RuntimeRequestResolution;
  readonly now: DateTime.Utc;
  sequence?: number;
}

function resolveRuntimeRequests(
  requests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  active: ReadonlyArray<PendingRuntimeResponse>,
): ReadonlyArray<OrchestrationV2RuntimeRequest> {
  let changed = false;
  const next = requests.map((request) => {
    if (request.status !== "pending") return request;
    const response = active.find((candidate) => candidate.requestId === request.id);
    if (response === undefined) return request;
    changed = true;
    return {
      ...request,
      status: "resolved" as const,
      resolvedAt: response.now,
      ...response.resolution,
    };
  });
  return changed ? next : requests;
}

/**
 * Shows a response to an agent runtime request as soon as it is sent, by resolving the request in
 * the thread state, until the server's commit lands or the command is rejected.
 */
export function createOptimisticRuntimeResponses<E>(
  sourceStateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>,
) {
  const pendingAtom = Atom.family((_key: string) =>
    Atom.make<ReadonlyArray<PendingRuntimeResponse>>([]).pipe(Atom.keepAlive),
  );
  const stateAtom = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previousRequests: ReadonlyArray<OrchestrationV2RuntimeRequest> | undefined;
    let previousActive: ReadonlyArray<PendingRuntimeResponse> = [];
    let previousResolved: ReadonlyArray<OrchestrationV2RuntimeRequest> = [];
    let previousOutput:
      | {
          readonly source: AsyncResult.AsyncResult<EnvironmentThreadState, E>;
          readonly value: AsyncResult.AsyncResult<EnvironmentThreadState, E>;
        }
      | undefined;
    return Atom.make((get) => {
      const result = get(sourceStateAtom(ref.environmentId, ref.threadId));
      const pending = get(pendingAtom(key));
      if (pending.length === 0 || !AsyncResult.isSuccess(result)) return result;
      const state = result.value;
      if (Option.isNone(state.data)) return result;
      const projection = state.data.value;
      const active = pending.filter(
        (response) => response.sequence === undefined || response.sequence > state.sequence,
      );
      if (
        previousRequests !== projection.runtimeRequests ||
        !arrayElementsEqual(previousActive, active)
      ) {
        previousRequests = projection.runtimeRequests;
        previousActive = active;
        previousResolved = resolveRuntimeRequests(projection.runtimeRequests, active);
        previousOutput = undefined;
      }
      if (previousResolved === projection.runtimeRequests) return result;
      // Keeps the projection's identity when only a pending entry changed, so readers do not re-render.
      if (previousOutput?.source !== result) {
        previousOutput = {
          source: result,
          value: AsyncResult.success(
            { ...state, data: Option.some({ ...projection, runtimeRequests: previousResolved }) },
            { waiting: result.waiting },
          ),
        };
      }
      return previousOutput.value;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-state-responses:${key}`));
  });

  function wrap<
    Input extends { readonly threadId: ThreadId; readonly requestId: RuntimeRequestId },
    E2,
  >(
    command: AtomCommand<
      { readonly environmentId: EnvironmentId; readonly input: Input },
      { readonly sequence: number },
      E2
    >,
    resolution: (input: Input) => RuntimeRequestResolution,
  ): typeof command {
    const inFlight = new Map<string, Deferred.Deferred<{ readonly sequence: number }, E2>>();
    return {
      label: command.label,
      run: (registry, target) =>
        Effect.suspend(() => {
          const key = threadKey({
            environmentId: target.environmentId,
            threadId: target.input.threadId,
          });
          const flightKey = `${key}:${target.input.requestId}`;
          // A second tap on the same request reuses the first response instead of dispatching again.
          const existing = inFlight.get(flightKey);
          if (existing !== undefined) return Deferred.await(existing);
          const shared = Deferred.makeUnsafe<{ readonly sequence: number }, E2>();
          inFlight.set(flightKey, shared);
          const response: PendingRuntimeResponse = {
            requestId: target.input.requestId,
            resolution: resolution(target.input),
            now: DateTime.nowUnsafe(),
          };
          return runWithPendingUpdate(
            registry,
            pendingAtom(key),
            sourceStateAtom(target.environmentId, target.input.threadId),
            // A failed thread shows no overlay, so holding its subscription open would only leak it.
            (source, sequence) =>
              AsyncResult.isFailure(source) ||
              (AsyncResult.isSuccess(source) &&
                (source.value.status === "deleted" || source.value.sequence >= sequence)),
            response,
            command.run(registry, target),
          ).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => inFlight.delete(flightKey)).pipe(
                Effect.andThen(Deferred.done(shared, exit)),
              ),
            ),
          );
        }),
    };
  }

  return {
    stateAtom: (environmentId: EnvironmentId, threadId: ThreadId) =>
      stateAtom(threadKey({ environmentId, threadId })),
    wrap,
  };
}
