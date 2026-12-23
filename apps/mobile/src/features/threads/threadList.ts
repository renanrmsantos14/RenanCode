import {
  buildThreadListRowItems as buildSharedThreadListRowItems,
  createThreadListTimeLabelResolver,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListItem,
  type ThreadListRowItem as SharedThreadListRowItem,
  threadListRowsAreEqual as sharedThreadListRowsAreEqual,
  type ThreadListThreadRow as SharedThreadListThreadRow,
  type ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  effectiveSnoozed,
  snoozeWakeLabel,
  resolveSnoozePresets,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { mSource, msg, part as gtPart, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

type SharedRowItem = SharedThreadListRowItem<PendingNewTask>;

export interface ThreadListThreadRow extends SharedThreadListThreadRow {
  /** Set on a subsession listed under its parent: 1 for a direct child, 2 for its own child. */
  readonly subsessionDepth?: number;
}

/** What a parent shows under its row: nested subsessions and its provider-native subagents. */
export interface ThreadListSubsessionBlock {
  readonly rows: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly depth: number;
  }>;
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly runningSubsessions: number;
  readonly runningSubagents: number;
  readonly expanded: boolean;
  readonly subagentsExpanded: boolean;
}

export interface ThreadListSubsessionsToggleItem {
  readonly type: "list-subsessions-toggle";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly count: number;
  readonly running: number;
  readonly expanded: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListSubagentGroupItem {
  readonly type: "list-subagent-group";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly running: number;
  readonly expanded: boolean;
  readonly showTrailingDivider: boolean;
}

export type ThreadListRowItem =
  | Exclude<SharedRowItem, { readonly type: "list-thread" }>
  | ThreadListThreadRow
  | ThreadListSubsessionsToggleItem
  | ThreadListSubagentGroupItem;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-thread" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-subsessions-toggle" ||
    value.type === "list-subagent-group" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-settled-shelf"
  );
}

export function threadListRowsAreEqual(
  previous: ThreadListRowItem,
  item: ThreadListRowItem,
): boolean {
  switch (item.type) {
    case "list-subsessions-toggle":
      return (
        previous.type === "list-subsessions-toggle" &&
        previous.key === item.key &&
        previous.count === item.count &&
        previous.running === item.running &&
        previous.expanded === item.expanded &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "list-subagent-group":
      return (
        previous.type === "list-subagent-group" &&
        previous.key === item.key &&
        previous.running === item.running &&
        previous.expanded === item.expanded &&
        previous.showTrailingDivider === item.showTrailingDivider &&
        previous.subagents.length === item.subagents.length &&
        previous.subagents.every((shell, index) => shell === item.subagents[index])
      );
    default:
      if (
        previous.type === "list-subsessions-toggle" ||
        previous.type === "list-subagent-group" ||
        (previous.type === "list-thread" &&
          item.type === "list-thread" &&
          previous.subsessionDepth !== item.subsessionDepth)
      ) {
        return false;
      }
      return sharedThreadListRowsAreEqual(previous, item);
  }
}

/** The shared rows, with each parent's subsessions and subagents listed under it. */
export function buildThreadListRowItems(
  input: Parameters<typeof buildSharedThreadListRowItems<PendingNewTask>>[0] & {
    /** Subsessions listed under their parent, keyed by `environmentId:threadId`. */
    readonly subsessions?: ReadonlyMap<string, ThreadListSubsessionBlock>;
  },
): ThreadListRowItem[] {
  const { subsessions, ...shared } = input;
  const rows = buildSharedThreadListRowItems<PendingNewTask>(shared);
  if (subsessions === undefined || subsessions.size === 0) return rows;
  const resolve = input.resolve ?? mSource;
  const { queuedThreadKeys } = input;
  const timeLabel = createThreadListTimeLabelResolver(resolve);
  const withSubsessions = rows.flatMap((entry): ThreadListRowItem[] => {
    if (entry.type !== "list-thread") return [entry];
    const { thread } = entry.item;
    const block = subsessions.get(`${thread.environmentId}:${thread.id}`);
    if (block === undefined) return [entry];
    const base = `${thread.environmentId}:${thread.id}`;
    const nested: ThreadListRowItem[] = [
      {
        type: "list-subsessions-toggle",
        key: `list-subsessions:${base}`,
        environmentId: thread.environmentId,
        threadId: thread.id,
        count: block.rows.length,
        running: block.runningSubsessions,
        expanded: block.expanded,
        showTrailingDivider: false,
      },
    ];
    if (block.expanded) {
      for (const row of block.rows) {
        const snoozed =
          input.snoozeLabelNow !== undefined &&
          effectiveSnoozed(row.thread, { now: input.snoozeLabelNow });
        const rowItem: ThreadListItem = {
          thread: row.thread,
          variant: "card",
          snoozed,
          pinned: row.thread.pinnedAt != null,
          wokeAt: null,
          isLast: false,
        };
        const snoozeWakeLabelText =
          snoozed && row.thread.snoozedUntil != null && input.snoozeLabelNow !== undefined
            ? snoozeWakeLabel(row.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve)
            : undefined;
        nested.push({
          type: "list-thread",
          key: `list-thread:${row.thread.environmentId}:${row.thread.id}`,
          item: rowItem,
          snoozeWakeLabelText,
          timeLabel: timeLabel(rowItem, snoozeWakeLabelText !== undefined),
          showTrailingDivider: false,
          hasQueuedMessages:
            queuedThreadKeys?.has(`${row.thread.environmentId}:${row.thread.id}`) === true,
          reorderSupported: false,
          canMoveUp: false,
          canMoveDown: false,
          subsessionDepth: row.depth,
        });
      }
      if (block.subagents.length > 0) {
        nested.push({
          type: "list-subagent-group",
          key: `list-subagents:${base}`,
          environmentId: thread.environmentId,
          threadId: thread.id,
          subagents: block.subagents,
          running: block.runningSubagents,
          expanded: block.subagentsExpanded,
          showTrailingDivider: false,
        });
      }
    }
    return [entry, ...nested];
  });
  return withSubsessions.map((entry, index) => {
    if (
      entry.type !== "list-thread" &&
      entry.type !== "list-pending" &&
      entry.type !== "list-subsessions-toggle" &&
      entry.type !== "list-subagent-group"
    ) {
      return entry;
    }
    const next = withSubsessions[index + 1];
    // A parent and its nested rows read as one block; only the next root row earns a divider.
    const showTrailingDivider =
      (next?.type === "list-thread" && next.subsessionDepth === undefined) ||
      (next?.type === "list-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

export function resolveThreadListSnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  const bySettings = new Map<
    ReadonlyArray<SnoozePresetSetting> | undefined,
    ReadonlyArray<SnoozePreset>
  >();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      let presets = bySettings.get(settings);
      if (!presets) {
        presets = resolveSnoozePresets(date, settings ? { presets: settings } : {}, resolve);
        bySettings.set(settings, presets);
      }
      return [environmentId, presets];
    }),
  );
}

export function threadListShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListRowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: ThreadListVariant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
  ]
    .filter(Boolean)
    .join(", ");
}
