import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { claudeCloudEnvironment } from "../../state/claudeCloud.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Card, RequestError, RequestNote, RequestOutcome } from "./RequestCards.tsx";

type LocalSessionRequestItem = Extract<
  OrchestrationV2ProjectedTurnItem["item"],
  { readonly type: "local_session_request" }
>;

/** apps/mobile's LocalSessionRequestCard: a cloud session's ask to run work on this machine. */
export function LocalSessionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const m = useMessages();
  const { item } = props.projectedItem;
  if (item.type !== "local_session_request") return null;
  if (item.localSessionStatus === "pending") {
    return <PendingLocalSessionRequest environmentId={props.environmentId} item={item} />;
  }
  return <AnsweredLocalSessionRequest environmentId={props.environmentId} item={item} />;
}

function AnsweredLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const { item } = props;
  const machine = item.localEnvironment;
  const progress = item.localSessionStatus === "declined" ? undefined : item.localSessionProgress;
  const machineLabel = machine?.label ?? "";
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
  const reachable =
    target !== undefined &&
    (target.environmentId === props.environmentId ||
      presentations.get(target.environmentId)?.connection.phase === "connected");
  const onPress =
    target !== undefined && reachable
      ? () =>
          openAppLink({
            kind: "thread",
            environmentId: String(target.environmentId),
            threadId: String(target.threadId),
          })
      : undefined;
  const outcome =
    machine !== undefined && progress === "running"
      ? m(msg`Local session · Running on ${{ label: machineLabel }}`)
      : machine !== undefined && progress === "needs_input"
        ? m(msg`Local session · Waiting for you on ${{ label: machineLabel }}`)
        : machine !== undefined && progress === "finished"
          ? m(msg`Local session · Finished on ${{ label: machineLabel }}`)
          : item.localSessionStatus === "approved"
            ? m(
                onPress === undefined
                  ? msg("Local session · Approved")
                  : msg("Local session · Approved · Open local thread"),
              )
            : item.localSessionStatus === "superseded"
              ? m(msg("Local session · Answered on another machine"))
              : m(msg("Local session · Declined"));
  const question = progress === "needs_input" ? item.localSessionQuestion?.trim() : undefined;
  const icon =
    item.localSessionStatus === "approved"
      ? "checkmark"
      : item.localSessionStatus === "superseded"
        ? "lock"
        : "minus";
  return (
    <View layout={{ gap: 2 }}>
      <RequestOutcome
        icon={icon}
        label={outcome}
        {...(onPress === undefined ? {} : { onPress })}
      />
      {question ? (
        <View layout={{ paddingLeft: 25, paddingRight: 4 }}>
          <RequestNote numberOfLines={3}>{question}</RequestNote>
        </View>
      ) : null}
    </View>
  );
}

function PendingLocalSessionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { item } = props;
  const canAnswer = useAtomValue(
    claudeCloudEnvironment.answerLocalSessionRequest.permissionAtom(props.environmentId),
  );
  const waitingForPlatform =
    item.status === "pending" && item.platform !== undefined ? item.platform : undefined;
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const answer = async (approve: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(approve ? "approve" : "decline");
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      claudeCloudEnvironment.answerLocalSessionRequest,
      {
        environmentId: props.environmentId,
        input: { threadId: item.threadId, turnItemId: item.id, approve },
      },
      { reportFailure: false },
    ).finally(() => {
      inFlight.current = false;
      setBusy(null);
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? failure.message
        : mNow(msg("The local session could not be answered.")),
    );
  };

  return (
    <Card>
      <View layout={{ gap: 4 }}>
        <Text fontSize={16} fontWeight="bold" color={theme.foreground}>
          {m(msg("Open a local session?"))}
        </Text>
        <RequestNote>
          {m(msg("The cloud session asks for work that needs this machine."))}
        </RequestNote>
      </View>
      <View layout={{ gap: 4 }}>
        <Text fontSize={14} lineHeight={20} color={theme.foreground}>
          {item.task}
        </Text>
        {item.reason.trim() !== "" ? (
          <RequestNote>{m(msg`Reason: ${{ reason: item.reason }}`)}</RequestNote>
        ) : null}
        {item.model !== undefined && item.model !== "" ? (
          <RequestNote>{m(msg`Model: ${{ model: item.model }}`)}</RequestNote>
        ) : null}
      </View>
      {waitingForPlatform !== undefined ? (
        <RequestNote>
          {waitingForPlatform === "windows"
            ? m(msg("Waiting for a Windows machine"))
            : waitingForPlatform === "darwin"
              ? m(msg("Waiting for a Mac"))
              : m(msg("Waiting for a Linux machine"))}
        </RequestNote>
      ) : null}
      {error !== null ? (
        <RequestError message={error} />
      ) : !canAnswer ? (
        <RequestNote>
          {m(msg("Only someone who can run agents on this machine can approve or decline."))}
        </RequestNote>
      ) : null}
      {waitingForPlatform === undefined ? (
        <Button
          label={busy === "approve" ? m(msg("Approving…")) : m(msg("Approve"))}
          tone="primary"
          fullWidth
          disabled={busy !== null || !canAnswer}
          onPress={() => void answer(true)}
        />
      ) : null}
      <Button
        label={m(msg("Decline"))}
        tone="text"
        fullWidth
        disabled={busy !== null || !canAnswer}
        onPress={() => void answer(false)}
      />
    </Card>
  );
}
