import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import {
  constantTimeEquals,
  verifyWebhookSignature,
} from "../scheduledTasks/webhookVerification.ts";

/** Fixed id in `/api/hooks/:hookId/:token`; the token is per machine. */
export const HOOK_ID = "gh-pr";

const TOKEN_SECRET = "github-pull-request-webhook-token";
const SIGNING_SECRET = "github-pull-request-webhook-secret";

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
  run: { readonly head_sha: string; readonly pull_requests?: ReadonlyArray<{ number: number }> },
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

export type GitHubWebhookDelivery =
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "pong" }
  | { readonly _tag: "ignored" }
  | { readonly _tag: "refreshed"; readonly count: number };

export class GitHubPullRequestWebhook extends Context.Service<
  GitHubPullRequestWebhook,
  {
    /** The URL token of this machine's hook, created on first use. */
    readonly token: Effect.Effect<string, ServerSecretStore.SecretStoreError>;
    /** The HMAC secret GitHub signs this machine's deliveries with. */
    readonly secret: Effect.Effect<string, ServerSecretStore.SecretStoreError>;
    readonly deliver: (request: {
      readonly token: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: Uint8Array;
    }) => Effect.Effect<GitHubWebhookDelivery, ServerSecretStore.SecretStoreError>;
  }
>()("t3/pullRequest/GitHubPullRequestWebhook") {}

export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
  const digest = yield* Digest.Digest;
  const mac = yield* Mac.Mac;

  const randomHex = (name: string) =>
    secrets.getOrCreateRandom(name, 32).pipe(Effect.map((bytes) => Hex.encode(bytes)));
  const token = randomHex(TOKEN_SECRET);
  const secret = randomHex(SIGNING_SECRET);

  const withCrypto = <A>(effect: Effect.Effect<A, never, Digest.Digest | Mac.Mac>) =>
    effect.pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(Mac.Mac, mac),
    );

  const deliver: GitHubPullRequestWebhook["Service"]["deliver"] = Effect.fn(
    "GitHubPullRequestWebhook.deliver",
  )(function* (request) {
    const [expectedToken, signingSecret] = yield* Effect.all([token, secret]);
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
    const refresh = Option.flatMap(Option.fromUndefinedOr(event), (name) =>
      translateGitHubEvent(name, new TextDecoder().decode(request.body)),
    );
    if (Option.isNone(refresh)) return { _tag: "ignored" } as const;
    const count = yield* reactor.refresh(refresh.value);
    return count === 0 ? ({ _tag: "ignored" } as const) : ({ _tag: "refreshed", count } as const);
  });

  return { token, secret, deliver } satisfies GitHubPullRequestWebhook["Service"];
});

export const layer = Layer.effect(GitHubPullRequestWebhook, make);
