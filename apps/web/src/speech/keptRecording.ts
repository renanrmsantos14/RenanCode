import { encodeSpeechWav } from "@t3tools/shared/speech";
import { getMessages, msg } from "gt-react";

import { saveAssetFile } from "../assets/saveAssetFile";
import { readLocalApi } from "../localApi";

/** Downloads a recording that could not be transcribed. Raw PCM becomes a WAV any player opens. */
export async function saveKeptRecording(uri: string): Promise<void> {
  const recording = await (await fetch(uri)).blob();
  const raw = recording.type === "application/octet-stream";
  const audio = raw
    ? new Blob([encodeSpeechWav(new Float32Array(await recording.arrayBuffer()))], {
        type: "audio/wav",
      })
    : recording;
  const extension = raw ? "wav" : recording.type.startsWith("audio/mp4") ? "m4a" : "webm";
  await saveAssetFile({ name: `voice-recording.${extension}`, file: audio });
}

export async function confirmDiscardRecording(onConfirm: () => void): Promise<void> {
  const m = await getMessages();
  const confirmed = await readLocalApi()?.dialogs.confirm(
    [m(msg("Discard recording?")), m(msg("It was not transcribed and cannot be recovered."))].join(
      "\n",
    ),
    { variant: "destructive" },
  );
  if (confirmed) onConfirm();
}
