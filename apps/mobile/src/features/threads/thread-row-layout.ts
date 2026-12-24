import { useAtomValue } from "@effect/atom-react";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  SIDEBAR_ROW_ITEMS,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";
import { DEFAULT_THREAD_SWIPES } from "@t3tools/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";

const EMPTY_LAYOUT = {};

const SIMPLE_ROW_LAYOUT = resolveSidebarRowLayout(
  {},
  {
    top: ["title:truncate", "environment:compact", "time"],
    middle: [],
    bottom: [],
    hidden: SIDEBAR_ROW_ITEMS.map((item) => item.id).filter(
      (id) => id !== "title" && id !== "environment" && id !== "time" && id !== "spacer",
    ),
  },
);

/** The thread list card layout saved on this device, resolved against mobile's defaults. */
export function useThreadRowLayout() {
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadRowLayout ?? EMPTY_LAYOUT)
      : EMPTY_LAYOUT,
  );
  const simpleRows = useAtomValue(
    mobilePreferencesAtom,
    (preferences) =>
      AsyncResult.isSuccess(preferences) && preferences.value.threadListSimpleRows === true,
  );
  // The thread list does not track terminals, so the item never takes a line here.
  return useMemo(
    () =>
      simpleRows
        ? SIMPLE_ROW_LAYOUT
        : withoutSidebarRowItem(
            resolveSidebarRowLayout(stored, MOBILE_DEFAULT_STORED_LAYOUT),
            "terminals",
          ),
    [simpleRows, stored],
  );
}

export function useThreadSwipes() {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadSwipes ?? DEFAULT_THREAD_SWIPES)
      : DEFAULT_THREAD_SWIPES,
  );
}
