import type {
  SourceControlRepositoryWebhook,
  SourceControlRepositoryWebhooks,
} from "@t3tools/source-control-core/server/driver";
import { normalizeHost } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { GitHubApiError } from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

export const WEBHOOK_EVENTS = [
  "pull_request",
  "pull_request_review",
  "check_suite",
  "check_run",
  "status",
  "workflow_run",
] as const;

/** How long a repository that refused its hooks to this credential is left alone. */
const REFUSED_PAUSE_MS = 60 * 60 * 1000;

const decodeHooks = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        config: Schema.Struct({ url: Schema.optional(Schema.String) }),
      }),
    ),
  ),
);

const hooksPath = (repository: string) => {
  const segments = repository.split("/");
  return segments.length === 2 && segments.every((segment) => !["", ".", ".."].includes(segment))
    ? `repos/${segments.map(encodeURIComponent).join("/")}/hooks`
    : undefined;
};

/** No admin on the repository, or a hook GitHub will not take: asking soon would fail again. */
const refused = (error: GitHubApiError) =>
  error._tag === "GitHubApiNotFoundError" ||
  (error._tag === "GitHubApiResponseError" && (error.status === 403 || error.status === 422));

/**
 * Credentials come from `GitHubRest`, which retries a request the app was refused with the
 * user's own credential. Hook URLs carry this machine's token, so they are never logged.
 */
interface OwnHook {
  readonly id: number;
  readonly url: string;
}

type HookSync = (path: string, ours: ReadonlyArray<OwnHook>) => Effect.Effect<void, GitHubApiError>;

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const pausedUntil = new Map<string, number>();

  const sync = Effect.fnUntraced(function* (
    input: SourceControlRepositoryWebhook,
    operation: string,
    run: HookSync,
  ) {
    const path = hooksPath(input.repository);
    if (path === undefined) return;
    const host = normalizeHost(input.host);
    const key = `${host} ${input.repository.toLowerCase()}`;
    if ((pausedUntil.get(key) ?? 0) > (yield* Clock.currentTimeMillis)) return;
    yield* Effect.gen(function* () {
      const listed = yield* api.rest({
        host,
        operation: "listRepositoryWebhooks",
        path: `${path}?per_page=100`,
      });
      const hooks = Option.getOrElse(decodeHooks(listed.body), () => []);
      yield* run(
        path,
        hooks.flatMap((hook): ReadonlyArray<OwnHook> =>
          hook.config.url?.startsWith(input.urlPrefix) === true
            ? [{ id: hook.id, url: hook.config.url }]
            : [],
        ),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (refused(error)) {
            pausedUntil.set(key, (yield* Clock.currentTimeMillis) + REFUSED_PAUSE_MS);
          }
          yield* Effect.logDebug("GitHub repository webhook not synced", {
            repository: input.repository,
            operation,
            reason: error._tag,
            ...(error._tag === "GitHubApiResponseError" ? { status: error.status } : {}),
            paused: refused(error),
          });
        }),
      ),
    );
  });

  const deleteHook = (host: string, path: string, id: number) =>
    Effect.catchTag(
      api.rest({
        host,
        operation: "deleteRepositoryWebhook",
        method: "DELETE",
        path: `${path}/${id}`,
      }),
      "GitHubApiNotFoundError",
      () => Effect.void,
    );

  const ensure: SourceControlRepositoryWebhooks["ensure"] = Effect.fn(
    "GitHubRepositoryWebhooks.ensure",
  )(function* (input) {
    const host = normalizeHost(input.host);
    const hook = {
      active: true,
      events: WEBHOOK_EVENTS,
      config: { url: input.url, content_type: "json", secret: input.secret, insecure_ssl: "0" },
    };
    yield* sync(input, "ensure", (path, ours) =>
      Effect.gen(function* () {
        const [kept, ...extra] = ours.toSorted(
          (left, right) => Number(right.url === input.url) - Number(left.url === input.url),
        );
        if (kept === undefined) {
          yield* api.rest({
            host,
            operation: "createRepositoryWebhook",
            method: "POST",
            path,
            body: { name: "web", ...hook },
          });
        } else if (kept.url !== input.url) {
          yield* api.rest({
            host,
            operation: "updateRepositoryWebhook",
            method: "PATCH",
            path: `${path}/${kept.id}`,
            body: hook,
          });
        }
        yield* Effect.forEach(extra, ({ id }) => deleteHook(host, path, id), { discard: true });
      }),
    );
  });

  const remove: SourceControlRepositoryWebhooks["remove"] = Effect.fn(
    "GitHubRepositoryWebhooks.remove",
  )(function* (input) {
    const host = normalizeHost(input.host);
    yield* sync(input, "remove", (path, ours) =>
      Effect.forEach(ours, ({ id }) => deleteHook(host, path, id), { discard: true }),
    );
  });

  return { ensure, remove } satisfies SourceControlRepositoryWebhooks;
});
