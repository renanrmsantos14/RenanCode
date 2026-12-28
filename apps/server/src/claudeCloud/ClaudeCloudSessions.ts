import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  ClaudeCloudStartSessionError,
  type ClaudeCloudPlacementInput,
  type ClaudeCloudPlacementResult,
  type ClaudeCloudStartSessionInput,
} from "@t3tools/contracts/claudeCloud";
import { DEFAULT_MODEL, DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  CLAUDE_CLOUD_THREAD_ID_PREFIX,
  isClaudeCloudThreadId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ProviderUserInputAnswers,
} from "@t3tools/contracts/providerPolicy";
import { type HostPressure, CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Path from "effect/Path";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the ask uuid is derived synchronously from a hash.
import * as NodeCrypto from "node:crypto";

import {
  type ClaudeNativeToolInput,
  type ClaudeNativeToolOutput,
  type ClaudeToolPresentation,
  answeredQuestionCard,
  claudeNativeToolInputFromUnknown,
  claudeToolPresentationsFromAssistantMessage,
  claudeToolResultEntriesFromMessage,
  claudeToolTurnItem,
  claudeToolUseBlocksFromAssistantMessage,
  classifyClaudeNativeTool,
  claudeSdkUserInputAnswers,
  claudeUserInputQuestions,
  isClaudeToolResultError,
  providerRequestKindFromClaudeTool,
  summarizeClaudeToolRequest,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { resolveTarget } from "../pullRequest/pullRequestTarget.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { forkParked } from "../serverActivation.ts";
import { LOCAL_SESSION_REQUEST_NOTE } from "./localSessionRequest.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import {
  threadPullRequestKeyOf,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import {
  API_BASE,
  API_ROOT,
  ClaudeCloudSessionsError,
  eventsBody,
  makeClaudeCloudHttp,
  type ClaudeAccountRef,
} from "./ClaudeCloudHttp.ts";
import {
  cloudPermissionRequests,
  cloudResolutionOutcome,
  cloudToolResultIds,
  isCloudUserInputRequest,
  recordOf,
  type CloudPermissionRequest,
} from "./ClaudeCloudPermissions.ts";
import { downloadSentFiles } from "./ClaudeCloudQueryRunner.ts";

const IDLE_INTERVAL = Duration.seconds(60);
// Past this the task runs locally; the client classifies while the user types to stay ahead of it.
const PLACEMENT_TIMEOUT = Duration.seconds(15);
const BUSY_INTERVAL = Duration.seconds(5);
// Sessions with an event this recent keep a live event stream open; older ones rely on polling.
const WATCH_WINDOW_MS = 30 * 60 * 1000;
// Batches an event burst (a tool call and its result) into one sync.
const WAKE_DEBOUNCE = Duration.millis(400);
const STREAM_RECONNECT_DELAY = Duration.seconds(5);
// T3-side edits to an idle mirror (rename, deletion, stale working flag) are fixed within this.
const QUIET_RECHECK_MS = 5 * 60 * 1000;
const SESSION_PAGE_LIMIT = 50;
const EVENT_PAGE_LIMIT = 200;
const EVENT_ID_PREFIX = "claude-cloud";
const isProjectionStoreThreadNotFoundError = Schema.is(
  ProjectionStore.ProjectionStoreThreadNotFoundError,
);
const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

const CloudSession = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.String),
  worker_status: Schema.optional(Schema.String),
  environment_kind: Schema.optional(Schema.String),
  created_at: Schema.String,
  last_event_at: Schema.optional(Schema.NullOr(Schema.String)),
  config: Schema.optional(
    Schema.Struct({
      model: Schema.optional(Schema.String),
      sources: Schema.optional(
        Schema.Array(
          Schema.Struct({
            type: Schema.optional(Schema.String),
            url: Schema.optional(Schema.String),
          }),
        ),
      ),
      outcomes: Schema.optional(
        Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              type: Schema.optional(Schema.String),
              git_info: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    branches: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
                  }),
                ),
              ),
            }),
          ),
        ),
      ),
    }),
  ),
});
export type CloudSession = typeof CloudSession.Type;

const CloudSessionPage = Schema.Struct({
  data: Schema.Array(CloudSession),
});

const CloudEvent = Schema.Struct({
  sequence_num: Schema.Union([Schema.String, Schema.Number]),
  created_at: Schema.String,
  payload: Schema.optional(Schema.Unknown),
});
type CloudEvent = typeof CloudEvent.Type;

const EnvironmentProviderPage = Schema.Struct({
  environments: Schema.Array(Schema.Struct({ environment_id: Schema.String, kind: Schema.String })),
});

interface CloudAccount extends ClaudeAccountRef {
  readonly instanceId: ProviderInstanceId;
}

function claudeHomePathOf(config: unknown): string {
  const homePath =
    typeof config === "object" && config !== null
      ? (config as { readonly homePath?: unknown }).homePath
      : undefined;
  return typeof homePath === "string" ? homePath.trim() : "";
}

/** Same order as the Claude CLI: Anthropic's cloud first, then anything that is not a bridge. */
export function chooseCloudEnvironment<E extends { readonly kind: string }>(
  environments: ReadonlyArray<E>,
): E | undefined {
  return (
    environments.find((environment) => environment.kind === "anthropic_cloud") ??
    environments.find((environment) => environment.kind !== "bridge")
  );
}

const CreatedSession = Schema.Struct({
  id: Schema.optional(Schema.String),
  session: Schema.optional(Schema.Struct({ id: Schema.String })),
});

const CloudEventPage = Schema.Struct({
  data: Schema.Array(CloudEvent),
  next_cursor: Schema.optional(Schema.NullOr(Schema.String)),
});

export interface CloudRepository {
  readonly owner: string;
  readonly name: string;
}

interface CloudMessage {
  readonly sequence: string;
  /** Echoes the id T3 sent the prompt with, so the mirror can skip its own messages. */
  readonly uuid: string | null;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

/** "bridge" sessions are Remote Control views of a local session, which T3 already shows. */
export function isMirroredCloudSession(session: CloudSession): boolean {
  return session.environment_kind !== "bridge";
}

function isCloudSessionArchived(session: CloudSession): boolean {
  return session.status === "archived";
}

function cloudSessionIdOf(threadId: string): string | null {
  return isClaudeCloudThreadId(threadId)
    ? threadId.slice(CLAUDE_CLOUD_THREAD_ID_PREFIX.length)
    : null;
}

function isCloudSessionBusy(session: CloudSession): boolean {
  return session.worker_status === "running";
}

/** Busy or recently active sessions get a live event stream; the rest are only polled. */
export function shouldStreamCloudSession(session: CloudSession, now: number): boolean {
  return (
    isCloudSessionBusy(session) ||
    now - Date.parse(session.last_event_at ?? session.created_at) < WATCH_WINDOW_MS
  );
}

interface PlacementStatus {
  readonly refName: string | null;
  readonly isDefaultRef: boolean;
  readonly hasWorkingTreeChanges: boolean;
  readonly hasUpstream: boolean;
  readonly aheadCount: number;
}

/** GitHub lacks some of the branch, so a cloud session would clone an older copy. */
export function branchNeedsPush(status: PlacementStatus): boolean {
  return !status.hasUpstream || status.aheadCount > 0;
}

/** Starting in the cloud pushes the root's branch first; a remote base pushes nothing. */
export function placementPushRequired(status: PlacementStatus, remoteBaseBranch?: string): boolean {
  return remoteBaseBranchName(remoteBaseBranch) === null && branchNeedsPush(status);
}

/** The GitHub branch behind a remote worktree base; null when the task uses the project root's branch. */
export function remoteBaseBranchName(baseBranch: string | undefined): string | null {
  const name = baseBranch?.replace(/^refs\/heads\//, "").replace(/^origin\//, "");
  return name === undefined || name === "" || name === "HEAD" ? null : name;
}

/** Checks that need no model. A reason keeps the task on this machine; null asks the classifier. */
export function localOnlyReason(
  status: PlacementStatus,
  worktreeBaseBranch?: string,
  remoteBaseBranch?: string,
): string | null {
  // The cloud clones the remote base from GitHub, so the root's branch and files are not involved.
  if (remoteBaseBranchName(remoteBaseBranch) !== null) return null;
  if (status.refName === null) return "No branch is checked out";
  // The cloud clones the root's branch, so a worktree based elsewhere is not what it would run.
  if (status.hasWorkingTreeChanges && worktreeBaseBranch !== status.refName) {
    return "Uncommitted changes exist only on this machine";
  }
  // Pushing for the user is fine on a feature branch, never straight onto the default branch.
  if (status.isDefaultRef && branchNeedsPush(status)) {
    return "Unpushed commits on the default branch stay local";
  }
  return null;
}

const placementOverloadReason = "This machine is overloaded";

/** Memory, IO and disk pressure end or stall local turns; CPU only slows them. */
const hostIsOverloaded = (pressure: HostPressure) =>
  pressure.memory === "severe" || pressure.io === "severe" || pressure.disk === "severe";

/**
 * Places a task from the project's git status. A model answer is always respected; the machine's
 * pressure only decides when the classifier fails or times out.
 */
export const placeTask = Effect.fn("ClaudeCloudSessions.placeTask")(function* <E>(input: {
  readonly status: PlacementStatus;
  readonly worktreeBaseBranch?: string | undefined;
  readonly remoteBaseBranch?: string | undefined;
  readonly classify: Effect.Effect<Pick<ClaudeCloudPlacementResult, "placement" | "reason">, E>;
  readonly readPressure: Effect.Effect<HostPressure>;
}) {
  const reason = localOnlyReason(input.status, input.worktreeBaseBranch, input.remoteBaseBranch);
  if (reason !== null) {
    return { placement: "local", reason, pushRequired: false } satisfies ClaudeCloudPlacementResult;
  }
  const pushRequired = placementPushRequired(input.status, input.remoteBaseBranch);
  const generated = yield* input.classify.pipe(
    Effect.timeout(PLACEMENT_TIMEOUT),
    Effect.asSome,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Claude cloud placement failed", { cause }).pipe(
            Effect.as(Option.none()),
          ),
    ),
  );
  if (Option.isSome(generated)) {
    return {
      placement: generated.value.placement,
      reason:
        generated.value.reason ||
        (generated.value.placement === "cloud"
          ? "The task does not need this machine"
          : "The task needs this machine"),
      pushRequired: generated.value.placement === "cloud" && pushRequired,
    } satisfies ClaudeCloudPlacementResult;
  }
  const pressure = yield* input.readPressure.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(CALM_HOST_PRESSURE),
    ),
  );
  return hostIsOverloaded(pressure)
    ? ({
        placement: "cloud",
        reason: placementOverloadReason,
        pushRequired,
      } satisfies ClaudeCloudPlacementResult)
    : ({
        placement: "local",
        reason: "Could not classify the task",
        pushRequired: false,
      } satisfies ClaudeCloudPlacementResult);
});

export function gitHubRepository(url: string | undefined): CloudRepository | null {
  const match =
    url === undefined ? null : /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url);
  return match?.[1] && match[2]
    ? { owner: match[1].toLowerCase(), name: match[2].toLowerCase() }
    : null;
}

/** The project comes first: mirroring starts a session in the project of its first source. */
export function cloudSessionSources(
  repo: string,
  branch: string,
  extraRepositories: ReadonlyArray<string>,
) {
  const seen = new Set([repo.toLowerCase()]);
  const extras = extraRepositories.flatMap((entry) => {
    const repository = gitHubRepository(`https://github.com/${entry.trim()}`);
    const key = repository && `${repository.owner}/${repository.name}`;
    if (key === null || seen.has(key)) return [];
    seen.add(key);
    return [{ type: "git_repository" as const, url: `https://github.com/${entry.trim()}` }];
  });
  return [
    { type: "git_repository" as const, url: `https://github.com/${repo}`, revision: branch },
    ...extras,
  ];
}

/**
 * The repositories a session may be about: its first, then the others it clones that are not the
 * user's extra repositories, which every session gets.
 */
export function cloudSessionRepositories(
  session: CloudSession,
  extraRepositories: ReadonlyArray<string>,
): ReadonlyArray<CloudRepository> {
  const extras = extraRepositories.map((entry) =>
    gitHubRepository(`https://github.com/${entry.trim()}`),
  );
  return (session.config?.sources ?? [])
    .flatMap((source) => {
      const repository = source.type === "git_repository" ? gitHubRepository(source.url) : null;
      return repository === null ? [] : [repository];
    })
    .filter(
      ({ owner, name }, index) =>
        index === 0 || !extras.some((extra) => extra?.owner === owner && extra.name === name),
    );
}

const CLOUD_CHECKOUT_PATTERN = /\/home\/user\/([\w.-]*[\w-])/gu;

/**
 * The project whose checkout the most tool calls name; the earlier one on a tie. The Claude app
 * can open a session with every repository used before, so the list alone does not tell.
 */
function cloudSessionWorkProject(
  candidates: ReadonlyArray<CloudSessionProject>,
  toolInputs: ReadonlyArray<string>,
): ProjectId | undefined {
  const calls = new Map<string, number>();
  for (const input of toolInputs) {
    const names = Array.from(input.matchAll(CLOUD_CHECKOUT_PATTERN), (match) =>
      match[1]!.toLowerCase(),
    );
    for (const name of new Set(names)) calls.set(name, (calls.get(name) ?? 0) + 1);
  }
  let work: CloudSessionProject | undefined;
  let workCalls = 0;
  for (const candidate of candidates) {
    const count = calls.get(candidate.repository.name) ?? 0;
    if (count <= workCalls) continue;
    work = candidate;
    workCalls = count;
  }
  return work?.projectId;
}

/** The project a session's thread belongs to: the one it works in, until the user moves it. */
export function cloudSessionPlacement(input: {
  readonly candidates: ReadonlyArray<CloudSessionProject>;
  readonly listedProjectId: ProjectId;
  readonly currentProjectId: ProjectId | null;
  /** `workProjectId` at the last sync; unknown after a restart, when the stored calls tell instead. */
  readonly syncedWorkProjectId: ProjectId | undefined;
  readonly storedInputs: ReadonlyArray<string>;
  readonly newInputs: ReadonlyArray<string>;
}): { readonly projectId: ProjectId; readonly workProjectId: ProjectId } {
  const { candidates, listedProjectId, currentProjectId, syncedWorkProjectId, storedInputs } =
    input;
  const workProject = (toolInputs: ReadonlyArray<string>) =>
    cloudSessionWorkProject(candidates, toolInputs) ?? listedProjectId;
  const workProjectId = workProject([...storedInputs, ...input.newInputs]);
  const movedByUser =
    currentProjectId !== null &&
    currentProjectId !== (syncedWorkProjectId ?? listedProjectId) &&
    (syncedWorkProjectId !== undefined || currentProjectId !== workProject(storedInputs));
  return { projectId: movedByUser ? currentProjectId : workProjectId, workProjectId };
}

function toolItemInput(item: OrchestrationV2TurnItem): string {
  switch (item.type) {
    case "command_execution":
      return item.input;
    case "file_change":
      return item.fileName;
    case "dynamic_tool":
      return JSON.stringify(item.input) ?? "";
    case "subagent":
      return item.prompt;
    default:
      return "";
  }
}

/** The cloud suffixes the branch T3 requests, so only the session knows the name its PR uses. */
export function cloudSessionBranch(session: CloudSession): string | null {
  const outcome = session.config?.outcomes?.find(({ type }) => type === "git_repository");
  return outcome?.git_info?.branches?.[0]?.trim() || null;
}

const CLOUD_PR_IMAGE_PATTERN = /\[([^\]\n]*)\]\((`{2,}) (https:\/\/github\.com\/\S+?)\)? \2\)?/gu;
const IMAGE_FILE_PATTERN = /\.(?:png|jpe?g|gif|webp|svg)$/iu;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;

/**
 * Image links a cloud agent writes into its PR reach GitHub as ``[alt](`` url ``)``, a code span
 * GitHub shows as text. Only files in the PR's own repository are turned back into images, pinned
 * to the head commit so they survive the branch being deleted on merge.
 */
export function undefangCloudPullRequestImages(
  body: string,
  head: { readonly repository: string; readonly branch: string; readonly sha?: string | undefined },
): string {
  const ownFiles = `/${head.repository.toLowerCase()}/blob/`;
  const branchPath = `/blob/${head.branch}/`;
  return body.replace(CLOUD_PR_IMAGE_PATTERN, (match, alt: string, _ticks: string, raw: string) => {
    const url = URL.parse(raw);
    if (
      url === null ||
      !url.pathname.toLowerCase().startsWith(ownFiles) ||
      !IMAGE_FILE_PATTERN.test(url.pathname)
    ) {
      return match;
    }
    const pathname =
      head.sha !== undefined && COMMIT_SHA_PATTERN.test(head.sha)
        ? url.pathname.replace(branchPath, `/blob/${head.sha}/`)
        : url.pathname;
    if (!url.searchParams.has("raw")) url.searchParams.set("raw", "true");
    return `![${alt}](${url.origin}${pathname}${url.search})`;
  });
}

interface CloudSessionProject {
  readonly repository: CloudRepository;
  /** Absent when this machine has no project for the repository. */
  readonly projectId: ProjectId | undefined;
}

type MatchableProject = Pick<OrchestrationProjectShell, "id" | "archivedAt" | "repositoryIdentity">;

/** A fork's identity prefers `upstream`, while cloud sessions run on `origin`, so either matches. */
export function projectForRepository(
  projects: ReadonlyArray<MatchableProject>,
  repository: CloudRepository,
): MatchableProject | undefined {
  return projects.find((project) => {
    const identity = project.repositoryIdentity;
    if (project.archivedAt != null || identity == null) return false;
    return [identity.locator.remoteUrl, identity.origin?.remoteUrl].some((url) => {
      const candidate = gitHubRepository(url);
      return candidate?.owner === repository.owner && candidate.name === repository.name;
    });
  });
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
        ? [(block as { text: string }).text.trim()]
        : [],
    )
    .filter((text) => text.length > 0)
    .join("\n");
}

/**
 * Keeps the visible conversation: user prompts and assistant text, not tool traffic. With a
 * launch's tool use id, keeps that subagent's text instead; its prompt comes from the launch.
 */
export function cloudMessages(
  events: ReadonlyArray<CloudEvent>,
  scope: string | null = null,
): ReadonlyArray<CloudMessage> {
  return events.flatMap((event) => {
    const payload = event.payload as
      | {
          type?: unknown;
          uuid?: unknown;
          isSidechain?: unknown;
          isMeta?: unknown;
          isSynthetic?: unknown;
          parent_tool_use_id?: unknown;
          message?: { content?: unknown };
        }
      | undefined;
    if (payload?.type !== "user" && payload?.type !== "assistant") return [];
    // Synthetic user frames are harness notes (image resize hints, hook feedback), not prompts.
    if (payload.isMeta === true || payload.isSynthetic === true) return [];
    if (
      scope === null
        ? payload.isSidechain === true || payload.parent_tool_use_id != null
        : payload.parent_tool_use_id !== scope || payload.type !== "assistant"
    ) {
      return [];
    }
    const text = textOf(payload.message?.content);
    if (text.length === 0) return [];
    return [
      {
        sequence: String(event.sequence_num),
        uuid: typeof payload.uuid === "string" ? payload.uuid : null,
        role: payload.type,
        text,
        createdAt: event.created_at,
      },
    ];
  });
}

function cloudThreadId(sessionId: string): ThreadId {
  return ThreadId.make(`${CLAUDE_CLOUD_THREAD_ID_PREFIX}${sessionId}`);
}

function messageEvents(
  threadId: ThreadId,
  message: CloudMessage,
  ordinal: number,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const key = `${threadId}:${message.sequence}`;
  const messageId = MessageId.make(`${EVENT_ID_PREFIX}:message:${key}`);
  const at = DateTime.makeUnsafe(message.createdAt);
  const common = {
    id: TurnItemId.make(`${EVENT_ID_PREFIX}:turn-item:${key}`),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const turnItem: OrchestrationV2TurnItem =
    message.role === "user"
      ? {
          ...common,
          createdBy: "user",
          creationSource: "server",
          type: "user_message",
          messageId,
          inputIntent: "turn_start",
          text: message.text,
          attachments: [],
        }
      : { ...common, type: "assistant_message", messageId, text: message.text, streaming: false };
  return [
    {
      id: EventId.make(`${EVENT_ID_PREFIX}:message-event:${key}`),
      type: "message.updated",
      threadId,
      occurredAt: at,
      payload: {
        createdBy: message.role === "user" ? "user" : "agent",
        creationSource: "server",
        id: messageId,
        threadId,
        runId: null,
        nodeId: null,
        role: message.role,
        text: message.text,
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
      },
    },
    {
      id: EventId.make(`${EVENT_ID_PREFIX}:turn-item-event:${key}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: at,
      payload: turnItem,
    },
  ];
}

const CLOUD_TOOL_ITEM_MARKER = ":tool:";
const CLOUD_REQUEST_ITEM_MARKER = ":request:";
// Background-task controls have no useful row of their own; the mirror leaves them out.
const CLOUD_HIDDEN_TOOLS = new Set(["taskstop", "sendmessage", "monitor"]);
const CLOUD_SUBAGENT_TOOLS = new Set(["agent", "task"]);

type CloudSdkMessage = Parameters<typeof claudeToolResultEntriesFromMessage>[0];

interface CloudToolCall {
  readonly sequence: string;
  /** Position among the tool uses of its frame. */
  readonly index: number;
  readonly toolUseId: string;
  readonly toolName: string;
  readonly input: ClaudeNativeToolInput;
  readonly presentation: ClaudeToolPresentation | undefined;
  readonly startedAt: string;
  readonly result: {
    readonly sequence: string;
    readonly output: ClaudeNativeToolOutput;
    readonly failed: boolean;
    readonly completedAt: string;
  } | null;
  /** Set on subagent launches: what the subagent has done so far, from its sidechain frames. */
  readonly subagent?: {
    readonly description: string;
    readonly prompt: string;
    readonly toolCount: number;
    readonly lastTool: string | null;
  };
  /** A background launch: its result only ACKs the launch, so it runs until its task ends. */
  readonly backgroundRunning?: boolean;
}

function isCloudAsyncLaunchAck(output: ClaudeNativeToolOutput): boolean {
  if (output.type === "structured_tool_use_result" && recordOf(output.value)?.isAsync === true) {
    return true;
  }
  return cloudToolResultText(output).startsWith("Async agent launched successfully.");
}

/** A background launch's end: its task_notification, or leaving the background task list. */
function settleCloudBackgroundLaunches(
  calls: Map<string, CloudToolCall>,
  taskToolUseIds: ReadonlyMap<string, string>,
  event: CloudEvent,
  payload: Record<string, unknown>,
): void {
  if (payload.subtype === "task_notification") {
    const call =
      calls.get(String(payload.tool_use_id)) ??
      calls.get(taskToolUseIds.get(String(payload.task_id)) ?? "");
    if (call?.backgroundRunning === undefined) return;
    const summary = typeof payload.summary === "string" ? payload.summary : "";
    calls.set(call.toolUseId, {
      ...call,
      backgroundRunning: false,
      result: {
        sequence: String(event.sequence_num),
        output: { type: "content_block", value: summary },
        failed: payload.status !== "completed",
        completedAt: event.created_at,
      },
    });
    return;
  }
  if (payload.subtype !== "background_tasks_changed" || !Array.isArray(payload.tasks)) return;
  const active = new Set(
    payload.tasks.flatMap((task) => {
      const toolUseId = taskToolUseIds.get(String(recordOf(task)?.task_id));
      return toolUseId === undefined ? [] : [toolUseId];
    }),
  );
  for (const call of calls.values()) {
    if (call.backgroundRunning === true && !active.has(call.toolUseId)) {
      calls.set(call.toolUseId, { ...call, backgroundRunning: false });
    }
  }
}

/**
 * Tool calls of the main conversation, or with a launch's tool use id of that subagent, each
 * paired with its result when one has arrived.
 */
export function cloudToolCalls(
  events: ReadonlyArray<CloudEvent>,
  scope: string | null = null,
): ReadonlyArray<CloudToolCall> {
  const calls = new Map<string, CloudToolCall>();
  const taskToolUseIds = new Map<string, string>();
  for (const event of events) {
    const payload = event.payload as
      | { type?: unknown; isSidechain?: unknown; parent_tool_use_id?: unknown }
      | undefined;
    if (scope === null && payload?.type === "system") {
      const system = payload as Record<string, unknown>;
      // A resume's task_started names its SendMessage call; the task stays with its launch.
      if (system.subtype === "task_started" && calls.has(String(system.tool_use_id))) {
        taskToolUseIds.set(String(system.task_id), String(system.tool_use_id));
      }
      settleCloudBackgroundLaunches(calls, taskToolUseIds, event, system);
      continue;
    }
    if (payload?.type !== "user" && payload?.type !== "assistant") continue;
    const parentToolUseId =
      typeof payload.parent_tool_use_id === "string" ? payload.parent_tool_use_id : null;
    if (parentToolUseId !== scope) {
      const launch = parentToolUseId === null ? undefined : calls.get(parentToolUseId);
      if (launch?.subagent === undefined || payload.type !== "assistant") continue;
      const used = claudeToolUseBlocksFromAssistantMessage(payload as unknown as CloudSdkMessage);
      if (used.length === 0) continue;
      calls.set(launch.toolUseId, {
        ...launch,
        subagent: {
          ...launch.subagent,
          toolCount: launch.subagent.toolCount + used.length,
          lastTool: used.at(-1)!.name,
        },
      });
      continue;
    }
    if (scope === null && payload.isSidechain === true) continue;
    const message = payload as unknown as CloudSdkMessage;
    if (payload.type === "assistant") {
      const presentations = claudeToolPresentationsFromAssistantMessage(message);
      for (const [index, block] of claudeToolUseBlocksFromAssistantMessage(message).entries()) {
        const normalizedName = classifyClaudeNativeTool(block.name).normalizedName;
        if (CLOUD_HIDDEN_TOOLS.has(normalizedName)) continue;
        const input = recordOf(block.input);
        const description = [input?.description, input?.subagent_type].find(
          (value): value is string => typeof value === "string" && value.trim().length > 0,
        );
        calls.set(block.id, {
          sequence: String(event.sequence_num),
          index,
          toolUseId: block.id,
          toolName: block.name,
          input: claudeNativeToolInputFromUnknown(block.input),
          presentation: presentations.get(block.id),
          startedAt: event.created_at,
          result: null,
          ...(CLOUD_SUBAGENT_TOOLS.has(normalizedName)
            ? {
                subagent: {
                  description: description?.trim() ?? block.name,
                  prompt: typeof input?.prompt === "string" ? input.prompt : "",
                  toolCount: 0,
                  lastTool: null,
                },
              }
            : {}),
        });
      }
    }
    for (const { toolResult, output } of claudeToolResultEntriesFromMessage(message)) {
      const call = calls.get(toolResult.tool_use_id);
      if (call === undefined) continue;
      if (scope === null && call.subagent !== undefined && isCloudAsyncLaunchAck(output)) {
        calls.set(call.toolUseId, { ...call, backgroundRunning: true });
        continue;
      }
      calls.set(call.toolUseId, {
        ...call,
        result: {
          sequence: String(event.sequence_num),
          output,
          failed: isClaudeToolResultError(toolResult),
          completedAt: event.created_at,
        },
      });
    }
  }
  return [...calls.values()];
}

export function cloudToolItemSequence(itemId: string): number | null {
  if (!itemId.includes(CLOUD_TOOL_ITEM_MARKER) && !itemId.includes(CLOUD_REQUEST_ITEM_MARKER)) {
    return null;
  }
  const sequence = Number(itemId.split(":").at(-1));
  return Number.isFinite(sequence) ? sequence : null;
}

/** The row title of a subagent launch: its task, then how far it got while it runs. */
export function cloudSubagentTitle(call: CloudToolCall): string | undefined {
  if (call.subagent === undefined) return undefined;
  const title = `Agent: ${call.subagent.description}`;
  const progress = cloudSubagentProgress(call);
  return progress === undefined ? title : `${title} · ${progress}`;
}

function cloudSubagentProgress(call: CloudToolCall): string | undefined {
  const subagent = call.subagent;
  if (subagent === undefined || subagent.toolCount === 0) return undefined;
  const tools = `${subagent.toolCount} ${subagent.toolCount === 1 ? "tool" : "tools"}`;
  return call.result === null && subagent.lastTool !== null
    ? `${tools} · ${subagent.lastTool}`
    : tools;
}

function cloudToolItemId(threadId: ThreadId, call: CloudToolCall): TurnItemId {
  return TurnItemId.make(
    `${EVENT_ID_PREFIX}:turn-item:${threadId}${CLOUD_TOOL_ITEM_MARKER}${call.toolUseId}:${call.sequence}`,
  );
}

/**
 * A row's first write keeps a fixed event id; rewrites can return to an earlier status (running,
 * interrupted, running again), so each poll's nonce keeps their ids unused.
 */
export function cloudRevision(known: OrchestrationV2TurnItem | undefined, nonce: number): string {
  return known === undefined ? "" : `:r${nonce}`;
}

/**
 * A write with no new cloud event (a revival or status change only) would repeat the last
 * metadata event id, so it takes the poll's nonce. So does a project move: after a restart, old
 * events that made no item count as new again.
 */
export function cloudThreadUpdatedEventId(input: {
  readonly threadId: ThreadId;
  readonly lastSequence: number;
  readonly afterSequence: number;
  readonly updatedAt: DateTime.Utc;
  readonly branch: string | null;
  readonly working: boolean;
  readonly moved: boolean;
  readonly nonce: number;
}): EventId {
  const base = `${EVENT_ID_PREFIX}:thread:${input.threadId}:updated:${input.lastSequence}`;
  const state = `${DateTime.toEpochMillis(input.updatedAt)}:${input.branch ?? ""}:${input.working ? "working" : "idle"}`;
  const repeats = input.moved || input.lastSequence <= input.afterSequence;
  const revision = repeats ? `:r${input.nonce}` : "";
  return EventId.make(`${base}:${state}${revision}`);
}

/** A thread read that finds no thread yields null; any other failure still fails. */
export function orNullWhenThreadMissing<A>(
  read: Effect.Effect<A, Orchestrator.OrchestratorV2Error>,
): Effect.Effect<A | null, Orchestrator.OrchestratorV2Error> {
  return read.pipe(
    Effect.catchIf(
      (error) => isProjectionStoreThreadNotFoundError(error.cause),
      () => Effect.succeed(null),
    ),
  );
}

/** The sequence of the last turn end (`result` frame) in `events`, or -Infinity. */
export function cloudLastTurnEnd(events: ReadonlyArray<CloudEvent>): number {
  return events.reduce(
    (latest, event) =>
      recordOf(event.payload)?.type === "result"
        ? Math.max(latest, Number(event.sequence_num))
        : latest,
    -Infinity,
  );
}

/** Each subagent's frames, keyed by its launch's tool use id. */
export function cloudFramesByLaunch(
  events: ReadonlyArray<CloudEvent>,
): ReadonlyMap<string, ReadonlyArray<CloudEvent>> {
  const frames = new Map<string, Array<CloudEvent>>();
  for (const event of events) {
    const launchId = recordOf(event.payload)?.parent_tool_use_id;
    if (typeof launchId !== "string") continue;
    const list = frames.get(launchId);
    if (list === undefined) frames.set(launchId, [event]);
    else list.push(event);
  }
  return frames;
}

/** Launches whose subagent has a call waiting on an ask: the launch has not stopped either. */
export function cloudLaunchesAwaitingAsks(
  framesByLaunch: ReadonlyMap<string, ReadonlyArray<CloudEvent>>,
  awaitingAsks: ReadonlySet<string>,
): ReadonlySet<string> {
  if (awaitingAsks.size === 0) return new Set();
  return new Set(
    [...framesByLaunch].flatMap(([launchId, frames]) =>
      cloudToolCalls(frames, launchId).some((call) => awaitingAsks.has(call.toolUseId))
        ? [launchId]
        : [],
    ),
  );
}

// A call without a result in a session that stopped will never get one.
function cloudToolStatus(call: CloudToolCall, running: boolean) {
  return call.result
    ? call.result.failed
      ? ("failed" as const)
      : ("completed" as const)
    : running
      ? ("running" as const)
      : ("interrupted" as const);
}

/**
 * The child thread, subagent node and child root of a cloud subagent launch. Hashed so the id
 * stays short and never starts with the cloud thread prefix; every machine derives the same ones.
 */
export function cloudSubagentIds(sessionId: string, toolUseId: string) {
  const hash = NodeCrypto.createHash("sha256")
    .update(`${EVENT_ID_PREFIX}:${sessionId}:agent:${toolUseId}`)
    .digest("hex")
    .slice(0, 16);
  return {
    childThreadId: ThreadId.make(`thread:claude-cloud-agent:${hash}`),
    nodeId: NodeId.make(`node:claude-cloud-agent:${hash}`),
    childRootNodeId: NodeId.make(`node:claude-cloud-agent-root:${hash}`),
  };
}

/**
 * New calls past the synced point, and known running ones whose status changed, or whose
 * subagent made progress (their event id carries both).
 */
export function cloudToolCallNeedsWrite(
  call: CloudToolCall,
  knownStatus: string | undefined,
  sync: {
    afterSequence: number;
    lastRunEndedAt: number;
    sessionRunning: boolean;
    /** The last turn end seen; rows before it belong to a finished turn. */
    turnEndSequence?: number;
  },
  knownTitle?: string | null,
): boolean {
  if (knownStatus === undefined) {
    return (
      Number(call.sequence) > sync.afterSequence && Date.parse(call.startedAt) > sync.lastRunEndedAt
    );
  }
  // Restart recovery cancels rows and an idle worker_status blip interrupts them: a result still
  // completes them, and while the session runs the current turn's rows run again.
  if (knownStatus === "cancelled" || knownStatus === "interrupted") {
    return (
      call.result !== null ||
      (sync.sessionRunning && Number(call.sequence) > (sync.turnEndSequence ?? 0))
    );
  }
  if (knownStatus !== "running") return false;
  if (call.result !== null || !sync.sessionRunning) return true;
  const title = cloudSubagentTitle(call);
  return title !== undefined && title !== knownTitle;
}

function toolEvents(
  threadId: ThreadId,
  call: CloudToolCall,
  ordinal: number,
  sessionRunning: boolean,
  nodeId: NodeId | null = null,
  revision = "",
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const key = `${threadId}${CLOUD_TOOL_ITEM_MARKER}${call.toolUseId}:${call.sequence}`;
  const startedAt = DateTime.makeUnsafe(call.startedAt);
  const status = cloudToolStatus(call, sessionRunning);
  const finishedAt =
    status === "running" ? null : DateTime.makeUnsafe(call.result?.completedAt ?? call.startedAt);
  const updatedAt = finishedAt ?? startedAt;
  const turnItem = claudeToolTurnItem({
    toolName: call.toolName,
    classification: classifyClaudeNativeTool(call.toolName),
    toolInput: call.input,
    output: call.result?.output ?? { type: "none" },
    presentation: call.presentation,
    base: {
      id: cloudToolItemId(threadId, call),
      threadId,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status,
      startedAt,
      completedAt: finishedAt,
      updatedAt,
    },
  });
  const subagentTitle = cloudSubagentTitle(call);
  const progress = call.subagent === undefined ? "" : `:${call.subagent.toolCount}`;
  return [
    {
      id: EventId.make(`${EVENT_ID_PREFIX}:turn-item-event:${key}:${status}${progress}${revision}`),
      type: "turn-item.updated",
      threadId,
      ...(nodeId === null ? {} : { nodeId }),
      occurredAt: updatedAt,
      payload: subagentTitle === undefined ? turnItem : { ...turnItem, title: subagentTitle },
    },
  ];
}

function cloudToolResultText(output: ClaudeNativeToolOutput): string {
  if (output.type === "content_block") return textOf(output.value);
  if (output.type === "structured_tool_use_result") {
    return textOf(recordOf(output.value)?.content) || textOf(output.fallbackValue);
  }
  return "";
}

const GITHUB_PULL_REQUEST_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const GITHUB_PULL_REQUEST_HTML_URL =
  /"html_url"\s*:\s*"(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)"/;
// `gh api` also takes `{owner}/{repo}` or `:owner/:repo` placeholders for the current repository.
const REST_PULLS_COLLECTION = /\brepos\/[\w.{}:-]+\/[\w.{}:-]+\/pulls(?![\w/])/;

// `gh api` and curl POST once a field or body is given; without one, or with GET, they only read.
const GITHUB_API_CLIENTS = [
  {
    args: /\bgh\s+api\b(.*)/,
    method: /(?:\s-X|--method)[\s=]*['"]?([A-Za-z]+)/,
    body: /\s(?:-[fF]|--field|--raw-field|--input)[\s=]/,
  },
  {
    args: /\bcurl\b(.*api\.github\.com\/.*)/,
    method: /(?:\s-X|--request)[\s=]*['"]?([A-Za-z]+)/,
    body: /\s(?:-d|--data(?:-raw|-binary)?|--json)[\s=]/,
    // `-G` sends the data as a query string on a GET.
    read: /\s(?:-G|--get)(?=\s|$)/,
  },
];

function shellLineOpensPullRequest(line: string): boolean {
  return GITHUB_API_CLIENTS.some(({ args, method, body, read }) => {
    const rest = line.match(args)?.[1];
    if (rest === undefined || !REST_PULLS_COLLECTION.test(rest)) return false;
    if (read?.test(rest)) return false;
    const verb = rest.match(method)?.[1]?.toUpperCase();
    return verb === undefined ? body.test(rest) : verb === "POST";
  });
}

function shellCommandOpensPullRequest(command: string): boolean {
  if (/\bgh\s+pr\s+create\b/.test(command)) return true;
  if (
    /\b(?:gh\s+api\s+graphql|api\.github\.com\/graphql)\b/.test(command) &&
    /\bcreatePullRequest\b/.test(command)
  ) {
    return true;
  }
  // A `\` line continuation keeps one call's flags together.
  return command
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .some(shellLineOpensPullRequest);
}

// Claude cloud's own PR watch: the agent subscribes to each PR it opens or takes over.
function cloudSubscribedPullRequestUrl(call: CloudToolCall): string | undefined {
  if (!/(?:^|__)subscribe_pr_activity$/i.test(call.toolName)) return undefined;
  if (call.input.type !== "record") return undefined;
  const { owner, repo, pullNumber } = call.input.value;
  if (typeof owner !== "string" || typeof repo !== "string") return undefined;
  const number = Number(pullNumber);
  if (!Number.isInteger(number) || number <= 0) return undefined;
  return `https://github.com/${owner}/${repo}/pull/${number}`;
}

/**
 * Pull requests the cloud agent opened or watches in these events: `gh pr create`, a POST to the
 * REST or GraphQL API (`gh api`, curl), a GitHub tool, or Claude cloud's PR subscription.
 */
export function cloudAgentPullRequestUrls(events: ReadonlyArray<CloudEvent>): string[] {
  const urls = new Set<string>();
  for (const call of cloudToolCalls(events)) {
    if (call.result === null || call.result.failed) continue;
    const subscribed = cloudSubscribedPullRequestUrl(call);
    if (subscribed !== undefined) {
      urls.add(subscribed);
      continue;
    }
    const command =
      call.input.type === "record" && typeof call.input.value.command === "string"
        ? call.input.value.command
        : "";
    const opensPullRequest =
      /(?:^|__)create_pull_request$/i.test(call.toolName) ||
      (classifyClaudeNativeTool(call.toolName).normalizedName === "bash" &&
        shellCommandOpensPullRequest(command));
    if (!opensPullRequest) continue;
    const text = cloudToolResultText(call.result.output);
    // An API response names the new PR in its first `html_url`; its body can link other PRs.
    // `gh pr create` prints the new PR's URL last; earlier matches can be other PRs it mentions.
    const url =
      text.match(GITHUB_PULL_REQUEST_HTML_URL)?.[1] ?? text.match(GITHUB_PULL_REQUEST_URL)?.at(-1);
    if (url !== undefined) urls.add(url);
  }
  return [...urls];
}

/**
 * A subagent launch as the local Claude flow records one: a subagent node, record and row in the
 * parent, linked to a read-only child thread that settles once the subagent ends. The child gets
 * the prompt, then the subagent's text and tool calls not yet among `childItems` (null: no child).
 */
export function cloudSubagentEvents(input: {
  readonly sessionId: string;
  readonly parentThread: OrchestrationV2AppThread;
  readonly launch: CloudToolCall;
  readonly ordinal: number;
  readonly running: boolean;
  readonly writeLaunch: boolean;
  /** From `cloudRevision` of the launch row as last written. */
  readonly revision: string;
  /** This poll's `cloudRevision` nonce, for the child's rows. */
  readonly nonce: number;
  readonly childItems: ReadonlyArray<OrchestrationV2TurnItem> | null;
  readonly events: ReadonlyArray<CloudEvent>;
}): ReadonlyArray<OrchestrationV2DomainEvent> {
  const { launch, parentThread } = input;
  const subagent = launch.subagent;
  if (subagent === undefined) return [];
  const threadId = parentThread.id;
  const { childThreadId, nodeId, childRootNodeId } = cloudSubagentIds(
    input.sessionId,
    launch.toolUseId,
  );
  const driver = ProviderDriverKind.make("claudeAgent");
  const providerInstanceId = parentThread.providerInstanceId;
  const status = cloudToolStatus(launch, input.running);
  const startedAt = DateTime.makeUnsafe(launch.startedAt);
  const completedAt =
    status === "running"
      ? null
      : DateTime.makeUnsafe(launch.result?.completedAt ?? launch.startedAt);
  const updatedAt = completedAt ?? startedAt;
  const progress = cloudSubagentProgress(launch);
  const resultText = launch.result === null ? "" : cloudToolResultText(launch.result.output);
  const result = resultText.length === 0 ? null : resultText;
  const suffix = `${status}:${subagent.toolCount}${input.revision}`;
  const node = {
    runId: null,
    parentNodeId: null,
    status,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt,
    completedAt,
  };
  const scope = { driver, providerInstanceId, occurredAt: updatedAt };
  const conversation = (
    key: string,
    role: "user" | "assistant",
    text: string,
    ordinal: number,
    at: DateTime.Utc,
  ): ReadonlyArray<OrchestrationV2DomainEvent> => {
    const { message, turnItem } = makeSubagentConversationArtifacts({
      messageId: MessageId.make(`${EVENT_ID_PREFIX}:message:${key}`),
      ...(role === "user" ? { senderThreadId: threadId } : {}),
      turnItemId: TurnItemId.make(`${EVENT_ID_PREFIX}:turn-item:${key}`),
      threadId: childThreadId,
      rootNodeId: childRootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      role,
      text,
      ordinal,
      now: at,
    });
    const common = { threadId: childThreadId, nodeId: childRootNodeId, occurredAt: at };
    return [
      {
        ...common,
        id: EventId.make(`${EVENT_ID_PREFIX}:message-event:${key}`),
        type: "message.updated",
        payload: message,
      },
      {
        ...common,
        id: EventId.make(`${EVENT_ID_PREFIX}:turn-item-event:${key}`),
        type: "turn-item.updated",
        payload: turnItem,
      },
    ];
  };
  const childKnown = new Map((input.childItems ?? []).map((item) => [String(item.id), item]));
  const childRunning = status === "running";
  const childEvents = [
    ...cloudMessages(input.events, launch.toolUseId).flatMap((message) =>
      childKnown.has(`${EVENT_ID_PREFIX}:turn-item:${childThreadId}:${message.sequence}`)
        ? []
        : conversation(
            `${childThreadId}:${message.sequence}`,
            "assistant",
            message.text,
            Number(message.sequence) * 100,
            DateTime.makeUnsafe(message.createdAt),
          ),
    ),
    ...cloudToolCalls(input.events, launch.toolUseId).flatMap((call) => {
      const known = childKnown.get(cloudToolItemId(childThreadId, call));
      const sync = { afterSequence: 0, lastRunEndedAt: 0, sessionRunning: childRunning };
      return cloudToolCallNeedsWrite(call, known?.status, sync, known?.title)
        ? toolEvents(
            childThreadId,
            call,
            known?.ordinal ?? Number(call.sequence) * 100 + 1 + call.index,
            childRunning,
            childRootNodeId,
            cloudRevision(known, input.nonce),
          )
        : [];
    }),
  ];
  const childMissing = input.childItems === null;
  if (!input.writeLaunch && !childMissing) return childEvents;
  const childTexts = new Set([
    ...(input.childItems ?? []).flatMap((item) =>
      item.type === "assistant_message" ? [item.text] : [],
    ),
    ...cloudMessages(input.events, launch.toolUseId).map((message) => message.text),
  ]);
  // The result usually repeats the subagent's last message; the child shows it once.
  const resultEvents =
    launch.result === null ||
    completedAt === null ||
    result === null ||
    childTexts.has(result) ||
    childKnown.has(`${EVENT_ID_PREFIX}:turn-item:${childThreadId}:result`)
      ? []
      : conversation(
          `${childThreadId}:result`,
          "assistant",
          result,
          Number(launch.result.sequence) * 100 + 99,
          completedAt,
        );
  const created: ReadonlyArray<OrchestrationV2DomainEvent> = childMissing
    ? [
        {
          id: EventId.make(`${EVENT_ID_PREFIX}:thread:${childThreadId}:created`),
          type: "thread.created",
          threadId: childThreadId,
          providerInstanceId,
          occurredAt: startedAt,
          payload: {
            ...makeSubagentChildThread({
              parentThread,
              childThreadId,
              parentNodeId: nodeId,
              activeProviderThreadId: null,
              providerInstanceId,
              modelSelection: parentThread.modelSelection,
              title: subagentThreadTitle({
                parentTitle: parentThread.title,
                title: subagent.description,
                prompt: subagent.prompt,
                ordinal: 1,
              }),
              now: startedAt,
              createdBy: "agent",
              creationSource: "provider",
            }),
            // The child is not a cloud session of its own; its parent shows the cloud work.
            cloudWorkStartedAt: null,
          },
        },
        ...(subagent.prompt.trim().length === 0
          ? []
          : conversation(`${childThreadId}:prompt`, "user", subagent.prompt, 100, startedAt)),
      ]
    : [];
  return [
    ...created,
    {
      ...scope,
      id: EventId.make(`${EVENT_ID_PREFIX}:node-event:${nodeId}:${suffix}`),
      type: "node.updated",
      threadId,
      nodeId,
      payload: { ...node, id: nodeId, threadId, rootNodeId: nodeId, kind: "subagent" },
    },
    {
      ...scope,
      id: EventId.make(`${EVENT_ID_PREFIX}:subagent-event:${nodeId}:${suffix}`),
      type: "subagent.updated",
      threadId,
      nodeId,
      payload: {
        id: nodeId,
        threadId,
        runId: null,
        parentNodeId: nodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: subagent.prompt,
        title: subagent.description,
        model: null,
        status,
        ...(progress === undefined ? {} : { progress }),
        result,
        startedAt,
        completedAt,
        updatedAt,
      },
    },
    {
      ...scope,
      id: EventId.make(`${EVENT_ID_PREFIX}:node-event:${childRootNodeId}:${suffix}`),
      type: "node.updated",
      threadId: childThreadId,
      nodeId: childRootNodeId,
      payload: {
        ...node,
        id: childRootNodeId,
        threadId: childThreadId,
        rootNodeId: childRootNodeId,
        kind: "root_turn",
      },
    },
    {
      ...scope,
      id: EventId.make(
        `${EVENT_ID_PREFIX}:subagent-item-event:${cloudToolItemId(threadId, launch)}:${suffix}`,
      ),
      type: "turn-item.updated",
      threadId,
      nodeId,
      payload: {
        id: cloudToolItemId(threadId, launch),
        threadId,
        runId: null,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: input.ordinal,
        status,
        title: cloudSubagentTitle(launch) ?? null,
        startedAt,
        completedAt,
        updatedAt,
        type: "subagent",
        subagentId: nodeId,
        origin: "provider_native",
        driver,
        providerInstanceId,
        childThreadId,
        prompt: subagent.prompt,
        ...(progress === undefined ? {} : { progress }),
        result,
      },
    },
    ...childEvents,
    ...resultEvents,
  ];
}

/** Ends the subagents an archived session left running, and the work open in their children. */
export const archivedSubagentEvents = Effect.fn("ClaudeCloudSessions.archivedSubagentEvents")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "nodes" | "subagents" | "turnItems">;
    readonly children: ReadonlyMap<
      string,
      Pick<OrchestrationV2ThreadProjection, "nodes" | "providerTurns" | "turnItems">
    >;
    readonly now: DateTime.Utc;
  }) {
    let next = 0;
    const allocateEventId = () =>
      Effect.succeed(
        EventId.make(
          `${EVENT_ID_PREFIX}:archived:${input.threadId}:${DateTime.toEpochMillis(input.now)}:${next++}`,
        ),
      );
    const events: Array<OrchestrationV2DomainEvent> = [];
    for (const subagent of input.parent.subagents) {
      if (!isOrchestrationV2WorkActive(subagent.status)) continue;
      const common = { status: "interrupted" as const, now: input.now, allocateEventId };
      events.push(
        ...(yield* endOrphanedNativeSubagent({
          ...common,
          projection: input.parent,
          subagentId: subagent.id,
          emitted: events,
        })),
      );
      const child =
        subagent.childThreadId === null ? undefined : input.children.get(subagent.childThreadId);
      if (subagent.childThreadId === null || child === undefined) continue;
      events.push(
        ...(yield* endRunlessRootTurns({
          ...common,
          threadId: subagent.childThreadId,
          providerInstanceId: subagent.providerInstanceId,
          projection: child,
          emitted: events,
        })),
      );
    }
    return events;
  },
);

/**
 * Tool calls still in progress whatever the worker status says: an ask still open, or one
 * allowed whose result has not arrived and whose turn has not ended since. The session read at
 * the start of a poll can lag the log, so an idle worker alone does not end an allowed call.
 */
export function cloudCallsAwaitingAsks(
  events: ReadonlyArray<CloudEvent>,
  requests: ReadonlyArray<CloudPermissionRequest>,
): ReadonlySet<string> {
  const lastTurnEnd = cloudLastTurnEnd(events);
  return new Set(
    requests.flatMap((request) =>
      request.toolUseId !== null &&
      (request.resolution === null ||
        (request.resolution.type === "allow" && lastTurnEnd < Number(request.resolution.sequence)))
        ? [request.toolUseId]
        : [],
    ),
  );
}

export function cloudRuntimeRequestId(threadId: ThreadId, requestId: string): RuntimeRequestId {
  return RuntimeRequestId.make(`${EVENT_ID_PREFIX}:runtime-request:${threadId}:${requestId}`);
}

function cloudRequestItemId(threadId: ThreadId, request: CloudPermissionRequest): TurnItemId {
  return TurnItemId.make(
    `${EVENT_ID_PREFIX}:turn-item:${threadId}${CLOUD_REQUEST_ITEM_MARKER}${request.requestId}:${request.sequence}`,
  );
}

/** A new ask becomes a pending request and its card; a known pending one is closed once it ends. */
export function permissionRequestEvents(
  threadId: ThreadId,
  request: CloudPermissionRequest,
  ordinal: number,
  known: OrchestrationV2RuntimeRequest | undefined,
  knownItem: OrchestrationV2TurnItem | undefined,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const id = cloudRuntimeRequestId(threadId, request.requestId);
  const nodeId = NodeId.make(id);
  const createdAt = DateTime.makeUnsafe(request.createdAt);
  const userInput = isCloudUserInputRequest(request);
  const key = `${threadId}:${request.requestId}`;
  if (known === undefined) {
    // Only an ask still open is worth a card; one already answered stays in the tool call.
    if (request.resolution !== null) return [];
    const nativeRef = {
      driver: ProviderDriverKind.make("claudeAgent"),
      nativeId: request.requestId,
      strength: "strong" as const,
    };
    const toolInput = claudeNativeToolInputFromUnknown(request.input);
    const command = request.input.command;
    const prompt =
      (typeof command === "string" && command.trim() !== "" ? command : undefined) ??
      request.summary ??
      summarizeClaudeToolRequest(request.toolName, toolInput);
    const runtimeRequest: OrchestrationV2RuntimeRequest = {
      id,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: nativeRef,
      kind: userInput ? "user_input" : providerRequestKindFromClaudeTool(request.toolName),
      status: "pending",
      responseCapability: { type: "claude_cloud" },
      createdAt,
      resolvedAt: null,
    };
    const base = {
      id: cloudRequestItemId(threadId, request),
      threadId,
      runId: null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: nativeRef,
      parentItemId: null,
      ordinal,
      status: "waiting" as const,
      title: null,
      startedAt: createdAt,
      completedAt: null,
      updatedAt: createdAt,
    };
    const turnItem: OrchestrationV2TurnItem = userInput
      ? {
          ...base,
          type: "user_input_request",
          requestId: id,
          questions: [...claudeUserInputQuestions(request.input)],
        }
      : {
          ...base,
          type: "approval_request",
          requestId: id,
          requestKind: providerRequestKindFromClaudeTool(request.toolName),
          prompt,
        };
    return [
      {
        id: EventId.make(`${EVENT_ID_PREFIX}:runtime-request-event:${key}:pending`),
        type: "runtime-request.updated",
        threadId,
        nodeId,
        occurredAt: createdAt,
        payload: runtimeRequest,
      },
      {
        id: EventId.make(`${EVENT_ID_PREFIX}:turn-item-event:${key}:waiting`),
        type: "turn-item.updated",
        threadId,
        nodeId,
        occurredAt: createdAt,
        payload: turnItem,
      },
    ];
  }
  const resolution = request.resolution;
  // Answered here already, or still open: either way the cloud log has nothing new to apply.
  if (resolution === null || known.status !== "pending") return [];
  return closedRequestEvents(threadId, request.requestId, known, knownItem, {
    status:
      resolution.type === "cancel"
        ? "cancelled"
        : resolution.type === "expired"
          ? "expired"
          : "resolved",
    declined:
      resolution.type === "deny" || resolution.type === "cancel" || resolution.type === "expired",
    at: DateTime.makeUnsafe(resolution.at),
    suffix: `${resolution.type}:${resolution.sequence}`,
    ...cloudResolutionOutcome(request, resolution),
  });
}

function closedRequestEvents(
  threadId: ThreadId,
  nativeRequestId: string,
  known: OrchestrationV2RuntimeRequest,
  knownItem: OrchestrationV2TurnItem | undefined,
  close: {
    readonly status: "resolved" | "cancelled" | "expired";
    readonly declined: boolean;
    readonly at: DateTime.Utc;
    readonly suffix: string;
    readonly decision?: OrchestrationV2RuntimeRequest["decision"];
    readonly answers?: ProviderUserInputAnswers | undefined;
  },
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const key = `${threadId}:${nativeRequestId}`;
  const { at, answers } = close;
  const resolved: OrchestrationV2RuntimeRequest = {
    ...known,
    status: close.status,
    resolvedAt: at,
    ...(close.decision === undefined ? {} : { decision: close.decision }),
    ...(answers === undefined ? {} : { answers }),
  };
  return [
    {
      id: EventId.make(`${EVENT_ID_PREFIX}:runtime-request-event:${key}:${close.suffix}`),
      type: "runtime-request.updated",
      threadId,
      nodeId: known.nodeId,
      occurredAt: at,
      payload: resolved,
    },
    ...(knownItem === undefined
      ? []
      : [
          {
            id: EventId.make(`${EVENT_ID_PREFIX}:turn-item-event:${key}:${close.suffix}`),
            type: "turn-item.updated" as const,
            threadId,
            nodeId: known.nodeId,
            occurredAt: at,
            payload: {
              ...knownItem,
              ...(knownItem.type === "user_input_request" && answers !== undefined
                ? {
                    questionAnswer: answeredQuestionCard(knownItem, known.id, answers),
                  }
                : {}),
              status: close.declined ? ("cancelled" as const) : ("completed" as const),
              completedAt: at,
              updatedAt: at,
            },
          },
        ]),
  ];
}

/** An archived session answers nothing more, so its open asks expire with it. */
export function archivedSessionRequestEvents(
  threadId: ThreadId,
  requests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  at: DateTime.Utc,
): ReadonlyArray<OrchestrationV2DomainEvent> {
  return requests.flatMap((request) => {
    const nativeId = request.nativeRequestRef?.nativeId;
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "claude_cloud" ||
      nativeId == null
    ) {
      return [];
    }
    const item = items.find(
      (candidate) =>
        (candidate.type === "user_input_request" || candidate.type === "approval_request") &&
        candidate.requestId === request.id,
    );
    return closedRequestEvents(threadId, nativeId, request, item, {
      status: "expired",
      declined: true,
      at,
      suffix: "archived",
    });
  });
}

/**
 * Another client answered before T3's post: the cloud acted on that answer, so T3 swaps its own
 * for it. Null when the log's resolution is T3's own post.
 */
export function foreignResolutionEvents(
  threadId: ThreadId,
  asked: CloudPermissionRequest,
  known: OrchestrationV2RuntimeRequest,
  knownItem: OrchestrationV2TurnItem | undefined,
): ReadonlyArray<OrchestrationV2DomainEvent> | null {
  const resolution = asked.resolution;
  if (resolution === null) return null;
  if ("uuid" in resolution && resolution.uuid === cloudResponseUuid(asked.requestId)) return null;
  const { decision: _decision, feedback: _feedback, answers: _answers, ...open } = known;
  const openItem =
    knownItem?.type === "user_input_request"
      ? (({ questionAnswer: _questionAnswer, ...rest }) => rest)(knownItem)
      : knownItem;
  return permissionRequestEvents(
    threadId,
    asked,
    knownItem?.ordinal ?? 0,
    { ...open, status: "pending", resolvedAt: null },
    openItem,
  );
}

/**
 * An idle session whose log has not moved since the last sync has nothing new to mirror. Calls
 * and asks still open then wait only on the cloud, and refetching their log every tick finds the
 * same events: the first event after them moves `last_event_at`.
 */
export function cloudLogUnchanged(input: {
  readonly sessionRunning: boolean;
  readonly wasRunning: boolean;
  readonly syncedEventAt: string | undefined;
  readonly lastEventAt: string;
}): boolean {
  return !input.sessionRunning && !input.wasRunning && input.syncedEventAt === input.lastEventAt;
}

/** The list fields an idle session's mirror is derived from, without reading the mirror. */
export function cloudQuietKey(input: {
  readonly lastEventAt: string;
  readonly running: boolean;
  readonly title: string;
  readonly branch: string | null;
}): string {
  return JSON.stringify([input.lastEventAt, input.running, input.title, input.branch]);
}

/** Every poll lists every session; one already found unchanged skips its projection read. */
export function cloudSessionStillQuiet(
  quiet: { readonly key: string; readonly checkedAt: number } | undefined,
  key: string,
  now: number,
): boolean {
  return quiet !== undefined && quiet.key === key && now - quiet.checkedAt < QUIET_RECHECK_MS;
}

/** One uuid per ask, so a retried or racing answer is the same event to claude.ai. */
export function cloudResponseUuid(requestId: string): string {
  const hex = NodeCrypto.createHash("sha256").update(`t3-cloud-answer:${requestId}`).digest("hex");
  const variant = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The `control_response` event the claude.ai app posts for an answered ask. */
export function cloudPermissionResponse(
  asked: CloudPermissionRequest,
  answer: Pick<OrchestrationV2RuntimeRequest, "decision" | "answers">,
): unknown {
  const toolUseID = asked.toolUseId ?? asked.requestId;
  const userInput = isCloudUserInputRequest(asked);
  const declined = answer.decision === "decline" || answer.decision === "cancel";
  const response =
    !declined && userInput && answer.answers !== undefined
      ? {
          behavior: "allow",
          toolUseID,
          tool_name: asked.toolName,
          updatedInput: {
            questions: asked.input.questions,
            answers: claudeSdkUserInputAnswers(answer.answers),
          },
        }
      : !declined && !userInput
        ? { behavior: "allow", toolUseID, tool_name: asked.toolName, updatedInput: asked.input }
        : {
            behavior: "deny",
            toolUseID,
            tool_name: asked.toolName,
            message:
              userInput || answer.decision === "cancel"
                ? "User cancelled tool execution."
                : "User declined tool execution.",
          };
  return {
    uuid: cloudResponseUuid(asked.requestId),
    type: "control_response",
    response: { subtype: "success", request_id: asked.requestId, response },
  };
}

function cloudThreadTitle(session: CloudSession): string {
  const title = session.title?.trim();
  return title ? title : "Cloud session";
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const vcsStatus = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const hostResources = yield* HostResources.HostResources;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const sourceControlProviders = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const { eventNames, fileBytes, getJson, post, postJson, toCloudError } =
    yield* makeClaudeCloudHttp;

  // Last event sequence written per session; rebuilt from the projection after a restart.
  const syncedSequence = new Map<string, number>();
  // The thread's updatedAt also moves for T3-side events, so it cannot tell whether the cloud changed.
  // last_event_at itself lags while a turn runs, so it only vouches for idle sessions.
  const syncedEventAt = new Map<string, string>();
  // The last turn end seen per session: rows before it are not revived, nor fetched again for that.
  const turnEnds = new Map<string, number>();
  const quietSessions = new Map<string, { key: string; checkedAt: number }>();
  // The projects each session may belong to, first the one its repository list points at.
  const projectsBySession = new Map<string, ReadonlyArray<CloudSessionProject>>();
  // The project each session worked in at its last sync: a thread elsewhere was moved by the user.
  const syncedWorkProjects = new Map<string, ProjectId>();
  const sessionTasks = new Map<string, ClaudeCloudSessionTask>();
  // The last event each idle session was checked for a pull request at, so a quiet poll skips it.
  const pullRequestCheckedAt = new Map<string, string>();

  // Each enabled Claude provider instance is its own claude.ai login (its own home directory).
  const listAccounts = Effect.gen(function* () {
    const current = yield* settings.getSettings.pipe(Effect.orDie);
    const defaultId = defaultInstanceIdForDriver(ProviderDriverKind.make("claudeAgent"));
    const instances = Object.entries(current.providerInstances).filter(
      ([, instance]) => instance.driver === "claudeAgent" && instance.enabled !== false,
    );
    const configured = instances.some(([id]) => id === defaultId);
    const disabledDefault = current.providerInstances[defaultId]?.enabled === false;
    const entries: ReadonlyArray<readonly [string, unknown]> = [
      ...(configured || disabledDefault ? [] : [[defaultId, undefined] as const]),
      ...instances.map(([id, instance]) => [id, instance.config] as const),
    ];
    return yield* Effect.forEach(entries, ([id, config]) =>
      Effect.gen(function* () {
        const homePath = claudeHomePathOf(config);
        const configDir = yield* resolveClaudeHomePath({ homePath }).pipe(
          Effect.provideService(Path.Path, path),
        );
        return {
          instanceId: ProviderInstanceId.make(id),
          configDir,
          // The CLI keeps account metadata beside a custom home, and in ~ for the default one.
          accountFile:
            homePath === ""
              ? path.join(path.dirname(configDir), ".claude.json")
              : path.join(configDir, ".claude.json"),
        } satisfies CloudAccount;
      }),
    );
  });

  const accountFor = (instanceId: ProviderInstanceId | undefined) =>
    listAccounts.pipe(
      Effect.map(
        (accounts) => accounts.find((account) => account.instanceId === instanceId) ?? accounts[0],
      ),
    );

  const listEventsAfter = Effect.fn("ClaudeCloudSessions.listEventsAfter")(function* (
    account: CloudAccount,
    sessionId: string,
    afterSequence: number,
  ) {
    // Newest first, so a long session only pages back to what is already synced.
    const events: Array<CloudEvent> = [];
    let cursor: string | null | undefined;
    let reachedSynced = false;
    do {
      const query = new URLSearchParams({ sort_order: "desc", limit: String(EVENT_PAGE_LIMIT) });
      if (cursor) query.set("cursor", cursor);
      const page = yield* getJson(
        account,
        `${API_BASE}/${encodeURIComponent(sessionId)}/events?${query}`,
        CloudEventPage,
        "list-events",
      );
      for (const event of page.data) {
        if (Number(event.sequence_num) <= afterSequence) {
          reachedSynced = true;
          break;
        }
        events.push(event);
      }
      cursor = reachedSynced || page.data.length === 0 ? null : page.next_cursor;
    } while (cursor);
    return events.reverse();
  });

  // Runs once, when the thread first links the PR; later edits on GitHub are the author's.
  const repairPullRequestImages = Effect.fn("ClaudeCloudSessions.repairPullRequestImages")(
    function* (
      projectId: ProjectId,
      target: { readonly host: string; readonly repository: string; readonly number: number },
    ) {
      const ref = {
        projectId,
        host: target.host,
        repository: target.repository,
        number: target.number,
      };
      const detail = yield* pullRequests.detail(ref);
      const body = undefangCloudPullRequestImages(detail.body, {
        repository: target.repository,
        branch: detail.headBranch,
        sha: detail.headSha,
      });
      if (body !== detail.body) yield* pullRequests.update({ ...ref, body });
    },
    (effect) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Claude cloud PR image repair failed", { cause: Cause.pretty(cause) }),
        ),
      ),
  );

  const linkPullRequest = Effect.fn("ClaudeCloudSessions.linkPullRequest")(
    function* (session: CloudSession, listedProjectId: ProjectId, url: string) {
      const threadId = cloudThreadId(session.id);
      const target = yield* resolveTarget({ url }, undefined);
      const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
      const key = threadPullRequestKeyOf(target);
      if (threadPullRequestsOf(thread).some((link) => threadPullRequestKeyOf(link) === key)) return;
      const found = yield* findGitHubProject(listedProjectId);
      const projectRepository =
        found === null ? null : `${found.repository.owner}/${found.repository.name}`.toLowerCase();
      // The listed project's PRs keep the number-only id earlier links used, so their unlinks hold.
      const prId =
        target.repository.toLowerCase() === projectRepository
          ? `${target.number}`
          : `${target.repository.toLowerCase()}#${target.number}`;
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        // One id per PR: the receipt keeps a later unlink from being undone by the next poll.
        commandId: CommandId.make(`server:claude-cloud-pr:${session.id}:${prId}`),
        threadId,
        host: target.host,
        repository: target.repository,
        number: target.number,
        url: target.url,
        source: "agent",
      });
      yield* repairPullRequestImages(listedProjectId, target);
    },
    (effect, session, _listedProjectId, url) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Claude cloud session PR link failed", {
            sessionId: session.id,
            url,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
  );

  // The cloud agent opens its PR without T3's tools, so the thread links its branch's PR itself.
  const linkSessionPullRequest = Effect.fn("ClaudeCloudSessions.linkSessionPullRequest")(
    function* (
      session: CloudSession,
      listedProjectId: ProjectId,
      workProjectId: ProjectId,
      branch: string,
    ) {
      const eventAt = session.last_event_at ?? session.created_at;
      if (pullRequestCheckedAt.get(session.id) === eventAt) return;
      pullRequestCheckedAt.set(session.id, eventAt);
      // A session reuses its branch for PR after PR, so an earlier link must not stop this one;
      // `linkPullRequest` skips PRs already linked and its command id keeps an unlink in place.
      const found = yield* findGitHubProject(workProjectId);
      if (found === null) return;
      const cwd = found.project.workspaceRoot;
      const provider = yield* sourceControlProviders.resolve({ cwd });
      const open = yield* provider.listChangeRequests({
        cwd,
        headSelector: branch,
        state: "open",
        // Unnamed, the lookup prefers a fork's `upstream`, where the session's branch never goes.
        repository: `${found.repository.owner}/${found.repository.name}`,
      });
      const pr = open.find((candidate) => candidate.headRefName === branch);
      if (pr !== undefined) yield* linkPullRequest(session, listedProjectId, pr.url);
    },
    (effect, session) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Claude cloud session PR lookup failed", {
            sessionId: session.id,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
  );

  const syncSession = Effect.fn("ClaudeCloudSessions.syncSession")(function* (
    account: CloudAccount,
    session: CloudSession,
    listedProjectId: ProjectId,
    candidates: ReadonlyArray<CloudSessionProject>,
  ) {
    const threadId = cloudThreadId(session.id);
    const sessionRunning = isCloudSessionBusy(session);
    const title = cloudThreadTitle(session);
    const quietKey = cloudQuietKey({
      lastEventAt: session.last_event_at ?? session.created_at,
      running: sessionRunning,
      title,
      branch: cloudSessionBranch(session),
    });
    const checkedAt = DateTime.toEpochMillis(yield* DateTime.now);
    if (cloudSessionStillQuiet(quietSessions.get(session.id), quietKey, checkedAt)) return;
    // A listing that moves and moves back (a worker blip, a title undone) must not match a stale key.
    quietSessions.delete(session.id);
    const existing = yield* Effect.option(
      orchestrator.getThreadRecords(threadId, ["turnItems", "runs", "runtimeRequests"]),
    );
    const runs = Option.isSome(existing) ? existing.value.runs : [];
    // While T3 runs a turn here the Claude adapter streams it; the mirror would only duplicate it.
    if (runs.some((run) => !TERMINAL_RUN_STATUSES.has(run.status))) return;
    // Turns T3 ran are already shown; only later ones, started on claude.ai, need mirroring.
    const lastRunEndedAt = runs.reduce(
      (latest, run) =>
        run.completedAt === null
          ? latest
          : Math.max(latest, DateTime.toEpochMillis(run.completedAt)),
      0,
    );
    const knownItems = new Map(
      Option.isSome(existing)
        ? existing.value.turnItems.map((item) => [String(item.id), item])
        : [],
    );
    const knownRequests = new Map(
      Option.isSome(existing)
        ? existing.value.runtimeRequests.map((request) => [String(request.id), request])
        : [],
    );
    // A tool still running or an ask still waiting needs the events after it, not only new ones;
    // so does a stopped row of the current turn while the session runs, to run again.
    const knownTurnEnd = turnEnds.get(session.id) ?? 0;
    const pendingToolSequence = Math.min(
      Infinity,
      ...[...knownItems.values()].flatMap((item) => {
        const sequence = cloudToolItemSequence(String(item.id)) ?? Infinity;
        return item.status === "running" ||
          item.status === "waiting" ||
          ((item.status === "cancelled" || item.status === "interrupted") &&
            sessionRunning &&
            String(item.id).includes(CLOUD_TOOL_ITEM_MARKER) &&
            sequence > knownTurnEnd)
          ? [sequence]
          : [];
      }),
    );
    const known = syncedSequence.get(session.id);
    const afterSequence =
      known ??
      (Option.isSome(existing)
        ? Math.max(
            0,
            ...existing.value.turnItems.flatMap((item) => {
              const sequence = Number(String(item.id).split(":").at(-1));
              return Number.isFinite(sequence) ? [sequence] : [];
            }),
          )
        : 0);
    const unchanged =
      known !== undefined &&
      Option.isSome(existing) &&
      existing.value.thread.title === title &&
      (cloudSessionBranch(session) ?? existing.value.thread.branch) ===
        existing.value.thread.branch &&
      cloudLogUnchanged({
        sessionRunning,
        wasRunning: existing.value.thread.cloudWorkStartedAt != null,
        syncedEventAt: syncedEventAt.get(session.id),
        lastEventAt: session.last_event_at ?? session.created_at,
      });
    if (unchanged) {
      quietSessions.set(session.id, { key: quietKey, checkedAt });
      return;
    }

    // The CLI's teleport reads the branch from a single session; the list may leave it out.
    const branch =
      cloudSessionBranch(session) ??
      (yield* getJson(account, `${API_BASE}/${session.id}`, CloudSession, "read-session").pipe(
        Effect.map(cloudSessionBranch),
        Effect.orElseSucceed(() => null),
      )) ??
      (Option.isSome(existing) ? existing.value.thread.branch : null);
    const events = yield* listEventsAfter(
      account,
      session.id,
      Math.min(afterSequence, pendingToolSequence - 1),
    );
    const turnEndSequence = Math.max(knownTurnEnd, cloudLastTurnEnd(events));
    turnEnds.set(session.id, turnEndSequence);
    const nonce = DateTime.toEpochMillis(yield* DateTime.now);
    const sentFromT3 = new Set(
      Option.isSome(existing)
        ? existing.value.turnItems.flatMap((item) =>
            item.type === "user_message" ? [String(item.messageId)] : [],
          )
        : [],
    );
    const messages = cloudMessages(events).filter(
      (message) =>
        Number(message.sequence) > afterSequence &&
        (message.uuid === null || !sentFromT3.has(message.uuid)) &&
        Date.parse(message.createdAt) > lastRunEndedAt,
    );
    const permissionRequests = cloudPermissionRequests(events).filter(
      (request) =>
        knownRequests.has(String(cloudRuntimeRequestId(threadId, request.requestId))) ||
        (Number(request.sequence) > afterSequence &&
          Date.parse(request.createdAt) > lastRunEndedAt),
    );
    // A call waiting on an ask has not stopped, even while the cloud worker idles.
    const awaitingAsks = cloudCallsAwaitingAsks(events, permissionRequests);
    const framesByLaunch = cloudFramesByLaunch(events);
    const launchesAwaiting = cloudLaunchesAwaitingAsks(framesByLaunch, awaitingAsks);
    const callRunning = (call: CloudToolCall) =>
      sessionRunning ||
      call.backgroundRunning === true ||
      awaitingAsks.has(call.toolUseId) ||
      launchesAwaiting.has(call.toolUseId);
    const callsToWrite = (from: ReadonlyArray<CloudEvent>) =>
      cloudToolCalls(from).filter((call) => {
        const known = knownItems.get(cloudToolItemId(threadId, call));
        return cloudToolCallNeedsWrite(
          call,
          known?.status,
          { afterSequence, lastRunEndedAt, sessionRunning: callRunning(call), turnEndSequence },
          known?.title,
        );
      });
    const firstCalls = callsToWrite(events);
    // Sent images live in the cloud's file store; only calls about to be written fetch them.
    const sendingFiles = new Set(
      firstCalls.flatMap((call) =>
        call.toolName === "SendUserFile" && call.result !== null ? [call.toolUseId] : [],
      ),
    );
    const toolCalls =
      sendingFiles.size === 0
        ? firstCalls
        : callsToWrite(
            yield* Effect.forEach(events, (event) =>
              cloudToolResultIds(event).some((id) => sendingFiles.has(id))
                ? downloadSentFiles(fileBytes, account, event.payload as SDKMessage, {
                    attachmentsDir,
                    threadId,
                  }).pipe(
                    Effect.provideService(FileSystem.FileSystem, fileSystem),
                    Effect.map((payload) => ({ ...event, payload })),
                  )
                : Effect.succeed(event),
            ),
          );
    const writingCalls = new Set(toolCalls.map((call) => call.toolUseId));
    const severalProjects = candidates.length > 1;
    const currentProjectId = Option.isSome(existing) ? existing.value.thread.projectId : null;
    const { projectId, workProjectId } = cloudSessionPlacement({
      candidates,
      listedProjectId,
      currentProjectId,
      syncedWorkProjectId: syncedWorkProjects.get(session.id),
      storedInputs: severalProjects ? [...knownItems.values()].map(toolItemInput) : [],
      newInputs: severalProjects
        ? toolCalls
            .filter((call) => !knownItems.has(cloudToolItemId(threadId, call)))
            .flatMap((call) => toolEvents(threadId, call, 0, false))
            .flatMap((event) =>
              event.type === "turn-item.updated" ? [toolItemInput(event.payload)] : [],
            )
        : [],
    });
    // Running launches stay open: their subagent can add text or finish without a new tool.
    const launches = cloudToolCalls(events).filter(
      (call) =>
        call.subagent !== undefined &&
        (writingCalls.has(call.toolUseId) ||
          knownItems.get(cloudToolItemId(threadId, call))?.status === "running"),
    );
    const childItems = new Map(
      yield* Effect.forEach(launches, (launch) =>
        orNullWhenThreadMissing(
          orchestrator.getThreadRecords(
            cloudSubagentIds(session.id, launch.toolUseId).childThreadId,
            ["turnItems"],
          ),
        ).pipe(Effect.map((child) => [launch.toolUseId, child?.turnItems ?? null] as const)),
      ),
    );
    const requestItems = [...knownItems.values()];
    const requestWrites = permissionRequests.flatMap((request) => {
      const known = knownRequests.get(String(cloudRuntimeRequestId(threadId, request.requestId)));
      const needsWrite =
        known === undefined
          ? request.resolution === null
          : request.resolution !== null && known.status === "pending";
      if (!needsWrite) return [];
      const knownItem = requestItems.find(
        (item) =>
          (item.type === "user_input_request" || item.type === "approval_request") &&
          item.requestId === known?.id,
      );
      return [{ sequence: Number(request.sequence), request, known, knownItem }];
    });
    const entries = [
      ...messages.map((message) => ({ sequence: Number(message.sequence), message })),
      ...toolCalls.map((call) => ({ sequence: Number(call.sequence), call })),
      ...requestWrites,
    ].toSorted((left, right) => left.sequence - right.sequence);
    const lastSequence = Math.max(
      afterSequence,
      ...events.map((event) => Number(event.sequence_num)),
    );
    const updatedAt = DateTime.makeUnsafe(session.last_event_at ?? session.created_at);
    const ordinalBase = Option.isSome(existing) ? existing.value.turnItems.length : 0;
    const subagentEvents = (parentThread: OrchestrationV2AppThread) =>
      launches.flatMap((launch) =>
        cloudSubagentEvents({
          sessionId: session.id,
          parentThread,
          launch,
          ordinal:
            knownItems.get(cloudToolItemId(threadId, launch))?.ordinal ??
            ordinalBase +
              entries.findIndex(
                (entry) => "call" in entry && entry.call.toolUseId === launch.toolUseId,
              ) +
              1,
          running: callRunning(launch),
          writeLaunch: writingCalls.has(launch.toolUseId),
          revision: cloudRevision(knownItems.get(cloudToolItemId(threadId, launch)), nonce),
          nonce,
          childItems: childItems.get(launch.toolUseId) ?? null,
          events: framesByLaunch.get(launch.toolUseId) ?? [],
        }),
      );
    // Read after the cloud fetch: the poller can mirror a session while its start links it.
    const task = sessionTasks.get(session.id);
    const existingSubagentEvents = Option.isSome(existing)
      ? subagentEvents(existing.value.thread)
      : [];
    // Read from the session's own log, so every machine mirroring it links the same PRs. The machine
    // that ran the turn has nothing left to write, and links here what the turn opened.
    const linkPullRequests = Effect.gen(function* () {
      yield* Effect.forEach(
        cloudAgentPullRequestUrls(events),
        (url) => linkPullRequest(session, listedProjectId, url),
        { discard: true },
      );
      if (!sessionRunning && branch !== null) {
        yield* linkSessionPullRequest(session, listedProjectId, workProjectId, branch);
      }
    });
    // A prompt sent from T3 moves the thread's updatedAt without new cloud content; nothing to write.
    if (
      entries.length === 0 &&
      existingSubagentEvents.length === 0 &&
      Option.isSome(existing) &&
      currentProjectId === projectId &&
      existing.value.thread.title === title &&
      existing.value.thread.branch === branch &&
      (existing.value.thread.cloudWorkStartedAt != null) === sessionRunning &&
      (task === undefined || existing.value.thread.lineage.parentThreadId === task.threadId)
    ) {
      syncedSequence.set(session.id, lastSequence);
      syncedEventAt.set(session.id, session.last_event_at ?? session.created_at);
      syncedWorkProjects.set(session.id, workProjectId);
      yield* linkPullRequests;
      return;
    }
    const driver = ProviderDriverKind.make("claudeAgent");
    // The thread remembers its account so replies and archives go through the same login.
    const instanceId = account.instanceId;

    const cloudWorkStartedAt = sessionRunning
      ? ((Option.isSome(existing) ? existing.value.thread.cloudWorkStartedAt : null) ??
        (yield* DateTime.now))
      : null;
    // Re-read after the cloud fetch: a settle, snooze, pin or move made meanwhile must not be overwritten.
    const latest = Option.isSome(existing)
      ? Option.getOrElse(
          yield* Effect.option(orchestrator.getThreadRecords(threadId, [])),
          () => existing.value,
        ).thread
      : null;
    const automaticMove =
      latest !== null && latest.projectId === currentProjectId && latest.projectId !== projectId;
    const current = automaticMove ? { ...latest, projectId, worktreePath: null } : latest;
    const movedChildren = !automaticMove
      ? []
      : yield* Effect.forEach(
          [...knownItems.values()].flatMap((item) =>
            item.type === "subagent" && item.childThreadId !== null ? [item.childThreadId] : [],
          ),
          (childThreadId) =>
            orNullWhenThreadMissing(orchestrator.getThreadRecords(childThreadId, [])),
        );
    const threadEvent: OrchestrationV2DomainEvent = current
      ? {
          id: cloudThreadUpdatedEventId({
            threadId,
            lastSequence,
            afterSequence,
            updatedAt,
            branch,
            working: cloudWorkStartedAt !== null,
            moved: automaticMove,
            nonce,
          }),
          type: "thread.metadata-updated",
          threadId,
          occurredAt: updatedAt,
          payload: {
            ...current,
            title,
            branch,
            updatedAt,
            cloudWorkStartedAt,
            ...(task === undefined ? {} : subagentOrigin(task)),
          },
        }
      : {
          id: EventId.make(`${EVENT_ID_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: DateTime.makeUnsafe(session.created_at),
          payload: {
            createdBy: "system",
            creationSource: "server",
            id: threadId,
            projectId,
            title,
            providerInstanceId: instanceId,
            modelSelection: {
              instanceId,
              model: session.config?.model ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL,
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            branch,
            worktreePath: null,
            linkedPullRequest: null,
            branchPullRequest: null,
            activeProviderThreadId: null,
            historyOrigin: "v1_import",
            ...(task === undefined
              ? {
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: threadId,
                  },
                  forkedFrom: null,
                }
              : subagentOrigin(task)),
            createdAt: DateTime.makeUnsafe(session.created_at),
            updatedAt,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            unsettledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            activeOrderKey: null,
            lastVisitedAt: null,
            cloudWorkStartedAt,
            deletedAt: null,
          } satisfies OrchestrationV2AppThread,
        };

    yield* eventSink.write({
      appendRunlessTurnItems: true,
      events: [
        threadEvent,
        ...entries.flatMap((entry, index) => {
          if ("message" in entry) {
            return messageEvents(threadId, entry.message, ordinalBase + index + 1);
          }
          if ("request" in entry) {
            return permissionRequestEvents(
              threadId,
              entry.request,
              entry.knownItem?.ordinal ?? ordinalBase + index + 1,
              entry.known,
              entry.knownItem,
            );
          }
          if (entry.call.subagent !== undefined) return [];
          const known = knownItems.get(cloudToolItemId(threadId, entry.call));
          return toolEvents(
            threadId,
            entry.call,
            known?.ordinal ?? ordinalBase + index + 1,
            callRunning(entry.call),
            null,
            cloudRevision(known, nonce),
          );
        }),
        ...movedChildren.flatMap((child): ReadonlyArray<OrchestrationV2DomainEvent> =>
          child === null
            ? []
            : [
                {
                  id: EventId.make(
                    `${EVENT_ID_PREFIX}:thread:${child.thread.id}:project:${projectId}:${nonce}`,
                  ),
                  type: "thread.metadata-updated",
                  threadId: child.thread.id,
                  occurredAt: updatedAt,
                  payload: { ...child.thread, projectId },
                },
              ],
        ),
        ...(current !== null
          ? subagentEvents(current)
          : threadEvent.type === "thread.created"
            ? subagentEvents(threadEvent.payload)
            : []),
      ],
    });
    syncedSequence.set(session.id, lastSequence);
    syncedEventAt.set(session.id, session.last_event_at ?? session.created_at);
    syncedWorkProjects.set(session.id, workProjectId);
    yield* linkPullRequests;
  });

  // Archived on claude.ai: archive the T3 thread too. The archive effect then gets a 409, a no-op.
  const archiveMirror = Effect.fn("ClaudeCloudSessions.archiveMirror")(function* (
    session: CloudSession,
  ) {
    const threadId = cloudThreadId(session.id);
    const existing = yield* Effect.option(
      orchestrator.getThreadRecords(threadId, [
        "runtimeRequests",
        "turnItems",
        "subagents",
        "nodes",
      ]),
    );
    if (Option.isNone(existing)) return;
    const now = yield* DateTime.now;
    const children = yield* Effect.forEach(existing.value.subagents, (subagent) =>
      subagent.childThreadId === null || !isOrchestrationV2WorkActive(subagent.status)
        ? Effect.succeed([])
        : Effect.option(
            orchestrator.getThreadRecords(subagent.childThreadId, [
              "nodes",
              "providerTurns",
              "turnItems",
            ]),
          ).pipe(
            Effect.map((child) =>
              Option.isSome(child) ? [[String(subagent.childThreadId), child.value] as const] : [],
            ),
          ),
    );
    // Checked even on a thread already archived: an ask left open there would wait forever.
    const expired = [
      ...archivedSessionRequestEvents(
        threadId,
        existing.value.runtimeRequests,
        existing.value.turnItems,
        now,
      ),
      ...(yield* archivedSubagentEvents({
        threadId,
        parent: existing.value,
        children: new Map(children.flat()),
        now,
      })),
    ];
    if (expired.length > 0) yield* eventSink.write({ events: expired });
    if (existing.value.thread.archivedAt !== null) return;
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make(`server:claude-cloud-archive:${session.id}`),
      threadId,
    });
  });

  const syncOnce = Effect.fn("ClaudeCloudSessions.syncOnce")(function* (
    watched: Map<string, CloudAccount>,
  ) {
    let busy = false;
    // One failing login (expired token, revoked app) must not stop the other accounts.
    for (const account of yield* listAccounts) {
      busy ||= yield* syncAccount(account, watched).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Claude cloud session sync failed", {
            instanceId: account.instanceId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
    }
    return busy;
  });

  const syncAccount = Effect.fn("ClaudeCloudSessions.syncAccount")(function* (
    account: CloudAccount,
    watched: Map<string, CloudAccount>,
  ) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const page = yield* getJson(
      account,
      `${API_BASE}?limit=${SESSION_PAGE_LIMIT}`,
      CloudSessionPage,
      "list-sessions",
    );
    const sessions = page.data.filter(isMirroredCloudSession);
    // listPage reads the git remote when the enrichment cache is cold; listShells would not.
    const projectList = sessions.some((session) => !projectsBySession.has(session.id))
      ? (yield* projects.listPage({ cursor: 0, limit: 1000 })).projects
      : [];
    const { claudeCloudExtraRepositories } = yield* settings.getSettings.pipe(Effect.orDie);
    let busy = false;
    for (const session of sessions) {
      if (isCloudSessionArchived(session)) {
        yield* archiveMirror(session).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not archive a Claude cloud thread", {
              sessionId: session.id,
              cause,
            }),
          ),
        );
        continue;
      }
      const candidates =
        projectsBySession.get(session.id) ??
        cloudSessionRepositories(session, claudeCloudExtraRepositories).map((repository) => ({
          repository,
          projectId: projectForRepository(projectList, repository)?.id,
        }));
      const projectId = candidates[0]?.projectId;
      if (projectId === undefined) continue;
      // A repository without a project may get one later, so only a complete list is kept.
      if (candidates.every((candidate) => candidate.projectId !== undefined)) {
        projectsBySession.set(session.id, candidates);
      }
      busy ||= isCloudSessionBusy(session);
      if (shouldStreamCloudSession(session, now)) watched.set(session.id, account);
      yield* syncSession(account, session, projectId, candidates).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not sync a Claude cloud session", {
            sessionId: session.id,
            cause,
          }),
        ),
      );
    }
    return busy;
  });

  // Any new event in a watched session wakes the poller instead of waiting out its interval.
  const wake = yield* Queue.sliding<void>(1);
  const watches = yield* FiberMap.make<string>();

  const watchSession = (account: CloudAccount, sessionId: string) =>
    Effect.suspend(() =>
      eventNames(account, sessionId, syncedSequence.get(sessionId) ?? 0).pipe(
        // Persisted events only; ephemeral ones are progress noise the sync would not show.
        Stream.filter((name) => name === "client_event"),
        Stream.runForEach(() => Queue.offer(wake, undefined)),
      ),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logDebug("Claude cloud event stream ended", { sessionId, cause }),
      ),
      Effect.andThen(Effect.sleep(STREAM_RECONNECT_DELAY)),
      Effect.forever,
    );

  const reconcileWatches = Effect.fn("ClaudeCloudSessions.reconcileWatches")(function* (
    watched: ReadonlyMap<string, CloudAccount>,
  ) {
    // Copied first: removing interrupts the fiber and deletes it from the map being read.
    for (const sessionId of Array.from(watches, ([key]) => key)) {
      if (!watched.has(sessionId)) yield* FiberMap.remove(watches, sessionId);
    }
    for (const [sessionId, account] of watched) {
      yield* FiberMap.run(watches, sessionId, watchSession(account, sessionId), {
        onlyIfMissing: true,
      });
    }
  });

  const tick = Effect.gen(function* () {
    const watched = new Map<string, CloudAccount>();
    const busy = (yield* settings.getSettings).claudeCloudSessionsEnabled
      ? yield* syncOnce(watched)
      : false;
    yield* reconcileWatches(watched);
    return busy;
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Claude cloud session sync failed", { cause }).pipe(Effect.as(false)),
    ),
  );

  yield* forkParked(
    tick.pipe(
      Effect.flatMap((busy) =>
        Queue.take(wake).pipe(
          Effect.timeoutOrElse({
            duration: busy ? BUSY_INTERVAL : IDLE_INTERVAL,
            orElse: () => Effect.void,
          }),
        ),
      ),
      Effect.andThen(Effect.sleep(WAKE_DEBOUNCE)),
      Effect.andThen(Queue.clear(wake)),
      Effect.forever,
    ),
  );

  // A cloud thread is pinned to the login that owns its session, recorded as its provider instance.
  const resolveThreadSession = Effect.fn("ClaudeCloudSessions.resolveThreadSession")(function* (
    threadId: ThreadId,
  ) {
    const sessionId = cloudSessionIdOf(threadId);
    if (sessionId === null) {
      return yield* new ClaudeCloudSessionsError({ operation: "resolve-session", cause: threadId });
    }
    const thread = yield* orchestrator
      .getThreadRecords(threadId, [])
      .pipe(Effect.mapError(toCloudError("resolve-session")));
    const account = yield* accountFor(thread.thread.providerInstanceId);
    if (account === undefined) {
      return yield* new ClaudeCloudSessionsError({ operation: "resolve-account", cause: threadId });
    }
    return { sessionId, account };
  });

  const isConflict = (error: ClaudeCloudSessionsError) =>
    HttpClientError.isHttpClientError(error.cause) &&
    error.cause.reason._tag === "StatusCodeError" &&
    error.cause.reason.response.status === 409;

  const archive = Effect.fn("ClaudeCloudSessions.archive")(function* (threadId: ThreadId) {
    const { sessionId, account } = yield* resolveThreadSession(threadId);
    yield* post(
      account,
      `${API_BASE}/${encodeURIComponent(sessionId)}/archive`,
      {},
      "archive",
    ).pipe(
      // 409: already archived, for example on claude.ai first.
      Effect.catchIf(isConflict, () => Effect.void),
    );
  });

  /**
   * Posts the answer to a mirrored ask. The request is already resolved in T3; reading the log
   * first turns another client's answer (or a retry) into a no-op instead of a second post.
   */
  const respond = Effect.fn("ClaudeCloudSessions.respond")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    const { sessionId, account } = yield* resolveThreadSession(threadId);
    const records = yield* orchestrator
      .getThreadRecords(threadId, ["runtimeRequests", "turnItems"])
      .pipe(Effect.mapError(toCloudError("respond")));
    const request = records.runtimeRequests.find((candidate) => candidate.id === requestId);
    const nativeId = request?.nativeRequestRef?.nativeId;
    if (request === undefined || nativeId == null) {
      return yield* new ClaudeCloudSessionsError({ operation: "respond", cause: requestId });
    }
    const item = records.turnItems.find(
      (candidate) =>
        (candidate.type === "user_input_request" || candidate.type === "approval_request") &&
        candidate.requestId === requestId,
    );
    const sequence = item === undefined ? null : cloudToolItemSequence(String(item.id));
    const events = yield* listEventsAfter(account, sessionId, Math.max(0, (sequence ?? 1) - 1));
    const asked = cloudPermissionRequests(events).find(
      (candidate) => candidate.requestId === nativeId,
    );
    if (asked === undefined) {
      return yield* new ClaudeCloudSessionsError({ operation: "respond", cause: nativeId });
    }
    if (asked.resolution !== null) {
      // T3 marked its own answer before posting; the cloud acted on whichever came first.
      const foreign = foreignResolutionEvents(threadId, asked, request, item);
      if (foreign !== null && foreign.length > 0) {
        yield* eventSink.write({ events: foreign }).pipe(Effect.mapError(toCloudError("respond")));
      }
      return;
    }
    yield* post(
      account,
      `${API_BASE}/${encodeURIComponent(sessionId)}/events`,
      eventsBody(cloudPermissionResponse(asked, request)),
      "respond",
    ).pipe(Effect.catchIf(isConflict, () => Effect.void));
  });

  const startError = (
    reason: ClaudeCloudStartSessionError["reason"],
    detail: string,
  ): ClaudeCloudStartSessionError => new ClaudeCloudStartSessionError({ reason, detail });

  const pickEnvironment = (account: CloudAccount) =>
    getJson(
      account,
      `${API_ROOT}/v1/environment_providers?limit=100`,
      EnvironmentProviderPage,
      "list-environments",
    ).pipe(Effect.map(({ environments }) => chooseCloudEnvironment(environments)));

  const findGitHubProject = Effect.fn("ClaudeCloudSessions.findGitHubProject")(function* (
    projectId: ProjectId,
  ) {
    const project = (yield* projects
      .listPage({ cursor: 0, limit: 1000 })
      .pipe(Effect.orDie)).projects.find((candidate) => candidate.id === projectId);
    const identity = project?.repositoryIdentity;
    // The fork's origin, when there is one, is where its branches get pushed.
    const repository = gitHubRepository(identity?.origin?.remoteUrl ?? identity?.locator.remoteUrl);
    return project === undefined || repository === null ? null : { project, repository };
  });

  const suggestPlacement = Effect.fn("ClaudeCloudSessions.suggestPlacement")(function* (
    input: ClaudeCloudPlacementInput,
  ) {
    const local = (reason: string): ClaudeCloudPlacementResult => ({
      placement: "local",
      reason,
      pushRequired: false,
    });
    return yield* Effect.gen(function* () {
      const current = yield* settings.getSettings;
      if (!current.claudeCloudSessionsEnabled || !current.claudeCloudAutoRouting) {
        return local("Automatic cloud routing is off");
      }
      const found = yield* findGitHubProject(input.projectId);
      if (found === null) return local("The project has no GitHub remote");
      const status = yield* vcsStatus.getStatus({ cwd: found.project.workspaceRoot });
      return yield* placeTask({
        status,
        worktreeBaseBranch: input.worktreeBaseBranch,
        remoteBaseBranch: input.remoteBaseBranch,
        classify: textGeneration.generateTaskPlacement({
          cwd: found.project.workspaceRoot,
          message: input.text,
          modelSelection: resolveProjectSettings(current, found.project.id).settings
            .textGenerationModelSelection,
        }),
        readPressure: hostResources.readPressure,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Claude cloud placement failed", { cause }).pipe(
              Effect.as(local("Could not classify the task")),
            ),
      ),
    );
  });

  const start = Effect.fn("ClaudeCloudSessions.start")(function* (
    input: ClaudeCloudStartSessionInput,
    parent?: ClaudeCloudSessionParent,
    senderDevice?: string,
  ) {
    if (!(yield* settings.getSettings.pipe(Effect.orDie)).claudeCloudSessionsEnabled) {
      return yield* startError("disabled", "Turn on Claude cloud sessions in Settings > Labs.");
    }
    const found = yield* findGitHubProject(input.projectId);
    if (found === null) {
      return yield* startError("not-github", "Cloud sessions need a project with a GitHub remote.");
    }
    const { project, repository } = found;
    const remoteBase = remoteBaseBranchName(input.remoteBaseBranch);
    const status =
      remoteBase === null
        ? yield* vcsStatus
            .getStatus({ cwd: project.workspaceRoot })
            .pipe(Effect.mapError((cause) => startError("unavailable", cause.message)))
        : null;
    const branch = remoteBase ?? status?.refName ?? null;
    if (branch === null) {
      return yield* startError("branch-not-pushed", "Check out a branch first.");
    }
    if (status !== null && branchNeedsPush(status)) {
      if (input.pushBranch !== true || status.isDefaultRef) {
        return yield* startError(
          "branch-not-pushed",
          `Push ${branch} first: the cloud session clones it from GitHub.`,
        );
      }
      yield* git
        .pushCurrentBranch(project.workspaceRoot, branch)
        .pipe(
          Effect.mapError((cause) =>
            startError("branch-not-pushed", `Could not push ${branch}: ${cause.message}`),
          ),
        );
    }
    const account = yield* accountFor(input.providerInstanceId);
    if (account === undefined) {
      return yield* startError("unavailable", "No Claude login is set up on this machine.");
    }
    const environment = yield* pickEnvironment(account).pipe(
      Effect.mapError((cause) => startError("unavailable", cause.message)),
    );
    if (environment === undefined) {
      return yield* startError(
        "unavailable",
        "No Claude cloud environment is set up on claude.ai.",
      );
    }
    const repo = `${repository.owner}/${repository.name}`;
    const title = input.text.split("\n")[0]!.slice(0, 80);
    const created = yield* postJson(
      account,
      API_BASE,
      {
        title,
        environment_id: environment.environment_id,
        // The first prompt goes through message.dispatch below, so it gets a run like any reply.
        events: [],
        config: {
          sources: cloudSessionSources(
            repo,
            branch,
            (yield* settings.getSettings.pipe(Effect.orDie)).claudeCloudExtraRepositories,
          ),
          outcomes: [
            {
              type: "git_repository",
              git_info: {
                type: "github",
                repo,
                branches: [`claude/${input.messageId.slice(0, 8)}`],
              },
            },
          ],
          ...(input.model === undefined ? {} : { model: input.model }),
        },
      },
      CreatedSession,
      "create-session",
    ).pipe(Effect.mapError((cause) => startError("unavailable", cause.message)));
    const sessionId = created.session?.id ?? created.id;
    if (sessionId === undefined) {
      return yield* startError("unavailable", "claude.ai did not return a session id.");
    }
    const candidates = [{ repository, projectId: project.id }];
    projectsBySession.set(sessionId, candidates);
    const commandId = CommandId.make(`server:claude-cloud-start:${input.messageId}`);
    if (parent !== undefined) {
      sessionTasks.set(sessionId, {
        ...parent,
        taskNodeId: IdAllocator.derive.delegatedTaskNode({ commandId }),
      });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    // Mirror right away so the client can open the thread; the poller fills in the rest.
    yield* syncSession(
      account,
      {
        id: sessionId,
        title,
        created_at: now,
        last_event_at: now,
        ...(input.model === undefined ? {} : { config: { model: input.model } }),
      },
      project.id,
      candidates,
    ).pipe(Effect.mapError((cause) => startError("unavailable", cause.message)));
    const threadId = cloudThreadId(sessionId);
    yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: input.messageId,
        text: `${input.text}${LOCAL_SESSION_REQUEST_NOTE}`,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "server",
        ...(senderDevice === undefined ? {} : { senderDevice }),
      })
      .pipe(
        // The client reports a failed start (or runs locally); do not leave an empty cloud thread behind.
        Effect.tapError(() =>
          orchestrator
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`server:claude-cloud-start-failed:${input.messageId}`),
              threadId,
            })
            .pipe(Effect.ignore),
        ),
        Effect.mapError((cause) => startError("unavailable", cause.message)),
      );
    return { threadId };
  });

  /** The session's user messages after `afterSequence`, in cloud order, including this machine's. */
  const userMessagesAfter = Effect.fn("ClaudeCloudSessions.userMessagesAfter")(function* (
    threadId: ThreadId,
    afterSequence: number,
  ) {
    const { sessionId, account } = yield* resolveThreadSession(threadId);
    const events = yield* listEventsAfter(account, sessionId, afterSequence);
    return cloudMessages(events).filter((message) => message.role === "user");
  });

  return { archive, respond, start, suggestPlacement, userMessagesAfter };
});

/**
 * The thread whose agent started the session. Only this machine knows it, so mirrors of the
 * session on other machines stay top-level threads.
 */
export interface ClaudeCloudSessionParent {
  readonly threadId: ThreadId;
  readonly rootThreadId: ThreadId;
}

interface ClaudeCloudSessionTask extends ClaudeCloudSessionParent {
  /** The parent's task for the session, created with its first message. */
  readonly taskNodeId: NodeId;
}

const subagentOrigin = (task: ClaudeCloudSessionTask) => ({
  lineage: {
    parentThreadId: task.threadId,
    relationshipToParent: "subagent" as const,
    rootThreadId: task.rootThreadId,
  },
  forkedFrom: { type: "node" as const, nodeId: task.taskNodeId },
});

export class ClaudeCloudSessions extends Context.Service<
  ClaudeCloudSessions,
  Effect.Success<typeof make>
>()("t3/claudeCloud/ClaudeCloudSessions") {}

export const layer = Layer.effect(ClaudeCloudSessions, make);
