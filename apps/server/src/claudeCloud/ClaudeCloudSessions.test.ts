import { describe, expect, it } from "@effect/vitest";
import { CALM_HOST_PRESSURE, type OrchestrationProjectShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  branchNeedsPush,
  chooseCloudEnvironment,
  cloudMessages,
  cloudSessionBranch,
  cloudSessionRepository,
  cloudSessionSources,
  cloudToolCallNeedsWrite,
  cloudToolCalls,
  cloudToolItemSequence,
  isMirroredCloudSession,
  localOnlyReason,
  placeTask,
  placementPushRequired,
  projectForRepository,
  remoteBaseBranchName,
  shouldStreamCloudSession,
  type CloudSession,
} from "./ClaudeCloudSessions.ts";

const session = (overrides: Partial<CloudSession> = {}): CloudSession => ({
  id: "session_1",
  created_at: "2026-11-05T10:00:00Z",
  environment_kind: "anthropic_cloud",
  status: "active",
  config: { sources: [{ type: "git_repository", url: "https://github.com/Owner/Repo.git" }] },
  ...overrides,
});

describe("Claude cloud session mirroring", () => {
  it("starts new sessions on Anthropic's cloud, never on a Remote Control bridge", () => {
    const env = (environment_id: string, kind: string) => ({ environment_id, kind });
    expect(
      chooseCloudEnvironment([env("b", "bridge"), env("y", "byoc"), env("c", "anthropic_cloud")])
        ?.environment_id,
    ).toBe("c");
    expect(chooseCloudEnvironment([env("b", "bridge"), env("y", "byoc")])?.environment_id).toBe(
      "y",
    );
    expect(chooseCloudEnvironment([env("b", "bridge")])).toBeUndefined();
  });

  it("clones extra repositories after the project, which stays first for mirroring", () => {
    const sources = cloudSessionSources("owner/app", "feature", [
      " me/kit ",
      "Owner/App",
      "me/kit",
      "not a repo",
      "me/skills",
    ]);
    expect(sources).toEqual([
      { type: "git_repository", url: "https://github.com/owner/app", revision: "feature" },
      { type: "git_repository", url: "https://github.com/me/kit" },
      { type: "git_repository", url: "https://github.com/me/skills" },
    ]);
    expect(cloudSessionRepository(session({ config: { sources } }))).toEqual({
      owner: "owner",
      name: "app",
    });
  });

  it("keeps tasks local when GitHub cannot hold the work, pushing only feature branches", () => {
    const status = {
      refName: "feature/x",
      isDefaultRef: false,
      hasWorkingTreeChanges: false,
      hasUpstream: true,
      aheadCount: 0,
    };
    expect(localOnlyReason(status)).toBeNull();
    expect(branchNeedsPush(status)).toBe(false);
    // Unpushed commits on a feature branch go up with the task.
    expect(localOnlyReason({ ...status, aheadCount: 2 })).toBeNull();
    expect(branchNeedsPush({ ...status, hasUpstream: false })).toBe(true);
    expect(localOnlyReason({ ...status, hasWorkingTreeChanges: true })).not.toBeNull();
    // A new worktree leaves the root's uncommitted files behind only when the cloud clones its base.
    const dirty = { ...status, hasWorkingTreeChanges: true };
    expect(localOnlyReason(dirty, "feature/x")).toBeNull();
    expect(localOnlyReason(dirty, "main")).not.toBeNull();
    expect(localOnlyReason({ ...dirty, refName: null }, "feature/x")).not.toBeNull();
    expect(
      localOnlyReason({ ...dirty, isDefaultRef: true, aheadCount: 1 }, "feature/x"),
    ).not.toBeNull();
    expect(localOnlyReason({ ...status, refName: null })).not.toBeNull();
    expect(localOnlyReason({ ...status, isDefaultRef: true })).toBeNull();
    expect(localOnlyReason({ ...status, isDefaultRef: true, aheadCount: 1 })).not.toBeNull();
  });

  it("ignores a dirty or unpublished project root when the new worktree starts from GitHub", () => {
    const root = {
      refName: "wip/local",
      isDefaultRef: false,
      hasWorkingTreeChanges: true,
      hasUpstream: false,
      aheadCount: 0,
    };
    expect(localOnlyReason(root, "main", "main")).toBeNull();
    expect(placementPushRequired(root, "main")).toBe(false);
    expect(localOnlyReason({ ...root, refName: null }, "main", "origin/main")).toBeNull();
    const defaultAhead = { ...root, refName: "main", isDefaultRef: true, aheadCount: 3 };
    expect(localOnlyReason(defaultAhead, "main", "main")).toBeNull();
    expect(placementPushRequired(defaultAhead, "main")).toBe(false);
    // Without a remote base the root still decides, as before.
    expect(localOnlyReason(root, "main")).not.toBeNull();
    expect(localOnlyReason(root, "main", "HEAD")).not.toBeNull();
    expect(placementPushRequired(root)).toBe(true);
    expect(placementPushRequired({ ...root, hasUpstream: true })).toBe(false);
  });

  it("clones a remote worktree base by its GitHub name, not the project root's branch", () => {
    expect(remoteBaseBranchName("main")).toBe("main");
    expect(remoteBaseBranchName("origin/feature/x")).toBe("feature/x");
    expect(remoteBaseBranchName("refs/heads/main")).toBe("main");
    expect(remoteBaseBranchName("HEAD")).toBeNull();
    expect(remoteBaseBranchName(undefined)).toBeNull();
  });

  it("skips Remote Control bridges but keeps archived sessions so the archive syncs", () => {
    expect(isMirroredCloudSession(session())).toBe(true);
    expect(isMirroredCloudSession(session({ environment_kind: "bridge" }))).toBe(false);
    expect(isMirroredCloudSession(session({ status: "archived" }))).toBe(true);
  });

  it("streams events only for busy or recently active sessions", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    expect(shouldStreamCloudSession(session({ last_event_at: "2026-11-05T11:45:00Z" }), now)).toBe(
      true,
    );
    expect(shouldStreamCloudSession(session({ last_event_at: "2026-11-05T11:00:00Z" }), now)).toBe(
      false,
    );
    expect(shouldStreamCloudSession(session({ worker_status: "running" }), now)).toBe(true);
    expect(shouldStreamCloudSession(session(), now)).toBe(false);
  });

  it("reads the branch the cloud really used, tolerating sessions without one", () => {
    const outcome = (git_info: { branches?: ReadonlyArray<string> | null } | null) =>
      session({ config: { outcomes: [{ type: "git_repository", git_info }] } });
    expect(cloudSessionBranch(outcome({ branches: ["claude/ea32b06c-idhsub"] }))).toBe(
      "claude/ea32b06c-idhsub",
    );
    expect(cloudSessionBranch(outcome({ branches: [] }))).toBeNull();
    expect(cloudSessionBranch(outcome({ branches: null }))).toBeNull();
    expect(cloudSessionBranch(outcome(null))).toBeNull();
    expect(cloudSessionBranch(session({ config: { outcomes: null } }))).toBeNull();
    expect(cloudSessionBranch(session())).toBeNull();
  });

  it("matches the session repository to a project case-insensitively", () => {
    const repository = cloudSessionRepository(session());
    expect(repository).toEqual({ owner: "owner", name: "repo" });
    expect(cloudSessionRepository(session({ config: { sources: [] } }))).toBeNull();
    const project = (
      id: string,
      remoteUrl: string,
      originUrl?: string,
      archivedAt: string | null = null,
    ) =>
      ({
        id,
        archivedAt,
        repositoryIdentity: {
          locator: { remoteUrl },
          ...(originUrl === undefined ? {} : { origin: { remoteUrl: originUrl } }),
        },
      }) as unknown as OrchestrationProjectShell;
    expect(
      projectForRepository(
        [
          project("archived", "git@github.com:OWNER/repo.git", undefined, "2026-01-01T00:00:00Z"),
          project("other", "https://github.com/someone/else"),
          project("live", "https://github.com/owner/repo"),
        ],
        repository!,
      )?.id,
    ).toBe("live");
    // A fork's identity points at upstream; the session runs on the fork's origin.
    expect(
      projectForRepository(
        [project("fork", "https://github.com/upstream/repo", "https://github.com/Owner/Repo.git")],
        repository!,
      )?.id,
    ).toBe("fork");
  });

  it("keeps user prompts and assistant text, not tool traffic or subagents", () => {
    const event = (sequence: number, payload: unknown) => ({
      sequence_num: String(sequence),
      created_at: "2026-11-05T10:00:00Z",
      payload,
    });
    const messages = cloudMessages([
      event(1, { type: "user", uuid: "sent-from-t3", message: { content: "Fix the bug" } }),
      event(2, {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "hmm" },
            { type: "text", text: "On it." },
            { type: "tool_use", id: "t1" },
          ],
        },
      }),
      event(3, { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }),
      event(4, { type: "assistant", parent_tool_use_id: "t1", message: { content: "sub" } }),
      event(5, { type: "system", subtype: "init" }),
      event(6, {
        type: "user",
        isSynthetic: true,
        message: {
          content: [{ type: "text", text: "[Image: original 1082x2202, displayed at 983x2000.]" }],
        },
      }),
    ]);
    expect(
      messages.map(({ sequence, uuid, role, text }) => ({ sequence, uuid, role, text })),
    ).toEqual([
      { sequence: "1", uuid: "sent-from-t3", role: "user", text: "Fix the bug" },
      { sequence: "2", uuid: null, role: "assistant", text: "On it." },
    ]);
  });

  describe("tool calls", () => {
    const event = (sequence: number, payload: unknown, created_at = "2026-11-05T10:00:00Z") => ({
      sequence_num: String(sequence),
      created_at,
      payload,
    });
    const toolUse = (id: string, name: string, input: unknown) => ({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input }] },
    });
    const toolResult = (id: string, content: string, isError = false) => ({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
      },
    });

    it("pairs each call with its result and leaves unanswered calls running", () => {
      const calls = cloudToolCalls([
        event(2, toolUse("t1", "Bash", { command: "ls" })),
        event(3, toolResult("t1", "a.ts"), "2026-11-05T10:00:05Z"),
        event(4, toolUse("t2", "Read", { file_path: "/repo/a.ts" })),
        event(5, toolUse("t3", "Bash", { command: "false" })),
        event(6, toolResult("t3", "boom", true)),
      ]);
      expect(
        calls.map((call) => ({
          sequence: call.sequence,
          id: call.toolUseId,
          done: call.result === null ? null : !call.result.failed,
          completedAt: call.result?.completedAt,
        })),
      ).toEqual([
        { sequence: "2", id: "t1", done: true, completedAt: "2026-11-05T10:00:05Z" },
        { sequence: "4", id: "t2", done: null, completedAt: undefined },
        { sequence: "5", id: "t3", done: false, completedAt: "2026-11-05T10:00:00Z" },
      ]);
    });

    it("rewrites a known running call only once its status changes", () => {
      const [answered, pending] = cloudToolCalls([
        event(2, toolUse("t1", "Bash", { command: "ls" })),
        event(3, toolResult("t1", "a.ts")),
        event(4, toolUse("t2", "Read", { file_path: "/repo/a.ts" })),
      ]);
      const sync = { afterSequence: 3, lastRunEndedAt: 0, sessionRunning: true };
      expect(cloudToolCallNeedsWrite(pending!, undefined, sync)).toBe(true);
      expect(cloudToolCallNeedsWrite(answered!, undefined, sync)).toBe(false);
      expect(cloudToolCallNeedsWrite(pending!, "running", sync)).toBe(false);
      expect(cloudToolCallNeedsWrite(answered!, "running", sync)).toBe(true);
      expect(cloudToolCallNeedsWrite(pending!, "running", { ...sync, sessionRunning: false })).toBe(
        true,
      );
      expect(cloudToolCallNeedsWrite(answered!, "completed", sync)).toBe(false);
    });

    it("leaves out subagents, background-task tools and sidechain traffic", () => {
      const calls = cloudToolCalls([
        event(1, toolUse("a", "Agent", { prompt: "x" })),
        event(2, toolUse("b", "Task", { prompt: "x" })),
        event(3, { ...toolUse("c", "Bash", { command: "ls" }), parent_tool_use_id: "a" }),
        event(4, { ...toolUse("d", "Bash", { command: "ls" }), isSidechain: true }),
        event(5, toolUse("e", "Grep", { pattern: "x" })),
      ]);
      expect(calls.map((call) => call.toolUseId)).toEqual(["e"]);
    });

    it("recovers the event sequence from tool item ids only", () => {
      expect(cloudToolItemSequence("claude-cloud:turn-item:claude-cloud:s1:tool:t1:42")).toBe(42);
      expect(cloudToolItemSequence("claude-cloud:turn-item:claude-cloud:s1:42")).toBeNull();
    });
  });
});

describe("placing a task on an overloaded machine", () => {
  const status = {
    refName: "feature/x",
    isDefaultRef: false,
    hasWorkingTreeChanges: false,
    hasUpstream: false,
    aheadCount: 0,
  };
  const severe = (kind: "memory" | "io" | "disk" | "cpu") =>
    Effect.succeed({ ...CALM_HOST_PRESSURE, [kind]: "severe" as const });
  const calm = Effect.succeed(CALM_HOST_PRESSURE);
  const failing = Effect.fail("classifier unavailable");
  const answers = (placement: "cloud" | "local") =>
    Effect.succeed({ placement, reason: "" });

  it.effect("sends the task to the cloud when the classifier fails on a severe machine", () =>
    Effect.gen(function* () {
      for (const kind of ["memory", "io", "disk"] as const) {
        const result = yield* placeTask({ status, classify: failing, readPressure: severe(kind) });
        expect(result).toEqual({
          placement: "cloud",
          reason: "This machine is overloaded",
          pushRequired: true,
        });
      }
    }),
  );

  it.effect("keeps the task local when the classifier fails and the machine is fine", () =>
    Effect.gen(function* () {
      for (const readPressure of [calm, severe("cpu"), Effect.die("no sample")]) {
        const result = yield* placeTask({ status, classify: failing, readPressure });
        expect(result).toEqual({
          placement: "local",
          reason: "Could not classify the task",
          pushRequired: false,
        });
      }
    }),
  );

  it.effect("keeps a task local when the root has changes only this machine holds", () =>
    Effect.gen(function* () {
      const result = yield* placeTask({
        status: { ...status, hasWorkingTreeChanges: true },
        classify: failing,
        readPressure: severe("memory"),
      });
      expect(result.placement).toBe("local");
      expect(result.reason).toBe("Uncommitted changes exist only on this machine");
    }),
  );

  it.effect("respects the classifier even when the machine is severe", () =>
    Effect.gen(function* () {
      const local = yield* placeTask({
        status,
        classify: answers("local"),
        readPressure: severe("memory"),
      });
      expect(local).toMatchObject({ placement: "local", pushRequired: false });
      const cloud = yield* placeTask({ status, classify: answers("cloud"), readPressure: calm });
      expect(cloud).toMatchObject({ placement: "cloud", pushRequired: true });
    }),
  );
});
