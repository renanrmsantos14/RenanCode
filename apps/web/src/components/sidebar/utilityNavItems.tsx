import { ChartNoAxesColumnIcon, PlayIcon, SettingsIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { useSidebarMobile } from "../ui/sidebar";

export type UtilityNavKey =
  | "settings"
  | "pullRequests"
  | "issues"
  | "actions"
  | "workflows"
  | "scheduledTasks"
  | "usage";

export interface UtilityNavItem {
  readonly key: UtilityNavKey;
  readonly icon: ReactNode;
  readonly label: string;
  /** The route prefix that marks the item as the current page. */
  readonly route: string;
  readonly onClick: () => void;
}

/** The app's utility destinations, in order, already filtered by support and hidden entries. */
export function useUtilityNavItems(): readonly UtilityNavItem[] {
  const navigate = useNavigate();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const go = (navigation: () => Promise<void>) => () => {
    if (isMobile) setOpenMobile(false);
    void navigation();
  };

  const items: UtilityNavItem[] = [
    {
      key: "settings",
      icon: <SettingsIcon />,
      label: gt`Settings`,
      route: "/settings",
      onClick: go(() => navigate({ to: "/settings" })),
    },
  ];
  if (pullRequestsSupported && !hiddenEntries.includes("pullRequests")) {
    items.push({
      key: "pullRequests",
      icon: <PullRequestGlyph.pullRequest />,
      label: gt`Pull requests`,
      route: "/pull-requests",
      onClick: go(() =>
        navigate({ to: "/pull-requests", search: readPullRequestListPreferences() }),
      ),
    });
  }
  if (issuesSupported && !hiddenEntries.includes("issues")) {
    items.push({
      key: "issues",
      icon: <IssueGlyph.issue />,
      label: gt({ context: "sidebar link to the list of issues" })`Issues`,
      route: "/issues",
      onClick: go(() => navigate({ to: "/issues", search: readIssueListPreferences() })),
    });
  }
  if (pullRequestsSupported) {
    items.push({
      key: "actions",
      icon: <PlayIcon />,
      label: gt({ context: "sidebar link to GitHub Actions runs" })`Runs`,
      route: "/actions",
      onClick: go(() => navigate({ to: "/actions" })),
    });
  }
  if (!hiddenEntries.includes("usage")) {
    items.push({
      key: "usage",
      icon: <ChartNoAxesColumnIcon />,
      label: gt`Usage`,
      route: "/usage",
      onClick: go(() => navigate({ to: "/usage" })),
    });
  }
  return items;
}
