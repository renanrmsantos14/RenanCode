import * as Predicate from "effect/Predicate";
import * as HttpClientError from "effect/http/HttpClientError";
import { msg } from "gt-i18n";

import { translatableMessage } from "../errors/translatable.ts";
import { squashAtomCommandFailure } from "../state/runtime.ts";
import { partialTranscript, splitMp4Recording } from "./recordingParts.ts";
import { throwIfVoiceTranscriptionAborted, VoiceTranscriptionError } from "./transcription.ts";
import type { VoiceTranscriber } from "./transcription.ts";

export function createRemoteVoiceTranscriber(input: {
  readonly language: string;
  readonly readAudio: (
    uri: string,
    signal: AbortSignal,
  ) => Promise<{ readonly bytes: Uint8Array; readonly mimeType: string }>;
  readonly send: (audio: {
    readonly bytes: Uint8Array;
    readonly mimeType: string;
  }) => Promise<
    | { readonly _tag: "Success"; readonly text: string }
    | { readonly _tag: "Failure"; readonly reason: string | null }
  >;
}): VoiceTranscriber {
  return {
    prepare: async ({ signal }) => {
      throwIfVoiceTranscriptionAborted(signal);
      return {
        locale: input.language,
        transcribe: async (uri, { signal }) => {
          const audio = await input.readAudio(uri, signal);
          throwIfVoiceTranscriptionAborted(signal);
          const parts =
            audio.mimeType === "audio/mp4" ? splitMp4Recording(audio.bytes) : [() => audio.bytes];
          const transcript = partialTranscript(audio.bytes, "server");
          for (const part of parts.slice(transcript.done)) {
            const result = await input.send({ bytes: part(), mimeType: audio.mimeType });
            if (result._tag === "Success") transcript.add(result.text);
            throwIfVoiceTranscriptionAborted(signal);
            if (result._tag === "Failure") throw transcriptionError(result.reason);
          }
          return transcript.finish();
        },
      };
    },
  };
}

function transcriptionError(reason: string | null): VoiceTranscriptionError {
  switch (reason) {
    case "offline":
      return offlineTranscriptionError();
    case "timed-out":
      return timedOutTranscriptionError();
    case "rate-limited":
      return new VoiceTranscriptionError({
        code: "rate-limited",
        ...translatableMessage(
          msg("The transcription service reached its usage limit. Try again in a moment."),
        ),
      });
    case "not-configured":
      return new VoiceTranscriptionError({
        code: "not-configured",
        ...translatableMessage(
          msg("Add a transcription API key in Settings → Voice, then try again."),
        ),
      });
    case "invalid-key":
      return new VoiceTranscriptionError({
        code: "transcription-failed",
        ...translatableMessage(
          msg("The transcription service rejected the API key. Check it in Settings → Voice."),
        ),
      });
    case "too-large":
      return new VoiceTranscriptionError({
        code: "transcription-failed",
        ...translatableMessage(msg("This recording is larger than the 25 MB transcription limit.")),
      });
    default:
      return new VoiceTranscriptionError({
        code: "transcription-failed",
        ...translatableMessage(msg("The transcription service could not process this recording.")),
      });
  }
}

export function offlineTranscriptionError(): VoiceTranscriptionError {
  return new VoiceTranscriptionError({
    code: "offline",
    ...translatableMessage(
      msg("No connection. Your recording is saved and will be sent when the connection returns."),
    ),
  });
}

function timedOutTranscriptionError(): VoiceTranscriptionError {
  return new VoiceTranscriptionError({
    code: "timed-out",
    ...translatableMessage(
      msg("The transcription took too long. Your recording is saved, so you can try again."),
    ),
  });
}

/** The error for a recording whose upload never got an answer, or null for any other failure. */
export function unansweredTranscriptionError(error: unknown): VoiceTranscriptionError | null {
  if (!isConnectionFailure(error)) return null;
  return isTimeout(error) ? timedOutTranscriptionError() : offlineTranscriptionError();
}

const isTimeout = Predicate.isTagged("RemoteEnvironmentAuthTimeoutError");

/** Whether a request failed before the environment could answer it. */
export function isConnectionFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("_tag" in error)) return false;
  switch (error._tag) {
    case "EnvironmentRpcUnavailableError":
    case "RemoteEnvironmentAuthTimeoutError":
      return true;
    case "RemoteEnvironmentAuthFetchError":
      return (
        "cause" in error &&
        HttpClientError.isHttpClientError(error.cause) &&
        error.cause.reason._tag === "TransportError"
      );
    default:
      return false;
  }
}

/** The `reason` of a failed voice transcribe command, or null for a failure that names none. */
export function voiceFailureReason(
  result: Parameters<typeof squashAtomCommandFailure>[0],
): string | null {
  const error = squashAtomCommandFailure(result);
  if (isConnectionFailure(error)) return isTimeout(error) ? "timed-out" : "offline";
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "VoiceTranscriptionError" &&
    "reason" in error &&
    typeof error.reason === "string"
  ) {
    return error.reason;
  }
  return null;
}
