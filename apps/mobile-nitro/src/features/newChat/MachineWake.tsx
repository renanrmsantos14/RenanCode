import { useAtomValue } from "@effect/atom-react";
import {
  isMachineWaking,
  machineWakeAction,
  machineWakeText,
} from "@t3tools/client-runtime/state/machineWake";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import { machineWake } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";

/** What turning this machine on is doing now, and the clock its elapsed time is read on. */
export function useMachineWake(environmentId: EnvironmentId) {
  const m = useMessages();
  const status = useAtomValue(machineWake.statusAtom(environmentId));
  const now = useSecondClock(status.phase === "waking");
  return {
    status,
    now,
    waking: isMachineWaking(status),
    /** Null while the machine's connection status says it all. */
    text: machineWakeText(status, now, m),
  };
}

export function MachineWakeSpinner() {
  return <ActivityIndicator layout={{ width: 14, height: 14 }} />;
}

/** Turns on a machine that is asleep; gone while that is under way, which the row's status shows. */
export function MachineWakeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const status = useAtomValue(machineWake.statusAtom(props.environmentId));
  const action = machineWakeAction(status, m);
  if (action === null) return null;
  return (
    <Pressable
      onPress={() => {
        impactHaptic();
        void runAtomCommand(appAtomRegistry, machineWake.wake, props.environmentId, {
          reportFailure: false,
        });
      }}
      accessibilityTitle={`${action}, ${props.label}`}
      layout={{ minHeight: 48, justifyContent: "center", paddingLeft: 4, paddingRight: 8 }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 6,
          paddingBottom: 6,
          borderWidth: 1,
        }}
        style={{
          background: theme.secondaryFill,
          borderColor: theme.iconMuted,
          cornerRadius: 16,
        }}
      >
        <Icon name="power" size={13} color={theme.secondaryFillForeground} />
        <Text
          fontSize={14}
          fontWeight="medium"
          color={theme.secondaryFillForeground}
          numberOfLines={1}
          iosRenderer="label"
        >
          {action}
        </Text>
      </View>
    </Pressable>
  );
}
