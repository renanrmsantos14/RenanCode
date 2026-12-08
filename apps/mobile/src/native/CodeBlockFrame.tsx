import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../components/ui/AppSymbol";
import * as Dialog from "../components/ui/Dialog";
import { useCopiedFeedback } from "../features/threads/CopyTextButton";
import { tryCopyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { themeColorWithAlpha } from "../lib/mobileTheme";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const headerFontSize = (textStyle: NativeMarkdownTextStyle) => textStyle.fontSize * 0.9 * 0.85;

/**
 * The border and header of a code block drawn in React.
 * The block slot already applies the code block's outer margins.
 */
export function CodeBlockFrame(props: {
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const { textStyle } = props;
  return (
    <View
      style={[
        styles.block,
        {
          backgroundColor: textStyle.codeBlockBackgroundColor,
          borderColor: textStyle.dividerColor,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          { borderBottomColor: themeColorWithAlpha(textStyle.codeColor, 0.2) },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.label,
            {
              color: themeColorWithAlpha(textStyle.codeColor, 0.6),
              fontSize: headerFontSize(textStyle),
            },
          ]}
        >
          {props.label}
        </Text>
        <View style={styles.actions}>{props.actions}</View>
      </View>
      {props.children}
    </View>
  );
}

/**
 * A header button: a 32pt tile in a 40pt touch target that fills while pressed.
 * `active` keeps it filled, as a toggle that is on; `caption` writes a word beside the icon.
 */
export function CodeBlockHeaderButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly active?: boolean;
  readonly caption?: string | null;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const { codeColor } = props.textStyle;
  const emphasized = props.active === true || Boolean(props.caption);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={props.active === undefined ? undefined : { selected: props.active }}
      disabled={props.disabled === true}
      hitSlop={4}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        pressed || emphasized
          ? { backgroundColor: themeColorWithAlpha(codeColor, pressed ? 0.2 : 0.12) }
          : null,
        props.disabled ? styles.disabled : null,
      ]}
    >
      <SymbolView
        name={props.icon}
        size={16}
        tintColor={emphasized ? codeColor : themeColorWithAlpha(codeColor, 0.7)}
        type="monochrome"
      />
      {props.caption ? (
        <Text
          style={[styles.caption, { color: codeColor, fontSize: headerFontSize(props.textStyle) }]}
        >
          {props.caption}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Copies `text`, then shows a check and "Copied" for a moment. */
export function CodeBlockCopyButton(props: {
  readonly text: string;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const gt = useGT();
  const [copied, markCopied] = useCopiedFeedback();
  return (
    <CodeBlockHeaderButton
      icon={
        copied
          ? { ios: "checkmark", android: "check" }
          : { ios: "doc.on.doc", android: "content_copy" }
      }
      label={copied ? gt`Copied` : gt`Copy code`}
      caption={copied ? gt`Copied` : null}
      disabled={props.text.length === 0}
      textStyle={props.textStyle}
      onPress={() => {
        void tryCopyTextWithHaptic(props.text, { target: "code" }).then((written) => {
          if (written) markCopied();
          else Dialog.alert(gt`Could not copy`, gt`Try again.`);
        });
      }}
    />
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    minHeight: 40,
    paddingLeft: 12,
    paddingRight: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flexShrink: 1, fontWeight: "500" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8 },
  button: {
    minWidth: 32,
    height: 32,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 8,
  },
  caption: { fontWeight: "500" },
  disabled: { opacity: 0.4 },
});
