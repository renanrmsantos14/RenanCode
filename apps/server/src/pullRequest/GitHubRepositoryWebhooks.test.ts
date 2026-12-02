import { describe, expect, it } from "@effect/vitest";
import type { SourceControlRepositoryWebhooks } from "@t3tools/source-control-core/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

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
          get: () => Effect.succeed(Option.none()),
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
      const webhooks = yield* GitHubRepositoryWebhooks.GitHubRepositoryWebhooks;
      yield* webhooks.ensure("github.com", "acme/widgets");
      yield* webhooks.ensure("ghe.example.com", "acme/widgets");
      yield* webhooks.remove("github.com", "acme/widgets");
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
});
