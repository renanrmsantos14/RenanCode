import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { SubsessionRow } from "@t3tools/client-runtime/state/threads";
import {
  createSubsessionAtoms,
  runningSubsessionRefs,
} from "@t3tools/client-runtime/state/subsessions";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { environmentThreadShells } from "./threads";

const subsessionAtoms = createSubsessionAtoms({
  threadShells: environmentThreadShells,
  serverConfigsAtom: environmentServerConfigsAtom,
  labelPrefix: "mobile",
});

/** What root lists hide: tasks delegated under a listed parent plus nested subsessions. */
export const listedUnderParentAtom = subsessionAtoms.listedUnderParentAtom;

export function readSubsessionRows(ref: ScopedThreadRef): ReadonlyArray<SubsessionRow> {
  return appAtomRegistry.get(subsessionAtoms.subsessionRowsAtom(ref));
}

/** Subsessions under `ref`, nested ones included, with a run or a background subagent in flight. */
export function readRunningSubsessionRefs(ref: ScopedThreadRef): ScopedThreadRef[] {
  return runningSubsessionRefs(ref.environmentId, readSubsessionRows(ref));
}

export function readNestedSubsession(ref: ScopedThreadRef): boolean {
  return (
    appAtomRegistry.get(listedUnderParentAtom).has(threadKey(ref)) &&
    !appAtomRegistry.get(environmentThreadShells.delegatedUnderParentAtom).has(threadKey(ref))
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

export interface SubsessionParentState {
  readonly rows: ReadonlyArray<SubsessionRow>;
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly subsessionsChoice: boolean | null;
  readonly subagentsChoice: boolean | null;
}

const EMPTY_PARENTS: ReadonlyMap<string, SubsessionParentState> = new Map();
const EMPTY_PARENTS_ATOM = Atom.make(EMPTY_PARENTS);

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

/**
 * One atom for every parent a list shows subsessions under, keyed by their thread keys joined by
 * a newline. Rows subscribe to nothing; only parents that own subsessions are read here.
 */
const subsessionParentsAtomFamily = Atom.family((joinedKeys: string) =>
  Atom.make((get): ReadonlyMap<string, SubsessionParentState> => {
    const next = new Map<string, SubsessionParentState>();
    for (const key of joinedKeys.split("\n")) {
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
  }).pipe(
    Atom.withEquality(sameParents),
    Atom.withLabel("mobile-subsession-parents"),
  ),
);

/** State per parent key (client-runtime `threadKey`) for the parents that own subsessions. */
export function useSubsessionParents(
  joinedParentKeys: string,
): ReadonlyMap<string, SubsessionParentState> {
  return useAtomValue(
    joinedParentKeys.length === 0 ? EMPTY_PARENTS_ATOM : subsessionParentsAtomFamily(joinedParentKeys),
  );
}

export function useListedUnderParent(): ReadonlySet<string> {
  return useAtomValue(listedUnderParentAtom);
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
