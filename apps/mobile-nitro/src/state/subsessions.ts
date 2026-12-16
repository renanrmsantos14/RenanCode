import { arrayElementsEqual, parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  createSubsessionAtoms,
  pendingSubagentIds,
  runningSubsessionRefs,
} from "@t3tools/client-runtime/state/subsessions";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type { SubsessionRow } from "@t3tools/client-runtime/state/threads";
import type { OrchestrationV2ThreadShell, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./registry.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";
import { environmentThreadShells } from "./threads.ts";

const subsessionAtoms = createSubsessionAtoms({
  threadShells: environmentThreadShells,
  serverConfigsAtom: environmentServerConfigsAtom,
  labelPrefix: "nitro",
});

/** What root lists hide: delegated tasks and subsessions nested under a listed parent. */
export const listedUnderParentAtom = subsessionAtoms.listedUnderParentAtom;

export interface SubsessionTree {
  readonly rows: ReadonlyArray<SubsessionRow>;
  /** The parent's subagents (not subsessions), newest first as the runtime orders them. */
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  /** Subagents with work in flight, a background task of the parent included. */
  readonly activeSubagentIds: ReadonlyArray<ThreadId>;
}

const EMPTY_TREES: ReadonlyMap<string, SubsessionTree> = new Map();

function treesEqual(
  left: ReadonlyMap<string, SubsessionTree>,
  right: ReadonlyMap<string, SubsessionTree>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, tree] of left) {
    const other = right.get(key);
    if (
      other === undefined ||
      tree.rows !== other.rows ||
      !arrayElementsEqual(tree.subagents, other.subagents) ||
      !arrayElementsEqual(tree.activeSubagentIds, other.activeSubagentIds)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Subsessions, and the subagents shown beside them, by parent thread key. One subscription holds
 * every parent that has subsessions; a list without any never reads a per-row atom.
 */
export const subsessionTreesAtom = Atom.make((get): ReadonlyMap<string, SubsessionTree> => {
  const nested = get(environmentThreadShells.subsessionUnderParentAtom);
  if (nested.size === 0) return EMPTY_TREES;
  const parents = new Set<string>();
  for (const key of nested) {
    const ref = parseThreadKey(key);
    const parentId = get(environmentThreadShells.threadShellAtom(ref))?.lineage.parentThreadId;
    if (parentId == null) continue;
    parents.add(threadKey({ environmentId: ref.environmentId, threadId: parentId }));
  }
  const trees = new Map<string, SubsessionTree>();
  for (const key of parents) {
    const ref = parseThreadKey(key);
    const rows = get(subsessionAtoms.subsessionRowsAtom(ref));
    if (rows.length === 0) continue;
    const subagents = get(environmentThreadShells.descendantSubagentsAtom(ref));
    const pending = pendingSubagentIds(
      get(environmentThreadShells.threadShellAtom(ref))?.pendingBackgroundTasks,
      subagents,
    );
    trees.set(key, {
      rows,
      subagents,
      activeSubagentIds: subagents
        .filter((shell) => isSubagentShellActive(shell) || pending.has(shell.id))
        .map((shell) => shell.id),
    });
  }
  return trees.size === 0 ? EMPTY_TREES : trees;
}).pipe(Atom.withEquality(treesEqual), Atom.withLabel("nitro-subsession-trees"));

/** The user's open or closed choice per parent, in memory; null follows what needs the rows shown. */
const expandedChoiceAtomFamily = Atom.family((key: string) =>
  Atom.make<boolean | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`nitro-subsessions-expanded:${key}`),
  ),
);

const subagentsExpandedAtomFamily = Atom.family((key: string) =>
  Atom.make<boolean>(false).pipe(Atom.keepAlive, Atom.withLabel(`nitro-subagents-expanded:${key}`)),
);

/** Every parent's choice at once, so the list reads one atom instead of one per row. */
export const subsessionChoicesAtom = Atom.make((get) => {
  const choices = new Map<string, boolean>();
  const subagents = new Set<string>();
  for (const key of get(subsessionTreesAtom).keys()) {
    const choice = get(expandedChoiceAtomFamily(key));
    if (choice !== null) choices.set(key, choice);
    if (get(subagentsExpandedAtomFamily(key))) subagents.add(key);
  }
  return { choices, subagents };
}).pipe(
  Atom.withEquality(
    (
      left: { choices: ReadonlyMap<string, boolean>; subagents: ReadonlySet<string> },
      right: { choices: ReadonlyMap<string, boolean>; subagents: ReadonlySet<string> },
    ) =>
      left.choices.size === right.choices.size &&
      [...left.choices].every(([key, value]) => right.choices.get(key) === value) &&
      left.subagents.size === right.subagents.size &&
      [...left.subagents].every((key) => right.subagents.has(key)),
  ),
  Atom.withLabel("nitro-subsession-choices"),
);

export function setSubsessionsExpanded(ref: ScopedThreadRef, expanded: boolean): void {
  appAtomRegistry.set(expandedChoiceAtomFamily(threadKey(ref)), expanded);
}

export function toggleSubagentsExpanded(ref: ScopedThreadRef): void {
  const atom = subagentsExpandedAtomFamily(threadKey(ref));
  appAtomRegistry.set(atom, !appAtomRegistry.get(atom));
}

export function readSubsessionRows(ref: ScopedThreadRef): ReadonlyArray<SubsessionRow> {
  return appAtomRegistry.get(subsessionAtoms.subsessionRowsAtom(ref));
}

/** Subsessions under `ref`, nested ones included, with a run or a background subagent in flight. */
export function readRunningSubsessionRefs(ref: ScopedThreadRef): ScopedThreadRef[] {
  return runningSubsessionRefs(ref.environmentId, readSubsessionRows(ref));
}

/**
 * A subsession whose parent the list does not draw (folded shelf, past the settled page, closed
 * folder) keeps its own root row; deeper ones follow the subsession that draws them.
 */
export function keepSubsessionsOfUnrenderedParents(input: {
  readonly hidden: ReadonlySet<string>;
  readonly nested: ReadonlySet<string>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly id: ThreadId;
    readonly lineage: { readonly parentThreadId: ThreadId | null };
  }>;
  readonly renderedKeys: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { hidden, nested, threads, renderedKeys } = input;
  let next: Set<string> | null = null;
  for (const thread of threads) {
    const parentId = thread.lineage.parentThreadId;
    if (parentId === null) continue;
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!nested.has(key) || !hidden.has(key)) continue;
    const parentKey = threadKey({ environmentId: thread.environmentId, threadId: parentId });
    if (nested.has(parentKey) || renderedKeys.has(parentKey)) continue;
    next ??= new Set(hidden);
    next.delete(key);
  }
  return next ?? hidden;
}

/** Whether the thread is nested under a parent in the list, so it can be detached. */
export function readIsNestedSubsession(ref: ScopedThreadRef): boolean {
  return appAtomRegistry.get(environmentThreadShells.subsessionUnderParentAtom).has(threadKey(ref));
}

/** Waits for the thread's runtime to settle, or for the thread to leave the live store. */
export function waitForThreadIdle(ref: ScopedThreadRef, timeoutMs = 15_000): Promise<boolean> {
  const atom = environmentThreadShells.threadShellAtom(ref);
  return new Promise((resolve) => {
    let done = false;
    let release = () => {};
    const finish = (result: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      queueMicrotask(() => release());
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    release = appAtomRegistry.subscribe(
      atom,
      (thread) => {
        if (thread === null || threadRuntimeCanArchive(thread.runtime)) finish(true);
      },
      { immediate: true },
    );
    if (done) queueMicrotask(() => release());
  });
}
