import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createRemoteVoiceTranscriber,
  VoiceInputController,
  voiceFailureReason,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import * as Option from "effect/Option";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { voiceEnvironment } from "../../../state/voice";
import { environmentSession } from "../../../state/session";
import { createWebVoiceRecorder, type WebVoiceRecorder } from "./webVoiceRecorder";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

// Recordings not yet transcribed outlive the composer that made them, so the next one offers them.
const keptRecordings = new Map<string, { ownerKey: string; holder: VoiceInputController | null }>();
const keptRecordingListeners = new Set<() => void>();

/** Deferred: callers are still inside the controller that let go of the recording. */
function offerKeptRecordings() {
  queueMicrotask(() => {
    for (const listener of keptRecordingListeners) listener();
  });
}

export type ComposerVoiceInput = {
  readonly state: VoiceInputState;
  readonly available: boolean;
  readonly elapsedSeconds: number;
  readonly level: () => number;
  readonly toggle: () => void;
  readonly stop: () => void;
  readonly cancel: () => void;
  readonly discardRecording: (uri: string) => void;
};

export function useComposerVoiceInput(input: {
  readonly environmentId: EnvironmentId;
  readonly ownerKey: string;
  readonly enabled: boolean;
  readonly prompt: string;
  readonly readCursor: () => number;
  readonly commit: (text: string, cursor: number) => void;
}): ComposerVoiceInput {
  const [state, setState] = useState<VoiceInputState>(IDLE_STATE);
  const [recordingStartedAt, setRecordingStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  const latest = useRef(input);
  const revision = useRef({ prompt: input.prompt, value: 0 });
  const session = useRef<{ controller: VoiceInputController; recorder: WebVoiceRecorder } | null>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the microphone and controller lifecycle
  useEffect(() => {
    let controller: VoiceInputController | null = null;
    const recorder = createWebVoiceRecorder((status) => {
      void controller?.handleRecorderStatus(status);
    });
    controller = new VoiceInputController({
      recorder,
      getTranscriber: () =>
        createRemoteVoiceTranscriber({
          language: "",
          readAudio: async (uri) => {
            const blob = await (await fetch(uri)).blob();
            return {
              bytes: new Uint8Array(await blob.arrayBuffer()),
              mimeType: blob.type || "audio/webm",
            };
          },
          send: async (audio) => {
            const result = await runAtomCommand(
              appAtomRegistry,
              voiceEnvironment.transcribe,
              {
                environmentId: latest.current.environmentId,
                input: { audio: audio.bytes, mimeType: audio.mimeType },
              },
              { reportFailure: false },
            );
            return result._tag === "Success"
              ? { _tag: "Success", text: result.value.text }
              : { _tag: "Failure", reason: voiceFailureReason(result) };
          },
        }),
      requestPermission: async () => ({
        granted: navigator.mediaDevices !== undefined,
        canAskAgain: true,
      }),
      configureRecording: async () => {},
      releaseRecording: async () => {},
      deleteRecording: (uri) => {
        keptRecordings.delete(uri);
        URL.revokeObjectURL(uri);
      },
      retryFailedRecording: true,
      persistRecording: (uri, ownerKey) => {
        const mounted = session.current?.controller === controller;
        keptRecordings.set(uri, { ownerKey, holder: mounted ? controller : null });
        if (!mounted) offerKeptRecordings();
        return uri;
      },
      moveRecording: (uri, ownerKey) => {
        const kept = keptRecordings.get(uri);
        if (kept) kept.ownerKey = ownerKey;
      },
      retryWhenOnline: () => {
        const { environmentId, ownerKey } = latest.current;
        const uri = controller?.currentState.recordingUri;
        if (uri === undefined || keptRecordings.get(uri)?.ownerKey !== ownerKey) return;
        const connection = appAtomRegistry.get(
          environmentSession.preparedConnectionValueAtom(environmentId),
        );
        if (Option.isSome(connection)) void controller?.start();
      },
      readDraft: () => {
        const cursor = latest.current.readCursor();
        return {
          ownerKey: latest.current.ownerKey,
          text: latest.current.prompt,
          selection: { start: cursor, end: cursor },
          revision: revision.current.value,
        };
      },
      commitDraft: (text, selection) => latest.current.commit(text, selection.end),
      onStateChange: (next) => {
        if (next.phase === "recording") {
          const startedAt = Date.now();
          setRecordingStartedAt(startedAt);
          setNow(startedAt);
        }
        setState(next);
        if (next.phase === "idle") offerKeptRecordings();
      },
    });
    session.current = { controller, recorder };
    const offerKept = () => {
      if (controller.currentState.phase !== "idle") return;
      for (const [uri, kept] of keptRecordings) {
        if (kept.holder) continue;
        kept.holder = controller;
        controller.restoreRecording({ uri, ownerKey: kept.ownerKey });
        return;
      }
    };
    keptRecordingListeners.add(offerKept);
    offerKept();
    return () => {
      session.current = null;
      keptRecordingListeners.delete(offerKept);
      controller.dispose();
      recorder.release();
      for (const kept of keptRecordings.values()) {
        if (kept.holder === controller) kept.holder = null;
      }
      offerKeptRecordings();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the controller reads the latest draft asynchronously; a new owner abandons an active dictation
  useLayoutEffect(() => {
    const ownerChanged = latest.current.ownerKey !== input.ownerKey;
    latest.current = input;
    if (revision.current.prompt !== input.prompt) {
      revision.current = { prompt: input.prompt, value: revision.current.value + 1 };
    }
    if (ownerChanged) session.current?.controller.ownerChanged();
  });

  const recording = state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wall-clock timer only while recording
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [recording]);

  return {
    state,
    available: input.enabled && typeof MediaRecorder !== "undefined",
    elapsedSeconds: Math.max(0, Math.floor((now - recordingStartedAt) / 1000)),
    level: () => session.current?.recorder.level() ?? 0,
    toggle: () => {
      const controller = session.current?.controller;
      if (!controller) return;
      if (controller.currentState.phase === "recording") void controller.stop();
      else void controller.start();
    },
    stop: () => void session.current?.controller.stop(),
    cancel: () => session.current?.controller.cancel(),
    discardRecording: (uri) => session.current?.controller.discardKeptRecording(uri),
  };
}
