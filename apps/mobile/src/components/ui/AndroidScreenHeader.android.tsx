import { AppActivityIndicator } from "./AppActivityIndicator";
import { Column, Text as NativeText, RNHostView } from "@expo/ui/jetpack-compose";
import { useGT } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { View } from "react-native";

import type { AppBarMenu } from "./AppBar.types";
import type { AppSymbolName } from "./AppSymbol";
import { menuActionsFromAppBarItems, selectAppBarMenuItem } from "./menuActionItems";
import { NativeAppBar } from "./NativeAppBar.android";
import { IconButton } from "./IconButton";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { splitAndroidHeaderActions } from "./headerMenu.android";
import { useScaledTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { useToolbarLayout } from "./useToolbarLayout";
import { useControlTheme } from "./useControlTheme";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";

export interface AndroidHeaderAction {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly selected?: boolean;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly iconScale?: number;
  readonly overflowOnly?: boolean;
}

export function AndroidHeaderIconButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly iconScale?: number;
}) {
  return <IconButton {...props} tintColorClassName="accent-header-foreground" />;
}

const OVERFLOW_ACTION_PREFIX = "overflow-action-";

/** A bar's ⋮ button: each menu as a submenu, then the actions as rows. Nothing to list, no button. */
export function AndroidOverflowMenu(props: {
  readonly actions: ReadonlyArray<AndroidHeaderAction>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly tintColorClassName?: string;
}) {
  const gt = useGT();
  if (props.actions.length === 0 && props.menus.length === 0) return null;
  const select = (id: string) => {
    if (id.startsWith(OVERFLOW_ACTION_PREFIX)) {
      props.actions[Number(id.slice(OVERFLOW_ACTION_PREFIX.length))]?.onPress();
    } else {
      selectAppBarMenuItem(
        props.menus.flatMap((menu) => menu.items),
        id,
      );
    }
  };
  return (
    <AndroidAnchoredMenu
      actions={[
        ...props.menus.map((menu, index) => ({
          id: `overflow-menu-${index}`,
          title: menu.title,
          subactions: menuActionsFromAppBarItems(menu.items),
        })),
        ...props.actions.map((action, index) => ({
          id: `${OVERFLOW_ACTION_PREFIX}${index}`,
          title: action.accessibilityLabel,
          subtitle: action.subtitle,
          state: action.selected ? ("on" as const) : undefined,
          attributes: {
            disabled: Boolean(action.disabled),
            destructive: action.destructive,
          },
        })),
      ]}
      onPressAction={({ nativeEvent }) => select(nativeEvent.event)}
    >
      {(open) => (
        <IconButton
          accessibilityLabel={gt`More actions`}
          icon="ellipsis"
          tintColorClassName={props.tintColorClassName ?? "accent-header-foreground"}
          onPress={open}
        />
      )}
    </AndroidAnchoredMenu>
  );
}

export function AndroidScreenHeader(props: {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly subtitle?: string | null;
  readonly subtitleAccent?: boolean;
  readonly actions?: ReadonlyArray<AndroidHeaderAction>;
  readonly leading?: ReactNode;
  /** Menu buttons. The overflow button follows them, last among the actions. */
  readonly menus?: ReactNode;
  readonly overflowMenus?: ReadonlyArray<AppBarMenu>;
  readonly trailing?: ReactNode;
  readonly onBack?: () => void;
  readonly embedded?: boolean;
  readonly hideBottomBorder?: boolean;
}) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const titleTypography = useScaledTextRole("title");
  const subtitleTypography = useScaledTextRole("label");
  const inFormSheet = use(RoutedFormSheetContext);
  const { paddingTop, paddingBottom } = useToolbarLayout(props.embedded || inFormSheet);
  const [headerWidth, setHeaderWidth] = useState(0);
  const { visibleActions, overflowActions } = splitAndroidHeaderActions(
    props.actions ?? [],
    headerWidth >= 600,
  );
  const overflowMenus = props.overflowMenus ?? [];
  const hasOverflow = overflowActions.length > 0 || overflowMenus.length > 0;

  return (
    <View
      onLayout={(event) => setHeaderWidth(event.nativeEvent.layout.width)}
      className="border-b border-header-border bg-header"
      style={{
        paddingTop,
        paddingBottom,
        borderBottomWidth: props.hideBottomBorder ? 0 : undefined,
      }}
    >
      {inFormSheet ? (
        <View
          pointerEvents="none"
          className="absolute top-1 h-1 w-8 self-center rounded-full bg-header-foreground/40"
        />
      ) : null}
      <NativeAppBar
        navigationIcon={
          props.onBack || props.leading ? (
            <View collapsable={false} className="flex-row items-center">
              {props.onBack ? (
                <IconButton
                  accessibilityLabel={gt`Navigate up`}
                  icon="arrow.left"
                  tintColorClassName="accent-header-foreground"
                  onPress={props.onBack}
                />
              ) : null}

              {props.leading}
            </View>
          ) : undefined
        }
        title={
          props.titleContent ? (
            <RNHostView matchContents={{ vertical: true }}>
              <View collapsable={false}>{props.titleContent}</View>
            </RNHostView>
          ) : !props.subtitle ? (
            <NativeText
              color={colors["--color-header-foreground"]}
              maxLines={1}
              overflow="ellipsis"
              style={titleTypography}
            >
              {props.title}
            </NativeText>
          ) : (
            <Column>
              <NativeText
                color={colors["--color-header-foreground"]}
                maxLines={1}
                overflow="ellipsis"
                style={titleTypography}
              >
                {props.title}
              </NativeText>
              {props.subtitle ? (
                <NativeText
                  color={
                    props.subtitleAccent
                      ? colors["--color-primary-text"]
                      : colors["--color-foreground-muted"]
                  }
                  maxLines={1}
                  overflow="ellipsis"
                  style={subtitleTypography}
                >
                  {props.subtitle}
                </NativeText>
              ) : null}
            </Column>
          )
        }
        actions={
          visibleActions.length > 0 || hasOverflow || props.menus || props.trailing ? (
            <View collapsable={false} className="flex-row items-center">
              {visibleActions.map((action) =>
                action.loading ? (
                  <View
                    key={action.accessibilityLabel}
                    accessibilityLabel={action.accessibilityLabel}
                    className="size-12 items-center justify-center"
                  >
                    <AppActivityIndicator colorClassName="accent-header-foreground" />
                  </View>
                ) : (
                  <AndroidHeaderIconButton
                    key={action.accessibilityLabel}
                    accessibilityLabel={action.accessibilityLabel}
                    disabled={action.disabled}
                    selected={action.selected}
                    icon={action.icon}
                    iconScale={action.iconScale}
                    onPress={action.onPress}
                  />
                ),
              )}
              {props.menus}
              <AndroidOverflowMenu actions={overflowActions} menus={overflowMenus} />
              {props.trailing}
            </View>
          ) : undefined
        }
      />
    </View>
  );
}
