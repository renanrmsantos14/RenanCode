import { part, plural, T, useGT } from "gt-react";
import { create } from "zustand";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

type Request = { readonly count: number; readonly settle: (confirmed: boolean) => void };

const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/** Asks whether to stop the running subsessions and archive their parent. Resolves false on dismiss. */
export function confirmStopSubsessionsAndArchive(count: number): Promise<boolean> {
  return new Promise((resolve) => {
    useRequest.getState().request?.settle(false);
    useRequest.setState({ request: { count, settle: resolve } });
  });
}

export function SubsessionArchiveDialogHost() {
  const gt = useGT();
  const request = useRequest((s) => s.request);
  const answer = (confirmed: boolean) => {
    if (!request) return;
    useRequest.setState({ request: null });
    request.settle(confirmed);
  };
  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {gt`${plural(
              { count: request?.count ?? 0 },
              {
                one: part`${{ count: request?.count ?? 0 }} subsession running`,
                other: part`${{ count: request?.count ?? 0 }} subsessions running`,
              },
            )}`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Archiving this thread also archives its subsessions. The running ones are stopped
              first.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={() => answer(true)}>
            <T>Stop and archive</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
