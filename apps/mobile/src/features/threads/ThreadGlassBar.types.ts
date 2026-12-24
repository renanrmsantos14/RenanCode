import type { PullRequestChecksState } from "@t3tools/contracts/pullRequest";

import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";

export interface ThreadGlassBarProps {
  readonly title: string;
  readonly subtitle: string;
  /** What a screen reader hears for the subtitle, with the checks the bar draws as a mark. */
  readonly spokenSubtitle: string;
  readonly checks: PullRequestChecksState | null;
  readonly onBack: () => void;
  readonly gitMenu: AppBarMenu | null;
  readonly overflowActions: ReadonlyArray<AppBarAction>;
  readonly overflowMenus: ReadonlyArray<AppBarMenu>;
}
