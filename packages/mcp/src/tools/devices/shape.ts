/** The wire shape of a device listing. Chain windowing happens in the bridge, not here. */

import type { DeviceSummary } from '@othmanadi/loophole-core';

/** Chains listed per rack unless the caller asks for another window. */
export const DEFAULT_CHAIN_LIMIT = 16;

export interface ChainWindow {
  /** First chain of each top-level rack. Nested racks always start at chain 0. */
  readonly offset: number;
  /** Most chains listed per rack. */
  readonly limit: number;
}

/** One device with the chains the bridge listed for it. */
export function shapeDevice(device: DeviceSummary): Record<string, unknown> {
  return {
    deviceId: device.id,
    name: device.name,
    type: device.type,
    parameterCount: device.parameterCount,
    ...(device.chainCount === undefined ? {} : { chainCount: device.chainCount }),
    ...(device.samplePath === undefined ? {} : { samplePath: device.samplePath }),
    ...(device.chainsTruncated === true ? { chainsTruncated: true } : {}),
    ...(device.chains === undefined
      ? {}
      : {
          chains: device.chains.map((chain) => ({
            chainId: chain.id,
            index: chain.index,
            ...(chain.receivingNote === undefined ? {} : { receivingNote: chain.receivingNote }),
            devices: chain.devices.map((inner) => shapeDevice(inner)),
          })),
        }),
  };
}

export interface FittedDevices {
  readonly devices: Record<string, unknown>[];
  /** The chain window actually used; its limit is smaller than asked when the list was shrunk. */
  readonly window: ChainWindow;
  /** True when the window was shrunk below the requested limit. */
  readonly shrunk: boolean;
}

/**
 * Ask the bridge for the devices with the requested chain window, halving the limit and
 * asking again until the serialized list fits `budgetBytes` (or the limit is 1). The bridge
 * issues references only for the chains it lists, so the list that is returned is exactly
 * the set of references that were issued last. Each retry walks the track again; a listing
 * without chains never retries.
 */
export function fitDevices(
  list: (window: ChainWindow) => readonly DeviceSummary[],
  requested: ChainWindow,
  budgetBytes: number,
): FittedDevices {
  let limit = requested.limit;
  for (;;) {
    const window = { offset: requested.offset, limit };
    const shaped = list(window).map((device) => shapeDevice(device));
    if (limit <= 1 || JSON.stringify(shaped).length <= budgetBytes) {
      return { devices: shaped, window, shrunk: limit < requested.limit };
    }
    limit = Math.max(1, Math.floor(limit / 2));
  }
}
