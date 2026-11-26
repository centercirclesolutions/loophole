/**
 * Telling instruments from effects, which the SDK cannot do. A device exposes a name and
 * (through the adapter) one of four types: `simpler` and `drum-rack` are instruments by
 * class, every other built-in is told apart by its name, and a rack is an instrument when
 * it is named "Instrument Rack" or holds an instrument in one of its listed chains. A
 * plug-in (type `device`) is never classified as an instrument: the SDK reports no
 * instrument-or-effect flag for it, so Live is left to refuse it (`SDK_REJECTED`). A
 * renamed rack with no listed chains is likewise not recognised.
 */

import type { DeviceSummary, DeviceType } from '../dtos.js';

/** Built-in Live instrument names (as `insertDevice` takes them). */
export const BUILTIN_INSTRUMENT_NAMES: ReadonlySet<string> = new Set([
  'Analog',
  'Collision',
  'Drift',
  'Drum Rack',
  'Electric',
  'Impulse',
  'Instrument Rack',
  'Meld',
  'Operator',
  'Sampler',
  'Simpler',
  'Tension',
  'Wavetable',
]);

/** True when `name` is a built-in instrument (Simpler, Operator, a Drum Rack and so on). */
export function isInstrumentName(name: string): boolean {
  return BUILTIN_INSTRUMENT_NAMES.has(name);
}

/** The part of a device the classification reads. */
export interface InstrumentCandidate {
  readonly name: string;
  readonly type: DeviceType;
  readonly chains?: readonly { readonly devices: readonly InstrumentCandidate[] }[] | undefined;
}

/** True when the device is an instrument, or a rack holding one in a listed chain. */
export function isInstrumentDevice(device: InstrumentCandidate): boolean {
  if (device.type === 'simpler' || device.type === 'drum-rack') return true;
  if (isInstrumentName(device.name)) return true;
  return (device.chains ?? []).some((chain) => chain.devices.some(isInstrumentDevice));
}

/** The first instrument among top-level devices (listed with chains), or undefined. */
export function findInstrument(devices: readonly DeviceSummary[]): DeviceSummary | undefined {
  return devices.find(isInstrumentDevice);
}
