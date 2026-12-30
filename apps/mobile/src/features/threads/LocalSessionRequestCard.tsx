import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeCloudLocalSessionMachineState } from "@t3tools/contracts/claudeCloud";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { Pressable, View, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { claudeCloudEnvironment } from "../../state/claudeCloud";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDisclosureChevron } from "./thread-work-log";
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
  const [expanded, setExpanded] = useState(false);
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const { presentationById } = useEnvironments();
  const { item } = props;
  const linkedEnvironments = useLinkedEnvironments(
    props.environmentId,
    item.localEnvironment === undefined ? [] : [item.localEnvironment.environmentId],
  );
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
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-center gap-3">
        <SymbolView
          name="desktopcomputer"
          size={18}
          tintColor={props.iconColor}
          type="monochrome"
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
            {item.summary ?? item.task}
          </Text>
          <Text
            className={
              machine !== undefined && progress === "needs_input"
                ? "font-sans text-xs text-warning-foreground"
                : "font-sans text-xs text-foreground-muted"
            }
            numberOfLines={2}
          >
            {label}
          </Text>
        </View>
      </View>
      {question ? (
        <Text className="font-sans text-xs text-foreground" numberOfLines={3}>
          {question}
        </Text>
      ) : null}
      {target !== undefined && reachable ? (
        <Button
          label={gt`Open local thread`}
          tone="secondary"
          size="compact"
          fullWidth
          onPress={() => openThreadLink(scopeThreadRef(target.environmentId, target.threadId))}
        />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={8}
        className="min-h-8 flex-row items-center gap-1 self-start"
        onPress={() => setExpanded((value) => !value)}
      >
        <Text className="font-sans text-xs text-foreground-muted">
          <T>View request</T>
        </Text>
        <ThreadDisclosureChevron
          expanded={expanded}
          collapsedDirection="down"
          size={11}
          tintColor={props.iconColor}
        />
      </Pressable>
      {expanded ? <RequestDetails item={item} /> : null}
    </View>
  );
}

function RequestDetails({ item }: { readonly item: LocalSessionRequestItem }) {
  const gt = useGT();
  return (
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
  );
}

type MachineDiagnosis =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string | null }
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
  const gt = useGT();
  const { item } = props;
  const registry = useContext(RegistryContext);
  const addProject = useAtomCommand(claudeCloudEnvironment.addLocalSessionProject, {
    reportFailure: false,
  });
  const [diagnosis, setDiagnosis] = useState<MachineDiagnosis>({ status: "loading" });
  const loading = diagnosis.status === "loading";
  const [adding, setAdding] = useState<EnvironmentId | null>(null);
  const [addError, setAddError] = useState<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  } | null>(null);
  const addInFlight = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks the server which linked machines can take this request; the answer lives outside React.
  useEffect(() => {
    if (!loading) return;
    let current = true;
    void runAtomCommand(
      registry,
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
        message: failure instanceof Error ? failure.message : null,
      });
    });
    return () => {
      current = false;
    };
  }, [loading, registry, props.environmentId, item.threadId, item.id]);

  const recheck = () => {
    setDiagnosis({ status: "loading" });
  };

  const add = async (machineEnvironmentId: EnvironmentId) => {
    if (addInFlight.current) return;
    addInFlight.current = true;
    setAdding(machineEnvironmentId);
    setAddError(null);
    const result = await addProject({
      environmentId: props.environmentId,
      input: { threadId: item.threadId, turnItemId: item.id, environmentId: machineEnvironmentId },
    }).finally(() => {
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
      message: failure instanceof Error ? failure.message : gt`The project could not be added.`,
    });
  };

  const stateLabel = (state: ClaudeCloudLocalSessionMachineState) =>
    state === "offline"
      ? gt`Offline, system not checked`
      : state === "missing_project"
        ? gt`Missing this project`
        : state === "provider_signed_out"
          ? gt`Claude is not signed in there`
          : gt`Ready, it will start on its own`;
  const { machine: machineName } = item;
  const empty =
    machineName !== undefined
      ? gt`No linked machine is named ${{ machineName }}. Link it in Settings.`
      : item.platform === "windows"
        ? gt`No linked Windows machine. Link one in Settings.`
        : item.platform === "darwin"
          ? gt`No linked Mac. Link one in Settings.`
          : gt`No linked Linux machine. Link one in Settings.`;

  return (
    <View className="gap-2">
      {diagnosis.status === "loading" ? (
        <Text className="font-sans text-xs text-foreground-muted">{gt`Checking machines…`}</Text>
      ) : null}
      {diagnosis.status === "error" ? (
        <Text accessibilityRole="alert" className="font-sans text-xs text-danger-foreground">
          {diagnosis.message ?? gt`The machines could not be checked.`}
        </Text>
      ) : null}
      {diagnosis.status === "ready" && diagnosis.machines.length === 0 ? (
        <Text className="font-sans text-xs text-foreground-muted">{empty}</Text>
      ) : null}
      {diagnosis.status === "ready"
        ? diagnosis.machines.map((machine) => (
            <View key={machine.environmentId} className="gap-1">
              <View className="flex-row items-center gap-2">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                    {machine.label}
                  </Text>
                  <Text
                    className={
                      machine.state === "ready"
                        ? "font-sans text-xs text-success-foreground"
                        : "font-sans text-xs text-foreground-muted"
                    }
                  >
                    {stateLabel(machine.state)}
                  </Text>
                </View>
                {machine.state === "missing_project" ? (
                  <Button
                    label={adding === machine.environmentId ? gt`Adding…` : gt`Add project there`}
                    tone="secondary"
                    size="compact"
                    disabled={adding !== null}
                    onPress={() => void add(machine.environmentId)}
                  />
                ) : null}
              </View>
              {addError?.environmentId === machine.environmentId ? (
                <Text
                  accessibilityRole="alert"
                  className="font-sans text-xs text-danger-foreground"
                >
                  {addError.message}
                </Text>
              ) : null}
            </View>
          ))
        : null}
      <Button
        label={gt`Check again`}
        tone="text"
        size="compact"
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
  const gt = useGT();
  const { item } = props;
  const canAnswer = useAtomValue(
    claudeCloudEnvironment.answerLocalSessionRequest.permissionAtom(props.environmentId),
  );
  const answerCommand = useAtomCommand(claudeCloudEnvironment.answerLocalSessionRequest, {
    reportFailure: false,
  });
  const { machine: machineName, platform } = item;
  const waiting =
    item.status === "pending" && (machineName !== undefined || platform !== undefined);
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
          {item.summary ?? <T>Open a local session?</T>}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          <T>The cloud session asks for work that needs this machine.</T>
        </Text>
      </View>
      <RequestDetails item={item} />
      {waiting ? (
        <Text className="font-sans text-xs text-foreground-muted">
          {machineName !== undefined
            ? gt`Waiting for ${{ machineName }}. It starts there on its own once that machine is on and has this project.`
            : platform === "windows"
              ? gt`Waiting for a Windows machine with this project. Add the project there and it starts on its own.`
              : platform === "darwin"
                ? gt`Waiting for a Mac with this project. Add the project there and it starts on its own.`
                : gt`Waiting for a Linux machine with this project. Add the project there and it starts on its own.`}
        </Text>
      ) : null}
      {waiting && canAnswer ? (
        <LocalSessionMachines environmentId={props.environmentId} item={item} />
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
      {!waiting ? (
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
