import { describe, expect, it } from "@effect/vitest";
import { EventId, ProjectId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { localSessionMachineMatches } from "@t3tools/shared/localSession";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  archivedSessionRequestEvents,
  archivedSubagentEvents,
  branchNeedsPush,
  chooseCloudEnvironment,
  cloudCallsAwaitingAsks,
  cloudAgentPullRequestUrls,
  cloudFramesByLaunch,
  cloudLastTurnEnd,
  cloudLaunchesAwaitingAsks,
  cloudLogUnchanged,
  cloudMessages,
  cloudPermissionResponse,
  cloudQuietKey,
  cloudResponseUuid,
  cloudRevision,
  cloudRuntimeRequestId,
  cloudSessionBranch,
  cloudSessionPlacement,
  cloudSessionRepositories,
  cloudSessionSources,
  cloudSessionStillQuiet,
  cloudSubagentEvents,
  cloudSubagentIds,
  cloudSubagentTitle,
  cloudThreadUpdatedEventId,
  cloudToolCallNeedsWrite,
  cloudToolCalls,
  cloudToolItemSequence,
  foreignResolutionEvents,
  isMirroredCloudSession,
  permissionRequestEvents,
  localOnlyReason,
  orNullWhenThreadMissing,
  placeTask,
  placementPushRequired,
  projectForRepository,
  remoteBaseBranchName,
  shouldStreamCloudSession,
  undefangCloudPullRequestImages,
  type CloudSession,
} from "./ClaudeCloudSessions.ts";
import {
  firstLocalSessionAnswer,
  holdsLocalSessionResult,
  LOCAL_SESSION_REQUEST_NOTE,
  localSessionClaimDelayMillis,
  localSessionClaimText,
  localSessionModel,
  localSessionQuestionText,
  localSessionRequestId,
  localSessionWaitingText,
  parseLocalSessionRequest,
  parseLocalSessionResultRequestId,
  parseLocalSessionStatus,
} from "./localSessionRequest.ts";
import { cloudPermissionRequests } from "./ClaudeCloudPermissions.ts";
import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreThreadNotFoundError } from "../orchestration-v2/ProjectionStore.ts";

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
    const extras = [" me/kit ", "Owner/App", "me/kit", "not a repo", "me/skills.git"];
    const sources = cloudSessionSources("owner/app", "feature", extras);
    expect(sources).toEqual([
      { type: "git_repository", url: "https://github.com/owner/app", revision: "feature" },
      { type: "git_repository", url: "https://github.com/me/kit" },
      { type: "git_repository", url: "https://github.com/me/skills.git" },
    ]);
    expect(cloudSessionRepositories(session({ config: { sources } }), extras)).toEqual([
      { owner: "owner", name: "app" },
    ]);
  });

  it("puts a session in the project it works in when the app lists every repository", () => {
    const sources = ["me/First", "me/kit", "me/worked-on", "me/other"].map((repo) => ({
      type: "git_repository",
      url: `https://github.com/${repo}`,
    }));
    const project = (name: string) => ProjectId.make(name);
    const candidates = cloudSessionRepositories(session({ config: { sources } }), ["Me/Kit"]).map(
      (repository) => ({ repository, projectId: project(repository.name) }),
    );
    expect(candidates.map(({ projectId }) => projectId)).toEqual(["first", "worked-on", "other"]);
    const place = (
      storedInputs: ReadonlyArray<string>,
      newInputs: ReadonlyArray<string>,
      current?: string,
      synced?: string,
    ) =>
      cloudSessionPlacement({
        candidates,
        listedProjectId: project("first"),
        currentProjectId: current === undefined ? null : project(current),
        syncedWorkProjectId: synced === undefined ? undefined : project(synced),
        storedInputs,
        newInputs,
      }).projectId;
    expect(
      place(
        [],
        [
          "ls /home/user/First /home/user/First/src /home/user/First/docs",
          "cd /home/user/worked-on && git status",
          "/home/user/worked-on/src/index.ts",
          "cat /home/user/kit/README.md",
          "cat /home/user/kit/setup.sh",
          "cat /home/user/kit/AGENTS.md",
        ],
      ),
    ).toBe("worked-on");
    const worked = ["ls /home/user/worked-on"];
    const other = ["ls /home/user/other", "cat /home/user/other/README.md"];
    expect(place(["ls /home/user/other"], worked)).toBe("worked-on");
    expect(place([], ["ls /home/user", "cat /home/user/kit/README.md"])).toBe("first");
    expect(place([], ["Work in /home/user/worked-on."])).toBe("worked-on");
    // The work moves on to another repository, before or after a restart.
    expect(place(worked, other, "worked-on", "worked-on")).toBe("other");
    expect(place(worked, other, "worked-on")).toBe("other");
    // Mirrored before the tool calls counted.
    expect(place(worked, [], "first")).toBe("worked-on");
    // Moved by the user, also back to the first repository.
    expect(place(worked, other, "elsewhere", "worked-on")).toBe("elsewhere");
    expect(place(worked, other, "elsewhere")).toBe("elsewhere");
    expect(place(worked, other, "first", "worked-on")).toBe("first");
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
    const [repository] = cloudSessionRepositories(session(), []);
    expect(repository).toEqual({ owner: "owner", name: "repo" });
    expect(cloudSessionRepositories(session({ config: { sources: [] } }), [])).toEqual([]);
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

    it("finds the pull requests the agent opened, by gh or a GitHub tool, not ones it read", () => {
      const urls = cloudAgentPullRequestUrls([
        event(1, toolUse("a", "Bash", { command: "gh pr create --fill" })),
        event(2, toolResult("a", "https://github.com/o/r/pull/19\n")),
        event(3, toolUse("b", "mcp__github__create_pull_request", { title: "x" })),
        event(
          4,
          toolResult(
            "b",
            '{"html_url":"https://github.com/o/r/pull/20","url":"https://api.github.com/repos/o/r/pulls/20"}',
          ),
        ),
        event(5, toolUse("c", "Bash", { command: "gh pr view 7" })),
        event(6, toolResult("c", "https://github.com/o/r/pull/7")),
        event(7, toolUse("d", "Bash", { command: "gh pr create" })),
        event(8, toolResult("d", "https://github.com/o/r/pull/8", true)),
        event(9, toolUse("e", "mcp__github__create_pull_request_review", { pullNumber: 9 })),
        event(10, toolResult("e", '{"html_url":"https://github.com/o/r/pull/9"}')),
        event(11, toolUse("f", "Bash", { command: "gh pr create --fill" })),
        event(
          12,
          toolResult("f", "see https://github.com/o/r/pull/3\nhttps://github.com/o/r/pull/21\n"),
        ),
      ]);
      expect(urls).toEqual([
        "https://github.com/o/r/pull/19",
        "https://github.com/o/r/pull/20",
        "https://github.com/o/r/pull/21",
      ]);
    });

    it("finds pull requests opened through the GitHub API or watched by the cloud agent", () => {
      const urls = cloudAgentPullRequestUrls([
        event(
          1,
          toolUse("a", "Bash", {
            command:
              "cat > pr.md <<'EOF'\nsee https://github.com/o/r/pull/1\nEOF\ngh api repos/o/r/pulls -f base=develop -f head=x -F body=@pr.md --jq '.html_url,.number'",
          }),
        ),
        event(2, toolResult("a", "https://github.com/O/R/pull/30\n30\n")),
        event(3, toolUse("b", "Bash", { command: "gh api repos/o/r/pulls -f head=y" })),
        event(
          4,
          toolResult(
            "b",
            '{"html_url":"https://github.com/o/r/pull/31","body":"after https://github.com/o/r/pull/2","_links":{"html":{"href":"https://github.com/o/r/pull/31"}},"merged_by":null}',
          ),
        ),
        event(
          5,
          toolUse("c", "Bash", {
            command: "curl -s -X POST https://api.github.com/repos/o/r/pulls -d @pr.json",
          }),
        ),
        event(6, toolResult("c", '{"html_url":"https://github.com/o/r/pull/32"}')),
        event(
          7,
          toolUse("d", "mcp__claude-code-remote__subscribe_pr_activity", {
            owner: "o",
            repo: "r",
            pullNumber: 33,
          }),
        ),
        event(8, toolResult("d", "Subscribed to activity on o/r#33.")),
        event(9, toolUse("e", "Bash", { command: "gh api 'repos/o/r/pulls?state=open'" })),
        event(10, toolResult("e", '[{"html_url":"https://github.com/o/r/pull/4"}]')),
        event(11, toolUse("f", "Bash", { command: "gh api -X GET repos/o/r/pulls -f state=open" })),
        event(12, toolResult("f", '[{"html_url":"https://github.com/o/r/pull/5"}]')),
        event(13, toolUse("g", "Bash", { command: "gh api repos/o/r/pulls/6/comments -f body=x" })),
        event(14, toolResult("g", '{"html_url":"https://github.com/o/r/pull/6#c"}')),
        event(
          15,
          toolUse("h", "Bash", {
            command: "gh api repos/{owner}/{repo}/pulls \\\n  -f head=z \\\n  -f base=main",
          }),
        ),
        event(16, toolResult("h", '{"html_url":"https://github.com/o/r/pull/34"}')),
        event(
          17,
          toolUse("i", "Bash", {
            command: "curl -s -G https://api.github.com/repos/o/r/pulls -d state=open",
          }),
        ),
        event(18, toolResult("i", '[{"html_url":"https://github.com/o/r/pull/7"}]')),
      ]);
      expect(urls).toEqual([
        "https://github.com/O/R/pull/30",
        "https://github.com/o/r/pull/31",
        "https://github.com/o/r/pull/32",
        "https://github.com/o/r/pull/33",
        "https://github.com/o/r/pull/34",
      ]);
    });

    it("shows subagent launches but leaves out background-task tools and sidechain calls", () => {
      const calls = cloudToolCalls([
        event(1, toolUse("a", "Agent", { prompt: "x" })),
        event(2, toolUse("b", "Task", { prompt: "x" })),
        event(3, { ...toolUse("c", "Bash", { command: "ls" }), parent_tool_use_id: "a" }),
        event(4, { ...toolUse("d", "Bash", { command: "ls" }), isSidechain: true }),
        event(5, toolUse("e", "Grep", { pattern: "x" })),
        event(6, toolUse("f", "TaskStop", { task_id: "a" })),
        event(7, toolUse("g", "Monitor", {})),
      ]);
      expect(calls.map((call) => call.toolUseId)).toEqual(["a", "b", "e"]);
    });

    it("titles a cloud subagent with its task and progress, and rewrites it as it works", () => {
      const launch = event(
        1,
        toolUse("a", "Agent", { description: "Review the diff", prompt: "x", subagent_type: "x" }),
      );
      const inner = (sequence: number, id: string, name: string) =>
        event(sequence, { ...toolUse(id, name, {}), parent_tool_use_id: "a" });
      const [started] = cloudToolCalls([launch]);
      const [working] = cloudToolCalls([launch, inner(2, "c1", "Read"), inner(3, "c2", "Bash")]);
      const [done] = cloudToolCalls([
        launch,
        inner(2, "c1", "Read"),
        inner(3, "c2", "Bash"),
        event(4, toolResult("a", "All good.")),
      ]);
      expect([started, working, done].map((call) => cloudSubagentTitle(call!))).toEqual([
        "Agent: Review the diff",
        "Agent: Review the diff · 2 tools · Bash",
        "Agent: Review the diff · 2 tools",
      ]);
      const sync = { afterSequence: 0, lastRunEndedAt: 0, sessionRunning: true };
      expect(cloudToolCallNeedsWrite(working!, "running", sync, "Agent: Review the diff")).toBe(
        true,
      );
      expect(cloudToolCallNeedsWrite(working!, "running", sync, cloudSubagentTitle(working!))).toBe(
        false,
      );
      expect(cloudSubagentTitle(cloudToolCalls([event(5, toolUse("e", "Grep", {}))])[0]!)).toBe(
        undefined,
      );
    });

    it("keeps a background subagent running past its launch ACK until its task ends", () => {
      const launch = event(1, toolUse("a", "Agent", { description: "Backend", prompt: "x" }));
      const started = event(2, {
        type: "system",
        subtype: "task_started",
        task_id: "t1",
        tool_use_id: "a",
      });
      const ack = event(3, toolResult("a", "Async agent launched successfully. agentId: t1"));
      const listed = (sequence: number, taskIds: ReadonlyArray<string>) =>
        event(sequence, {
          type: "system",
          subtype: "background_tasks_changed",
          tasks: taskIds.map((task_id) => ({ task_id })),
        });
      const [acked] = cloudToolCalls([launch, started, ack, listed(4, ["t1"])]);
      expect(acked).toMatchObject({ result: null, backgroundRunning: true });
      const [notified] = cloudToolCalls([
        launch,
        started,
        ack,
        event(5, {
          type: "system",
          subtype: "task_notification",
          task_id: "t1",
          tool_use_id: "a",
          status: "completed",
          summary: "Tasks 1-4 done.",
        }),
      ]);
      expect(notified).toMatchObject({
        backgroundRunning: false,
        result: { failed: false, output: { type: "content_block", value: "Tasks 1-4 done." } },
      });
      const [dropped] = cloudToolCalls([launch, started, ack, listed(4, [])]);
      expect(dropped).toMatchObject({ result: null, backgroundRunning: false });
    });

    it("splits a subagent's frames into its own messages and tool calls", () => {
      const events = [
        event(1, toolUse("a", "Agent", { description: "Review", prompt: "Look at the diff" })),
        event(2, {
          type: "user",
          parent_tool_use_id: "a",
          message: { content: [{ type: "text", text: "Look at the diff" }] },
        }),
        event(3, {
          type: "assistant",
          parent_tool_use_id: "a",
          message: {
            content: [
              { type: "text", text: "Reading it." },
              { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/repo/a.ts" } },
            ],
          },
        }),
        event(4, { ...toolResult("r1", "code"), parent_tool_use_id: "a" }),
      ];
      expect(cloudMessages(events)).toEqual([]);
      expect(cloudToolCalls(events).map((call) => [call.toolUseId, call.subagent?.prompt])).toEqual(
        [["a", "Look at the diff"]],
      );
      expect(
        cloudMessages(events, "a").map(({ sequence, role, text }) => [sequence, role, text]),
      ).toEqual([["3", "assistant", "Reading it."]]);
      expect(
        cloudToolCalls(events, "a").map((call) => [
          call.toolUseId,
          call.sequence,
          call.index,
          call.result?.failed,
        ]),
      ).toEqual([["r1", "3", 0, false]]);
    });

    const cloudParent: OrchestrationV2AppThread = {
      createdBy: "system",
      creationSource: "server",
      id: ThreadId.make("claude-cloud:session_1"),
      projectId: ProjectId.make("project_1"),
      title: "Cloud task",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make("claude-cloud:session_1"),
      },
      forkedFrom: null,
      createdAt: DateTime.makeUnsafe("2026-11-05T10:00:00Z"),
      updatedAt: DateTime.makeUnsafe("2026-11-05T10:00:00Z"),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      cloudWorkStartedAt: DateTime.makeUnsafe("2026-11-05T10:00:00Z"),
      deletedAt: null,
    };
    const ofType = <T extends OrchestrationV2DomainEvent["type"]>(
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
      type: T,
    ) =>
      events.filter(
        (entry): entry is Extract<OrchestrationV2DomainEvent, { type: T }> => entry.type === type,
      );

    it("links a subagent launch to its deterministic child thread", () => {
      const [launch] = cloudToolCalls([
        event(7, toolUse("a", "Agent", { description: "Review", prompt: "Look at the diff" })),
      ]);
      const write = () =>
        cloudSubagentEvents({
          sessionId: "session_1",
          parentThread: cloudParent,
          launch: launch!,
          ordinal: 4,
          running: true,
          writeLaunch: true,
          revision: "",
          nonce: 1,
          childItems: null,
          events: [],
        });
      const ids = cloudSubagentIds("session_1", "a");
      expect(write()).toEqual(write());
      expect(cloudSubagentIds("session_1", "a")).toEqual(ids);
      expect(cloudSubagentIds("session_2", "a").childThreadId).not.toBe(ids.childThreadId);
      expect(ids.childThreadId.startsWith("claude-cloud:")).toBe(false);

      const [item] = ofType(write(), "turn-item.updated").filter(
        (entry) => entry.threadId === cloudParent.id,
      );
      expect(item?.payload).toMatchObject({
        id: "claude-cloud:turn-item:claude-cloud:session_1:tool:a:7",
        ordinal: 4,
        type: "subagent",
        status: "running",
        subagentId: ids.nodeId,
        childThreadId: ids.childThreadId,
        prompt: "Look at the diff",
        title: "Agent: Review",
      });
      expect(ofType(write(), "subagent.updated").map((entry) => entry.payload)).toMatchObject([
        {
          id: ids.nodeId,
          childThreadId: ids.childThreadId,
          status: "running",
          origin: "provider_native",
        },
      ]);
      expect(
        ofType(write(), "node.updated").map(({ payload }) => [payload.id, payload.kind]),
      ).toEqual([
        [ids.nodeId, "subagent"],
        [ids.childRootNodeId, "root_turn"],
      ]);
    });

    const subagentLog = [
      event(7, toolUse("a", "Agent", { description: "Review", prompt: "Look at the diff" })),
      event(8, {
        type: "assistant",
        parent_tool_use_id: "a",
        message: {
          content: [
            { type: "text", text: "Reading it." },
            { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/repo/a.ts" } },
          ],
        },
      }),
      event(9, { ...toolResult("r1", "code"), parent_tool_use_id: "a" }, "2026-11-05T10:00:09Z"),
    ];
    const itemsOf = (events: ReadonlyArray<OrchestrationV2DomainEvent>, threadId: string) => [
      ...new Map(
        ofType(events, "turn-item.updated")
          .filter((entry) => entry.threadId === threadId)
          .map((entry) => [entry.payload.id, entry.payload]),
      ).values(),
    ];
    const poll = (
      events: ReadonlyArray<ReturnType<typeof event>>,
      known: ReadonlyArray<OrchestrationV2DomainEvent> | null,
      running = true,
      nonce = 1,
    ) => {
      const launch = cloudToolCalls(events)[0]!;
      const knownLaunch = known === null ? undefined : itemsOf(known, cloudParent.id)[0];
      return cloudSubagentEvents({
        sessionId: "session_1",
        parentThread: cloudParent,
        launch,
        ordinal: knownLaunch?.ordinal ?? 4,
        running,
        writeLaunch: cloudToolCallNeedsWrite(
          launch,
          knownLaunch?.status,
          { afterSequence: 6, lastRunEndedAt: 0, sessionRunning: running },
          knownLaunch?.title,
        ),
        revision: cloudRevision(knownLaunch, nonce),
        nonce,
        childItems:
          known === null ? null : itemsOf(known, cloudSubagentIds("session_1", "a").childThreadId),
        events,
      });
    };

    it("writes each child message and tool once across polls and machines", () => {
      const { childThreadId } = cloudSubagentIds("session_1", "a");
      const first = poll(subagentLog.slice(0, 2), null);
      expect(ofType(first, "thread.created").map((entry) => entry.payload.id)).toEqual([
        childThreadId,
      ]);
      expect(itemsOf(first, childThreadId).map((item) => [item.ordinal, item.status])).toEqual([
        [100, "completed"],
        [800, "completed"],
        [801, "running"],
      ]);
      expect(
        itemsOf(first, childThreadId)
          .map((item) => item.type)
          .slice(0, 2),
      ).toEqual(["user_message", "assistant_message"]);

      const second = poll(subagentLog, first);
      expect(ofType(second, "thread.created")).toEqual([]);
      expect(second.map((entry) => entry.type)).toEqual(["turn-item.updated"]);
      expect(itemsOf(second, childThreadId).map((item) => [item.id, item.status])).toEqual([
        [`claude-cloud:turn-item:${childThreadId}:tool:r1:8`, "completed"],
      ]);
      const ids = [...first, ...second].map((entry) => entry.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(poll(subagentLog, [...first, ...second])).toEqual([]);
      // Another machine mirroring the same log derives the same child and the same events.
      expect(poll(subagentLog, null)).toEqual(poll(subagentLog, null));
      expect(itemsOf(poll(subagentLog, null), childThreadId).map((item) => item.id)).toEqual(
        itemsOf([...first, ...second], childThreadId).map((item) => item.id),
      );
    });

    it.effect(
      "settles the child with the subagent's result and interrupts it when the session stops",
      () =>
        Effect.gen(function* () {
          const { childThreadId, nodeId, childRootNodeId } = cloudSubagentIds("session_1", "a");
          const statusOf = (events: ReadonlyArray<OrchestrationV2DomainEvent>) => ({
            subagent: ofType(events, "subagent.updated").map(({ payload }) => [
              payload.status,
              payload.result,
            ]),
            nodes: ofType(events, "node.updated").map(({ payload }) => [
              payload.id,
              payload.status,
            ]),
            child: itemsOf(events, childThreadId).map((item) => [item.ordinal, item.status]),
          });
          const first = poll(subagentLog.slice(0, 2), null);
          const second = poll(subagentLog, first);

          const finished = poll(
            [...subagentLog, event(10, toolResult("a", "All good."), "2026-11-05T10:00:10Z")],
            [...first, ...second],
          );
          expect(statusOf(finished)).toEqual({
            subagent: [["completed", "All good."]],
            nodes: [
              [nodeId, "completed"],
              [childRootNodeId, "completed"],
            ],
            child: [[1099, "completed"]],
          });
          expect(itemsOf(finished, cloudParent.id).map((item) => item.status)).toEqual([
            "completed",
          ]);
          // The result repeating the subagent's last message is not shown twice.
          const repeated = poll(
            [...subagentLog, event(10, toolResult("a", "Reading it."), "2026-11-05T10:00:10Z")],
            [...first, ...second],
          );
          expect(itemsOf(repeated, childThreadId)).toEqual([]);

          const stopped = poll(subagentLog.slice(0, 2), first, false);
          expect(statusOf(stopped)).toEqual({
            subagent: [["interrupted", null]],
            nodes: [
              [nodeId, "interrupted"],
              [childRootNodeId, "interrupted"],
            ],
            child: [[801, "interrupted"]],
          });

          const latest = <T extends { readonly id: string }>(payloads: ReadonlyArray<T>) => [
            ...new Map(payloads.map((payload) => [payload.id, payload])).values(),
          ];
          const nodesOf = (threadId: string) =>
            latest(
              ofType(first, "node.updated")
                .filter((entry) => entry.threadId === threadId)
                .map((entry) => entry.payload),
            );
          const archived = yield* archivedSubagentEvents({
            threadId: cloudParent.id,
            parent: {
              nodes: nodesOf(cloudParent.id),
              subagents: latest(ofType(first, "subagent.updated").map((entry) => entry.payload)),
              turnItems: itemsOf(first, cloudParent.id),
            },
            children: new Map([
              [
                String(childThreadId),
                {
                  nodes: nodesOf(childThreadId),
                  providerTurns: [],
                  turnItems: itemsOf(first, childThreadId),
                },
              ],
            ]),
            now: DateTime.makeUnsafe("2026-11-05T11:00:00Z"),
          });
          expect(statusOf(archived)).toEqual({
            subagent: [["interrupted", null]],
            nodes: [
              [nodeId, "interrupted"],
              [childRootNodeId, "interrupted"],
            ],
            child: [[801, "interrupted"]],
          });
          expect(itemsOf(archived, cloudParent.id).map((item) => item.status)).toEqual([
            "interrupted",
          ]);
        }),
    );

    it("rewrites a cloud subagent that restart recovery cancelled", () => {
      const { childThreadId } = cloudSubagentIds("session_1", "a");
      const first = poll(subagentLog.slice(0, 2), null);
      const recoveredAt = DateTime.makeUnsafe("2026-11-05T10:30:00Z");
      const cancelled = [...itemsOf(first, cloudParent.id), ...itemsOf(first, childThreadId)]
        .filter((item) => item.status === "running")
        .map((item): OrchestrationV2DomainEvent => ({
          id: EventId.make(`recovery:${item.id}`),
          type: "turn-item.updated",
          threadId: item.threadId,
          occurredAt: recoveredAt,
          payload: { ...item, status: "cancelled", updatedAt: recoveredAt },
        }));
      expect(cancelled).toHaveLength(2);

      const revived = poll(subagentLog.slice(0, 2), [...first, ...cancelled]);
      expect(ofType(revived, "subagent.updated").map(({ payload }) => payload.status)).toEqual([
        "running",
      ]);
      expect(itemsOf(revived, cloudParent.id).map((item) => item.status)).toEqual(["running"]);
      expect(itemsOf(revived, childThreadId).map((item) => [item.ordinal, item.status])).toEqual([
        [801, "running"],
      ]);
      const ids = [...first, ...revived].map((entry) => entry.id);
      expect(new Set(ids).size).toBe(ids.length);

      // A session that stopped meanwhile is not backfilled; its rows stay cancelled.
      expect(poll(subagentLog.slice(0, 2), [...first, ...cancelled], false)).toEqual([]);
      const [call] = cloudToolCalls([event(3, toolUse("t1", "Bash", { command: "ls" }))]);
      const sync = { afterSequence: 5, lastRunEndedAt: 0, sessionRunning: true };
      expect(cloudToolCallNeedsWrite(call!, "cancelled", sync)).toBe(true);
      expect(cloudToolCallNeedsWrite(call!, "cancelled", { ...sync, sessionRunning: false })).toBe(
        false,
      );
    });

    it("keeps a launch running while its subagent waits on an ask and revives an interrupted one", () => {
      const { childThreadId } = cloudSubagentIds("session_1", "a");
      const frames = cloudFramesByLaunch(subagentLog);
      expect([...frames.keys()]).toEqual(["a"]);
      expect(cloudLaunchesAwaitingAsks(frames, new Set(["r1"]))).toEqual(new Set(["a"]));
      expect(cloudLaunchesAwaitingAsks(frames, new Set(["other"]))).toEqual(new Set());

      const log = subagentLog.slice(0, 2);
      const first = poll(log, null);
      const stopped = poll(log, first, false, 2);
      expect(itemsOf(stopped, cloudParent.id).map((item) => item.status)).toEqual(["interrupted"]);
      // The worker reads busy again: the launch, its subagent and the child's tool run again.
      const revived = poll(log, [...first, ...stopped], true, 3);
      expect(itemsOf(revived, cloudParent.id).map((item) => item.status)).toEqual(["running"]);
      expect(ofType(revived, "subagent.updated").map(({ payload }) => payload.status)).toEqual([
        "running",
      ]);
      expect(itemsOf(revived, childThreadId).map((item) => [item.ordinal, item.status])).toEqual([
        [801, "running"],
      ]);
      const again = poll(log, [...first, ...stopped, ...revived], false, 4);
      expect(itemsOf(again, cloudParent.id).map((item) => item.status)).toEqual(["interrupted"]);
      const ids = [...first, ...stopped, ...revived, ...again].map((entry) => entry.id);
      expect(new Set(ids).size).toBe(ids.length);

      // A result still completes an interrupted launch, even once the worker idles.
      const finished = poll(
        [...subagentLog, event(10, toolResult("a", "All good."), "2026-11-05T10:00:10Z")],
        [...first, ...stopped],
        false,
        5,
      );
      expect(itemsOf(finished, cloudParent.id).map((item) => item.status)).toEqual(["completed"]);
    });

    it("revives only the stopped rows of the current turn", () => {
      expect(
        cloudLastTurnEnd([
          event(4, { type: "result" }),
          event(6, { type: "result" }),
          event(7, toolUse("t1", "Bash", { command: "ls" })),
        ]),
      ).toBe(6);
      expect(cloudLastTurnEnd([])).toBe(-Infinity);
      const [call] = cloudToolCalls([event(3, toolUse("t1", "Bash", { command: "ls" }))]);
      const [answered] = cloudToolCalls([
        event(3, toolUse("t1", "Bash", { command: "ls" })),
        event(4, toolResult("t1", "a.ts")),
      ]);
      const sync = { afterSequence: 5, lastRunEndedAt: 0, sessionRunning: true };
      for (const status of ["cancelled", "interrupted"]) {
        expect(cloudToolCallNeedsWrite(call!, status, { ...sync, turnEndSequence: 2 })).toBe(true);
        expect(cloudToolCallNeedsWrite(call!, status, { ...sync, turnEndSequence: 5 })).toBe(false);
        expect(
          cloudToolCallNeedsWrite(answered!, status, {
            ...sync,
            sessionRunning: false,
            turnEndSequence: 5,
          }),
        ).toBe(true);
      }
    });

    it("gives a metadata write without new cloud events its own event id", () => {
      const input = {
        threadId: cloudParent.id,
        lastSequence: 9,
        afterSequence: 9,
        updatedAt: DateTime.makeUnsafe("2026-11-05T10:00:09Z"),
        branch: "main",
        working: true,
        moved: false,
        nonce: 1,
      };
      expect(cloudThreadUpdatedEventId(input)).not.toBe(
        cloudThreadUpdatedEventId({ ...input, nonce: 2 }),
      );
      const advanced = { ...input, afterSequence: 8 };
      expect(cloudThreadUpdatedEventId(advanced)).toBe(
        cloudThreadUpdatedEventId({ ...advanced, nonce: 2 }),
      );
      // After a restart, a move can repeat the sequences of an event already written.
      expect(cloudThreadUpdatedEventId({ ...advanced, moved: true })).not.toBe(
        cloudThreadUpdatedEventId(advanced),
      );
    });

    it.effect("treats only a missing child thread as missing", () =>
      Effect.gen(function* () {
        const threadId = cloudSubagentIds("session_1", "a").childThreadId;
        const missing = yield* orNullWhenThreadMissing(
          Effect.fail(
            new OrchestratorProjectionError({
              threadId,
              cause: new ProjectionStoreThreadNotFoundError({ threadId }),
            }),
          ),
        );
        expect(missing).toBeNull();
        const failure = yield* Effect.flip(
          orNullWhenThreadMissing(
            Effect.fail(new OrchestratorProjectionError({ threadId, cause: new Error("disk") })),
          ),
        );
        expect(failure).toBeInstanceOf(OrchestratorProjectionError);
      }),
    );

    it("recovers the event sequence from tool item ids only", () => {
      expect(cloudToolItemSequence("claude-cloud:turn-item:claude-cloud:s1:tool:t1:42")).toBe(42);
      expect(cloudToolItemSequence("claude-cloud:turn-item:claude-cloud:s1:42")).toBeNull();
    });
  });
});

// Shapes copied from a real claude.ai session log, with ids and text anonymised.
describe("cloud permission asks", () => {
  const threadId = ThreadId.make("claude-cloud:session_ask");
  const event = (sequence: number, payload: unknown, created_at = "2026-12-03T10:00:00Z") => ({
    sequence_num: String(sequence),
    created_at,
    payload,
  });
  const question = {
    question: "Qual banco usar nos testes?",
    header: "Banco",
    multiSelect: false,
    options: [
      { label: "SQLite em memória", description: "Rápido, sem arquivo." },
      { label: "Cópia do statev2", description: "Dados reais." },
    ],
  };
  const ask = (requestId: string, toolName: string, input: unknown, toolUseId: string) => ({
    type: "control_request",
    request_id: requestId,
    request: {
      subtype: "can_use_tool",
      tool_name: toolName,
      input,
      tool_use_id: toolUseId,
      permission_suggestions: [],
    },
  });
  const answer = (requestId: string, response: unknown) => ({
    type: "control_response",
    uuid: "00000000-0000-4000-8000-000000000001",
    response: { subtype: "success", request_id: requestId, response },
  });
  const askQuestion = ask("req-q", "AskUserQuestion", { questions: [question] }, "toolu_q");
  const askBash = ask("req-b", "Bash", { command: "rm -rf dist", description: "x" }, "toolu_b");

  it("keeps an unanswered ask open and closes it on any way the cloud ends it", () => {
    const requests = cloudPermissionRequests([
      event(10, askQuestion),
      event(11, askBash),
      // The session's state snapshot lists pending asks; it answers none of them.
      event(
        12,
        answer("req-q", {
          pending_permission_requests: [{ request_id: "req-q" }, { request_id: "req-b" }],
        }),
      ),
      event(13, ask("req-c", "Edit", { file_path: "/repo/a.ts" }, "toolu_c")),
      event(14, ask("req-r", "Write", { file_path: "/repo/b.ts" }, "toolu_r")),
      event(15, { type: "control_cancel_request", request_id: "req-c" }),
      event(16, {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "toolu_r", content: "ok" }] },
      }),
      event(17, answer("req-b", { behavior: "deny", toolUseID: "toolu_b", message: "no" })),
      // A later answer does not reopen or change one already ended.
      event(18, answer("req-b", { behavior: "allow", toolUseID: "toolu_b" })),
    ]);
    expect(
      requests.map((request) => [request.requestId, request.toolName, request.resolution?.type]),
    ).toEqual([
      ["req-q", "AskUserQuestion", undefined],
      ["req-b", "Bash", "deny"],
      ["req-c", "Edit", "cancel"],
      ["req-r", "Write", "tool_result"],
    ]);
  });

  it("mirrors a question as a native card and an ask for a tool as an approval", () => {
    const [question] = cloudPermissionRequests([event(10, askQuestion)]);
    const [request, item] = permissionRequestEvents(threadId, question!, 4, undefined, undefined);
    expect(request?.type).toBe("runtime-request.updated");
    const pending = request!.payload as OrchestrationV2RuntimeRequest;
    expect(pending.id).toBe(cloudRuntimeRequestId(threadId, "req-q"));
    expect(pending.kind).toBe("user_input");
    expect(pending.status).toBe("pending");
    expect(pending.responseCapability).toEqual({ type: "claude_cloud" });
    const card = item!.payload as OrchestrationV2TurnItem;
    expect(card.type).toBe("user_input_request");
    expect(card.status).toBe("waiting");
    expect(card.type === "user_input_request" && card.questions.map((q) => q.id)).toEqual([
      "Qual banco usar nos testes?",
    ]);

    const [bash] = cloudPermissionRequests([event(11, askBash)]);
    const approval = permissionRequestEvents(threadId, bash!, 5, undefined, undefined);
    const approvalItem = approval[1]!.payload as OrchestrationV2TurnItem;
    expect((approval[0]!.payload as OrchestrationV2RuntimeRequest).kind).toBe("command");
    expect(approvalItem.type === "approval_request" && approvalItem.prompt).toBe("rm -rf dist");
  });

  it("writes each ask once and closes it once, whichever client answered", () => {
    const [open] = cloudPermissionRequests([event(10, askQuestion)]);
    const [request, item] = permissionRequestEvents(threadId, open!, 4, undefined, undefined);
    const known = request!.payload as OrchestrationV2RuntimeRequest;
    const knownItem = item!.payload as OrchestrationV2TurnItem;
    // Still open: a resync writes nothing.
    expect(permissionRequestEvents(threadId, open!, 4, known, knownItem)).toEqual([]);

    const [answered] = cloudPermissionRequests([
      event(10, askQuestion),
      event(
        20,
        answer("req-q", {
          behavior: "allow",
          toolUseID: "toolu_q",
          updatedInput: {
            questions: [question],
            answers: { "Qual banco usar nos testes?": "SQLite em memória" },
          },
        }),
        "2026-12-03T10:01:00Z",
      ),
    ]);
    const closed = permissionRequestEvents(threadId, answered!, 4, known, knownItem);
    const resolved = closed[0]!.payload as OrchestrationV2RuntimeRequest;
    expect(resolved.status).toBe("resolved");
    expect(resolved.answers).toEqual({ "Qual banco usar nos testes?": "SQLite em memória" });
    const done = closed[1]!.payload as OrchestrationV2TurnItem;
    expect(done.status).toBe("completed");
    expect(done.type === "user_input_request" && done.questionAnswer?.answers).toEqual({
      "Qual banco usar nos testes?": "SQLite em memória",
    });
    // Answered here first: the cloud's echo of that answer changes nothing.
    expect(permissionRequestEvents(threadId, answered!, 4, resolved, done)).toEqual([]);
    // An ask that ended before this machine saw it gets no card.
    expect(permissionRequestEvents(threadId, answered!, 4, undefined, undefined)).toEqual([]);
  });

  it("expires an ask the session's latest snapshot no longer lists", () => {
    const snapshot = (sequence: number, pending: ReadonlyArray<string>) =>
      event(
        sequence,
        answer("state", {
          pending_permission_requests: pending.map((request_id) => ({ request_id })),
        }),
      );
    const requests = cloudPermissionRequests([
      event(10, askQuestion),
      event(11, askBash),
      snapshot(12, ["req-q", "req-b"]),
      // req-b left the list without an answer in the log: the session dropped it.
      snapshot(13, ["req-q"]),
      // An ask newer than the snapshot is not judged by it.
      event(14, ask("req-c", "Edit", { file_path: "/repo/a.ts" }, "toolu_c")),
      snapshot(15, ["req-q"]),
    ]);
    expect(requests.map((request) => [request.requestId, request.resolution?.type])).toEqual([
      ["req-q", undefined],
      ["req-b", "expired"],
      ["req-c", "expired"],
    ]);

    const [, bash] = requests;
    const [open] = cloudPermissionRequests([event(11, askBash)]);
    const [request, item] = permissionRequestEvents(threadId, open!, 5, undefined, undefined);
    const closed = permissionRequestEvents(
      threadId,
      bash!,
      5,
      request!.payload as OrchestrationV2RuntimeRequest,
      item!.payload as OrchestrationV2TurnItem,
    );
    expect((closed[0]!.payload as OrchestrationV2RuntimeRequest).status).toBe("expired");
    expect((closed[1]!.payload as OrchestrationV2TurnItem).status).toBe("cancelled");
  });

  it("expires the open asks of an archived session, once", () => {
    const [open] = cloudPermissionRequests([event(10, askQuestion)]);
    const [request, item] = permissionRequestEvents(threadId, open!, 4, undefined, undefined);
    const known = request!.payload as OrchestrationV2RuntimeRequest;
    const knownItem = item!.payload as OrchestrationV2TurnItem;
    const at = DateTime.makeUnsafe("2026-12-03T11:00:00Z");
    const [expired, cancelled] = archivedSessionRequestEvents(threadId, [known], [knownItem], at);
    const closedRequest = expired!.payload as OrchestrationV2RuntimeRequest;
    expect(closedRequest.status).toBe("expired");
    expect((cancelled!.payload as OrchestrationV2TurnItem).status).toBe("cancelled");
    expect(archivedSessionRequestEvents(threadId, [closedRequest], [], at)).toEqual([]);
    // Local provider asks are not the cloud's to expire.
    expect(
      archivedSessionRequestEvents(
        threadId,
        [
          {
            ...known,
            responseCapability: {
              type: "live",
              providerSessionId: ProviderSessionId.make("local"),
            },
          },
        ],
        [],
        at,
      ),
    ).toEqual([]);
  });

  it("skips refetching an idle log that has not moved, even with an ask open", () => {
    const idle = {
      sessionRunning: false,
      wasRunning: false,
      syncedEventAt: "2026-12-03T10:00:00Z",
      lastEventAt: "2026-12-03T10:00:00Z",
    };
    expect(cloudLogUnchanged(idle)).toBe(true);
    expect(cloudLogUnchanged({ ...idle, lastEventAt: "2026-12-03T10:00:05Z" })).toBe(false);
    expect(cloudLogUnchanged({ ...idle, sessionRunning: true })).toBe(false);
    expect(cloudLogUnchanged({ ...idle, wasRunning: true })).toBe(false);
    expect(cloudLogUnchanged({ ...idle, syncedEventAt: undefined })).toBe(false);
  });

  it("skips reading a quiet session's mirror until its listing moves or the recheck is due", () => {
    const listing = {
      lastEventAt: "2026-12-03T10:00:00Z",
      running: false,
      title: "Fix login",
      branch: "claude/fix-login",
    };
    const key = cloudQuietKey(listing);
    const quiet = { key, checkedAt: 0 };
    expect(cloudSessionStillQuiet(quiet, key, 60_000)).toBe(true);
    expect(cloudSessionStillQuiet(undefined, key, 60_000)).toBe(false);
    expect(cloudSessionStillQuiet(quiet, key, 5 * 60_000)).toBe(false);
    for (const moved of [
      { lastEventAt: "2026-12-03T10:00:05Z" },
      { running: true },
      { title: "Fix logout" },
      { branch: null },
    ]) {
      expect(cloudSessionStillQuiet(quiet, cloudQuietKey({ ...listing, ...moved }), 60_000)).toBe(
        false,
      );
    }
  });

  it("keeps an allowed call running until its result, even while the worker idles", () => {
    const bashCall = {
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "toolu_b", name: "Bash", input: { command: "ls" } }],
      },
    };
    const allowed = [
      event(10, bashCall),
      event(11, askBash),
      event(12, answer("req-b", { behavior: "allow", toolUseID: "toolu_b" })),
    ];
    const idle = { afterSequence: 10, lastRunEndedAt: 0 };
    const needsWrite = (events: typeof allowed) => {
      const awaiting = cloudCallsAwaitingAsks(events, cloudPermissionRequests(events));
      const [call] = cloudToolCalls(events);
      return cloudToolCallNeedsWrite(call!, "running", {
        ...idle,
        sessionRunning: awaiting.has(call!.toolUseId),
      });
    };
    // The session status lags the answer: writing now would mark the call interrupted.
    expect(needsWrite(allowed)).toBe(false);
    expect(
      needsWrite([
        ...allowed,
        event(13, {
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "toolu_b", content: "a" }] },
        }),
      ]),
    ).toBe(true);
    // The turn ended without a result: the call stopped.
    expect(needsWrite([...allowed, event(13, { type: "result", subtype: "success" })])).toBe(true);
    // A denied call does not run, so nothing holds it.
    expect(
      needsWrite([
        event(10, bashCall),
        event(11, askBash),
        event(12, answer("req-b", { behavior: "deny", toolUseID: "toolu_b", message: "no" })),
      ]),
    ).toBe(true);
  });

  it("replaces T3's answer with the one the cloud acted on", () => {
    const [open] = cloudPermissionRequests([event(10, askQuestion)]);
    const [request, item] = permissionRequestEvents(threadId, open!, 4, undefined, undefined);
    const ours: OrchestrationV2RuntimeRequest = {
      ...(request!.payload as OrchestrationV2RuntimeRequest),
      status: "resolved",
      resolvedAt: DateTime.makeUnsafe("2026-12-03T10:00:30Z"),
      answers: { "Qual banco usar nos testes?": "Cópia do statev2" },
    };
    const knownItem = item!.payload as OrchestrationV2TurnItem;
    const answeredWith = (uuid: string) =>
      cloudPermissionRequests([
        event(10, askQuestion),
        event(20, {
          ...answer("req-q", {
            behavior: "allow",
            toolUseID: "toolu_q",
            updatedInput: {
              questions: [question],
              answers: { "Qual banco usar nos testes?": "SQLite em memória" },
            },
          }),
          uuid,
        }),
      ])[0]!;
    expect(
      foreignResolutionEvents(threadId, answeredWith(cloudResponseUuid("req-q")), ours, knownItem),
    ).toBeNull();
    const swapped = foreignResolutionEvents(
      threadId,
      answeredWith("11111111-1111-4111-8111-111111111111"),
      ours,
      knownItem,
    );
    expect((swapped![0]!.payload as OrchestrationV2RuntimeRequest).answers).toEqual({
      "Qual banco usar nos testes?": "SQLite em memória",
    });
    const card = swapped![1]!.payload as OrchestrationV2TurnItem;
    expect(card.type === "user_input_request" && card.questionAnswer?.answers).toEqual({
      "Qual banco usar nos testes?": "SQLite em memória",
    });
  });

  it("answers the way the claude.ai app does, with one uuid per ask", () => {
    const [questionAsk, bashAsk] = cloudPermissionRequests([
      event(10, askQuestion),
      event(11, askBash),
    ]);
    const answered = cloudPermissionResponse(questionAsk!, {
      answers: { "Qual banco usar nos testes?": "SQLite em memória" },
    }) as { uuid: string; type: string; response: unknown };
    expect(answered.type).toBe("control_response");
    expect(answered.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(answered.response).toEqual({
      subtype: "success",
      request_id: "req-q",
      response: {
        behavior: "allow",
        toolUseID: "toolu_q",
        tool_name: "AskUserQuestion",
        updatedInput: {
          questions: [question],
          answers: { "Qual banco usar nos testes?": "SQLite em memória" },
        },
      },
    });
    expect(cloudPermissionResponse(questionAsk!, { decision: "cancel" })).toMatchObject({
      uuid: answered.uuid,
      response: {
        response: { behavior: "deny", message: "User cancelled tool execution." },
      },
    });
    expect(cloudPermissionResponse(bashAsk!, { decision: "accept" })).toMatchObject({
      response: {
        request_id: "req-b",
        response: {
          behavior: "allow",
          tool_name: "Bash",
          updatedInput: { command: "rm -rf dist", description: "x" },
        },
      },
    });
    expect(cloudPermissionResponse(bashAsk!, { decision: "decline" })).toMatchObject({
      response: { response: { behavior: "deny", message: "User declined tool execution." } },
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
  const answers = (placement: "cloud" | "local") => Effect.succeed({ placement, reason: "" });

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

describe("cloud PR image links", () => {
  const repo = "https://github.com/Acme/App/blob";
  const sha = "440a2c308127dfb852ef01b8d805cbd9d08af2e1";
  const head = { repository: "acme/app", branch: "claude/feat-x", sha };

  it("turns the code spans the cloud wraps around its own images back into pinned images", () => {
    const body = [
      `- [Lista](\`\` ${repo}/claude/feat-x/docs/lista.png \`\`)`,
      `| [ficha](\`\`\` ${repo}/${sha}/docs/ficha.png?raw=true) \`\`\` |`,
    ].join("\n");
    expect(undefangCloudPullRequestImages(body, head)).toBe(
      [
        `- ![Lista](${repo}/${sha}/docs/lista.png?raw=true)`,
        `| ![ficha](${repo}/${sha}/docs/ficha.png?raw=true) |`,
      ].join("\n"),
    );
  });

  it("leaves other repositories, non-image files and plain links alone", () => {
    const body = [
      "[outro](`` https://github.com/other/repo/blob/main/a.png ``)",
      `[log](\`\` ${repo}/main/run.log \`\`)`,
      `[ok](${repo}/main/a.png)`,
    ].join("\n");
    expect(undefangCloudPullRequestImages(body, head)).toBe(body);
  });
});

describe("cloud requests for a local session", () => {
  const threadId = ThreadId.make("claude-cloud:session_local");
  const block = (json: string) => `Done in the cloud.\n\n\`\`\`t3-local-session\n${json}\n\`\`\``;

  it("reads the first valid block and treats malformed ones as no request", () => {
    const valid = block(
      '{"title":" Test the login ","task":" Sign in and test ","reason":"Needs a real login","model":""}',
    );
    expect(parseLocalSessionRequest(`${block("{not json")}\n${valid}`)).toEqual({
      summary: "Test the login",
      task: "Sign in and test",
      reason: "Needs a real login",
    });
    expect(parseLocalSessionRequest(block('{"task":"Test","reason":"  "}'))).toBeUndefined();
    expect(parseLocalSessionRequest('```json\n{"task":"a","reason":"b"}\n```')).toBeUndefined();
    // A session quoting the note's example must not ask for a local session.
    expect(parseLocalSessionRequest(LOCAL_SESSION_REQUEST_NOTE)).toBeUndefined();
  });

  it("reads the OS a request needs by its common names and drops a request for an unknown one", () => {
    const withPlatform = (platform: string) =>
      parseLocalSessionRequest(block(`{"task":"T","reason":"R","platform":"${platform}"}`));
    expect(withPlatform("Win")?.platform).toBe("windows");
    expect(withPlatform("macOS")?.platform).toBe("darwin");
    expect(withPlatform("osx")?.platform).toBe("darwin");
    expect(withPlatform(" linux ")?.platform).toBe("linux");
    expect(parseLocalSessionRequest(block('{"task":"Test","reason":"Needs it"}'))).toEqual({
      task: "Test",
      reason: "Needs it",
    });
    expect(withPlatform("beos")).toBeUndefined();
  });

  it("sends a request that names a machine only to the machine with that name", () => {
    const request = parseLocalSessionRequest(
      block('{"task":"T","reason":"R","platform":"linux","machine":" Office-PC "}'),
    );
    // The name already settles the system, so a wrong one cannot leave the request waiting.
    expect(request).toEqual({ task: "T", reason: "R", machine: "Office-PC" });
    expect(
      parseLocalSessionRequest(
        block('{"task":"T","reason":"R","platform":"Windows 11","machine":"Office-PC"}'),
      ),
    ).toEqual(request);
    const machine = request?.machine;
    expect(localSessionMachineMatches(machine, "office-pc")).toBe(true);
    expect(localSessionMachineMatches(machine, "Office-PC-2")).toBe(false);
    expect(localSessionMachineMatches(undefined, "Office-PC-2")).toBe(true);
  });

  it("holds the result only while a completed run still has a subagent running", () => {
    expect(holdsLocalSessionResult("completed", 1)).toBe(true);
    expect(holdsLocalSessionResult("completed", 0)).toBe(false);
    expect(holdsLocalSessionResult("completed", undefined)).toBe(false);
    expect(holdsLocalSessionResult("failed", 2)).toBe(false);
    expect(holdsLocalSessionResult("interrupted", 2)).toBe(false);
  });

  it("gives every machine the same id for the same request, so re-syncs add no second card", () => {
    const request = { task: "Test on the desktop app", reason: "Electron is not in the VM" };
    expect(localSessionRequestId(threadId, request)).toBe(localSessionRequestId(threadId, request));
    expect(localSessionRequestId(threadId, { ...request, task: "Other" })).not.toBe(
      localSessionRequestId(threadId, request),
    );
    const onOffice = localSessionRequestId(threadId, { ...request, machine: "Office-PC" });
    expect(onOffice).toBe(localSessionRequestId(threadId, { ...request, machine: "office-pc" }));
    expect(onOffice).not.toBe(localSessionRequestId(threadId, { ...request, machine: "Home-PC" }));
    const id = localSessionRequestId(threadId, request);
    expect(onOffice).not.toBe(id);
    expect(parseLocalSessionResultRequestId(`t3-local-session-result ${id}\n\nAll green`)).toBe(id);
    expect(parseLocalSessionResultRequestId(`t3-local-session-result ${id} declined`)).toBe(id);
    expect(
      parseLocalSessionResultRequestId(`Quoting t3-local-session-result ${id}`),
    ).toBeUndefined();
  });

  it("lets the first answer in cloud order decide which machine runs a request", () => {
    const id = "abc123def456";
    const desktop = { text: localSessionClaimText(id, "Desktop [casa]", "env-desktop") };
    const notebook = {
      text: `${localSessionClaimText(id, "Notebook", "env-notebook")}\n\nReply in pt-BR`,
    };
    expect(firstLocalSessionAnswer([{ text: "hello" }], id)).toBeUndefined();
    expect(firstLocalSessionAnswer([notebook, desktop], id)).toEqual({
      environmentId: "env-notebook",
      label: "Notebook",
    });
    expect(firstLocalSessionAnswer([desktop, notebook], id)).toEqual({
      environmentId: "env-desktop",
      label: "Desktop [casa]",
    });
    const declined = { text: `t3-local-session-result ${id} declined` };
    expect(firstLocalSessionAnswer([declined, desktop], id)).toBe("other");
    const elsewhere = { text: localSessionClaimText("other-id", "X", "env-x") };
    expect(firstLocalSessionAnswer([elsewhere], id)).toBeUndefined();

    const resources = {
      sampledAt: 0,
      cpuUtilization: 0.1,
      cpuCount: 8,
      availableMemoryBytes: 8,
      totalMemoryBytes: 16,
    };
    const calm = { memory: "none", io: "none", disk: "none" } as const;
    const busy = localSessionClaimDelayMillis(
      { ...resources, cpuUtilization: 0.9, availableMemoryBytes: 1 },
      calm,
    );
    expect(localSessionClaimDelayMillis(resources, calm)).toBeLessThan(busy);
    expect(localSessionClaimDelayMillis(resources, { ...calm, memory: "severe" })).toBeGreaterThan(
      busy,
    );
  });

  it("reads how the local session runs from the replies every machine mirrors", () => {
    const id = "abc123def456";
    const reply = (rest: string) => parseLocalSessionStatus(`t3-local-session-result ${id}${rest}`);
    expect(parseLocalSessionStatus(localSessionClaimText(id, "Desktop", "env-desktop"))).toEqual({
      requestId: id,
      progress: "running",
      environment: { environmentId: "env-desktop", label: "Desktop" },
    });
    expect(reply(" waiting\n\nWhich port?")).toEqual({
      requestId: id,
      progress: "needs_input",
      question: "Which port?",
    });
    expect(reply(" resumed")?.progress).toBe("running");
    expect(reply("\n\nAll green")?.progress).toBe("finished");
    expect(reply(" declined")).toEqual({ requestId: id });
    expect(parseLocalSessionStatus("Quoting t3-local-session-result abc")).toBeUndefined();
    // Edges: a bare question, a claim from an older build, an oversized question.
    expect(reply(" waiting")).toEqual({ requestId: id, progress: "needs_input" });
    expect(reply(" accepted")).toEqual({ requestId: id, progress: "running" });
    expect(reply(` waiting\n\n${"x".repeat(5_000)}`)?.question).toHaveLength(2_000);
    expect(parseLocalSessionStatus(`  ${localSessionWaitingText(id)}\n\nPort?`)).toEqual({
      requestId: id,
      progress: "needs_input",
      question: "Port?",
    });
    expect(
      localSessionQuestionText([
        { question: "Which port?", options: [] },
        {
          question: "Reset the database?",
          options: [
            { label: "Yes", description: "Drop it" },
            { label: "No", description: "Keep it" },
          ],
        },
      ]),
    ).toBe("Which port?\nReset the database? (Yes / No)");
  });

  it("runs the requested Claude model when offered here, else Sonnet on the Claude login", () => {
    const claude = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: "claudeAgent",
      enabled: true,
      models: [
        { slug: "claude-opus-4-7", aliases: ["opus"], isDefault: true },
        { slug: "claude-sonnet-4-6", aliases: ["sonnet"] },
      ],
    } as unknown as ServerProvider;
    expect(localSessionModel([claude], claude.instanceId, "Opus")).toEqual({
      instanceId: claude.instanceId,
      model: "claude-opus-4-7",
    });
    const codex = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: "codex",
      enabled: true,
      models: [{ slug: "gpt-9" }],
    } as unknown as ServerProvider;
    expect(localSessionModel([codex, claude], claude.instanceId, "gpt-9")).toEqual({
      instanceId: claude.instanceId,
      model: "claude-sonnet-4-6",
    });
    expect(localSessionModel([{ ...claude, enabled: false }], claude.instanceId, undefined)).toBe(
      undefined,
    );
  });
});
