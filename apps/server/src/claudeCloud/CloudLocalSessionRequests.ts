import {
  ClaudeCloudLocalSessionRequestError,
  CommandId,
  isClaudeCloudThreadId,
  MessageId,
  type ClaudeCloudAnswerLocalSessionRequestInput,
  type ClaudeCloudAnswerLocalSessionRequestResult,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LocalSessionPlatform,
  type OrchestrationV2LocalSessionProgress,
  type OrchestrationV2LocalSessionRequestStatus,
  type OrchestrationV2TurnItem,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { forkParked } from "../serverActivation.ts";
import * as ClaudeCloudSessions from "./ClaudeCloudSessions.ts";
import {
  firstLocalSessionAnswer,
  holdsLocalSessionResult,
  isLocalSessionEvent,
  LOCAL_SESSION_RESULT_PREFIX,
  localSessionClaimDelayMillis,
  localSessionClaimText,
  localSessionModel,
  localSessionPlatformLabel,
  localSessionQuestionText,
  localSessionRequestId,
  localSessionRequestTurnItemId,
  localSessionThreadId,
  localSessionWaitingText,
  parseLocalSessionRequest,
  parseLocalSessionStatus,
  type LocalSessionEnvironment,
} from "./localSessionRequest.ts";

type LocalSessionRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "local_session_request" }
>;
type UserInputRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_input_request" }
>;

const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

interface RecordOptions {
  readonly localThreadId?: ThreadId;
  /** The run and node of the cloud message that asked, so the card sits beside it. */
  readonly askedIn?: Pick<OrchestrationV2TurnItem, "runId" | "nodeId">;
  readonly runnableHere?: boolean;
  readonly progress?: OrchestrationV2LocalSessionProgress;
  readonly question?: string;
  readonly localEnvironment?: LocalSessionEnvironment;
  /** The progress and cloud message behind an update, so each message records once. */
  readonly messageKey?: string;
}

const isLocalSessionRequestError = Schema.is(ClaudeCloudLocalSessionRequestError);

const STREAM_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5))),
  ),
);

const CLAIM_POLL = Duration.seconds(5);
// The claim can queue behind a cloud turn still running; past this, a human can still approve.
const CLAIM_GIVE_UP = Duration.minutes(10);

/** The cloud sequence of a mirrored message, from its turn item id; claims come after it. */
const cloudSequenceOf = (item: OrchestrationV2TurnItem) => {
  const sequence = Number(String(item.id).split(":").at(-1));
  return Number.isFinite(sequence) ? Math.max(0, sequence - 1) : 0;
};

const localSessionPrompt = (request: LocalSessionRequestItem) =>
  [
    "A Claude cloud session asked for this local session because its cloud VM cannot do this work.",
    `Task:\n${request.task}`,
    `Why it needs this machine:\n${request.reason}`,
    "You were opened by a cloud session; your final answer goes back to it. End with a complete, self-contained report of what you did and found.",
    "Nobody is watching this session. Do not ask the user questions or wait for answers. If you are blocked, stop and end with what you did, what is missing, and what the user must provide. Do the work on this machine and never delegate it to another machine.",
  ].join("\n\n");

export class CloudLocalSessionRequests extends Context.Service<
  CloudLocalSessionRequests,
  {
    readonly answer: (
      input: ClaudeCloudAnswerLocalSessionRequestInput,
    ) => Effect.Effect<
      ClaudeCloudAnswerLocalSessionRequestResult,
      ClaudeCloudLocalSessionRequestError
    >;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/claudeCloud/CloudLocalSessionRequests") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const cloudSessions = yield* ClaudeCloudSessions.ClaudeCloudSessions;
  const hostResources = yield* HostResources.HostResources;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  // Requests this machine has claimed and is waiting for the cloud to order; its own claim
  // message must not mark the card superseded.
  const claiming = new Set<string>();
  const claims = yield* FiberSet.make<void, never>();
  // Keyed by cloud thread, so a card's answer and the messages that touch it never interleave.
  const lock = yield* KeyedLock.make<ThreadId>();

  const requestItems = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["local_session_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.map(({ turnItems }) =>
          turnItems.filter(
            (item): item is LocalSessionRequestItem => item.type === "local_session_request",
          ),
        ),
      );

  const record = (
    threadId: ThreadId,
    request: Pick<LocalSessionRequestItem, "requestId" | "task" | "reason" | "model" | "platform">,
    status: OrchestrationV2LocalSessionRequestStatus,
    options: RecordOptions = {},
  ) => {
    const { localThreadId, askedIn, runnableHere, progress, question, localEnvironment } = options;
    const update = options.messageKey === undefined ? "" : `:${options.messageKey}`;
    return orchestrator.dispatch({
      type: "local_session_request.record",
      commandId: CommandId.make(
        `server:local-session-request:${threadId}:${request.requestId}:${status}${update}`,
      ),
      threadId,
      ...(askedIn?.runId == null ? {} : { runId: askedIn.runId }),
      ...(askedIn?.nodeId == null ? {} : { nodeId: askedIn.nodeId }),
      turnItemId: localSessionRequestTurnItemId(threadId, request.requestId),
      requestId: request.requestId,
      task: request.task,
      reason: request.reason,
      ...(request.model === undefined ? {} : { model: request.model }),
      ...(request.platform === undefined ? {} : { platform: request.platform }),
      localSessionStatus: status,
      ...(localThreadId === undefined ? {} : { localThreadId }),
      ...(runnableHere === undefined ? {} : { runnableHere }),
      ...(progress === undefined ? {} : { localSessionProgress: progress }),
      ...(question === undefined ? {} : { localSessionQuestion: question }),
      ...(localEnvironment === undefined ? {} : { localEnvironment }),
    });
  };

  const cloudMessageId = (threadId: ThreadId, key: string) =>
    MessageId.make(`message:local-session-${key}:${threadId}`);

  // `key` makes each message's ids deterministic, so a retry or a replayed event sends it once.
  const sendToCloud = (threadId: ThreadId, key: string, text: string) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:local-session-${key}:${threadId}`),
      threadId,
      messageId: cloudMessageId(threadId, key),
      text,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "server",
    });

  const workspaceFor = Effect.fnUntraced(function* (cloud: OrchestrationV2AppThread) {
    const candidates: ReadonlyArray<ThreadLaunchService.ThreadLaunchWorkspaceStrategy> = [
      ...(cloud.branch === null
        ? []
        : [{ type: "worktree" as const, baseRef: cloud.branch, startFromOrigin: true }]),
      // The session's branch is not on the remote yet: start from this checkout instead.
      { type: "worktree" as const, baseRef: "HEAD" },
    ];
    for (const workspaceStrategy of candidates) {
      const usable = yield* launches
        .checkWorktreeBase({ projectId: cloud.projectId, workspaceStrategy })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (usable) return workspaceStrategy;
    }
    return { type: "root" as const };
  });

  const runsHere = (platform: OrchestrationV2LocalSessionPlatform | undefined) =>
    platform === undefined
      ? Effect.succeed(true)
      : serverEnvironment.getDescriptor.pipe(
          Effect.map((descriptor) => descriptor.platform.os === platform),
        );

  const claimText = (requestId: string) =>
    serverEnvironment.getDescriptor.pipe(
      Effect.map((descriptor) =>
        localSessionClaimText(requestId, descriptor.label, descriptor.environmentId),
      ),
    );

  const launchLocal = Effect.fnUntraced(function* (
    cloud: OrchestrationV2AppThread,
    card: LocalSessionRequestItem,
  ) {
    const fail = (reason: "launch-failed", detail: string) =>
      new ClaudeCloudLocalSessionRequestError({ reason, detail });
    const providers = yield* providerRegistry.getProviders;
    const modelSelection = localSessionModel(
      providers,
      cloud.modelSelection.instanceId,
      card.model,
    );
    if (modelSelection === undefined) {
      return yield* fail("launch-failed", "No Claude provider is enabled on this machine.");
    }
    const workspaceStrategy = yield* workspaceFor(cloud);
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(`server:local-session-launch:${cloud.id}:${card.requestId}`),
        threadId: localSessionThreadId(card.requestId),
        projectId: cloud.projectId,
        title: `Local: ${card.task.split("\n")[0]!.trim().slice(0, 72) || card.requestId}`,
        modelSelection,
        // Nobody watches this session, so it runs without asking; the user opted into this.
        runtimeMode: "full-access",
        interactionMode: cloud.interactionMode,
        workspaceStrategy,
        initialMessage: { text: localSessionPrompt(card), attachments: [] },
        subagentParent: { threadId: cloud.id, rootThreadId: cloud.lineage.rootThreadId },
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError((cause) =>
          fail("launch-failed", cause.message.trim() || "The local session could not start."),
        ),
      );
    const descriptor = yield* serverEnvironment.getDescriptor;
    yield* record(cloud.id, card, "approved", {
      localThreadId: launched.threadId,
      progress: "running",
      localEnvironment: { environmentId: descriptor.environmentId, label: descriptor.label },
    });
    return launched.threadId;
  });

  const approve = Effect.fnUntraced(function* (
    cloud: OrchestrationV2AppThread,
    card: LocalSessionRequestItem,
  ) {
    const localThreadId = yield* launchLocal(cloud, card);
    const accepted = yield* claimText(card.requestId);
    // Other machines mark their copy of the card answered when this reaches the session.
    yield* sendToCloud(cloud.id, `accepted:${card.requestId}`, accepted).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("telling the cloud session a local session started failed", {
          threadId: cloud.id,
          cause,
        }),
      ),
    );
    return { localThreadId };
  });

  const answer: CloudLocalSessionRequests["Service"]["answer"] = Effect.fn(
    "CloudLocalSessionRequests.answer",
  )(
    function* (input) {
      const card = (yield* requestItems(input.threadId)).find(
        (item) => item.id === input.turnItemId,
      );
      if (card === undefined) {
        return yield* new ClaudeCloudLocalSessionRequestError({
          reason: "not-found",
          detail: "This local session request no longer exists.",
        });
      }
      if (card.localSessionStatus !== "pending") {
        return yield* new ClaudeCloudLocalSessionRequestError({
          reason: "answered",
          detail: "This local session request was already answered.",
        });
      }
      if (!input.approve) {
        // Sent first: a decline the session never hears about would leave it waiting.
        yield* sendToCloud(
          input.threadId,
          `declined:${card.requestId}`,
          `${LOCAL_SESSION_RESULT_PREFIX} ${card.requestId} declined`,
        );
        yield* record(input.threadId, card, "declined");
        return {};
      }
      if (card.platform !== undefined && !(yield* runsHere(card.platform))) {
        return yield* new ClaudeCloudLocalSessionRequestError({
          reason: "unavailable",
          detail: `This request needs a ${localSessionPlatformLabel(card.platform)} machine.`,
        });
      }
      const cloud = yield* projections.getThread(input.threadId);
      return yield* approve(cloud, card);
    },
    (effect, input) =>
      lock.withLock(input.threadId, effect).pipe(
        Effect.catchIf(
          (cause) => !isLocalSessionRequestError(cause),
          (cause) =>
            Effect.logWarning("answering a local session request failed", {
              threadId: input.threadId,
              cause,
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new ClaudeCloudLocalSessionRequestError({
                    reason: "unavailable",
                    detail: "The local session request could not be answered.",
                  }),
                ),
              ),
            ),
        ),
      ),
  );

  const pendingCard = (threadId: ThreadId, requestId: string) =>
    requestItems(threadId).pipe(
      Effect.map((items) =>
        items.find((item) => item.requestId === requestId && item.localSessionStatus === "pending"),
      ),
    );

  /**
   * Starts a request without a human: every machine waits by its load, then claims it in the
   * cloud session. The first claim in the cloud's order runs it; the others stand down.
   */
  const autoClaim = Effect.fnUntraced(
    function* (threadId: ThreadId, requestId: string, afterSequence: number) {
      const [resources, pressure] = yield* Effect.all(
        [hostResources.read, hostResources.readPressure],
        { concurrency: 2 },
      );
      yield* Effect.sleep(Duration.millis(localSessionClaimDelayMillis(resources, pressure)));
      const environmentId = (yield* serverEnvironment.getDescriptor).environmentId;
      const claimed = yield* lock.withLock(
        threadId,
        Effect.gen(function* () {
          // Another machine or a human answered while this one waited.
          if ((yield* pendingCard(threadId, requestId)) === undefined) return false;
          claiming.add(requestId);
          yield* sendToCloud(
            threadId,
            `claim:${requestId}:${environmentId}`,
            yield* claimText(requestId),
          );
          return true;
        }),
      );
      if (!claimed) return;
      const winner = yield* cloudSessions.userMessagesAfter(threadId, afterSequence).pipe(
        Effect.map((messages) => firstLocalSessionAnswer(messages, requestId)),
        Effect.orElseSucceed(() => undefined),
        Effect.filterOrFail(
          (answer): answer is LocalSessionEnvironment | "other" => answer !== undefined,
          () => "unordered" as const,
        ),
        Effect.retry(Schedule.spaced(CLAIM_POLL)),
        Effect.timeoutOption(CLAIM_GIVE_UP),
      );
      yield* lock.withLock(
        threadId,
        Effect.gen(function* () {
          claiming.delete(requestId);
          const card = yield* pendingCard(threadId, requestId);
          if (card === undefined || winner._tag === "None") return;
          if (winner.value === "other") {
            yield* record(threadId, card, "superseded");
            return;
          }
          if (winner.value.environmentId !== environmentId) {
            yield* record(threadId, card, "superseded", {
              localThreadId: localSessionThreadId(requestId),
              progress: "running",
              localEnvironment: winner.value,
            });
            return;
          }
          yield* launchLocal(yield* projections.getThread(threadId), card).pipe(
            // The cloud already heard "accepted", so it must also hear that nothing runs.
            Effect.catchIf(isLocalSessionRequestError, (error) =>
              sendToCloud(
                threadId,
                `failed:${requestId}`,
                `${LOCAL_SESSION_RESULT_PREFIX} ${requestId}\n\nThe local session could not start: ${error.detail}`,
              ).pipe(Effect.andThen(record(threadId, card, "declined"))),
            ),
          );
        }),
      );
    },
    (effect, _threadId, requestId) =>
      effect.pipe(Effect.ensuring(Effect.sync(() => claiming.delete(requestId)))),
  );

  const onCloudMessage = Effect.fnUntraced(function* (
    threadId: ThreadId,
    item: OrchestrationV2TurnItem,
  ) {
    if (item.type === "assistant_message" && !item.streaming) {
      const request = parseLocalSessionRequest(item.text);
      if (request === undefined) return;
      const requestId = localSessionRequestId(threadId, request);
      const known = (yield* requestItems(threadId)).some(
        (candidate) => candidate.requestId === requestId,
      );
      // Another OS's request waits here without asking; a machine that can run it claims it.
      const runnableHere = yield* runsHere(request.platform);
      yield* record(threadId, { ...request, requestId }, "pending", {
        askedIn: item,
        runnableHere,
      });
      if (!known && runnableHere) {
        yield* FiberSet.run(
          claims,
          autoClaim(threadId, requestId, cloudSequenceOf(item)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("claiming a cloud local session request failed", {
                threadId,
                requestId,
                cause,
              }),
            ),
          ),
          { startImmediately: true },
        );
      }
      return;
    }
    if (item.type !== "user_message") return;
    const status = parseLocalSessionStatus(item.text);
    // This machine's claim settles once the cloud orders it, in autoClaim.
    if (status === undefined || claiming.has(status.requestId)) return;
    const card = (yield* requestItems(threadId)).find(
      (candidate) => candidate.requestId === status.requestId,
    );
    if (card === undefined) return;
    // Another machine answered (accepted, declined or a result). This machine's own answer is
    // recorded under the same lock before its message arrives, so its card is no longer pending.
    const answered = card.localSessionStatus !== "pending";
    // Only the first answer in cloud order decides: a later claim lost, and after a decline (or a
    // card nobody claimed) no local session runs, so nothing after it reports progress.
    if (
      answered &&
      (status.environment !== undefined ||
        status.progress === undefined ||
        card.localEnvironment === undefined)
    ) {
      return;
    }
    yield* record(threadId, card, answered ? card.localSessionStatus : "superseded", {
      ...(status.progress === undefined
        ? {}
        : {
            localThreadId: card.localThreadId ?? localSessionThreadId(card.requestId),
            progress: status.progress,
            messageKey: `${status.progress}:${item.id}`,
          }),
      ...(status.question === undefined ? {} : { question: status.question }),
      ...(status.environment === undefined ? {} : { localEnvironment: status.environment }),
    });
  });

  const approvedCard = (cloudThreadId: ThreadId, localThreadId: ThreadId) =>
    requestItems(cloudThreadId).pipe(
      Effect.map((items) =>
        items.find(
          (candidate) =>
            candidate.localThreadId === localThreadId &&
            candidate.localSessionStatus === "approved",
        ),
      ),
    );

  /** The cloud thread that asked for this local session, if it is one. */
  const cloudParentOf = (threadId: ThreadId) =>
    projections.findThread(threadId).pipe(
      Effect.map((local) => {
        const parentThreadId = local?.lineage.parentThreadId ?? null;
        return local !== null &&
          parentThreadId !== null &&
          local.lineage.relationshipToParent === "subagent" &&
          isClaudeCloudThreadId(parentThreadId)
          ? parentThreadId
          : null;
      }),
    );

  const waitingKey = (requestId: string, runtimeRequestId: string) =>
    `waiting:${requestId}:${runtimeRequestId}`;

  // Nobody may be watching the machine it runs on, so the cloud session relays the question.
  const onLocalQuestion = Effect.fnUntraced(function* (
    cloudThreadId: ThreadId,
    localThreadId: ThreadId,
    item: UserInputRequestItem,
  ) {
    const card = yield* approvedCard(cloudThreadId, localThreadId);
    if (card === undefined || card.localSessionProgress === "finished") return;
    const request = yield* projections.getRuntimeRequest(localThreadId, item.requestId);
    if (request?.status !== "pending") return;
    const question =
      localSessionQuestionText(item.questions) || "The local session is waiting for an answer.";
    yield* sendToCloud(
      cloudThreadId,
      waitingKey(card.requestId, item.requestId),
      `${localSessionWaitingText(card.requestId)}\n\n${question}`,
    );
  });

  const onLocalQuestionSettled = Effect.fnUntraced(function* (
    cloudThreadId: ThreadId,
    localThreadId: ThreadId,
    runtimeRequestId: RuntimeRequestId,
  ) {
    const card = yield* approvedCard(cloudThreadId, localThreadId);
    if (card === undefined || card.localSessionProgress === "finished") return;
    const local = yield* projections.getThreadRecords(localThreadId, ["runs", "runtimeRequests"]);
    // A run that ended reports its result instead.
    if (!local.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) return;
    // Another question still waits; its own answer resumes the session.
    if (
      local.runtimeRequests.some(
        (request) =>
          request.kind === "user_input" &&
          request.status === "pending" &&
          request.id !== runtimeRequestId,
      )
    ) {
      return;
    }
    // The card may not show the question yet while the cloud session is busy; its queued
    // message still proves the question was relayed.
    if (card.localSessionProgress !== "needs_input") {
      const waitingMessageId = cloudMessageId(
        cloudThreadId,
        waitingKey(card.requestId, runtimeRequestId),
      );
      const cloud = yield* projections.getThreadRecords(cloudThreadId, ["runs"]);
      if (!cloud.runs.some((run) => run.userMessageId === waitingMessageId)) return;
    }
    yield* sendToCloud(
      cloudThreadId,
      `resumed:${card.requestId}:${runtimeRequestId}`,
      `${LOCAL_SESSION_RESULT_PREFIX} ${card.requestId} resumed`,
    );
  });

  const onLocalRunEnded = Effect.fnUntraced(function* (
    cloudThreadId: ThreadId,
    localThreadId: ThreadId,
    run: Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>["payload"],
  ) {
    const card = yield* approvedCard(cloudThreadId, localThreadId);
    if (card === undefined) return;
    const shell = yield* projections.getThreadShell(localThreadId);
    if (holdsLocalSessionResult(run.status, shell?.runningSubagentCount)) return;
    const { messages } = yield* projections.getThreadRecords(localThreadId, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["assistant"],
    });
    const finalAnswer = messages
      .filter((message) => !message.streaming)
      .findLast((message) => message.text.trim().length > 0)?.text;
    yield* sendToCloud(
      cloudThreadId,
      `result:${card.requestId}:${run.id}`,
      `${LOCAL_SESSION_RESULT_PREFIX} ${card.requestId}\n\n${
        finalAnswer ?? `The local session ended (${run.status}) without a final answer.`
      }`,
    );
  });

  // Runs for every domain event; most return before reading anything.
  const handle: CloudLocalSessionRequests["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "turn-item.updated" && isClaudeCloudThreadId(event.threadId)) {
        yield* lock.withLock(event.threadId, onCloudMessage(event.threadId, event.payload));
        return;
      }
      if (!isLocalSessionEvent(event)) return;
      const cloudThreadId = yield* cloudParentOf(event.threadId);
      if (cloudThreadId === null) return;
      if (event.type === "run.updated") {
        yield* lock.withLock(
          cloudThreadId,
          onLocalRunEnded(cloudThreadId, event.threadId, event.payload),
        );
      } else if (
        event.type === "turn-item.updated" &&
        event.payload.type === "user_input_request"
      ) {
        yield* lock.withLock(
          cloudThreadId,
          onLocalQuestion(cloudThreadId, event.threadId, event.payload),
        );
      } else if (event.type === "runtime-request.updated") {
        yield* lock.withLock(
          cloudThreadId,
          onLocalQuestionSettled(cloudThreadId, event.threadId, event.payload.id),
        );
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("handling a cloud local session request failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const reactions = yield* FiberSet.make<void, never>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      isLocalSessionEvent(event)
        ? FiberSet.run(reactions, handle(event), { startImmediately: true }).pipe(Effect.asVoid)
        : Effect.void,
    ).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("cloud local session request event stream failed", { cause }),
      ),
      Effect.sandbox,
      // oxlint-disable-next-line t3code/no-unbounded-retry -- the request watcher lives as long as the server; the delay caps at five minutes
      Effect.retry(STREAM_RETRY),
      Effect.ignore,
    ),
  );

  return { answer, handle } satisfies CloudLocalSessionRequests["Service"];
});

export const layer = Layer.effect(CloudLocalSessionRequests, make);
