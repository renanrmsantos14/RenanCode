import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import { resolveT3McpSummaryAction } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";
import { MonitorIcon } from "lucide-react";
import { useEffect, useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** How long after its last computer_* call a thread still counts as controlling the screen. */
export const COMPUTER_CONTROL_WINDOW_MS = 30_000;

/** When the thread last touched the screen; a call still running counts from its last update. */
export function lastComputerUseMs(
  rows: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
): number | null {
  for (let index = rows.length - 1; index >= 0; index--) {
    const item = rows[index]!.item;
    if (item.type !== "dynamic_tool") continue;
    if (resolveT3McpSummaryAction(item.toolName, undefined) !== "computer") continue;
    return DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
  }
  return null;
}

export function isComputerControlActive(lastUseMs: number | null, nowMs: number): boolean {
  return lastUseMs !== null && nowMs - lastUseMs < COMPUTER_CONTROL_WINDOW_MS;
}

export function useComputerControlActive(lastUseMs: number | null): boolean {
  // The call time whose window is open; a newer call keeps the banner up until its own timer fires.
  const [openFor, setOpenFor] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the wall clock and sets timers to show and hide the banner; no repainting
  useEffect(() => {
    if (lastUseMs === null || !isComputerControlActive(lastUseMs, Date.now())) return;
    const show = setTimeout(() => setOpenFor(lastUseMs), 0);
    const hide = setTimeout(
      () => setOpenFor(null),
      lastUseMs + COMPUTER_CONTROL_WINDOW_MS - Date.now(),
    );
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [lastUseMs]);
  return openFor !== null && lastUseMs !== null && lastUseMs >= openFor;
}

export function computerControlBannerItem(
  input: { readonly onStop: (() => void) | null },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: "computer-control",
    variant: "warning",
    group: "environment",
    icon: <MonitorIcon aria-hidden="true" />,
    title: resolve(msg("Agent is controlling the screen")),
    description: resolve(msg("It can see this computer's screen and use its mouse and keyboard.")),
    ...(input.onStop === null
      ? {}
      : {
          actions: (
            <Button size="xs" variant="outline" onClick={input.onStop}>
              {resolve(msg("Stop"))}
            </Button>
          ),
        }),
  };
}
