/** `live_duplicate_device` (write): copy a device to the slot right after it. */

import { z } from 'zod';

import { defineTool } from '../registry.js';
import { ok } from '../../result/ok.js';
import { DeviceReference } from '../../schemas/primitives.js';

const inputSchema = z.object({ deviceId: DeviceReference }).strict();

export const duplicateDeviceTool = defineTool({
  name: 'live_duplicate_device',
  title: 'Duplicate device',
  description:
    'Duplicate one device: the copy sits right after the original in the same track chain and is expected to ' +
    'keep its parameter values (not verified: read them with live_get_device_params), and has its own device and parameter references (read them with ' +
    'live_get_device_params). Devices inside rack chains cannot be addressed yet. Expected to be one undo step (not verified). Returns the ' +
    'copy as { deviceId, name, type, parameterCount }.',
  inputSchema,
  annotations: {
    readOnlyHint: false,
    // Not idempotent: each call adds another device.
    idempotentHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  handle: async (args, bridge) => {
    const copy = await bridge.duplicateDevice(args.deviceId);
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
