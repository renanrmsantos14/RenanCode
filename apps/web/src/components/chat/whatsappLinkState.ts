import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { createThreadDialog } from "./threadOverlayRetention";

export const whatsAppLinkDialog = createThreadDialog("whatsapp-link:dialog-thread");
export const openWhatsAppLinkDialog = whatsAppLinkDialog.open;

/** The user may link threads on this environment. The Inbox itself is checked when the dialog opens. */
const canAskViaWhatsAppAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(serverEnvironment.linkWhatsApp.permissionAtom(environmentId))).pipe(
    Atom.withLabel(`whatsapp-link:available:${environmentId}`),
  ),
);

/** Offer the menu item where linking is allowed and the thread has no active link yet. */
export function readCanAskViaWhatsApp(threadRef: ScopedThreadRef): boolean {
  if (!appAtomRegistry.get(canAskViaWhatsAppAtom(threadRef.environmentId))) return false;
  const thread = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(threadRef));
  return thread?.projection.thread.whatsappLink?.active !== true;
}

const NO_THREAD = Atom.make(null);

/** Reactive form of `readCanAskViaWhatsApp` for rows that stay mounted. */
export function useCanAskViaWhatsApp(threadRef: ScopedThreadRef | null): boolean {
  const allowed = useAtomValue(
    canAskViaWhatsAppAtom(threadRef?.environmentId ?? ("" as EnvironmentId)),
  );
  const linked = useAtomValue(
    threadRef === null ? NO_THREAD : environmentThreadDetails.quietThreadAtom(threadRef),
    (thread) => thread?.projection.thread.whatsappLink?.active === true,
  );
  return threadRef !== null && allowed && !linked;
}
