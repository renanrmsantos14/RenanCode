import { useAtomValue } from "@effect/atom-react";
import {
  isMachineWaking,
  machineWakeAction,
  machineWakeText,
} from "@t3tools/client-runtime/state/machineWake";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { ActivityIndicator, Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { machineWake } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";

/** What turning this machine on is doing now, and the clock its elapsed time is read on. */
export function useMachineWake(environmentId: EnvironmentId) {
  const messages = useMessages();
  const status = useAtomValue(machineWake.statusAtom(environmentId));
  const now = useVisibleSecondClock(status.phase === "waking");
  return {
    status,
    now,
    waking: isMachineWaking(status),
    /** Null while the machine's connection status says it all. */
    text: machineWakeText(status, now, messages),
  };
}

/** The plain platform ring: Material's shape-shifting indicator is a blob at this size. */
export function MachineWakeSpinner() {
  return (
    <View className="size-3.5 items-center justify-center">
      <ActivityIndicator
        colorClassName="accent-foreground"
        size={Platform.OS === "android" ? 14 : "small"}
        style={Platform.OS === "android" ? undefined : { transform: [{ scale: 0.7 }] }}
      />
    </View>
  );
}

/** Turns on a machine that is asleep; gone while that is under way, which the row's status shows. */
export function MachineWakeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const status = useAtomValue(machineWake.statusAtom(props.environmentId));
  const wake = useAtomCommand(machineWake.wake, { reportFailure: false });
  const action = machineWakeAction(status, messages);
  if (action === null) return null;
  return (
    <Pressable
      accessibilityHint={gt`Another machine on its network sends it the wake signal`}
      accessibilityLabel={`${action}, ${props.label}`}
      accessibilityRole="button"
      className="min-h-12 justify-center pl-1 pr-2 active:opacity-65"
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        void wake(props.environmentId);
      }}
    >
      <View className="flex-row items-center gap-1.5 rounded-full border border-icon-muted bg-secondary px-3 py-1.5">
        <SymbolView name="power" size={13} tintColorClassName="accent-secondary-foreground" />
        <Text className="text-sm font-t3-medium text-secondary-foreground" numberOfLines={1}>
          {action}
        </Text>
      </View>
    </Pressable>
  );
}
