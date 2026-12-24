import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { SubagentStatusDot } from "./SubagentStatusDot";
import type { ThreadListSubagentGroupItem, ThreadListSubsessionsToggleItem } from "./threadList";

type Pane = "screen" | "sidebar";

function Chevron(props: { readonly expanded: boolean; readonly pane: Pane }) {
  return (
    <SymbolView
      name="chevron.down"
      size={12}
      tintColorClassName={
        props.pane === "sidebar" ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
      }
      type="monochrome"
      style={{ transform: [{ rotate: props.expanded ? "0deg" : "-90deg" }] }}
    />
  );
}

/** The row under a parent thread that opens and closes its subsessions. */
export const ThreadListSubsessionsToggleRow = memo(function ThreadListSubsessionsToggleRow(props: {
  readonly item: ThreadListSubsessionsToggleItem;
  readonly pane?: Pane;
  readonly onToggle: (item: ThreadListSubsessionsToggleItem) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const pane = props.pane ?? "screen";
  const mutedText = pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <Pressable
      accessibilityLabel={item.expanded ? gt`Hide subsessions` : gt`Show subsessions`}
      accessibilityRole="button"
      accessibilityState={{ expanded: item.expanded }}
      className={cn(
        "min-h-8 flex-row items-center gap-2",
        pane === "sidebar" ? "pl-6 pr-3" : "pl-8 pr-5",
      )}
      onPress={() => props.onToggle(item)}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Chevron expanded={item.expanded} pane={pane} />
      <Text className={cn("min-w-0 text-xs font-t3-medium", mutedText)} numberOfLines={1}>
        {gt`Subsessions`}
      </Text>
      <Text className={cn("shrink-0 text-xs tabular-nums", mutedText)}>{item.count}</Text>
      {item.running > 0 ? <SubagentStatusDot tone="working" /> : null}
    </Pressable>
  );
});

/** "Subagents · N" under an expanded parent: provider-native agents it started. */
export const ThreadListSubagentGroupRow = memo(function ThreadListSubagentGroupRow(props: {
  readonly item: ThreadListSubagentGroupItem;
  readonly pane?: Pane;
  readonly onToggle: (item: ThreadListSubagentGroupItem) => void;
  readonly onOpenSubagent: (item: ThreadListSubagentGroupItem, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const pane = props.pane ?? "screen";
  const count = item.subagents.length;
  const { running } = item;
  const mutedText = pane === "sidebar" ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const strongText = pane === "sidebar" ? "text-drawer-foreground" : "text-foreground";
  const label =
    running > 0
      ? gt`${plural(
          { count },
          {
            one: part`Subagents · ${{ count }} · ${{ running }} running`,
            other: part`Subagents · ${{ count }} · ${{ running }} running`,
          },
        )}`
      : gt`${plural(
          { count },
          {
            one: part`Subagents · ${{ count }}`,
            other: part`Subagents · ${{ count }}`,
          },
        )}`;
  return (
    <View>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ expanded: item.expanded }}
        className={cn(
          "min-h-8 flex-row items-center gap-2",
          pane === "sidebar" ? "pl-6 pr-3" : "pl-8 pr-5",
        )}
        onPress={() => props.onToggle(item)}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Chevron expanded={item.expanded} pane={pane} />
        <Text className={cn("min-w-0 flex-1 text-xs font-t3-medium", mutedText)} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
      {item.expanded
        ? item.subagents.map((shell) => (
            <Pressable
              key={shell.id}
              accessibilityRole="button"
              className={cn(
                "min-h-9 flex-row items-center gap-2",
                pane === "sidebar" ? "pl-11 pr-3" : "pl-14 pr-5",
              )}
              onPress={() => props.onOpenSubagent(item, shell.id)}
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <SubagentStatusDot tone={isSubagentShellActive(shell) ? "working" : "completed"} />
              <Text className={cn("min-w-0 flex-1 text-sm", strongText)} numberOfLines={1}>
                {shell.title}
              </Text>
            </Pressable>
          ))
        : null}
    </View>
  );
});
