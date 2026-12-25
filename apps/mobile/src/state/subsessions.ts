import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { SubsessionRow } from "@t3tools/client-runtime/state/threads";
import {
  createSubsessionAtoms,
  runningSubsessionRefs,
} from "@t3tools/client-runtime/state/subsessions";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { environmentThreadShells } from "./threads";

const subsessionAtoms = createSubsessionAtoms({
  threadShells: environmentThreadShells,
  serverConfigsAtom: environmentServerConfigsAtom,
  labelPrefix: "mobile",
});

const { listedUnderParentAtom, nestedSubsessionsAtom } = subsessionAtoms;

/** Subsessions under `ref`, nested ones included, with a run or a background subagent in flight. */
export function readRunningSubsessionRefs(ref: ScopedThreadRef): ScopedThreadRef[] {
  return runningSubsessionRefs(
    ref.environmentId,
    appAtomRegistry.get(subsessionAtoms.allSubsessionRowsAtom(ref)),
  );
}

/** The user's open or closed choice per thread, in memory; null follows what needs it shown. */
function createChoiceAtomFamily(label: string) {
  return Atom.family((key: string) =>
    Atom.make<boolean | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`${label}:${key}`)),
  );
}

const subsessionsExpandedChoiceAtomFamily = createChoiceAtomFamily("mobile-subsessions-expanded");
const subagentsExpandedChoiceAtomFamily = createChoiceAtomFamily("mobile-subagents-expanded");

export function setSubsessionsExpandedChoice(ref: ScopedThreadRef, expanded: boolean): void {
  appAtomRegistry.set(subsessionsExpandedChoiceAtomFamily(threadKey(ref)), expanded);
}

export function setSubagentsExpandedChoice(ref: ScopedThreadRef, expanded: boolean): void {
  appAtomRegistry.set(subagentsExpandedChoiceAtomFamily(threadKey(ref)), expanded);
}

interface SubsessionParentState {
  readonly rows: ReadonlyArray<SubsessionRow>;
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly subsessionsChoice: boolean | null;
  readonly subagentsChoice: boolean | null;
}

const EMPTY_PARENTS: ReadonlyMap<string, SubsessionParentState> = new Map();

function sameShells(
  left: ReadonlyArray<OrchestrationV2ThreadShell>,
  right: ReadonlyArray<OrchestrationV2ThreadShell>,
): boolean {
  return left.length === right.length && left.every((shell, index) => shell === right[index]);
}

function sameParents(
  previous: ReadonlyMap<string, SubsessionParentState>,
  next: ReadonlyMap<string, SubsessionParentState>,
): boolean {
  if (previous.size !== next.size) return false;
  for (const [key, state] of next) {
    const before = previous.get(key);
    if (
      before === undefined ||
      before.subsessionsChoice !== state.subsessionsChoice ||
      before.subagentsChoice !== state.subagentsChoice ||
      !sameShells(before.subagents, state.subagents) ||
      before.rows.length !== state.rows.length ||
      before.rows.some(
        (row, index) =>
          row.thread !== state.rows[index]!.thread || row.depth !== state.rows[index]!.depth,
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Every parent that owns a nested subsession, so rows subscribe to nothing themselves. */
const subsessionParentsAtom = Atom.make((get): ReadonlyMap<string, SubsessionParentState> => {
  const nested = get(nestedSubsessionsAtom);
  if (nested.size === 0) return EMPTY_PARENTS;
  const parentKeys = new Set<string>();
  for (const shell of get(environmentThreadShells.threadShellsAtom)) {
    const parentId = shell.lineage.parentThreadId;
    if (parentId === null) continue;
    const key = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    if (!nested.has(key)) continue;
    parentKeys.add(threadKey({ environmentId: shell.environmentId, threadId: parentId }));
  }
  // A nested parent's own state is read only when its root ancestor does not render and the list
  // gives it a root row; otherwise its children would have no row at all.
  const next = new Map<string, SubsessionParentState>();
  for (const key of parentKeys) {
    const ref = parseThreadKey(key);
    const rows = get(subsessionAtoms.subsessionRowsAtom(ref));
    if (rows.length === 0) continue;
    next.set(key, {
      rows,
      subagents: get(environmentThreadShells.descendantSubagentsAtom(ref)),
      subsessionsChoice: get(subsessionsExpandedChoiceAtomFamily(key)),
      subagentsChoice: get(subagentsExpandedChoiceAtomFamily(key)),
    });
  }
  return next;
}).pipe(Atom.withEquality(sameParents), Atom.withLabel("mobile-subsession-parents"));

/** State per parent key (client-runtime `threadKey`) for the parents that own subsessions. */
export function useSubsessionParents(): ReadonlyMap<string, SubsessionParentState> {
  return useAtomValue(subsessionParentsAtom);
}

export function useListedUnderParent(): ReadonlySet<string> {
  return useAtomValue(listedUnderParentAtom);
}

export function useNestedSubsessions(): ReadonlySet<string> {
  return useAtomValue(nestedSubsessionsAtom);
}

export function readThreadShell(environmentId: EnvironmentId, threadId: ThreadId) {
  return appAtomRegistry
    .get(environmentThreadShells.threadShellsAtom)
    .find((row) => row.id === threadId && row.environmentId === environmentId);
}

async function waitForAtomValue<A>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly atom: Atom.Atom<A>;
  readonly predicate: (value: A) => boolean;
  readonly timeoutMs: number;
}): Promise<boolean> {
  if (input.predicate(input.registry.get(input.atom))) return true;
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    let unsubscribeWhenReady = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timeoutId);
      if (unsubscribe === null) unsubscribeWhenReady = true;
      else unsubscribe();
      resolve(result);
    };
    const timeoutId = globalThis.setTimeout(() => finish(false), input.timeoutMs);
    unsubscribe = input.registry.subscribe(input.atom, (value) => {
      if (input.predicate(value)) finish(true);
    });
    if (unsubscribeWhenReady) unsubscribe();
    else if (input.predicate(input.registry.get(input.atom))) finish(true);
  });
}

/** Resolves true once the thread can be archived (or is gone), false after `timeoutMs`. */
export function waitForThreadIdle(ref: ScopedThreadRef, timeoutMs: number): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadShells.threadShellAtom(ref),
    predicate: (thread) => thread === null || threadRuntimeCanArchive(thread.runtime),
    timeoutMs,
  });
}

/** Subsessions whose run still needs an interrupt; a background subagent alone has no run. */
export function readInterruptibleSubsessionRefs(refs: ReadonlyArray<ScopedThreadRef>) {
  return refs.filter((ref) => {
    const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
    return thread !== null && !threadRuntimeCanArchive(thread.runtime);
  });
}
