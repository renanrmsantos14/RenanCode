import {
  ProjectId,
  type ActionsJob,
  type ActionsListRunsInput,
  type ActionsRepositoryErrorKind,
  type ActionsRun,
  type ActionsStatus,
} from "@t3tools/contracts";
import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export const ACTIONS_FILTER_STATUSES = [
  "in_progress",
  "queued",
  "success",
  "failure",
  "cancelled",
] as const satisfies ReadonlyArray<ActionsStatus>;
export type ActionsFilterStatus = (typeof ACTIONS_FILTER_STATUSES)[number];

export type ActionsTone = "success" | "danger" | "warning" | "muted";

export const PAGE_SIZE = 30;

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

export function actionsStatusLabel(status: ActionsStatus, resolve: MessageResolver): string {
  return resolve(STATUS_LABELS[status]);
}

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

export function isActionsFilterStatus(value: unknown): value is ActionsFilterStatus {
  return ACTIONS_FILTER_STATUSES.some((status) => status === value);
}

const ERROR_MESSAGES = {
  forbidden: msg("GitHub denied access to Actions for this repository."),
  rate_limited: msg("The GitHub API limit was reached. Try again in a few minutes."),
  not_found: msg("This repository or its runs were not found on GitHub."),
  conflict: msg("GitHub refused because of the run's current state."),
  unknown: msg("Could not read the runs of this repository."),
} as const satisfies Record<ActionsRepositoryErrorKind, string>;

export function actionsRepositoryErrorLabel(
  kind: ActionsRepositoryErrorKind,
  resolve: MessageResolver,
): string {
  return resolve(ERROR_MESSAGES[kind]);
}

export function repositoryKey(ref: { readonly host: string; readonly repository: string }) {
  return `${ref.host}/${ref.repository}`;
}

export function parseRepositoryKey(value: string | undefined) {
  if (value === undefined) return null;
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return null;
  return { host: value.slice(0, slash), repository: value.slice(slash + 1) };
}

export function parsePositiveId(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,15}$/.test(value)) return null;
  const id = Number(value);
  return id > 0 ? id : null;
}

/** The run, and job, a GitHub Actions check URL points at; null for any other check. */
export function parseActionsCheckUrl(url: string | null) {
  if (url === null) return null;
  const match = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(
    url,
  );
  if (match === null) return null;
  const [, host, repository, runId, jobId] = match;
  if (host === undefined || repository === undefined || runId === undefined) return null;
  return {
    host,
    repository,
    runId: Number(runId),
    jobId: jobId === undefined ? null : Number(jobId),
  };
}

export const shortSha = (sha: string) => sha.slice(0, 7);

const runStart = (run: ActionsRun) => Date.parse(run.startedAt ?? run.createdAt);

export function sortRunsByStart(runs: ReadonlyArray<ActionsRun>): ReadonlyArray<ActionsRun> {
  return runs.toSorted((a, b) => runStart(b) - runStart(a));
}

export function actionsDurationMs(
  startedAt: string | null,
  endedAt: string | null,
  active: boolean,
  nowMs: number,
): number | null {
  if (startedAt === null) return null;
  const start = Date.parse(startedAt);
  const end = active ? nowMs : endedAt === null ? null : Date.parse(endedAt);
  if (end === null || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

export function actionsRunDurationMs(run: ActionsRun, nowMs: number): number | null {
  return actionsDurationMs(run.startedAt, run.updatedAt, isActionsStatusActive(run.status), nowMs);
}

export function actionsJobsDurationMs(
  jobs: ReadonlyArray<Pick<ActionsJob, "startedAt" | "completedAt" | "status">>,
  nowMs: number,
): number | null {
  const starts = jobs.flatMap((job) => (job.startedAt === null ? [] : [Date.parse(job.startedAt)]));
  if (starts.length === 0) return null;
  const active = jobs.some((job) => isActionsStatusActive(job.status));
  const ends = jobs.flatMap((job) =>
    job.completedAt === null ? [] : [Date.parse(job.completedAt)],
  );
  const start = Math.min(...starts);
  const end = active ? nowMs : ends.length === 0 ? null : Math.max(...ends);
  return end === null ? null : Math.max(0, end - start);
}

/** One status for a group of jobs: a failure wins, then anything still going. */
export function aggregateActionsStatus(statuses: ReadonlyArray<ActionsStatus>): ActionsStatus {
  const has = (status: ActionsStatus) => statuses.includes(status);
  if (has("failure")) return "failure";
  if (has("in_progress")) return "in_progress";
  if (has("waiting")) return "waiting";
  if (has("queued")) return "queued";
  if (has("cancelled")) return "cancelled";
  if (statuses.length > 0 && statuses.every((status) => status === "skipped")) return "skipped";
  if (has("success")) return "success";
  return statuses[0] ?? "neutral";
}

export function actionsListInput(filters: {
  readonly projectId: string | undefined;
  readonly status: ActionsFilterStatus | undefined;
  readonly branch: string | undefined;
}): ActionsListRunsInput {
  return {
    perPage: PAGE_SIZE,
    ...(filters.projectId === undefined ? {} : { projectIds: [ProjectId.make(filters.projectId)] }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.branch === undefined ? {} : { branch: filters.branch }),
  };
}

export const hasFailedJob = (jobs: ReadonlyArray<Pick<ActionsJob, "status">>) =>
  jobs.some((job) => job.status === "failure");
