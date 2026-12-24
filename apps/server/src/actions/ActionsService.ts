import {
  ActionsOperationError,
  type ActionsJobLog,
  type ActionsJobLogInput,
  type ActionsListRunsInput,
  type ActionsListRunsRepositoryResult,
  type ActionsListRunsResult,
  type ActionsListWorkflowsResult,
  type ActionsRefreshEvent,
  type ActionsRepositoryRef,
  type ActionsRerunInput,
  type ActionsRun,
  type ActionsRunDetail,
  type ActionsRunRef,
  type ActionsStepLog,
  type ActionsStepLogInput,
} from "@t3tools/contracts/actions";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type {
  SourceControlActionsApi,
  SourceControlActionsError,
} from "@t3tools/source-control-core/server/Actions";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as GitHubRepositoryWebhooks from "../pullRequest/GitHubRepositoryWebhooks.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as ActionsRefreshes from "./ActionsRefreshes.ts";

const DEFAULT_PER_PAGE = 30;
const HOOK_RECHECK_MS = 60 * 60 * 1000;
const HOOK_RETRY_MS = 10 * 60 * 1000;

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
    readonly stepLog: (
      input: ActionsStepLogInput,
    ) => Effect.Effect<ActionsStepLog, ActionsOperationError>;
    readonly listWorkflows: (
      input: ActionsRepositoryRef,
    ) => Effect.Effect<ActionsListWorkflowsResult, ActionsOperationError>;
    readonly rerun: (input: ActionsRerunInput) => Effect.Effect<void, ActionsOperationError>;
    readonly cancel: (input: ActionsRunRef) => Effect.Effect<void, ActionsOperationError>;
    /** A run changed on GitHub or through this service; clients reread what shows it. */
    readonly subscribeRefreshes: Stream.Stream<ActionsRefreshEvent>;
  }
>()("t3/actions/ActionsService") {}

/** A fork's own pushes and checks run on the fork its `origin` names, not on the upstream. */
export function actionsRepositoryOf(
  identity: RepositoryIdentity | null | undefined,
): ActionsRepositoryRef | null {
  if (identity?.provider !== "github") return null;
  const binding = sourceControlDefinitions.issueBindings(identity).at(-1);
  return binding === undefined ? null : { host: binding.host, repository: binding.scope };
}

// Only the GitHub driver exposes CI runs, and repositoryRef only accepts GitHub identities.
const GITHUB_KIND = SourceControlProviderKind.make("github");

const repositoryKey = (ref: ActionsRepositoryRef) =>
  `${ref.host.toLowerCase()}\0${ref.repository.toLowerCase()}`;

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const projects = yield* ProjectService.ProjectService;
  const refreshes = yield* ActionsRefreshes.ActionsRefreshes;
  const webhooks = yield* GitHubRepositoryWebhooks.GitHubRepositoryWebhooks;
  const scope = yield* Effect.scope;
  const hookCheckedAt = new Map<string, number>();
  const requireApi = (
    operation: string,
  ): Effect.Effect<SourceControlActionsApi, ActionsOperationError> =>
    drivers.get(GITHUB_KIND).pipe(
      Effect.flatMap((driver) =>
        driver?.actions === undefined
          ? Effect.fail(
              new ActionsOperationError({
                operation,
                detail: "No host with CI runs is available.",
              }),
            )
          : Effect.succeed(driver.actions),
      ),
    );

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
      const ref = actionsRepositoryOf(identity);
      if (ref !== null) found.set(repositoryKey(ref), ref);
    }
    return [...found.values()];
  });

  const claimed = new Map<string, ActionsRepositoryRef>();

  // Live updates come through each project repository's webhook, kept whether or not a PR
  // there is watched; the pull request watcher leaves a hook alone while this still holds it.
  const ensureWebhook = Effect.fn("ActionsService.ensureWebhook")(
    function* (ref: ActionsRepositoryRef) {
      const key = repositoryKey(ref);
      const now = yield* Clock.currentTimeMillis;
      if (now < (hookCheckedAt.get(key) ?? 0)) return;
      hookCheckedAt.set(key, now + HOOK_RETRY_MS);
      claimed.set(key, ref);
      if (yield* webhooks.ensure(ref.host, ref.repository, "actions")) {
        hookCheckedAt.set(key, now + HOOK_RECHECK_MS);
      }
    },
    Effect.forkIn(scope),
    Effect.asVoid,
  );

  const syncWebhooks = Effect.fn("ActionsService.syncWebhooks")(function* () {
    const current = yield* projectRepositories(undefined);
    const keys = new Set(current.map(repositoryKey));
    yield* Effect.forEach(current, ensureWebhook, { discard: true });
    for (const [key, ref] of claimed) {
      if (keys.has(key)) continue;
      if (yield* webhooks.remove(ref.host, ref.repository, "actions")) {
        claimed.delete(key);
        hookCheckedAt.delete(key);
      }
    }
  });

  yield* syncWebhooks().pipe(
    Effect.ignore,
    Effect.repeat(Schedule.spaced("10 minutes")),
    Effect.forkIn(scope),
  );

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
      yield* Effect.forEach(fromProjects, ensureWebhook, { discard: true });
      const pages = new Map(
        (input.cursors ?? []).map((cursor) => [repositoryKey(cursor), cursor.page]),
      );
      const perPage = input.perPage ?? DEFAULT_PER_PAGE;
      if (input.workflowId !== undefined && repositories.size !== 1) {
        return yield* new ActionsOperationError({
          operation: "actions.listRuns",
          detail: "Filtering by workflow needs exactly one repository.",
        });
      }
      const results = yield* Effect.forEach(
        repositories,
        ([key, ref]) =>
          actions
            .listRuns({
              ...ref,
              status: input.status,
              branch: input.branch,
              workflowId: input.workflowId,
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

  const stepLog: ActionsService["Service"]["stepLog"] = Effect.fn("ActionsService.stepLog")(
    function* (input) {
      const actions = yield* requireApi("actions.stepLog");
      return yield* actions.stepLog(input).pipe(toOperationError("actions.stepLog"));
    },
  );

  const listWorkflows: ActionsService["Service"]["listWorkflows"] = Effect.fn(
    "ActionsService.listWorkflows",
  )(function* (input) {
    const actions = yield* requireApi("actions.listWorkflows");
    return yield* actions.listWorkflows(input).pipe(toOperationError("actions.listWorkflows"));
  });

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
    stepLog,
    listWorkflows,
    rerun,
    cancel,
    subscribeRefreshes: refreshes.stream,
  } satisfies ActionsService["Service"];
});

export const layer = Layer.effect(ActionsService, make);
