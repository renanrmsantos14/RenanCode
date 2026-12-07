import {
  NAVIGATION_TAB_LABELS,
  selectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";
import { requireNativeView } from "expo";
import { BlurTargetView, BlurView } from "expo-blur";
import type { ComponentRef, ReactNode, RefObject } from "react";
import { msg, useGT, useMessages } from "gt-react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import {
  Keyboard,
  Platform,
  StyleSheet,
  processColor,
  useWindowDimensions,
  View,
  type NativeSyntheticEvent,
  type ViewProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { useToolbarLayout } from "../../../components/ui/useToolbarLayout";
import { rootNavigationRef } from "../../../lib/rootNavigation";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import {
  androidFloatingGlassColors,
  androidWorkspaceNavigationColors,
} from "./android-workspace-navigation-colors";
import {
  androidWorkspaceTabNavigationState,
  type AndroidWorkspaceNavigationTab,
} from "./android-workspace-tabs";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { useSoftKeyboardShowing } from "../../keyboard/useSoftKeyboardShowing";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useAndroidWorkspaceRoot } from "./AndroidWorkspaceTabsProvider";
import { useNavigationTabOrder, useHiddenNavigationTabs } from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { FLOATING_TABS, floatingTabsMetrics } from "./floating-workspace-tabs";

// Matches RAIL_WIDTH in the native rail.
export const ANDROID_WORKSPACE_RAIL_WIDTH = 72;

interface NativeNavigationProps extends ViewProps {
  readonly rail: boolean;
  readonly floating: boolean;
  readonly tabs: readonly string[];
  readonly tabTitles: Readonly<Record<string, string>>;
  readonly expandedTabTitles: Readonly<Record<string, string>>;
  readonly newThreadTitle: string;
  readonly selectedTab: AndroidWorkspaceNavigationTab;
  readonly dark: boolean;
  readonly textScale: number;
  readonly newEnabled: boolean;
  readonly safeAreaTop: number;
  readonly safeAreaBottom: number;
  readonly headerHeight: number;
  readonly containerColor: number;
  readonly selectedColor: number;
  readonly indicatorColor: number;
  readonly unselectedColor: number;
  readonly actionColor: number;
  readonly actionContentColor: number;
  readonly onTabSelected: (
    event: NativeSyntheticEvent<{ readonly tab: AndroidWorkspaceNavigationTab }>,
  ) => void;
  readonly onNewThread: () => void;
  readonly onOverlayChange: (event: NativeSyntheticEvent<{ readonly overlay: boolean }>) => void;
}

const TAB_TITLES = {
  ...NAVIGATION_TAB_LABELS,
  threads: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  settings: msg("Settings"),
};

const NativeNavigation = requireNativeView<NativeNavigationProps>("T3WorkspaceNavigation");

function nativeColor(value: string) {
  const color = processColor(value);
  return typeof color === "number" ? color : 0;
}

export function AndroidWorkspaceNavigation(props: {
  /** Content the floating pill blurs behind it; without one it uses a solid translucent fill. */
  readonly blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  readonly onNewThread: () => void;
  readonly rail?: boolean;
  readonly floating?: boolean;
  readonly fillWidth?: boolean;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
  /** The rail needs the whole workspace while it widens over the list. */
  readonly onOverlayChange?: (overlay: boolean) => void;
}) {
  const workspace = useWorkspaceTabs()!;
  const gt = useGT();
  const m = useMessages();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const root = useAndroidWorkspaceRoot();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const toolbar = useToolbarLayout();
  const connectionState = useWorkspaceConnectionState();
  const keyboardVisible = useSoftKeyboardShowing();
  const { layout } = useAdaptiveWorkspaceLayout();
  const { themeAppearance, themeVariables: colors } = useAppearancePreferences();
  const { scale, fabSize } = useAndroidControlSizing();
  const window = useWindowDimensions();
  const rail = Boolean(props.rail);
  const floating = !rail && Boolean(props.floating);
  const tabs = [...visibleNavigationTabs(order, hidden, rail ? 5 : 4), "settings" as const];
  const glass = floating ? androidFloatingGlassColors(colors) : null;
  // Real blur needs RenderEffect (Android 12); older devices get the solid fallback.
  const blurTarget = Number(Platform.Version) >= 31 ? props.blurTarget : undefined;
  const { containerColor, indicatorColor, selectedColor, unselectedColor } =
    glass ?? androidWorkspaceNavigationColors(colors, rail);
  const selectedTab = selectedNavigationTab(
    order,
    workspace.state.selectedTab,
    root?.settingsOpen ?? false,
    hidden,
    rail ? 5 : 4,
  );
  // FloatingWorkspaceTabs starts the bar at the left inset, so a cutout narrows the room.
  const barWidth =
    (props.paneWidth ?? window.width) -
    (Math.max(insets.left, FLOATING_TABS.edge) - FLOATING_TABS.edge);
  // Mirrors AndroidHomeFab: New thread only floats beside the pill over the thread list.
  const besideFab = selectedTab === "threads" && connectionState.hasConnections;
  const metrics = floatingTabsMetrics(
    tabs.length,
    scale,
    fabSize,
    barWidth,
    props.fillWidth,
    besideFab,
  );
  if (!rail && keyboardVisible) return null;

  return (
    <View
      style={
        // The rail draws its own surface and pads the system bars; while open it spans the
        // workspace, so the rest of it must stay transparent.
        rail
          ? { flex: 1 }
          : floating
            ? undefined
            : { backgroundColor: containerColor, paddingBottom: insets.bottom }
      }
    >
      {glass ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            inset: FLOATING_TABS.shadow,
            borderRadius: metrics.height / 2,
            overflow: "hidden",
          }}
        >
          {blurTarget ? (
            <BlurView
              blurTarget={blurTarget}
              blurMethod="dimezisBlurViewSdk31Plus"
              // expo-blur ties the tint alpha to intensity and the radius to intensity / reduction,
              // so a low intensity keeps the wash light while ~0.7 still blurs ~29 raw pixels.
              intensity={20}
              blurReductionFactor={0.7}
              tint={glass.blurTint}
              style={[StyleSheet.absoluteFill, { borderRadius: metrics.height / 2 }]}
            />
          ) : null}
          {/* Last, so the edge highlight sits above the blur. */}
          <View
            style={[
              StyleSheet.absoluteFill,
              {
                backgroundColor: blurTarget ? glass.tint : glass.fallback,
                borderRadius: metrics.height / 2,
                borderWidth: StyleSheet.hairlineWidth * 2,
                borderColor: glass.border,
              },
            ]}
          />
        </View>
      ) : null}
      <NativeNavigation
        rail={rail}
        floating={floating}
        tabs={tabs}
        tabTitles={Object.fromEntries(tabs.map((tab) => [tab, m(TAB_TITLES[tab])]))}
        expandedTabTitles={{ pullRequests: gt`Pull requests` }}
        newThreadTitle={gt`New thread`}
        selectedTab={selectedTab}
        dark={themeAppearance === "dark"}
        textScale={scale}
        newEnabled={connectionState.hasConnections}
        safeAreaTop={toolbar.paddingTop}
        safeAreaBottom={insets.bottom}
        headerHeight={toolbar.height}
        containerColor={nativeColor(containerColor)}
        selectedColor={nativeColor(selectedColor)}
        indicatorColor={nativeColor(indicatorColor)}
        unselectedColor={nativeColor(unselectedColor)}
        actionColor={nativeColor(colors["--color-primary"])}
        actionContentColor={nativeColor(colors["--color-primary-foreground"])}
        onTabSelected={(event) => {
          Keyboard.dismiss();
          const tab = event.nativeEvent.tab;
          if (tab !== "settings") workspace.dispatch({ type: "select", tab });
          // Reset the root stack even when a nested settings navigator has focus.
          // The provider renders inside the root stack's layout, so the container's root state is
          // that stack's current state.
          const rootState = rootNavigationRef.getRootState();
          // Between list tabs over Home alone the reset changes nothing, but its new state object
          // still re-renders every screen that reads focus.
          const alreadyHome =
            tab !== "settings" &&
            rootState?.routes.length === 1 &&
            rootState.routes[0]?.name === "Home";
          if (root && rootState && !alreadyHome) {
            navigation.dispatch({
              ...CommonActions.reset(
                androidWorkspaceTabNavigationState(rootState, tab, layout.usesSplitView),
              ),
              target: root.key,
            });
          }
          props.onSelect?.();
        }}
        onNewThread={() => {
          Keyboard.dismiss();
          props.onNewThread();
        }}
        onOverlayChange={(event) => props.onOverlayChange?.(event.nativeEvent.overlay)}
        style={
          rail
            ? { flex: 1 }
            : floating
              ? {
                  width: metrics.pill + 2 * FLOATING_TABS.shadow,
                  height: metrics.height + 2 * FLOATING_TABS.shadow,
                }
              : { height: 80 * Math.max(1, scale) }
        }
      />
    </View>
  );
}

export function FloatingWorkspaceTabs(props: {
  readonly blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  readonly fillWidth?: boolean;
  readonly onNewThread: () => void;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: Math.max(insets.left, FLOATING_TABS.edge) - FLOATING_TABS.shadow,
        right: 0,
        bottom: insets.bottom + FLOATING_TABS.bottom - FLOATING_TABS.shadow,
        alignItems: "flex-start",
      }}
    >
      <AndroidWorkspaceNavigation {...props} floating />
    </View>
  );
}

// Wraps what the glass pill blurs. A target must not come and go with the split view or the
// settings page, or crossing either would remount everything inside it.
export function GlassBlurTarget({
  target,
  children,
}: {
  readonly target: RefObject<ComponentRef<typeof View> | null> | null;
  readonly children: ReactNode;
}) {
  if (target === null || Number(Platform.Version) < 31) return children;
  return (
    <BlurTargetView ref={target} style={{ flex: 1 }} collapsable={false}>
      {children}
    </BlurTargetView>
  );
}
