import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkNeedsUserAction } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Atom from "effect/reactivity/Atom";

import { scopeThreadRef } from "../environment/scoped.ts";
import { parseThreadKey, setsEqual, threadKey } from "./entities.ts";
import type { SubsessionRow } from "./threadShell.ts";

type SubsessionThread = Pick<OrchestrationV2ThreadShell, "id" | "lineage"> & {
  readonly environmentId: EnvironmentId;
};

export interface SubsessionServerConfig {
  readonly environment: { readonly capabilities: { readonly subsessions?: boolean | undefined } };
}

interface SubsessionShellAtoms {
  readonly delegatedUnderParentAtom: Atom.Atom<ReadonlySet<string>>;
  readonly subsessionUnderParentAtom: Atom.Atom<ReadonlySet<string>>;
  readonly subsessionsOfAtom: (ref: ScopedThreadRef) => Atom.Atom<ReadonlyArray<SubsessionRow>>;
}

const EMPTY_SUBSESSION_ROWS: ReadonlyArray<SubsessionRow> = Object.freeze([]);

/**
 * Subsession nesting for an app that lists them under their parent. Older servers neither cascade
 * archives to subsessions nor accept detaching them, so only environments that advertise the
 * `subsessions` capability nest.
 */
export function createSubsessionAtoms(input: {
  readonly threadShells: SubsessionShellAtoms;
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, SubsessionServerConfig>>;
  readonly labelPrefix: string;
}) {
  const { threadShells, serverConfigsAtom, labelPrefix } = input;

  const subsessionEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
    const ids = new Set<EnvironmentId>();
    for (const [environmentId, config] of get(serverConfigsAtom)) {
      if (config.environment.capabilities.subsessions === true) ids.add(environmentId);
    }
    return ids;
  }).pipe(
    Atom.withEquality(setsEqual<EnvironmentId>),
    Atom.withLabel(`${labelPrefix}-subsession-environments`),
  );

  const nestedSubsessionsAtom = Atom.make((get): ReadonlySet<string> => {
    const all = get(threadShells.subsessionUnderParentAtom);
    if (all.size === 0) return all;
    const supported = get(subsessionEnvironmentIdsAtom);
    let next: Set<string> | null = null;
    for (const key of all) {
      if (supported.has(parseThreadKey(key).environmentId)) continue;
      next ??= new Set(all);
      next.delete(key);
    }
    return next ?? all;
  }).pipe(
    Atom.withEquality(setsEqual<string>),
    Atom.withLabel(`${labelPrefix}-nested-subsessions`),
  );

  // What root lists hide: tasks delegated under a listed parent plus nested subsessions.
  const listedUnderParentAtom = Atom.make((get): ReadonlySet<string> => {
    const delegated = get(threadShells.delegatedUnderParentAtom);
    const nested = get(nestedSubsessionsAtom);
    return nested.size === 0 ? delegated : new Set([...delegated, ...nested]);
  }).pipe(
    Atom.withEquality(setsEqual<string>),
    Atom.withLabel(`${labelPrefix}-listed-under-parent`),
  );

  const allSubsessionRowsAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) =>
      get(subsessionEnvironmentIdsAtom).has(ref.environmentId)
        ? get(threadShells.subsessionsOfAtom(ref))
        : EMPTY_SUBSESSION_ROWS,
    ).pipe(Atom.withLabel(`${labelPrefix}-all-subsession-rows:${key}`));
  });

  const subsessionRowsAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => withoutSettledSubsessions(get(allSubsessionRowsAtomFamily(key)))).pipe(
      Atom.withLabel(`${labelPrefix}-subsession-rows:${key}`),
    ),
  );

  return {
    nestedSubsessionsAtom,
    listedUnderParentAtom,
    /** Rows drawn under the parent: settled subsessions sit in the Settled shelf instead. */
    subsessionRowsAtom: (ref: ScopedThreadRef) => subsessionRowsAtomFamily(threadKey(ref)),
    /** Every subsession the parent's archive cascade and stop reach, settled ones included. */
    allSubsessionRowsAtom: (ref: ScopedThreadRef) => allSubsessionRowsAtomFamily(threadKey(ref)),
  };
}

/** Drops settled subsessions and the rows nested beneath them, which their own row draws. */
function withoutSettledSubsessions(
  rows: ReadonlyArray<SubsessionRow>,
): ReadonlyArray<SubsessionRow> {
  if (!rows.some(({ thread }) => thread.settledOverride === "settled")) return rows;
  const kept: SubsessionRow[] = [];
  let skipDeeperThan: number | null = null;
  for (const row of rows) {
    if (skipDeeperThan !== null && row.depth > skipDeeperThan) continue;
    skipDeeperThan = null;
    if (row.thread.settledOverride === "settled") {
      skipDeeperThan = row.depth;
      continue;
    }
    kept.push(row);
  }
  return kept.length === 0 ? EMPTY_SUBSESSION_ROWS : kept;
}

/**
 * Whether a row's subsessions open on their own: the open thread is one of them, or one of them
 * waits on the user (an approval, a question, or a wait only the user ends).
 */
export function subsessionsOpenThemselves(
  rows: ReadonlyArray<SubsessionRow>,
  openThreadId: ThreadId | null,
): boolean {
  return rows.some(
    ({ thread }) =>
      thread.id === openThreadId ||
      (thread.pendingRuntimeRequest !== null &&
        thread.pendingRuntimeRequest.kind !== "auth_refresh") ||
      backgroundWorkNeedsUserAction(thread.pendingBackgroundTasks ?? []),
  );
}

// The server's archive cascade skips these, matching its own test.
export function subsessionIsLive(thread: OrchestrationV2ThreadShell): boolean {
  return (
    thread.activeRunId !== null ||
    (thread.pendingBackgroundTasks ?? []).some((task) => task.kind === "subagent")
  );
}

/** Subsessions with a run or a background subagent in flight, nested ones included. */
export function runningSubsessionRefs(
  environmentId: EnvironmentId,
  rows: ReadonlyArray<SubsessionRow>,
): ScopedThreadRef[] {
  return rows
    .filter(({ thread }) => subsessionIsLive(thread))
    .map(({ thread }) => scopeThreadRef(environmentId, thread.id));
}

/** Threads one archive of the parent removes: itself plus the subsessions the cascade takes. */
export function archiveThreadCount(rows: ReadonlyArray<SubsessionRow>): number {
  return 1 + rows.filter(({ thread }) => !subsessionIsLive(thread)).length;
}

/** Child threads a provider-native subagent's parents list as pending work while it runs. */
export function pendingSubagentIds(
  rootPendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"],
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlySet<ThreadId> {
  const pending = new Set<ThreadId>();
  const taskLists = [
    rootPendingBackgroundTasks,
    ...shells.map((shell) => shell.pendingBackgroundTasks),
  ];
  for (const tasks of taskLists) {
    for (const task of tasks ?? []) {
      if (task.kind === "subagent" && task.childThreadId !== undefined) {
        pending.add(task.childThreadId);
      }
    }
  }
  return pending;
}

/**
 * Root lists hide a nested subsession only while its parent's row renders. Under a parent the
 * list does not render (a folded shelf, past the settled page, a closed folder) the subsession
 * keeps its own root row. Deeper subsessions follow the subsession that draws them.
 */
export function keepSubsessionsOfUnrenderedParents(input: {
  readonly underParent: ReadonlySet<string>;
  readonly nestedSubsessions: ReadonlySet<string>;
  readonly threads: ReadonlyArray<SubsessionThread>;
  /** Thread keys of the rows the list renders. */
  readonly renderedKeys: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { underParent, nestedSubsessions, threads, renderedKeys } = input;
  if (nestedSubsessions.size === 0) return underParent;
  let next: Set<string> | null = null;
  for (const thread of threads) {
    const parentId = thread.lineage.parentThreadId;
    if (parentId === null) continue;
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!nestedSubsessions.has(key)) continue;
    const parentKey = threadKey({ environmentId: thread.environmentId, threadId: parentId });
    if (nestedSubsessions.has(parentKey) || renderedKeys.has(parentKey)) continue;
    next ??= new Set(underParent);
    next.delete(key);
  }
  return next ?? underParent;
}
