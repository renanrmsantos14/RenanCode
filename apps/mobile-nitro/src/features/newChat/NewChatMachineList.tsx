import { useAtomValue } from "@effect/atom-react";
import { newTaskMachines } from "@t3tools/client-runtime/new-task-machines";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { environmentStatusText, phaseColor } from "../settings/environmentStatus.ts";
import { MachineWakeButton, useMachineWakeText } from "./MachineWake.tsx";

function MachineRow(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const connection = useAtomValue(environmentPresentations.connectionAtom(props.environmentId));
  const wakeText = useMachineWakeText(props.environmentId);
  const status = connection ? environmentStatusText(connection, m) : m(msg("Offline"));
  return (
    <View
      layout={{ flexDirection: "row", alignItems: "center" }}
      style={props.selected ? { background: theme.subtle, cornerRadius: 12 } : {}}
    >
      <Pressable
        onPress={props.onPress}
        accessibilityTitle={`${props.title}, ${wakeText ?? status}`}
        layout={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 48,
          paddingLeft: 16,
          paddingRight: 12,
          paddingTop: 6,
          paddingBottom: 6,
        }}
      >
        <View
          layout={{ width: 6, height: 6 }}
          style={{
            background: phaseColor(theme, connection?.phase ?? "offline"),
            cornerRadius: 3,
          }}
        />
        <View layout={{ flex: 1 }}>
          <Text
            fontSize={16}
            color={props.selected ? theme.foreground : theme.muted}
            numberOfLines={1}
            iosRenderer="label"
            ellipsizeMode="tail"
          >
            {props.title}
          </Text>
          {wakeText === null ? null : (
            <Text fontSize={12} color={theme.muted} numberOfLines={4}>
              {wakeText}
            </Text>
          )}
        </View>
        {props.selected ? <Icon name="checkmark" size={16} color={theme.foreground} /> : null}
      </Pressable>
      <MachineWakeButton environmentId={props.environmentId} label={props.title} />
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
      {shown.map((machine) => (
        <MachineRow
          key={machine.environmentId}
          environmentId={machine.environmentId}
          title={machine.label}
          selected={machine.environmentId === props.selectedId}
          onPress={() => props.onSelect(machine.environmentId)}
        />
      ))}
      <Pressable
        onPress={props.onShowAll}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: 48,
          paddingLeft: 16,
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
