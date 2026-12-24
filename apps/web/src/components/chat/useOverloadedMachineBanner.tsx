import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { isMachineOverloaded } from "./overloadedMachine";

interface OverloadedMachineBannerInput {
  readonly environmentId: EnvironmentId | null;
  /** An unsent draft pinned to this machine. */
  readonly offered: boolean;
  /** Undefined when the Run on selector does not offer Claude cloud for this draft. */
  readonly onSendToClaudeCloud: (() => void) | undefined;
}

/** Offers Claude cloud on a new draft whose pinned machine is too strained to start work. */
export function useOverloadedMachineBanner(
  input: OverloadedMachineBannerInput,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(input.environmentId));
  const { onSendToClaudeCloud } = input;
  if (
    !input.offered ||
    onSendToClaudeCloud === undefined ||
    input.environmentId === null ||
    !isMachineOverloaded(config?.hostPressure)
  ) {
    return null;
  }
  return {
    id: `machine-overloaded:${input.environmentId}`,
    variant: "warning",
    group: "environment",
    icon: <TriangleAlertIcon />,
    title: gt`This machine is overloaded`,
    description: gt`New tasks here may stall. Claude cloud runs without using this machine.`,
    actions: (
      <Button size="xs" variant="ghost" onClick={onSendToClaudeCloud}>
        {gt`Send to Claude cloud`}
      </Button>
    ),
  };
}
