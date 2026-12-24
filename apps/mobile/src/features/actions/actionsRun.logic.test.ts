import { describe, expect, it } from "vite-plus/test";

import {
  actionsDurationMs,
  actionsListInput,
  actionsStatusTone,
  runSubtitle,
  runTitle,
  sortRunsByStart,
} from "./actionsRun.logic";
import type { ActionsRun } from "@t3tools/contracts/actions";

const run = (overrides: Partial<ActionsRun>) =>
  ({
    workflowName: "CI",
    runNumber: 7,
    event: "push",
    headSha: "0123456789abcdef",
    actor: "renan",
    title: "PR title",
    commitMessage: "fix: thing",
    createdAt: "2026-12-07T10:00:00.000Z",
    startedAt: null,
    ...overrides,
  }) as ActionsRun;

describe("actions run logic", () => {
  it("titles a run by its commit, then its title, then its workflow", () => {
    expect(runTitle(run({}))).toBe("fix: thing");
    expect(runTitle(run({ commitMessage: null }))).toBe("PR title");
    expect(runTitle(run({ commitMessage: null, title: null }))).toBe("CI");
  });

  it("builds the GitHub subtitle and drops a missing actor", () => {
    expect(runSubtitle(run({}))).toBe("CI #7 · push · 0123456 · renan");
    expect(runSubtitle(run({ actor: null }))).toBe("CI #7 · push · 0123456");
  });

  it("measures finished runs to their end and live ones to now", () => {
    const start = "2026-12-07T10:00:00.000Z";
    const end = "2026-12-07T10:01:30.000Z";
    const now = Date.parse("2026-12-07T10:05:00.000Z");
    expect(actionsDurationMs(start, end, "success", now)).toBe(90_000);
    expect(actionsDurationMs(start, end, "in_progress", now)).toBe(300_000);
    expect(actionsDurationMs(null, end, "success", now)).toBeNull();
  });

  it("sorts newest first and maps statuses to tones", () => {
    const older = run({ createdAt: "2026-12-06T10:00:00.000Z" });
    const newer = run({ createdAt: "2026-12-07T10:00:00.000Z" });
    expect(sortRunsByStart([older, newer])).toEqual([newer, older]);
    expect(actionsStatusTone("failure")).toBe("danger");
    expect(actionsStatusTone("queued")).toBe("muted");
  });

  it("filters by workflow only with its repository", () => {
    const repository = { host: "github.com", repository: "a/b" };
    expect(actionsListInput({ projectId: "p", repository, workflowId: 5 })).toEqual({
      perPage: 30,
      repositories: [repository],
      workflowId: 5,
    });
    expect(actionsListInput({ projectId: null, repository: null, workflowId: 5 })).toEqual({
      perPage: 30,
    });
  });
});
