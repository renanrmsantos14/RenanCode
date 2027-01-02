import { msg, useGT, useMessages } from "gt-react";
import type { VoiceInputErrorCode } from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, DownloadIcon, XIcon } from "lucide-react";

import { saveKeptRecording } from "../../speech/keptRecording";
import { Button } from "../ui/button";
import { VoiceInputPill } from "./VoiceInputPill";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const VOICE_ERROR_LABELS: Readonly<Record<VoiceInputErrorCode, string>> = {
  "microphone-blocked": msg("Mic blocked"),
  "microphone-missing": msg("No mic found"),
  "draft-unavailable": msg("Draft unavailable"),
  "already-recording": msg("Already recording"),
  unavailable: msg("Voice input unavailable"),
  "still-transcribing": msg("Still transcribing"),
  "language-unsupported": msg("Language unsupported"),
  "start-failed": msg("Couldn’t start"),
  interrupted: msg("Recording interrupted"),
  "finish-failed": msg("Couldn’t finish"),
  "transcription-failed": msg("Transcription failed"),
  "draft-changed": msg("Draft changed"),
  "no-speech": msg("No speech heard"),
  offline: msg("No connection"),
  "timed-out": msg("Timed out"),
  "recording-saved": msg("Audio saved"),
  "microphone-failed": msg("Mic failed"),
  "microphone-disconnected": msg("Mic disconnected"),
};

export function VoiceInputErrorPill(props: {
  error: string | null;
  errorAction: "retry" | "settings" | null;
  errorCode?: VoiceInputErrorCode | undefined;
  /** The audio behind this error, kept until it is transcribed or discarded. */
  recordingUri?: string | undefined;
  hasRetainedRetry?: boolean | undefined;
  disabled?: boolean;
  cancelShortcutLabel?: string | null;
  size?: "default" | "compact" | undefined;
  onRetry(): void;
  onDismiss(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const message = props.error ?? gt`Voice input failed`;
  const openSettings = props.errorAction === "settings";
  const { recordingUri } = props;
  const compact = props.size === "compact";
  const errorLabel = props.errorCode ? VOICE_ERROR_LABELS[props.errorCode] : undefined;
  const action = openSettings
    ? { label: gt`Open voice settings`, text: gt`Settings` }
    : props.hasRetainedRetry || recordingUri !== undefined
      ? {
          label: gt`Retry transcription`,
          text: gt({ context: "verb, retries transcription" })`Retry`,
        }
      : { label: gt`Record again`, text: gt`Record again` };
  return (
    <VoiceInputPill tone="error" size={props.size}>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size={compact ? "icon-xs-pill" : "icon-sm-pill"}
            variant="ghost"
            aria-label={
              recordingUri === undefined ? gt`Dismiss voice input error` : gt`Discard recording`
            }
            onPointerDown={(event) => event.preventDefault()}
            onClick={props.onDismiss}
            className="shrink-0"
          >
            <XIcon />
          </Button>
        }
        label={
          recordingUri !== undefined
            ? gt`Discard recording`
            : props.cancelShortcutLabel
              ? gt`Dismiss (${{ shortcut: props.cancelShortcutLabel }})`
              : gt`Dismiss`
        }
      />
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            role="status"
            aria-label={message}
            className="flex min-w-0 items-center gap-1.5 rounded-sm text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
        label={message}
      >
        <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{errorLabel ? m(errorLabel) : gt`Voice input failed`}</span>
      </SharedTooltipTrigger>
      {recordingUri === undefined ? null : (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size={compact ? "icon-xs-pill" : "icon-sm-pill"}
              variant="ghost"
              aria-label={gt`Save audio`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => void saveKeptRecording(recordingUri)}
              className="ms-auto shrink-0"
            >
              <DownloadIcon />
            </Button>
          }
          label={gt`Save audio`}
        />
      )}
      {props.errorAction ? (
        <Button
          type="button"
          size={compact ? "xs-pill" : "sm-pill"}
          variant="outline"
          aria-label={action.label}
          disabled={props.disabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (openSettings) {
              if (recordingUri === undefined) props.onDismiss();
              void navigate({ to: "/settings/voice" });
            } else {
              props.onRetry();
            }
          }}
          className={recordingUri === undefined ? "ms-auto shrink-0" : "shrink-0"}
        >
          {action.text}
        </Button>
      ) : (
        <span aria-hidden className="w-1.5 shrink-0" />
      )}
    </VoiceInputPill>
  );
}
