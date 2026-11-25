import { describe, expect, it } from 'vitest';

import { sceneInfoFromSdk, sdkNumber } from '../sdk-numbers.js';
import type { SceneId } from '../ids.js';

const id = 'lhref_scn_0123456789abcdef' as SceneId;

describe('sdk numeric conversion', () => {
  it('turns BigInt into a number and leaves numbers alone', () => {
    expect(sdkNumber(7n)).toBe(7);
    expect(sdkNumber(2.5)).toBe(2.5);
  });

  it('maps -1 tempo and -1n signature to null (proven in Live 12.4.25)', () => {
    expect(sceneInfoFromSdk(id, 'A', -1, -1n, -1n)).toEqual({
      id,
      name: 'A',
      tempo: null,
      signatureNumerator: null,
      signatureDenominator: null,
    });
  });

  it('converts a real scene tempo and signature to plain numbers', () => {
    const info = sceneInfoFromSdk(id, 'B', 128, 3n, 4n);
    expect(info).toMatchObject({ tempo: 128, signatureNumerator: 3, signatureDenominator: 4 });
    expect(typeof info.signatureNumerator).toBe('number');
  });
});
