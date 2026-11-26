/** shapeMixer adds volumeDb only for a volume parameter with the measured 0..1 range. */

import { describe, expect, it } from 'vitest';
import type { DeviceParamInfo, ParamId, TrackId, TrackMixerInfo } from '@othmanadi/loophole-core';

import { shapeMixer } from '../tools/mixer/shape.js';

function param(min: number, max: number, value: number): DeviceParamInfo {
  return {
    id: 'p' as unknown as ParamId,
    name: 'x',
    value,
    min,
    max,
    defaultValue: min,
    isQuantized: false,
  };
}

function mixer(volume: DeviceParamInfo): TrackMixerInfo {
  return {
    trackId: 't' as unknown as TrackId,
    name: 'T',
    role: 'track',
    volume,
    panning: param(-1, 1, 0),
    sends: [],
  };
}

describe('shapeMixer volumeDb', () => {
  it('is present for a 0..1 volume', () => {
    expect(shapeMixer(mixer(param(0, 1, 0.85))).volume).toMatchObject({ volumeDb: 0 });
  });
  it('is omitted when the volume range is not 0..1', () => {
    expect(shapeMixer(mixer(param(0, 2, 0.85))).volume).not.toHaveProperty('volumeDb');
    expect(shapeMixer(mixer(param(-1, 1, 0.85))).volume).not.toHaveProperty('volumeDb');
  });
});
