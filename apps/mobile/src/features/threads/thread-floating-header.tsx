import { createContext, use, type ReactNode } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";

export const ThreadFloatingHeaderContext = createContext<ReactNode>(null);

/** One UI on a phone: the thread's bar floats over the chat as glass instead of sitting above it. */
export function useThreadHeaderCanFloat(): boolean {
  const { layout } = useAdaptiveWorkspaceLayout();
  return useAndroidFloatingTabs() && !layout.usesSplitView;
}

/** The glass bar's geometry, shared with the feed that has to start below it. */
export function useThreadGlassBarLayout() {
  const insets = useSafeAreaInsets();
  const title = useScaledTextRole("footnote");
  const subtitle = useScaledTextRole("caption");
  const { fontScale } = useWindowDimensions();
  const height = Math.ceil(Math.max(44, (title.lineHeight + subtitle.lineHeight) * fontScale + 10));
  const top = Math.max(insets.top, 12) + 6;
  return { height, top, inset: top + height + 8 };
}

/** True for the thread's bar while it is drawn floating over the chat. */
export function useThreadHeaderIsFloating(): boolean {
  return use(ThreadFloatingHeaderContext) !== null;
}

/** Where the thread screen draws its floating bar: over the feed, outside the glass target. */
export function ThreadFloatingHeaderSlot() {
  return use(ThreadFloatingHeaderContext);
}
