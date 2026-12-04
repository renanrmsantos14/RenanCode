import { describe, expect, it } from "@effect/vitest";
import type { SourceControlRepositoryWebhooks } from "@t3tools/source-control-core/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RelayHookOrigin from "../relay/RelayHookOrigin.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitHubRepositoryWebhooks from "./GitHubRepositoryWebhooks.ts";

const BASE = "https://relay.example/v1/hooks/0123456789abcdef";
const github = BUILT_IN_SOURCE_CONTROL_DRIVER_LIST.find((driver) => driver.kind === "github")!;

const run = (
  relayHookBaseUrl: string | null,
  policy?: Parameters<typeof ManagedPolicy.layerTest>[0],
  steps: (
    webhooks: GitHubRepositoryWebhooks.GitHubRepositoryWebhooks["Service"],
  ) => Effect.Effect<unknown> = (webhooks) =>
    Effect.gen(function* () {
      yield* webhooks.ensure("github.com", "acme/widgets", "pull-request-watch");
      yield* webhooks.ensure("ghe.example.com", "acme/widgets", "pull-request-watch");
      yield* webhooks.remove("github.com", "acme/widgets", "pull-request-watch");
    }),
) =>
  Effect.gen(function* () {
    const calls: Array<{ readonly operation: string; readonly input: unknown }> = [];
    const repositoryWebhooks: SourceControlRepositoryWebhooks = {
      ensure: (input) => Effect.sync(() => calls.push({ operation: "ensure", input }) > 0),
      remove: (input) => Effect.sync(() => calls.push({ operation: "remove", input }) > 0),
    };
    const layer = GitHubRepositoryWebhooks.layer.pipe(
      Layer.provide(
        Layer.succeed(BuiltInDrivers.SourceControlDrivers, [
          {
            driver: { kind: github.kind, definition: github.definition },
            instance: { ...fakeSourceControlDriverInstance(github.kind), repositoryWebhooks },
          },
        ]),
      ),
      Layer.provide(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: () => Effect.succeedNone,
          getOrCreateRandom: (name, bytes) =>
            Effect.succeed(new Uint8Array(bytes).fill(name.endsWith("token") ? 1 : 2)),
        }),
      ),
      Layer.provide(
        Layer.succeed(RelayHookOrigin.RelayHookOrigin, Effect.succeed({ relayHookBaseUrl })),
      ),
      Layer.provide(ManagedPolicy.layerTest(policy)),
    );
    yield* Effect.gen(function* () {
      yield* steps(yield* GitHubRepositoryWebhooks.GitHubRepositoryWebhooks);
    }).pipe(Effect.provide(layer));
    return calls;
  });

const target = {
  host: "github.com",
  repository: "acme/widgets",
  urlSuffix: `/gh-pr/${"01".repeat(32)}`,
};

describe("GitHubRepositoryWebhooks", () => {
  it.effect("registers nothing without a public relay URL, but still removes", () =>
    Effect.gen(function* () {
      expect(yield* run(null)).toEqual([{ operation: "remove", input: target }]);
    }),
  );

  it.effect("points github.com hooks at this machine's relay URL and skips other hosts", () =>
    Effect.gen(function* () {
      expect(yield* run(BASE)).toEqual([
        {
          operation: "ensure",
          input: { ...target, url: `${BASE}${target.urlSuffix}`, secret: "02".repeat(32) },
        },
        { operation: "remove", input: target },
      ]);
    }),
  );

  it.effect("registers nothing when managed policy blocks webhooks", () =>
    Effect.gen(function* () {
      expect(
        yield* run(BASE, {
          schemaVersion: 1,
          organization: "Example Corp",
          limits: { webhookTasks: false },
        }),
      ).toEqual([{ operation: "remove", input: target }]);
    }),
  );

  it.effect("keeps the hook until the last holder releases it", () =>
    Effect.gen(function* () {
      const ensured = {
        operation: "ensure",
        input: { ...target, url: `${BASE}${target.urlSuffix}`, secret: "02".repeat(32) },
      };
      expect(
        yield* run(BASE, undefined, (webhooks) =>
          Effect.gen(function* () {
            yield* webhooks.ensure("github.com", "acme/widgets", "actions");
            yield* webhooks.ensure("github.com", "Acme/Widgets", "pull-request-watch");
            expect(yield* webhooks.remove("github.com", "acme/widgets", "pull-request-watch")).toBe(
              true,
            );
            yield* webhooks.remove("github.com", "acme/widgets", "actions");
          }),
        ),
      ).toEqual([
        ensured,
        { ...ensured, input: { ...ensured.input, repository: "Acme/Widgets" } },
        { operation: "remove", input: target },
      ]);
    }),
  );
});
