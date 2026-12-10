import { use, useCallback, useId, useRef, useState, type ComponentProps } from "react";
import {
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassTarget } from "../../components/ui/NativeGlass";
import { ScrollComposeButton } from "../../components/ScrollComposeButton.android";
import {
  androidHomeFabPosition,
  type AndroidHomeFabLayout as SharedAndroidHomeFabLayout,
} from "./AndroidHomeFab.shared";
import { MOTION_ENTER, MOTION_EXIT } from "../../lib/motion";
import { useWorkspaceState } from "../../state/workspace";
import { FabScrollContext, FabSuppressionContext, FabTopContext } from "./FabScrollContext";
import { updateFabScroll } from "./fab-scroll";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsComposePosition,
  floatingTabsMetrics,
} from "../layout/workspace/floating-workspace-tabs";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";

export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const fabGlassTarget = useId();
  const insets = useSafeAreaInsets();
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  const { state } = useWorkspaceState();
  const [expanded, setExpanded] = useState(true);
  const { scale, fabSize } = useAndroidControlSizing();
  const enabledTabs = useEnabledNavigationTabs();
  const floatingWidth = props.paneWidth ?? layoutWidth;
  const barWidth =
    floatingWidth === null ? undefined : floatingTabsBarWidth(floatingWidth, insets.left);
  const size = floatingTabsEnabled
    ? floatingTabsMetrics(enabledTabs.length + 1, scale, fabSize, barWidth).height
    : fabSize;
  const workspace = useWorkspaceTabControls();
  const keyboardVisible = useSoftKeyboardShowing();
  const scrollState = useRef({ anchor: 0, expanded: true });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      scrollState.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    if (next.expanded !== scrollState.current.expanded) setExpanded(next.expanded);
    scrollState.current = next;
  };

  const parentAcquireSuppression = use(FabSuppressionContext);
  const [suppressedCount, setSuppressedCount] = useState(0);
  const acquireSuppression = useCallback(() => {
    let released = false;
    setSuppressedCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setSuppressedCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const suppressionContext = props.disabled ? parentAcquireSuppression : acquireSuppression;

  const active = !props.disabled;
  const fabActive =
    active &&
    suppressedCount === 0 &&
    (!props.sidebar || floatingTabsEnabled) &&
    state.hasConnections;
  const showFab = fabActive && !keyboardVisible && floatingWidth !== null;
  const fabPosition = androidHomeFabPosition(insets.bottom, props.sidebar);
  const bottomClearance = floatingTabsEnabled
    ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + size
    : Math.max(workspace?.bottomClearance ?? 0, fabPosition.bottom + size + 16);
  const context =
    active && (floatingTabsEnabled || fabActive) && workspace
      ? { ...workspace, bottomClearance }
      : workspace;
  // Floating navigation already reports its row, FAB included, through bottomClearance.
  const fabTop = fabActive && !floatingTabsEnabled ? fabPosition.bottom + size : undefined;
  const contentInsets =
    active && props.reserveSafeAreaBottom
      ? floatingTabsEnabled
        ? { ...insets, bottom: bottomClearance }
        : fabActive
          ? { ...insets, bottom: Math.max(insets.bottom, fabPosition.bottom + size) }
          : insets
      : insets;

  // Remount only the FAB when its font or pane changes to clear the cached expanded width.
  // Floating navigation shares this row; Material split views put New thread in the rail.
  const content = (
    <SafeAreaInsetsContext value={contentInsets}>{props.children}</SafeAreaInsetsContext>
  );
  return (
    <View className="flex-1" onLayout={(event) => setLayoutWidth(event.nativeEvent.layout.width)}>
      <WorkspaceTabsContext value={context}>
        <FabScrollContext value={onScroll}>
          <FabTopContext value={fabTop}>
            <FabSuppressionContext value={suppressionContext}>
              {/* The FAB glass cannot sit inside the target it reads, so it is this target's sibling. */}
              {floatingTabsEnabled ? (
                <GlassTarget targetId={fabGlassTarget} style={{ flex: 1 }}>
                  {content}
                </GlassTarget>
              ) : (
                content
              )}
            </FabSuppressionContext>
          </FabTopContext>
        </FabScrollContext>
      </WorkspaceTabsContext>
      {showFab ? (
        // Fades by its own key, so remounting the button for font or width changes does not replay it.
        <Animated.View
          key="fab"
          className="absolute inset-0"
          pointerEvents="box-none"
          entering={MOTION_ENTER}
          exiting={MOTION_EXIT}
        >
          <ScrollComposeButton
            key={`${appearance.baseFontSize}:${fontScale}:${floatingWidth}`}
            size={size}
            expanded={floatingTabsEnabled ? false : expanded}
            onPress={props.onStartNewTask}
            className="absolute"
            glassTarget={floatingTabsEnabled ? fabGlassTarget : undefined}
            style={
              floatingTabsEnabled
                ? floatingTabsComposePosition(insets.bottom, size, props.paneWidth)
                : fabPosition
            }
          />
        </Animated.View>
      ) : null}
    </View>
  );
}
