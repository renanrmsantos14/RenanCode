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
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Card, RequestError, RequestNote } from "./RequestCards.tsx";

type LocalSessionRequestItem = Extract<
  OrchestrationV2ProjectedTurnItem["item"],
  { readonly type: "local_session_request" }
>;

/** apps/mobile's LocalSessionRequestCard: a cloud session's ask to run work on this machine. */
export function LocalSessionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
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
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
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
            ? m(msg("Local session · Approved"))
            : item.localSessionStatus === "superseded"
              ? m(msg("Local session · Answered on another machine"))
              : m(msg("Local session · Declined"));
  const question = progress === "needs_input" ? item.localSessionQuestion?.trim() : undefined;
  return (
    <Card>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Icon name="desktopcomputer" size={18} color={theme.iconSubtle} />
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
            {item.task}
          </Text>
          <Text
            fontSize={12}
            lineHeight={17}
            color={
              machine !== undefined && progress === "needs_input"
                ? theme.warningForeground
                : theme.muted
            }
            numberOfLines={2}
          >
            {outcome}
          </Text>
        </View>
      </View>
      {question ? <RequestNote numberOfLines={3}>{question}</RequestNote> : null}
      {onPress === undefined ? null : (
        <Button label={m(msg("Open local thread"))} compact fullWidth onPress={onPress} />
      )}
      <Pressable
        onPress={() => setExpanded((value) => !value)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          minHeight: 32,
          alignSelf: "flex-start",
        }}
      >
        <RequestNote>{m(msg("View request"))}</RequestNote>
        <Icon name={expanded ? "chevron.up" : "chevron.down"} size={11} color={theme.iconSubtle} />
      </Pressable>
      {expanded ? <RequestDetails item={item} /> : null}
    </Card>
  );
}

function RequestDetails({ item }: { readonly item: LocalSessionRequestItem }) {
  const theme = useTheme();
  const m = useMessages();
  return (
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
      <RequestDetails item={item} />
      {waitingForPlatform !== undefined ? (
        <RequestNote>
          {waitingForPlatform === "windows"
            ? m(msg("Waiting for a Windows machine with this project. Add the project there and it starts on its own."))
            : waitingForPlatform === "darwin"
              ? m(msg("Waiting for a Mac with this project. Add the project there and it starts on its own."))
              : m(msg("Waiting for a Linux machine with this project. Add the project there and it starts on its own."))}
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
