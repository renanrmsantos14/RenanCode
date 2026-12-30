import { ENVIRONMENT_MACHINE_KIND_LABELS } from "@t3tools/client-runtime/environment-identity";
import { newTaskMachines } from "@t3tools/client-runtime/new-task-machines";
import { type MachineRowStatus, machineRowStatus } from "@t3tools/client-runtime/state/machineWake";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useEnvironmentPresentation } from "../../state/presentation";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import { MachineWakeButton, MachineWakeSpinner, useMachineWake } from "../connection/MachineWake";

const TONE_TEXT = {
  connected: "text-adaptive-emerald-700-300",
  waking: "text-foreground",
  attention: "text-warning-foreground",
  idle: "text-foreground-muted",
} as const;

/** A shape per state, so none depends on its colour alone. */
function StatusMark(props: { readonly tone: MachineRowStatus["tone"] }) {
  switch (props.tone) {
    case "connected":
      return <ConnectionStatusDot state="connected" pulse={false} size={8} />;
    case "waking":
      return <MachineWakeSpinner />;
    case "attention":
      return (
        <SymbolView
          name="exclamationmark.triangle"
          size={14}
          tintColorClassName="accent-warning-foreground"
        />
      );
    case "idle":
      return <View className="mx-1 size-2 rounded-full border border-icon-muted" />;
  }
}

function MachineListRow(props: {
  readonly title: string;
  readonly detail: string;
  /** Absent for a destination with no state of its own to show. */
  readonly tone?: MachineRowStatus["tone"];
  readonly icon: ReactNode;
  readonly action?: ReactNode;
  readonly first?: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const choose = () => {
    void Haptics.selectionAsync();
    props.onPress();
  };
  return (
    <View
      className={cn(
        "flex-row items-center",
        !props.first && "border-t border-border",
        props.selected && "bg-grouped-card",
      )}
    >
      <Pressable
        accessibilityLabel={`${props.title}, ${props.detail}`}
        accessibilityRole="radio"
        accessibilityState={{ checked: props.selected, disabled: props.disabled }}
        className="min-h-[60px] min-w-0 flex-1 flex-row items-center gap-2.5 py-2 pl-3 active:opacity-65"
        disabled={props.disabled}
        onPress={choose}
      >
        {props.icon}
        <View className="min-w-0 flex-1">
          <Text className="text-base text-foreground" numberOfLines={1}>
            {props.title}
          </Text>
          <View className="flex-row items-center gap-1.5">
            {props.tone ? <StatusMark tone={props.tone} /> : null}
            <Text
              className={cn("shrink text-xs", TONE_TEXT[props.tone ?? "idle"])}
              numberOfLines={3}
            >
              {props.detail}
            </Text>
          </View>
        </View>
      </Pressable>
      {props.action}
      {/* The row already is the radio button; this only lets the circle be tapped as well. */}
      <Pressable
        accessible={false}
        className="min-h-[60px] justify-center pl-2.5 pr-3"
        disabled={props.disabled}
        importantForAccessibility="no-hide-descendants"
        onPress={choose}
      >
        <View
          className={cn(
            "size-[22px] items-center justify-center rounded-full border-[1.5px]",
            props.selected ? "border-prominent-action bg-prominent-action" : "border-icon-muted",
          )}
        >
          {props.selected ? (
            <SymbolView
              name="checkmark"
              size={14}
              tintColorClassName="accent-prominent-action-foreground"
            />
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

function DestinationSymbol(props: {
  readonly name: "arrow.left.arrow.right" | "cloud";
  readonly selected: boolean;
}) {
  return (
    <SymbolView
      name={props.name}
      size={22}
      tintColorClassName={props.selected ? "accent-foreground" : "accent-icon-muted"}
    />
  );
}

function EnvironmentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly first: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const messages = useMessages();
  const { presentation } = useEnvironmentPresentation(props.environmentId);
  const wake = useMachineWake(props.environmentId);
  const status = machineRowStatus(
    presentation?.connection ?? null,
    wake.status,
    wake.now,
    messages,
  );
  const config = presentation?.serverConfig ?? null;
  const kind = resolveEnvironmentMachineKind(config);
  return (
    <MachineListRow
      title={props.title}
      // A machine this device has not heard from yet has no known kind to name.
      detail={
        config === null
          ? status.text
          : `${messages(ENVIRONMENT_MACHINE_KIND_LABELS[kind])} · ${status.text}`
      }
      tone={status.tone}
      icon={
        <EnvironmentMachineSymbol
          kind={kind}
          size={22}
          tintColorClassName={props.selected ? "accent-foreground" : "accent-icon-muted"}
        />
      }
      action={<MachineWakeButton environmentId={props.environmentId} label={props.title} />}
      first={props.first}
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
  /** Where Automatic sends the task, or that it needs a choice. */
  readonly automaticDetail: string;
  readonly automaticFailed: boolean;
  readonly claudeCloudOffered: boolean;
  readonly disabled: boolean;
  readonly onChooseAutomatic: () => void;
  readonly onChooseClaudeCloud: () => void;
  readonly onChooseEnvironment: (environmentId: EnvironmentId) => void;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  const selectedId = props.selection === "machine" ? props.selectedEnvironmentId : null;
  const shown = newTaskMachines(props.environments, selectedId);
  return (
    <View
      accessibilityLabel={gt`Environment`}
      accessibilityRole="radiogroup"
      className="w-full max-w-[420px]"
      testID="new-task-machines"
    >
      <View className="overflow-hidden rounded-2xl border border-border bg-card">
        {props.automaticOffered ? (
          <MachineListRow
            title={gt`Automatic`}
            detail={props.automaticDetail}
            {...(props.automaticFailed ? { tone: "attention" as const } : {})}
            icon={
              <DestinationSymbol
                name="arrow.left.arrow.right"
                selected={props.selection === "automatic"}
              />
            }
            first
            selected={props.selection === "automatic"}
            disabled={props.disabled}
            onPress={props.onChooseAutomatic}
          />
        ) : null}
        {props.claudeCloudOffered ? (
          <MachineListRow
            title={gt`Claude cloud`}
            detail={gt`Runs in a Claude Code cloud session`}
            icon={<DestinationSymbol name="cloud" selected={props.selection === "claude-cloud"} />}
            first={!props.automaticOffered}
            selected={props.selection === "claude-cloud"}
            disabled={props.disabled}
            onPress={props.onChooseClaudeCloud}
          />
        ) : null}
        {shown.map((environment, index) => (
          <EnvironmentRow
            key={environment.environmentId}
            environmentId={environment.environmentId}
            title={environment.environmentLabel}
            first={index === 0 && !props.automaticOffered && !props.claudeCloudOffered}
            selected={environment.environmentId === selectedId}
            disabled={props.disabled}
            onPress={() => props.onChooseEnvironment(environment.environmentId)}
          />
        ))}
      </View>
      <Pressable
        accessibilityRole="button"
        className="min-h-12 flex-row items-center gap-1.5 pl-[45px] pr-3 active:opacity-65"
        disabled={props.disabled}
        onPress={props.onShowAll}
      >
        <Text className="text-sm text-foreground-muted">{gt`All machines`}</Text>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </View>
  );
}
