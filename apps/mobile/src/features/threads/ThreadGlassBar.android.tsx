import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AndroidAnchoredMenu } from "../../components/ui/AndroidAnchoredMenu.android";
import { AndroidOverflowMenu } from "../../components/ui/AndroidScreenHeader.android";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { IconButton } from "../../components/ui/IconButton";
import {
  menuActionsFromAppBarItems,
  selectAppBarMenuItem,
} from "../../components/ui/menuActionItems";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { pullRequestChecksStatus } from "../pull-requests/pullRequestStatus";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useThreadGlassBarLayout } from "./thread-floating-header";
import type { ThreadGlassBarProps } from "./ThreadGlassBar.types";

const ICON_TINT = "accent-foreground";

/** The thread's bar as glass over the chat: back, the title pill, then Git and ⋮ in one capsule. */
export function ThreadGlassBar(props: ThreadGlassBarProps) {
  const gt = useGT();
  const { height, top, inset } = useThreadGlassBarLayout();
  const checks = props.checks ? pullRequestChecksStatus(props.checks) : null;
  const shape = { height, borderRadius: height / 2 };
  const canvas = useAppearancePreferences().themeVariables["--color-thread-canvas"];
  const { gitMenu } = props;
  const hasOverflow = props.overflowActions.length > 0 || props.overflowMenus.length > 0;

  return (
    <>
      <NativeStackScreenOptions options={{ headerShown: false, title: props.title }} />
      {/* The chat scrolls under the status bar, so it fades out before reaching it.
          A class gradient with opacity stops did not draw on Android, so the colors are explicit. */}
      <View
        pointerEvents="none"
        className="absolute inset-x-0 top-0"
        style={{
          height: inset,
          experimental_backgroundImage: `linear-gradient(to bottom, ${themeColorWithAlpha(canvas, 0.95)} 0%, ${themeColorWithAlpha(canvas, 0.6)} 45%, ${themeColorWithAlpha(canvas, 0)} 100%)`,
        }}
      />
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0 top-0 flex-row items-center gap-2 px-3"
        style={{ paddingTop: top }}
      >
        <GlassSurface className="items-center justify-center" style={[shape, { width: height }]}>
          <IconButton
            accessibilityLabel={gt`Navigate up`}
            icon="arrow.left"
            tintColorClassName={ICON_TINT}
            onPress={props.onBack}
          />
        </GlassSurface>
        <GlassSurface
          accessible
          accessibilityRole="header"
          accessibilityLabel={[props.title, props.spokenSubtitle].filter(Boolean).join(", ")}
          className="flex-1 justify-center px-4"
          style={shape}
        >
          <AppText textRole="footnote" numberOfLines={1} className="font-t3-medium">
            {props.title}
          </AppText>
          {props.subtitle ? (
            <View className="flex-row items-center gap-1">
              <AppText
                textRole="caption"
                numberOfLines={1}
                className="shrink text-foreground-muted"
              >
                {props.subtitle}
              </AppText>
              {checks ? (
                <SymbolView name={checks.icon} size={12} tintColorClassName={checks.tint} />
              ) : null}
            </View>
          ) : null}
        </GlassSurface>
        {gitMenu || hasOverflow ? (
          <GlassSurface className="flex-row items-center px-0.5" style={shape}>
            {gitMenu ? (
              <AndroidAnchoredMenu
                actions={menuActionsFromAppBarItems(gitMenu.items)}
                title={gitMenu.status ?? gitMenu.title}
                onPressAction={({ nativeEvent }) =>
                  selectAppBarMenuItem(gitMenu.items, nativeEvent.event)
                }
              >
                {(open) => (
                  <>
                    <IconButton
                      accessibilityLabel={gitMenu.title}
                      icon={gitMenu.icon}
                      tintColorClassName={ICON_TINT}
                      onPress={open}
                    />
                    {checks ? (
                      <View pointerEvents="none" className="absolute right-2 top-2">
                        <SymbolView name="circle.fill" size={9} tintColorClassName={checks.tint} />
                      </View>
                    ) : null}
                  </>
                )}
              </AndroidAnchoredMenu>
            ) : null}
            <AndroidOverflowMenu
              actions={props.overflowActions}
              menus={props.overflowMenus}
              tintColorClassName={ICON_TINT}
            />
          </GlassSurface>
        ) : null}
      </View>
    </>
  );
}
