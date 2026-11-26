/**
 * Unit tests for the pure loudness math used by Gain Stage Doctor. No bridge, no I/O,
 * no audio file: synthetic Float32Arrays with hand-checked dB answers.
 *
 * References used below:
 *  - a full-scale sine (amplitude 1.0) peaks at 0 dBFS and is 20·log10(1/√2)
 *    = −3.0103 dBFS RMS, a 3.0103 dB crest;
 *  - silence and DC are the two guarded edge cases: silence floors to a finite
 *    value with a 0 dB crest, DC has peak == rms so a 0 dB crest;
 *  - suggestTrimDb(−9, −18) === −9 is the representative trim calculation;
 *  - dbToParamValue must be monotonic and map 0 dB to the parameter's defaultValue.
 */

import { describe, expect, it } from 'vitest';

import { BridgeError } from '../errors.js';
import type { MixerParam } from '../dtos.js';
import {
  analyzeLoudness,
  dbToParamValue,
  isMeasuredVolumeRange,
  paramValueToDb,
  SILENCE_FLOOR_DB,
  suggestTrimDb,
} from '../transforms/loudness.js';

/** A full-scale (amplitude 1.0) sine over `samples` points, one cycle per `period`. */
function fullScaleSine(samples = 4096, period = 256): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    out[i] = Math.sin((2 * Math.PI * i) / period);
  }
  return out;
}

/** A constant-amplitude (DC) signal of `value` over `samples` points. */
function dc(value: number, samples = 1024): Float32Array {
  return new Float32Array(samples).fill(value);
}

describe('analyzeLoudness: full-scale sine', () => {
  const result = analyzeLoudness([fullScaleSine()]);

  it('peaks at ~0 dBFS', () => {
    expect(result.peakDb).toBeCloseTo(0, 2);
  });

  it('is ~ -3.01 dBFS RMS (sine RMS = 1/sqrt(2))', () => {
    expect(result.rmsDb).toBeCloseTo(-3.0103, 2);
  });

  it('has a ~3.01 dB crest factor (peakDb - rmsDb)', () => {
    expect(result.crest).toBeCloseTo(3.0103, 2);
    expect(result.crest).toBeCloseTo(result.peakDb - result.rmsDb, 10);
  });

  it('pools all channels: a stereo sine reports the same single-channel levels', () => {
    const mono = analyzeLoudness([fullScaleSine()]);
    const stereo = analyzeLoudness([fullScaleSine(), fullScaleSine()]);
    expect(stereo.peakDb).toBeCloseTo(mono.peakDb, 6);
    expect(stereo.rmsDb).toBeCloseTo(mono.rmsDb, 6);
  });
});

describe('analyzeLoudness: silence is guarded (no -Infinity / NaN)', () => {
  it('all-zero samples floor to SILENCE_FLOOR_DB with a 0 dB crest', () => {
    const result = analyzeLoudness([new Float32Array(1024)]);
    expect(result.peakDb).toBe(SILENCE_FLOOR_DB);
    expect(result.rmsDb).toBe(SILENCE_FLOOR_DB);
    expect(result.crest).toBe(0);
    expect(result.isSilent).toBe(true);
    expect(Number.isFinite(result.peakDb)).toBe(true);
    expect(Number.isFinite(result.rmsDb)).toBe(true);
  });

  it('no channels at all is treated as silence', () => {
    const result = analyzeLoudness([]);
    expect(result.peakDb).toBe(SILENCE_FLOOR_DB);
    expect(result.rmsDb).toBe(SILENCE_FLOOR_DB);
    expect(result.crest).toBe(0);
    expect(result.isSilent).toBe(true);
  });

  it('empty channels are treated as silence', () => {
    const result = analyzeLoudness([new Float32Array(0), new Float32Array(0)]);
    expect(result.rmsDb).toBe(SILENCE_FLOOR_DB);
    expect(result.isSilent).toBe(true);
  });
});

describe('analyzeLoudness: DC offset has peak == rms (0 dB crest)', () => {
  it('full-scale DC (1.0) is ~0 dBFS on both peak and rms', () => {
    const result = analyzeLoudness([dc(1)]);
    expect(result.peakDb).toBeCloseTo(0, 6);
    expect(result.rmsDb).toBeCloseTo(0, 6);
    expect(result.crest).toBeCloseTo(0, 6);
  });

  it('half-scale DC (0.5) is ~ -6.02 dBFS on both peak and rms', () => {
    const result = analyzeLoudness([dc(0.5)]);
    expect(result.peakDb).toBeCloseTo(-6.0206, 3);
    expect(result.rmsDb).toBeCloseTo(-6.0206, 3);
    expect(result.crest).toBeCloseTo(0, 6);
  });

  it('a negative DC level measures by magnitude (|sample|)', () => {
    const result = analyzeLoudness([dc(-0.5)]);
    expect(result.peakDb).toBeCloseTo(-6.0206, 3);
    expect(result.rmsDb).toBeCloseTo(-6.0206, 3);
  });
});

describe('loudness numeric safety', () => {
  it('rejects NaN and Infinity samples instead of treating them as silence', () => {
    const nan = new Float32Array([0, 1]);
    nan[1] = Number.NaN;
    const infinity = new Float32Array([0, 1]);
    infinity[1] = Number.POSITIVE_INFINITY;
    for (const channel of [nan, infinity]) {
      expect(() => analyzeLoudness([channel])).toThrowError(BridgeError);
    }
  });

  it('rejects non-finite trim and mixer inputs', () => {
    expect(() => suggestTrimDb(Number.NaN, -18)).toThrowError(BridgeError);
    expect(() =>
      dbToParamValue(Number.POSITIVE_INFINITY, { min: 0, max: 1, defaultValue: 0.85 }),
    ).toThrowError(BridgeError);
  });
});

describe('suggestTrimDb: targetDb - rmsDb', () => {
  it('calculates suggestTrimDb(-9, -18) === -9', () => {
    expect(suggestTrimDb(-9, -18)).toBe(-9);
  });

  it('a track quieter than target needs a positive trim (turn up)', () => {
    expect(suggestTrimDb(-24, -18)).toBe(6);
  });

  it('a track already at target needs no trim', () => {
    expect(suggestTrimDb(-18, -18)).toBe(0);
  });
});

describe('dbToParamValue: monotonic, anchored at unity, clamped', () => {
  // A Live-mixer-like volume param: 0..1 internal, unity (0 dB) at 0.85.
  const vol: MixerParam = { min: 0, max: 1, defaultValue: 0.85 };

  it('maps 0 dB exactly to the defaultValue (unity)', () => {
    expect(dbToParamValue(0, vol)).toBe(0.85);
  });

  it('is monotonic non-decreasing across a dB sweep', () => {
    const dbs = [-60, -36, -18, -9, -6, -3, 0, 3, 6, 12, 24];
    const values = dbs.map((db) => dbToParamValue(db, vol));
    for (let i = 1; i < values.length; i += 1) {
      // Each step up in dB never lowers the internal value.
      expect(values[i]! >= values[i - 1]!).toBe(true);
    }
  });

  it('a negative trim lowers the fader below unity, a positive trim raises it', () => {
    expect(dbToParamValue(-9, vol)).toBeLessThan(0.85);
    expect(dbToParamValue(6, vol)).toBeGreaterThan(0.85);
  });

  it('clamps to [min, max] for extreme trims (never off the rails)', () => {
    expect(dbToParamValue(-1000, vol)).toBe(0);
    expect(dbToParamValue(1000, vol)).toBe(1);
  });

  it('holds unity when there is no usable lower span (defaultValue == min)', () => {
    const degenerate: MixerParam = { min: 0.5, max: 1, defaultValue: 0.5 };
    // The measured curve applies; the clamp keeps the result inside [min, max].
    expect(dbToParamValue(-12, degenerate)).toBeCloseTo(0.55, 10);
    expect(dbToParamValue(-60, degenerate)).toBe(0.5);
    expect(dbToParamValue(12, degenerate)).toBe(1);
  });
});

/** Measured in Live 12.4.25 on 2026-11-26: [internal volume, fader dB]. */
const MEASURED: readonly (readonly [number, number])[] = [
  [1.0, 6.0],
  [0.95, 4.0],
  [0.9, 2.0],
  [0.875, 1.0],
  [0.85, -0.01],
  [0.825, -1.0],
  [0.8, -2.01],
  [0.75, -4.01],
  [0.7, -6.01],
  [0.65, -8.01],
  [0.6, -10.01],
  [0.55, -12.02],
  [0.5, -14.02],
  [0.45, -16.02],
  [0.4, -18.02],
  [0.35, -20.62],
  [0.3, -24.23],
  [0.25, -28.83],
  [0.2, -34.43],
  [0.15, -41.04],
  [0.1, -48.65],
  [0.05, -57.25],
];

describe('measured fader curve (Live 12.4.25)', () => {
  const vol: MixerParam = { min: 0, max: 1, defaultValue: 0.85 };

  it('has all 22 measured points', () => {
    expect(MEASURED).toHaveLength(22);
  });

  it.each(MEASURED)('paramValueToDb(%f) is within 0.05 dB of the measured %f dB', (v, db) => {
    expect(Math.abs(paramValueToDb(v) - db)).toBeLessThan(0.05);
  });

  it.each(MEASURED)('dbToParamValue inverts the measured point at %f', (v, db) => {
    // 0.05 dB is at most 0.00125 in internal units on the linear part and about 0.0006
    // on the steepest quadratic part used here.
    expect(Math.abs(dbToParamValue(db, vol) - v)).toBeLessThan(0.002);
  });

  it('maps 0 dB to 0.85 and +6 dB to 1.0', () => {
    expect(dbToParamValue(0, vol)).toBeCloseTo(0.85, 12);
    expect(dbToParamValue(6, vol)).toBeCloseTo(1, 12);
    expect(paramValueToDb(0.85)).toBeCloseTo(0, 12);
  });

  it('round-trips internal value -> dB -> internal value', () => {
    for (let v = 0.01; v <= 1.0001; v += 0.01) {
      const x = Math.min(v, 1);
      expect(dbToParamValue(paramValueToDb(x), vol)).toBeCloseTo(x, 9);
    }
  });

  it('is monotonic in both directions, including across the knee', () => {
    let prevDb = -Infinity;
    for (let v = 0.001; v <= 1; v += 0.001) {
      const db = paramValueToDb(v);
      expect(db).toBeGreaterThan(prevDb);
      prevDb = db;
    }
    let prevV = -1;
    for (let db = -70; db <= 8; db += 0.01) {
      const v = dbToParamValue(db, vol);
      expect(v).toBeGreaterThanOrEqual(prevV);
      prevV = v;
    }
  });

  it('clamps: above +6 dB to 1.0, very low dB to 0, and to a narrower param range', () => {
    expect(dbToParamValue(6.5, vol)).toBe(1);
    expect(dbToParamValue(40, vol)).toBe(1);
    expect(dbToParamValue(-66.9, vol)).toBe(0);
    expect(dbToParamValue(-120, vol)).toBe(0);
    expect(dbToParamValue(-70, { min: 0.1, max: 0.9, defaultValue: 0.5 })).toBe(0.1);
    expect(dbToParamValue(5, { min: 0.1, max: 0.9, defaultValue: 0.5 })).toBe(0.9);
  });

  it('value 0 is -Infinity dB, values above 1 read as +6 dB', () => {
    expect(paramValueToDb(0)).toBe(Number.NEGATIVE_INFINITY);
    expect(paramValueToDb(-1)).toBe(Number.NEGATIVE_INFINITY);
    expect(paramValueToDb(1.5)).toBeCloseTo(6, 12);
  });

  it('rejects NaN and non-finite dB input', () => {
    expect(() => paramValueToDb(Number.NaN)).toThrowError(BridgeError);
    expect(() => dbToParamValue(Number.NEGATIVE_INFINITY, vol)).toThrowError(BridgeError);
    expect(() => dbToParamValue(Number.NaN, vol)).toThrowError(BridgeError);
  });

  it('isMeasuredVolumeRange is true only for 0..1', () => {
    expect(isMeasuredVolumeRange({ min: 0, max: 1 })).toBe(true);
    expect(isMeasuredVolumeRange({ min: 0, max: 2 })).toBe(false);
    expect(isMeasuredVolumeRange({ min: -1, max: 1 })).toBe(false);
  });
});
