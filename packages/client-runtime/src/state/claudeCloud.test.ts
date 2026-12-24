import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import { createCloudAlertCopyFilter, dedupeClaudeCloudThreads } from "./claudeCloud.ts";

describe("dedupeClaudeCloudThreads", () => {
  it("shows a cloud session once, from the preferred environment", () => {
    const local = EnvironmentId.make("local");
    const other = EnvironmentId.make("other");
    const threads = [
      { id: "claude-cloud:s1", environmentId: other },
      { id: "plain", environmentId: other },
      { id: "claude-cloud:s1", environmentId: local },
      { id: "plain", environmentId: local },
    ];
    expect(dedupeClaudeCloudThreads(threads, local)).toEqual([
      { id: "plain", environmentId: other },
      { id: "claude-cloud:s1", environmentId: local },
      { id: "plain", environmentId: local },
    ]);
    expect(dedupeClaudeCloudThreads(threads, null)[0]).toBe(threads[0]);
    expect(dedupeClaudeCloudThreads(threads, new Set([local]))[1]).toBe(threads[2]);
    const unique = threads.slice(0, 2);
    expect(dedupeClaudeCloudThreads(unique, local)).toBe(unique);

    const run = (id: string) => id as never;
    const mirror = {
      id: "claude-cloud:s2",
      environmentId: local,
      activeRunId: null,
      latestRunId: null,
    };
    const withLatest = { ...mirror, environmentId: other, latestRunId: run("r1") };
    const withActive = {
      ...mirror,
      environmentId: other,
      activeRunId: run("r2"),
      latestRunId: run("r2"),
    };
    expect(dedupeClaudeCloudThreads([mirror, withLatest], local)).toEqual([withLatest]);
    expect(dedupeClaudeCloudThreads([mirror, withLatest, withActive], local)).toEqual([withActive]);
    expect(dedupeClaudeCloudThreads([withActive, mirror], local)).toEqual([withActive]);
    expect(
      dedupeClaudeCloudThreads([withActive, mirror], new Set([local]), { preferredFirst: true }),
    ).toEqual([mirror]);
  });

  it("ignores the active run of a copy cached from a disconnected environment", () => {
    const off = EnvironmentId.make("off");
    const on = EnvironmentId.make("on");
    const cached = {
      id: "claude-cloud:s1",
      environmentId: off,
      activeRunId: "r1" as never,
      latestRunId: "r1" as never,
      settledAt: null,
    };
    const settled = {
      id: "claude-cloud:s1",
      environmentId: on,
      activeRunId: null,
      latestRunId: null,
      settledAt: "2026-12-03T10:00:00.000Z",
    };
    expect(dedupeClaudeCloudThreads([cached, settled], new Set([on]))).toEqual([cached]);
    expect(
      dedupeClaudeCloudThreads([cached, settled], new Set([on]), { connected: new Set([on]) }),
    ).toEqual([settled]);
    expect(
      dedupeClaudeCloudThreads([cached, settled], new Set([on]), {
        connected: new Set([on, off]),
      }),
    ).toEqual([cached]);
  });

  it("keeps showing the copy triaged last, whatever order the environments load in", () => {
    const local = EnvironmentId.make("local");
    const other = EnvironmentId.make("other");
    const base = {
      id: "claude-cloud:s1",
      activeRunId: null,
      latestRunId: null,
      settledAt: null,
      unsettledAt: null,
      snoozedAt: null,
      pinnedAt: null,
    };
    const settled = {
      ...base,
      environmentId: other,
      settledOverride: "settled",
      settledAt: "2026-11-20T10:00:00.000Z",
    };
    const untouched = { ...base, environmentId: local, settledOverride: null };
    expect(dedupeClaudeCloudThreads([untouched, settled], local)).toEqual([settled]);
    expect(dedupeClaudeCloudThreads([settled, untouched], local)).toEqual([settled]);

    const reopened = { ...untouched, unsettledAt: "2026-11-21T10:00:00.000Z" };
    expect(dedupeClaudeCloudThreads([settled, reopened], null)).toEqual([reopened]);
  });

  it("picks the copy whose agent started the session, so no copy is listed", () => {
    const started = EnvironmentId.make("started");
    const mirror = EnvironmentId.make("mirror");
    const subagent = {
      id: "claude-cloud:s1",
      environmentId: started,
      activeRunId: null,
      latestRunId: null,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    };
    const topLevel = {
      ...subagent,
      environmentId: mirror,
      activeRunId: "r1" as never,
      latestRunId: "r1" as never,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make("claude-cloud:s1"),
      },
    };
    expect(dedupeClaudeCloudThreads([topLevel, subagent], mirror)).toEqual([subagent]);
    expect(
      dedupeClaudeCloudThreads([topLevel, subagent], new Set([mirror]), { preferredFirst: true }),
    ).toEqual([subagent]);
  });
});

describe("createCloudAlertCopyFilter", () => {
  it("lets one alert through per cloud session, however many machines mirror it", () => {
    const firstAlert = createCloudAlertCopyFilter();
    const copies = [0, 5_000, 40_000].map((at) => firstAlert("claude-cloud:s1", "completion", at));
    expect(copies).toEqual([true, false, false]);
    expect(firstAlert("claude-cloud:s1", "approval:r1", 41_000)).toBe(true);
    // The next turn's completion comes after the copies caught up.
    expect(firstAlert("claude-cloud:s1", "completion", 200_000)).toBe(true);
  });

  it("never holds back a thread that is not a cloud session", () => {
    const firstAlert = createCloudAlertCopyFilter();
    expect(firstAlert("plain", "completion", 0)).toBe(true);
    expect(firstAlert("plain", "completion", 1)).toBe(true);
  });
});
