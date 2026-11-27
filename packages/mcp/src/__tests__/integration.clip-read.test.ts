/** The start marker and warp markers of live_get_clip over the MCP wire. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClipReference } from '@othmanadi/loophole-core';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { callTool, connect, resultCode, type Connected } from './harness.js';

interface Marker {
  sampleTime: number;
  beatTime: number;
}

describe('live_get_clip start marker and warp markers over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;
  let vox: ClipReference;
  let bass: ClipReference;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const find = (name: string, location: 'session' | 'arrangement'): ClipReference => {
      const track = live.listTracks().find((t) => t.name === name)!;
      return live.listClips(track.id).find((c) => c.location === location && c.kind !== 'empty')!
        .id as ClipReference;
    };
    vox = find('Vocals', 'arrangement');
    bass = find('Bass', 'session');
  });
  afterEach(async () => {
    await conn.close();
  });

  it('reports the start marker for MIDI and audio clips, 0 by default', async () => {
    const midi = await callTool(conn.client, 'live_get_clip', { clipId: bass });
    expect(midi.structuredContent).toMatchObject({ startMarker: 0, endMarker: 4 });
    const audio = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    expect(audio.structuredContent).toMatchObject({ startMarker: 0, endMarker: 8 });
  });

  it('reports a start marker that is not zero', async () => {
    live.setClipWarpData(vox, { startMarker: 1.5 });
    const res = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    expect(res.structuredContent).toMatchObject({ startMarker: 1.5 });
  });

  it('lists the warp markers of an audio clip as sample and beat time pairs', async () => {
    live.setClipWarpData(vox, {
      warpMarkers: [
        { sampleTime: 0, beatTime: 0 },
        { sampleTime: 2, beatTime: 4 },
        { sampleTime: 4, beatTime: 8 },
      ],
    });
    const res = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    expect(res.isError).not.toBe(true);
    expect(res.structuredContent).toMatchObject({
      warpMarkerCount: 3,
      warpMarkersTruncated: false,
      warpMarkers: [
        { sampleTime: 0, beatTime: 0 },
        { sampleTime: 2, beatTime: 4 },
        { sampleTime: 4, beatTime: 8 },
      ],
    });
  });

  it('lists an empty array for an audio clip without warp markers', async () => {
    const res = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    expect(res.structuredContent).toMatchObject({
      warpMarkerCount: 0,
      warpMarkers: [],
      warpMarkersTruncated: false,
    });
  });

  it('caps the list at 200 markers and says it was cut', async () => {
    live.setClipWarpData(vox, {
      warpMarkers: Array.from({ length: 250 }, (_, i) => ({ sampleTime: i / 2, beatTime: i })),
    });
    const res = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    const data = res.structuredContent as unknown as {
      warpMarkerCount: number;
      warpMarkers: Marker[];
      warpMarkersTruncated: boolean;
    };
    expect(data.warpMarkerCount).toBe(250);
    expect(data.warpMarkers).toHaveLength(200);
    expect(data.warpMarkersTruncated).toBe(true);
  });

  it('leaves the markers out when includeWarpMarkers is false, but keeps the count', async () => {
    live.setClipWarpData(vox, { warpMarkers: [{ sampleTime: 0, beatTime: 0 }] });
    const res = await callTool(conn.client, 'live_get_clip', {
      clipId: vox,
      includeWarpMarkers: false,
    });
    const data = res.structuredContent as Record<string, unknown>;
    expect(data.warpMarkerCount).toBe(1);
    expect('warpMarkers' in data).toBe(false);
  });

  it('has no warp markers key for a MIDI clip', async () => {
    const res = await callTool(conn.client, 'live_get_clip', { clipId: bass });
    expect('warpMarkers' in (res.structuredContent ?? {})).toBe(false);
  });

  it('the port refuses warp markers of a MIDI clip with WRONG_TYPE, and a deleted clip as stale', async () => {
    expect(() => live.getWarpMarkers(bass)).toThrow(/audio clip/);
    await live.deleteClip(vox);
    const res = await callTool(conn.client, 'live_get_clip', { clipId: vox });
    expect(resultCode(res)).toBe('STALE_REFERENCE');
    expect(() => live.getWarpMarkers(vox)).toThrow();
  });

  it('created audio clips take their start marker from the loop settings', async () => {
    const track = live.listTracks().find((t) => t.name === 'Vocals')!;
    const created = await live.createArrangementAudioClip(track.id, {
      filePath: '/audio/loop.wav',
      startTime: 16,
      isWarped: true,
      loopSettings: { looping: true, startMarker: 1, endMarker: 3, loopStart: 1, loopEnd: 3 },
    });
    const res = await callTool(conn.client, 'live_get_clip', { clipId: created.id });
    expect(res.structuredContent).toMatchObject({ startMarker: 1, endMarker: 3 });
  });
});
