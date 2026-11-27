/**
 * Track loudness measurement: decode a rendered WAV, measure it, delete the temp file.
 *
 * Shared by the real adapter and the fake bridge so both report the same shape. The file
 * I/O is injected (core never imports `node:fs` or an audio decoder). The measuring is
 * {@link analyzeLoudness}; this module only adds the sample count, duration and channel
 * count, and makes sure the rendered temp file is removed whether or not decoding worked.
 */

import { badInput } from '../errors.js';
import type { RenderResult, TrackLoudnessInfo } from '../dtos.js';
import { analyzeLoudness } from '../transforms/loudness.js';

/** Decoded PCM plus the sample rate it was decoded at. */
export interface DecodedAudio {
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
}

/** An injected decoder that returns channels and sample rate. */
export type DecodeAudioFile = (wavPath: string) => Promise<DecodedAudio>;

/** An injected file remover. May reject (the host can refuse); the caller reports that. */
export type RemoveFile = (path: string) => Promise<void>;

/**
 * Decode and measure a rendered file, then delete it. The file is removed in a `finally`,
 * so a decode failure does not leave it behind. A failed delete never fails the analysis;
 * it is reported as `tempFileDeleted: false`.
 */
export async function measureRenderedTrack(
  render: RenderResult,
  decode: DecodeAudioFile,
  remove: RemoveFile,
): Promise<TrackLoudnessInfo> {
  let decoded: DecodedAudio;
  try {
    decoded = await decode(render.path);
  } catch (error) {
    await remove(render.path).catch(() => undefined);
    throw error;
  }
  let tempFileDeleted = true;
  try {
    await remove(render.path);
  } catch {
    tempFileDeleted = false;
  }

  if (!Number.isFinite(decoded.sampleRate) || !(decoded.sampleRate > 0)) {
    throw badInput('Decoded audio has an invalid sample rate.');
  }
  const channelCount = decoded.channels.length;
  const samplesPerChannel = decoded.channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const loudness = analyzeLoudness(decoded.channels);
  return {
    track: render.track,
    peakDb: loudness.peakDb,
    rmsDb: loudness.rmsDb,
    crestDb: loudness.crest,
    silent: loudness.isSilent,
    channelCount,
    sampleRate: decoded.sampleRate,
    samplesPerChannel,
    durationSeconds: samplesPerChannel / decoded.sampleRate,
    tempFileDeleted,
  };
}
