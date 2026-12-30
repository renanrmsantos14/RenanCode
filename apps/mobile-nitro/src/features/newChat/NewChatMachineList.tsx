import { useAtomValue } from "@effect/atom-react";
import { ENVIRONMENT_MACHINE_KIND_LABELS } from "@t3tools/client-runtime/environment-identity";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import { newTaskMachines } from "@t3tools/client-runtime/new-task-machines";
import { type MachineRowStatus, machineRowStatus } from "@t3tools/client-runtime/state/machineWake";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { MachineWakeButton, MachineWakeSpinner, useMachineWake } from "./MachineWake.tsx";

function toneColor(theme: Theme, tone: MachineRowStatus["tone"]): string {
  switch (tone) {
    case "connected":
      return theme.done;
    case "waking":
      return theme.foreground;
    case "attention":
      return theme.warningForeground;
    case "idle":
      return theme.muted;
  }
}

/** A shape per state, so none depends on its colour alone. */
function StatusMark(props: { readonly tone: MachineRowStatus["tone"] }) {
  const theme = useTheme();
  switch (props.tone) {
    case "connected":
      return (
        <View
          layout={{ width: 8, height: 8 }}
          style={{ background: theme.online, cornerRadius: 4 }}
        />
      );
    case "waking":
      return <MachineWakeSpinner />;
    case "attention":
      return <Icon name="exclamationmark.triangle" size={14} color={theme.warningForeground} />;
    case "idle":
      return (
        <View
          layout={{ width: 8, height: 8, borderWidth: 1 }}
          style={{ borderColor: theme.iconMuted, cornerRadius: 4 }}
        />
      );
  }
}

function MachineRow(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly first: boolean;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const wake = useMachineWake(props.environmentId);
  const status = machineRowStatus(presentation?.connection ?? null, wake.status, wake.now, m);
  const config = presentation?.serverConfig ?? null;
  const kind = resolveEnvironmentMachineKind(config);
  // A machine this device has not heard from yet has no known kind to name.
  const detail =
    config === null ? status.text : `${m(ENVIRONMENT_MACHINE_KIND_LABELS[kind])} · ${status.text}`;
  return (
    <View style={props.selected ? { background: theme.groupedCard } : {}}>
      {props.first ? null : <View layout={{ height: 1 }} style={{ background: theme.border }} />}
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <Pressable
          onPress={props.onPress}
          accessibilityTitle={`${props.title}, ${detail}`}
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            minHeight: 60,
            paddingLeft: 12,
            paddingTop: 8,
            paddingBottom: 8,
          }}
        >
          <Icon
            name={MACHINE_SYMBOLS[kind]}
            size={22}
            color={props.selected ? theme.foreground : theme.iconMuted}
          />
          <View layout={{ flex: 1 }}>
            <Text
              fontSize={16}
              color={theme.foreground}
              numberOfLines={1}
              iosRenderer="label"
              ellipsizeMode="tail"
            >
              {props.title}
            </Text>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <StatusMark tone={status.tone} />
              <Text
                fontSize={13}
                color={toneColor(theme, status.tone)}
                numberOfLines={3}
                layout={{ flexShrink: 1 }}
              >
                {detail}
              </Text>
            </View>
          </View>
        </Pressable>
        <MachineWakeButton environmentId={props.environmentId} label={props.title} />
        <Pressable
          onPress={props.onPress}
          layout={{ minHeight: 60, justifyContent: "center", paddingLeft: 10, paddingRight: 12 }}
        >
          <View
            layout={{
              width: 22,
              height: 22,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1.5,
            }}
            style={{
              borderColor: props.selected ? theme.prominentAction : theme.iconMuted,
              cornerRadius: 11,
              ...(props.selected ? { background: theme.prominentAction } : {}),
            }}
          >
            {props.selected ? (
              <Icon name="checkmark" size={14} color={theme.prominentActionForeground} />
            ) : null}
          </View>
        </Pressable>
      </View>
    </View>
  );
}

/** apps/mobile's NewTaskMachineList: the machine is picked in place, not on another screen. */
export function NewChatMachineList(props: {
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly selectedId: EnvironmentId | null;
  readonly onSelect: (environmentId: EnvironmentId) => void;
  readonly onShowAll: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const shown = newTaskMachines(props.machines, props.selectedId);
  return (
    <View layout={{ alignSelf: "center", width: "100%", maxWidth: 420 }}>
      <View
        layout={{ borderWidth: 1, overflow: "hidden" }}
        style={{
          background: theme.card,
          borderColor: theme.border,
          cornerRadius: 16,
        }}
      >
        {shown.map((machine, index) => (
          <MachineRow
            key={machine.environmentId}
            environmentId={machine.environmentId}
            title={machine.label}
            first={index === 0}
            selected={machine.environmentId === props.selectedId}
            onPress={() => props.onSelect(machine.environmentId)}
          />
        ))}
      </View>
      <Pressable
        onPress={props.onShowAll}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: 48,
          paddingLeft: 45,
        }}
      >
        <Text fontSize={14} color={theme.muted} numberOfLines={1} iosRenderer="label">
          {m(msg("All machines"))}
        </Text>
        <Icon name="chevron.right" size={11} color={theme.iconMuted} />
      </Pressable>
    </View>
  );
}
