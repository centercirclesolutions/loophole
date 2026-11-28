/** `live_duplicate_device` (write): copy a device to the slot right after it. */

import { z } from 'zod';

import { runDuplicateDevice } from '@othmanadi/loophole-core';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { DeviceReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ deviceId: DeviceReference }).strict();

export const duplicateDeviceTool = defineTool({
  name: 'live_duplicate_device',
  title: 'Duplicate device',
  description:
    'Duplicate one device: the copy sits right after the original in the same track or rack chain and is expected to ' +
    'keep its parameter values (not verified: read them with live_get_device_params), and has its own device and parameter references (read them with ' +
    'live_get_device_params). A device inside a rack chain (from live_list_devices with includeChains) works too. Effects and effect racks ' +
    'only: Live cannot duplicate an instrument (Simpler, Operator, Instrument Rack, Drum Rack), so those are refused up front; ' +
    'duplicate the track instead with live_duplicate_track. A renamed rack or a plug-in is not recognised here and Live may refuse it. Expected to be one undo step (not verified). Returns the ' +
    'copy as { deviceId, name, type, parameterCount } (a rack copy also has chainCount).',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another device.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const copy = await runDuplicateDevice(bridge, args.deviceId);
    return ok(
      {
        deviceId: copy.id,
        name: copy.name,
        type: copy.type,
        parameterCount: copy.parameterCount,
      },
      `Duplicated the device as "${copy.name}".`,
    );
  },
});
