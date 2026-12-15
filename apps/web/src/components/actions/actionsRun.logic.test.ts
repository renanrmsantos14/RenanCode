import { describe, expect, it } from "vite-plus/test";
import { mSource } from "gt-react";

import {
  actionsDurationMs,
  actionsJobsDurationMs,
  actionsRunSubtitle,
  actionsStatusLabel,
  aggregateActionsStatus,
  parseActionsCheckUrl,
  parseRepositoryKey,
  repositoryKey,
} from "./actionsRun.logic";

describe("actions run logic", () => {
  it("measures a finished run to its end and a running one to now", () => {
    const start = "2026-12-04T10:00:00.000Z";
    const now = Date.parse("2026-12-04T10:03:00.000Z");
    expect(actionsDurationMs(start, "2026-12-04T10:01:30.000Z", false, now)).toBe(90_000);
    expect(actionsDurationMs(start, null, true, now)).toBe(180_000);
    expect(actionsDurationMs(null, null, false, now)).toBeNull();
    expect(actionsDurationMs(start, null, false, now)).toBeNull();
  });

  it("spans a group of jobs from its first start to its last end", () => {
    const jobs = [
      {
        status: "success",
        startedAt: "2026-12-04T10:00:00.000Z",
        completedAt: "2026-12-04T10:01:00.000Z",
      },
      {
        status: "success",
        startedAt: "2026-12-04T10:00:30.000Z",
        completedAt: "2026-12-04T10:02:00.000Z",
      },
    ] as const;
    expect(actionsJobsDurationMs(jobs, 0)).toBe(120_000);
  });

  it("lets a failure win, then anything still going", () => {
    expect(aggregateActionsStatus(["success", "failure", "in_progress"])).toBe("failure");
    expect(aggregateActionsStatus(["success", "queued", "in_progress"])).toBe("in_progress");
    expect(aggregateActionsStatus(["skipped", "skipped"])).toBe("skipped");
    expect(aggregateActionsStatus(["success", "skipped"])).toBe("success");
  });

  it("reads the run and job from a check URL", () => {
    expect(
      parseActionsCheckUrl("https://github.com/acme/app/actions/runs/123/job/456?pr=7"),
    ).toEqual({ host: "github.com", repository: "acme/app", runId: 123, jobId: 456 });
    expect(parseActionsCheckUrl("https://github.com/acme/app/actions/runs/9")).toMatchObject({
      runId: 9,
      jobId: null,
    });
    expect(parseActionsCheckUrl("https://ci.example.com/build/1")).toBeNull();
    expect(parseActionsCheckUrl(null)).toBeNull();
  });

  it("round-trips a repository key and labels statuses", () => {
    const ref = { host: "github.com", repository: "acme/app" };
    expect(parseRepositoryKey(repositoryKey(ref))).toEqual(ref);
    expect(parseRepositoryKey("nonsense")).toBeNull();
    expect(actionsStatusLabel("failure", mSource)).toBe("Failed");
  });
});

describe("actionsRunSubtitle", () => {
  const base = {
    workflowName: "CI",
    runNumber: 42,
    headSha: "0123456789abcdef",
    actor: "renan",
  } as const;
  it("describes a push and a pull request like GitHub", () => {
    expect(actionsRunSubtitle({ ...base, event: "push" } as never, mSource)).toBe(
      "CI #42: Commit 0123456 pushed by renan",
    );
    expect(
      actionsRunSubtitle({ ...base, event: "pull_request", actor: null } as never, mSource),
    ).toBe("CI #42: Pull request updated by GitHub (0123456)");
  });
});
