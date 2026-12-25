import type { SpeechPcm } from "@t3tools/shared/speech";

// Short enough that a part uploads and transcribes within one request on a slow connection.
const PART_SECONDS = 5 * 60;
const CUT_SEARCH_SECONDS = 15;
const PCM_SAMPLE_RATE = 16_000;
const PCM_UNITS_PER_SECOND = 10;

/**
 * Where to cut a recording, as unit indexes from 0 to `count`. Each inner cut lands on the quietest
 * moment near an even split, so words are rarely cut in half.
 */
function planCuts(input: {
  readonly count: number;
  readonly unitsPerSecond: number;
  readonly loudness: (unit: number) => number;
}): ReadonlyArray<number> {
  const { count, unitsPerSecond, loudness } = input;
  const parts = Math.ceil(count / unitsPerSecond / PART_SECONDS);
  const radius = Math.round(CUT_SEARCH_SECONDS * unitsPerSecond);
  const half = Math.max(1, Math.round(0.15 * unitsPerSecond));
  const cuts = [0];
  for (let part = 1; part < parts; part++) {
    const target = Math.round((part * count) / parts);
    let best = target;
    let bestLoudness = Infinity;
    for (let distance = 0; distance <= radius; distance++) {
      for (const cut of distance === 0 ? [target] : [target - distance, target + distance]) {
        let total = 0;
        for (let unit = cut - half; unit < cut + half; unit++) total += loudness(unit);
        if (total < bestLoudness) {
          best = cut;
          bestLoudness = total;
        }
      }
    }
    cuts.push(best);
  }
  cuts.push(count);
  return cuts;
}

/** Splits a long PCM recording at quiet moments. A short one comes back whole. */
export function splitPcmRecording(pcm: SpeechPcm): ReadonlyArray<SpeechPcm> {
  const pcm16 = "s16le" in pcm;
  const bytes = pcm16 ? pcm.s16le : pcm;
  const sampleBytes = pcm16 ? 2 : 4;
  const unitSamples = PCM_SAMPLE_RATE / PCM_UNITS_PER_SECOND;
  const unitBytes = unitSamples * sampleBytes;
  const count = Math.floor(bytes.byteLength / unitBytes);
  if (count <= PART_SECONDS * PCM_UNITS_PER_SECOND) return [pcm];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const loudness = (unit: number) => {
    let total = 0;
    for (let at = unit * unitBytes; at < (unit + 1) * unitBytes; at += sampleBytes)
      total += Math.abs(pcm16 ? view.getInt16(at, true) : view.getFloat32(at, true));
    return total;
  };
  const cuts = planCuts({ count, unitsPerSecond: PCM_UNITS_PER_SECOND, loudness });
  return cuts.slice(1).map((end, index) => {
    const part = bytes.subarray(
      cuts[index]! * unitBytes,
      end === count ? bytes.byteLength : end * unitBytes,
    );
    return pcm16 ? { s16le: part } : part;
  });
}

type Box = { readonly type: string; readonly start: number; readonly end: number };

/**
 * Splits a long AAC recording into standalone MP4 files without re-encoding. Each part is built when
 * it is read, so only one copy is in memory. A short or unrecognized recording comes back whole.
 */
export function splitMp4Recording(bytes: Uint8Array): ReadonlyArray<() => Uint8Array> {
  const whole = [() => bytes];
  try {
    const track = readMp4AudioTrack(bytes);
    if (!track) return whole;
    const { sizes, deltas, timescale } = track;
    const duration = deltas.reduce((total, delta) => total + delta, 0);
    const seconds = duration / timescale;
    if (!(seconds > PART_SECONDS)) return whole;
    const cuts = planCuts({
      count: sizes.length,
      unitsPerSecond: sizes.length / seconds,
      loudness: (frame) => aacFrameGain(bytes, track.offsets[frame]!),
    });
    return cuts.slice(1).map((end, index) => {
      // An AAC frame decodes fully only after the one before it, so parts share that frame.
      const start = Math.max(0, cuts[index]! - 1);
      return () => buildMp4Part(bytes, track, start, end);
    });
  } catch (error) {
    if (error instanceof RangeError) return whole;
    throw error;
  }
}

/** A mono AAC frame opens with its element type (3 bits), its tag (4) and its global gain (8). */
function aacFrameGain(bytes: Uint8Array, offset: number): number {
  const singleChannel = bytes[offset]! >> 5 === 0;
  return singleChannel ? ((bytes[offset]! & 1) << 7) | (bytes[offset + 1]! >> 1) : Infinity;
}

function boxesIn(bytes: Uint8Array, start: number, end: number): ReadonlyArray<Box> {
  const view = viewOf(bytes);
  const boxes: Array<Box> = [];
  for (let at = start; at + 8 <= end;) {
    let size = view.getUint32(at);
    if (size === 1) size = readUint64(view, at + 8);
    if (size === 0) size = end - at;
    if (size < 8 || at + size > end) throw new RangeError("Invalid MP4 box size.");
    boxes.push({
      type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)),
      start: at,
      end: at + size,
    });
    at += size;
  }
  return boxes;
}

function child(bytes: Uint8Array, parent: Box | undefined, type: string): Box | undefined {
  return parent && boxesIn(bytes, parent.start + 8, parent.end).find((box) => box.type === type);
}

function readMp4AudioTrack(bytes: Uint8Array) {
  const view = viewOf(bytes);
  const top = boxesIn(bytes, 0, bytes.byteLength);
  const ftyp = top.find((box) => box.type === "ftyp");
  const moov = top.find((box) => box.type === "moov");
  const mvhd = child(bytes, moov, "mvhd");
  const trak = child(bytes, moov, "trak");
  const tkhd = child(bytes, trak, "tkhd");
  const mdia = child(bytes, trak, "mdia");
  const mdhd = child(bytes, mdia, "mdhd");
  const hdlr = child(bytes, mdia, "hdlr");
  const minf = child(bytes, mdia, "minf");
  const smhd = child(bytes, minf, "smhd");
  const dinf = child(bytes, minf, "dinf");
  const stbl = child(bytes, minf, "stbl");
  const stsd = child(bytes, stbl, "stsd");
  const stts = child(bytes, stbl, "stts");
  const stsz = child(bytes, stbl, "stsz");
  const stsc = child(bytes, stbl, "stsc");
  const stco = child(bytes, stbl, "stco");
  const co64 = child(bytes, stbl, "co64");
  const chunks = stco ?? co64;
  if (!ftyp || !mvhd || !tkhd || !mdhd || !hdlr || !smhd || !dinf) return null;
  if (!stsd || !stts || !stsz || !stsc || !chunks) return null;

  const count = view.getUint32(stsz.start + 16);
  const fixedSize = view.getUint32(stsz.start + 12);
  const sizes = Array.from(
    { length: count },
    (_, index) => fixedSize || view.getUint32(stsz.start + 20 + index * 4),
  );

  const deltas: Array<number> = [];
  for (let entry = 0; entry < view.getUint32(stts.start + 12); entry++) {
    const at = stts.start + 16 + entry * 8;
    const delta = view.getUint32(at + 4);
    for (let left = view.getUint32(at); left > 0 && deltas.length < count; left--)
      deltas.push(delta);
  }

  const offsets: Array<number> = [];
  const runs = view.getUint32(stsc.start + 12);
  const chunkCount = view.getUint32(chunks.start + 12);
  for (let chunk = 0, run = 0; chunk < chunkCount && offsets.length < count; chunk++) {
    while (run + 1 < runs && view.getUint32(stsc.start + 16 + (run + 1) * 12) <= chunk + 1) run++;
    let at = co64
      ? readUint64(view, chunks.start + 16 + chunk * 8)
      : view.getUint32(chunks.start + 16 + chunk * 4);
    for (let left = view.getUint32(stsc.start + 20 + run * 12); left > 0; left--) {
      if (offsets.length === count) break;
      const size = sizes[offsets.length]!;
      if (at + size > bytes.byteLength) return null;
      offsets.push(at);
      at += size;
    }
  }
  if (offsets.length !== count || deltas.length !== count) return null;

  return {
    ftyp,
    mvhd,
    tkhd,
    mdhd,
    hdlr,
    smhd,
    dinf,
    stsd,
    sizes,
    deltas,
    offsets,
    timescale: view.getUint32(mdhd.start + (bytes[mdhd.start + 8] === 1 ? 28 : 20)),
    movieTimescale: view.getUint32(mvhd.start + (bytes[mvhd.start + 8] === 1 ? 28 : 20)),
  };
}

function buildMp4Part(
  bytes: Uint8Array,
  track: NonNullable<ReturnType<typeof readMp4AudioTrack>>,
  start: number,
  end: number,
): Uint8Array {
  const copy = (box: Box) => bytes.slice(box.start, box.end);
  const sizes = track.sizes.slice(start, end);
  const runs: Array<[count: number, delta: number]> = [];
  let duration = 0;
  for (const delta of track.deltas.slice(start, end)) {
    duration += delta;
    const last = runs.at(-1);
    if (last?.[1] === delta) last[0]++;
    else runs.push([1, delta]);
  }
  const movieDuration = Math.round((duration / track.timescale) * track.movieTimescale);
  const ftyp = copy(track.ftyp);
  const moov = (audioOffset: number) =>
    box(
      "moov",
      withDuration(copy(track.mvhd), 24, movieDuration),
      box(
        "trak",
        withDuration(copy(track.tkhd), 28, movieDuration),
        box(
          "mdia",
          withDuration(copy(track.mdhd), 24, duration),
          copy(track.hdlr),
          box(
            "minf",
            copy(track.smhd),
            copy(track.dinf),
            box(
              "stbl",
              copy(track.stsd),
              box("stts", uint32s(0, runs.length), uint32List(runs.flat())),
              box("stsc", uint32s(0, 1, 1, sizes.length, 1)),
              box("stsz", uint32s(0, 0, sizes.length), uint32List(sizes)),
              box("stco", uint32s(0, 1, audioOffset)),
            ),
          ),
        ),
      ),
    );
  const audioOffset = ftyp.byteLength + moov(0).byteLength + 8;
  const audio = sizes.map((size, index) => {
    const offset = track.offsets[start + index]!;
    return bytes.subarray(offset, offset + size);
  });
  return concat([ftyp, moov(audioOffset), box("mdat", ...audio)]);
}

/** Version 1 headers hold 64-bit times, which moves the duration 8 bytes and doubles its width. */
function withDuration(header: Uint8Array, offset: number, duration: number): Uint8Array {
  const view = viewOf(header);
  if (header[8] === 1) {
    view.setUint32(offset + 8, 0);
    view.setUint32(offset + 12, duration);
  } else view.setUint32(offset, duration);
  return header;
}

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const readUint64 = (view: DataView, at: number) =>
  view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);

function uint32List(values: ReadonlyArray<number>): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = viewOf(bytes);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return bytes;
}

const uint32s = (...values: ReadonlyArray<number>) => uint32List(values);

function box(type: string, ...content: ReadonlyArray<Uint8Array>): Uint8Array {
  const size = content.reduce((total, part) => total + part.byteLength, 8);
  const name = Uint8Array.from(type, (letter) => letter.charCodeAt(0));
  return concat([uint32s(size), name, ...content]);
}

function concat(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

const MAX_PARTIAL_TRANSCRIPTS = 4;
const partialTranscripts = new Map<string, Array<string>>();

/**
 * The text of the parts already transcribed, so a retry continues from the one that failed. Found by
 * the audio itself, because a kept recording is copied to another uri before its retry.
 */
export function partialTranscript(bytes: Uint8Array, scope: string) {
  let hash = 0x811c9dc5;
  for (let at = 0; at < bytes.byteLength; at += 997)
    hash = Math.imul(hash ^ bytes[at]!, 0x01000193);
  const key = `${scope}:${bytes.byteLength}:${hash}`;
  const texts = partialTranscripts.get(key) ?? [];
  return {
    done: texts.length,
    add: (text: string) => {
      texts.push(text.trim());
      partialTranscripts.set(key, texts);
      if (partialTranscripts.size > MAX_PARTIAL_TRANSCRIPTS)
        partialTranscripts.delete(partialTranscripts.keys().next().value!);
    },
    finish: () => {
      partialTranscripts.delete(key);
      return texts.filter(Boolean).join(" ");
    },
  };
}
