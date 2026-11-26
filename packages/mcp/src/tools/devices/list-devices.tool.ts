/**
 * `live_list_devices` (read).
 *
 * The devices on one track, each with its device reference, name, type and parameter
 * count. With `includeChains`, racks list their chains (each with a chain reference) and
 * the devices in them, nested down to a depth cap. Pass a device reference to
 * `live_get_device_params` to see its parameters.
 */

import { z } from 'zod';

import { MAX_CHAIN_DEPTH } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { TrackReference } from '../../schemas/primitives.js';
import { DEFAULT_CHAIN_LIMIT, fitDevices } from './shape.js';

/** Serialized size the device list may reach, well under the result size cap. */
const LIST_BUDGET_BYTES = 18_000;

const inputSchema = z
  .object({
    trackId: TrackReference,
    includeChains: z
      .boolean()
      .optional()
      .describe(
        `List the chains of racks and Drum Racks, and the devices in them, down to ${String(MAX_CHAIN_DEPTH)} levels of nested racks (default false)`,
      ),
    chainOffset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Index of the first chain to list in every rack (default 0). Only with includeChains.',
      ),
    chainLimit: z
      .number()
      .int()
      .min(1)
      .max(128)
      .optional()
      .describe(
        `Most chains to list in every rack (default ${String(DEFAULT_CHAIN_LIMIT)}). The list may hold fewer to stay under the size cap. Only with includeChains.`,
      ),
  })
  .strict();

export const listDevicesTool = defineTool({
  name: 'live_list_devices',
  title: 'List devices',
  description:
    'List the devices on one current track reference, in chain order. Each entry has a device reference ' +
    '(deviceId), name, type (device / rack / drum-rack / simpler) and parameterCount; a rack also has ' +
    'chainCount and a Simpler has samplePath (null when no sample is loaded). A VST3 or AU plugin is one ' +
    'device of type "device". With includeChains, every rack lists its chains: each has a chain reference ' +
    '(chainId), its index, the devices in it (which can be racks with chains of their own) and, on a Drum Rack, ' +
    'receivingNote (the MIDI note that triggers it). Nesting is listed down to ' +
    `${String(MAX_CHAIN_DEPTH)} levels; a rack at that depth shows chainsTruncated and no chains. Chains come ` +
    'in a window per rack (chainOffset, chainLimit) that shrinks to stay under the result size cap: compare ' +
    'chains.length with chainCount and call again with another chainOffset to see the rest. The SDK has no chain ' +
    'name. Pass a deviceId to live_get_device_params to read its parameters (also for a device inside a chain), or a ' +
    'chainId to live_get_chain_mixer.',
  inputSchema,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: (args, bridge) => {
    const includeChains = args.includeChains === true;
    const all = bridge.listDevices(args.trackId, { includeChains });
    const { devices, window, shrunk } = fitDevices(
      all,
      { offset: args.chainOffset ?? 0, limit: args.chainLimit ?? DEFAULT_CHAIN_LIMIT },
      LIST_BUDGET_BYTES,
    );
    const note = !includeChains
      ? ''
      : shrunk
        ? ` Chains are windowed: ${String(window.limit)} per rack from chain ${String(window.offset)} (the list was shrunk to fit the size cap); use chainOffset to see more.`
        : ` Chains are windowed: up to ${String(window.limit)} per rack from chain ${String(window.offset)}.`;
    return Promise.resolve(
      ok(
        {
          trackId: args.trackId,
          devices,
          ...(includeChains ? { chainOffset: window.offset, chainLimit: window.limit } : {}),
        },
        `Track ${args.trackId}: ${String(devices.length)} device(s).${note}`,
      ),
    );
  },
});
