import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isClaudeCloudThreadId,
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createClaudeCloudEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  return {
    startSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:claude-cloud:start-session",
      tag: WS_METHODS.claudeCloudStartSession,
    }),
    suggestPlacement: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:claude-cloud:suggest-placement",
      tag: WS_METHODS.claudeCloudSuggestPlacement,
    }),
    answerLocalSessionRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:claude-cloud:answer-local-session-request",
      tag: WS_METHODS.claudeCloudAnswerLocalSessionRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    diagnoseLocalSessionRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:claude-cloud:diagnose-local-session-request",
      tag: WS_METHODS.claudeCloudDiagnoseLocalSessionRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    addLocalSessionProject: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:claude-cloud:add-local-session-project",
      tag: WS_METHODS.claudeCloudAddLocalSessionProject,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId, input.environmentId]),
      },
    }),
  };
}

const triagedAtMs = (thread: {
  readonly settledAt?: string | null;
  readonly unsettledAt?: string | null;
  readonly snoozedAt?: string | null;
  readonly pinnedAt?: string | null;
}) =>
  Math.max(
    0,
    ...[thread.settledAt, thread.unsettledAt, thread.snoozedAt, thread.pinnedAt].map(
      (at) => (at ? Date.parse(at) : 0) || 0,
    ),
  );

/**
 * Every environment logged into the same Claude account mirrors the same cloud session; show it
 * once, preferring the copy that owns the run, then a preferred environment. Only the machine
 * whose agent started the session knows it is a subagent, so that copy wins and keeps every copy
 * out of thread lists.
 */
export function dedupeClaudeCloudThreads<
  T extends {
    readonly id: string;
    readonly environmentId: EnvironmentId;
    readonly activeRunId?: unknown;
    readonly latestRunId?: unknown;
    readonly settledAt?: string | null;
    readonly unsettledAt?: string | null;
    readonly snoozedAt?: string | null;
    readonly pinnedAt?: string | null;
    readonly lineage?: OrchestrationV2AppThreadLineage;
  },
>(
  threads: readonly T[],
  preferred: EnvironmentId | ReadonlySet<EnvironmentId> | null,
  options?: {
    // Set where only a preferred copy can be used at all, so it wins over the copy that owns the run.
    readonly preferredFirst?: boolean;
    // A disconnected environment's copy is its last cached state: a run it shows as active may
    // have ended since, and would hide a copy settled meanwhile until that environment returns.
    readonly connected?: ReadonlySet<EnvironmentId>;
  },
): readonly T[] {
  const isPreferred = (environmentId: EnvironmentId) =>
    typeof preferred === "string"
      ? environmentId === preferred
      : preferred?.has(environmentId) === true;
  // Each copy keeps its own settle/snooze/pin state, so the copy triaged last wins over the
  // remaining tie-breaks; otherwise connection order decides and a settled session reopens.
  const rank = (thread: T) => [
    thread.lineage === undefined || isListedThreadLineage(thread.lineage) ? 0 : 1,
    (isPreferred(thread.environmentId) && options?.preferredFirst ? 2 : 0) +
      (thread.activeRunId != null && options?.connected?.has(thread.environmentId) !== false
        ? 1
        : 0),
    triagedAtMs(thread),
    (thread.latestRunId != null ? 2 : 0) + (isPreferred(thread.environmentId) ? 1 : 0),
  ];
  const outranks = (left: T, right: T) => {
    const a = rank(left);
    const b = rank(right);
    const index = a.findIndex((value, i) => value !== b[i]);
    return index !== -1 && a[index]! > b[index]!;
  };
  const chosen = new Map<string, T>();
  let hasDuplicate = false;
  for (const thread of threads) {
    if (!isClaudeCloudThreadId(thread.id)) continue;
    const current = chosen.get(thread.id);
    if (current === undefined) {
      chosen.set(thread.id, thread);
      continue;
    }
    hasDuplicate = true;
    if (outranks(thread, current)) chosen.set(thread.id, thread);
  }
  if (!hasDuplicate) return threads;
  return threads.filter(
    (thread) => !isClaudeCloudThreadId(thread.id) || chosen.get(thread.id) === thread,
  );
}

/** Mirrors of one cloud session catch up within a poll, so a repeat inside this window is a copy. */
const CLOUD_ALERT_COPY_WINDOW_MS = 2 * 60 * 1000;

/**
 * Every environment on the Claude account mirrors a cloud session and reaches the same alert on
 * its own. Returns whether this alert is the first: the caller drops a cloud copy's repeat and
 * passes every other thread through.
 */
export function createCloudAlertCopyFilter() {
  const seen = new Map<string, number>();
  return (threadId: string, alertKey: string, now: number): boolean => {
    if (!isClaudeCloudThreadId(threadId)) return true;
    for (const [key, at] of seen) {
      if (now - at > CLOUD_ALERT_COPY_WINDOW_MS) seen.delete(key);
    }
    const key = JSON.stringify([threadId, alertKey]);
    if (seen.has(key)) return false;
    seen.set(key, now);
    return true;
  };
}
