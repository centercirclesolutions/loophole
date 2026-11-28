/**
 * `live_analyze_track_loudness` (read).
 *
 * Render an audio track's pre-FX audio over a beat range, measure it (peak, RMS, crest),
 * and delete the rendered temp file. Nothing in the Set changes, so there is no undo step.
 * With `targetRmsDb` it also suggests the fader level that would land the track's RMS on
 * that target, using the measured fader curve.
 *
 * The render is PRE-FX: it is the track's audio before its devices and before the fader.
 * The suggestion therefore ignores everything after the render point (device gain,
 * compression) and the current fader position.
 */

import { z } from 'zod';
import {
  dbToParamValue,
  isMeasuredVolumeRange,
  paramValueToDb,
  suggestTrimDb,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { BeatPosition, TrackReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    startBeat: BeatPosition,
    endBeat: BeatPosition,
    targetRmsDb: z
      .number()
      .min(-80)
      .max(0)
      .optional()
      .describe(
        'Optional target RMS level in dBFS (-80..0, for example -18). When set, the result also ' +
          'carries a suggested fader level. The measurement is pre-FX and pre-fader, so the ' +
          'suggestion assumes the signal reaches the fader unchanged by the track devices.',
      ),
  })
  .strict()
  .refine((a) => a.endBeat > a.startBeat, {
    message: 'endBeat must be greater than startBeat',
    path: ['endBeat'],
  });

const NOTE =
  "Measured on the track's pre-FX audio (before its devices and its fader), over the requested beat " +
  'range. Audio tracks only. Levels are dBFS; silence reads -120 dBFS with silent true.';

/** Round to two decimals; dB values past that are measurement noise. */
const db = (value: number): number => Math.round(value * 100) / 100;

export const analyzeTrackLoudnessTool = defineTool({
  name: 'live_analyze_track_loudness',
  title: 'Analyze track loudness',
  description:
    "Measure the loudness of one audio track's PRE-FX audio over a beat range (startBeat..endBeat, same " +
    'bounds as live_render_track): peak dBFS, RMS dBFS, crest factor in dB, sample count and duration, ' +
    'channel count, and a silent flag (true when every sample is zero). The audio is rendered to a temp ' +
    'file, measured and deleted, and the Set is not changed, so there is nothing to undo. The level is ' +
    "taken BEFORE the track's devices and BEFORE the fader, so it is the source level, not what reaches " +
    'the master. Audio tracks only: a MIDI, return or main track is refused with WRONG_TYPE before ' +
    'anything is rendered. Live 12.4.25 does not normalize the render, so the levels are the track as ' +
    'recorded. Optionally pass targetRmsDb (for example -18) to also get suggestedFaderDb, the fader level ' +
    "(dB, from the fader curve measured in Live 12.4.25) that would put the track's RMS on that target " +
    'if nothing after the render point changed its level; it is clamped to the fader range, and it is ' +
    'null for a silent track or a volume parameter outside the measured 0..1 range. That suggestion ' +
    'ignores track devices and the current fader position. Apply it with live_set_mixer volumeDb. While it ' +
    "renders, Live shows its progress dialog (it blocks Live's UI until the measurement ends); cancelling " +
    'that dialog does not stop a render already running.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    // The dialog is opened only for a track that can be measured; a stale, return, main or
    // MIDI track is refused by the bridge without flashing one.
    const target = bridge.getTrackTarget(args.trackId);
    const measure = (): ReturnType<typeof bridge.analyzeTrackLoudness> =>
      bridge.analyzeTrackLoudness(args.trackId, args.startBeat, args.endBeat);
    const loudness =
      target.role === 'track' && target.kind === 'audio'
        ? await bridge.withProgress('Measuring loudness…', async (progress) => {
            await progress.update(`Rendering and measuring "${target.name}" (pre-FX)…`, 10);
            return measure();
          })
        : await measure();

    let suggestion: {
      readonly targetRmsDb: number;
      readonly suggestedFaderDb: number | null;
      readonly suggestedVolumeValue: number | null;
      readonly currentFaderDb: number | null;
      readonly clamped: boolean;
      readonly basis: string;
    } | null = null;
    if (args.targetRmsDb !== undefined) {
      const basis =
        'Pre-FX, pre-fader measurement: assumes nothing after the render point changes the level.';
      const volume = (await bridge.getTrackMixer(args.trackId)).volume;
      const measured = isMeasuredVolumeRange(volume);
      const currentFaderDb = measured ? paramValueToDb(volume.value) : null;
      if (loudness.silent || !measured) {
        suggestion = {
          targetRmsDb: args.targetRmsDb,
          suggestedFaderDb: null,
          suggestedVolumeValue: null,
          currentFaderDb: currentFaderDb === null ? null : finiteOrNull(currentFaderDb),
          clamped: false,
          basis: loudness.silent
            ? `${basis} The track is silent, so no level can be suggested.`
            : `${basis} The volume parameter is not on the measured 0..1 range, so no dB is given.`,
        };
      } else {
        const wantedDb = suggestTrimDb(loudness.rmsDb, args.targetRmsDb);
        const value = dbToParamValue(wantedDb, volume);
        const achievedDb = paramValueToDb(value);
        suggestion = {
          targetRmsDb: args.targetRmsDb,
          suggestedFaderDb: db(achievedDb),
          suggestedVolumeValue: Math.round(value * 10000) / 10000,
          currentFaderDb: finiteOrNull(currentFaderDb),
          clamped: Math.abs(achievedDb - wantedDb) > 0.05,
          basis,
        };
      }
    }

    const data = {
      trackId: args.trackId,
      track: loudness.track,
      startBeat: args.startBeat,
      endBeat: args.endBeat,
      peakDb: db(loudness.peakDb),
      rmsDb: db(loudness.rmsDb),
      crestDb: db(loudness.crestDb),
      silent: loudness.silent,
      sampleCount: loudness.samplesPerChannel,
      sampleRate: loudness.sampleRate,
      durationSeconds: Math.round(loudness.durationSeconds * 1000) / 1000,
      channelCount: loudness.channelCount,
      tempFileDeleted: loudness.tempFileDeleted,
      note: NOTE,
      ...(suggestion === null ? {} : { suggestion }),
    };
    const summary = loudness.silent
      ? `Track "${loudness.track}" is silent over this range (pre-FX).`
      : `Track "${loudness.track}" (pre-FX): peak ${String(data.peakDb)} dBFS, RMS ${String(data.rmsDb)} dBFS, crest ${String(data.crestDb)} dB over ${String(data.durationSeconds)} s.`;
    return ok(data, summary);
  },
});

function finiteOrNull(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? db(value) : null;
}
