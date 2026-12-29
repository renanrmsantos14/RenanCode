import { useAtomValue } from "@effect/atom-react";
import { machineWakeAction, machineWakeText } from "@t3tools/client-runtime/state/machineWake";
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

/** What turning this machine on is doing now, or null while its connection status says it all. */
export function useMachineWakeText(environmentId: EnvironmentId): string | null {
  const m = useMessages();
  const status = useAtomValue(machineWake.statusAtom(environmentId));
  const now = useSecondClock(status.phase === "waking");
  return machineWakeText(status, now, m);
}

/** Turns on a machine that is asleep; a spinner takes its place until the machine connects. */
export function MachineWakeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const status = useAtomValue(machineWake.statusAtom(props.environmentId));
  if (status.phase === "sending" || status.phase === "waking") {
    return (
      <View layout={{ width: 56, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator />
      </View>
    );
  }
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
        }}
        style={{ background: theme.secondaryFill, cornerRadius: 16 }}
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
