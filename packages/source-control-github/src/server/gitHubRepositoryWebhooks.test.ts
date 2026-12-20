import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as GitHubRepositoryWebhooks from "./gitHubRepositoryWebhooks.ts";
import { GitHubApiResponseError } from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const SUFFIX = "/gh-pr/one";
const URL_A = `https://relay.example/v1/hooks/0123456789abcdef${SUFFIX}`;
const URL_B = `https://relay-2.example/v1/hooks/aaaabbbbccccdddd${SUFFIX}`;
const OTHER = "https://relay.example/v1/hooks/fedcba9876543210/gh-pr/other";
const target = { host: "github.com", repository: "Acme/Widgets", urlSuffix: SUFFIX };

interface Hook {
  readonly id: number;
  readonly config: { readonly url: string };
}

function fakeRest(input: { readonly hooks?: ReadonlyArray<Hook>; readonly refuse?: boolean }) {
  const hooks = [...(input.hooks ?? [])];
  const calls: Array<{ readonly method: string; readonly path: string; readonly body?: unknown }> =
    [];
  let nextId = 100;
  const answer = (status: number, body: unknown = "") =>
    Effect.succeed({
      status,
      headers: {},
      body: typeof body === "string" ? body : JSON.stringify(body),
      truncated: false,
      invalidUtf8: false,
    });
  const rest = GitHubRest.GitHubRest.of({
    rest: (request) =>
      Effect.suspend(() => {
        const method = request.method ?? "GET";
        calls.push({ method, path: request.path, body: request.body });
        if (input.refuse === true) {
          return Effect.fail(
            new GitHubApiResponseError({
              host: request.host,
              operation: request.operation,
              status: 403,
            }),
          );
        }
        const id = Number(request.path.split("/").at(-1));
        const config = (request.body as { readonly config?: { readonly url: string } } | undefined)
          ?.config;
        switch (method) {
          case "POST":
            hooks.push({ id: nextId++, config: config! });
            return answer(201, hooks.at(-1));
          case "PATCH": {
            const index = hooks.findIndex((hook) => hook.id === id);
            hooks[index] = { id, config: config! };
            return answer(200, hooks[index]);
          }
          case "DELETE":
            hooks.splice(
              hooks.findIndex((hook) => hook.id === id),
              1,
            );
            return answer(204);
          default:
            return answer(200, hooks);
        }
      }),
    credential: () =>
      Effect.succeed({
        token: Redacted.make("app-token"),
        fingerprint: "app",
        source: "app" as const,
      }),
    appCredential: () => Effect.succeedNone,
    withRepositoryAccount: (_input, effect) => effect,
  });
  return { rest, hooks, calls };
}

const webhooksOf = (rest: GitHubRest.GitHubRest["Service"]) =>
  GitHubRepositoryWebhooks.make.pipe(Effect.provideService(GitHubRest.GitHubRest, rest));

const writes = (calls: ReadonlyArray<{ readonly method: string }>) =>
  calls.filter((call) => call.method !== "GET").map((call) => call.method);

it.effect("creates one hook, keeps it, and follows a Connect URL that changed (A5)", () =>
  Effect.gen(function* () {
    const fake = fakeRest({});
    const webhooks = yield* webhooksOf(fake.rest);
    assert.isTrue(yield* webhooks.ensure({ ...target, url: URL_A, secret: "s1" }));
    assert.deepStrictEqual(fake.calls[1], {
      method: "POST",
      path: "repos/Acme/Widgets/hooks",
      body: {
        name: "web",
        active: true,
        events: GitHubRepositoryWebhooks.WEBHOOK_EVENTS,
        config: { url: URL_A, content_type: "json", secret: "s1", insecure_ssl: "0" },
      },
    });

    // GitHub never shows the secret, so a recheck sets it again on the same hook.
    assert.isTrue(yield* webhooks.ensure({ ...target, url: URL_A, secret: "s2" }));
    assert.deepStrictEqual(writes(fake.calls), ["POST", "PATCH"]);
    assert.strictEqual(fake.hooks.length, 1);

    assert.isTrue(yield* webhooks.ensure({ ...target, url: URL_B, secret: "s2" }));
    assert.deepStrictEqual(writes(fake.calls), ["POST", "PATCH", "PATCH"]);
    assert.strictEqual(fake.calls.at(-1)?.path, "repos/Acme/Widgets/hooks/100");
    assert.deepStrictEqual(
      fake.hooks.map((hook) => [hook.id, hook.config.url]),
      [[100, URL_B]],
    );
  }),
);

it.effect("keeps one hook when an older Connect URL left another", () =>
  Effect.gen(function* () {
    const fake = fakeRest({
      hooks: [
        { id: 1, config: { url: URL_A } },
        { id: 2, config: { url: URL_B } },
        { id: 3, config: { url: OTHER } },
      ],
    });
    const webhooks = yield* webhooksOf(fake.rest);
    assert.isTrue(yield* webhooks.ensure({ ...target, url: URL_B, secret: "s1" }));
    assert.deepStrictEqual(
      fake.hooks.map((hook) => [hook.id, hook.config.url]),
      [
        [1, URL_B],
        [3, OTHER],
      ],
    );
  }),
);

it.effect("removes only this machine's hooks, whatever Connect URL they carry (A6)", () =>
  Effect.gen(function* () {
    const fake = fakeRest({
      hooks: [
        { id: 1, config: { url: OTHER } },
        { id: 2, config: { url: URL_A } },
        { id: 3, config: { url: URL_B } },
      ],
    });
    const webhooks = yield* webhooksOf(fake.rest);
    assert.isTrue(yield* webhooks.remove(target));
    assert.deepStrictEqual(writes(fake.calls), ["DELETE", "DELETE"]);
    assert.deepStrictEqual(fake.hooks, [{ id: 1, config: { url: OTHER } }]);
  }),
);

it.effect("leaves a repository that refused its hooks alone for an hour (A7)", () =>
  Effect.gen(function* () {
    const fake = fakeRest({ refuse: true });
    const webhooks = yield* webhooksOf(fake.rest);
    assert.isFalse(yield* webhooks.ensure({ ...target, url: URL_A, secret: "s1" }));
    assert.strictEqual(fake.calls.length, 1);

    assert.isFalse(yield* webhooks.ensure({ ...target, url: URL_A, secret: "s1" }));
    yield* TestClock.adjust("59 minutes");
    assert.isFalse(yield* webhooks.remove(target));
    assert.strictEqual(fake.calls.length, 1);

    yield* TestClock.adjust("1 minute");
    yield* webhooks.ensure({ ...target, url: URL_A, secret: "s1" });
    assert.strictEqual(fake.calls.length, 2);
  }),
);
