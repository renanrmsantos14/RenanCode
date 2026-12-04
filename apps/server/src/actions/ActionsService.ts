import {
  ActionsOperationError,
  type ActionsJobLog,
  type ActionsJobLogInput,
  type ActionsListRunsInput,
  type ActionsListRunsRepositoryResult,
  type ActionsListRunsResult,
  type ActionsRepositoryRef,
  type ActionsRun,
  type ActionsRunDetail,
  type ActionsRunRef,
} from "@t3tools/contracts";
import type { SourceControlActionsApi } from "@t3tools/source-control-core/server/Actions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectService from "../project/ProjectService.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

const DEFAULT_PER_PAGE = 30;

/** CI runs of the repositories a client names, or of its projects' GitHub repositories. */
export class ActionsService extends Context.Service<
  ActionsService,
  {
    readonly listRuns: (
      input: ActionsListRunsInput,
    ) => Effect.Effect<ActionsListRunsResult, ActionsOperationError>;
    readonly runDetail: (
      input: ActionsRunRef,
    ) => Effect.Effect<ActionsRunDetail, ActionsOperationError>;
    readonly jobLog: (
      input: ActionsJobLogInput,
    ) => Effect.Effect<ActionsJobLog, ActionsOperationError>;
  }
>()("t3/actions/ActionsService") {}

const repositoryKey = (ref: ActionsRepositoryRef) =>
  `${ref.host.toLowerCase()}\0${ref.repository.toLowerCase()}`;

export const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const projects = yield* ProjectService.ProjectService;
  const api: SourceControlActionsApi | undefined = drivers.find(
    ({ instance }) => instance.actions !== undefined,
  )?.instance.actions;

  const requireApi = (operation: string) =>
    api === undefined
      ? Effect.fail(
          new ActionsOperationError({ operation, detail: "No host with CI runs is available." }),
        )
      : Effect.succeed(api);

  const projectRepositories = Effect.fn("ActionsService.projectRepositories")(function* (
    projectIds: ActionsListRunsInput["projectIds"],
  ) {
    const shells = yield* projects
      .listShells(projectIds === undefined ? undefined : { projectIds })
      .pipe(
        Effect.mapError(
          (error) =>
            new ActionsOperationError({
              operation: "actions.listRuns",
              detail: error.message || "Could not read the projects.",
            }),
        ),
      );
    const found = new Map<string, ActionsRepositoryRef>();
    for (const shell of shells) {
      const identity = shell.repositoryIdentity;
      if (identity?.provider !== "github") continue;
      const repository = sourceControlDefinitions.repositorySelector(identity);
      if (repository === null) continue;
      const ref = {
        host: sourceControlDefinitions.changeRequestHost(identity, "github"),
        repository,
      };
      found.set(identity.canonicalKey, ref);
    }
    return [...found.values()];
  });

  const listRuns: ActionsService["Service"]["listRuns"] = Effect.fn("ActionsService.listRuns")(
    function* (input) {
      const actions = yield* requireApi("actions.listRuns");
      const explicit = input.repositories ?? [];
      const fromProjects =
        explicit.length > 0 && input.projectIds === undefined
          ? []
          : yield* projectRepositories(input.projectIds);
      const repositories = new Map<string, ActionsRepositoryRef>();
      for (const ref of [...explicit, ...fromProjects]) {
        repositories.set(repositoryKey(ref), { host: ref.host, repository: ref.repository });
      }
      const pages = new Map(
        (input.cursors ?? []).map((cursor) => [repositoryKey(cursor), cursor.page]),
      );
      const perPage = input.perPage ?? DEFAULT_PER_PAGE;
      const results = yield* Effect.forEach(
        repositories,
        ([key, ref]) =>
          actions
            .listRuns({
              ...ref,
              status: input.status,
              branch: input.branch,
              page: pages.get(key) ?? 1,
              perPage,
            })
            .pipe(
              Effect.map((read) => ({
                runs: read.runs,
                repository: { ...ref, nextPage: read.nextPage, error: null },
              })),
              Effect.catch((error) =>
                Effect.succeed({
                  runs: [] as ReadonlyArray<ActionsRun>,
                  repository: {
                    ...ref,
                    nextPage: null,
                    error: { kind: error.kind, message: error.detail },
                  } satisfies ActionsListRunsRepositoryResult,
                }),
              ),
            ),
        { concurrency: 4 },
      );
      return {
        runs: results
          .flatMap(({ runs }) => runs)
          .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
        repositories: results.map(({ repository }) => repository),
      };
    },
  );

  const toOperationError = (operation: string) =>
    Effect.mapError(
      (error: { readonly kind: ActionsOperationError["kind"]; readonly detail: string }) =>
        new ActionsOperationError({ operation, detail: error.detail, kind: error.kind }),
    );

  const runDetail: ActionsService["Service"]["runDetail"] = Effect.fn("ActionsService.runDetail")(
    function* (input) {
      const actions = yield* requireApi("actions.runDetail");
      return yield* actions.runDetail(input).pipe(toOperationError("actions.runDetail"));
    },
  );

  const jobLog: ActionsService["Service"]["jobLog"] = Effect.fn("ActionsService.jobLog")(
    function* (input) {
      const actions = yield* requireApi("actions.jobLog");
      return yield* actions.jobLog(input).pipe(toOperationError("actions.jobLog"));
    },
  );

  return { listRuns, runDetail, jobLog } satisfies ActionsService["Service"];
});

export const layer = Layer.effect(ActionsService, make);
