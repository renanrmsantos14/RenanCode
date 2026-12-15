import * as Schema from "effect/Schema";

import { CommandId, RuntimeRequestId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const WATCH_REPLY_MAX_CHARS = 2_000;

const WatchOption = Schema.Struct({ id: Schema.String, label: Schema.String });

const WatchPendingRequest = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectTitle: Schema.String,
  requestId: RuntimeRequestId,
  kind: Schema.Literals(["approval", "question"]),
  /** Id of the question the options and free-text answer; present for `question`. */
  questionId: Schema.optionalKey(Schema.String),
  prompt: Schema.String,
  options: Schema.Array(WatchOption),
  allowsText: Schema.Boolean,
});

const WatchThreadSummary = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectTitle: Schema.String,
  phase: Schema.Literals([
    "starting",
    "running",
    "waiting_for_approval",
    "waiting_for_input",
    "completed",
    "failed",
    "stale",
  ]),
  headline: Schema.String,
  updatedAt: Schema.String,
});

/**
 * A wrist-sized view of one environment for small clients (Galaxy Watch). It carries no
 * message history: only what is running, what finished lately, and what waits on the user.
 */
export const WatchDigest = Schema.Struct({
  environmentLabel: Schema.optionalKey(Schema.String),
  generatedAt: Schema.String,
  pending: Schema.Array(WatchPendingRequest),
  threads: Schema.Array(WatchThreadSummary),
});
export type WatchDigest = typeof WatchDigest.Type;

export const WatchRespondInput = Schema.Struct({
  /** Client-chosen so a retry after a dropped response replays instead of answering twice. */
  commandId: Schema.optionalKey(CommandId),
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  decision: Schema.optionalKey(Schema.Literals(["accept", "decline"])),
  /** Keyed by question id: an option id, a typed answer, or several option ids. */
  answers: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  ),
});
export type WatchRespondInput = typeof WatchRespondInput.Type;

export const WatchReplyInput = Schema.Struct({
  /** Client-chosen so a retry after a dropped response replays instead of sending twice. */
  commandId: Schema.optionalKey(CommandId),
  threadId: ThreadId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(WATCH_REPLY_MAX_CHARS)),
});
export type WatchReplyInput = typeof WatchReplyInput.Type;

export const WatchCommandResult = Schema.Struct({ sequence: Schema.Number });
