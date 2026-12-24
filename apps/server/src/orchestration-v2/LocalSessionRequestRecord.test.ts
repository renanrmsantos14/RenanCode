import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2InternalCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { localSessionWaitingText } from "../claudeCloud/localSessionRequest.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
} as unknown as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "local-session-request-record" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const threadId = ThreadId.make("thread:local-session-request-record");
const laptop = { environmentId: EnvironmentId.make("env-laptop"), label: "Laptop" };
const desktop = { environmentId: EnvironmentId.make("env-desktop"), label: "Desktop" };

type RecordFields = Omit<
  Extract<OrchestrationV2InternalCommand, { readonly type: "local_session_request.record" }>,
  "type" | "commandId" | "threadId" | "turnItemId" | "requestId" | "task" | "reason"
>;

const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:local-session-request-record"),
    threadId,
    projectId: ProjectId.make("project:local-session-request-record"),
    title: "Cloud session",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  let step = 0;
  const record = (requestId: string, fields: RecordFields) =>
    orchestrator.dispatch({
      type: "local_session_request.record",
      commandId: CommandId.make(`record:${requestId}:${(step += 1)}`),
      threadId,
      turnItemId: TurnItemId.make(`local-session-request:${requestId}`),
      requestId,
      task: "Run the desktop suite.",
      reason: "It needs the Electron app.",
      ...fields,
    });
  const card = (requestId: string) =>
    projections
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["local_session_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.map((records) =>
          records.turnItems.find((item) => item.id === `local-session-request:${requestId}`),
        ),
      );
  const userMessage = (key: string, text: string) =>
    Effect.gen(function* () {
      const at = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make(`event:message:${key}`),
        type: "message.updated",
        threadId,
        occurredAt: at,
        payload: {
          id: MessageId.make(`message:${key}`),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          text,
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "server",
          createdAt: at,
          updatedAt: at,
        },
      });
    });
  const pendingInput = orchestrator
    .getThreadShell(threadId)
    .pipe(Effect.map((shell) => shell?.pendingRuntimeRequest ?? null));
  return { record, card, userMessage, pendingInput };
});

it.effect("an answered local session card only follows the machine that won it", () =>
  Effect.gen(function* () {
    const { record, card } = yield* setup;

    yield* record("won", { localSessionStatus: "pending" });
    assert.strictEqual((yield* card("won"))?.status, "waiting");
    yield* record("won", {
      localSessionStatus: "approved",
      localSessionProgress: "running",
      localEnvironment: laptop,
    });
    // A re-read request, a later answer and a losing claim change nothing.
    yield* record("won", { localSessionStatus: "pending" });
    yield* record("won", { localSessionStatus: "superseded" });
    yield* record("won", {
      localSessionStatus: "approved",
      localSessionProgress: "needs_input",
      localSessionQuestion: "Which port?",
      localEnvironment: desktop,
    });
    assert.deepInclude(yield* card("won"), {
      status: "waiting",
      localSessionStatus: "approved",
      localEnvironment: laptop,
      localSessionProgress: "needs_input",
      localSessionQuestion: "Which port?",
    });
    yield* record("won", { localSessionStatus: "approved", localSessionProgress: "finished" });
    yield* record("won", { localSessionStatus: "approved", localSessionProgress: "running" });
    assert.deepInclude(yield* card("won"), {
      status: "completed",
      localSessionProgress: "finished",
    });

    yield* record("declined", { localSessionStatus: "pending" });
    yield* record("declined", { localSessionStatus: "superseded" });
    yield* record("declined", {
      localSessionStatus: "superseded",
      localSessionProgress: "running",
      localEnvironment: desktop,
    });
    const declined = yield* card("declined");
    assert.strictEqual(declined?.status, "cancelled");
    assert.isTrue(declined?.type === "local_session_request");
    if (declined?.type !== "local_session_request") return;
    assert.isUndefined(declined.localEnvironment);
    assert.isUndefined(declined.localSessionProgress);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a local session's relayed question asks until the user writes after it", () =>
  Effect.gen(function* () {
    const { record, card, userMessage, pendingInput } = yield* setup;
    yield* record("asks", {
      localSessionStatus: "approved",
      localSessionProgress: "running",
      localEnvironment: laptop,
    });
    yield* userMessage("before", "Go ahead.");
    yield* TestClock.adjust("1 second");
    yield* record("asks", {
      localSessionStatus: "approved",
      localSessionProgress: "needs_input",
      localSessionQuestion: "Which port?",
    });
    const asked = yield* card("asks");
    assert.isNotNull(yield* pendingInput);
    assert.strictEqual(
      DateTime.toEpochMillis((yield* pendingInput)!.createdAt),
      DateTime.toEpochMillis(asked!.updatedAt),
    );

    // The server's own relay of the question is not the user answering it.
    yield* TestClock.adjust("1 second");
    yield* userMessage("relayed", `${localSessionWaitingText("asks")}\n\nWhich port?`);
    assert.isNotNull(yield* pendingInput);

    yield* TestClock.adjust("1 second");
    yield* userMessage("answer", "Port 4000.");
    assert.isNull(yield* pendingInput);
  }).pipe(Effect.provide(layerTest)),
);
