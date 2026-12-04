import type { Atom, AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { useEnvironmentQuery } from "../../state/query";

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};
const readVisible = () => document.visibilityState !== "hidden";

function useDocumentVisible() {
  return useSyncExternalStore(subscribeVisibility, readVisible, () => true);
}

/**
 * An environment query that is only subscribed while the document is visible: the refresh
 * triggers and the polling behind the atom run only while someone can see the result. What
 * was last read stays on screen meanwhile, and coming back refetches.
 */
export function useVisibleEnvironmentQuery<A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
) {
  const visible = useDocumentVisible();
  const query = useEnvironmentQuery(visible ? atom : null);
  const [kept, setKept] = useState({ atom, data: query.data });
  const wasHidden = useRef(false);
  const keptData = kept.atom === atom ? kept.data : null;
  if (kept.atom !== atom || (query.data !== null && query.data !== kept.data)) {
    setKept({ atom, data: query.data ?? keptData });
  }
  const refetch = useEffectEvent(() => query.refresh());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches what changed while the tab was hidden
  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;
      return;
    }
    if (!wasHidden.current) return;
    wasHidden.current = false;
    refetch();
  }, [visible]);
  return { ...query, data: query.data ?? keptData };
}
