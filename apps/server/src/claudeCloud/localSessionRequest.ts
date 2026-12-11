// oxlint-disable-next-line effecttsgo/node-builtin-import -- the request id is a synchronous hash every machine derives alike.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";

import {
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
  type HostPressure,
  type HostResourcesSnapshot,
  type ModelSelection,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LocalSessionPlatform,
  type OrchestrationV2LocalSessionProgress,
  type OrchestrationV2UserInputQuestion,
  type ServerProvider,
  isClaudeCloudThreadId,
} from "@t3tools/contracts";

const LOCAL_SESSION_FENCE = "t3-local-session";
export const LOCAL_SESSION_RESULT_PREFIX = "t3-local-session-result";

/** Appended to a cloud session's first prompt so its agent knows how to ask for a local session. */
export const LOCAL_SESSION_REQUEST_NOTE = `

---
Note from T3 Code: you run on a cloud VM, not on the user's machines. When a step needs something only a local machine has (a real login, data or secrets on the user's machine, the desktop/Electron app, a physical device, or several machines at once), do not fake or skip it. Finish what you can, then end your reply with exactly one block in this shape, with each <placeholder> replaced by a JSON string, and end your turn:

\`\`\`${LOCAL_SESSION_FENCE}
{"task": <what the local session must do, self-contained>, "reason": <why it cannot run in the cloud>, "model": <optional model id>, "platform": <optional "windows", "macos" or "linux">}
\`\`\`

Set "platform" only when the task needs that OS; then only a machine on it runs the task.

A human approves or declines it. Replies arrive as messages that start with \`${LOCAL_SESSION_RESULT_PREFIX} <id>\`: \`... <id> accepted\` means a local session started, \`... <id> declined\` means the human said no, \`... <id> waiting\` carries a question the local session is stuck on (relay it to the user, who answers it in that local session), \`... <id> resumed\` means it got its answer (keep waiting), and otherwise the rest of the message is the local session's answer. Continue from that message. Do not ask again with the same task and reason after a decline.`;

export interface LocalSessionRequestBlock {
  readonly task: string;
  readonly reason: string;
  readonly model?: string;
  readonly platform?: OrchestrationV2LocalSessionPlatform;
}

const FENCE_PATTERN = new RegExp(
  `(?:^|\\n)[ \\t]*\`\`\`${LOCAL_SESSION_FENCE}[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*\`\`\``,
  "gu",
);
const RESULT_PATTERN = new RegExp(`^${LOCAL_SESSION_RESULT_PREFIX}[ \\t]+(\\S+)`, "u");

const nonEmptyString = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const PLATFORM_ALIASES: Readonly<Record<string, OrchestrationV2LocalSessionPlatform>> = {
  windows: "windows",
  win: "windows",
  darwin: "darwin",
  mac: "darwin",
  macos: "darwin",
  osx: "darwin",
  linux: "linux",
};

/** The OS a block names, `null` when it names none, `undefined` when it names an unknown one. */
const requestedPlatform = (value: unknown) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return Object.hasOwn(PLATFORM_ALIASES, name) ? PLATFORM_ALIASES[name] : undefined;
};

const PLATFORM_LABELS: Record<OrchestrationV2LocalSessionPlatform, string> = {
  windows: "Windows",
  darwin: "macOS",
  linux: "Linux",
};

export const localSessionPlatformLabel = (platform: OrchestrationV2LocalSessionPlatform) =>
  PLATFORM_LABELS[platform];

/** The first valid ```t3-local-session block in an assistant message; anything malformed is no request. */
export function parseLocalSessionRequest(text: string): LocalSessionRequestBlock | undefined {
  for (const match of text.matchAll(FENCE_PATTERN)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1] ?? "");
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const task = nonEmptyString(record.task);
    const reason = nonEmptyString(record.reason);
    if (task === undefined || reason === undefined) continue;
    const platform = requestedPlatform(record.platform);
    if (platform === undefined) continue;
    const model = nonEmptyString(record.model);
    return {
      task,
      reason,
      ...(model === undefined ? {} : { model }),
      ...(platform === null ? {} : { platform }),
    };
  }
  return undefined;
}

/** The request a `t3-local-session-result <id>` message answers. */
export function parseLocalSessionResultRequestId(text: string): string | undefined {
  return RESULT_PATTERN.exec(text.trimStart())?.[1];
}

/**
 * Every machine mirroring the session derives the same id from the same message, so the card,
 * its answers, and the result message line up across machines and re-syncs.
 */
export function localSessionRequestId(
  threadId: ThreadId,
  request: Pick<LocalSessionRequestBlock, "task" | "reason">,
): string {
  return NodeCrypto.createHash("sha256")
    .update(`${threadId}\n${request.task}\n${request.reason}`)
    .digest("hex")
    .slice(0, 12);
}

/**
 * Each machine claims a request in the cloud session; the cloud's event order makes the first
 * claim win everywhere. The bracketed environment id tells the machines whose claim it was.
 */
export const localSessionClaimText = (requestId: string, label: string, environmentId: string) =>
  `${LOCAL_SESSION_RESULT_PREFIX} ${requestId} accepted on ${label} [${environmentId}]`;

/** How the server relays a local session's question; that message is not the user answering. */
export const localSessionWaitingText = (requestId: string) =>
  `${LOCAL_SESSION_RESULT_PREFIX} ${requestId} waiting`;

const NOTICE_PATTERN = new RegExp(
  `^${LOCAL_SESSION_RESULT_PREFIX}[ \\t]+\\S+[ \\t]+(?:accepted on .*|resumed)\\s*$`,
  "u",
);

/** A status update on the local session, asking the cloud session to do nothing but keep waiting. */
export const isLocalSessionNotice = (text: string) => NOTICE_PATTERN.test(text);

const LOCAL_SESSION_THREAD_PREFIX = "local-session-";
// Lineage is shallow; the cap only guards against a corrupt cycle.
const LINEAGE_DEPTH_MAX = 32;

/** Whether a Claude cloud session opened this thread or one of its ancestors. */
export const hasClaudeCloudAncestor = Effect.fn("localSessionRequest.hasClaudeCloudAncestor")(
  function* <E>(
    lineage: OrchestrationV2AppThreadLineage,
    findThread: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly lineage: OrchestrationV2AppThreadLineage } | null, E>,
  ) {
    let parentThreadId = lineage.parentThreadId;
    for (let depth = 0; parentThreadId !== null && depth < LINEAGE_DEPTH_MAX; depth += 1) {
      if (isClaudeCloudThreadId(parentThreadId)) return true;
      parentThreadId = (yield* findThread(parentThreadId))?.lineage.parentThreadId ?? null;
    }
    return false;
  },
);
// A relayed question is shown on every machine's card, so a long one is cut.
const LOCAL_SESSION_QUESTION_MAX = 2_000;

const CLAIM_OWNER_PATTERN = /accepted on (.*) \[(\S+)\]\s*$/u;

export interface LocalSessionEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface LocalSessionStatus {
  readonly requestId: string;
  /** Absent for a decline or a message this version does not know. */
  readonly progress?: OrchestrationV2LocalSessionProgress;
  /** The machine that claimed the request, on its `accepted` message. */
  readonly environment?: LocalSessionEnvironment;
  readonly question?: string;
}

/** What a `t3-local-session-result <id> ...` message says about the request's local session. */
export function parseLocalSessionStatus(text: string): LocalSessionStatus | undefined {
  const trimmed = text.trimStart();
  const result = RESULT_PATTERN.exec(trimmed);
  if (result === null) return undefined;
  const requestId = result[1]!;
  const newline = trimmed.indexOf("\n");
  const firstLine = newline === -1 ? trimmed : trimmed.slice(0, newline);
  const verb = firstLine.slice(result[0].length).trim();
  if (verb === "") return { requestId, progress: "finished" };
  if (verb === "resumed") return { requestId, progress: "running" };
  if (verb === "waiting") {
    const body = newline === -1 ? "" : trimmed.slice(newline + 1);
    const question = body.trim().slice(0, LOCAL_SESSION_QUESTION_MAX);
    return { requestId, progress: "needs_input", ...(question === "" ? {} : { question }) };
  }
  if (verb.startsWith("accepted")) {
    const owner = CLAIM_OWNER_PATTERN.exec(firstLine);
    return owner === null
      ? { requestId, progress: "running" }
      : {
          requestId,
          progress: "running",
          environment: { environmentId: EnvironmentId.make(owner[2]!), label: owner[1]!.trim() },
        };
  }
  return { requestId };
}

/**
 * Who answered `requestId` first, from the session's user messages in cloud order: the machine
 * for a claim, `"other"` for a human answer or a result, `undefined` while nothing answered.
 */
export function firstLocalSessionAnswer(
  messages: ReadonlyArray<{ readonly text: string }>,
  requestId: string,
): LocalSessionEnvironment | "other" | undefined {
  for (const message of messages) {
    const status = parseLocalSessionStatus(message.text);
    if (status?.requestId === requestId) return status.environment ?? "other";
  }
  return undefined;
}

/** The local thread a request runs in; every machine derives it, so any card can point at it. */
export const localSessionThreadId = (requestId: string) =>
  ThreadId.make(`${LOCAL_SESSION_THREAD_PREFIX}${requestId}`);

const isLocalSessionThread = (threadId: string) => threadId.startsWith(LOCAL_SESSION_THREAD_PREFIX);

/** A local session's question as one compact text the cloud session can relay. */
export const localSessionQuestionText = (
  questions: ReadonlyArray<Pick<OrchestrationV2UserInputQuestion, "question" | "options">>,
) =>
  questions
    .map(({ question, options }) =>
      options.length === 0
        ? question
        : `${question} (${options.map((option) => option.label).join(" / ")})`,
    )
    .join("\n")
    .slice(0, LOCAL_SESSION_QUESTION_MAX);

/**
 * How long this machine waits before claiming, so the least loaded machine usually claims first.
 * A starved machine still claims last, so a request never waits on a human.
 */
export function localSessionClaimDelayMillis(
  resources: HostResourcesSnapshot,
  pressure: Pick<HostPressure, "memory" | "io" | "disk">,
): number {
  if (pressure.memory === "severe" || pressure.io === "severe" || pressure.disk === "severe") {
    return 90_000;
  }
  const cpuFree = 1 - (resources.cpuUtilization ?? 1);
  const memoryFree =
    resources.totalMemoryBytes > 0
      ? resources.availableMemoryBytes / resources.totalMemoryBytes
      : 0;
  const free = Math.min(1, Math.max(0, cpuFree * memoryFree * 2));
  return Math.round(2_000 + 28_000 * (1 - free));
}

export const localSessionRequestTurnItemId = (threadId: ThreadId, requestId: string) =>
  TurnItemId.make(`local-session-request:${threadId}:${requestId}`);

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const LOCAL_SESSION_RESULT_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "interrupted",
]);

/** A completed run with a subagent still running is not the session's result; its wake run ends later. */
export const holdsLocalSessionResult = (status: string, runningSubagentCount: number | undefined) =>
  status === "completed" && (runningSubagentCount ?? 0) > 0;

// Checked inline for every domain event, so streaming deltas never fork a fiber. A local
// session's question is relayed from its card, which carries the text, not its runtime request.
export const isLocalSessionEvent = (event: OrchestrationV2DomainEvent) => {
  switch (event.type) {
    case "turn-item.updated":
      return isClaudeCloudThreadId(event.threadId)
        ? (event.payload.type === "assistant_message" && !event.payload.streaming) ||
            event.payload.type === "user_message"
        : event.payload.type === "user_input_request" &&
            event.payload.status === "waiting" &&
            isLocalSessionThread(event.threadId);
    case "runtime-request.updated":
      return (
        event.payload.kind === "user_input" &&
        event.payload.status !== "pending" &&
        isLocalSessionThread(event.threadId)
      );
    case "run.updated":
      return LOCAL_SESSION_RESULT_RUN_STATUSES.has(event.payload.status);
    default:
      return false;
  }
};

const advertisedSlug = (provider: ServerProvider, model: string) =>
  (
    provider.models.find((candidate) => candidate.slug === model) ??
    provider.models.find((candidate) =>
      candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
    )
  )?.slug;

/** The requested model when a provider here offers it, else Sonnet on the session's Claude login. */
export function localSessionModel(
  providers: ReadonlyArray<ServerProvider>,
  cloudInstanceId: ModelSelection["instanceId"],
  requested: string | undefined,
): ModelSelection | undefined {
  const enabled = providers
    .filter((provider) => provider.enabled)
    .toSorted(
      (a, b) => Number(b.instanceId === cloudInstanceId) - Number(a.instanceId === cloudInstanceId),
    );
  if (requested !== undefined) {
    // The cloud may only pick among Claude models, never another provider's login.
    for (const provider of enabled.filter((candidate) => candidate.driver === CLAUDE_DRIVER)) {
      const slug = advertisedSlug(provider, requested);
      if (slug !== undefined) return { instanceId: provider.instanceId, model: slug };
    }
  }
  const claude = enabled.find((provider) => provider.driver === CLAUDE_DRIVER);
  const model =
    claude?.models.find((candidate) => candidate.slug.includes("sonnet")) ??
    claude?.models.find((candidate) => candidate.isDefault === true) ??
    claude?.models[0];
  return claude === undefined || model === undefined
    ? undefined
    : { instanceId: claude.instanceId, model: model.slug };
}
