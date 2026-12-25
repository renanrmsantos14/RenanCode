import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { File, Paths } from "expo-file-system";

// Only the file name is stored: iOS moves the document directory when the app updates.
const KeptRecording = Schema.Struct({
  file: Schema.NonEmptyString,
  ownerKey: Schema.NonEmptyString,
  label: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(EnvironmentId),
});
type KeptRecording = typeof KeptRecording.Type;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(KeptRecording));
const noteFile = () => new File(Paths.document, "kept-voice-recording.json");

/** Copies a recording out of the cache, where the system may delete it, and returns the copy's uri. */
export function keepVoiceRecording(uri: string, details: Omit<KeptRecording, "file">): string {
  const extension = /\.[a-z0-9]+$/i.exec(uri)?.[0] ?? ".m4a";
  const file = `voice-recording-${Date.now()}${extension}`;
  const copy = new File(Paths.document, file);
  new File(uri).copySync(copy);
  noteFile().writeSync(JSON.stringify({ ...details, file }));
  return copy.uri;
}

export function moveKeptVoiceRecording(uri: string, details: Omit<KeptRecording, "file">): void {
  if (readKeptVoiceRecording()?.uri !== uri) return;
  noteFile().writeSync(JSON.stringify({ ...details, file: new File(uri).name }));
}

export function readKeptVoiceRecording() {
  try {
    const { file, ...details } = decode(noteFile().textSync());
    const recording = new File(Paths.document, file);
    return recording.exists ? { ...details, uri: recording.uri } : null;
  } catch {
    return null;
  }
}

export function deleteVoiceRecording(uri: string): void {
  if (readKeptVoiceRecording()?.uri === uri) noteFile().delete();
  new File(uri).delete();
}
