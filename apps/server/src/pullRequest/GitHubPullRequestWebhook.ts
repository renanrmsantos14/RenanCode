import type { ActionsRefreshEvent } from "@t3tools/contracts/actions";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ActionsRefreshes from "../actions/ActionsRefreshes.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import {
  constantTimeEquals,
  verifyWebhookSignature,
} from "../scheduledTasks/webhookVerification.ts";
import { hookSigningSecret, hookToken } from "./gitHubWebhookSecrets.ts";

const SIGNATURE = { header: "x-hub-signature-256", prefix: "sha256=", encoding: "hex" } as const;

const Repository = Schema.Struct({
  full_name: Schema.String,
  html_url: Schema.optional(Schema.String),
});
const Numbered = Schema.Struct({ number: Schema.Number });
const Linked = Schema.optional(Schema.Array(Numbered));

const PullRequestEvent = Schema.Struct({ repository: Repository, pull_request: Numbered });
const CheckSuiteEvent = Schema.Struct({
  repository: Repository,
  check_suite: Schema.Struct({ head_sha: Schema.String, pull_requests: Linked }),
});
const CheckRunEvent = Schema.Struct({
  repository: Repository,
  check_run: Schema.Struct({ head_sha: Schema.String, pull_requests: Linked }),
});
const StatusEvent = Schema.Struct({ repository: Repository, sha: Schema.String });
const WorkflowRunEvent = Schema.Struct({
  repository: Repository,
  workflow_run: Schema.Struct({ head_sha: Schema.String, pull_requests: Linked }),
});

const ActionsRunEvent = Schema.Struct({
  repository: Repository,
  workflow_run: Schema.Struct({ id: Schema.Number }),
});
const ActionsJobEvent = Schema.Struct({
  repository: Repository,
  workflow_job: Schema.Struct({ run_id: Schema.Number }),
});

const decodeActionsRun = Schema.decodeUnknownOption(Schema.fromJsonString(ActionsRunEvent));
const decodeActionsJob = Schema.decodeUnknownOption(Schema.fromJsonString(ActionsJobEvent));
const decodePullRequest = Schema.decodeUnknownOption(Schema.fromJsonString(PullRequestEvent));
const decodeCheckSuite = Schema.decodeUnknownOption(Schema.fromJsonString(CheckSuiteEvent));
const decodeCheckRun = Schema.decodeUnknownOption(Schema.fromJsonString(CheckRunEvent));
const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(StatusEvent));
const decodeWorkflowRun = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowRunEvent));

const hostOf = (repository: typeof Repository.Type) => {
  try {
    return new URL(repository.html_url ?? "").hostname.toLowerCase() || "github.com";
  } catch {
    return "github.com";
  }
};

const refreshFor = (
  repository: typeof Repository.Type,
  extra: { readonly numbers?: ReadonlyArray<number>; readonly headSha?: string },
): PullRequestWatchReactor.PullRequestWatchRefresh => ({
  host: hostOf(repository),
  repository: repository.full_name,
  ...extra,
});

const checkRefresh = (
  repository: typeof Repository.Type,
  run: {
    readonly head_sha: string;
    readonly pull_requests?: ReadonlyArray<{ readonly number: number }> | undefined;
  },
) =>
  refreshFor(repository, {
    headSha: run.head_sha,
    ...(run.pull_requests && run.pull_requests.length > 0
      ? { numbers: run.pull_requests.map((pullRequest) => pullRequest.number) }
      : {}),
  });

/** What an `X-GitHub-Event` delivery asks the reactor to reread, or none when it is not about one. */
export const translateGitHubEvent = (
  event: string,
  body: string,
): Option.Option<PullRequestWatchReactor.PullRequestWatchRefresh> => {
  switch (event) {
    case "pull_request":
    case "pull_request_review":
      return Option.map(decodePullRequest(body), ({ repository, pull_request }) =>
        refreshFor(repository, { numbers: [pull_request.number] }),
      );
    case "check_suite":
      return Option.map(decodeCheckSuite(body), ({ repository, check_suite }) =>
        checkRefresh(repository, check_suite),
      );
    case "check_run":
      return Option.map(decodeCheckRun(body), ({ repository, check_run }) =>
        checkRefresh(repository, check_run),
      );
    case "status":
      return Option.map(decodeStatus(body), ({ repository, sha }) =>
        refreshFor(repository, { headSha: sha }),
      );
    case "workflow_run":
      return Option.map(decodeWorkflowRun(body), ({ repository, workflow_run }) =>
        checkRefresh(repository, workflow_run),
      );
    default:
      return Option.none();
  }
};

/** The CI run an `X-GitHub-Event` delivery says changed, for the Actions panel. */
export const translateActionsEvent = (
  event: string,
  body: string,
): Option.Option<ActionsRefreshEvent> => {
  switch (event) {
    case "workflow_run":
      return Option.map(decodeActionsRun(body), ({ repository, workflow_run }) => ({
        host: hostOf(repository),
        repository: repository.full_name,
        runId: workflow_run.id,
      }));
    case "workflow_job":
      return Option.map(decodeActionsJob(body), ({ repository, workflow_job }) => ({
        host: hostOf(repository),
        repository: repository.full_name,
        runId: workflow_job.run_id,
      }));
    default:
      return Option.none();
  }
};

export type GitHubWebhookDelivery =
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "pong" }
  | { readonly _tag: "ignored" }
  /** The reread runs after the answer: GitHub gives up on a delivery after 10 seconds. */
  | { readonly _tag: "accepted" };

export class GitHubPullRequestWebhook extends Context.Service<
  GitHubPullRequestWebhook,
  {
    readonly deliver: (request: {
      readonly token: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array;
    }) => Effect.Effect<GitHubWebhookDelivery, ServerSecretStore.SecretStoreError>;
  }
>()("t3/pullRequest/GitHubPullRequestWebhook") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
  const syncReactor = yield* PullRequestSyncReactor.PullRequestSyncReactor;
  const actionsRefreshes = yield* ActionsRefreshes.ActionsRefreshes;
  const digest = yield* Digest.Digest;
  const mac = yield* Mac.Mac;
  const scope = yield* Effect.scope;
  const token = hookToken(secrets);
  const secret = hookSigningSecret(secrets);

  const withCrypto = <A>(effect: Effect.Effect<A, never, Digest.Digest | Mac.Mac>) =>
    effect.pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Mac.Mac, mac));

  const deliver: GitHubPullRequestWebhook["Service"]["deliver"] = Effect.fn(
    "GitHubPullRequestWebhook.deliver",
  )(function* (request) {
    const [expectedToken, signingSecret] = yield* Effect.all([token, secret], { concurrency: 2 });
    if (!(yield* withCrypto(constantTimeEquals(request.token, expectedToken)))) {
      return { _tag: "not_found" } as const;
    }
    const signed = yield* withCrypto(
      verifyWebhookSignature({
        signature: SIGNATURE,
        secret: signingSecret,
        headers: request.headers,
        body: request.body,
      }),
    );
    if (!signed) return { _tag: "rejected_signature" } as const;
    const event = request.headers["x-github-event"];
    if (event === "ping") return { _tag: "pong" } as const;
    const text = new TextDecoder().decode(request.body);
    const refresh = Option.flatMap(Option.fromUndefinedOr(event), (name) =>
      translateGitHubEvent(name, text),
    );
    const actionsRefresh = Option.flatMap(Option.fromUndefinedOr(event), (name) =>
      translateActionsEvent(name, text),
    );
    if (Option.isNone(refresh) && Option.isNone(actionsRefresh)) {
      return { _tag: "ignored" } as const;
    }
    if (Option.isSome(refresh)) {
      yield* reactor.refresh(refresh.value).pipe(Effect.forkIn(scope));
      yield* syncReactor.refreshFromHost(refresh.value);
    }
    if (Option.isSome(actionsRefresh)) {
      yield* actionsRefreshes.publish(actionsRefresh.value);
    }
    return { _tag: "accepted" } as const;
  });

  return { deliver } satisfies GitHubPullRequestWebhook["Service"];
});

export const layer = Layer.effect(GitHubPullRequestWebhook, make);
