/**
 * Pure loudness math for Gain Stage Doctor.
 *
 * These functions have no I/O and touch neither the bridge nor the SDK. They consume
 * decoded PCM ({@link Float32Array} channels) and a mixer-volume descriptor as plain
 * data, and produce plain numbers. The audio decode itself is INJECTED into the
 * handler as a callback (see `../handlers/gain-stage-doctor.js`), so core never imports
 * `node:fs` or an audio-decode package; this file only does arithmetic on samples a
 * caller already decoded, which keeps it directly unit-testable.
 *
 * Three jobs, one per exported function:
 *  - {@link analyzeLoudness}: measure peak / RMS / crest of a rendered region.
 *  - {@link suggestTrimDb}: how much gain change reaches a target RMS staging level.
 *  - {@link dbToParamValue} / {@link paramValueToDb}: convert between dB and the mixer
 *    volume's INTERNAL value on the measured fader curve.
 *
 * {@link dbToParamValue} and {@link paramValueToDb} use the fader curve measured in Live
 * 12.4.25 (see {@link FADER_KNEE_VALUE}). Everything else (analyze, suggest) is exact dB
 * arithmetic with no unknowns.
 */

import { badInput } from '../errors.js';
import type { LoudnessResult, MixerParam } from '../dtos.js';

/**
 * The dBFS floor reported for silence (or for any level at/below it), used instead of
 * `-Infinity` so the result is a finite, displayable, sortable number. −120 dBFS sits
 * well below the
 * noise floor of any real render, so it reads as "effectively silent" without poisoning
 * the crest-factor subtraction with `Infinity`/`NaN`.
 */
export const SILENCE_FLOOR_DB = -120;

/**
 * Convert a linear amplitude (0..1-ish, `|sample|`) to dBFS, flooring at
 * {@link SILENCE_FLOOR_DB}. `20·log10(amp)` is the standard amplitude-to-dB map; a
 * zero or sub-floor amplitude returns the guarded floor rather than `-Infinity`.
 */
function ampToDb(amp: number): number {
  if (!(amp > 0)) {
    return SILENCE_FLOOR_DB;
  }
  const db = 20 * Math.log10(amp);
  return db < SILENCE_FLOOR_DB ? SILENCE_FLOOR_DB : db;
}

/**
 * Measure the loudness of a rendered audio region.
 *
 * Treats the channels as one interleaved signal: `peak` is `max|sample|` across every
 * sample of every channel, and `rms` is the root-mean-square across the same pooled
 * sample set (sum of squares over the total sample count, then `sqrt`). Both linear
 * amplitudes are converted to dBFS with {@link ampToDb}, and `crest = peakDb - rmsDb`.
 *
 * Guards:
 *  - **silence / empty:** no samples, or all-zero samples, yield
 *    `peakDb = rmsDb = SILENCE_FLOOR_DB` and `crest = 0` (not `NaN`/`-Infinity`).
 *  - **DC offset:** a constant non-zero signal has `peak == rms` in amplitude, so
 *    `crest` is `0` dB, which is the correct crest factor for DC.
 *
 * Pure: it reads the arrays and returns a fresh {@link LoudnessResult}; it never
 * mutates the input. Full-scale references for tests: a 0 dBFS sine peaks at ≈ 0 dBFS
 * and is ≈ −3.01 dBFS RMS; a full-scale square / DC is ≈ 0 dBFS on both.
 *
 * @param channels Decoded PCM, one {@link Float32Array} per channel. An empty array,
 *   or channels that are all empty, is treated as silence.
 */
export function analyzeLoudness(channels: readonly Float32Array[]): LoudnessResult {
  let peakAmp = 0;
  let sumSquares = 0;
  let sampleCount = 0;

  for (const channel of channels) {
    for (let i = 0; i < channel.length; i += 1) {
      // noUncheckedIndexedAccess: a typed-array index is `number | undefined` to TS,
      // so coerce the in-bounds read to a number (NaN-guarded below by Math).
      const sample = channel[i] ?? 0;
      if (!Number.isFinite(sample)) {
        throw badInput('Decoded audio contains a non-finite PCM sample.');
      }
      const abs = sample < 0 ? -sample : sample;
      if (abs > peakAmp) {
        peakAmp = abs;
      }
      sumSquares += sample * sample;
      sampleCount += 1;
    }
  }

  if (sampleCount === 0) {
    // No samples at all: report the guarded silence floor with a 0 dB crest.
    return { peakDb: SILENCE_FLOOR_DB, rmsDb: SILENCE_FLOOR_DB, crest: 0, isSilent: true };
  }

  const rmsAmp = Math.sqrt(sumSquares / sampleCount);
  const peakDb = ampToDb(peakAmp);
  const rmsDb = ampToDb(rmsAmp);
  const crest = peakDb - rmsDb;
  if (![peakDb, rmsDb, crest].every(Number.isFinite)) {
    throw badInput('Loudness analysis produced a non-finite result.');
  }
  return { peakDb, rmsDb, crest, isSilent: peakAmp === 0 };
}

/**
 * The gain change, in dB, that moves a measured RMS level to a target RMS staging
 * level: `trimDb = targetDb - rmsDb`. A track quieter than
 * the target yields a positive trim (turn up); a louder track yields a negative trim
 * (turn down). For example, `suggestTrimDb(-9, -18) === -9` (a track
 * at −9 dBFS RMS needs −9 dB to reach a −18 dBFS target).
 *
 * Pure arithmetic, no clamping: the dB delta is exact. The clamp to the mixer's
 * internal range happens later, in {@link dbToParamValue}.
 */
export function suggestTrimDb(rmsDb: number, targetDb: number): number {
  if (!Number.isFinite(rmsDb) || !Number.isFinite(targetDb)) {
    throw badInput('Loudness target and measured RMS must be finite.');
  }
  const trimDb = targetDb - rmsDb;
  if (!Number.isFinite(trimDb)) {
    throw badInput('Gain trim calculation produced a non-finite result.');
  }
  return trimDb;
}

/**
 * Measured track-volume fader curve (internal value 0..1 to dB).
 *
 * Source: Live 12.4.25, measured 2026-11-26 on a scratch audio track with a -6 dBFS 1 kHz
 * sine and a calibrated meter (dBFS = (raw - 0.92105) / 0.013147), 22 points from 0.05 to
 * 1.0. Fit: for v >= 0.4, `dB = 40 v - 34` (exact to 0.02 dB); for v < 0.4, the quadratic
 * below (max residual 0.005 dB); v = 0 is -Infinity. The 0.1 and 0.05 points read the meter
 * below its verified range (-50..-3 dBFS), so the curve under about -48 dB rests on the
 * meter's extrapolation. Rack chain volume follows the same curve: measured 2026-11-28 with
 * the same sine through one Drum Rack pad, 7 points from 0.2 to 1.0, every one within
 * 0.02 dB of this fit (below 0.2, about -34 dB, it is assumed). Return and main volume and
 * sends were not measured.
 */
export const FADER_KNEE_VALUE = 0.4;
const LINEAR_SLOPE_DB = 40;
const LINEAR_OFFSET_DB = -34;
const QUAD_A = -200.119;
const QUAD_B = 202.146;
const QUAD_C = -66.859;
/** dB at the top of the fader (internal 1.0). */
export const FADER_MAX_DB = LINEAR_SLOPE_DB * 1 + LINEAR_OFFSET_DB;

/**
 * Convert a track-volume internal value (0..1) to dB on the measured Live fader curve.
 * `0` (or below) is `-Infinity`; values above 1 are treated as 1 (+6 dB). Round trips with
 * {@link dbToParamValue}.
 */
export function paramValueToDb(value: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw badInput('Mixer volume value must be a number.');
  }
  if (value <= 0) {
    return Number.NEGATIVE_INFINITY;
  }
  const v = value > 1 ? 1 : value;
  if (v >= FADER_KNEE_VALUE) {
    return LINEAR_SLOPE_DB * v + LINEAR_OFFSET_DB;
  }
  return QUAD_A * v * v + QUAD_B * v + QUAD_C;
}

/**
 * Map a dB level to the track mixer volume's INTERNAL value on the measured Live fader
 * curve (see {@link FADER_KNEE_VALUE} for the source and its limits), clamped to the
 * parameter's `[min, max]`.
 *
 * - `0 dB` maps to 0.85, which is Live's volume default (the anchor Gain Stage Doctor relies
 *   on, since it passes a dB trim measured from unity).
 * - dB above +6 clamps to 1.0 (the fader top); dB at or below about -66.9 clamps to 0 (the
 *   quadratic's value at 0; Live's own floor is -Infinity at exactly 0).
 * - Monotonic non-decreasing. The fitted curve has a 0.02 dB step at the knee (v = 0.4); dB
 *   in that gap maps to 0.4.
 *
 * The curve is the measured TRACK volume curve and is applied to whatever `p` is passed;
 * `p` only supplies the clamp bounds. Callers should apply it only to a parameter with the
 * 0..1 range (see {@link isMeasuredVolumeRange}).
 *
 * @param db dB to convert; must be finite (use the parameter minimum for silence).
 * @param p The mixer volume's internal `min` / `max` / `defaultValue` ({@link MixerParam}).
 */
export function dbToParamValue(db: number, p: MixerParam): number {
  if (![db, p.min, p.max, p.defaultValue].every(Number.isFinite) || p.min > p.max) {
    throw badInput('Mixer volume bounds and gain trim must be finite and ordered.');
  }
  let raw: number;
  if (db >= LINEAR_SLOPE_DB * FADER_KNEE_VALUE + LINEAR_OFFSET_DB) {
    raw = (db - LINEAR_OFFSET_DB) / LINEAR_SLOPE_DB;
  } else {
    // Smaller root of QUAD_A v^2 + QUAD_B v + (QUAD_C - db) = 0: the rising branch left of
    // the vertex at v = 0.505.
    const disc = QUAD_B * QUAD_B - 4 * QUAD_A * (QUAD_C - db);
    raw = disc <= 0 ? 0 : (Math.sqrt(disc) - QUAD_B) / (2 * QUAD_A);
    if (raw < 0) raw = 0;
    if (raw > FADER_KNEE_VALUE) raw = FADER_KNEE_VALUE;
  }
  if (!Number.isFinite(raw)) {
    throw badInput('Mixer value calculation produced a non-finite result.');
  }
  return clampToRange(raw, p.min, p.max);
}

/**
 * True when a volume parameter has the 0..1 internal range the fader curve was measured on.
 * The dB fields in the mixer tools are only produced for such parameters.
 */
export function isMeasuredVolumeRange(p: { readonly min: number; readonly max: number }): boolean {
  return p.min === 0 && p.max === 1;
}

/** Clamp `value` into the inclusive `[min, max]` internal range. */
function clampToRange(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}
