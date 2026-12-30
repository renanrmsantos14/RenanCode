import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { hostPressureTitle } from "@t3tools/client-runtime/host-pressure-dismissals";
import {
  isMachineWaking,
  machineRowStatus,
  machineWakeAction,
  type MachineWakeStatus,
} from "@t3tools/client-runtime/state/machineWake";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PowerIcon, ServerIcon } from "lucide-react";
import { type ComponentProps, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import {
  type EnvironmentPresentation,
  useEnvironmentMachines,
  useEnvironments,
} from "../../state/environments";
import { machineWake } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { RailDot } from "./RailDot";
import { useStrainedMachines } from "./SidebarHostPressureWarning";

/** A first connection attempt, or a host still approving this device, is not a problem yet. */
function isConnectionDown({ connection }: EnvironmentPresentation): boolean {
  switch (connection.phase) {
    case "offline":
    case "error":
    case "unsupported":
      return true;
    case "reconnecting":
      return connection.error !== null && connection.awaitingApproval !== true;
    default:
      return false;
  }
}

type ConnectionPresentation = EnvironmentPresentation["connection"];

/** Apart from its row, so only a machine being turned on ticks every second. */
function MachineWakingText({
  connection,
  wake,
}: {
  readonly connection: ConnectionPresentation;
  readonly wake: MachineWakeStatus;
}) {
  const messages = useMessages();
  return machineRowStatus(connection, wake, useNowSecond(), messages).text;
}

/** Mounted only while the popover is open: a wake status asks every linked machine if it answers. */
function MachineRow({
  machine,
}: {
  readonly machine: Pick<EnvironmentPresentation, "environmentId" | "label" | "connection"> & {
    readonly kind: ComponentProps<typeof EnvironmentMachineIcon>["kind"];
    readonly status: string;
    readonly dotClassName: string;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, label, connection } = machine;
  const wake = useAtomValue(machineWake.statusAtom(environmentId));
  const turnOn = useAtomCommand(machineWake.wake, { reportFailure: false });
  const waking = isMachineWaking(wake);
  const action = machineWakeAction(wake, messages);
  // From the first render, so the text does not change once the wake lookup answers.
  const row =
    connection.phase === "connected" ? null : machineRowStatus(connection, wake, 0, messages);
  const dotClassName = waking
    ? "bg-warning"
    : row?.tone === "idle" && connection.phase === "reconnecting"
      ? connectionPhaseDotClassName("offline")
      : machine.dotClassName;

  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <EnvironmentMachineIcon
          kind={machine.kind}
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{label}</span>
          <span className="block text-muted-foreground tabular-nums">
            {waking ? (
              <MachineWakingText connection={connection} wake={wake} />
            ) : (
              (row?.text ?? machine.status)
            )}
          </span>
        </span>
        {action === null ? null : (
          <Button
            size="xs"
            variant="outline"
            aria-label={`${action}, ${label}`}
            title={gt`Send a Wake-on-LAN packet from a linked machine on the same network.`}
            onClick={() => void turnOn(environmentId)}
          >
            <PowerIcon />
            {action}
          </Button>
        )}
        <ConnectionStatusDot dotClassName={dotClassName} />
      </div>
      <div className="-mx-1 empty:hidden">
        <ThreadDetailsMachineLoad environmentId={environmentId} compact />
      </div>
    </li>
  );
}

export function MachinesRailItem() {
  const gt = useGT();
  const messages = useMessages();
  const { environments } = useEnvironments();
  const machineKinds = useEnvironmentMachines();
  const { strained } = useStrainedMachines();
  const [open, setOpen] = useState(false);
  const pressureById = new Map(strained.map((entry) => [entry.environmentId, entry.kinds[0]!]));
  const machines = environments
    .filter((environment) => environment.entry.enabled)
    .map((environment) => {
      const pressure = pressureById.get(environment.environmentId);
      return {
        environmentId: environment.environmentId,
        label: environment.label,
        connection: environment.connection,
        kind: machineKinds.get(environment.environmentId) ?? ("server" as const),
        status:
          pressure === undefined
            ? connectionStatusTitle(environment.connection, messages)
            : messages(hostPressureTitle(pressure, null)),
        dotClassName:
          pressure === undefined
            ? connectionPhaseDotClassName(environment.connection.phase)
            : "bg-warning",
        hasProblem: pressure !== undefined || isConnectionDown(environment),
      };
    });
  if (machines.length === 0) return null;
  const problems = machines.filter((machine) => machine.hasProblem);

  return (
    <SidebarMenuItem className="shrink-0">
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger render={<SidebarMenuButton data-rail-machines="" size="icon" />} />
          }
          label={
            <>
              <T>Machines</T>
              {problems.map((machine) => (
                <div key={machine.environmentId}>{`${machine.label}: ${machine.status}`}</div>
              ))}
            </>
          }
          side="right"
        >
          <ServerIcon />
          <span className="sr-only">
            <T>Machines</T>
            {problems.map((machine) => `, ${machine.label}: ${machine.status}`).join("")}
          </span>
        </SharedTooltipTrigger>
        <PopoverPopup side="right" align="end" padding="compact" width="md">
          <PopoverTitle>
            <T>Machines</T>
          </PopoverTitle>
          <ul className="mt-2 flex flex-col gap-3">
            {machines.map((machine) => (
              <MachineRow key={machine.environmentId} machine={machine} />
            ))}
          </ul>
          <div className="mt-3 flex justify-end border-t border-border/60 pt-2">
            <Button
              render={<Link to="/settings/connections" onClick={() => setOpen(false)} />}
              size="xs"
              variant="ghost"
            >
              {gt`Environments`}
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
      {problems.length > 0 ? <RailDot className="bg-warning" /> : null}
    </SidebarMenuItem>
  );
}
