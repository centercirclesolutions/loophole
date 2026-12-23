/**
 * `live_gain_stage` (write).
 *
 * The extension's "Gain Stage…" command as a tool: measure audio tracks and set their faders
 * so each lands on one RMS level, through core's {@link analyzeGainStageDoctor} and
 * {@link applyGainStageDoctor}.
 */

import { z } from 'zod';

import {
  type GainStageProposal,
  analyzeGainStageDoctor,
  applyGainStageDoctor,
  badInput,
  isMeasuredVolumeRange,
  paramValueToDb,
  sdkRejected,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';

const DEFAULT_TARGET_DB = -18;

const inputSchema = z
  .object({
    trackIds: z
      .array(TrackReference)
      .min(1)
      .max(64)
      .refine((ids) => new Set(ids).size === ids.length, 'Give each track reference once')
      .describe('The audio tracks to level, each once'),
    targetRmsDb: z
      .number()
      .min(-80)
      .max(0)
      .optional()
      .describe('RMS level in dBFS each track should reach at its fader (default -18)'),
    dryRun: z
      .boolean()
      .optional()
      .describe('Only measure and report the new fader levels; write nothing (default false)'),
  })
  .strict();

/** Two decimals; null for -Infinity (a fader at the bottom). */
const db = (value: number): number | null =>
  Number.isFinite(value) ? Math.round(value * 100) / 100 : null;

export const gainStageTool = defineTool({
  name: 'live_gain_stage',
  title: 'Gain stage',
  description:
    'Set the faders of several audio tracks so each has the same RMS level, as the "Gain Stage…" track menu ' +
    'command does. Each track is measured over the whole span of its Arrangement clips, before its devices and ' +
    'fader, so gaps between clips lower its RMS, and level changes made by devices are not counted. Read the ' +
    'result as a starting balance. The new fader level replaces the current one; it is not added to it. A ' +
    'fader stops at +6 dB, reported as clamped. peakAfterFaderDb is the measured peak plus the new fader level: ' +
    'above 0 the track is hot. Silent tracks and tracks without Arrangement clips are listed in skipped and ' +
    'left alone. MIDI, group, return and main tracks are refused before anything is measured. All faders are ' +
    'written in one transaction. Use dryRun to show the plan first. Rendering shows a progress dialog that ' +
    'blocks Live; cancelling it stops before the next track and changes no fader. For one track or a chosen ' +
    'beat range use live_analyze_track_loudness.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Measured before the fader, so a second run lands on the same levels.
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const targetDb = args.targetRmsDb ?? DEFAULT_TARGET_DB;
    const details = new Map(bridge.listTrackDetails().map((track) => [track.id, track]));
    const targets = args.trackIds.map((id) => {
      const target = bridge.getTrackTarget(id);
      if (target.role !== 'track' || target.kind !== 'audio' || details.get(id)?.isGroup === true) {
        throw badInput(
          `"${target.name}" is not a regular audio track. Nothing was measured or changed.`,
          'Leave out MIDI, group, return and main tracks.',
        );
      }
      return target;
    });

    const skipped: { trackId: string; track: string; reason: string }[] = [];
    const measurable = targets.filter(({ id, name }) => {
      const hasClips = bridge.listClips(id).some((clip) => clip.location === 'arrangement');
      if (!hasClips) skipped.push({ trackId: id, track: name, reason: 'no Arrangement clips' });
      return hasClips;
    });

    const proposals: GainStageProposal[] = [];
    const tracks: Record<string, unknown>[] = [];
    if (measurable.length > 0) {
      await bridge.withProgress('Measuring tracks…', async (progress) => {
        for (const [index, { id, name }] of measurable.entries()) {
          if (progress.isCancelled()) {
            throw sdkRejected(
              'Cancelled in Live. No fader was changed.',
              'Ask before trying again.',
            );
          }
          await progress.update(`Measuring "${name}"…`, (100 * index) / measurable.length);
          const volume = (await bridge.getTrackMixer(id)).volume;
          if (!isMeasuredVolumeRange(volume)) {
            skipped.push({ trackId: id, track: name, reason: 'unknown fader range' });
            continue;
          }
          const [proposal] = (await analyzeGainStageDoctor(bridge, { trackIds: [id], targetDb }))
            .proposals;
          if (proposal === undefined || proposal.status === 'silence') {
            skipped.push({ trackId: id, track: name, reason: 'silent' });
            continue;
          }
          const newDb = paramValueToDb(proposal.proposedValue);
          proposals.push(proposal);
          tracks.push({
            trackId: id,
            track: name,
            peakDb: db(proposal.peakDb),
            rmsDb: db(proposal.rmsDb),
            crestDb: db(proposal.crest),
            oldFaderDb: db(paramValueToDb(volume.value)),
            newFaderDb: db(newDb),
            peakAfterFaderDb: db(proposal.peakDb + newDb),
            clamped: Math.abs(newDb - proposal.trimDb) > 0.05,
          });
        }
        if (progress.isCancelled()) {
          throw sdkRejected('Cancelled in Live. No fader was changed.', 'Ask before trying again.');
        }
      });
    }

    const dryRun = args.dryRun === true;
    if (!dryRun) await applyGainStageDoctor(bridge, { targetDb, proposals });
    const written = !dryRun && proposals.length > 0;
    return ok(
      { targetRmsDb: targetDb, dryRun, written, tracks, skipped },
      `${written ? 'Set' : 'Measured'} ${String(tracks.length)} track(s) for ${String(targetDb)} dBFS RMS, skipped ${String(skipped.length)}.` +
        (written ? '' : ' No fader was changed.'),
    );
  },
});
