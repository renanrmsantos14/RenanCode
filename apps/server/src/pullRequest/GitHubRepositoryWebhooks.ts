import type { PullRequestDelivery } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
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
    /** Pushed by the hook, or polled and why, for showing the user. */
    readonly deliveryOf: (host: string, repository: string) => Effect.Effect<PullRequestDelivery>;
  }
>()("t3/pullRequest/GitHubRepositoryWebhooks") {}

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const readOrigin = yield* RelayHookOrigin.RelayHookOrigin;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const holders = new Map<string, Set<WebhookHolder>>();
  // The last ensure's outcome per repository a holder still needs.
  const outcomes = new Map<string, PullRequestDelivery>();
  const polling = (reason: Extract<PullRequestDelivery, { mode: "polling" }>["reason"]) =>
    ({ mode: "polling", reason }) as const;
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
    if (ManagedPolicy.deniedBy(managedPolicy, "webhookTasks") !== undefined) {
      outcomes.set(key, polling("policy"));
      return false;
    }
    const { relayHookBaseUrl } = yield* readOrigin;
    if (relayHookBaseUrl === null) {
      outcomes.set(key, polling("connect-off"));
      return false;
    }
    const found = yield* targetOf(host, repository);
    if (found === undefined) {
      // github.com without the GitHub driver or hook secrets is a setup failure, not another forge.
      const github = host.trim().toLowerCase() === "github.com";
      outcomes.set(key, polling(github ? "failed" : "unsupported-host"));
      return false;
    }
    const ensured = yield* found.hooks.ensure({
      ...found.target,
      url: `${relayHookBaseUrl}${found.target.urlSuffix}`,
      secret: found.secret,
    });
    outcomes.set(key, ensured ? { mode: "webhook" } : polling("failed"));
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
    outcomes.delete(key);
    const found = yield* targetOf(host, repository);
    return found === undefined ? true : yield* found.hooks.remove(found.target);
  }, lock.withPermits(1));

  const isHooked: GitHubRepositoryWebhooks["Service"]["isHooked"] = (host, repository) =>
    Effect.sync(() => outcomes.get(keyOf(host, repository))?.mode === "webhook");

  const deliveryOf: GitHubRepositoryWebhooks["Service"]["deliveryOf"] = Effect.fn(
    "GitHubRepositoryWebhooks.deliveryOf",
  )(function* (host, repository) {
    const known = outcomes.get(keyOf(host, repository));
    if (known !== undefined) return known;
    if (ManagedPolicy.deniedBy(managedPolicy, "webhookTasks") !== undefined) {
      return polling("policy");
    }
    if ((yield* readOrigin).relayHookBaseUrl === null) return polling("connect-off");
    if (host.trim().toLowerCase() !== "github.com") return polling("unsupported-host");
    // Hooks are kept only for watched pull requests and open Execuções pages.
    return polling("not-watched");
  });

  return { ensure, remove, isHooked, deliveryOf } satisfies GitHubRepositoryWebhooks["Service"];
});

export const layer = Layer.effect(GitHubRepositoryWebhooks, make);
