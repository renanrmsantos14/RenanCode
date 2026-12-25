import type { VoiceRecorder, VoiceRecorderStatus } from "@t3tools/client-runtime/voice-input";
import { getMessages, msg } from "gt-react";

export type WebVoiceRecorder = VoiceRecorder & {
  /** Current loudness from 0 to 1. */
  readonly level: () => number;
  readonly release: () => void;
};

export function createWebVoiceRecorder(
  onStatus: (status: VoiceRecorderStatus) => void,
): WebVoiceRecorder {
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let audioContext: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let uri: string | null = null;
  const chunks: Blob[] = [];
  let started = false;
  let stopped = Promise.resolve();

  const stopTracks = () => {
    stream?.getTracks().forEach((track) => track.stop());
    void audioContext?.close();
    stream = null;
    audioContext = null;
    analyser = null;
  };

  const finish = async () => {
    if (recorder && recorder.state !== "inactive") recorder.stop();
    if (started) await stopped;
    stopTracks();
  };

  return {
    get uri() {
      return uri;
    },
    async prepareToRecordAsync() {
      chunks.length = 0;
      uri = null;
      started = false;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "";
      // Clear for speech, and keeps about 100 minutes under the 25 MB transcription limit.
      const active = new MediaRecorder(stream, {
        audioBitsPerSecond: 32_000,
        ...(mimeType ? { mimeType } : {}),
      });
      recorder = active;
      const closed = Promise.withResolvers<void>();
      stopped = closed.promise;
      active.addEventListener("stop", () => {
        if (chunks.length > 0)
          uri = URL.createObjectURL(new Blob(chunks, { type: active.mimeType }));
        closed.resolve();
        // The browser also stops on its own when the microphone disconnects.
        onStatus({ isFinished: true, hasError: false, error: null, url: uri });
      });
      const m = await getMessages();
      active.addEventListener("dataavailable", (event) => chunks.push(event.data));
      active.addEventListener("error", () =>
        onStatus({
          isFinished: false,
          hasError: true,
          error: m(msg("Microphone recording failed.")),
          url: null,
        }),
      );
      audioContext = new AudioContext();
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      audioContext.createMediaStreamSource(stream).connect(analyser);
      // Created after awaiting getUserMedia, so Chrome may start it suspended and the analyser reads silence.
      await audioContext.resume();
    },
    record() {
      recorder?.start(1000);
      started = true;
    },
    async stop() {
      await finish();
    },
    level() {
      if (!analyser) return 0;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) sum += ((sample - 128) / 128) ** 2;
      // Normal speech RMS is roughly 0.01-0.1; the curve lifts quiet voices into view.
      return Math.min(1, (Math.sqrt(sum / data.length) / 0.05) ** 0.5);
    },
    release() {
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stopTracks();
    },
  };
}
