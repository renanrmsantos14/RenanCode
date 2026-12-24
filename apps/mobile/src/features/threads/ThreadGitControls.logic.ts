import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  linkedPullRequestMenuIcon as resolveLinkedPullRequestMenuIcon,
  linkedPullRequestMenuTitle,
  MAX_LINKED_PR_SUBTITLE_LENGTH,
  resolveThreadCurrentPullRequestLink,
  truncateEnd,
} from "@t3tools/client-runtime/thread-pull-requests";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { mSource, msg, part, plural } from "gt-react-native";

import type { AppSymbolName, SFSymbol } from "../../components/ui/AppSymbol";
import type { MessageResolver } from "../../i18n/messages";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";

export function linkedPullRequestMenuIcon(
  link: ThreadPullRequestLink,
): Extract<AppSymbolName, SFSymbol> {
  return resolveLinkedPullRequestMenuIcon(link);
}

export function linkedPullRequestMenuSubtitle(
  link: ThreadPullRequestLink,
  resolve: MessageResolver = mSource,
): string {
  if (link.snapshot === null) {
    return resolve(msg("Waiting for host state"));
  }
  return truncateEnd(
    `${pullRequestStatus(link.snapshot, resolve).label} · ${link.snapshot.title}`,
    MAX_LINKED_PR_SUBTITLE_LENGTH,
  );
}

/** The thread bar's pull request: its label, and the parts a glass bar draws apart. */
export function threadHeaderPullRequest(
  links: ReadonlyArray<ThreadPullRequestLink>,
  resolve: MessageResolver = mSource,
) {
  const link = resolveThreadCurrentPullRequestLink(links);
  const snapshot = link?.snapshot;
  return {
    label: threadHeaderPullRequestLabel(links, resolve),
    title: link ? linkedPullRequestMenuTitle(link) : null,
    checks: snapshot?.state === "open" ? (snapshot.checksState ?? null) : null,
  };
}

/** The thread bar's pull request part: the one its list row names, with its checks while open. */
export function threadHeaderPullRequestLabel(
  links: ReadonlyArray<ThreadPullRequestLink>,
  resolve: MessageResolver = mSource,
): string | null {
  const link = resolveThreadCurrentPullRequestLink(links);
  if (link === null) return null;
  const title = linkedPullRequestMenuTitle(link);
  const snapshot = link.snapshot;
  if (snapshot === null) return title;
  const checks = snapshot.state === "open" ? snapshot.checksState : null;
  const status = checks
    ? resolve(
        {
          passing: msg("Checks passing"),
          failing: msg("Checks failing"),
          pending: msg("Checks pending"),
        }[checks],
      )
    : pullRequestStatus(snapshot, resolve).label;
  return `${title} · ${status}`;
}

export function compactMenuStatus(
  gitStatus: VcsStatusResult | null,
  resolve: MessageResolver = mSource,
): string {
  if (!gitStatus) {
    return resolve(msg("Checking status"));
  }
  if (!gitStatus.isRepo) {
    return resolve(msg("Not a repo"));
  }

  const parts: string[] = [];
  if (gitStatus.hasWorkingTreeChanges) {
    const fileCount = gitStatus.workingTree.fileCount ?? gitStatus.workingTree.files.length;
    parts.push(
      resolve(
        msg`${plural(
          { count: fileCount },
          {
            one: part`${{ count: fileCount }} changed`,
            other: part`${{ count: fileCount }} changed`,
          },
        )}`,
      ),
    );
  } else if (gitStatus.aheadCount === 0 && gitStatus.behindCount === 0) {
    parts.push(resolve(msg({ context: "git working tree has no changes" })`Clean`));
  }
  if (gitStatus.aheadCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.aheadCount },
          {
            one: part`${{ count: gitStatus.aheadCount }} ahead`,
            other: part`${{ count: gitStatus.aheadCount }} ahead`,
          },
        )}`,
      ),
    );
  }
  if (gitStatus.behindCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.behindCount },
          {
            one: part`${{ count: gitStatus.behindCount }} behind`,
            other: part`${{ count: gitStatus.behindCount }} behind`,
          },
        )}`,
      ),
    );
  }
  if (gitStatus.pr?.state === "open") {
    const { shortLabel } = sourceControlClients.get(
      gitStatus.sourceControlProvider?.kind,
    ).changeRequest;
    parts.push(`${shortLabel} #${gitStatus.pr.number}`);
  }

  return parts.join(" · ");
}
