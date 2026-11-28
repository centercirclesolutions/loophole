/**
 * Tool 11 — `live_insert_device` (write).
 *
 * Add a built-in Live device (a Reverb, an EQ Eight) at a position in a device chain:
 * onto a track, or into a rack chain such as one Drum Rack pad. One queued transaction =
 * one undo. Built-in devices only; an unknown name is rejected (`SDK_REJECTED`). The
 * result lists the device's parameter references so the model can address them with
 * live_set_param.
 */

import { z } from 'zod';

import { runInsertChainDevice, runInsertDevice } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { ChainReference, TrackReference } from '../../schemas/primitives.js';

const inputSchema = z
  .object({
    trackId: TrackReference.optional().describe('Insert onto this track'),
    chainId: ChainReference.optional().describe(
      'Insert into this rack chain (a chainId from live_list_devices with includeChains, e.g. one Drum Rack pad)',
    ),
    deviceName: z
      .string()
      .min(1)
      .describe(
        "Exact built-in Live device name, e.g. 'Reverb'. Built-in devices only; third-party / VST not supported.",
      ),
    index: z
      .number()
      .finite()
      .int()
      .min(0)
      .describe('Insert position in the device chain of the track or rack chain'),
  })
  .strict()
  .refine(
    (args) => [args.trackId, args.chainId].filter((target) => target !== undefined).length === 1,
    'Name exactly one of trackId or chainId',
  );

export const insertDeviceTool = defineTool({
  name: 'live_insert_device',
  title: 'Insert device',
  description:
    'Insert a built-in Live device (e.g. Reverb, EQ Eight) at an index in a device chain. Name exactly one ' +
    'target: trackId puts it on a track; chainId puts it inside a rack chain, such as one Drum Rack pad or a ' +
    'chain of an Instrument or Audio Effect Rack (chain ids come from live_list_devices with includeChains). ' +
    'One undo step (measured for a chain insert). A MIDI track holds one instrument: inserting a built-in ' +
    'instrument (Simpler, Operator, Drum Rack, Instrument Rack and so on) on a track that already has one is ' +
    'refused up front, naming the existing instrument. A rack chain also holds one instrument, and an instrument ' +
    'goes into a chain only when its rack sits on a regular MIDI track. Live keeps the instrument before the ' +
    'audio effects: an audio effect placed in front of the instrument is refused, on a track and in a chain, so ' +
    'put it after (live_list_devices shows the order). An index past the end of the chain is refused up front. ' +
    "Live's own refusals come back as SDK_REJECTED with these reasons in the hint. Whether a plug-in is an " +
    'instrument is not known to the SDK, so Live may refuse one too. ' +
    'Built-in devices only; third-party / VST is not supported and an unknown name is rejected. Returns the new ' +
    'device reference and its parameters, each as { id, name, value, min, max } in Live internal units, ready ' +
    'for live_set_param or a live_batch set_param op without another read (labels of quantized parameters ' +
    'and default values come from live_get_device_params, which pages a large device).',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call inserts another instance of the device.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const device =
      args.chainId !== undefined
        ? await runInsertChainDevice(bridge, args.chainId, args.deviceName, args.index)
        : await runInsertDevice(bridge, args.trackId!, args.deviceName, args.index);
    const target =
      args.chainId !== undefined ? { chainId: args.chainId } : { trackId: args.trackId };
    const data = {
      ...target,
      device: { id: device.id, name: device.name },
      params: device.parameters.map((p) => ({
        id: p.id,
        name: p.name,
        value: p.value,
        min: p.min,
        max: p.max,
      })),
    };
    return ok(
      data,
      `Inserted a device with ${String(device.parameters.length)} ` +
        `addressable parameter(s). Set one with live_set_param.`,
    );
  },
});
