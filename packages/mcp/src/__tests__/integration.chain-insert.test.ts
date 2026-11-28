/** live_insert_device with a chainId: a device into one rack chain, over the MCP wire. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge, type TrackId } from '@othmanadi/loophole-core';

import { callTool, connect, resultCode, type Connected } from './harness.js';

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

/** The Drums track of the seeded Set and its Drum Rack chains (kick, snare, a third pad). */
function drums(live: FakeLiveBridge): {
  trackId: TrackId;
  chains: { id: string; devices: string[] }[];
} {
  const trackId = live.listTracks().find((track) => track.name === 'Drums')!.id;
  const [rack] = live.listDevices(trackId, { includeChains: true });
  return {
    trackId,
    chains: rack!.chains!.map((chain) => ({
      id: chain.id,
      devices: chain.devices.map((device) => device.name),
    })),
  };
}

describe('live_insert_device into a rack chain', () => {
  it('puts a Compressor on one pad only, in one write, and returns its parameters', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const before = drums(live).chains;
    const snare = before[1]!;
    const steps = live.transactionCount;
    const res = await callTool(conn.client, 'live_insert_device', {
      chainId: snare.id,
      deviceName: 'Compressor',
      index: 1,
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      chainId: snare.id,
      device: { name: 'Compressor' },
      params: [{ name: 'Threshold', value: -12, min: -60, max: 0 }],
    });
    expect(res.structuredContent).not.toHaveProperty('trackId');
    expect(live.transactionCount).toBe(steps + 1);
    expect(drums(live).chains.map((chain) => chain.devices)).toEqual([
      before[0]!.devices,
      [...snare.devices, 'Compressor'],
      before[2]!.devices,
    ]);
  });

  it('still inserts onto a track with trackId', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { trackId } = drums(live);
    const res = await callTool(conn.client, 'live_insert_device', {
      trackId,
      deviceName: 'Reverb',
      index: 1,
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ trackId, device: { name: 'Reverb' } });
    expect(res.structuredContent).not.toHaveProperty('chainId');
  });

  it('refuses both targets, or neither, without touching Live', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const { trackId, chains } = drums(live);
    const both = await callTool(conn.client, 'live_insert_device', {
      trackId,
      chainId: chains[0]!.id,
      deviceName: 'Reverb',
      index: 0,
    });
    expect(both.isError).toBe(true);
    expect(JSON.stringify(both.content)).toContain('Name exactly one of trackId or chainId');
    const neither = await callTool(conn.client, 'live_insert_device', {
      deviceName: 'Reverb',
      index: 0,
    });
    expect(neither.isError).toBe(true);
    expect(live.transactionCount).toBe(0);
  });

  it('returns Live refusing a second instrument in a pad with a hint that says why', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const kick = drums(live).chains[0]!;
    const res = await callTool(conn.client, 'live_insert_device', {
      chainId: kick.id,
      deviceName: 'Operator',
      index: 1,
    });
    expect(resultCode(res)).toBe('SDK_REJECTED');
    const text = JSON.stringify(res.content);
    expect(text).toContain('Failed to insert device');
    expect(text).toContain('second instrument');
    expect(drums(live).chains[0]!.devices).toEqual(kick.devices);
  });

  it('refuses an index past the end of the chain up front', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const kick = drums(live).chains[0]!;
    const res = await callTool(conn.client, 'live_insert_device', {
      chainId: kick.id,
      deviceName: 'Reverb',
      index: 3,
    });
    expect(resultCode(res)).toBe('BAD_INPUT');
    expect(live.transactionCount).toBe(0);
  });
});
