import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import * as Sharing from "expo-sharing";

import * as Dialog from "../../components/ui/Dialog";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { voiceInputAtom } from "./VoiceInputProvider";

async function shareRecording(
  uri: string,
  copy: { readonly title: string; readonly unavailable: string; readonly failed: string },
) {
  const endHandoff = beginForegroundHandoff();
  try {
    if (await Sharing.isAvailableAsync())
      await Sharing.shareAsync(uri, { mimeType: "audio/mp4", dialogTitle: copy.title });
    else Dialog.alert(copy.unavailable);
  } catch {
    Dialog.alert(copy.failed);
  } finally {
    endHandoff();
  }
}

/** Share and discard for a recording kept after a failure. Discarding is the only way to lose it. */
export function useKeptRecordingActions() {
  const gt = useGT();
  const { session } = useAtomValue(voiceInputAtom);
  return {
    share: (uri: string) =>
      shareRecording(uri, {
        title: gt`Voice recording`,
        unavailable: gt`Saving and sharing files is unavailable on this device.`,
        failed: gt`Could not open the share sheet. Try again.`,
      }),
    confirmDiscard: (uri: string) =>
      Dialog.confirm({
        title: gt`Discard recording?`,
        message: gt`It was not transcribed and cannot be recovered.`,
        confirmText: gt`Discard`,
        destructive: true,
        onConfirm: () => session.controller.discardKeptRecording(uri),
      }),
  };
}
