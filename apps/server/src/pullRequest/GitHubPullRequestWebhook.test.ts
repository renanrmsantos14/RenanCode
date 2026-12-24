import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import type { ActionsRefreshEvent } from "@t3tools/contracts/actions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as ActionsRefreshes from "../actions/ActionsRefreshes.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RelayDeliveryProof from "../scheduledTasks/RelayDeliveryProof.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as WebhookRoute from "../scheduledTasks/webhookRoute.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as GitHubPullRequestWebhook from "./GitHubPullRequestWebhook.ts";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}

const repository = {
  full_name: "Acme/Widgets",
  html_url: "https://github.com/Acme/Widgets",
};

describe("translateGitHubEvent", () => {
  const translate = (event: string, body: unknown) =>
    Option.getOrUndefined(
      GitHubPullRequestWebhook.translateGitHubEvent(event, JSON.stringify(body)),
    );

  it("names the pull request for pull request and review events", () => {
    const expected = { host: "github.com", repository: "Acme/Widgets", numbers: [7] };
    expect(translate("pull_request", { repository, pull_request: { number: 7 } })).toEqual(
      expected,
    );
    expect(translate("pull_request_review", { repository, pull_request: { number: 7 } })).toEqual(
      expected,
    );
  });

  it("names the head commit, and the pull requests the event lists, for check events", () => {
    expect(
      translate("check_suite", { repository, check_suite: { head_sha: "abc", pull_requests: [] } }),
    ).toEqual({ host: "github.com", repository: "Acme/Widgets", headSha: "abc" });
    expect(
      translate("check_run", {
        repository,
        check_run: { head_sha: "abc", pull_requests: [{ number: 3 }] },
      }),
    ).toEqual({ host: "github.com", repository: "Acme/Widgets", headSha: "abc", numbers: [3] });
    expect(translate("status", { repository, sha: "def" })).toEqual({
      host: "github.com",
      repository: "Acme/Widgets",
      headSha: "def",
    });
    expect(translate("workflow_run", { repository, workflow_run: { head_sha: "123" } })).toEqual({
      host: "github.com",
      repository: "Acme/Widgets",
      headSha: "123",
    });
  });

  it("takes the host from the repository URL and ignores other or malformed events", () => {
    expect(
      translate("pull_request", {
        repository: { full_name: "a/b", html_url: "https://ghe.example.com/a/b" },
        pull_request: { number: 1 },
      })?.host,
    ).toBe("ghe.example.com");
    expect(translate("push", { repository })).toBeUndefined();
    expect(translate("pull_request", { repository })).toBeUndefined();
    expect(
      Option.isNone(GitHubPullRequestWebhook.translateGitHubEvent("pull_request", "not json")),
    ).toBe(true);
  });
});

describe("translateActionsEvent", () => {
  const translate = (event: string, body: unknown) =>
    Option.getOrUndefined(
      GitHubPullRequestWebhook.translateActionsEvent(event, JSON.stringify(body)),
    );

  it("names the run for workflow_run and workflow_job events", () => {
    const expected = { host: "github.com", repository: "Acme/Widgets", runId: 42 };
    expect(translate("workflow_run", { repository, workflow_run: { id: 42 } })).toEqual(expected);
    expect(translate("workflow_job", { repository, workflow_job: { run_id: 42 } })).toEqual(
      expected,
    );
  });

  it("ignores other and malformed events", () => {
    expect(translate("check_run", { repository })).toBeUndefined();
    expect(translate("workflow_job", { repository, workflow_job: {} })).toBeUndefined();
    expect(
      Option.isNone(GitHubPullRequestWebhook.translateActionsEvent("workflow_run", "not json")),
    ).toBe(true);
  });

  it("leaves workflow_job out of the pull request refresh", () => {
    expect(
      Option.isNone(
        GitHubPullRequestWebhook.translateGitHubEvent(
          "workflow_job",
          JSON.stringify({ repository, workflow_job: { run_id: 42 } }),
        ),
      ),
    ).toBe(true);
  });
});

const environmentId = EnvironmentId.make("env-1");

const TOKEN = "01".repeat(32);
const SECRET = "02".repeat(32);

type Refreshes = Queue.Queue<PullRequestWatchReactor.PullRequestWatchRefresh>;

const makeHandler = (refreshes: Refreshes, actionsRefreshes?: Queue.Queue<ActionsRefreshEvent>) => {
  const secrets = Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: () => Effect.succeedNone,
    getOrCreateRandom: (name, bytes) =>
      Effect.succeed(new Uint8Array(bytes).fill(name.endsWith("token") ? 1 : 2)),
  });
  const reactor = Layer.mock(PullRequestWatchReactor.PullRequestWatchReactor)({
    refresh: (input) => Queue.offer(refreshes, input).pipe(Effect.as(1)),
  });
  const actions = Layer.mock(ActionsRefreshes.ActionsRefreshes)({
    publish: (event) =>
      actionsRefreshes === undefined
        ? Effect.void
        : Queue.offer(actionsRefreshes, event).pipe(Effect.asVoid),
  });
  return HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(RelayDeliveryProof.layer.pipe(Layer.provide(FetchHttpClient.layer))),
      Layer.provide(GitHubPullRequestWebhook.layer),
      Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
      Layer.provide([Layer.mock(Workflows.Workflows)({}), ManagedPolicy.layerTest()]),
      Layer.provide([
        secrets,
        reactor,
        actions,
        Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({
          refreshFromHost: () => Effect.void,
        }),
      ]),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layer]),
    ),
    { disableLogger: true },
  );
};

const sign = (secret: string, body: string) =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac;
    const key = yield* Mac.key(Mac.hmacSha256, new TextEncoder().encode(secret));
    return `sha256=${Hex.encode(yield* mac.sign(key, new TextEncoder().encode(body)))}`;
  }).pipe(Effect.provide(PlatformNodeCrypto.layer));

const deliver = (
  handler: ReturnType<typeof makeHandler>["handler"],
  input: {
    readonly event: string;
    readonly payload: unknown;
    readonly token?: string;
    readonly signature?: string | null;
  },
) =>
  Effect.gen(function* () {
    const body = JSON.stringify(input.payload);
    const signature = input.signature === undefined ? yield* sign(SECRET, body) : input.signature;
    return yield* Effect.promise(() =>
      handler(
        new Request(`http://env.local/api/hooks/gh-pr/${input.token ?? TOKEN}`, {
          method: "POST",
          body,
          headers: {
            "x-github-event": input.event,
            ...(signature === null ? {} : { "x-hub-signature-256": signature }),
          },
        }),
      ),
    );
  });

describe("gh-pr webhook route", () => {
  it.live("rereads the pull request a signed pull_request event names (A1)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const { handler, dispose } = makeHandler(refreshes);
      const response = yield* deliver(handler, {
        event: "pull_request",
        payload: { repository, pull_request: { number: 7 } },
      });
      const refreshed = yield* Queue.take(refreshes);
      yield* Effect.promise(dispose);
      expect(response.status).toBe(202);
      expect(yield* Effect.promise(() => response.json())).toEqual({ status: "accepted" });
      expect(refreshed).toEqual({ host: "github.com", repository: "Acme/Widgets", numbers: [7] });
    }),
  );

  it.live("rereads by head commit for a check_suite event (A2)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const { handler, dispose } = makeHandler(refreshes);
      const response = yield* deliver(handler, {
        event: "check_suite",
        payload: { repository, check_suite: { head_sha: "abc", pull_requests: [] } },
      });
      const refreshed = yield* Queue.take(refreshes);
      yield* Effect.promise(dispose);
      expect(response.status).toBe(202);
      expect(refreshed).toEqual({ host: "github.com", repository: "Acme/Widgets", headSha: "abc" });
    }),
  );

  it.live("refuses a missing, wrong or malformed signature and a wrong token (A3)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const { handler, dispose } = makeHandler(refreshes);
      const payload = { repository, pull_request: { number: 7 } };
      const status = (input: Omit<Parameters<typeof deliver>[1], "event" | "payload">) =>
        deliver(handler, { event: "pull_request", payload, ...input }).pipe(
          Effect.map((response) => response.status),
        );
      const forged = yield* sign("03".repeat(32), JSON.stringify(payload));
      expect(yield* status({ signature: null })).toBe(401);
      expect(yield* status({ signature: forged })).toBe(401);
      expect(yield* status({ signature: "sha256=zz" })).toBe(401);
      expect(yield* status({ token: "wrong" })).toBe(404);
      yield* Effect.promise(dispose);
      expect(yield* Queue.size(refreshes)).toBe(0);
    }),
  );

  it.live("answers ping, ignores other events, and accepts any repository's events (A4)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const { handler, dispose } = makeHandler(refreshes);
      const ping = yield* deliver(handler, { event: "ping", payload: { zen: "ok" } });
      const push = yield* deliver(handler, { event: "push", payload: { repository } });
      const other = yield* deliver(handler, {
        event: "pull_request",
        payload: {
          repository: { full_name: "Acme/Other", html_url: "https://github.com/Acme/Other" },
          pull_request: { number: 1 },
        },
      });
      const refreshed = yield* Queue.take(refreshes);
      yield* Effect.promise(dispose);
      expect([ping.status, push.status, other.status]).toEqual([200, 202, 202]);
      expect(yield* Effect.promise(() => push.json())).toEqual({ status: "ignored" });
      expect(yield* Effect.promise(() => other.json())).toEqual({ status: "accepted" });
      expect(refreshed.repository).toBe("Acme/Other");
      expect(yield* Queue.size(refreshes)).toBe(0);
    }),
  );

  it.live("tells the pull request watch and the Actions panel about a workflow_run (A5)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const actionsRefreshes = yield* Queue.unbounded<ActionsRefreshEvent>();
      const { handler, dispose } = makeHandler(refreshes, actionsRefreshes);
      const response = yield* deliver(handler, {
        event: "workflow_run",
        payload: { repository, workflow_run: { id: 42, head_sha: "123" } },
      });
      const refreshed = yield* Queue.take(refreshes);
      const announced = yield* Queue.take(actionsRefreshes);
      yield* Effect.promise(dispose);
      expect(response.status).toBe(202);
      expect(refreshed).toEqual({ host: "github.com", repository: "Acme/Widgets", headSha: "123" });
      expect(announced).toEqual({ host: "github.com", repository: "Acme/Widgets", runId: 42 });
    }),
  );

  it.live("tells only the Actions panel about a workflow_job (A6)", () =>
    Effect.gen(function* () {
      const refreshes = yield* Queue.unbounded<PullRequestWatchReactor.PullRequestWatchRefresh>();
      const actionsRefreshes = yield* Queue.unbounded<ActionsRefreshEvent>();
      const { handler, dispose } = makeHandler(refreshes, actionsRefreshes);
      const response = yield* deliver(handler, {
        event: "workflow_job",
        payload: { repository, workflow_job: { run_id: 42 } },
      });
      const announced = yield* Queue.take(actionsRefreshes);
      yield* Effect.promise(dispose);
      expect(response.status).toBe(202);
      expect(announced).toEqual({ host: "github.com", repository: "Acme/Widgets", runId: 42 });
      expect(yield* Queue.size(refreshes)).toBe(0);
    }),
  );
});
