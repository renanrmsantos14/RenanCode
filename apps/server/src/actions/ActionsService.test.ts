import { assert, describe, it } from "@effect/vitest";
import type { ActionsRefreshEvent } from "@t3tools/contracts";
import { SourceControlActionsError } from "@t3tools/source-control-core/server/Actions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectService from "../project/ProjectService.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ActionsRefreshes from "./ActionsRefreshes.ts";
import * as ActionsService from "./ActionsService.ts";

const run = { host: "github.com", repository: "Acme/Widgets", runId: 42 };

const makeLayer = (
  cancel: () => Effect.Effect<void, SourceControlActionsError>,
  published: Array<ActionsRefreshEvent> = [],
) =>
  Layer.mock(ProjectService.ProjectService)({}).pipe(
    Layer.merge(
      Layer.succeed(SourceControlBuiltInDrivers.SourceControlDrivers, [
        {
          instance: {
            actions: {
              rerun: () => Effect.void,
              cancel,
            },
          },
        },
      ] as never),
    ),
    Layer.merge(
      Layer.succeed(ActionsRefreshes.ActionsRefreshes, {
        publish: (event) => Effect.sync(() => void published.push(event)),
        stream: Stream.empty,
        version: () => 0,
      }),
    ),
    (deps) => Layer.provideMerge(ActionsService.layer, deps),
  );

describe("ActionsService mutations", () => {
  it.effect("publishes a refresh for the run after a rerun and a cancel", () => {
    const published: Array<ActionsRefreshEvent> = [];
    return Effect.gen(function* () {
      const actions = yield* ActionsService.ActionsService;
      yield* actions.rerun({ ...run, mode: "failed" });
      yield* actions.cancel(run);
      assert.deepStrictEqual(published, [
        { host: "github.com", repository: "Acme/Widgets", runId: 42 },
        { host: "github.com", repository: "Acme/Widgets", runId: 42 },
      ]);
    }).pipe(Effect.provide(makeLayer(() => Effect.void, published)));
  });

  it.effect("maps a conflict to its kind and publishes nothing", () => {
    const published: Array<ActionsRefreshEvent> = [];
    return Effect.gen(function* () {
      const actions = yield* ActionsService.ActionsService;
      const error = yield* actions.cancel(run).pipe(Effect.flip);
      assert.strictEqual(error.kind, "conflict");
      assert.strictEqual(error.operation, "actions.cancel");
      assert.deepStrictEqual(published, []);
    }).pipe(
      Effect.provide(
        makeLayer(
          () =>
            Effect.fail(
              new SourceControlActionsError({
                operation: "cancelActionsRun",
                kind: "conflict",
                detail: "Cannot cancel a workflow run that is completed.",
              }),
            ),
          published,
        ),
      ),
    );
  });
});

describe("ActionsService listRuns", () => {
  const repository = { host: "github.com", repository: "Acme/Widgets" };
  const listingLayer = (calls: Array<number>) =>
    Layer.mock(ProjectService.ProjectService)({}).pipe(
      Layer.merge(
        Layer.succeed(SourceControlBuiltInDrivers.SourceControlDrivers, [
          {
            instance: {
              actions: {
                listRuns: (input: { readonly page: number }) =>
                  Effect.sync(() => void calls.push(input.page)).pipe(
                    Effect.as({ runs: [], nextPage: null }),
                  ),
              },
            },
          },
        ] as never),
      ),
      Layer.merge(ActionsRefreshes.layer),
      (deps) => Layer.provideMerge(ActionsService.layer, deps),
    );

  it.effect("shares one read between lists, and rereads after a refresh or a few seconds", () => {
    const calls: Array<number> = [];
    return Effect.gen(function* () {
      const actions = yield* ActionsService.ActionsService;
      const refreshes = yield* ActionsRefreshes.ActionsRefreshes;
      const list = actions.listRuns({ repositories: [repository] });
      yield* Effect.all([list, list], { concurrency: 2 });
      yield* list;
      assert.strictEqual(calls.length, 1);
      yield* actions.listRuns({
        repositories: [repository],
        cursors: [{ ...repository, page: 2 }],
      });
      assert.strictEqual(calls.length, 2);
      yield* refreshes.publish(repository);
      yield* list;
      assert.strictEqual(calls.length, 3);
      yield* TestClock.adjust("6 seconds");
      yield* list;
      assert.strictEqual(calls.length, 4);
    }).pipe(Effect.provide(listingLayer(calls)));
  });
});
