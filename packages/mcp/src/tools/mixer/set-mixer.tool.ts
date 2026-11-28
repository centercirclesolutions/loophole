/**
 * `live_set_mixer` (write).
 *
 * Write volume, panning and / or send levels of one track (regular, return or main).
 * Every value is checked against its range before anything is written.
 */

import { z } from 'zod';

import {
  badInput,
  dbToParamValue,
  isMeasuredVolumeRange,
  type MixerPatch,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { shapeMixer } from './shape.js';

const inputSchema = z
  .object({
    trackId: TrackReference,
    volume: z
      .number()
      .finite()
      .optional()
      .describe('Volume in Live internal units (see live_get_mixer min and max)'),
    volumeDb: z
      .number()
      .finite()
      .optional()
      .describe(
        'Volume as a fader level in dB, instead of volume (give one, not both). From the fader curve measured on ' +
          'track volume in Live 12.4.25: above +6 dB clamps to the top (1.0), very low dB clamps toward 0. For -Infinity ' +
          'pass volume 0.',
      ),
    panning: z
      .number()
      .finite()
      .optional()
      .describe('Pan in Live internal units (see live_get_mixer min and max)'),
    sends: z
      .array(
        z
          .object({
            index: z.number().int().min(0).describe('Send index, from 0'),
            value: z.number().finite().describe('Send level in Live internal units'),
          })
          .strict(),
      )
      .max(32)
      .optional()
      .describe('Send levels to write; each index at most once'),
  })
  .strict()
  .refine(
    (args) => args.volume === undefined || args.volumeDb === undefined,
    'Provide volume or volumeDb, not both',
  )
  .refine(
    (args) =>
      args.volume !== undefined ||
      args.volumeDb !== undefined ||
      args.panning !== undefined ||
      (args.sends?.length ?? 0) > 0,
    'Provide at least one of volume, volumeDb, panning or sends',
  );

export const setMixerTool = defineTool({
  name: 'live_set_mixer',
  title: 'Set mixer',
  description:
    'Set volume, panning and / or send levels of one track reference (regular, return or main). Values are Live ' +
    'internal units; read each range with live_get_mixer. Volume can instead be given as volumeDb (fader dB, ' +
    'converted with the curve measured on track volume in Live 12.4.25; refused together with volume, and refused ' +
    'when the track volume range is not 0..1). Every value and send index is validated before any ' +
    'write, so a bad value or a send index that does not exist changes nothing. One call is ONE undo step ' +
    'however many values it writes (volume, pan and two sends reverted with a single undo; proven in Live ' +
    '12.4.25). Returns the post-write mixer of that track; its volume has the resulting internal value and volumeDb.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    let volume = args.volume;
    if (args.volumeDb !== undefined) {
      const current = (await bridge.getTrackMixer(args.trackId)).volume;
      if (!isMeasuredVolumeRange(current)) {
        throw badInput(
          `volumeDb needs a volume range of 0..1; this track's is ${String(current.min)}..${String(current.max)}.`,
          'Pass volume in internal units instead.',
        );
      }
      volume = dbToParamValue(args.volumeDb, current);
    }
    const patch: MixerPatch = {
      ...(volume === undefined ? {} : { volume }),
      ...(args.panning === undefined ? {} : { panning: args.panning }),
      ...(args.sends === undefined ? {} : { sends: args.sends }),
    };
    const mixer = await bridge.setMixer(args.trackId, patch);
    return ok(shapeMixer(mixer), 'Updated the mixer of the referenced track.');
  },
});
