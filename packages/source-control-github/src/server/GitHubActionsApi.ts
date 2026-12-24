import type {
  ActionsAnnotation,
  ActionsJob,
  ActionsRun,
  ActionsStepLog,
} from "@t3tools/contracts/actions";
import {
  SourceControlActionsError,
  type SourceControlActionsApi,
} from "@t3tools/source-control-core/server/Actions";
import { tailLogLines } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { normalizeActionsStatus, resolveWorkflowGraph } from "./gitHubActionsWorkflow.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const LOG_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_TAIL_LINES = 200;
const WORKFLOW_MAX_BYTES = 512 * 1024;
const WORKFLOW_CACHE_SIZE = 64;
const JOBS_PER_PAGE = 100;
const STEP_LOG_MAX_LINES = 20_000;
const JOB_LOG_CACHE_SIZE = 8;
// Logs run up to LOG_MAX_BYTES each; bound the cache's memory, not only its entry count.
const JOB_LOG_CACHE_MAX_CHARS = 32 * 1024 * 1024;
const ANNOTATION_CONCURRENCY = 4;
// GitHub publishes a finished job's log a little after the job completes.
const LOG_PUBLISH_GRACE_MS = 5 * 60 * 1000;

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
  workflow_id: Schema.optional(Schema.NullOr(Schema.Number)),
  check_suite_id: Schema.optional(Schema.NullOr(Schema.Number)),
  actor: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
  head_commit: Schema.optional(Schema.NullOr(Schema.Struct({ message: NullableString }))),
});
type RunJson = typeof RunJson.Type;

const RunsJson = Schema.Struct({
  total_count: Schema.Number,
  workflow_runs: Schema.Array(RunJson),
});

const StepJson = Schema.Struct({
  number: Schema.Number,
  name: Schema.String,
  status: NullableString,
  conclusion: NullableString,
  started_at: NullableString,
  completed_at: NullableString,
});

const JobJson = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  status: NullableString,
  conclusion: NullableString,
  started_at: NullableString,
  completed_at: NullableString,
  runner_name: NullableString,
  html_url: NullableString,
  steps: Schema.optional(Schema.Array(StepJson)),
});

const JobsJson = Schema.Struct({
  total_count: Schema.Number,
  jobs: Schema.Array(JobJson),
});

const WorkflowsJson = Schema.Struct({
  total_count: Schema.Number,
  workflows: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      path: Schema.String,
      state: Schema.String,
    }),
  ),
});

const CheckRunsJson = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      output: Schema.optional(
        Schema.NullOr(Schema.Struct({ annotations_count: Schema.optional(Schema.Number) })),
      ),
    }),
  ),
});

const AnnotationsJson = Schema.Array(
  Schema.Struct({
    annotation_level: NullableString,
    message: NullableString,
    title: NullableString,
    path: NullableString,
    start_line: Schema.optional(Schema.NullOr(Schema.Number)),
  }),
);

const decodeRuns = Schema.decodeUnknownEffect(Schema.fromJsonString(RunsJson));
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(RunJson));
const decodeJobs = Schema.decodeUnknownEffect(Schema.fromJsonString(JobsJson));
const decodeJob = Schema.decodeUnknownEffect(Schema.fromJsonString(JobJson));
const decodeWorkflows = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkflowsJson));
const decodeCheckRuns = Schema.decodeUnknownEffect(Schema.fromJsonString(CheckRunsJson));
const decodeAnnotations = Schema.decodeUnknownEffect(Schema.fromJsonString(AnnotationsJson));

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
    actor: run.actor?.login ?? null,
    commitMessage: firstLine(run.head_commit?.message),
    workflowId: run.workflow_id != null && run.workflow_id > 0 ? run.workflow_id : null,
  };
}

function firstLine(message: string | null | undefined) {
  const line = message?.split("\n", 1)[0]?.trim();
  return line === undefined || line.length === 0 ? null : line;
}

// Runner logs carry terminal color codes that a plain text view shows as noise.
const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export const stripAnsi = (text: string) => text.replace(ANSI_ESCAPE, "");

// What the runner prints first in a step: a `run`/`uses` header, a post step, or job completion.
const STEP_OPENING_LINE = /^(?:##\[group\]|Post job cleanup\.|Cleaning up orphan processes)/;

const LOG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z ?/;

/**
 * The lines of one step of a job log, without the runner's timestamp prefix. A line belongs to
 * the last started step whose `started_at` (GitHub gives whole seconds) is not after the line's
 * timestamp; a line before every step, or without a timestamp, stays with the step before it.
 */
export function selectStepLogLines(
  log: string,
  steps: ReadonlyArray<{ readonly number: number; readonly startedAt: string | null }>,
  stepNumber: number,
  maxLines = STEP_LOG_MAX_LINES,
): { readonly lines: ReadonlyArray<string>; readonly truncated: boolean } {
  const started = steps
    .flatMap((step) =>
      step.startedAt === null ? [] : [{ number: step.number, second: step.startedAt.slice(0, 19) }],
    )
    .toSorted((a, b) => a.number - b.number);
  const lines: Array<string> = [];
  if (started.length === 0) return { lines, truncated: false };
  let current = 0;
  for (const raw of log
    .replace(/^\uFEFF/, "")
    .replace(/\n$/, "")
    .split("\n")) {
    const line = raw.replace(/\r$/, "");
    const match = LOG_TIMESTAMP.exec(line);
    if (match !== null) {
      const second = match[1] ?? "";
      // Steps start on whole seconds, so inside the boundary second only a line that opens a
      // step moves on; the previous step's last lines stay with it.
      const opensStep = STEP_OPENING_LINE.test(line.slice(match[0].length));
      while (current + 1 < started.length) {
        const next = started[current + 1]?.second ?? "";
        if (next < second || (next === second && opensStep)) current += 1;
        else break;
        if (next === second) break;
      }
    }
    if (started[current]?.number === stepNumber) {
      lines.push(match === null ? line : line.slice(match[0].length));
    }
  }
  return lines.length > maxLines
    ? { lines: lines.slice(-maxLines), truncated: true }
    : { lines, truncated: false };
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
  // Finished jobs only, so opening several steps of one job downloads its log once.
  const jobLogs = new Map<
    string,
    {
      readonly log: string;
      readonly truncated: boolean;
      readonly steps: ReadonlyArray<{ readonly number: number; readonly startedAt: string | null }>;
    }
  >();

  const read = Effect.fn("GitHubActionsApi.read")(function* (input: {
    readonly host: string;
    readonly repository: string;
    readonly operation: string;
    readonly path: string;
    readonly accept?: string;
    readonly maxResponseBytes?: number;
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
        path: `${input.workflowId === undefined ? "actions" : `actions/workflows/${input.workflowId}`}/runs?${query.toString()}`,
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

  // Annotations are a bonus on the run page: any failure leaves the list empty.
  const annotationsOf = Effect.fn("GitHubActionsApi.annotationsOf")(
    function* (
      ref: { readonly host: string; readonly repository: string },
      checkSuiteId: number | null,
      jobNames: ReadonlyMap<number, string>,
    ) {
      if (checkSuiteId === null || checkSuiteId <= 0) return [] as Array<ActionsAnnotation>;
      const checkRuns = yield* read({
        ...ref,
        operation: "readActionsCheckRuns",
        path: `check-suites/${checkSuiteId}/check-runs?per_page=100`,
      }).pipe(Effect.flatMap((response) => decodeCheckRuns(response.body)));
      const withAnnotations = checkRuns.check_runs.filter(
        (checkRun) => (checkRun.output?.annotations_count ?? 0) > 0,
      );
      const lists = yield* Effect.forEach(
        withAnnotations,
        (checkRun) =>
          read({
            ...ref,
            operation: "readActionsAnnotations",
            path: `check-runs/${checkRun.id}/annotations?per_page=100`,
          }).pipe(
            Effect.flatMap((response) => decodeAnnotations(response.body)),
            Effect.map((items) =>
              items.flatMap((item): Array<ActionsAnnotation> => {
                const level = item.annotation_level;
                if (level !== "failure" && level !== "warning" && level !== "notice") return [];
                return [
                  {
                    jobId: checkRun.id,
                    jobName: jobNames.get(checkRun.id) ?? checkRun.name,
                    level,
                    message: item.message ?? "",
                    title: item.title ?? null,
                    path: item.path ?? null,
                    startLine:
                      item.start_line != null && item.start_line > 0 ? item.start_line : null,
                  },
                ];
              }),
            ),
            Effect.orElseSucceed(() => [] as Array<ActionsAnnotation>),
          ),
        { concurrency: ANNOTATION_CONCURRENCY },
      );
      return lists.flat();
    },
    Effect.orElseSucceed(() => [] as Array<ActionsAnnotation>),
  );

  const runDetail: SourceControlActionsApi["runDetail"] = Effect.fn("GitHubActionsApi.runDetail")(
    function* (input) {
      const [runResponse, jobsResponse] = yield* Effect.all(
        [
          read({
            host: input.host,
            repository: input.repository,
            operation: "readActionsRun",
            path: `actions/runs/${input.runId}`,
          }),
          read({
            host: input.host,
            repository: input.repository,
            operation: "readActionsRunJobs",
            path: `actions/runs/${input.runId}/jobs?filter=latest&per_page=${JOBS_PER_PAGE}`,
          }),
        ],
        { concurrency: 2 },
      );
      const runJson = yield* decodeRun(runResponse.body);
      const run = toActionsRun(input.host, input.repository, runJson);
      const { jobs: apiJobs } = yield* decodeJobs(jobsResponse.body);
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
      const annotations = yield* annotationsOf(
        input,
        runJson.check_suite_id ?? null,
        new Map(apiJobs.map((job) => [job.id, job.name])),
      );
      return { run, jobs, annotations, graph: placements?.graph ?? "unresolved" };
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
        maxResponseBytes: LOG_MAX_BYTES,
        timeout: "60 seconds",
      });
      const body = stripAnsi(response.body);
      if (input.full === true) return { log: body, truncated: response.truncated };
      const tail = tailLogLines(body, input.tailLines ?? DEFAULT_TAIL_LINES);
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

  const stepLog: SourceControlActionsApi["stepLog"] = Effect.fn("GitHubActionsApi.stepLog")(
    function* (input) {
      const key = `${input.host}\0${input.repository}\0${input.jobId}`;
      const pending: ActionsStepLog = { state: "pending", lines: [], truncated: false };
      let entry = jobLogs.get(key);
      if (entry !== undefined) {
        jobLogs.delete(key);
        jobLogs.set(key, entry);
      } else {
        const jobResponse = yield* read({
          host: input.host,
          repository: input.repository,
          operation: "readActionsJob",
          path: `actions/jobs/${input.jobId}`,
        });
        const job = yield* decodeJob(jobResponse.body);
        if (job.status !== "completed") return pending;
        // A skipped step gets a `started_at` but prints nothing, so it must not claim lines.
        const steps = (job.steps ?? []).map((step) => ({
          number: step.number,
          startedAt: step.conclusion === "skipped" ? null : (step.started_at ?? null),
        }));
        const response = yield* read({
          host: input.host,
          repository: input.repository,
          operation: "readActionsJobLog",
          path: `actions/jobs/${input.jobId}/logs`,
          maxResponseBytes: LOG_MAX_BYTES,
          timeout: "60 seconds",
        }).pipe(
          // The log redirects to Azure blob storage, whose connects time out intermittently.
          Effect.retry({ times: 1, while: (error) => error._tag === "GitHubApiRequestError" }),
          Effect.catchTags({
            GitHubApiNotFoundError: (error) =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((now) =>
                  job.completed_at != null &&
                  now - Date.parse(job.completed_at) < LOG_PUBLISH_GRACE_MS
                    ? Effect.succeed(null)
                    : Effect.fail(error),
                ),
              ),
          }),
        );
        if (response === null) return pending;
        entry = { log: stripAnsi(response.body), truncated: response.truncated, steps };
        jobLogs.set(key, entry);
        let cachedChars = 0;
        for (const cached of jobLogs.values()) cachedChars += cached.log.length;
        for (const [oldest, cached] of jobLogs) {
          if (jobLogs.size <= 1) break;
          if (jobLogs.size <= JOB_LOG_CACHE_SIZE && cachedChars <= JOB_LOG_CACHE_MAX_CHARS) break;
          cachedChars -= cached.log.length;
          jobLogs.delete(oldest);
        }
      }
      const selected = selectStepLogLines(entry.log, entry.steps, input.stepNumber);
      return {
        state: "ready" as const,
        lines: selected.lines,
        truncated: selected.truncated || entry.truncated,
      };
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

  const listWorkflows: SourceControlActionsApi["listWorkflows"] = Effect.fn(
    "GitHubActionsApi.listWorkflows",
  )(
    function* (input) {
      const response = yield* read({
        host: input.host,
        repository: input.repository,
        operation: "listActionsWorkflows",
        path: "actions/workflows?per_page=100",
      });
      const { workflows } = yield* decodeWorkflows(response.body);
      return workflows.map(({ id, name, path, state }) => ({ id, name, path, state }));
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((error) =>
          error._tag === "SourceControlActionsError"
            ? error
            : toActionsError("listActionsWorkflows", error),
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

  return {
    listRuns,
    runDetail,
    jobLog,
    stepLog,
    listWorkflows,
    rerun,
    cancel,
  } satisfies SourceControlActionsApi;
});
