import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeCloudLocalSessionMachineState } from "@t3tools/contracts/claudeCloud";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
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
            {item.summary ?? item.task}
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

type MachineDiagnosis =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly machines: ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly state: ClaudeCloudLocalSessionMachineState;
      }>;
    };

/** Why no machine has taken a request that needs another one, with a way to add the project where it is missing. */
function LocalSessionMachines(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LocalSessionRequestItem;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { item } = props;
  const [diagnosis, setDiagnosis] = useState<MachineDiagnosis>({ status: "loading" });
  const loading = diagnosis.status === "loading";
  const [adding, setAdding] = useState<EnvironmentId | null>(null);
  const [addError, setAddError] = useState<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  } | null>(null);
  const addInFlight = useRef(false);

  useEffect(() => {
    if (!loading) return;
    let current = true;
    void runAtomCommand(
      appAtomRegistry,
      claudeCloudEnvironment.diagnoseLocalSessionRequest,
      {
        environmentId: props.environmentId,
        input: { threadId: item.threadId, turnItemId: item.id },
      },
      { reportFailure: false },
    ).then((result) => {
      if (!current || isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        setDiagnosis({ status: "ready", machines: result.value.machines });
        return;
      }
      const failure = squashAtomCommandFailure(result);
      setDiagnosis({
        status: "error",
        message:
          failure instanceof Error
            ? failure.message
            : mNow(msg("The machines could not be checked.")),
      });
    });
    return () => {
      current = false;
    };
  }, [loading, props.environmentId, item.threadId, item.id]);

  const recheck = () => {
    setDiagnosis({ status: "loading" });
  };

  const add = async (machineEnvironmentId: EnvironmentId) => {
    if (addInFlight.current) return;
    addInFlight.current = true;
    setAdding(machineEnvironmentId);
    setAddError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      claudeCloudEnvironment.addLocalSessionProject,
      {
        environmentId: props.environmentId,
        input: {
          threadId: item.threadId,
          turnItemId: item.id,
          environmentId: machineEnvironmentId,
        },
      },
      { reportFailure: false },
    ).finally(() => {
      addInFlight.current = false;
      setAdding(null);
    });
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      recheck();
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setAddError({
      environmentId: machineEnvironmentId,
      message:
        failure instanceof Error ? failure.message : mNow(msg("The project could not be added.")),
    });
  };

  const stateLabel = (state: ClaudeCloudLocalSessionMachineState) =>
    state === "offline"
      ? m(msg("Offline, system not checked"))
      : state === "missing_project"
        ? m(msg("Missing this project"))
        : state === "provider_signed_out"
          ? m(msg("Claude is not signed in there"))
          : m(msg("Ready, it will start on its own"));
  const { machine: machineName } = item;
  const empty =
    machineName !== undefined
      ? m(msg`No linked machine is named ${{ machineName }}. Link it in Settings.`)
      : item.platform === "windows"
        ? m(msg("No linked Windows machine. Link one in Settings."))
        : item.platform === "darwin"
          ? m(msg("No linked Mac. Link one in Settings."))
          : m(msg("No linked Linux machine. Link one in Settings."));

  return (
    <View layout={{ gap: 8 }}>
      {diagnosis.status === "loading" ? (
        <RequestNote>{m(msg("Checking machines…"))}</RequestNote>
      ) : null}
      {diagnosis.status === "error" ? <RequestError message={diagnosis.message} /> : null}
      {diagnosis.status === "ready" && diagnosis.machines.length === 0 ? (
        <RequestNote>{empty}</RequestNote>
      ) : null}
      {diagnosis.status === "ready"
        ? diagnosis.machines.map((machine) => (
            <View key={machine.environmentId} layout={{ gap: 4 }}>
              <View layout={{ gap: 2 }}>
                <Text fontSize={14} lineHeight={20} color={theme.foreground} numberOfLines={1}>
                  {machine.label}
                </Text>
                <RequestNote>{stateLabel(machine.state)}</RequestNote>
              </View>
              {machine.state === "missing_project" ? (
                <Button
                  label={
                    adding === machine.environmentId
                      ? m(msg("Adding…"))
                      : m(msg("Add project there"))
                  }
                  tone="secondary"
                  fullWidth
                  disabled={adding !== null}
                  onPress={() => void add(machine.environmentId)}
                />
              ) : null}
              {addError?.environmentId === machine.environmentId ? (
                <RequestError message={addError.message} />
              ) : null}
            </View>
          ))
        : null}
      <Button
        label={m(msg("Check again"))}
        tone="text"
        fullWidth
        disabled={diagnosis.status === "loading" || adding !== null}
        onPress={recheck}
      />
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
  const { machine: machineName, platform } = item;
  const waiting =
    item.status === "pending" && (machineName !== undefined || platform !== undefined);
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
          {item.summary ?? m(msg("Open a local session?"))}
        </Text>
        <RequestNote>
          {m(msg("The cloud session asks for work that needs this machine."))}
        </RequestNote>
      </View>
      <RequestDetails item={item} />
      {waiting ? (
        <RequestNote>
          {machineName !== undefined
            ? m(
                msg`Waiting for ${{ machineName }}. It starts there on its own once that machine is on and has this project.`,
              )
            : platform === "windows"
              ? m(
                  msg(
                    "Waiting for a Windows machine with this project. Add the project there and it starts on its own.",
                  ),
                )
              : platform === "darwin"
                ? m(
                    msg(
                      "Waiting for a Mac with this project. Add the project there and it starts on its own.",
                    ),
                  )
                : m(
                    msg(
                      "Waiting for a Linux machine with this project. Add the project there and it starts on its own.",
                    ),
                  )}
        </RequestNote>
      ) : null}
      {waiting && canAnswer ? (
        <LocalSessionMachines environmentId={props.environmentId} item={item} />
      ) : null}
      {error !== null ? (
        <RequestError message={error} />
      ) : !canAnswer ? (
        <RequestNote>
          {m(msg("Only someone who can run agents on this machine can approve or decline."))}
        </RequestNote>
      ) : null}
      {!waiting ? (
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
