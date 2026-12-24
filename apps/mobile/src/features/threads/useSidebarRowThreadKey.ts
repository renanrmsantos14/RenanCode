import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { isClaudeCloudThreadId } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadShells, listedCloudSessionEnvironmentAtom } from "../../state/threads";

const NULL_ROW_KEY_ATOM = Atom.make<string | null>(null);

// Deriving the resolved key inside an atom family avoids subscribing to the full shell list when
// no row is selected (phone portrait) and avoids re-rendering on shell frames that do not change
// the open thread's listed ancestor row.
const sidebarRowThreadKeyAtom = Atom.family((openThreadKey: string) =>
  Atom.make((get): string | null => {
    const openThreadRef = parseScopedThreadKey(openThreadKey);
    if (openThreadRef === null) return openThreadKey;
    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    const rowRef = resolveListedAncestorThreadRef(openThreadRef, threads);
    const listedEnvironmentId = isClaudeCloudThreadId(rowRef.threadId)
      ? get(listedCloudSessionEnvironmentAtom(rowRef.threadId))
      : null;
    return scopedThreadKey(listedEnvironmentId ?? rowRef.environmentId, rowRef.threadId);
  }),
);

/**
 * An open subagent, side chat or delegated task has no row; its listed ancestor's row is selected.
 * A cloud session has one row for every environment's copy, so that row is selected.
 */
export function useSidebarRowThreadKey(openThreadKey: string | null): string | null {
  return useAtomValue(
    openThreadKey === null ? NULL_ROW_KEY_ATOM : sidebarRowThreadKeyAtom(openThreadKey),
  );
}
