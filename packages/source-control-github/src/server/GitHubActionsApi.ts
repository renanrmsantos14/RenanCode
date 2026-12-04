import type { ActionsJob, ActionsRun } from "@t3tools/contracts";
import {
  SourceControlActionsError,
  type SourceControlActionsApi,
} from "@t3tools/source-control-core/server/Actions";
import { tailLogLines } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { normalizeActionsStatus, resolveWorkflowGraph } from "./gitHubActionsWorkflow.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const LOG_TAIL_MAX_BYTES = 16 * 1024 * 1024;
/** The full log goes over the websocket to the client; "Open on GitHub" has the rest. */
const LOG_FULL_MAX_BYTES = 1024 * 1024;
const DEFAULT_TAIL_LINES = 200;
const WORKFLOW_MAX_BYTES = 512 * 1024;
const WORKFLOW_CACHE_SIZE = 64;
const JOBS_PER_PAGE = 100;
const JOBS_MAX_PAGES = 5;

const NullableString = Schema.optional(Schema.NullOr(Schema.String));

const RunJson = Schema.Struct({
  id: Schema.Number,
  name: NullableString,
  display_title: NullableString,
  path: NullableString,
  run_number: Schema.Number,
  run_attempt: Schema.optional(Schema.NullOr(Schema.Number)),
  event: Schema.String,
  head_branch: NullableString,
  head_sha: Schema.String,
  status: NullableString,
  conclusion: NullableString,
  created_at: Schema.String,
  run_started_at: NullableString,
  updated_at: Schema.String,
  html_url: NullableString,
});
type RunJson = typeof RunJson.Type;

const RunsJson = Schema.Struct({
  total_count: Schema.Number,
  workflow_runs: Schema.Array(RunJson),
});

const JobsJson = Schema.Struct({
  total_count: Schema.Number,
  jobs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      status: NullableString,
      conclusion: NullableString,
      started_at: NullableString,
      completed_at: NullableString,
      runner_name: NullableString,
      html_url: NullableString,
      steps: Schema.optional(
        Schema.Array(
          Schema.Struct({
            number: Schema.Number,
            name: Schema.String,
            status: NullableString,
            conclusion: NullableString,
            started_at: NullableString,
            completed_at: NullableString,
          }),
        ),
      ),
    }),
  ),
});

const decodeRuns = Schema.decodeUnknownEffect(Schema.fromJsonString(RunsJson));
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(RunJson));
const decodeJobs = Schema.decodeUnknownEffect(Schema.fromJsonString(JobsJson));

function toActionsRun(host: string, repository: string, run: RunJson): ActionsRun {
  return {
    id: run.id,
    host,
    repository,
    workflowName: run.name?.trim() || `Workflow run ${run.id}`,
    path: run.path ?? "",
    title: run.display_title ?? null,
    runNumber: Math.max(1, run.run_number),
    attempt: Math.max(1, run.run_attempt ?? 1),
    event: run.event,
    branch: run.head_branch ?? null,
    headSha: run.head_sha,
    status: normalizeActionsStatus(run.status, run.conclusion),
    createdAt: run.created_at,
    startedAt: run.run_started_at ?? null,
    updatedAt: run.updated_at,
    url: run.html_url ?? null,
  };
}

/** Maps a failed GitHub call to what a client shows beside one repository. */
export function toActionsError(
  operation: string,
  error: GitHubRequestPolicy.GitHubApiError | Schema.SchemaError,
): SourceControlActionsError {
  const kind = (() => {
    switch (error._tag) {
      case "GitHubApiRateLimitError":
      case "SourceControlRateLimitPausedError":
        return "rate_limited" as const;
      case "GitHubApiNotFoundError":
        return "not_found" as const;
      case "GitHubApiAuthenticationError":
      case "GitHubNotSignedInError":
      case "GitHubHostDisabledError":
        return "forbidden" as const;
      case "GitHubApiResponseError":
        if (GitHubRequestPolicy.isForbiddenResponse(error)) return "forbidden" as const;
        return error.status === 409 || error.status === 422
          ? ("conflict" as const)
          : ("unknown" as const);
      default:
        return "unknown" as const;
    }
  })();
  return new SourceControlActionsError({ operation, kind, detail: error.message });
}

const repositoryRoot = (repository: string) => {
  const segments = repository.split("/");
  if (segments.length !== 2 || segments.some((segment) => ["", ".", ".."].includes(segment))) {
    return null;
  }
  return `repos/${segments.map(encodeURIComponent).join("/")}`;
};

/** @public */
export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  // Least recently used first; a hit moves the entry to the end.
  const workflowFiles = new Map<string, string>();

  const read = Effect.fn("GitHubActionsApi.read")(function* (input: {
    readonly host: string;
    readonly repository: string;
    readonly operation: string;
    readonly path: string;
    readonly accept?: string;
    readonly maxResponseBytes?: number;
    readonly keepOnTruncate?: "end";
    readonly timeout?: "60 seconds";
  }) {
    const root = repositoryRoot(input.repository);
    if (root === null) {
      return yield* new SourceControlActionsError({
        operation: input.operation,
        kind: "not_found",
        detail: `"${input.repository}" is not an owner/name repository.`,
      });
    }
    return yield* api.rest({
      host: input.host,
      operation: input.operation,
      path: `${root}/${input.path}`,
      ...(input.accept === undefined ? {} : { accept: input.accept }),
      ...(input.maxResponseBytes === undefined ? {} : { maxResponseBytes: input.maxResponseBytes }),
      ...(input.keepOnTruncate === undefined ? {} : { keepOnTruncate: input.keepOnTruncate }),
      ...(input.timeout === undefined ? {} : { timeout: input.timeout }),
    });
  });

  const listRuns: SourceControlActionsApi["listRuns"] = Effect.fn("GitHubActionsApi.listRuns")(
    function* (input) {
      const query = new URLSearchParams({
        per_page: String(input.perPage),
        page: String(input.page),
      });
      if (input.status !== undefined) query.set("status", input.status);
      if (input.branch !== undefined) query.set("branch", input.branch);
      const response = yield* read({
        host: input.host,
        repository: input.repository,
        operation: "listActionsRuns",
        path: `actions/runs?${query.toString()}`,
      });
      const { total_count, workflow_runs } = yield* decodeRuns(response.body);
      return {
        runs: workflow_runs.map((run) => toActionsRun(input.host, input.repository, run)),
        nextPage:
          workflow_runs.length === input.perPage && input.page * input.perPage < total_count
            ? input.page + 1
            : null,
      };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((error) =>
          error._tag === "SourceControlActionsError"
            ? error
            : toActionsError("listActionsRuns", error),
        ),
        Effect.annotateLogs({ repository: input.repository }),
      ),
  );

  // A workflow the file cannot be read for leaves the graph unresolved, not the run unreadable.
  const workflowText = Effect.fn("GitHubActionsApi.workflowText")(function* (run: ActionsRun) {
    const filePath = run.path.split("@")[0] ?? "";
    if (filePath.length === 0) return null;
    const key = `${run.host}\0${run.repository}\0${run.headSha}\0${filePath}`;
    const cached = workflowFiles.get(key);
    if (cached !== undefined) {
      workflowFiles.delete(key);
      workflowFiles.set(key, cached);
      return cached;
    }
    const text = yield* read({
      host: run.host,
      repository: run.repository,
      operation: "readActionsWorkflow",
      path: `contents/${filePath.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(run.headSha)}`,
      accept: "application/vnd.github.raw+json",
      maxResponseBytes: WORKFLOW_MAX_BYTES,
    }).pipe(
      Effect.map((response) => (response.truncated || response.invalidUtf8 ? null : response.body)),
      Effect.orElseSucceed(() => null),
    );
    if (text === null) return null;
    workflowFiles.set(key, text);
    if (workflowFiles.size > WORKFLOW_CACHE_SIZE) {
      const oldest = workflowFiles.keys().next();
      if (!oldest.done) workflowFiles.delete(oldest.value);
    }
    return text;
  });

  const runDetail: SourceControlActionsApi["runDetail"] = Effect.fn("GitHubActionsApi.runDetail")(
    function* (input) {
      const readJobsPage = (page: number) =>
        read({
          host: input.host,
          repository: input.repository,
          operation: "readActionsRunJobs",
          path: `actions/runs/${input.runId}/jobs?filter=latest&per_page=${JOBS_PER_PAGE}&page=${page}`,
        }).pipe(Effect.flatMap((response) => decodeJobs(response.body)));
      const readAllJobs = Effect.gen(function* () {
        const first = yield* readJobsPage(1);
        const jobs = [...first.jobs];
        for (let page = 2; page <= JOBS_MAX_PAGES && jobs.length < first.total_count; page += 1) {
          const next = yield* readJobsPage(page);
          if (next.jobs.length === 0) break;
          jobs.push(...next.jobs);
        }
        return jobs;
      });
      const [runResponse, apiJobs] = yield* Effect.all(
        [
          read({
            host: input.host,
            repository: input.repository,
            operation: "readActionsRun",
            path: `actions/runs/${input.runId}`,
          }),
          readAllJobs,
        ],
        { concurrency: 2 },
      );
      const run = toActionsRun(input.host, input.repository, yield* decodeRun(runResponse.body));
      const text = yield* workflowText(run);
      const placements =
        text === null
          ? null
          : resolveWorkflowGraph(
              text,
              apiJobs.map(({ id, name }) => ({ id, name })),
            );
      const placementOf = new Map(placements?.jobs.map((placement) => [placement.id, placement]));
      const jobs = apiJobs.map((job): ActionsJob => ({
        id: job.id,
        name: job.name,
        status: normalizeActionsStatus(job.status, job.conclusion),
        startedAt: job.started_at ?? null,
        completedAt: job.completed_at ?? null,
        runnerName: job.runner_name ?? null,
        url: job.html_url ?? null,
        steps: (job.steps ?? []).map((step) => ({
          number: step.number,
          name: step.name,
          status: normalizeActionsStatus(step.status, step.conclusion),
          startedAt: step.started_at ?? null,
          completedAt: step.completed_at ?? null,
        })),
        key: placementOf.get(job.id)?.key ?? null,
        matrixGroup: placementOf.get(job.id)?.matrixGroup ?? null,
        needs: placementOf.get(job.id)?.needs ?? [],
      }));
      return { run, jobs, graph: placements?.graph ?? "unresolved" };
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((error) =>
          error._tag === "SourceControlActionsError"
            ? error
            : toActionsError("readActionsRun", error),
        ),
      ),
  );

  const jobLog: SourceControlActionsApi["jobLog"] = Effect.fn("GitHubActionsApi.jobLog")(
    function* (input) {
      // The log is a redirect to storage; fetch drops the credential when it leaves GitHub.
      const response = yield* read({
        host: input.host,
        repository: input.repository,
        operation: "readActionsJobLog",
        path: `actions/jobs/${input.jobId}/logs`,
        maxResponseBytes: input.full === true ? LOG_FULL_MAX_BYTES : LOG_TAIL_MAX_BYTES,
        keepOnTruncate: "end",
        timeout: "60 seconds",
      });
      if (input.full === true) return { log: response.body, truncated: response.truncated };
      const tail = tailLogLines(response.body, input.tailLines ?? DEFAULT_TAIL_LINES);
      return { log: tail.log, truncated: tail.truncated || response.truncated };
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((error) =>
          error._tag === "SourceControlActionsError"
            ? error
            : toActionsError("readActionsJobLog", error),
        ),
      ),
  );

  const post = Effect.fn("GitHubActionsApi.post")(
    function* (input: {
      readonly host: string;
      readonly repository: string;
      readonly operation: string;
      readonly path: string;
    }) {
      const root = repositoryRoot(input.repository);
      if (root === null) {
        return yield* new SourceControlActionsError({
          operation: input.operation,
          kind: "not_found",
          detail: `"${input.repository}" is not an owner/name repository.`,
        });
      }
      yield* api.rest({
        host: input.host,
        operation: input.operation,
        method: "POST",
        path: `${root}/${input.path}`,
        discardSuccessBody: true,
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError((error) =>
          error._tag === "SourceControlActionsError"
            ? error
            : toActionsError(input.operation, error),
        ),
      ),
  );

  const rerun: SourceControlActionsApi["rerun"] = Effect.fn("GitHubActionsApi.rerun")(
    function* (input) {
      const base = { host: input.host, repository: input.repository, operation: "rerunActions" };
      if (input.mode === "job") {
        if (input.jobId === undefined) {
          return yield* new SourceControlActionsError({
            operation: base.operation,
            kind: "unknown",
            detail: "Re-running one job needs its job id.",
          });
        }
        return yield* post({ ...base, path: `actions/jobs/${input.jobId}/rerun` });
      }
      return yield* post({
        ...base,
        path: `actions/runs/${input.runId}/${input.mode === "failed" ? "rerun-failed-jobs" : "rerun"}`,
      });
    },
  );

  const cancel: SourceControlActionsApi["cancel"] = Effect.fn("GitHubActionsApi.cancel")(
    function* (input) {
      return yield* post({
        host: input.host,
        repository: input.repository,
        operation: "cancelActionsRun",
        path: `actions/runs/${input.runId}/cancel`,
      });
    },
  );

  return { listRuns, runDetail, jobLog, rerun, cancel } satisfies SourceControlActionsApi;
});
