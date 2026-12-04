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
