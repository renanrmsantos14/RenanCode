import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  resolveSelectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps pull requests and issues out of the tab bar", () => {
    const hidden = effectiveHiddenNavigationTabs(undefined, "threads", "pullRequests");
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "usage"]);
    expect(visibleNavigationTabs(["pullRequests", "usage", "issues", "threads"], hidden)).toEqual([
      "usage",
      "threads",
    ]);
  });

  it("falls back to Threads when a pull request or issue page selects its old tab", () => {
    expect(resolveSelectedNavigationTab(undefined, [], "pullRequests")).toBe("threads");
    expect(resolveSelectedNavigationTab(undefined, [], "issues")).toBe("threads");
  });
});
