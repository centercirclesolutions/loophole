/**
 * Conversion of numeric values read from the Ableton SDK. The typings say `number`, but
 * Live 12.4.25 returns BigInt for some members (Scene.signatureNumerator and
 * signatureDenominator arrive as -1n when unset), and BigInt is not JSON.
 */

import type { SceneId } from './ids.js';
import type { SceneInfo } from './dtos.js';

/** Convert an SDK numeric (number or BigInt) to a plain number. */
export function sdkNumber(value: number | bigint): number {
  return typeof value === 'bigint' ? Number(value) : value;
}

function unsetToNull(value: number | bigint): number | null {
  const n = sdkNumber(value);
  return n === -1 ? null : n;
}

/** Build a {@link SceneInfo} from raw SDK getter values: -1 means "no value of its own". */
export function sceneInfoFromSdk(
  id: SceneId,
  name: string,
  tempo: number | bigint,
  signatureNumerator: number | bigint,
  signatureDenominator: number | bigint,
): SceneInfo {
  return {
    id,
    name,
    tempo: unsetToNull(tempo),
    signatureNumerator: unsetToNull(signatureNumerator),
    signatureDenominator: unsetToNull(signatureDenominator),
  };
}
