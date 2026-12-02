import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as RelayHookOrigin from "../relay/RelayHookOrigin.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { HOOK_ID, hookSigningSecret, hookToken } from "./gitHubWebhookSecrets.ts";

/**
 * Keeps a github.com repository's webhook pointed at this machine's relay URL while its pull
 * requests are watched. Without T3 Connect there is no public URL, and nothing is registered.
 */
export class GitHubRepositoryWebhooks extends Context.Service<
  GitHubRepositoryWebhooks,
  {
    readonly ensure: (host: string, repository: string) => Effect.Effect<void>;
    /** Removes only this machine's hook; other machines' stay. */
    readonly remove: (host: string, repository: string) => Effect.Effect<void>;
  }
>()("t3/pullRequest/GitHubRepositoryWebhooks") {}

export const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const readOrigin = yield* RelayHookOrigin.RelayHookOrigin;
  const hooks = drivers.find(({ driver }) => driver.kind === "github")?.instance.repositoryWebhooks;

  const targetOf = Effect.fnUntraced(function* (host: string, repository: string) {
    if (hooks === undefined || host.trim().toLowerCase() !== "github.com") return undefined;
    const { relayHookBaseUrl } = yield* readOrigin;
    if (relayHookBaseUrl === null) return undefined;
    return {
      hooks,
      target: { host: "github.com", repository, urlPrefix: `${relayHookBaseUrl}/${HOOK_ID}/` },
    };
  });

  const ensure: GitHubRepositoryWebhooks["Service"]["ensure"] = Effect.fn(
    "GitHubRepositoryWebhooks.ensure",
  )(function* (host, repository) {
    const found = yield* targetOf(host, repository);
    if (found === undefined) return;
    const credentials = yield* Effect.all([hookToken(secrets), hookSigningSecret(secrets)]).pipe(
      Effect.option,
    );
    if (credentials._tag === "None") {
      return yield* Effect.logDebug("GitHub repository webhook secrets unavailable");
    }
    const [token, secret] = credentials.value;
    const url = `${found.target.urlPrefix}${token}`;
    yield* found.hooks.ensure({ ...found.target, url, secret });
  });

  const remove: GitHubRepositoryWebhooks["Service"]["remove"] = Effect.fn(
    "GitHubRepositoryWebhooks.remove",
  )(function* (host, repository) {
    const found = yield* targetOf(host, repository);
    if (found !== undefined) yield* found.hooks.remove(found.target);
  });

  return { ensure, remove } satisfies GitHubRepositoryWebhooks["Service"];
});

export const layer = Layer.effect(GitHubRepositoryWebhooks, make);
