import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View, type ColorValue } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { claudeCloudEnvironment } from "../../state/claudeCloud";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenThreadLink } from "./useOpenThreadLink";

type LocalSessionRequestItem = Extract<
  OrchestrationV2ProjectedTurnItem["item"],
  { readonly type: "local_session_request" }
>;

/** A cloud session's ask to run work on this machine: the user approves, which opens a local thread, or declines. */
export function LocalSessionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly iconColor: ColorValue;
}) {
  const { item } = props.projectedItem;
  if (item.type !== "local_session_request") return null;
  if (item.localSessionStatus === "pending") {
    return <PendingLocalSessionRequest environmentId={props.environmentId} item={item} />;
  }
  return (
    <AnsweredLocalSessionRequest
      environmentId={props.environmentId}
      item={item}
      iconColor={props.iconColor}
    />
  );
}

function AnsweredLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const { presentationById } = useEnvironments();
  const { item } = props;
  const linkedEnvironments = useLinkedEnvironments(props.environmentId, [
    ...(item.localEnvironment === undefined ? [] : [item.localEnvironment.environmentId]),
  ]);
  const icon: AppSymbolName =
    item.localSessionStatus === "approved"
      ? "checkmark"
      : item.localSessionStatus === "superseded"
        ? { ios: "lock", android: "lock" }
        : "minus";
  const machine = item.localEnvironment;
  const progress = item.localSessionStatus === "declined" ? undefined : item.localSessionProgress;
  const machineLabel = machine?.label ?? "";
  const label =
    machine !== undefined && progress === "running"
      ? gt`Local session · Running on ${{ label: machineLabel }}`
      : machine !== undefined && progress === "needs_input"
        ? gt`Local session · Waiting for you on ${{ label: machineLabel }}`
        : machine !== undefined && progress === "finished"
          ? gt`Local session · Finished on ${{ label: machineLabel }}`
          : item.localSessionStatus === "approved"
            ? gt`Local session · Approved`
            : item.localSessionStatus === "superseded"
              ? gt`Local session · Answered on another machine`
              : gt`Local session · Declined`;
  const question = progress === "needs_input" ? item.localSessionQuestion?.trim() : undefined;
  const target =
    item.localSessionStatus === "declined"
      ? undefined
      : machine !== undefined
        ? {
            environmentId: machine.environmentId,
            threadId: item.localThreadId ?? ThreadId.make(`local-session-${item.requestId}`),
          }
        : item.localSessionStatus === "approved" && item.localThreadId !== undefined
          ? { environmentId: props.environmentId, threadId: item.localThreadId }
          : undefined;
  const targetEnvironmentId = target?.environmentId ?? null;
  const reachable =
    targetEnvironmentId !== null &&
    (targetEnvironmentId === props.environmentId ||
      presentationById.get(targetEnvironmentId)?.connection.phase === "connected" ||
      linkedEnvironments.has(targetEnvironmentId));
  return (
    <View className="mb-3 gap-1 px-1">
      <View className="min-h-9 flex-row items-center gap-2">
        <SymbolView name={icon} size={13} tintColor={props.iconColor} type="monochrome" />
        <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
          {label}
        </Text>
      </View>
      {question ? (
        <Text className="font-sans text-xs text-foreground-muted" numberOfLines={3}>
          {question}
        </Text>
      ) : null}
      {target !== undefined && reachable ? (
        <Button
          label={gt`Open local thread`}
          tone="text"
          onPress={() =>
            openThreadLink(scopeThreadRef(target.environmentId, target.threadId))
          }
        />
      ) : null}
    </View>
  );
}

function PendingLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const gt = useGT();
  const { item } = props;
  const canAnswer = useAtomValue(
    claudeCloudEnvironment.answerLocalSessionRequest.permissionAtom(props.environmentId),
  );
  const answerCommand = useAtomCommand(claudeCloudEnvironment.answerLocalSessionRequest, {
    reportFailure: false,
  });
  const waitingForPlatform =
    item.status === "pending" && item.platform !== undefined ? item.platform : undefined;
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Two taps can land before a re-render; this guard is synchronous.
  const inFlight = useRef(false);

  const answer = async (approve: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(approve ? "approve" : "decline");
    setError(null);
    const result = await answerCommand({
      environmentId: props.environmentId,
      input: { threadId: item.threadId, turnItemId: item.id, approve },
    }).finally(() => {
      inFlight.current = false;
      setBusy(null);
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error ? failure.message : gt`The local session could not be answered.`,
    );
  };

  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="gap-1">
        <Text className="font-t3-bold text-base text-foreground">
          <T>Open a local session?</T>
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          <T>The cloud session asks for work that needs this machine.</T>
        </Text>
      </View>
      <View className="gap-1">
        <Text className="font-sans text-sm text-foreground">{item.task}</Text>
        {item.reason.trim() !== "" ? (
          <Text className="font-sans text-xs text-foreground-muted">
            {gt`Reason: ${{ reason: item.reason }}`}
          </Text>
        ) : null}
        {item.model !== undefined && item.model !== "" ? (
          <Text className="font-sans text-xs text-foreground-muted">
            {gt`Model: ${{ model: item.model }}`}
          </Text>
        ) : null}
      </View>
      {waitingForPlatform !== undefined ? (
        <Text className="font-sans text-xs text-foreground-muted">
          {waitingForPlatform === "windows"
            ? gt`Waiting for a Windows machine`
            : waitingForPlatform === "darwin"
              ? gt`Waiting for a Mac`
              : gt`Waiting for a Linux machine`}
        </Text>
      ) : null}
      {error !== null ? (
        <Text accessibilityRole="alert" className="font-sans text-sm text-danger-foreground">
          {error}
        </Text>
      ) : !canAnswer ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>Only someone who can run agents on this machine can approve or decline.</T>
        </Text>
      ) : null}
      {waitingForPlatform === undefined ? (
        <Button
          label={gt`Approve`}
          tone="primary"
          fullWidth
          loading={busy === "approve"}
          disabled={busy !== null || !canAnswer}
          onPress={() => void answer(true)}
        />
      ) : null}
      <Button
        label={gt`Decline`}
        tone="text"
        loading={busy === "decline"}
        disabled={busy !== null || !canAnswer}
        onPress={() => void answer(false)}
      />
    </View>
  );
}
