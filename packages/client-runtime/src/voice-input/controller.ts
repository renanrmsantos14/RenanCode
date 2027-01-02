// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- imperative recorder callbacks run outside an Effect runtime and own their retry timer.
import {
  messageFromError,
  resolveMarkedText,
  translatableMessage,
  type MarkedText,
} from "../errors/translatable.ts";
import * as Schema from "effect/Schema";
import { replaceTextRange } from "@t3tools/shared/composerTrigger";

import {
  VoiceTranscriptionError,
  voiceConnectionLost,
  type PreparedVoiceTranscription,
  type VoiceTranscriber,
} from "./transcription.ts";
import { offlineTranscriptionError } from "./remoteTranscriber.ts";
import { msg, type M } from "gt-i18n";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export const MICROPHONE_PERMISSION_ERROR = msg(
  "Microphone access is required for voice input. Allow access in your browser or system settings and try again.",
);

function isMicrophonePermissionError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "NotAllowedError"
  );
}

function isMicrophoneNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "name" in error && error.name === "NotFoundError"
  );
}

export type VoiceInputPhase =
  | "idle"
  | "preparing"
  | "recording"
  | "transcribing"
  | "post-processing"
  | "error";

/** Which known failure `error` describes, so clients label it without reading the text. */
export type VoiceInputErrorCode =
  | "microphone-blocked"
  | "microphone-missing"
  | "draft-unavailable"
  | "already-recording"
  | "unavailable"
  | "still-transcribing"
  | "language-unsupported"
  | "start-failed"
  | "interrupted"
  | "finish-failed"
  | "offline"
  | "timed-out"
  | "recording-saved"
  | "transcription-failed"
  | "draft-changed"
  | "no-speech"
  | "microphone-failed"
  | "microphone-disconnected";

export type VoiceInputState = {
  readonly phase: VoiceInputPhase;
  readonly error: string | null;
  readonly i18nMessage?: MarkedText;
  readonly errorAction: "retry" | "settings" | null;
  readonly errorCode?: VoiceInputErrorCode;
  /** The kept recording behind this error. It stays until it is transcribed or the user cancels. */
  readonly recordingUri?: string;
  /** True when retrying starts from a retained recording or transcript instead of the microphone. */
  readonly hasRetainedRetry?: boolean;
};

export type VoiceInputFailure = ReturnType<typeof messageFromError> & {
  readonly code?: VoiceInputErrorCode | undefined;
};

export function resolveVoiceInputState(state: VoiceInputState, m: M): VoiceInputState {
  return state.i18nMessage === undefined
    ? state
    : { ...state, error: resolveMarkedText(state.i18nMessage, m) };
}

export function voiceInputBlocksSubmission(state: VoiceInputState): boolean {
  return (
    state.phase === "preparing" ||
    state.phase === "recording" ||
    state.phase === "transcribing" ||
    state.phase === "post-processing"
  );
}

/** The mic retries the dictation kept for this draft; recording raw audio would discard it. */
export function retriesKeptDictation(
  voice: { readonly state: VoiceInputState; readonly ownerKey: string | null },
  ownerKey: string | null,
): boolean {
  return voice.state.hasRetainedRetry === true && voice.ownerKey === ownerKey;
}

export type VoiceDraftSnapshot = {
  readonly ownerKey: string;
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
  /** How a transcript added at the end of `text` must be separated to keep its formatting. */
  readonly appendBoundary?:
    | ((text: string, transcript: string) => "line" | "mark" | "space" | undefined)
    | undefined;
};

export type VoiceRecorderStatus = {
  readonly isFinished: boolean;
  readonly hasError: boolean;
  readonly error: string | null;
  readonly url: string | null;
};

export interface VoiceRecorder {
  readonly uri: string | null;
  prepareToRecordAsync(signal?: AbortSignal): Promise<void>;
  record(): void;
  stop(): Promise<void>;
}

export type VoiceRecordingHandler = (
  uri: string,
  options: { readonly signal: AbortSignal; readonly durationMillis?: number },
) => Promise<void | "cancelled">;

export type VoiceInputControllerDependencies = {
  readonly recorder: VoiceRecorder;
  readonly recordingDurationMillis?: () => number | undefined;
  /** Chosen once per recording. A file attachment bypasses all transcription services. */
  readonly getRecordingHandler?: () => VoiceRecordingHandler | null;
  readonly canStart?: () => boolean;
  readonly getTranscriber: () => VoiceTranscriber | null;
  readonly requestPermission: () => Promise<{
    readonly granted: boolean;
    readonly canAskAgain: boolean;
  }>;
  readonly configureRecording: () => Promise<void>;
  readonly releaseRecording: () => Promise<void>;
  readonly deleteRecording: (uri: string) => void;
  /** Keep a recording that did not reach the draft so the next start retries it without recording again. */
  readonly retryFailedRecording?: boolean;
  /**
   * Copies a finished recording somewhere that outlives this controller and returns the copy's
   * uri. `deleteRecording` receives that uri once the copy is no longer needed.
   */
  readonly persistRecording?: (uri: string, ownerKey: string) => string;
  /** A persisted recording now belongs to another draft. */
  readonly moveRecording?: (uri: string, ownerKey: string) => void;
  /** Called now and then while a kept recording waits for a connection; may call `start`. */
  readonly retryWhenOnline?: () => void;
  /**
   * Optional cleanup of the transcript before insertion. Returning null skips it for this
   * recording; a failure falls back to the raw transcript.
   */
  readonly postProcess?:
    | ((
        transcript: string,
        options: { readonly signal: AbortSignal; readonly draft: VoiceDraftSnapshot },
      ) => Promise<string> | null)
    | undefined;
  readonly onPostProcessingError?: (error: unknown) => void;
  /** An editor with uncommitted input can defer the final draft read until that input settles. */
  readonly waitForDraft?: (signal: AbortSignal) => Promise<void> | undefined;
  readonly readDraft: () => VoiceDraftSnapshot | null;
  readonly commitDraft: (
    text: string,
    selection: VoiceDraftSnapshot["selection"],
    rebase?: (draft: VoiceDraftSnapshot, edit?: "paste") => TranscriptCommitResult,
  ) => void;
  /** Fires before returning to idle, only after a recording or transcript reached the draft. */
  readonly onDraftCommitted?: () => void;
  readonly onStateChange: (state: VoiceInputState) => void;
};

type TranscriptCommitResult =
  | {
      readonly kind: "commit";
      readonly text: string;
      readonly selection: { readonly start: number; readonly end: number };
    }
  | { readonly kind: "stale" }
  | { readonly kind: "empty" };

const WORD_SPACELESS_LANGUAGES = new Set(["ja", "zh", "cmn", "yue", "th", "lo", "km", "my"]);

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

// Where `position` in `before` lands in `text`, placed after anything inserted at it.
function mapPosition(before: string, text: string, position: number, suffixFirst: boolean) {
  const shared = Math.min(before.length, text.length);
  const matchesFromEnd = (offset: number) =>
    before[before.length - 1 - offset] === text[text.length - 1 - offset];
  let prefix = 0;
  let suffix = 0;
  // Matching is per UTF-16 unit; never let a boundary split a surrogate pair.
  const scanSuffix = (limit: number) => {
    while (suffix < limit && matchesFromEnd(suffix)) suffix += 1;
    if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) suffix -= 1;
  };
  if (suffixFirst) scanSuffix(shared);
  while (prefix < shared - suffix && before[prefix] === text[prefix]) prefix += 1;
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) prefix -= 1;
  if (!suffixFirst) scanSuffix(shared - prefix);
  if (position < prefix) return position;
  if (position >= before.length - suffix) return position + text.length - before.length;
  return text.length - suffix;
}

export function resolveTranscriptCommit(
  captured: VoiceDraftSnapshot,
  current: VoiceDraftSnapshot | null,
  transcript: string,
  locale: string,
  edit?: "paste",
): TranscriptCommitResult {
  const replacement = transcript.trim();
  if (replacement.length === 0) {
    return { kind: "empty" };
  }
  if (!current || current.ownerKey !== captured.ownerKey) {
    return { kind: "stale" };
  }

  const { text } = current;
  // An edit made while recording (a citation, a paste) is never replaced. The edit's position is
  // ambiguous over repeated text, so insert after the selection under both extreme alignments.
  const unchanged = text === captured.text;
  // A select-all is usually left over from copying the draft, not a request to replace it.
  const coversDraft = ({ start, end }: VoiceDraftSnapshot["selection"]) =>
    text.length > 0 && start === 0 && end === text.length;
  const keepsDraft = unchanged && coversDraft(captured.selection);
  // Leave the transcript with the caret after it, unless a native paste still targets the selection.
  const selection =
    keepsDraft && !edit && coversDraft(current.selection)
      ? { start: text.length, end: text.length }
      : current.selection;
  const end = unchanged
    ? captured.selection.end
    : Math.max(
        mapPosition(captured.text, text, captured.selection.end, false),
        mapPosition(captured.text, text, captured.selection.end, true),
      );
  const start = unchanged && !keepsDraft ? captured.selection.start : end;
  const pasteSpansStart = edit === "paste" && selection.start < start && selection.end > start;
  const isEmptySelection = start === end;
  const language = locale.split(/[-_]/)[0]!.toLowerCase();
  let insertion = replacement;
  const boundary =
    isEmptySelection && end === text.length && captured.appendBoundary?.(text, replacement);
  if (boundary === "line") {
    insertion = `\n${replacement}`;
  } else if (boundary === "space") {
    insertion = ` ${replacement}`;
  } else if (isEmptySelection && !WORD_SPACELESS_LANGUAGES.has(language)) {
    const auto = language === "auto";
    // Auto has no resolved locale: space known word-separated scripts without changing CJK.
    // Bengali and Devanagari vowel signs also match \p{M}; (?!\p{M}) keeps the base match linear,
    // and (?!\p{Pd}) keeps a Hebrew maqaf (a dash, not a word end) joined to the next word.
    const caret = pasteSpansStart ? selection.end : start;
    let leftBase = caret;
    while (leftBase > 0 && /\p{M}/u.test(text[leftBase - 1]!)) leftBase -= 1;
    const left = text.slice(Math.max(0, leftBase - 3), caret);
    const right = text.slice(caret, caret + 3);
    const leftEdge = auto
      ? /(?:(?![\p{M}\p{Pd}])[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Bengali}\p{Script=Devanagari}\p{Script=Arabic}0-9]\p{M}*|[.!?,:;)\]}'"।॥؟،؛۔])$/u
      : /(?:\p{L}|\p{M}|\p{N}|[.!?,:;)\]}'"।॥؟،؛۔])$/u;
    const rightEdge = auto
      ? /^(?:[([{'"]|(?!\p{P})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Bengali}\p{Script=Devanagari}\p{Script=Arabic}0-9])/u
      : /^[\p{L}\p{M}\p{N}([{'"]/u;
    // Curly quotes and guillemets point either way across languages (»…« in German, ”…” in
    // Swedish), so a mark closes when it hugs the text before it and opens when it hugs the text after.
    // French spaces « and » from their word, so a no-break space still hugs, and in French any space does.
    // A French « or ‹ before the caret always opens, so the dictated word is spaced from it.
    const french = language === "fr";
    const closesQuote = french
      ? /(?:[^\s\p{Ps}\p{Pi}](?:[“”»›…]|\p{Zs}[»›])|[«‹])$/u
      : /[^\s\p{Ps}\p{Pi}](?:[“”«»‹›…]|[\u00A0\u202F][»›])$/u;
    const opensQuote = french
      ? /^(?:[“”«»‹›„]|[«‹]\p{Zs})[\p{L}\p{N}]/u
      : /^(?:[“”«»‹›„]|[«‹][\u00A0\u202F])[\p{L}\p{N}]/u;
    // Percent and currency symbols only close a value after a digit (keeping `$HOME`, `echo 5 $PATH`,
    // `€50`, `%s` intact); degree symbols and emoji always end a token before a dictated word.
    const leftSymbol =
      /(?:\p{N}(?:\p{Zs}?(?:[%‰‱٪]|(?!\$)\p{Sc})|[\u00A0\u202F]?\$)|[°℃℉]|[\p{Emoji_Presentation}\p{Extended_Pictographic}]\uFE0F?)$/u;
    const leftNeedsBoundary =
      (!auto ||
        /^(?!\p{P})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Bengali}\p{Script=Devanagari}\p{Script=Arabic}\p{N}]/u.test(
          replacement,
        )) &&
      (boundary === "mark" ||
        leftEdge.test(left) ||
        ((closesQuote.test(left) || leftSymbol.test(left)) && !/^\p{P}/u.test(replacement))) &&
      (!right || /^\s/.test(right));
    const rightNeedsBoundary =
      (!auto ||
        /(?![\p{M}\p{Pd}])[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Hebrew}\p{Script=Hangul}\p{Script=Bengali}\p{Script=Devanagari}\p{Script=Arabic}\p{N}]\p{M}*$/u.test(
          replacement,
        )) &&
      (rightEdge.test(right) || opensQuote.test(right)) &&
      (!left || /\s$/.test(left));
    insertion = `${leftNeedsBoundary ? " " : ""}${replacement}${rightNeedsBoundary ? " " : ""}`;
  }

  // A native paste still needs to replace its whole selection. Keep the selected
  // letters together immediately before the transcript until the paste succeeds.
  if (pasteSpansStart) {
    const tail = text.slice(end, selection.end);
    return {
      kind: "commit",
      text: text.slice(0, start) + tail + insertion + text.slice(Math.max(end, selection.end)),
      selection: { start: selection.start, end: start + tail.length },
    };
  }
  const result = replaceTextRange(text, start, end, insertion);
  // A selection's end is exclusive. Never expand it across the transcript, or the next paste
  // can erase the spoken words. A range split by the insertion becomes a caret after it.
  const after = (position: number) => result.cursor + Math.max(0, position - end);
  return {
    kind: "commit",
    text: result.text,
    selection:
      selection.start >= start
        ? { start: after(selection.start), end: after(selection.end) }
        : selection.end <= start
          ? selection
          : { start: result.cursor, end: result.cursor },
  };
}

type VoiceInputSession = {
  abandoned: boolean;
  readonly released: Promise<void>;
  readonly release: () => void;
};

let activeSession: VoiceInputSession | null = null;
let activeTranscriptionOperation: Promise<unknown> | null = null;

function acquireSession(): VoiceInputSession | null {
  if (activeSession) return null;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const token = { abandoned: false, released, release };
  activeSession = token;
  return token;
}

function releaseSession(token: VoiceInputSession | null): void {
  if (token && activeSession === token) {
    activeSession = null;
    token.release();
  }
}

async function runTranscriptionOperation<T>(operation: () => Promise<T>): Promise<T> {
  if (activeTranscriptionOperation) {
    throw new Error("voice-operation-busy");
  }

  const promise = operation();
  activeTranscriptionOperation = promise;
  try {
    return await promise;
  } finally {
    if (activeTranscriptionOperation === promise) activeTranscriptionOperation = null;
  }
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function preparationFailure(error: unknown): VoiceInputFailure {
  if (error instanceof Error && error.message === "voice-operation-busy") {
    return {
      ...translatableMessage(msg("Voice transcription is still finishing. Try again shortly.")),
      code: "still-transcribing",
    };
  }
  if (errorCode(error) === "unsupported-locale") {
    return {
      ...translatableMessage(msg("Voice transcription is not available for this language.")),
      code: "language-unsupported",
    };
  }
  return isVoiceTranscriptionError(error) && error.message.trim()
    ? {
        ...messageFromError(error),
        ...(error.code === "offline" ? { code: "offline" as const } : {}),
      }
    : {
        ...translatableMessage(msg("Could not prepare voice transcription.")),
        code: "start-failed",
      };
}

function transcriptionFailure(error: unknown): VoiceInputFailure {
  if (error instanceof Error && error.message === "voice-operation-busy") {
    return {
      ...translatableMessage(msg("Voice transcription is still finishing. Try again shortly.")),
      code: "still-transcribing",
    };
  }
  if (isVoiceTranscriptionError(error)) {
    const failure = messageFromError(error);
    return error.code === "transcription-failed" ||
      error.code === "offline" ||
      error.code === "timed-out"
      ? { ...failure, code: error.code }
      : failure;
  }
  return {
    ...translatableMessage(msg("Could not transcribe this recording.")),
    code: "transcription-failed",
  };
}

const FIRST_ONLINE_RETRY_MS = 5_000;
const MAX_ONLINE_RETRY_MS = 30_000;
/** A longer recording without any transcript more likely failed than held only silence. */
const MAX_SILENT_RECORDING_MS = 10_000;

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export class VoiceInputController {
  private readonly dependencies: VoiceInputControllerDependencies;
  private state: VoiceInputState = IDLE_STATE;
  private operationToken = 0;
  private sessionToken: VoiceInputSession | null = null;
  private transcription: PreparedVoiceTranscription | null = null;
  private recordingHandler: VoiceRecordingHandler | null = null;
  private liveTranscription: Promise<{ text: string | null } | { error: unknown }> | null = null;
  private transcriptionAbortController: AbortController | null = null;
  private postProcessingAbortController: AbortController | null = null;
  private skipPostProcessingRequested = false;
  private capturedDraft: VoiceDraftSnapshot | null = null;
  private recordingUri: string | null = null;
  private readonly ownedRecordingUris = new Set<string>();
  private recordingConfigured = false;
  private finishing = false;
  private kept: { readonly uri: string; readonly ownerKey: string } | null = null;
  /** Whether `kept` was already on its way to a transcript, not to the draft as raw audio. */
  private keptDictation = false;
  private discarding = false;
  private keepingInterrupted = false;
  /** Null while a kept recording is retried. */
  private recordingStartedAt: number | null = null;
  private timeouts = 0;
  private onlineRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private onlineRetryDelay = FIRST_ONLINE_RETRY_MS;
  private dropUpload: (() => void) | null = null;
  /** Transcribed, cleanup included, when only the draft was unavailable. */
  private readyTranscript: {
    readonly uri: string | null;
    readonly ownerKey: string;
    readonly transcription: PreparedVoiceTranscription;
    readonly text: string;
  } | null = null;

  constructor(dependencies: VoiceInputControllerDependencies) {
    this.dependencies = dependencies;
  }

  get currentState(): VoiceInputState {
    return this.state;
  }

  /** Also true while an interrupted recording is still being written. */
  get hasKeptRecording(): boolean {
    return this.kept !== null || this.keepingInterrupted;
  }

  /** Shows a recording persisted by an earlier controller so the user can retry or discard it. */
  restoreRecording(recording: { readonly uri: string; readonly ownerKey: string }): void {
    if (this.state.phase !== "idle" || this.kept) return;
    this.kept = recording;
    this.keptDictation = false;
    this.ownedRecordingUris.add(recording.uri);
    this.setError(
      msg("You have a saved recording that was not transcribed."),
      "retry",
      "recording-saved",
    );
  }

  async start(): Promise<void> {
    if (this.state.phase !== "idle" && this.state.phase !== "error") return;
    const initiatingDraft = this.dependencies.readDraft();
    if (!initiatingDraft) {
      this.setError(msg("This draft is no longer available."), "retry", "draft-unavailable");
      return;
    }
    let sessionToken: VoiceInputSession | null = null;
    const operationToken = ++this.operationToken;
    this.setState({ phase: "preparing", error: null, errorAction: null });

    try {
      for (
        let previousSession = activeSession;
        previousSession?.abandoned;
        previousSession = activeSession
      ) {
        await previousSession.released;
        if (!this.isCurrent(operationToken)) return;
      }
      sessionToken = acquireSession();
      if (!sessionToken) {
        this.setError(
          msg("Another voice recording is already active."),
          "retry",
          "already-recording",
        );
        return;
      }
      this.sessionToken = sessionToken;
      const abortController = new AbortController();
      this.transcriptionAbortController = abortController;

      this.recordingHandler = this.dependencies.getRecordingHandler?.() ?? null;
      const ready = this.readyTranscript;
      this.readyTranscript = null;
      if (ready && !this.recordingHandler && ready.ownerKey === initiatingDraft.ownerKey) {
        this.recordingUri = ready.uri;
        this.recordingStartedAt = null;
        this.capturedDraft = initiatingDraft;
        this.transcription = ready.transcription;
        await this.finishRecording(true, ready.uri, ready.text);
        return;
      }
      this.discarding = false;
      if (this.kept && this.kept.ownerKey !== initiatingDraft.ownerKey) {
        this.kept = { uri: this.kept.uri, ownerKey: initiatingDraft.ownerKey };
        try {
          this.dependencies.moveRecording?.(this.kept.uri, this.kept.ownerKey);
        } catch {}
        this.setError(
          msg(
            "You have a saved recording from another draft. Try again to add it here, or discard it.",
          ),
          "retry",
          "recording-saved",
        );
        return;
      }
      const kept = this.kept;
      const transcriber = this.recordingHandler ? null : this.dependencies.getTranscriber();
      if (!transcriber && !this.recordingHandler) {
        this.setError(
          msg("Voice transcription is not available."),
          kept ? "retry" : null,
          "unavailable",
        );
        return;
      }
      if (kept) {
        this.recordingUri = kept.uri;
        this.recordingStartedAt = null;
        this.capturedDraft = initiatingDraft;
        try {
          if (transcriber)
            this.transcription = await runTranscriptionOperation(() =>
              transcriber.prepare({ signal: abortController.signal, recorded: true }),
            );
        } catch (error) {
          if (this.isCurrent(operationToken)) this.setFailure(preparationFailure(error), "retry");
          return;
        }
        if (!this.isCurrent(operationToken)) return;
        this.keptDictation = this.transcription !== null;
        await this.finishRecording(true, kept.uri);
        return;
      }

      const permission = await this.dependencies.requestPermission();
      if (!this.isCurrent(operationToken)) return;
      if (this.dependencies.canStart?.() === false) return this.cancel();
      if (!permission.granted) {
        this.setError(
          msg("Microphone access is required for voice input."),
          permission.canAskAgain ? "retry" : "settings",
          "microphone-blocked",
        );
        return;
      }

      try {
        if (transcriber)
          this.transcription = await runTranscriptionOperation(() =>
            transcriber.prepare({ signal: abortController.signal }),
          );
      } catch (error) {
        if (!this.isCurrent(operationToken)) return;
        const failure = preparationFailure(error);
        // The shared offline message promises a saved recording, and there is none yet.
        if (failure.code === "offline")
          this.setError(
            msg("No connection. Check your internet and try again."),
            "retry",
            "offline",
          );
        else this.setFailure(failure, "retry");
        return;
      }
      if (!this.isCurrent(operationToken)) return;

      await this.dependencies.configureRecording();
      this.recordingConfigured = true;
      if (!this.isCurrent(operationToken)) return;
      await this.dependencies.recorder.prepareToRecordAsync(abortController.signal);
      if (!this.isCurrent(operationToken)) return;
      if (this.dependencies.canStart?.() === false) return this.cancel();
      this.recordingUri = this.dependencies.recorder.uri;
      this.rememberRecordingUri(this.recordingUri);

      const capturedDraft = this.dependencies.readDraft();
      if (!capturedDraft || capturedDraft.ownerKey !== initiatingDraft.ownerKey) {
        this.setError(msg("This draft is no longer available."), "retry", "draft-unavailable");
        return;
      }
      this.capturedDraft = capturedDraft;
      if (this.transcription?.start && this.recordingUri) {
        const start = this.transcription.start;
        const uri = this.recordingUri;
        this.liveTranscription = runTranscriptionOperation(() =>
          start(uri, { signal: abortController.signal }),
        ).then(
          (text) => ({ text }),
          (error: unknown) => {
            if (this.isCurrent(operationToken) && this.state.phase === "recording") {
              if (this.dependencies.retryFailedRecording) {
                // The recording goes on without the live transcript and is transcribed when it ends.
                return { text: null };
              }
              void this.discardRecording(transcriptionFailure(error));
            }
            return { error };
          },
        );
      }
      this.dependencies.recorder.record();
      this.recordingStartedAt = Date.now();
      this.setState({ phase: "recording", error: null, errorAction: null });
    } catch (error) {
      if (!this.isCurrent(operationToken)) return;
      if (isMicrophonePermissionError(error))
        this.setError(MICROPHONE_PERMISSION_ERROR, "retry", "microphone-blocked");
      else if (isMicrophoneNotFoundError(error))
        this.setError(msg("No microphone found."), "settings", "microphone-missing");
      else this.setError(msg("Could not start voice recording."), "retry", "start-failed");
    } finally {
      if (sessionToken && this.sessionToken === sessionToken) {
        // Idle here is a failed start cancelled from inside `onStateChange`.
        if (
          this.isCurrent(operationToken) &&
          (this.state.phase === "error" || this.state.phase === "idle")
        ) {
          await this.releaseResources();
        } else if (!this.isCurrent(operationToken) && !this.finishing) {
          await this.releaseResources();
        }
      }
    }
  }

  /** The connection was lost or replaced. The recording stays; nothing waits for the old one. */
  connectionChanged(): void {
    this.transcription?.streaming?.cancel?.();
    this.dropUpload?.();
  }

  stop(): Promise<void> {
    if (this.state.phase !== "recording") return Promise.resolve();
    return this.finishRecording(false, null);
  }

  /** Hands the kept recording to another controller, which then owns its file. */
  takeKeptRecording(): { readonly uri: string; readonly ownerKey: string } | null {
    const { kept } = this;
    if (!kept || this.state.phase !== "error") return null;
    this.kept = null;
    this.readyTranscript = null;
    this.ownedRecordingUris.delete(kept.uri);
    this.setState(IDLE_STATE);
    return kept;
  }

  /** Stops what is running. A saved recording stays: only `discardKeptRecording` deletes it. */
  cancel(): void {
    const { phase } = this.state;
    if (this.keepingInterrupted || (phase === "error" && this.kept)) return;
    if (
      this.dependencies.retryFailedRecording &&
      (phase === "transcribing" ||
        phase === "post-processing" ||
        (phase === "preparing" && this.kept))
    ) {
      this.invalidateOperation();
      this.setError(
        msg("You have a saved recording that was not transcribed."),
        "retry",
        "recording-saved",
      );
      return;
    }
    this.discard();
  }

  /** The user confirmed deleting this recording, whatever happened while they were asked. */
  discardKeptRecording(uri: string): void {
    if (this.kept?.uri === uri) this.discard();
  }

  private discard(): void {
    if (this.state.phase === "idle") return;
    this.discarding = true;
    this.kept = null;
    this.readyTranscript = null;
    switch (this.state.phase) {
      case "error":
        this.deleteOwnedRecordings();
        this.setState(IDLE_STATE);
        return;
      case "preparing":
        this.invalidateOperation();
        this.setState(IDLE_STATE);
        return;
      case "recording":
        this.discardRecording(null);
        return;
      case "transcribing":
      case "post-processing":
        this.invalidateOperation();
        this.setState(IDLE_STATE);
        return;
    }
  }

  skipPostProcessing(): void {
    if (this.state.phase !== "post-processing") return;
    this.skipPostProcessingRequested = true;
    this.postProcessingAbortController?.abort();
  }

  interruptRecording(
    failure: VoiceInputFailure = {
      ...translatableMessage(msg("Voice recording was interrupted.")),
      code: "interrupted",
    },
    completedUri: string | null = null,
  ): Promise<void> | void {
    if (this.state.phase === "preparing") {
      this.invalidateOperation();
      this.setFailure(failure, "retry");
      return;
    }
    if (this.state.phase !== "recording") return;
    this.rememberRecordingUri(completedUri);
    this.recordingUri = completedUri ?? this.recordingUri;
    return this.discardRecording(failure);
  }

  appMovedToBackground(): Promise<void> | void {
    // A call, a timer alert or an app switch must not cost the user what they already said.
    if (this.state.phase === "recording") return this.stop();
    return this.interruptRecording(
      translatableMessage(msg("Voice input stopped when the app moved to the background.")),
    );
  }

  handleRecorderStatus(status: VoiceRecorderStatus): Promise<void> | void {
    if (this.state.phase !== "recording") return;
    if (status.url && this.recordingUri && status.url !== this.recordingUri) return;
    if (status.hasError) {
      return this.interruptRecording(
        status.error === null ? undefined : { message: status.error },
        status.url,
      );
    }
    if (status.isFinished) {
      if (!status.url) {
        return this.interruptRecording();
      }
      return this.finishRecording(true, status.url);
    }
  }

  ownerChanged(): void {
    if (this.state.phase === "idle") return;
    if (!this.dependencies.retryFailedRecording) return this.cancel();
    switch (this.state.phase) {
      case "recording":
        void this.interruptRecording();
        return;
      case "error":
        this.cancel();
        return;
      case "preparing":
        if (!this.kept) return this.cancel();
        break;
    }
    this.invalidateOperation();
    this.setError(msg("Voice recording was interrupted."), "retry", "interrupted");
  }

  dispose(): void {
    clearTimeout(this.onlineRetryTimer);
    if (this.dependencies.persistRecording) {
      // The persisted copy outlives this controller, so only its own files are released.
      if (this.state.phase === "recording") {
        const { capturedDraft } = this;
        this.invalidateOperation();
        this.state = IDLE_STATE;
        void this.keepInterruptedRecording(capturedDraft).then(() => this.releaseResources());
        return;
      }
      if (this.kept || this.state.phase === "transcribing" || this.state.phase === "error") {
        this.invalidateOperation();
        this.state = IDLE_STATE;
        return;
      }
    }
    switch (this.state.phase) {
      case "idle":
        return;
      case "error":
        this.discard();
        return;
      case "recording":
        this.discardRecording(null);
        return;
      default:
        this.invalidateOperation();
        this.setState(IDLE_STATE);
    }
  }

  private async finishRecording(
    alreadyStopped: boolean,
    completedUri: string | null,
    knownTranscript?: string,
  ): Promise<void> {
    if (this.finishing || (this.state.phase !== "recording" && this.state.phase !== "preparing"))
      return;
    this.finishing = true;
    const brief =
      this.recordingStartedAt !== null &&
      Date.now() - this.recordingStartedAt < MAX_SILENT_RECORDING_MS;
    const operationToken = this.operationToken;
    this.setState({ phase: "transcribing", error: null, errorAction: null });

    let pendingRelease: Promise<void> | undefined;
    try {
      let durationMillis: number | undefined;
      if (this.recordingHandler && !alreadyStopped) {
        // Native meters reset on stop. If unavailable, the WAV fallback carries its own duration.
        try {
          durationMillis = this.dependencies.recordingDurationMillis?.();
        } catch {}
      }
      if (!alreadyStopped) await this.dependencies.recorder.stop();
      if (this.recordingHandler) pendingRelease = this.releaseAudioSession();
      else await this.releaseAudioSession();
      this.recordingUri = completedUri ?? this.dependencies.recorder.uri ?? this.recordingUri;
      this.rememberRecordingUri(this.recordingUri);
      this.keepRecording(this.recordingUri, this.capturedDraft);
      if (!this.isCurrent(operationToken)) return;
      const transcription = this.transcription;
      let recordingUri = this.recordingUri;
      if (this.recordingHandler && recordingUri && this.transcriptionAbortController) {
        if (this.dependencies.readDraft()?.ownerKey !== this.capturedDraft?.ownerKey) {
          this.setError(msg("This draft is no longer available."), "retry", "draft-unavailable");
          return;
        }
        const result = await this.recordingHandler(recordingUri, {
          ...(durationMillis === undefined ? {} : { durationMillis }),
          signal: this.transcriptionAbortController.signal,
        });
        if (!this.isCurrent(operationToken)) return;
        if (result === "cancelled" && this.kept) {
          this.setError(msg("This draft is no longer available."), "retry", "draft-unavailable");
          return;
        }
        this.kept = null;
        if (result !== "cancelled") this.dependencies.onDraftCommitted?.();
        this.setState(IDLE_STATE);
        return;
      }
      if (
        !transcription ||
        (!transcription.streaming && !recordingUri) ||
        !this.transcriptionAbortController ||
        !this.capturedDraft
      ) {
        this.setError(msg("Could not finish voice recording."), "retry", "finish-failed");
        return;
      }

      const signal = this.transcriptionAbortController.signal;
      const capturedDraft = this.capturedDraft;
      let transcript: string;
      try {
        const live = this.liveTranscription ? await this.liveTranscription : null;
        if (live && "error" in live) throw live.error;
        transcript =
          knownTranscript ??
          live?.text ??
          (await runTranscriptionOperation(async () => {
            try {
              // A retry already has its file; its stream failed before.
              if (transcription.streaming && !completedUri)
                return await transcription.streaming.finish({ signal });
            } catch (error) {
              // The web recorder saves a streamed recording only once its stream has failed.
              recordingUri ??= this.dependencies.recorder.uri;
              if (signal.aborted || !recordingUri) throw error;
              this.rememberRecordingUri(recordingUri);
              this.keepRecording(recordingUri, capturedDraft);
            }
            return Promise.race([
              transcription.transcribe(recordingUri!, { signal }),
              new Promise<never>((_, reject) => {
                this.dropUpload = () =>
                  reject(
                    this.dependencies.retryWhenOnline
                      ? offlineTranscriptionError()
                      : voiceConnectionLost(),
                  );
              }),
            ]);
          }));
      } catch (error) {
        if (this.isCurrent(operationToken)) this.setFailure(transcriptionFailure(error), "retry");
        return;
      }
      if (!this.isCurrent(operationToken)) return;

      const postProcessingAbortController = new AbortController();
      const cleanup =
        knownTranscript === undefined && transcript.trim().length > 0
          ? this.dependencies.postProcess?.(transcript, {
              signal: postProcessingAbortController.signal,
              draft: capturedDraft,
            })
          : null;
      if (cleanup) {
        this.setState({ phase: "post-processing", error: null, errorAction: null });
        this.postProcessingAbortController = postProcessingAbortController;
        this.skipPostProcessingRequested = false;
        const rawTranscript = transcript;
        try {
          // Skip resolves immediately with the raw transcript; the abort signal tells the
          // provider request to stop but its settlement is not awaited.
          transcript = await Promise.race([
            cleanup,
            new Promise<string>((resolve) =>
              postProcessingAbortController.signal.addEventListener(
                "abort",
                () => resolve(rawTranscript),
                { once: true },
              ),
            ),
          ]);
        } catch (error) {
          if (!this.skipPostProcessingRequested) {
            this.dependencies.onPostProcessingError?.(error);
          }
        }
        if (!this.isCurrent(operationToken)) return;
      }

      const pendingInput = transcript.trim() ? this.dependencies.waitForDraft?.(signal) : undefined;
      if (pendingInput) {
        await pendingInput;
        if (!this.isCurrent(operationToken)) return;
      }
      const result = resolveTranscriptCommit(
        capturedDraft,
        this.dependencies.readDraft(),
        transcript,
        transcription.locale,
      );
      if (result.kind === "stale") {
        this.readyTranscript = {
          uri: this.kept?.uri ?? recordingUri,
          ownerKey: capturedDraft.ownerKey,
          transcription,
          text: transcript,
        };
        this.setError(
          msg("The draft changed while voice input was running. The transcript was not added."),
          "retry",
          "draft-changed",
        );
        return;
      }
      if (result.kind === "empty") {
        if (brief) this.kept = null;
        this.setError(msg("No speech was detected."), "retry", "no-speech");
        return;
      }

      const { locale } = transcription;
      this.dependencies.commitDraft(result.text, result.selection, (draft, edit) =>
        resolveTranscriptCommit(capturedDraft, draft, transcript, locale, edit),
      );
      this.kept = null;
      this.dependencies.onDraftCommitted?.();
      this.setState(IDLE_STATE);
    } catch (error) {
      if (this.isCurrent(operationToken)) {
        if (this.recordingHandler && isVoiceTranscriptionError(error)) {
          this.setFailure(transcriptionFailure(error), "retry");
          return;
        }
        this.keepRecording(this.recordingUri ?? this.dependencies.recorder.uri, this.capturedDraft);
        this.setError(msg("Could not finish voice recording."), "retry", "finish-failed");
      }
    } finally {
      this.finishing = false;
      this.dropUpload = null;
      await this.releaseResources(pendingRelease);
    }
  }

  private async discardRecording(failure: VoiceInputFailure | null): Promise<void> {
    const { capturedDraft } = this;
    this.invalidateOperation();
    this.keepingInterrupted = failure !== null && this.dependencies.retryFailedRecording === true;
    if (failure?.message) this.setFailure(failure, "retry");
    else this.setState(IDLE_STATE);
    if (this.keepingInterrupted) {
      await this.keepInterruptedRecording(capturedDraft);
      this.keepingInterrupted = false;
      // Nothing was saved, so whoever waited for the recording can let go.
      if (!this.kept && this.state.phase === "error") this.setState(this.state);
    }
    await this.releaseResources();
  }

  private async keepInterruptedRecording(draft: VoiceDraftSnapshot | null): Promise<void> {
    try {
      await this.dependencies.recorder.stop();
    } catch {}
    await this.releaseAudioSession();
    this.recordingUri = this.dependencies.recorder.uri ?? this.recordingUri;
    this.rememberRecordingUri(this.recordingUri);
    this.keepRecording(this.recordingUri, draft);
  }

  private keepRecording(uri: string | null, draft: VoiceDraftSnapshot | null): void {
    if (!this.dependencies.retryFailedRecording || this.discarding || !uri || !draft) return;
    if (this.kept?.uri === uri) return;
    let keptUri = uri;
    try {
      keptUri = this.dependencies.persistRecording?.(uri, draft.ownerKey) ?? uri;
    } catch {}
    this.kept = { uri: keptUri, ownerKey: draft.ownerKey };
    this.keptDictation = this.transcription !== null;
    this.ownedRecordingUris.add(keptUri);
    // An interruption reports its error before the recorder has closed the file.
    if (this.state.phase === "error")
      this.setState({ ...this.state, recordingUri: keptUri, ...this.retainedRetry() });
  }

  /** Raw audio is attached again on retry, so only dictation counts as retained. */
  private retainedRetry(): Pick<VoiceInputState, "hasRetainedRetry"> {
    return this.readyTranscript || (this.kept && this.keptDictation)
      ? { hasRetainedRetry: true }
      : {};
  }

  private async releaseResources(pendingRelease?: Promise<void>): Promise<void> {
    if (this.sessionToken) this.sessionToken.abandoned = true;
    if (pendingRelease) await pendingRelease;
    this.transcriptionAbortController?.abort();
    this.postProcessingAbortController?.abort();
    this.rememberRecordingUri(this.recordingUri);
    try {
      this.rememberRecordingUri(this.dependencies.recorder.uri);
    } catch {}
    if (this.recordingConfigured) {
      try {
        await this.dependencies.recorder.stop();
        this.rememberRecordingUri(this.dependencies.recorder.uri);
      } catch {}
    }
    await this.liveTranscription;
    this.liveTranscription = null;
    this.recordingUri = null;
    this.deleteOwnedRecordings();
    await this.releaseAudioSession();
    releaseSession(this.sessionToken);
    this.sessionToken = null;
    this.capturedDraft = null;
    this.transcription = null;
    this.recordingHandler = null;
    this.transcriptionAbortController = null;
    this.postProcessingAbortController = null;
    this.skipPostProcessingRequested = false;
  }

  private deleteOwnedRecordings(): void {
    for (const uri of this.ownedRecordingUris) {
      if (uri === this.kept?.uri || uri === this.readyTranscript?.uri) continue;
      try {
        this.dependencies.deleteRecording(uri);
      } catch {}
    }
    this.ownedRecordingUris.clear();
    if (this.kept) this.ownedRecordingUris.add(this.kept.uri);
    if (this.readyTranscript?.uri) this.ownedRecordingUris.add(this.readyTranscript.uri);
  }

  private rememberRecordingUri(uri: string | null): void {
    if (uri) this.ownedRecordingUris.add(uri);
  }

  private async releaseAudioSession(): Promise<void> {
    if (!this.recordingConfigured) return;
    try {
      await this.dependencies.releaseRecording();
      this.recordingConfigured = false;
    } catch {}
  }

  private invalidateOperation(): void {
    this.operationToken += 1;
    if (this.sessionToken) this.sessionToken.abandoned = true;
    this.transcriptionAbortController?.abort();
    this.postProcessingAbortController?.abort();
  }

  private isCurrent(operationToken: number): boolean {
    return operationToken === this.operationToken;
  }

  private setError(
    error: string,
    errorAction: VoiceInputState["errorAction"],
    errorCode?: VoiceInputErrorCode,
  ): void {
    this.setFailure({ ...translatableMessage(error), code: errorCode }, errorAction);
  }

  private setFailure(failure: VoiceInputFailure, errorAction: VoiceInputState["errorAction"]) {
    if (failure.code === "timed-out") this.timeouts += 1;
    this.setState({
      phase: "error",
      error: failure.message,
      errorAction,
      ...(failure.code === undefined ? {} : { errorCode: failure.code }),
      ...this.retainedRetry(),
      ...(failure.i18nMessage === undefined ? {} : { i18nMessage: failure.i18nMessage }),
      ...(this.kept === null ? {} : { recordingUri: this.kept.uri }),
    });
  }

  private setState(state: VoiceInputState): void {
    if ((state.phase === "idle" || state.phase === "error") && this.sessionToken) {
      this.sessionToken.abandoned = true;
    }
    this.state = state;
    this.scheduleOnlineRetry();
    this.dependencies.onStateChange(state);
  }

  private scheduleOnlineRetry(): void {
    clearTimeout(this.onlineRetryTimer);
    const { retryWhenOnline } = this.dependencies;
    if (this.state.phase === "idle") {
      this.onlineRetryDelay = FIRST_ONLINE_RETRY_MS;
      this.timeouts = 0;
    }
    // A dropped connection can end as a timeout, so one is retried; a slow service is not.
    const waits =
      this.state.errorCode === "offline" ||
      (this.state.errorCode === "timed-out" && this.timeouts === 1);
    if (!retryWhenOnline || !this.kept || !waits) return;
    const { state } = this;
    this.onlineRetryTimer = setTimeout(() => {
      this.onlineRetryDelay = Math.min(this.onlineRetryDelay * 2, MAX_ONLINE_RETRY_MS);
      retryWhenOnline();
      if (this.state === state) this.scheduleOnlineRetry();
    }, this.onlineRetryDelay);
  }
}

export function resetVoiceInputGlobalsForTests(): void {
  activeSession = null;
  activeTranscriptionOperation = null;
}
