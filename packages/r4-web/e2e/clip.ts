/**
 * The test clip: WebM with VP8, made here so that no large file is committed.
 *
 * VP8 in WebM because every build of Chromium and Firefox decodes it; H.264
 * depends on the build. `frames.ivf` holds its pictures, 12 red then 12 blue
 * ones with a white square that moves. No real data:
 *
 *   ffmpeg -f lavfi -i color=red:size=160x120:rate=12:duration=1 \
 *     -f lavfi -i color=blue:size=160x120:rate=12:duration=1 \
 *     -f lavfi -i color=white:size=24x24:rate=12:duration=2 -filter_complex \
 *     "[0][1]concat=n=2[b];[b][2]overlay=x='mod(n,12)*11':y=48" -c:v libvpx \
 *     -g 1 -crf 20 -b:v 400k -pix_fmt yuv420p -fflags +bitexact \
 *     -flags:v +bitexact frames.ivf
 *
 * Every second is filled up to SECOND_BYTES, the size of a real 2 Mbit/s video:
 * Firefox reads on, and sends no new range, to a position less than 1 MiB ahead.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const FPS = 12;
const IVF_HEADER = 32;
const IVF_FRAME_HEADER = 12;

/** The first half of the clip is red, the second half blue. */
export const CLIP_SECONDS = 24;
export const SECOND_BYTES = 256 * 1024;

/** One EBML element; its size always takes 8 bytes, so positions are known. */
function element(id: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(body.length));
  size[0] = 0x01;
  return Buffer.concat([Buffer.from(id, "hex"), size, body]);
}

function uint(value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

function float(value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return bytes;
}

function readFrames(): Buffer[] {
  const ivf = readFileSync(join(import.meta.dirname, "frames.ivf"));
  const frames: Buffer[] = [];
  let at = IVF_HEADER;
  while (at < ivf.length) {
    const start = at + IVF_FRAME_HEADER;
    at = start + ivf.readUInt32LE(at);
    frames.push(ivf.subarray(start, at));
  }
  return frames;
}

/** One second: 12 key frames, then a Void element up to SECOND_BYTES. */
function cluster(second: number, frames: Buffer[]): Buffer {
  const blocks = frames.map((frame, index) => {
    const header = Buffer.from([0x81, 0, 0, 0x80]); // track 1, time, key frame
    header.writeInt16BE(Math.round((index * 1000) / FPS), 1);
    return element("a3", header, frame);
  });
  const content = [element("e7", uint(second * 1000)), ...blocks];
  const used = Buffer.concat(content).length;
  return element("1f43b675", ...content, element("ec", Buffer.alloc(SECOND_BYTES - used)));
}

/** The index of the clusters, which follow it: `first` is where they start. */
function cues(clusters: Buffer[], first: number): Buffer {
  let at = first;
  return element("1c53bb6b", ...clusters.map((bytes, second) => {
    const place = element("b7", element("f7", uint(1)), element("f1", uint(at)));
    at += bytes.length;
    return element("bb", element("b3", uint(second * 1000)), place);
  }));
}

/** `blueFirst` makes another clip of the same size: the halves change places. */
export function makeClip({ codec = "V_VP8", blueFirst = false } = {}): Buffer {
  const frames = readFrames();
  const clusters = Array.from({ length: CLIP_SECONDS }, (_, second) =>
    cluster(second, (second < CLIP_SECONDS / 2) === blueFirst ? frames.slice(FPS) : frames.slice(0, FPS)));
  const info = element("1549a966",
    element("2ad7b1", uint(1_000_000)), element("4489", float(CLIP_SECONDS * 1000)));
  const video = element("e0", element("b0", uint(160)), element("ba", uint(120)));
  const track = element("ae", element("d7", uint(1)), element("73c5", uint(1)),
    element("83", uint(1)), element("86", Buffer.from(codec)), video);
  const head = Buffer.concat([info, element("1654ae6b", track)]);
  const first = head.length + cues(clusters, 0).length;
  return Buffer.concat([
    element("1a45dfa3", element("4282", Buffer.from("webm")),
      element("4287", uint(2)), element("4285", uint(2))),
    element("18538067", head, cues(clusters, first), ...clusters),
  ]);
}
