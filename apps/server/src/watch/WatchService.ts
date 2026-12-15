import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  RuntimeRequestId,
  ThreadId,
  type WatchDigest,
  type WatchReplyInput,
  type WatchRespondInput,
} from "@t3tools/contracts";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";

const TEXT_MAX_CHARS = 200;
const THREAD_LIMIT = 20;
const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

export class WatchReadError extends Schema.TaggedError<WatchReadError>()("WatchReadError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to read the environment's threads for the watch.";
  }
}

export class WatchThreadNotFoundError extends Schema.TaggedError<WatchThreadNotFoundError>()(
  "WatchThreadNotFoundError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class WatchRequestNotPendingError extends Schema.TaggedError<WatchRequestNotPendingError>()(
  "WatchRequestNotPendingError",
  { requestId: RuntimeRequestId },
) {
  override get message(): string {
    return `Request ${this.requestId} is no longer pending.`;
  }
}

export class WatchRequestNotAnswerableError extends Schema.TaggedError<WatchRequestNotAnswerableError>()(
  "WatchRequestNotAnswerableError",
  { requestId: RuntimeRequestId, capability: Schema.String },
) {
  override get message(): string {
    return `Request ${this.requestId} cannot be answered from the watch (${this.capability}).`;
  }
}

export class WatchInvalidResponseError extends Schema.TaggedError<WatchInvalidResponseError>()(
  "WatchInvalidResponseError",
  { requestId: RuntimeRequestId, expected: Schema.Literals(["decision", "answers"]) },
) {
  override get message(): string {
    return `Request ${this.requestId} needs ${this.expected}.`;
  }
}

export class WatchDispatchError extends Schema.TaggedError<WatchDispatchError>()(
  "WatchDispatchError",
  { commandType: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to dispatch ${this.commandType} from the watch.`;
  }
}

export class WatchService extends Context.Service<
  WatchService,
  {
    readonly digest: () => Effect.Effect<WatchDigest, WatchReadError>;
    readonly respond: (
      input: WatchRespondInput,
    ) => Effect.Effect<
      { readonly sequence: number },
      | WatchReadError
      | WatchThreadNotFoundError
      | WatchRequestNotPendingError
      | WatchRequestNotAnswerableError
      | WatchInvalidResponseError
      | WatchDispatchError
    >;
    readonly reply: (
      input: WatchReplyInput,
    ) => Effect.Effect<
      { readonly sequence: number },
      WatchReadError | WatchThreadNotFoundError | WatchDispatchError
    >;
  }
>()("t3/watch/WatchService") {}

type PendingTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_input_request" | "approval_request" }
>;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= TEXT_MAX_CHARS ? flat : `${flat.slice(0, TEXT_MAX_CHARS - 1)}…`;
}

// A cloud request is answered through the session's log; only a dead session cannot answer.
function isAnswerable(request: OrchestrationV2RuntimeRequest): boolean {
  return request.responseCapability.type !== "not_resumable";
}

function isWaiting(phase: string): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function isQuestion(request: OrchestrationV2RuntimeRequest): boolean {
  return request.kind === "user_input";
}

function isApproval(request: OrchestrationV2RuntimeRequest): boolean {
  return (
    request.kind !== "user_input" &&
    request.kind !== "dynamic_tool_call" &&
    request.kind !== "auth_refresh"
  );
}

interface PendingBase {
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly projectTitle: string;
}

function pendingEntry(
  base: PendingBase,
  request: OrchestrationV2RuntimeRequest,
  item: PendingTurnItem | undefined,
): WatchDigest["pending"][number] | null {
  if (isQuestion(request)) {
    // The wrist answers one question at a time; a multi-question request would get a partial
    // answer, so leave it for a larger client.
    if (item?.type === "user_input_request" && item.questions.length > 1) return null;
    const question = item?.type === "user_input_request" ? item.questions[0] : undefined;
    return {
      ...base,
      requestId: request.id,
      kind: "question",
      ...(question === undefined ? {} : { questionId: question.id }),
      prompt: clip(question?.question ?? "The agent asked a question."),
      options: (question?.options ?? []).map((option) => ({
        id: option.value ?? option.label,
        label: clip(option.label),
      })),
      allowsText: question !== undefined && question.allowCustomAnswer !== false,
    };
  }
  if (!isApproval(request)) return null;
  const approval = item?.type === "approval_request" ? item : undefined;
  const labelFor = (decision: "accept" | "decline", fallback: string) =>
    approval?.options?.find((option) => option.decision === decision)?.label ?? fallback;
  const subject = approval?.prompt ?? approval?.title ?? `Approve ${request.kind}`;
  return {
    ...base,
    requestId: request.id,
    kind: "approval",
    prompt: clip(approval?.reason ? `${subject} — ${approval.reason}` : subject),
    options: [
      { id: "accept", label: clip(labelFor("accept", "Approve")) },
      { id: "decline", label: clip(labelFor("decline", "Decline")) },
    ],
    allowsText: false,
  };
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const random = yield* SecureRandom.SecureRandom;
  const intakeContext = yield* Effect.context<
    | ThreadManagement.ThreadManagementService
    | ThreadLaunchService.ThreadLaunchService
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
    | DocumentText.DocumentText
  >();

  const loadPending = Effect.fn("WatchService.loadPending")(function* (base: PendingBase) {
    const { runtimeRequests } = yield* threads.getThreadRecords(
      base.threadId,
      ["runtimeRequests"],
      { runtimeRequestStatuses: ["pending"] },
    );
    const answerable = runtimeRequests.filter(isAnswerable);
    if (answerable.length === 0) return [];
    const { turnItems } = yield* threads.getThreadRecords(base.threadId, ["turnItems"], {
      turnItemNodeIds: answerable.map((request) => request.nodeId),
    });
    return answerable.flatMap((request) => {
      const item = turnItems.find(
        (candidate): candidate is PendingTurnItem =>
          (candidate.type === "user_input_request" || candidate.type === "approval_request") &&
          candidate.requestId === request.id,
      );
      const entry = pendingEntry(base, request, item);
      return entry === null ? [] : [entry];
    });
  });

  const digest = Effect.fn("WatchService.digest")(
    function* () {
      const now = yield* DateTime.now;
      const cutoff = DateTime.formatIso(
        DateTime.makeUnsafe(now.epochMilliseconds - RECENT_WINDOW_MS),
      );
      const [descriptor, projects, snapshot] = yield* Effect.all(
        [
          serverEnvironment.getDescriptor,
          projectStore.listShells(),
          threads.getAgentAwarenessSnapshot(undefined, { completedAfter: cutoff }),
        ],
        { concurrency: "unbounded" },
      );
      const projectById = new Map(projects.map((project) => [project.id, project]));
      const states = snapshot.threads
        .flatMap((thread) => {
          const project = projectById.get(thread.projectId);
          if (project === undefined) return [];
          const state = projectThreadAwarenessV2({
            environmentId: descriptor.environmentId,
            project,
            thread,
          });
          if (state === null) return [];
          // The candidate scan admits finished threads by run time; the window is by update time.
          if (
            (state.phase === "completed" || state.phase === "failed") &&
            state.updatedAt < cutoff
          ) {
            return [];
          }
          const asksUser =
            thread.pendingRuntimeRequest !== null &&
            thread.pendingRuntimeRequest.kind !== "auth_refresh";
          return [{ state, asksUser }];
        })
        .sort((a, b) => (a.state.updatedAt < b.state.updatedAt ? 1 : -1));
      const shown = [
        ...states.filter((entry) => isWaiting(entry.state.phase)),
        ...states.filter((entry) => !isWaiting(entry.state.phase)),
      ].slice(0, THREAD_LIMIT);
      const pending = yield* Effect.forEach(
        shown.filter((entry) => entry.asksUser),
        ({ state }) =>
          loadPending({
            threadId: state.threadId,
            threadTitle: clip(state.threadTitle),
            projectTitle: clip(state.projectTitle),
          }),
        { concurrency: 4 },
      );
      return {
        ...(descriptor.label ? { environmentLabel: descriptor.label } : {}),
        generatedAt: DateTime.formatIso(now),
        pending: pending.flat(),
        threads: shown.map(({ state }) => ({
          threadId: state.threadId,
          threadTitle: clip(state.threadTitle),
          projectTitle: clip(state.projectTitle),
          phase: state.phase,
          headline: state.headline,
          updatedAt: state.updatedAt,
        })),
      } satisfies WatchDigest;
    },
    Effect.mapError((cause) => new WatchReadError({ cause })),
  );

  const requireThread = Effect.fn("WatchService.requireThread")(function* (threadId: ThreadId) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => new WatchReadError({ cause })));
    if (shell === null) return yield* new WatchThreadNotFoundError({ threadId });
    return shell;
  });

  // The same intake the WebSocket `dispatchCommand` uses, so attachments and receipts behave alike.
  const dispatch = Effect.fn("WatchService.dispatch")(function* (command: OrchestrationV2Command) {
    const result = yield* startup
      .enqueueCommand(
        ThreadMessageIntake.dispatchCommand(
          ThreadManagement.withCreationProvenance(command, {
            createdBy: "user",
            creationSource: "mobile",
          }),
          // Only a queued edit reads this; the watch never sends one.
          { managesProviders: false },
        ).pipe(Effect.provide(intakeContext)),
      )
      .pipe(
        Effect.mapError((cause) => new WatchDispatchError({ commandType: command.type, cause })),
      );
    return { sequence: result.sequence };
  });

  const newId = Effect.fn("WatchService.newId")(function* (prefix: string) {
    return `${prefix}:watch:${yield* random.uuidV4()}`;
  });

  const respond = Effect.fn("WatchService.respond")(function* (input: WatchRespondInput) {
    yield* Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId });
    yield* requireThread(input.threadId);
    const { runtimeRequests } = yield* threads
      .getThreadRecords(input.threadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      })
      .pipe(Effect.mapError((cause) => new WatchReadError({ cause })));
    const request = runtimeRequests.find((candidate) => candidate.id === input.requestId);
    if (request === undefined) {
      return yield* new WatchRequestNotPendingError({ requestId: input.requestId });
    }
    if (!isAnswerable(request) || !(isQuestion(request) || isApproval(request))) {
      return yield* new WatchRequestNotAnswerableError({
        requestId: request.id,
        capability: isAnswerable(request) ? request.kind : request.responseCapability.type,
      });
    }
    if (isQuestion(request) && input.answers === undefined) {
      return yield* new WatchInvalidResponseError({ requestId: request.id, expected: "answers" });
    }
    if (isApproval(request) && input.decision === undefined) {
      return yield* new WatchInvalidResponseError({ requestId: request.id, expected: "decision" });
    }
    return yield* dispatch({
      type: "runtime-request.respond",
      commandId: input.commandId ?? CommandId.make(yield* newId("command")),
      threadId: input.threadId,
      requestId: request.id,
      ...(isQuestion(request)
        ? { answers: input.answers ?? {} }
        : input.decision === undefined
          ? {}
          : { decision: input.decision }),
    });
  });

  const reply = Effect.fn("WatchService.reply")(function* (input: WatchReplyInput) {
    yield* Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId });
    yield* requireThread(input.threadId);
    return yield* dispatch({
      type: "message.dispatch",
      commandId: input.commandId ?? CommandId.make(yield* newId("command")),
      threadId: input.threadId,
      messageId: MessageId.make(
        input.commandId === undefined
          ? yield* newId("message")
          : `message:watch:${input.commandId}`,
      ),
      text: input.text,
      attachments: [],
      deliveryIntent: "auto",
      createdBy: "user",
      creationSource: "mobile",
    });
  });

  return WatchService.of({ digest, respond, reply });
});

export const layer = Layer.effect(WatchService, make);
