import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";

import { useOpenInSystemBrowser } from "./useOpenInSystemBrowser";

/** Opens a page in the system browser once `resolveUrl` yields a current URL, toasting failures. */
export function useOpenInNewTab(
  environmentId: EnvironmentId | null,
): (resolveUrl: () => Promise<string | null>) => Promise<void> {
  const gt = useGT();
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  return async (resolveUrl) => {
    const url = await resolveUrl().catch(() => null);
    if (!url) {
      toastManager.add({
        type: "error",
        title: gt`Page unavailable`,
        description: gt`Reconnect to the environment and try again.`,
      });
      return;
    }
    await openInSystemBrowser(new URL(url, window.location.href).href).catch((cause: unknown) =>
      toastManager.add({
        type: "error",
        title: gt`Unable to open link.`,
        ...(cause instanceof Error ? { description: cause.message } : {}),
      }),
    );
  };
}
