import { useAtomValue } from "@effect/atom-react";
import { machineWakeAction, machineWakeText } from "@t3tools/client-runtime/state/machineWake";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { machineWake } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";

/** What turning this machine on is doing now, or null while its connection status says it all. */
export function useMachineWakeText(environmentId: EnvironmentId): string | null {
  const messages = useMessages();
  const status = useAtomValue(machineWake.statusAtom(environmentId));
  const now = useVisibleSecondClock(status.phase === "waking");
  return machineWakeText(status, now, messages);
}

/** Turns on a machine that is asleep; a spinner takes its place until the machine connects. */
export function MachineWakeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const status = useAtomValue(machineWake.statusAtom(props.environmentId));
  const wake = useAtomCommand(machineWake.wake, { reportFailure: false });
  if (status.phase === "sending" || status.phase === "waking") {
    return (
      <View
        accessible
        accessibilityLabel={gt`Turning on ${{ machine: props.label }}`}
        accessibilityRole="progressbar"
        className="min-h-12 w-14 items-center justify-center"
      >
        <AppActivityIndicator colorClassName="accent-foreground-muted" size="small" />
      </View>
    );
  }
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
      <View className="flex-row items-center gap-1.5 rounded-full border border-secondary-border bg-secondary px-3 py-1.5">
        <SymbolView name="power" size={13} tintColorClassName="accent-secondary-foreground" />
        <Text className="text-sm font-t3-medium text-secondary-foreground" numberOfLines={1}>
          {action}
        </Text>
      </View>
    </Pressable>
  );
}
