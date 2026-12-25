import { expect, it } from "vite-plus/test";

import { createRemoteVoiceTranscriber } from "./remoteTranscriber.ts";

const uint32 = (...values: Array<number>) =>
  values.flatMap((value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const box = (type: string, ...content: Array<Array<number>>): Array<number> => {
  const body = content.flat();
  return [...uint32(body.length + 8), ...Buffer.from(type), ...body];
};

/** A recording with one four-byte frame per second, each carrying its own index. */
function recording(seconds: number) {
  const times = [...uint32(0, 0, 0, 1000, seconds * 1000)];
  const moov = (audioOffset: number) =>
    box(
      "moov",
      box("mvhd", times),
      box(
        "trak",
        box("tkhd", uint32(0, 0, 0, 1, 0, seconds * 1000)),
        box(
          "mdia",
          box("mdhd", times),
          box("hdlr", uint32(0)),
          box(
            "minf",
            box("smhd", uint32(0)),
            box("dinf"),
            box(
              "stbl",
              box("stsd", uint32(0, 0)),
              box("stts", uint32(0, 1, seconds, 1000)),
              box("stsc", uint32(0, 1, 1, seconds, 1)),
              box("stsz", uint32(0, 4, seconds)),
              box("stco", uint32(0, 1, audioOffset)),
            ),
          ),
        ),
      ),
    );
  const ftyp = box("ftyp", [...Buffer.from("isom")]);
  const frames = Array.from({ length: seconds }, (_, index) => uint32(index));
  return Uint8Array.from([
    ...ftyp,
    ...moov(ftyp.length + moov(0).length + 8),
    ...box("mdat", ...frames),
  ]);
}

function framesOf(part: Uint8Array) {
  const buffer = Buffer.from(part);
  const audio = buffer.subarray(buffer.indexOf("mdat") + 4);
  return Array.from({ length: audio.length / 4 }, (_, index) => audio.readUInt32BE(index * 4));
}

it("sends a long recording in parts and resumes a retry from the part that failed", async () => {
  const bytes = recording(15 * 60);
  const sent: Array<Array<number>> = [];
  let online = false;
  const transcriber = createRemoteVoiceTranscriber({
    language: "",
    readAudio: async () => ({ bytes, mimeType: "audio/mp4" }),
    send: async (audio) => {
      if (sent.length === 1 && !online) return { _tag: "Failure", reason: "offline" };
      sent.push(framesOf(audio.bytes));
      return { _tag: "Success", text: `part ${sent.length}` };
    },
  });
  const signal = new AbortController().signal;
  const { transcribe } = await transcriber.prepare({ signal });

  await expect(transcribe("file:///cache/a.m4a", { signal })).rejects.toMatchObject({
    code: "offline",
  });
  online = true;
  await expect(transcribe("file:///documents/b.m4a", { signal })).resolves.toBe(
    "part 1 part 2 part 3",
  );

  // Consecutive parts share one frame, so the decoder loses no sound at a cut.
  const joined = sent.flatMap((frames, index) => (index === 0 ? frames : frames.slice(1)));
  expect(joined).toEqual(Array.from({ length: 15 * 60 }, (_, index) => index));
});
