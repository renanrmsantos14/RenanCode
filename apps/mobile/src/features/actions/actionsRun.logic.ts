import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsListRunsInput, ActionsRun, ActionsStatus } from "@t3tools/contracts/actions";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { MessageResolver } from "../../i18n/messages";

export type ActionsTone = "success" | "danger" | "warning" | "muted";

export const ACTIONS_PAGE_SIZE = 30;

const STATUS_LABELS = {
  queued: msg("Queued"),
  in_progress: msg("In progress"),
  waiting: msg("Waiting"),
  success: msg("Success"),
  failure: msg("Failed"),
  cancelled: msg("Cancelled"),
  skipped: msg("Skipped"),
  neutral: msg("Neutral"),
} as const satisfies Record<ActionsStatus, string>;

export const actionsStatusLabel = (status: ActionsStatus, resolve: MessageResolver) =>
  resolve(STATUS_LABELS[status]);

export function actionsStatusTone(status: ActionsStatus): ActionsTone {
  switch (status) {
    case "success":
      return "success";
    case "failure":
      return "danger";
    case "in_progress":
    case "waiting":
      return "warning";
    default:
      return "muted";
  }
}

export const ACTIONS_STATUS_SYMBOLS = {
  queued: "circle.dashed",
  in_progress: "circle.inset.filled",
  waiting: "clock",
  success: "checkmark.circle.fill",
  failure: "xmark.circle.fill",
  cancelled: "slash.circle",
  skipped: "slash.circle",
  neutral: "slash.circle",
} as const satisfies Record<ActionsStatus, AppSymbolName>;

export const ACTIONS_TONE_ACCENT = {
  success: "accent-green-500",
  danger: "accent-danger-foreground",
  warning: "accent-warning-foreground",
  muted: "accent-icon-muted",
} as const satisfies Record<ActionsTone, string>;

export const shortSha = (sha: string) => sha.slice(0, 7);

export const runTitle = (run: Pick<ActionsRun, "commitMessage" | "title" | "workflowName">) =>
  run.commitMessage?.trim() || run.title?.trim() || run.workflowName;

/** `<workflow> #N · <event> · <sha> · <actor>`; the parts a run lacks drop out. */
export function runSubtitle(
  run: Pick<ActionsRun, "workflowName" | "runNumber" | "event" | "headSha" | "actor">,
) {
  return [
    `${run.workflowName} #${run.runNumber}`,
    run.event,
    shortSha(run.headSha),
    ...(run.actor ? [run.actor] : []),
  ].join(" · ");
}

export function sortRunsByStart(runs: ReadonlyArray<ActionsRun>): ReadonlyArray<ActionsRun> {
  const start = (run: ActionsRun) => Date.parse(run.startedAt ?? run.createdAt);
  return [...runs].sort((a, b) => start(b) - start(a));
}

export function actionsDurationMs(
  startedAt: string | null,
  endedAt: string | null,
  status: ActionsStatus,
  nowMs: number,
): number | null {
  if (startedAt === null) return null;
  const start = Date.parse(startedAt);
  const end = isActionsStatusActive(status) ? nowMs : endedAt === null ? null : Date.parse(endedAt);
  if (end === null || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

export const actionsRunDurationMs = (run: ActionsRun, nowMs: number) =>
  actionsDurationMs(run.startedAt, run.updatedAt, run.status, nowMs);

export function actionsListInput(filters: {
  readonly projectId: string | null;
  readonly repository: { readonly host: string; readonly repository: string } | null;
  readonly workflowId: number | null;
}): ActionsListRunsInput {
  const workflow = filters.workflowId !== null && filters.repository !== null;
  return {
    perPage: ACTIONS_PAGE_SIZE,
    // A workflow's runs need the single repository it belongs to.
    ...(workflow
      ? { repositories: [filters.repository], workflowId: filters.workflowId }
      : filters.projectId === null
        ? {}
        : { projectIds: [ProjectId.make(filters.projectId)] }),
  };
}
