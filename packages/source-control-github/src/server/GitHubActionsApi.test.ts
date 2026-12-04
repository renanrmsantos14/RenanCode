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

describe("GitHubActionsApi reads", () => {
  const runJson = JSON.stringify({
    id: 42,
    run_number: 1,
    event: "push",
    head_sha: "abc",
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-04T10:00:00Z",
    updated_at: "2026-12-04T10:05:00Z",
  });
  const jobsPage = (count: number, total: number, offset: number) =>
    JSON.stringify({
      total_count: total,
      jobs: Array.from({ length: count }, (_, index) => ({
        id: offset + index + 1,
        name: `job ${offset + index + 1}`,
        status: "completed",
        conclusion: "success",
      })),
    });

  const reading = (total: number) => {
    const paths: Array<string> = [];
    const layer = Layer.mock(GitHubRest.GitHubRest)({
      rest: (input) => {
        paths.push(input.path);
        if (!input.path.includes("/jobs?")) return Effect.succeed({ ...ok, body: runJson });
        const page = Number(new URL(`https://x/${input.path}`).searchParams.get("page"));
        const offset = (page - 1) * 100;
        return Effect.succeed({
          ...ok,
          body: jobsPage(Math.max(0, Math.min(100, total - offset)), total, offset),
        });
      },
    });
    return { paths, layer };
  };

  it.effect("reads every page of jobs", () => {
    const { paths, layer } = reading(230);
    return Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const detail = yield* api.runDetail(run);
      assert.strictEqual(detail.jobs.length, 230);
      assert.strictEqual(paths.filter((path) => path.includes("/jobs?")).length, 3);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops after five pages of jobs", () => {
    const { paths, layer } = reading(1000);
    return Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const detail = yield* api.runDetail(run);
      assert.strictEqual(detail.jobs.length, 500);
      assert.strictEqual(paths.filter((path) => path.includes("/jobs?")).length, 5);
    }).pipe(Effect.provide(layer));
  });

  it.effect("caps the full log at 1 MB and keeps its end", () => {
    const seen: Array<{ maxResponseBytes?: number; keepOnTruncate?: string }> = [];
    const layer = Layer.mock(GitHubRest.GitHubRest)({
      rest: (input) => {
        seen.push({
          ...(input.maxResponseBytes === undefined
            ? {}
            : { maxResponseBytes: input.maxResponseBytes }),
          ...(input.keepOnTruncate === undefined ? {} : { keepOnTruncate: input.keepOnTruncate }),
        });
        return Effect.succeed({ ...ok, body: "a\nb\nc", truncated: true });
      },
    });
    return Effect.gen(function* () {
      const api = yield* GitHubActionsApi.make;
      const full = yield* api.jobLog({ ...run, jobId: 7, full: true });
      const tail = yield* api.jobLog({ ...run, jobId: 7 });
      assert.deepStrictEqual(full, { log: "a\nb\nc", truncated: true });
      assert.strictEqual(tail.truncated, true);
      assert.deepStrictEqual(seen, [
        { maxResponseBytes: 1024 * 1024, keepOnTruncate: "end" },
        { maxResponseBytes: 16 * 1024 * 1024, keepOnTruncate: "end" },
      ]);
    }).pipe(Effect.provide(layer));
  });
});
