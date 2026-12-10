import { createContext, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

// RN Modals move native window focus and close the keyboard. Keep composer menus in-window.
type Entries = ReadonlyMap<number, ReactNode>;

let nextKey = 0;

/** Android only: the glass target recording the navigator that overlays sit above. */
export const OverlayGlassTargetContext = createContext<string | null>(null);

function allocateKey() {
  return nextKey++;
}
const entries = new Map<number, ReactNode>();
const listeners = new Set<() => void>();
let snapshot: Entries = new Map();

function emit() {
  snapshot = new Map(entries);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return snapshot;
}

let modalCount = 0;
const modalListeners = new Set<() => void>();

function emitModal() {
  for (const listener of modalListeners) {
    listener();
  }
}

function subscribeModal(listener: () => void) {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

function getModalOpen() {
  return modalCount > 0;
}

/** While `active`, the app behind the overlays is hidden from screen readers. */
export function useModalOverlay(active: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts this overlay in the out-of-tree modal store while it is open
  useEffect(() => {
    if (!active) return;
    modalCount += 1;
    emitModal();
    return () => {
      modalCount -= 1;
      emitModal();
    };
  }, [active]);
}

export function useModalOverlayOpen() {
  return useSyncExternalStore(subscribeModal, getModalOpen, getModalOpen);
}

export function OverlayPortal(props: { readonly children: ReactNode }) {
  const [key] = useState(allocateKey);

  // RN has no createPortal, so projecting into the out-of-tree host has to
  // happen after commit. No dependency array: re-project after every render so
  // the host always shows the current content (menus re-render while open —
  // drill-in, theme).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- projects children into the out-of-tree overlay host store after every commit
  useEffect(() => {
    entries.set(key, props.children);
    emit();
  });

  // Removal is unmount-only: deleting on every re-projection would move the
  // entry to the end of the map and restack it above overlays opened later.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes this entry from the overlay host store on unmount
  useEffect(
    () => () => {
      entries.delete(key);
      emit();
    },
    [key],
  );

  return null;
}

export function OverlayPortalHost() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (current.size === 0) {
    return null;
  }
  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      {[...current.entries()].map(([key, node]) => (
        <View key={key} pointerEvents="box-none" className="absolute inset-0">
          {node}
        </View>
      ))}
    </View>
  );
}
