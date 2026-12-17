import { SourceControlProviderKind } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RelayHookOrigin from "../relay/RelayHookOrigin.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { HOOK_ID, hookSigningSecret, hookToken } from "./gitHubWebhookSecrets.ts";

const GITHUB_KIND = SourceControlProviderKind.make("github");

/**
 * How often polling still reads a hooked repository: a delivery lost while the relay or this
 * machine was down is caught here, and everything else arrives with the delivery.
 */
export const HOOKED_FALLBACK_MS = 10 * 60 * 1000;

/** Who keeps a repository's hook: watched pull requests, or the Execuções page's projects. */
export type WebhookHolder = "pull-request-watch" | "actions";

/**
 * Keeps a github.com repository's webhook pointed at this machine's relay URL while any holder
 * needs it. Without T3 Connect there is no public URL, and nothing is registered.
 */
export class GitHubRepositoryWebhooks extends Context.Service<
  GitHubRepositoryWebhooks,
  {
    /** True once the hook points here; false when skipped or failed, so the caller retries. */
    readonly ensure: (
      host: string,
      repository: string,
      holder: WebhookHolder,
    ) => Effect.Effect<boolean>;
    /**
     * Releases the holder's claim. The hook goes only when no other holder still needs it, and
     * only this machine's hook, even after its public URL changed; true once released.
     */
    readonly remove: (
      host: string,
      repository: string,
      holder: WebhookHolder,
    ) => Effect.Effect<boolean>;
    /** Whether the repository's last ensure pointed its hook here, so its changes arrive pushed. */
    readonly isHooked: (host: string, repository: string) => Effect.Effect<boolean>;
  }
>()("t3/pullRequest/GitHubRepositoryWebhooks") {}

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const readOrigin = yield* RelayHookOrigin.RelayHookOrigin;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const holders = new Map<string, Set<WebhookHolder>>();
  const hooked = new Set<string>();
  // One call at a time, so a release never deletes a hook another holder is claiming meanwhile.
  const lock = yield* Semaphore.make(1);
  const keyOf = (host: string, repository: string) =>
    `${host.trim().toLowerCase()}\0${repository.toLowerCase()}`;

  const targetOf = Effect.fnUntraced(function* (host: string, repository: string) {
    if (host.trim().toLowerCase() !== "github.com") return undefined;
    const hooks = (yield* drivers.get(GITHUB_KIND))?.repositoryWebhooks;
    if (hooks === undefined) return undefined;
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
  )(function* (host, repository, holder) {
    const key = keyOf(host, repository);
    holders.set(key, (holders.get(key) ?? new Set()).add(holder));
    hooked.delete(key);
    if (ManagedPolicy.deniedBy(managedPolicy, "webhookTasks") !== undefined) return false;
    const { relayHookBaseUrl } = yield* readOrigin;
    if (relayHookBaseUrl === null) return false;
    const found = yield* targetOf(host, repository);
    if (found === undefined) return false;
    const ensured = yield* found.hooks.ensure({
      ...found.target,
      url: `${relayHookBaseUrl}${found.target.urlSuffix}`,
      secret: found.secret,
    });
    if (ensured) hooked.add(key);
    return ensured;
  }, lock.withPermits(1));

  const remove: GitHubRepositoryWebhooks["Service"]["remove"] = Effect.fn(
    "GitHubRepositoryWebhooks.remove",
  )(function* (host, repository, holder) {
    const key = keyOf(host, repository);
    const held = holders.get(key);
    held?.delete(holder);
    if (held !== undefined && held.size > 0) return true;
    holders.delete(key);
    hooked.delete(key);
    const found = yield* targetOf(host, repository);
    return found === undefined ? true : yield* found.hooks.remove(found.target);
  }, lock.withPermits(1));

  const isHooked: GitHubRepositoryWebhooks["Service"]["isHooked"] = (host, repository) =>
    Effect.sync(() => hooked.has(keyOf(host, repository)));

  return { ensure, remove, isHooked } satisfies GitHubRepositoryWebhooks["Service"];
});

export const layer = Layer.effect(GitHubRepositoryWebhooks, make);
