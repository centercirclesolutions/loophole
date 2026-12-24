/**
 * `live_build_drum_setup` (write).
 *
 * A whole Drum Rack setup from one description: track, kit, per-pad and track devices,
 * parameter values and pad levels. See core's `runBuildDrumSetup` for the order of steps
 * and what happens when one fails.
 */

import { z } from 'zod';

import {
  MAX_DRUM_PADS,
  MAX_SETUP_DEVICES,
  MAX_SETUP_PARAMS,
  runBuildDrumSetup,
} from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { FilePath, ImportFlag, importNote } from './shape.js';

const ParamSpec = z
  .object({
    name: z
      .string()
      .min(1)
      .describe('Parameter name as live_get_device_params lists it (case ignored)'),
    value: z
      .number()
      .finite()
      .optional()
      .describe(
        "A number in the parameter's own range, in Live internal units as live_get_device_params reports " +
          'them (Compressor Threshold, for one, is 0 to 1 in Live 12.4.25, not dB)',
      ),
    label: z
      .string()
      .min(1)
      .optional()
      .describe(
        'A label of a quantized parameter, for example "High-pass" (Auto Filter in Live 12.4.25); give value or label, not both',
      ),
  })
  .strict();

const DeviceSpec = z
  .object({
    name: z
      .string()
      .min(1)
      .describe(
        'A built-in Live audio effect, for example "EQ Eight", "Compressor" or "Saturator"',
      ),
    params: z
      .array(ParamSpec)
      .max(MAX_SETUP_PARAMS)
      .optional()
      .describe('Parameter values to set on this device once it exists'),
  })
  .strict();

const DeviceList = z.array(DeviceSpec).max(MAX_SETUP_DEVICES);

const inputSchema = z
  .object({
    trackId: TrackReference.optional().describe(
      'Build on this regular MIDI track, which must have no instrument. Omit to create a new MIDI track.',
    ),
    trackName: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe('Name for the new track (only without trackId)'),
    pads: z
      .array(
        z
          .object({
            note: z
              .number()
              .int()
              .min(0)
              .max(127)
              .describe(
                'MIDI note that triggers the pad, 0 to 127 (36 is C1, the first standard pad)',
              ),
            filePath: FilePath,
            devices: DeviceList.optional().describe(
              "Audio effects after this pad's Simpler, in order",
            ),
            volumeDb: z
              .number()
              .finite()
              .optional()
              .describe(
                'Pad volume as a fader level in dB (0 is the default level, 0.85 internal)',
              ),
            panning: z.number().finite().optional().describe('Pad pan, -1 (left) to 1 (right)'),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_DRUM_PADS)
      .describe('One entry per pad; each note at most once'),
    trackDevices: DeviceList.optional().describe(
      'Audio effects after the Drum Rack on the track, in order: they process the whole kit',
    ),
    importIntoProject: ImportFlag,
  })
  .strict();

export const buildDrumSetupTool = defineTool({
  name: 'live_build_drum_setup',
  title: 'Build drum setup',
  description:
    'Build a whole Drum Rack setup in one call: a MIDI track (a new one, named trackName, or trackId, an ' +
    'existing regular MIDI track with no instrument), a Drum Rack with one pad per sample (as ' +
    "live_build_drum_kit does), built-in audio effects after each pad's Simpler (devices) and after the rack " +
    'on the track (trackDevices), then every parameter value and pad level written together in one ' +
    'transaction. Everything that needs no Live is checked first, and a bad request changes nothing: notes, ' +
    'paths, the track, device lists (an instrument is refused: each pad already has its Simpler), and that ' +
    'each value gives one of value or label. Parameter names, labels and ranges can only be checked once ' +
    'Live has made the devices: a value that does not match (no parameter of that name, a label it does not ' +
    'have, a number outside its range) is not written and is listed in notWritten with the reason and the ' +
    "device's parameter names, and the rest are written; set those afterwards with live_batch set_param. " +
    'Values are Live internal units, as live_get_device_params reports them (Compressor Threshold is 0 to 1 ' +
    'in Live 12.4.25, not dB). volumeDb sets the pad volume on the track fader curve, which rack chains ' +
    'follow (measured); panning is -1 to 1. The SDK has no routing, so "everything through a compressor ' +
    'except the hat" is a Compressor on each other pad, and a Compressor in trackDevices processes the whole ' +
    'kit. The build is many undo steps (the track, the kit, one per device, one for all the values; the ' +
    'count is not verified in Live). If Live refuses a step part way (an unknown device name, an effect it ' +
    'will not take), the error says what was built and how to remove it. Live shows its progress dialog ' +
    'during the build, and cancelling it stops between steps. Returns the track, the rack, per pad the ' +
    'chain, Simpler, devices with the parameters set, pad volume and pan, then written and notWritten.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const result = await runBuildDrumSetup(bridge, {
      trackId: args.trackId,
      trackName: args.trackName,
      pads: args.pads,
      trackDevices: args.trackDevices,
      importIntoProject: args.importIntoProject,
      withProgress: (title, work) => bridge.withProgress(title, work),
    });
    const deviceCount =
      result.pads.reduce((sum, pad) => sum + pad.devices.length, 0) + result.trackDevices.length;
    const missed = result.notWritten;
    const summary =
      `Built a Drum Rack with ${String(result.pads.length)} pad(s) and ${String(deviceCount)} device(s) ` +
      `on ${result.trackCreated ? 'a new' : 'the'} track, and wrote ${String(result.written)} value(s).${importNote(result)}` +
      (missed.length === 0
        ? ''
        : ` ${String(missed.length)} value(s) were NOT written (see notWritten): ` +
          missed
            .slice(0, 3)
            .map((item) => `${item.target}${item.param === undefined ? '' : ` "${item.param}"`}`)
            .join(', ') +
          (missed.length > 3 ? ' and more.' : '.'));
    return ok(result, summary);
  },
});
