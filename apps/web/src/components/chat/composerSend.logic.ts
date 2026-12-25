import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeCloudPlacementResult } from "@t3tools/contracts/claudeCloud";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import type {
  ComposerThreadDraftState,
  PlacementRecord,
  PreparingDraft,
} from "../../composerDraftStore";

/** Compare user content, including edited image bytes, without treating upload metadata as an edit. */
export function composerDraftContentChanged(
  before: ComposerThreadDraftState | null,
  after: ComposerThreadDraftState | null,
): boolean {
  if (before === after) return false;
  if (!before || !after) return true;
  const sameIds = (left: ReadonlyArray<{ id: string }>, right: ReadonlyArray<{ id: string }>) =>
    left.length === right.length && left.every((item, index) => item.id === right[index]?.id);
  return (
    before.prompt !== after.prompt ||
    !sameIds(before.images, after.images) ||
    before.images.some((image, index) => image.file !== after.images[index]?.file) ||
    !sameIds(before.files, after.files) ||
    before.terminalContexts !== after.terminalContexts ||
    before.previewAnnotations !== after.previewAnnotations ||
    before.reviewComments !== after.reviewComments ||
    before.threadContexts !== after.threadContexts ||
    before.environmentContexts !== after.environmentContexts ||
    before.replyTo !== after.replyTo
  );
}

/** Attached threads the prompt still links to; replacing linked text leaves stale records. */
export function referencedThreadContexts(draft: {
  readonly prompt: string;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
}): ReadonlyArray<ThreadContextRecord> {
  if (draft.threadContexts.length === 0) return [];
  const referenced = new Set(collectInlineContextIds(draft.prompt));
  return draft.threadContexts.filter((record) => referenced.has(record.contextId));
}

interface ThreadReaders {
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
  readonly candidateEnvironmentIds: ReadonlyArray<EnvironmentId>;
  /** The draft's machine and the machines it links to, which the send guard also checks. */
  readonly draftEnvironmentId: EnvironmentId | null;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
}

/**
 * The candidates whose agent can read every attached thread. A machine holding all of them
 * comes first; only without one does the draft's machine count through its links.
 */
export function environmentsReadingEveryThread(input: ThreadReaders): EnvironmentId[] {
  const owners = input.candidateEnvironmentIds.filter((environmentId) =>
    input.threadContexts.every((record) => record.environmentId === environmentId),
  );
  if (owners.length > 0) return owners;
  return input.candidateEnvironmentIds.filter(
    (environmentId) =>
      environmentId === input.draftEnvironmentId &&
      input.threadContexts.every(
        (record) =>
          record.environmentId === environmentId ||
          input.linkedEnvironments.has(record.environmentId),
      ),
  );
}

/** Why a send waits for the user to pick a machine when no machine was chosen automatically. */
export function loadBalancingSendWarning(
  input: ThreadReaders & { readonly pending: boolean },
  resolve: MessageResolver = mSource,
) {
  if (input.pending) {
    return {
      title: resolve(msg("Checking machine resources")),
      description: resolve(
        msg("Resource checks are still running. You can choose a machine in the composer."),
      ),
    };
  }
  const noMachineReadsEveryThread =
    input.threadContexts.length > 0 && environmentsReadingEveryThread(input).length === 0;
  return {
    title: resolve(msg("Choose a machine to continue")),
    description: noMachineReadsEveryThread
      ? resolve(
          msg(
            "No machine can read every attached thread. Choose a machine in the composer or remove the threads.",
          ),
        )
      : resolve(
          msg(
            "No eligible machine has available resources. Choose a machine in the composer to override.",
          ),
        ),
  };
}

/**
 * Why a multiple-model send cannot start: the server predates worktree bootstrap, or the
 * draft is not a new thread on a Git branch with at least one model.
 */
export function multipleModelSendBlock(input: {
  readonly selectionCount: number;
  readonly serverSupportsWorktreeBootstrap: boolean;
  readonly isLocalDraftThread: boolean;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
}): "server-outdated" | "needs-new-git-thread" | null {
  if (!input.serverSupportsWorktreeBootstrap) return "server-outdated";
  if (
    !input.isLocalDraftThread ||
    !input.isGitRepo ||
    !input.branch ||
    input.selectionCount === 0
  ) {
    return "needs-new-git-thread";
  }
  return null;
}

/** Why a message sent over pending approvals did not go out, or null to stop quietly. */
export function approvalRedirectNotice(
  input: {
    readonly draftChanged: boolean;
    readonly declined: boolean;
    readonly approvalResponding: boolean;
    readonly approvalArrived: boolean;
  },
  resolve: MessageResolver = mSource,
): string | null {
  if (input.draftChanged) {
    return input.declined
      ? resolve(msg("Approval declined. Your message changed, so it wasn't sent."))
      : resolve(msg("Your message changed, so it wasn't sent."));
  }
  if (input.approvalResponding) {
    return resolve(msg("An approval is already being answered, so your message wasn't sent."));
  }
  if (input.declined && input.approvalArrived) {
    return resolve(msg("Another approval arrived, so your message wasn't sent."));
  }
  return null;
}

/** Why the load balancer picked a machine, as a short phrase for the stage card. */
export function machineChoiceReason(
  choice: { readonly eligibleCount: number },
  resolve: MessageResolver = mSource,
): string {
  return choice.eligibleCount <= 1
    ? resolve(msg("only one machine available"))
    : resolve(msg`least busy of ${{ count: choice.eligibleCount }}`);
}

/** The reason when the user left the draft before the machine was chosen. */
/** Every machine is overloaded and the task needs one, so the send stops instead of stalling it. */
export function everyMachineOverloadedWarning(
  reason: string | null,
  resolve: MessageResolver = mSource,
) {
  return {
    title: resolve(msg("Every machine is overloaded")),
    ...(reason ? { description: reason } : {}),
  };
}

export function keptMachineReason(resolve: MessageResolver = mSource): string {
  return resolve(msg("kept the machine picked at send"));
}

export function machineName(machineLabel: string | null, resolve: MessageResolver) {
  return machineLabel ?? resolve(msg("this machine"));
}

/** The stage line of a draft that was sent and has not started yet. */
export function preparingStageLabel(
  preparing: Pick<PreparingDraft, "stage" | "target">,
  machineLabel: string | null,
  resolve: MessageResolver = mSource,
): string {
  switch (preparing.stage) {
    case "machine":
      return resolve(msg("Choosing machine…"));
    case "deciding":
      return resolve(msg("Deciding: this machine or cloud…"));
    case "starting":
      return preparing.target === "cloud"
        ? resolve(msg("Starting in the cloud…"))
        : resolve(msg`Starting on ${{ machine: machineName(machineLabel, resolve) }}…`);
  }
}

/** Where a started session ran, as the card keeps it. The reason is shown next to it. */
export function placementRecordLabel(
  record: Pick<PlacementRecord, "placement" | "cloudFailed">,
  machineLabel: string | null,
  resolve: MessageResolver = mSource,
): string {
  if (record.placement === "cloud") return resolve(msg("Running in the cloud"));
  const machine = machineName(machineLabel, resolve);
  return record.cloudFailed
    ? resolve(msg`Cloud did not start; running on ${{ machine }}`)
    : resolve(msg`Running on ${{ machine }}`);
}

export function preparingActionLabels(resolve: MessageResolver = mSource) {
  return { cancel: resolve(msg("Cancel")), sendToCloud: resolve(msg("Send to cloud")) };
}

/** The toast that tells a user who left the draft where the session started. */
export function startedOnToastTitle(
  placement: "machine" | "cloud",
  machineLabel: string | null,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`Started on ${{ target: placement === "cloud" ? "Claude cloud" : machineName(machineLabel, resolve) }}`,
  );
}

/** What the deciding stage resolved to: a forced cloud start beats whatever the classifier said. */
export function resolveTaskPlacement(input: {
  readonly forcedToCloud: boolean;
  readonly classified: ClaudeCloudPlacementResult | null;
}):
  | { readonly target: "cloud"; readonly forced: boolean; readonly pushBranch: boolean }
  | { readonly target: "machine" } {
  if (input.forcedToCloud) return { target: "cloud", forced: true, pushBranch: false };
  return input.classified?.placement === "cloud"
    ? { target: "cloud", forced: false, pushBranch: input.classified.pushRequired }
    : { target: "machine" };
}

/** The reason kept with a placement: the classifier's for the cloud, the balancer's for a machine. */
export function placementReason(input: {
  readonly target: "machine" | "cloud";
  readonly forced: boolean;
  readonly classified: ClaudeCloudPlacementResult | null;
  readonly machineReason: string | null;
  readonly cloudFailed: boolean;
}): string | null {
  if (input.target === "cloud") {
    return input.forced ? null : (input.classified?.reason ?? null);
  }
  return input.cloudFailed ? null : input.machineReason;
}

/** Resolves once the signal aborts; never rejects. */
export function signalPromise(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
