/** Regression-run fixes over the MCP wire: instruments cannot be duplicated, one per MIDI track. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeLiveBridge, type TrackId } from '@othmanadi/loophole-core';

import { callTool, connect, resultCode, type Connected } from './harness.js';

const WAV = 'C:\\Samples\\kick.wav';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function bass(live: FakeLiveBridge): TrackId {
  return live.listTracks().find((track) => track.name === 'Bass')!.id;
}

function text(result: { content?: unknown }): string {
  return JSON.stringify(result.content);
}

describe('instrument guards over the wire', () => {
  it('live_duplicate_device refuses an instrument and says to duplicate the track', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const op = await callTool(conn.client, 'live_insert_device', {
      trackId: bass(live),
      deviceName: 'Operator',
      index: 0,
    });
    const deviceId = (op.structuredContent?.device as { id: string }).id;
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_duplicate_device', { deviceId });
    expect(resultCode(res)).toBe('BAD_INPUT');
    expect(text(res)).toContain('live_duplicate_track');
    expect(live.transactionCount).toBe(steps);
    expect(live.listDevices(bass(live))).toHaveLength(1);
  });

  it('live_insert_device refuses a second instrument and live_build_drum_kit a second kit', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const trackId = bass(live);
    const kit = { trackId, pads: [{ note: 36, filePath: WAV }] };
    expect((await callTool(conn.client, 'live_build_drum_kit', kit)).isError).toBeFalsy();
    const steps = live.transactionCount;
    const spy = vi.spyOn(live, 'importIntoProject');
    const again = await callTool(conn.client, 'live_build_drum_kit', kit);
    expect(resultCode(again)).toBe('BAD_INPUT');
    expect(text(again)).toContain('already has an instrument');
    const second = await callTool(conn.client, 'live_insert_device', {
      trackId,
      deviceName: 'Simpler',
      index: 0,
    });
    expect(resultCode(second)).toBe('BAD_INPUT');
    const sample = await callTool(conn.client, 'live_load_sample', { trackId, filePath: WAV });
    expect(resultCode(sample)).toBe('BAD_INPUT');
    expect(spy).not.toHaveBeenCalled();
    expect(live.transactionCount).toBe(steps);
  });

  it('live_load_sample removes the Simpler it inserted when Live refuses the file', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const trackId = bass(live);
    live.markFileUnloadable(WAV);
    const res = await callTool(conn.client, 'live_load_sample', {
      trackId,
      filePath: WAV,
      importIntoProject: false,
    });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    expect(text(res)).toContain('was deleted again');
    expect(live.listDevices(trackId)).toHaveLength(0);
  });
});
