import { describe, expect, it } from 'vitest';

import { isBridgeErrorOfCode } from '../errors.js';
import { FakeLiveBridge } from '../fake-live-bridge.js';
import { measureRenderedTrack, type DecodedAudio } from '../handlers/track-loudness.js';
import type { TrackId } from '../ids.js';

const SAMPLE_RATE = 48_000;

/** A whole number of cycles, so RMS is exactly amplitude / sqrt(2). */
function sine(amplitude: number, seconds = 1, hz = 1000): Float32Array {
  const length = Math.round(seconds * SAMPLE_RATE);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE);
  }
  return out;
}

function audio(...channels: Float32Array[]): DecodedAudio {
  return { channels, sampleRate: SAMPLE_RATE };
}

function trackNamed(bridge: FakeLiveBridge, name: string): TrackId {
  const track = bridge.listTracks().find((candidate) => candidate.name === name);
  if (track === undefined) throw new Error(`Missing fixture track ${name}`);
  return track.id;
}

describe('measureRenderedTrack', () => {
  const render = { path: '/tmp/x.wav', track: 'Vocals' };

  it('measures a full-scale sine: peak 0 dBFS, RMS -3.01 dBFS, crest 3.01 dB', async () => {
    const removed: string[] = [];
    const info = await measureRenderedTrack(
      render,
      () => Promise.resolve(audio(sine(1))),
      (path) => {
        removed.push(path);
        return Promise.resolve();
      },
    );
    expect(info.peakDb).toBeCloseTo(0, 2);
    expect(info.rmsDb).toBeCloseTo(-3.0103, 2);
    expect(info.crestDb).toBeCloseTo(3.0103, 2);
    expect(info.silent).toBe(false);
    expect(info.channelCount).toBe(1);
    expect(info.samplesPerChannel).toBe(SAMPLE_RATE);
    expect(info.durationSeconds).toBeCloseTo(1, 6);
    expect(info.sampleRate).toBe(SAMPLE_RATE);
    expect(info.tempFileDeleted).toBe(true);
    expect(removed).toEqual(['/tmp/x.wav']);
  });

  it('measures a -6 dBFS-peak stereo sine across both channels', async () => {
    const info = await measureRenderedTrack(
      render,
      () => Promise.resolve(audio(sine(0.5, 0.5), sine(0.5, 0.5))),
      () => Promise.resolve(),
    );
    expect(info.peakDb).toBeCloseTo(-6.0206, 2);
    expect(info.rmsDb).toBeCloseTo(-9.0309, 2);
    expect(info.channelCount).toBe(2);
    expect(info.samplesPerChannel).toBe(SAMPLE_RATE / 2);
    expect(info.durationSeconds).toBeCloseTo(0.5, 6);
  });

  it('reports silence with the floor level, zero crest and the silent flag', async () => {
    const info = await measureRenderedTrack(
      render,
      () => Promise.resolve(audio(new Float32Array(4800))),
      () => Promise.resolve(),
    );
    expect(info).toMatchObject({ peakDb: -120, rmsDb: -120, crestDb: 0, silent: true });
  });

  it('deletes the file when decoding fails, and rethrows the decode error', async () => {
    const removed: string[] = [];
    await expect(
      measureRenderedTrack(
        render,
        () => Promise.reject(new Error('bad wav')),
        (path) => {
          removed.push(path);
          return Promise.resolve();
        },
      ),
    ).rejects.toThrow('bad wav');
    expect(removed).toEqual(['/tmp/x.wav']);
  });

  it('reports tempFileDeleted false when the host refuses the delete, but still measures', async () => {
    const info = await measureRenderedTrack(
      render,
      () => Promise.resolve(audio(sine(0.25))),
      () => Promise.reject(new Error('ERR_ACCESS_DENIED')),
    );
    expect(info.tempFileDeleted).toBe(false);
    expect(info.peakDb).toBeCloseTo(-12.04, 1);
  });
});

describe('FakeLiveBridge.analyzeTrackLoudness', () => {
  it('measures the default render (sine at amplitude 0.5) and deletes the temp file', async () => {
    const bridge = FakeLiveBridge.seeded();
    const info = await bridge.analyzeTrackLoudness(trackNamed(bridge, 'Vocals'), 0, 8);
    expect(info.track).toBe('Vocals');
    expect(info.peakDb).toBeCloseTo(-6.02, 1);
    expect(info.rmsDb).toBeCloseTo(-9.03, 1);
    expect(info.crestDb).toBeCloseTo(3.01, 1);
    // 8 beats at 124 bpm
    expect(info.durationSeconds).toBeCloseTo((8 * 60) / 124, 2);
    expect(info.tempFileDeleted).toBe(true);
    expect(bridge.deletedRenderPaths).toEqual(['/tmp/loophole/render/Vocals_0-8.wav']);
    expect(bridge.transactionCount).toBe(0);
  });

  it('measures an installed buffer, including silence', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackNamed(bridge, 'Vocals');
    bridge.setRenderAudio(vocals, audio(sine(1)));
    expect((await bridge.analyzeTrackLoudness(vocals, 0, 4)).rmsDb).toBeCloseTo(-3.01, 1);
    bridge.setRenderAudio(vocals, audio(new Float32Array(1000)));
    expect(await bridge.analyzeTrackLoudness(vocals, 0, 4)).toMatchObject({
      silent: true,
      peakDb: -120,
    });
  });

  it('refuses a MIDI track with WRONG_TYPE before rendering or deleting anything', async () => {
    const bridge = FakeLiveBridge.seeded();
    await expect(bridge.analyzeTrackLoudness(trackNamed(bridge, 'Bass'), 0, 8)).rejects.toSatisfy(
      (error: unknown) => isBridgeErrorOfCode(error, 'WRONG_TYPE'),
    );
    expect(bridge.deletedRenderPaths).toEqual([]);
  });

  it('refuses a return track', async () => {
    const bridge = FakeLiveBridge.seeded();
    const returnTrack = bridge.getSongOverview().returnTracks[0]!.id;
    await expect(bridge.analyzeTrackLoudness(returnTrack, 0, 8)).rejects.toSatisfy(
      (error: unknown) => isBridgeErrorOfCode(error, 'WRONG_TYPE'),
    );
  });

  it('applies the render bounds rules', async () => {
    const bridge = FakeLiveBridge.seeded();
    const vocals = trackNamed(bridge, 'Vocals');
    const invalid: readonly (readonly [number, number])[] = [
      [-1, 8],
      [Number.NaN, 8],
      [4, 4],
      [8, 4],
      [0, Number.POSITIVE_INFINITY],
    ];
    for (const [start, end] of invalid) {
      await expect(bridge.analyzeTrackLoudness(vocals, start, end)).rejects.toSatisfy(
        (error: unknown) => isBridgeErrorOfCode(error, 'BAD_INPUT'),
      );
    }
    expect(bridge.deletedRenderPaths).toEqual([]);
  });
});
