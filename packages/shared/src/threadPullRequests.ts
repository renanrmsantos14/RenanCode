import type {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";

import { parseUrl } from "./url.ts";

/** Tombstones prevent sync from re-adding hidden members. */
export function visibleThreadPullRequests(
  links: ReadonlyArray<ThreadPullRequestLink>,
): ReadonlyArray<ThreadPullRequestLink> {
  const isVisible = (link: ThreadPullRequestLink) => link.source !== "stack-dismissed";
  // Keep the caller's array when nothing is dismissed, so memoized consumers stay stable.
  return links.every(isVisible) ? links : links.filter(isVisible);
}

/**
 * Where a pull request stands on its way to the base branch and past it. `failed` covers failing
 * checks, merge conflicts and failing checks on the merge commit (a deploy, often), by `reason`.
 */
export type ThreadPullRequestDelivery =
  | {
      readonly stage: "failed";
      readonly reason: "checks" | "conflict" | "merge-checks";
      readonly link: ThreadPullRequestLink;
    }
  | {
      readonly stage: "ready" | "checks" | "merge-checks" | "delivered" | "closed";
      readonly link: ThreadPullRequestLink;
    };

/** Most urgent first: what needs the user, then what is still running, then what is done. */
const DELIVERY_STAGE_ORDER: ReadonlyArray<ThreadPullRequestDelivery["stage"]> = [
  "failed",
  "ready",
  "checks",
  "merge-checks",
  "delivered",
  "closed",
];

/** One pull request's delivery, or null before its first read. */
export function threadPullRequestLinkDelivery(
  link: ThreadPullRequestLink,
): ThreadPullRequestDelivery | null {
  const snapshot = link.snapshot;
  if (snapshot === null) return null;
  switch (snapshot.state) {
    case "open":
      if (snapshot.mergeability === "conflicting") {
        return { stage: "failed", reason: "conflict", link };
      }
      if (snapshot.checksState === "failing") return { stage: "failed", reason: "checks", link };
      return { stage: snapshot.checksState === "pending" ? "checks" : "ready", link };
    case "merged":
      if (snapshot.mergeCommitChecksState === "failing") {
        return { stage: "failed", reason: "merge-checks", link };
      }
      return {
        stage: snapshot.mergeCommitChecksState === "pending" ? "merge-checks" : "delivered",
        link,
      };
    case "closed":
      return { stage: "closed", link };
  }
}

/** The most urgent delivery among a thread's pull requests, or null when none has been read. */
export function threadPullRequestDelivery(
  links: ReadonlyArray<ThreadPullRequestLink> | undefined,
): ThreadPullRequestDelivery | null {
  let urgent: ThreadPullRequestDelivery | null = null;
  for (const link of visibleThreadPullRequests(links ?? [])) {
    const delivery = threadPullRequestLinkDelivery(link);
    if (
      delivery !== null &&
      (urgent === null ||
        DELIVERY_STAGE_ORDER.indexOf(delivery.stage) < DELIVERY_STAGE_ORDER.indexOf(urgent.stage))
    ) {
      urgent = delivery;
    }
  }
  return urgent;
}

/**
 * The delivery a thread row shows in place of its agent's status. An idle or waiting agent defers
 * to its pull request; a working one only to checks it is likely waiting on.
 */
export function threadPullRequestDeliveryForStatus(
  links: ReadonlyArray<ThreadPullRequestLink> | undefined,
  status: string,
): ThreadPullRequestDelivery | null {
  if (status !== "ready" && status !== "waiting" && status !== "working") return null;
  const delivery = threadPullRequestDelivery(links);
  if (status !== "working") return delivery;
  return delivery?.stage === "checks" || delivery?.stage === "merge-checks" ? delivery : null;
}

export function threadPullRequestUpdatedAtMs(link: ThreadPullRequestLink): number {
  const value = link.snapshot?.updatedAt ?? link.linkedAt;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

export interface ThreadSearchPullRequest {
  readonly number: number;
  readonly title: string | null;
  /** `owner/repo#123` and the pull request URL, matched only by a whole query. */
  readonly references: ReadonlyArray<string>;
}

const SEARCHED_PULL_REQUEST_TITLES = 3;

/** Pull requests thread search matches by number, title, and reference. */
export function threadSearchPullRequests(thread: {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
}): ThreadSearchPullRequest[] {
  const entry = (
    link: Pick<ThreadLinkedPullRequest, "number" | "repository" | "url">,
    title: string | null,
  ): ThreadSearchPullRequest => ({
    number: link.number,
    title,
    references: [`${link.repository}#${link.number}`, link.url],
  });
  const branch = thread.branchPullRequest ? [entry(thread.branchPullRequest, null)] : [];
  if (thread.pullRequests !== undefined && thread.pullRequests.length > 0) {
    // Every pull request matches by number and link, but only the newest few
    // by title: a triage thread linked to dozens would match almost any word.
    const newestFirst = visibleThreadPullRequests(thread.pullRequests)
      .map((link, index) => ({ link, index, updatedAt: threadPullRequestUpdatedAtMs(link) }))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.index - right.index);
    // The synced link carries the title, so the same PR from the branch would only shadow it.
    // Match by identity, since a link can be a comment or files-tab URL; only the URL names the
    // host, and another forge can share the repository path and number.
    const branchPullRequest = thread.branchPullRequest;
    const branchHost = branchPullRequest && parseUrl(branchPullRequest.url)?.host;
    const branchLink =
      branchPullRequest && branchHost
        ? thread.pullRequests.find(
            (link) =>
              link.number === branchPullRequest.number &&
              link.repository.toLowerCase() === branchPullRequest.repository.toLowerCase() &&
              parseUrl(link.url)?.host === branchHost,
          )
        : undefined;
    return (branchLink ? [] : branch).concat(
      newestFirst.map(({ link }, index) => {
        const title = index < SEARCHED_PULL_REQUEST_TITLES ? link.snapshot?.title : null;
        const result = entry(link, title ?? null);
        return branchPullRequest && link === branchLink && link.url !== branchPullRequest.url
          ? { ...result, references: [...result.references, branchPullRequest.url] }
          : result;
      }),
    );
  }
  return thread.linkedPullRequest ? branch.concat(entry(thread.linkedPullRequest, null)) : branch;
}

export function threadPullRequestSearchTerms(thread: {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
}): string[] {
  return threadSearchPullRequests(thread).flatMap((pullRequest) => [
    `#${pullRequest.number}`,
    ...pullRequest.references,
    ...(pullRequest.title ? [pullRequest.title] : []),
  ]);
}
