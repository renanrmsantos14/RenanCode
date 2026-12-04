import { assert, describe, it } from "@effect/vitest";
import type { ActionsRefreshEvent } from "@t3tools/contracts";
import { SourceControlActionsError } from "@t3tools/source-control-core/server/Actions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as GitHubRepositoryWebhooks from "../pullRequest/GitHubRepositoryWebhooks.ts";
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
    Layer.merge(Layer.mock(GitHubRepositoryWebhooks.GitHubRepositoryWebhooks)({})),
    Layer.merge(
      Layer.succeed(ActionsRefreshes.ActionsRefreshes, {
        publish: (event) => Effect.sync(() => void published.push(event)),
        stream: Stream.empty,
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
