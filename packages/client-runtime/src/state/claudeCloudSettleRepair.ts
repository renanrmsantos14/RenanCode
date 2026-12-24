import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isClaudeCloudThreadId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentShellStatus } from "./shell.ts";
import type { AtomCommand } from "./runtime.ts";

type Target<I> = { readonly environmentId: EnvironmentId; readonly input: I };

interface CopyToSettle {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** When this copy was last settled, reopened, snoozed or pinned; 0 if never. */
  readonly triagedAtMs: number;
}

export interface CloudSettleRepairPlan {
  /** Copies left open while a copy listed by another environment was settled later. */
  readonly settle: ReadonlyArray<CopyToSettle & { readonly settledAtMs: number }>;
  /** Environments whose shell left the session out and may hold it settled; a read decides. */
  readonly lookups: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly copies: ReadonlyArray<CopyToSettle>;
  }>;
}

export interface CloudSettleRepairEnvironment {
  readonly environmentId: EnvironmentId;
  /** Only a synchronized shell is the server's state, and only its environment takes commands. */
  readonly live: boolean;
  readonly snapshot: Pick<OrchestrationV2ShellSnapshot, "threads" | "olderSettled"> | null;
}

const BUSY_STATUSES: ReadonlyArray<string> = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
];

const millis = (time: DateTime.Utc | null | undefined) =>
  time == null ? 0 : DateTime.toEpochMillis(time);

const settledAtMs = (thread: OrchestrationV2ThreadShell | undefined) =>
  thread?.settledOverride === "settled" ? millis(thread.settledAt) : 0;

const triagedAtMs = (thread: OrchestrationV2ThreadShell) =>
  Math.max(
    millis(thread.settledAt),
    millis(thread.unsettledAt),
    millis(thread.snoozedAt),
    millis(thread.pinnedAt),
  );

const canSettle = (thread: OrchestrationV2ThreadShell) =>
  thread.settledOverride !== "settled" &&
  thread.activeRunId === null &&
  thread.pendingRuntimeRequest === null &&
  !BUSY_STATUSES.includes(thread.status);

/**
 * Each environment keeps its own Settled for the same Claude cloud session, and a shell lists only
 * its newest settled threads. A copy left open (its machine was off, mirrored the session later, or
 * another one settled it by itself) would be listed again once the settled copy leaves its shell.
 */
export function planCloudSettleRepairs(
  environments: ReadonlyArray<CloudSettleRepairEnvironment>,
): CloudSettleRepairPlan {
  const copies = new Map<
    ThreadId,
    Array<{ environmentId: EnvironmentId; live: boolean; thread: OrchestrationV2ThreadShell }>
  >();
  for (const { environmentId, live, snapshot } of environments) {
    for (const thread of snapshot?.threads ?? []) {
      if (!isClaudeCloudThreadId(thread.id)) continue;
      const list = copies.get(thread.id) ?? [];
      list.push({ environmentId, live, thread });
      copies.set(thread.id, list);
    }
  }
  const trimmed = environments.filter(
    ({ live, snapshot }) => live && (snapshot?.olderSettled?.counts.length ?? 0) > 0,
  );
  const settle: Array<CloudSettleRepairPlan["settle"][number]> = [];
  const lookups: Array<CloudSettleRepairPlan["lookups"][number]> = [];
  for (const threadId of [...copies.keys()].sort()) {
    const list = copies.get(threadId)!;
    const listedSettledAtMs = Math.max(...list.map((copy) => settledAtMs(copy.thread)));
    const unknown: Array<CopyToSettle> = [];
    for (const copy of list) {
      if (!copy.live || !canSettle(copy.thread)) continue;
      const open = {
        environmentId: copy.environmentId,
        threadId,
        triagedAtMs: triagedAtMs(copy.thread),
      };
      if (listedSettledAtMs > open.triagedAtMs)
        settle.push({ ...open, settledAtMs: listedSettledAtMs });
      else unknown.push(open);
    }
    if (unknown.length === 0) continue;
    for (const { environmentId } of trimmed) {
      if (list.some((copy) => copy.environmentId === environmentId)) continue;
      lookups.push({ environmentId, threadId, copies: unknown });
    }
  }
  return { settle, lookups };
}

/**
 * Settles the open copies `planCloudSettleRepairs` finds. Mounted with the shells, so any client
 * connected to two environments brings them to the same Settled without the user acting again.
 */
export function createClaudeCloudSettleRepair<R, E, SE, RE>(input: {
  readonly runtime: Atom.AtomRuntime<R, E>;
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly shellStatusAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellStatus>;
  readonly settle: AtomCommand<Target<{ threadId: ThreadId }>, unknown, SE>;
  readonly readFamily: AtomCommand<Target<{ threadId: ThreadId }>, OrchestrationV2ThreadFamily, RE>;
}) {
  // Once per app run: a copy the server refuses to settle is not sent again on every shell change,
  // and a session an environment does not hold settled is not read again.
  const sent = new Set<string>();
  const read = new Map<string, number>();

  const settleOnce = (
    registry: AtomRegistry.AtomRegistry,
    copy: CopyToSettle,
    sourceSettledAtMs: number,
  ) =>
    Effect.suspend(() => {
      const key = `${copy.environmentId}\0${copy.threadId}\0${sourceSettledAtMs}`;
      if (sourceSettledAtMs <= copy.triagedAtMs || sent.has(key)) return Effect.void;
      // Marked once answered: a repair restarted by a shell change sends an interrupted one again.
      return input.settle
        .run(registry, { environmentId: copy.environmentId, input: { threadId: copy.threadId } })
        .pipe(
          Effect.exit,
          Effect.map(() => void sent.add(key)),
        );
    });

  const repair = Effect.fn("ClaudeCloudSettleRepair.repair")(function* (
    registry: AtomRegistry.AtomRegistry,
    plan: CloudSettleRepairPlan,
  ) {
    for (const copy of plan.settle) yield* settleOnce(registry, copy, copy.settledAtMs);
    for (const { environmentId, threadId, copies } of plan.lookups) {
      const key = `${environmentId}\0${threadId}`;
      let found = read.get(key);
      if (found === undefined) {
        const family = yield* Effect.exit(
          input.readFamily.run(registry, { environmentId, input: { threadId } }),
        );
        found = Exit.isSuccess(family)
          ? settledAtMs(family.value.threads.find((thread) => thread.id === threadId))
          : 0;
        read.set(key, found);
      }
      for (const copy of copies) yield* settleOnce(registry, copy, found);
    }
  });

  // A string, so shell changes that leave the plan as it was do not restart the repair.
  const planAtom = Atom.make((get) =>
    JSON.stringify(
      planCloudSettleRepairs(
        get(input.environmentIdsAtom).map((environmentId) => ({
          environmentId,
          live: get(input.shellStatusAtom(environmentId)) === "live",
          snapshot: get(input.snapshotAtom(environmentId)),
        })),
      ),
    ),
  );
  return input.runtime.atom((get) =>
    repair(get.registry, JSON.parse(get(planAtom)) as CloudSettleRepairPlan),
  );
}
