import {
  ActionsOperationError,
  type ActionsJobLog,
  type ActionsJobLogInput,
  type ActionsListRunsInput,
  type ActionsListRunsRepositoryResult,
  type ActionsListRunsResult,
  type ActionsRefreshEvent,
  type ActionsRepositoryRef,
  type ActionsRerunInput,
  type ActionsRun,
  type ActionsRunDetail,
  type ActionsRunRef,
} from "@t3tools/contracts";
import type {
  SourceControlActionsApi,
  SourceControlActionsError,
} from "@t3tools/source-control-core/server/Actions";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as ActionsRefreshes from "./ActionsRefreshes.ts";

const DEFAULT_PER_PAGE = 30;
const LIST_CACHE_TTL_MS = 5_000;
const LIST_CACHE_SIZE = 64;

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
    readonly rerun: (input: ActionsRerunInput) => Effect.Effect<void, ActionsOperationError>;
    readonly cancel: (input: ActionsRunRef) => Effect.Effect<void, ActionsOperationError>;
    /** A run changed on GitHub or through this service; clients reread what shows it. */
    readonly subscribeRefreshes: Stream.Stream<ActionsRefreshEvent>;
  }
>()("t3/actions/ActionsService") {}

type ListRunsQuery = Parameters<SourceControlActionsApi["listRuns"]>[0];
type ListRead = Effect.Success<ReturnType<SourceControlActionsApi["listRuns"]>>;

const repositoryKey = (ref: ActionsRepositoryRef) =>
  `${ref.host.toLowerCase()}\0${ref.repository.toLowerCase()}`;

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const projects = yield* ProjectService.ProjectService;
  const refreshes = yield* ActionsRefreshes.ActionsRefreshes;
  const scope = yield* Effect.scope;
  // One read per repository, page and filter at a time, kept for a few seconds: a burst of
  // webhooks makes every open list reread, and they would otherwise each spend the quota.
  // Oldest first; a refresh published for the repository changes its keys, so it is never served stale.
  const listCache = new Map<
    string,
    {
      readonly read: Deferred.Deferred<ListRead, SourceControlActionsError>;
      settledAt: number | null;
    }
  >();
  const api: SourceControlActionsApi | undefined = drivers.find(
    ({ instance }) => instance.actions !== undefined,
  )?.instance.actions;

  const requireApi = (
    operation: string,
  ): Effect.Effect<SourceControlActionsApi, ActionsOperationError> =>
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

  const cachedListRuns = Effect.fn("ActionsService.cachedListRuns")(function* (
    actions: SourceControlActionsApi,
    query: ListRunsQuery,
  ) {
    const key = [
      repositoryKey(query),
      refreshes.version(query),
      query.status ?? "",
      query.branch ?? "",
      query.page,
      query.perPage,
    ].join("\0");
    const now = yield* Clock.currentTimeMillis;
    const hit = listCache.get(key);
    if (hit !== undefined && (hit.settledAt === null || now - hit.settledAt < LIST_CACHE_TTL_MS)) {
      return yield* Deferred.await(hit.read);
    }
    const entry: NonNullable<typeof hit> = {
      read: Deferred.makeUnsafe<ListRead, SourceControlActionsError>(),
      settledAt: null,
    };
    listCache.delete(key);
    listCache.set(key, entry);
    while (listCache.size > LIST_CACHE_SIZE) {
      const oldest = listCache.keys().next();
      if (oldest.done) break;
      listCache.delete(oldest.value);
    }
    // Forked, so a caller that goes away does not cancel the read the others wait on.
    yield* actions.listRuns(query).pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Clock.currentTimeMillis.pipe(
          Effect.tap((settledAt) => Effect.sync(() => void (entry.settledAt = settledAt))),
          Effect.andThen(Deferred.done(entry.read, exit)),
        ),
      ),
      Effect.forkIn(scope),
    );
    return yield* Deferred.await(entry.read);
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
          cachedListRuns(actions, {
            ...ref,
            status: input.status,
            branch: input.branch,
            page: pages.get(key) ?? 1,
            perPage,
          }).pipe(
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

  // A person's click goes ahead of background reads when the rate limit is nearly spent.
  const mutate = (
    operation: string,
    ref: ActionsRunRef,
    call: (api: SourceControlActionsApi) => Effect.Effect<void, SourceControlActionsError>,
  ) =>
    requireApi(operation).pipe(
      Effect.flatMap((actions) =>
        call(actions).pipe(
          toOperationError(operation),
          Effect.provideService(SourceControlRateLimit.Interactive, true),
        ),
      ),
      Effect.andThen(
        refreshes.publish({ host: ref.host, repository: ref.repository, runId: ref.runId }),
      ),
    );

  const rerun: ActionsService["Service"]["rerun"] = Effect.fn("ActionsService.rerun")(
    function* (input) {
      return yield* mutate("actions.rerun", input, (actions) => actions.rerun(input));
    },
  );

  const cancel: ActionsService["Service"]["cancel"] = Effect.fn("ActionsService.cancel")(
    function* (input) {
      return yield* mutate("actions.cancel", input, (actions) => actions.cancel(input));
    },
  );

  return {
    listRuns,
    runDetail,
    jobLog,
    rerun,
    cancel,
    subscribeRefreshes: refreshes.stream,
  } satisfies ActionsService["Service"];
});

export const layer = Layer.effect(ActionsService, make);
