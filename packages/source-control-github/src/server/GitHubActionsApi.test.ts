import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitHubActionsApi from "./GitHubActionsApi.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const ok = {
  status: 201,
  headers: {},
  body: "",
  truncated: false,
  invalidUtf8: false,
} as const;

const run = { host: "github.com", repository: "Acme/Widgets", runId: 42 };

const recording = () => {
  const calls: Array<string> = [];
  const layer = Layer.mock(GitHubRest.GitHubRest)({
    rest: (input) => {
      calls.push(`${input.method ?? "GET"} ${input.path}`);
      return Effect.succeed(ok);
    },
  });
  return { calls, layer };
};

describe("GitHubActionsApi mutations", () => {
  it.effect("maps each rerun mode and cancel to its endpoint", () => {
    const { calls, layer } = recording();
    return Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      yield* api.rerun({ ...run, mode: "all" });
      yield* api.rerun({ ...run, mode: "failed" });
      yield* api.rerun({ ...run, mode: "job", jobId: 7 });
      yield* api.cancel(run);
      assert.deepStrictEqual(calls, [
        "POST repos/Acme/Widgets/actions/runs/42/rerun",
        "POST repos/Acme/Widgets/actions/runs/42/rerun-failed-jobs",
        "POST repos/Acme/Widgets/actions/jobs/7/rerun",
        "POST repos/Acme/Widgets/actions/runs/42/cancel",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses a job rerun without a job id before calling GitHub", () => {
    const { calls, layer } = recording();
    return Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const error = yield* api.rerun({ ...run, mode: "job" }).pipe(Effect.flip);
      assert.strictEqual(error.kind, "unknown");
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layer));
  });

  it("maps GitHub refusals to forbidden and conflict", () => {
    const kindOf = (status: number) =>
      GitHubActionsApi.toActionsError(
        "cancelActionsRun",
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "cancelActionsRun",
          status,
        }),
      ).kind;
    assert.strictEqual(kindOf(403), "forbidden");
    assert.strictEqual(kindOf(409), "conflict");
    assert.strictEqual(kindOf(422), "conflict");
    assert.strictEqual(kindOf(500), "unknown");
  });
});

describe("stripAnsi", () => {
  it("drops the runner's color codes and keeps the text", () => {
    assert.strictEqual(
      GitHubActionsApi.stripAnsi("2026-12-04T19:01:05Z \u001b[36;1mfail_open() {\u001b[0m"),
      "2026-12-04T19:01:05Z fail_open() {",
    );
  });
});

const response = (body: unknown, truncated = false) =>
  ({
    status: 200,
    headers: {},
    body: JSON.stringify(body),
    truncated,
    invalidUtf8: false,
  }) as const;

const runJson = {
  id: 42,
  name: "CI",
  display_title: "Fix the build",
  path: ".github/workflows/ci.yml",
  run_number: 3,
  event: "push",
  head_branch: "main",
  head_sha: "abc",
  status: "completed",
  conclusion: "failure",
  created_at: "2026-12-04T19:00:00Z",
  updated_at: "2026-12-04T19:05:00Z",
  workflow_id: 9,
  check_suite_id: 77,
  actor: { login: "renan" },
  head_commit: { message: "Fix the build\n\nLonger body" },
};

const detailLayer = (annotationsFail: boolean) =>
  Layer.mock(GitHubRest.GitHubRest)({
    rest: (input) => {
      if (input.path.endsWith("actions/runs/42")) return Effect.succeed(response(runJson));
      if (input.path.includes("/jobs?")) {
        return Effect.succeed(response({ total_count: 0, jobs: [] }));
      }
      if (input.path.includes("check-suites/77/check-runs")) {
        return annotationsFail
          ? Effect.fail(
              new GitHubRequestPolicy.GitHubApiResponseError({
                host: "github.com",
                operation: input.operation,
                status: 500,
              }),
            )
          : Effect.succeed(
              response({
                check_runs: [
                  { id: 5, name: "build", output: { annotations_count: 1 } },
                  { id: 6, name: "lint", output: { annotations_count: 0 } },
                ],
              }),
            );
      }
      if (input.path.includes("check-runs/5/annotations")) {
        return Effect.succeed(
          response([
            {
              annotation_level: "failure",
              message: "Process completed with exit code 1.",
              title: null,
              path: ".github",
              start_line: 12,
            },
          ]),
        );
      }
      return Effect.fail(
        new GitHubRequestPolicy.GitHubApiNotFoundError({
          host: "github.com",
          operation: input.operation,
        }),
      );
    },
  });

describe("GitHubActionsApi runDetail", () => {
  it.effect("maps actor, first commit line, workflow id and annotations", () =>
    Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const detail = yield* api.runDetail(run);
      assert.strictEqual(detail.run.actor, "renan");
      assert.strictEqual(detail.run.commitMessage, "Fix the build");
      assert.strictEqual(detail.run.workflowId, 9);
      assert.deepStrictEqual(detail.annotations, [
        {
          jobId: 5,
          jobName: "build",
          level: "failure",
          message: "Process completed with exit code 1.",
          title: null,
          path: ".github",
          startLine: 12,
        },
      ]);
    }).pipe(Effect.provide(detailLayer(false))),
  );

  it.effect("keeps the detail when the annotations cannot be read", () =>
    Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const detail = yield* api.runDetail(run);
      assert.strictEqual(detail.run.id, 42);
      assert.deepStrictEqual(detail.annotations, []);
    }).pipe(Effect.provide(detailLayer(true))),
  );
});

describe("selectStepLogLines", () => {
  const steps = [
    { number: 1, startedAt: "2026-12-04T19:01:00.000Z" },
    { number: 2, startedAt: "2026-12-04T19:01:05.000Z" },
    { number: 3, startedAt: null },
    { number: 4, startedAt: "2026-12-04T19:01:05.000Z" },
  ];
  const log = [
    "\uFEFF2026-12-04T19:01:00.1000000Z Set up job",
    "2026-12-04T19:01:04.9000000Z still step one",
    "no timestamp continues step one",
    "2026-12-04T19:01:05.0100000Z step one ends in the boundary second",
    "2026-12-04T19:01:05.0200000Z ##[group]Run step two",
    "2026-12-04T19:01:05.0300000Z ##[group]Run step four",
    "continuation of step four",
    "2026-12-04T19:01:09.0000000Z later",
  ].join("\n");

  it("splits by timestamp, keeping untimed lines with the previous step", () => {
    assert.deepStrictEqual(GitHubActionsApi.selectStepLogLines(log, steps, 1).lines, [
      "Set up job",
      "still step one",
      "no timestamp continues step one",
      "step one ends in the boundary second",
    ]);
  });

  it("moves on inside a step's start second only at the line that opens it", () => {
    assert.deepStrictEqual(GitHubActionsApi.selectStepLogLines(log, steps, 2).lines, [
      "##[group]Run step two",
    ]);
    assert.deepStrictEqual(GitHubActionsApi.selectStepLogLines(log, steps, 4).lines, [
      "##[group]Run step four",
      "continuation of step four",
      "later",
    ]);
  });

  it("returns the last lines and flags truncation past the limit", () => {
    const long = Array.from({ length: 5 }, (_, i) => `2026-12-04T19:01:01Z line ${i}`).join("\n");
    assert.deepStrictEqual(GitHubActionsApi.selectStepLogLines(long, steps, 1, 2), {
      lines: ["line 3", "line 4"],
      truncated: true,
    });
  });
});
