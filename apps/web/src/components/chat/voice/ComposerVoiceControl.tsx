import { useGT } from "gt-react";
import { DownloadIcon, MicIcon, RotateCwIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { confirmDiscardRecording, saveKeptRecording } from "../../../speech/keptRecording";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import type { ComposerVoiceInput } from "./useComposerVoiceInput";

const WAVEFORM_BARS = 16;
const SAMPLE_INTERVAL_MS = 80;
const MIN_BAR_SCALE = 0.15;

const formatElapsed = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Scrolling loudness history: the newest sample enters on the right. */
function VoiceWaveform({ level }: { readonly level: () => number }) {
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples the microphone analyser outside React state
  useEffect(() => {
    const history = Array<number>(WAVEFORM_BARS).fill(0);
    let smoothed = 0;
    const timer = setInterval(() => {
      const next = level();
      smoothed = next > smoothed ? next : smoothed * 0.6 + next * 0.4;
      history.shift();
      history.push(smoothed);
      history.forEach((value, index) => {
        const bar = bars.current[index];
        if (!bar) return;
        bar.style.transform = `scaleY(${Math.max(MIN_BAR_SCALE, value)})`;
      });
    }, SAMPLE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [level]);
  return (
    <span aria-hidden className="flex h-5 shrink-0 items-center gap-0.5">
      {Array.from({ length: WAVEFORM_BARS }, (_, index) => (
        <span
          key={index}
          ref={(node) => {
            bars.current[index] = node;
          }}
          style={{ transform: `scaleY(${MIN_BAR_SCALE})` }}
          className="h-full w-0.5 origin-center rounded-full bg-foreground transition-transform duration-75 ease-out"
        />
      ))}
    </span>
  );
}

export function ComposerVoiceControl({ voice }: { readonly voice: ComposerVoiceInput }) {
  const gt = useGT();
  const { phase, error, recordingUri } = voice.state;

  if (phase === "recording") {
    return (
      <div role="status" aria-label={gt`Recording dictation`} className="flex items-center gap-1.5">
        <VoiceWaveform level={voice.level} />
        <span className="w-8 text-end text-xs tabular-nums text-muted-foreground">
          {formatElapsed(voice.elapsedSeconds)}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Cancel dictation`}
          onClick={voice.cancel}
        >
          <XIcon />
        </Button>
        <Button
          variant="default"
          size="icon-sm"
          aria-label={gt`Finish dictation`}
          onClick={voice.stop}
        >
          <SquareIcon className="fill-current" />
        </Button>
      </div>
    );
  }

  if (phase === "preparing" || phase === "transcribing") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size="sm" />
        {phase === "transcribing" ? gt`Transcribing…` : null}
      </span>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {phase === "error" && error ? (
        <Tooltip>
          <TooltipTrigger
            render={<span role="alert" className="truncate text-xs text-destructive" />}
          >
            {error}
          </TooltipTrigger>
          <TooltipPopup>{error}</TooltipPopup>
        </Tooltip>
      ) : null}
      {recordingUri === undefined ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Save audio`}
          title={gt`Save audio`}
          onClick={() => void saveKeptRecording(recordingUri)}
        >
          <DownloadIcon />
        </Button>
      )}
      {phase === "error" ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={
            recordingUri === undefined
              ? gt({ context: "dismiss dictation error" })`Dismiss`
              : gt`Discard recording`
          }
          title={recordingUri === undefined ? undefined : gt`Discard recording`}
          onClick={
            recordingUri === undefined
              ? voice.cancel
              : () => void confirmDiscardRecording(() => voice.discardRecording(recordingUri))
          }
        >
          <XIcon />
        </Button>
      ) : null}
      {recordingUri === undefined ? (
        <Button variant="ghost" size="icon-sm" aria-label={gt`Dictate`} onClick={voice.toggle}>
          <MicIcon />
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={voice.toggle}>
          <RotateCwIcon />
          {gt`Try again`}
        </Button>
      )}
    </div>
  );
}
