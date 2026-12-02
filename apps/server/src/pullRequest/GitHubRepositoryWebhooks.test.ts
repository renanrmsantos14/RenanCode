import { describe, expect, it } from "@effect/vitest";
import type { SourceControlRepositoryWebhooks } from "@t3tools/source-control-core/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as RelayHookOrigin from "../relay/RelayHookOrigin.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitHubRepositoryWebhooks from "./GitHubRepositoryWebhooks.ts";

const BASE = "https://relay.example/v1/hooks/0123456789abcdef";
const github = BUILT_IN_SOURCE_CONTROL_DRIVER_LIST.find((driver) => driver.kind === "github")!;

const run = (relayHookBaseUrl: string | null) =>
  Effect.gen(function* () {
    const calls: Array<{ readonly operation: string; readonly input: unknown }> = [];
    const repositoryWebhooks: SourceControlRepositoryWebhooks = {
      ensure: (input) => Effect.sync(() => void calls.push({ operation: "ensure", input })),
      remove: (input) => Effect.sync(() => void calls.push({ operation: "remove", input })),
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
    );
    yield* Effect.gen(function* () {
      const webhooks = yield* GitHubRepositoryWebhooks.GitHubRepositoryWebhooks;
      yield* webhooks.ensure("github.com", "acme/widgets");
      yield* webhooks.ensure("ghe.example.com", "acme/widgets");
      yield* webhooks.remove("github.com", "acme/widgets");
    }).pipe(Effect.provide(layer));
    return calls;
  });

describe("GitHubRepositoryWebhooks", () => {
  it.effect("registers nothing without a public relay URL", () =>
    Effect.gen(function* () {
      expect(yield* run(null)).toEqual([]);
    }),
  );

  it.effect("points github.com hooks at this machine's relay URL and skips other hosts", () =>
    Effect.gen(function* () {
      const target = {
        host: "github.com",
        repository: "acme/widgets",
        urlPrefix: `${BASE}/gh-pr/`,
      };
      expect(yield* run(BASE)).toEqual([
        {
          operation: "ensure",
          input: { ...target, url: `${BASE}/gh-pr/${"01".repeat(32)}`, secret: "02".repeat(32) },
        },
        { operation: "remove", input: target },
      ]);
    }),
  );
});
