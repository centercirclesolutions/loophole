/**
 * File I/O for rendered audio: decode a WAV the host wrote to its temp directory, and
 * delete it afterwards. Shared by Gain Stage Doctor and the loudness analysis tool so
 * there is one render-and-decode path. The temp directory is readable by the Extension
 * Host (the render writes there); `fs.stat` on user files is refused, so neither function
 * stats anything.
 */

import { readFile, unlink } from 'node:fs/promises';
import decodeAudio from 'audio-decode';
import type { DecodedAudio, DecodeWav } from '@othmanadi/loophole-core';

interface AudioBufferLike {
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

/** Decode an audio file to per-channel PCM and its sample rate. */
export async function decodeAudioFile(path: string): Promise<DecodedAudio> {
  const decoded = (await decodeAudio(await readFile(path))) as AudioBufferLike;
  return {
    channels: Array.from({ length: decoded.numberOfChannels }, (_, channel) =>
      decoded.getChannelData(channel),
    ),
    sampleRate: decoded.sampleRate,
  };
}

/** Channels-only decoder in the shape Gain Stage Doctor injects. */
export const decodeWav: DecodeWav = async (path) => [...(await decodeAudioFile(path)).channels];

/** Delete a rendered temp file. */
export async function removeFile(path: string): Promise<void> {
  await unlink(path);
}
