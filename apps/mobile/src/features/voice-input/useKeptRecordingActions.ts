import { useGT } from "gt-react-native";
import * as Sharing from "expo-sharing";

import * as Dialog from "../../components/ui/Dialog";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";

/** Share and discard for a recording kept after a failure. Discarding is the only way to lose it. */
export function useKeptRecordingActions() {
  const gt = useGT();
  return {
    share: async (uri: string) => {
      const endHandoff = beginForegroundHandoff();
      try {
        if (!(await Sharing.isAvailableAsync())) {
          Dialog.alert(gt`Saving and sharing files is unavailable on this device.`);
          return;
        }
        await Sharing.shareAsync(uri, { mimeType: "audio/mp4", dialogTitle: gt`Voice recording` });
      } catch {
        Dialog.alert(gt`Could not open the share sheet. Try again.`);
      } finally {
        endHandoff();
      }
    },
    confirmDiscard: (onConfirm: () => void) =>
      Dialog.confirm({
        title: gt`Discard recording?`,
        message: gt`It was not transcribed and cannot be recovered.`,
        confirmText: gt`Discard`,
        destructive: true,
        onConfirm,
      }),
  };
}
