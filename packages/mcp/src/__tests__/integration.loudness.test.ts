/** live_analyze_track_loudness over the MCP wire, against the fake's known render buffer. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TrackReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

interface Suggestion {
  targetRmsDb: number;
  suggestedFaderDb: number | null;
  suggestedVolumeValue: number | null;
  currentFaderDb: number | null;
  clamped: boolean;
  basis: string;
}

interface Loudness {
  track: string;
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  silent: boolean;
  sampleCount: number;
  sampleRate: number;
  durationSeconds: number;
  channelCount: number;
  tempFileDeleted: boolean;
  note: string;
  suggestion?: Suggestion;
}

describe('live_analyze_track_loudness over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let vocals: TrackReference;
  let bass: TrackReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const tracks = live.getSongOverview().tracks;
    vocals = tracks.find((t) => t.name === 'Vocals')!.id;
    bass = tracks.find((t) => t.name === 'Bass')!.id;
  });
  afterEach(async () => {
    await conn.close();
  });

  it('measures the fake render and reports the pre-FX note, with no undo step', async () => {
    const res = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: 0,
      endBeat: 8,
    });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as unknown as Loudness;
    expect(data.track).toBe('Vocals');
    expect(data.peakDb).toBeCloseTo(-6.02, 2);
    expect(data.rmsDb).toBeCloseTo(-9.03, 2);
    expect(data.crestDb).toBeCloseTo(3.01, 2);
    expect(data.silent).toBe(false);
    expect(data.channelCount).toBe(1);
    expect(data.sampleRate).toBe(48000);
    expect(data.sampleCount).toBe(Math.round(((8 * 60) / 124) * 48000));
    expect(data.tempFileDeleted).toBe(true);
    expect(data.note).toContain('pre-FX');
    expect(data.note).toContain('before its devices and its fader');
    expect(data.suggestion).toBeUndefined();
    expect(live.deletedRenderPaths).toHaveLength(1);
    expect(live.transactionCount).toBe(0);
    assertNoForbiddenShapes(res);
  });

  it('suggests a fader level for targetRmsDb: target minus measured RMS on the fader curve', async () => {
    const res = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: 0,
      endBeat: 8,
      targetRmsDb: -18,
    });
    const s = (res.structuredContent as unknown as Loudness).suggestion!;
    // -18 - (-9.03) = -8.97 dB. The fader maps dB above -18 to v = (dB + 34) / 40.
    expect(s.suggestedFaderDb).toBeCloseTo(-8.97, 1);
    expect(s.suggestedVolumeValue).toBeCloseTo((-8.97 + 34) / 40, 2);
    expect(s.clamped).toBe(false);
    expect(s.currentFaderDb).not.toBeNull();
    expect(s.basis).toContain('Pre-FX');
    expect(live.transactionCount).toBe(0);
  });

  it('clamps a suggestion that needs more than the fader top and says so', async () => {
    const res = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: 0,
      endBeat: 8,
      targetRmsDb: -1,
    });
    const s = (res.structuredContent as unknown as Loudness).suggestion!;
    // wanted +8.03 dB, the fader tops out at +6.
    expect(s.suggestedFaderDb).toBeCloseTo(6, 1);
    expect(s.clamped).toBe(true);
  });

  it('reports silence and gives no fader suggestion for it', async () => {
    live.setRenderAudio(vocals, { channels: [new Float32Array(2000)], sampleRate: 48000 });
    const res = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: 0,
      endBeat: 4,
      targetRmsDb: -18,
    });
    const data = res.structuredContent as unknown as Loudness;
    expect(data.silent).toBe(true);
    expect(data.peakDb).toBe(-120);
    expect(data.suggestion?.suggestedFaderDb).toBeNull();
    expect(data.suggestion?.basis).toContain('silent');
  });

  it('refuses a MIDI track with WRONG_TYPE', async () => {
    const res = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: bass,
      startBeat: 0,
      endBeat: 8,
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('WRONG_TYPE');
    expect(live.deletedRenderPaths).toEqual([]);
  });

  it('applies the render bounds rules', async () => {
    const reversed = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: 8,
      endBeat: 4,
    });
    expect(reversed.isError).toBe(true);
    const negative = await callTool(conn.client, 'live_analyze_track_loudness', {
      trackId: vocals,
      startBeat: -1,
      endBeat: 4,
    });
    expect(negative.isError).toBe(true);
  });
});
