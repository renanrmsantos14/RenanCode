import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isClaudeCloudThreadId } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { Text, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";

/** The machine a thread runs on, shown above its composer. */
export function ComposerEnvironmentChip(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const labels = useSavedEnvironmentLabels();
  const machine = useAtomValue(threadListEnvironmentsAtom, (environments) =>
    environments.machineByEnvironmentId.get(props.environmentId),
  );
  const isCloudSession = isClaudeCloudThreadId(props.threadId);
  const label = isCloudSession ? gt`Cloud` : labels.get(props.environmentId);
  const kind = isCloudSession ? "cloud" : machine;
  // Matches the thread list: cloud sessions always say so, machines only once there are several.
  if (!label || (!isCloudSession && labels.size < 2)) return null;
  return (
    <View className="mb-1 mr-1 min-w-0 shrink flex-row items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5">
      {kind ? (
        <EnvironmentMachineSymbol kind={kind} size={11} tintColorClassName="accent-icon-muted" />
      ) : null}
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        {label}
      </Text>
    </View>
  );
}
