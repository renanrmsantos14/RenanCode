import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ClaudeCloudPlacementResult,
  ClaudeCloudStartSessionResult,
} from "@t3tools/contracts/claudeCloud";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { NewTaskDestination } from "./new-task-environment-routing";

/** "machine" sends through the outbox as usual; "started" and "stopped" end the send here. */
export type NewTaskCloudSendOutcome = "machine" | "started" | "stopped";

export async function sendNewTaskToClaudeCloud(input: {
  readonly destination: Exclude<NewTaskDestination, { readonly kind: "blocked" }>;
  readonly suggestPlacement: () => Promise<AtomCommandResult<ClaudeCloudPlacementResult, unknown>>;
  readonly startSession: (options: {
    readonly pushBranch: boolean;
  }) => Promise<AtomCommandResult<ClaudeCloudStartSessionResult, unknown>>;
  readonly onStarted: (threadId: ThreadId) => void;
  /** An automatic pick falls back to the machine; a Claude cloud pick keeps the draft. */
  readonly onFailure: (failure: {
    readonly error: unknown;
    readonly fallsBackToMachine: boolean;
  }) => void;
}): Promise<NewTaskCloudSendOutcome> {
  if (input.destination.kind === "machine") return "machine";
  let pushBranch = false;
  if (input.destination.kind === "suggest-placement") {
    // Anything but a "cloud" answer, including a timeout, runs the task on the machine.
    const placement = await input.suggestPlacement();
    if (!AsyncResult.isSuccess(placement) || placement.value.placement !== "cloud") {
      return "machine";
    }
    pushBranch = placement.value.pushRequired;
  }
  const started = await input.startSession({ pushBranch });
  if (AsyncResult.isSuccess(started)) {
    input.onStarted(started.value.threadId);
    return "started";
  }
  if (isAtomCommandInterrupted(started)) return "stopped";
  const fallsBackToMachine = input.destination.kind === "suggest-placement";
  input.onFailure({ error: squashAtomCommandFailure(started), fallsBackToMachine });
  return fallsBackToMachine ? "machine" : "stopped";
}
