/**
 * The one definition of what a mixer patch may contain. `setMixer` in the fake and in
 * the adapter, and the `set_mixer` batch op, all call {@link validateMixerPatch} before
 * any write, so a bad send index or an out-of-range value never half-applies a patch (the
 * real SDK's rollback after a failed transaction is undocumented, so up-front validation
 * is the protection).
 */

import type { DeviceParamInfo, MixerPatch } from '../dtos.js';
import { badInput } from '../errors.js';

/** The numeric ranges a patch is checked against. */
export interface MixerRanges {
  readonly volume: { readonly min: number; readonly max: number };
  readonly panning: { readonly min: number; readonly max: number };
  /** One range per send, in send order. */
  readonly sends: readonly { readonly min: number; readonly max: number }[];
}

/** Ranges of a mixer read, for validating before a write. */
export function mixerRangesOf(mixer: {
  readonly volume: DeviceParamInfo;
  readonly panning: DeviceParamInfo;
  readonly sends: readonly DeviceParamInfo[];
}): MixerRanges {
  return {
    volume: { min: mixer.volume.min, max: mixer.volume.max },
    panning: { min: mixer.panning.min, max: mixer.panning.max },
    sends: mixer.sends.map((send) => ({ min: send.min, max: send.max })),
  };
}

function checkValue(label: string, value: number, range: { min: number; max: number }): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw badInput(`${label} must be a finite number.`);
  }
  if (value < range.min || value > range.max) {
    throw badInput(
      `${label} ${String(value)} is outside its range ${String(range.min)}..${String(range.max)}.`,
      'Read the range with live_get_mixer (or live_get_chain_mixer) and pass a value inside it.',
    );
  }
}

/**
 * Throw `BAD_INPUT` unless the patch has at least one key, every value is finite and
 * inside its parameter's `min..max`, every send index is an integer below the send
 * count, and no send index appears twice. Pure; writes nothing.
 */
export function validateMixerPatch(ranges: MixerRanges, patch: MixerPatch): void {
  const hasSends = patch.sends !== undefined && patch.sends.length > 0;
  if (patch.volume === undefined && patch.panning === undefined && !hasSends) {
    throw badInput('Provide at least one of volume, panning or sends.');
  }
  if (patch.volume !== undefined) checkValue('Volume', patch.volume, ranges.volume);
  if (patch.panning !== undefined) checkValue('Panning', patch.panning, ranges.panning);
  const seen = new Set<number>();
  for (const send of patch.sends ?? []) {
    if (!Number.isInteger(send.index) || send.index < 0 || send.index >= ranges.sends.length) {
      throw badInput(
        `Send index ${String(send.index)} does not exist: this track has ${String(ranges.sends.length)} send(s).`,
        'Send indices start at 0; read the send list with live_get_mixer (or live_get_chain_mixer).',
      );
    }
    if (seen.has(send.index)) {
      throw badInput(`Send index ${String(send.index)} appears twice in one patch.`);
    }
    seen.add(send.index);
    checkValue(`Send ${String(send.index)}`, send.value, ranges.sends[send.index]!);
  }
}
