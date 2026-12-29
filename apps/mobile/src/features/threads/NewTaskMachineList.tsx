import { newTaskMachines } from "@t3tools/client-runtime/new-task-machines";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useEnvironmentConnection } from "../../state/presentation";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { environmentStatusText } from "../connection/environmentStatusText";
import { MachineWakeButton, useMachineWakeText } from "../connection/MachineWake";

function MachineListRow(props: {
  readonly title: string;
  readonly detail?: string | null;
  readonly accessibilityLabel?: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View className={cn("flex-row items-center rounded-xl", props.selected && "bg-subtle")}>
      <Pressable
        accessibilityLabel={
          props.accessibilityLabel ?? [props.title, props.detail].filter(Boolean).join(", ")
        }
        accessibilityRole="radio"
        accessibilityState={{ checked: props.selected, disabled: props.disabled }}
        className="min-h-12 min-w-0 flex-1 flex-row items-center gap-2 px-3 py-1.5 active:opacity-65"
        disabled={props.disabled}
        onPress={() => {
          void Haptics.selectionAsync();
          props.onPress();
        }}
      >
        {props.leading}
        <View className="min-w-0 flex-1">
          <Text
            className={cn(
              "text-base",
              props.selected ? "text-foreground" : "text-foreground-muted",
            )}
            numberOfLines={1}
          >
            {props.title}
          </Text>
          {props.detail ? (
            <Text className="text-xs text-foreground-muted" numberOfLines={2}>
              {props.detail}
            </Text>
          ) : null}
        </View>
        {props.selected ? (
          <SymbolView name="checkmark" size={16} tintColorClassName="accent-icon" />
        ) : null}
      </Pressable>
      {props.trailing}
    </View>
  );
}

function EnvironmentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { connection } = useEnvironmentConnection(props.environmentId);
  const wakeText = useMachineWakeText(props.environmentId);
  const status = connection ? environmentStatusText(connection, messages) : gt`Offline`;
  return (
    <MachineListRow
      title={props.title}
      detail={wakeText}
      accessibilityLabel={`${props.title}, ${wakeText ?? status}`}
      leading={
        <ConnectionStatusDot state={connection?.phase ?? "offline"} pulse={false} size={6} />
      }
      trailing={<MachineWakeButton environmentId={props.environmentId} label={props.title} />}
      selected={props.selected}
      disabled={props.disabled}
      onPress={props.onPress}
    />
  );
}

/** Where a new task runs, picked in place; the full picker holds pins and connection details. */
export function NewTaskMachineList(props: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
  }>;
  readonly selection: "automatic" | "claude-cloud" | "machine";
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly automaticOffered: boolean;
  /** What Automatic resolved to, while it is selected. */
  readonly automaticDetail: string | null;
  readonly claudeCloudOffered: boolean;
  readonly disabled: boolean;
  readonly onChooseAutomatic: () => void;
  readonly onChooseClaudeCloud: () => void;
  readonly onChooseEnvironment: (environmentId: EnvironmentId) => void;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  const selectedId = props.selection === "machine" ? props.selectedEnvironmentId : null;
  const { shown, hidden } = newTaskMachines(props.environments, selectedId);
  return (
    <View
      accessibilityLabel={gt`Environment`}
      accessibilityRole="radiogroup"
      className="w-full max-w-[420px]"
      testID="new-task-machines"
    >
      {props.automaticOffered ? (
        <MachineListRow
          title={gt`Automatic`}
          detail={props.automaticDetail}
          selected={props.selection === "automatic"}
          disabled={props.disabled}
          onPress={props.onChooseAutomatic}
        />
      ) : null}
      {props.claudeCloudOffered ? (
        <MachineListRow
          title={gt`Claude cloud`}
          selected={props.selection === "claude-cloud"}
          disabled={props.disabled}
          onPress={props.onChooseClaudeCloud}
        />
      ) : null}
      {shown.map((environment) => (
        <EnvironmentRow
          key={environment.environmentId}
          environmentId={environment.environmentId}
          title={environment.environmentLabel}
          selected={environment.environmentId === selectedId}
          disabled={props.disabled}
          onPress={() => props.onChooseEnvironment(environment.environmentId)}
        />
      ))}
      {hidden > 0 ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-12 flex-row items-center gap-1.5 px-3 active:opacity-65"
          disabled={props.disabled}
          onPress={props.onShowAll}
        >
          <Text className="text-sm text-foreground-muted">{gt`All machines`}</Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
    </View>
  );
}
