/** live_get_last_selection over the MCP wire, against the fake bridge. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge } from '@othmanadi/loophole-core';

import { assertNoForbiddenShapes, callTool, connect, type Connected } from './harness.js';

interface Selection {
  sent: boolean;
  message?: string;
  kind?: string;
  menuScope?: string;
  sequence?: number;
  sentAt?: string;
  ageSeconds?: number;
  stale?: boolean;
  staleReasons?: string[];
  arrangement?: {
    startBeat: number;
    endBeat: number;
    lengthBeats: number;
    tracks: { trackId: string; name: string | null; kind: string | null; stale: boolean }[];
  };
  clipSlots?: { slots: { slotId: string; track: string | null; stale: boolean }[] };
  track?: { name: string | null };
  device?: Record<string, unknown>;
  sample?: Record<string, unknown>;
}

describe('live_get_last_selection over MCP', () => {
  let live: FakeLiveBridge;
  let conn: Connected;

  beforeEach(async () => {
    live = FakeLiveBridge.seeded();
    conn = await connect(live);
  });
  afterEach(async () => {
    await conn.close();
  });

  const call = async (): Promise<{ data: Selection; isError: boolean }> => {
    const res = await callTool(conn.client, 'live_get_last_selection', {});
    assertNoForbiddenShapes(res);
    return { data: res.structuredContent as unknown as Selection, isError: res.isError === true };
  };

  it('is a clear empty result, not an error, when nothing was sent', async () => {
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data.sent).toBe(false);
    expect(data.message).toContain('right-click');
    expect(data.message).toContain('Send to Loophole');
  });

  it('returns an Arrangement selection with resolved names, sequence and age, and no undo step', async () => {
    const tracks = live.getSongOverview().tracks;
    const vocals = tracks.find((t) => t.name === 'Vocals')!.id;
    const steps = live.transactionCount;
    live.recordSelection({
      kind: 'arrangement',
      menuScope: 'AudioTrack.ArrangementSelection',
      startBeat: 4,
      endBeat: 12,
      lanes: [{ trackId: vocals }],
      unmappedLanes: 0,
    });
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data).toMatchObject({
      sent: true,
      kind: 'arrangement',
      menuScope: 'AudioTrack.ArrangementSelection',
      sequence: 1,
      stale: false,
      staleReasons: [],
    });
    expect(data.ageSeconds).toBeGreaterThanOrEqual(0);
    expect(data.arrangement).toMatchObject({ startBeat: 4, endBeat: 12, lengthBeats: 8 });
    expect(data.arrangement?.tracks[0]).toMatchObject({ trackId: vocals, name: 'Vocals' });
    expect(live.transactionCount).toBe(steps);
  });

  it('increments the sequence on every send and reports only the newest', async () => {
    const tracks = live.getSongOverview().tracks;
    live.recordSelection({ kind: 'track', menuScope: 'AudioTrack', trackId: tracks[0]!.id });
    live.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: tracks[1]!.id });
    const { data } = await call();
    expect(data.sequence).toBe(2);
    expect(data.track?.name).toBe(tracks[1]!.name);
  });

  it('flags a deleted track as stale with a reason', async () => {
    const tracks = live.getSongOverview().tracks;
    const bass = tracks.find((t) => t.name === 'Bass')!.id;
    live.recordSelection({ kind: 'track', menuScope: 'MidiTrack', trackId: bass });
    await live.deleteTrack(bass);
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data.stale).toBe(true);
    expect(data.staleReasons?.[0]).toContain('no longer exists');
    expect(data.track?.name).toBeNull();
  });

  it('returns a Drum Rack the user pointed at, with a device reference the device tools accept', async () => {
    const drums = live.getSongOverview().tracks.find((t) => t.name === 'Drums')!.id;
    const rack = live.listDevices(drums)[0]!;
    live.recordSelection({ kind: 'device', menuScope: 'DrumRack', deviceId: rack.id });
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data).toMatchObject({
      kind: 'device',
      menuScope: 'DrumRack',
      sequence: 1,
      stale: false,
    });
    expect(data.device).toMatchObject({
      deviceId: rack.id,
      name: 'Drum Rack',
      type: 'drum-rack',
      trackId: drums,
      track: 'Drums',
      trackRole: 'track',
      chainId: null,
    });
    const params = await callTool(conn.client, 'live_get_device_params', { deviceId: rack.id });
    expect(params.isError).not.toBe(true);
  });

  it('returns a Simpler pad and the sample inside it', async () => {
    const drums = live.getSongOverview().tracks.find((t) => t.name === 'Drums')!.id;
    const pad = live.listDevices(drums, { includeChains: true })[0]!.chains![1]!;
    const simpler = pad.devices[0]!;
    live.recordSelection({ kind: 'device', menuScope: 'Simpler', deviceId: simpler.id });
    let { data } = await call();
    expect(data.device).toMatchObject({ type: 'simpler', chainId: pad.id });
    live.recordSelection({ kind: 'sample', menuScope: 'Sample', deviceId: simpler.id });
    ({ data } = await call());
    expect(data).toMatchObject({ kind: 'sample', menuScope: 'Sample', sequence: 2 });
    expect(data.sample).toMatchObject({
      deviceId: simpler.id,
      device: 'Simpler',
      samplePath: '/samples/snare.wav',
      chainId: pad.id,
      stale: false,
    });
  });

  it('flags a deleted device as stale, with no name', async () => {
    const vocals = live.getSongOverview().tracks.find((t) => t.name === 'Vocals')!.id;
    const eq = live.listDevices(vocals)[0]!;
    live.recordSelection({ kind: 'device', menuScope: 'Simpler', deviceId: eq.id });
    await live.deleteDevice(eq.id);
    const { data, isError } = await call();
    expect(isError).toBe(false);
    expect(data.stale).toBe(true);
    expect(data.device).toMatchObject({ name: null, stale: true });
  });
});
