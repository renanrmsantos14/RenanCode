import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ClaudeCloudStartSessionError,
  type ClaudeCloudStartSessionInput,
} from "@t3tools/contracts/claudeCloud";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as ClaudeCloudSessions from "../../../claudeCloud/ClaudeCloudSessions.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as CloudHandlers from "./handlers.ts";
import { CloudToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:cloud");
const callerThreadId = ThreadId.make("thread:caller");
const mirroredThreadId = ThreadId.make("thread:mirrored");
// `liveThreadShell` puts every thread in this project.
const callerProjectId = ProjectId.make("project:mcp-test");

const threadScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider:cloud",
  thread: {
    threadId: callerThreadId,
    providerSessionId: "provider:cloud",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const linkedScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:cloud",
  thread: undefined,
  client: {
    sessionId: "session",
    label: "Another T3 Code",
    access: "approval-required",
    linked: true,
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const makeCall =
  (toolkit: Effect.Success<typeof CloudToolkit>) =>
  (params: Parameters<typeof toolkit.handle<"t3_cloud_session_start">>[1]) =>
    toolkit.handle("t3_cloud_session_start", params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );

const run = <A, E, R>(
  scope: McpInvocationContext.McpInvocationScope,
  start: (
    input: ClaudeCloudStartSessionInput,
    parent?: ClaudeCloudSessions.ClaudeCloudSessionParent,
  ) => Effect.Effect<{ readonly threadId: ThreadId }, ClaudeCloudStartSessionError>,
  body: (call: ReturnType<typeof makeCall>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const toolkit = yield* CloudToolkit;
    return yield* body(makeCall(toolkit));
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(CloudHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ThreadCommandExecutor.layer,
            NodeCrypto.layer,
            Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
            Layer.succeed(McpSchema.McpServerClient, mcpClient),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
            }),
            Layer.mock(ClaudeCloudSessions.ClaudeCloudSessions)({ start }),
          ),
        ),
      ),
    ),
  );

it.effect("starts the session in the caller's project and returns the mirrored thread link", () =>
  Effect.gen(function* () {
    const started = yield* Ref.make<ReadonlyArray<ClaudeCloudStartSessionInput>>([]);
    const parents = yield* Ref.make<
      ReadonlyArray<ClaudeCloudSessions.ClaudeCloudSessionParent | undefined>
    >([]);
    yield* run(
      threadScope,
      (input, parent) =>
        Ref.update(started, (all) => [...all, input]).pipe(
          Effect.andThen(Ref.update(parents, (all) => [...all, parent])),
          Effect.as({ threadId: mirroredThreadId }),
        ),
      (call) =>
        Effect.gen(function* () {
          const result = yield* call({ message: "Prove the empty state with screenshots." });
          expect(result).toMatchObject({ threadId: mirroredThreadId });
          expect(result).toHaveProperty("link", expect.stringContaining(mirroredThreadId));
          expect(result).toHaveProperty("next", expect.stringContaining("wakes this thread"));
        }),
    );
    const [input] = yield* Ref.get(started);
    expect(input).toMatchObject({
      projectId: callerProjectId,
      text: "Prove the empty state with screenshots.",
    });
    expect(input?.messageId).toMatch(/^mcp:/);
    // The caller's agent owns the session, so it opens inside the caller's thread.
    expect(yield* Ref.get(parents)).toEqual([
      { threadId: callerThreadId, rootThreadId: callerThreadId },
    ]);
    expect(input).not.toHaveProperty("remoteBaseBranch");
    expect(input).not.toHaveProperty("pushBranch");
  }),
);

it.effect("passes the branch, project, model, login, and push choice to the cloud start", () =>
  Effect.gen(function* () {
    const started = yield* Ref.make<ReadonlyArray<ClaudeCloudStartSessionInput>>([]);
    yield* run(
      threadScope,
      (input) =>
        Ref.update(started, (all) => [...all, input]).pipe(
          Effect.as({ threadId: mirroredThreadId }),
        ),
      (call) =>
        call({
          projectId: ProjectId.make("project:other"),
          message: "Run the suite.",
          baseBranch: "feature/empty-state",
          pushBranch: true,
          model: "claude-sonnet-5-5",
          providerInstanceId: ProviderInstanceId.make("claude-work"),
        }),
    );
    expect((yield* Ref.get(started))[0]).toMatchObject({
      projectId: "project:other",
      text: "Run the suite.",
      remoteBaseBranch: "feature/empty-state",
      pushBranch: true,
      model: "claude-sonnet-5-5",
      providerInstanceId: "claude-work",
    });
  }),
);

it.effect.each([
  ["disabled", "invalid_request"],
  ["not-github", "invalid_request"],
  ["branch-not-pushed", "invalid_request"],
  ["unavailable", "orchestration_error"],
] as const)("a %s start comes back as a readable failure", ([reason, code]) =>
  run(
    threadScope,
    () => Effect.fail(new ClaudeCloudStartSessionError({ reason, detail: "Because of reasons." })),
    (call) =>
      call({ message: "Go." }).pipe(
        Effect.map((result) =>
          expect(result).toMatchObject({
            code,
            message: `Claude cloud session not started (${reason}): Because of reasons.`,
          }),
        ),
      ),
  ),
);

it.effect(
  "refuses an environment linked below full access, since the session bills and mirrors here",
  () =>
    Effect.gen(function* () {
      const started = yield* Ref.make(0);
      yield* run(
        linkedScope,
        () => Ref.update(started, (n) => n + 1).pipe(Effect.as({ threadId: mirroredThreadId })),
        (call) =>
          call({ projectId: callerProjectId, message: "Go." }).pipe(
            Effect.map((result) => expect(result).toMatchObject({ code: "capability_denied" })),
          ),
      );
      expect(yield* Ref.get(started)).toBe(0);
    }),
);
