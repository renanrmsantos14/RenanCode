import { useMessages } from "gt-react";
import { CheckIcon, CircleIcon } from "lucide-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  cancelPreparingDraft,
  forcePreparingDraftToCloud,
  type DraftId,
  type PlacementRecord,
  type PreparingDraft,
} from "../../composerDraftStore";
import { useEnvironmentPresentation } from "../../state/presentation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  machineName,
  placementRecordLabel,
  preparingActionLabels,
  preparingStageLabel,
} from "./composerSend.logic";

function useMachineLabel(environmentId: EnvironmentId | null): string | null {
  return useEnvironmentPresentation(environmentId).presentation?.entry.target.label ?? null;
}

const STAGE_ORDER = { machine: 0, deciding: 1, starting: 2 } as const;

function StepMarker(props: { state: "done" | "active" | "pending" }) {
  if (props.state === "active") return <Spinner size="sm" aria-hidden="true" />;
  if (props.state === "done") {
    return <CheckIcon aria-hidden className="size-3.5 text-success" />;
  }
  return <CircleIcon aria-hidden className="size-3.5 text-muted-foreground/60" />;
}

function PreparingCard(props: { draftId: DraftId; preparing: PreparingDraft }) {
  const resolve = useMessages();
  const { preparing } = props;
  const machineLabel = useMachineLabel(preparing.machineEnvironmentId);
  const current = STAGE_ORDER[preparing.stage];
  const actions = preparingActionLabels(resolve);
  const stateOf = (index: number) =>
    index < current ? "done" : index === current ? "active" : "pending";
  const machineStep =
    current > 0
      ? [machineName(machineLabel, resolve), preparing.machineReason].filter(Boolean).join(" · ")
      : preparingStageLabel({ stage: "machine", target: null }, machineLabel, resolve);
  const steps = [
    { key: "machine", label: machineStep },
    {
      key: "deciding",
      label: preparingStageLabel({ stage: "deciding", target: null }, machineLabel, resolve),
    },
    {
      key: "starting",
      label: preparingStageLabel(
        { stage: "starting", target: preparing.target },
        preparing.target === "cloud" ? null : machineLabel,
        resolve,
      ),
    },
  ];
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="draft-placement-card"
      className="rounded-xl border border-border bg-card px-3 py-2.5 text-sm text-card-foreground"
    >
      <ol className="flex flex-col gap-1.5">
        {steps.map(({ key, label }, index) => (
          <li
            key={key}
            aria-current={index === current ? "step" : undefined}
            className="flex items-center gap-2"
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              <StepMarker state={stateOf(index)} />
            </span>
            <span className={index > current ? "text-muted-foreground" : "text-foreground"}>
              {label}
            </span>
          </li>
        ))}
      </ol>
      {preparing.stage === "starting" ? null : (
        <div className="mt-2 flex justify-end gap-1.5">
          <Button size="xs" variant="ghost" onClick={() => cancelPreparingDraft(props.draftId)}>
            {actions.cancel}
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => forcePreparingDraftToCloud(props.draftId)}
          >
            {actions.sendToCloud}
          </Button>
        </div>
      )}
    </div>
  );
}

function RecordLine(props: { record: PlacementRecord }) {
  const resolve = useMessages();
  const { record } = props;
  const machineLabel = useMachineLabel(
    record.placement === "machine" ? record.environmentId : null,
  );
  const text = [placementRecordLabel(record, machineLabel, resolve), record.reason]
    .filter(Boolean)
    .join(" · ");
  return (
    <div data-testid="draft-placement-record" className="px-1 py-1 text-xs text-muted-foreground">
      {text}
    </div>
  );
}

export function DraftPlacementCard(
  props:
    | { mode: "preparing"; draftId: DraftId; preparing: PreparingDraft }
    | { mode: "record"; record: PlacementRecord },
) {
  return props.mode === "preparing" ? (
    <PreparingCard draftId={props.draftId} preparing={props.preparing} />
  ) : (
    <RecordLine record={props.record} />
  );
}
