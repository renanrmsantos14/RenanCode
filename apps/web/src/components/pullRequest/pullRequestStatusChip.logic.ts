import type { PullRequestCheck, PullRequestDetail } from "@t3tools/contracts";

import { pullRequestChecksState } from "./pullRequestPresentation";

export type PullRequestChipTone = "passing" | "failing" | "running" | "merged" | "closed" | "idle";

export function pullRequestChipTone(
  detail: Pick<PullRequestDetail, "state" | "checks">,
): PullRequestChipTone {
  if (detail.state === "merged") return "merged";
  if (detail.state === "closed") return "closed";
  switch (pullRequestChecksState(detail.checks)) {
    case "passing":
      return "passing";
    case "failing":
      return "failing";
    case "pending":
      return "running";
    case null:
      return "idle";
  }
}

export function pullRequestChipCounts(checks: ReadonlyArray<PullRequestCheck>) {
  const real = checks.filter((check) => check.placeholder !== true);
  return {
    passed: real.filter((check) => check.status === "success").length,
    total: real.length,
  };
}

/** A merge into `main` publishes a release in this fork, so it asks first. */
export function mergeNeedsConfirmation(baseBranch: string): boolean {
  return baseBranch === "main";
}
