import type { ActionsStatus } from "@t3tools/contracts/actions";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleMinusIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleXIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";

import { actionsStatusTone, type ActionsTone } from "./actionsRun.logic";

const ICONS = {
  queued: CircleDashedIcon,
  in_progress: CircleDotIcon,
  waiting: CirclePauseIcon,
  success: CircleCheckIcon,
  failure: CircleXIcon,
  cancelled: CircleSlashIcon,
  skipped: CircleMinusIcon,
  neutral: CircleMinusIcon,
} as const satisfies Record<ActionsStatus, LucideIcon>;

export const ACTIONS_TONE_CLASS = {
  success: "text-success",
  danger: "text-destructive",
  warning: "text-warning",
  muted: "text-muted-foreground",
} as const satisfies Record<ActionsTone, string>;

/** Static on purpose: a running run is shown by its glyph, not by a spinner that repaints. */
export function ActionsStatusIcon({
  status,
  className,
}: {
  readonly status: ActionsStatus;
  readonly className?: string;
}) {
  const Icon = ICONS[status];
  return (
    <Icon
      aria-hidden
      className={cn("size-4 shrink-0", ACTIONS_TONE_CLASS[actionsStatusTone(status)], className)}
    />
  );
}
