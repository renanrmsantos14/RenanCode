import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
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
    /** True once the hook points here; false when skipped or failed, so the caller retries. */
    readonly ensure: (host: string, repository: string) => Effect.Effect<boolean>;
    /** Removes only this machine's hook, even after its public URL changed; true once gone. */
    readonly remove: (host: string, repository: string) => Effect.Effect<boolean>;
  }
>()("t3/pullRequest/GitHubRepositoryWebhooks") {}

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const readOrigin = yield* RelayHookOrigin.RelayHookOrigin;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const hooks = drivers.find(({ driver }) => driver.kind === "github")?.instance.repositoryWebhooks;

  const targetOf = Effect.fnUntraced(function* (host: string, repository: string) {
    if (hooks === undefined || host.trim().toLowerCase() !== "github.com") return undefined;
    const credentials = yield* Effect.all([hookToken(secrets), hookSigningSecret(secrets)], {
      concurrency: 2,
    }).pipe(Effect.option);
    if (Option.isNone(credentials)) {
      yield* Effect.logDebug("GitHub repository webhook secrets unavailable");
      return undefined;
    }
    const [token, secret] = credentials.value;
    return {
      hooks,
      secret,
      target: { host: "github.com", repository, urlSuffix: `/${HOOK_ID}/${token}` },
    };
  });

  const ensure: GitHubRepositoryWebhooks["Service"]["ensure"] = Effect.fn(
    "GitHubRepositoryWebhooks.ensure",
  )(function* (host, repository) {
    if (ManagedPolicy.deniedBy(managedPolicy, "webhookTasks") !== undefined) return false;
    const { relayHookBaseUrl } = yield* readOrigin;
    if (relayHookBaseUrl === null) return false;
    const found = yield* targetOf(host, repository);
    if (found === undefined) return false;
    return yield* found.hooks.ensure({
      ...found.target,
      url: `${relayHookBaseUrl}${found.target.urlSuffix}`,
      secret: found.secret,
    });
  });

  const remove: GitHubRepositoryWebhooks["Service"]["remove"] = Effect.fn(
    "GitHubRepositoryWebhooks.remove",
  )(function* (host, repository) {
    const found = yield* targetOf(host, repository);
    return found === undefined ? true : yield* found.hooks.remove(found.target);
  });

  return { ensure, remove } satisfies GitHubRepositoryWebhooks["Service"];
});

export const layer = Layer.effect(GitHubRepositoryWebhooks, make);
