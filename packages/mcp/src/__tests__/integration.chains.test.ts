/** Rack chains over the MCP wire: listing, nested resolution, chain mixers and the size cap. */

import { afterEach, describe, expect, it } from 'vitest';
import { FakeLiveBridge, type FakeRackSpec, type TrackId } from '@othmanadi/loophole-core';

import {
  assertNoForbiddenShapes,
  callTool,
  connect,
  resultCode,
  type Connected,
} from './harness.js';

interface WireDevice {
  deviceId: string;
  name: string;
  type: string;
  chainCount?: number;
  samplePath?: string | null;
  chainsTruncated?: boolean;
  chains?: { chainId: string; index: number; receivingNote?: number; devices: WireDevice[] }[];
}

interface ListData {
  trackId: string;
  devices: WireDevice[];
  chainOffset?: number;
  chainLimit?: number;
  _meta?: { loopholeResult?: { truncated?: unknown } };
}

let conn: Connected | undefined;
afterEach(async () => {
  await conn?.close();
  conn = undefined;
});

function drumsTrack(live: FakeLiveBridge): TrackId {
  return live.listTracks().find((track) => track.name === 'Drums')!.id;
}

describe('live_list_devices with chains', () => {
  it('lists the Drum Rack pads with chain references and receiving notes', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_list_devices', {
      trackId: drumsTrack(live),
      includeChains: true,
    });
    assertNoForbiddenShapes(res);
    const data = res.structuredContent as unknown as ListData;
    const rack = data.devices[0]!;
    expect(rack).toMatchObject({ name: 'Drum Rack', type: 'drum-rack', chainCount: 3 });
    expect(rack.chains!.map((chain) => chain.receivingNote)).toEqual([36, 38, 40]);
    expect(rack.chains![0]!.devices[0]).toMatchObject({
      name: 'Simpler',
      samplePath: '/samples/kick.wav',
    });
    expect(data).toMatchObject({ chainOffset: 0, chainLimit: 16 });
  });

  it('lists no chains unless asked', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_list_devices', { trackId: drumsTrack(live) });
    const rack = (res.structuredContent as unknown as ListData).devices[0]!;
    expect(rack.chainCount).toBe(3);
    expect(rack).not.toHaveProperty('chains');
    expect(res.structuredContent).not.toHaveProperty('chainLimit');
  });

  it('reads a device nested two racks deep and writes its parameter', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const listed = await callTool(conn.client, 'live_list_devices', {
      trackId: drumsTrack(live),
      includeChains: true,
    });
    const rack = (listed.structuredContent as unknown as ListData).devices[0]!;
    const reverb = rack.chains![2]!.devices[0]!.chains![0]!.devices[0]!;
    const read = await callTool(conn.client, 'live_get_device_params', {
      deviceId: reverb.deviceId,
    });
    const params = read.structuredContent as { name: string; params: { paramId: string }[] };
    expect(params.name).toBe('Reverb');
    const set = await callTool(conn.client, 'live_set_param', {
      paramId: params.params[0]!.paramId,
      value: 0.8,
    });
    expect(set.isError).not.toBe(true);
    const again = await callTool(conn.client, 'live_get_device_params', {
      deviceId: reverb.deviceId,
    });
    expect((again.structuredContent as { params: { value: number }[] }).params[0]!.value).toBe(0.8);
  });

  it('reports a Simpler sample path from live_get_device_params', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const rack = live.listDevices(drumsTrack(live), { includeChains: true })[0]!;
    const simpler = rack.chains![1]!.devices[0]!;
    const res = await callTool(conn.client, 'live_get_device_params', { deviceId: simpler.id });
    expect(res.structuredContent).toMatchObject({
      type: 'simpler',
      samplePath: '/samples/snare.wav',
    });
  });
});

describe('result size with a big rack', () => {
  function bigRack(chains: number): FakeRackSpec {
    return {
      drum: true,
      chains: Array.from({ length: chains }, (_, i) => ({
        receivingNote: 36 + i,
        devices: ['Simpler', 'Auto Filter', 'Utility'],
      })),
    };
  }

  it('windows a 128-pad rack to 16 chains by default, under the cap, as valid JSON', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(bigRack(128));
    conn = await connect(bridge);
    const res = await callTool(conn.client, 'live_list_devices', { trackId, includeChains: true });
    const data = res.structuredContent as unknown as ListData;
    const rack = data.devices[0]!;
    expect(rack.chainCount).toBe(128);
    expect(rack.chains).toHaveLength(16);
    expect(data._meta?.loopholeResult?.truncated).toBeFalsy();
    expect(JSON.stringify(res).length).toBeLessThan(25_000);
    const reparsed: unknown = JSON.parse(JSON.stringify(res.structuredContent));
    expect(reparsed).toEqual(res.structuredContent);
  });

  it('pages to the rest of the pads with chainOffset', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(bigRack(128));
    conn = await connect(bridge);
    const res = await callTool(conn.client, 'live_list_devices', {
      trackId,
      includeChains: true,
      chainOffset: 112,
    });
    const rack = (res.structuredContent as unknown as ListData).devices[0]!;
    expect(rack.chains!.map((chain) => chain.index)).toEqual(
      Array.from({ length: 16 }, (_, i) => 112 + i),
    );
    expect(rack.chains![0]!.receivingNote).toBe(148);
  });

  it('lists the chains of a rack nested in a pad past the first window', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack({
      drum: true,
      chains: Array.from({ length: 32 }, (_, i) => ({
        receivingNote: 36 + i,
        devices: [{ chains: [{ devices: ['Simpler'] }, { devices: ['Simpler'] }] }],
      })),
    });
    conn = await connect(bridge);
    const res = await callTool(conn.client, 'live_list_devices', {
      trackId,
      includeChains: true,
      chainOffset: 16,
    });
    const rack = (res.structuredContent as unknown as ListData).devices[0]!;
    expect(rack.chains![0]!.index).toBe(16);
    const inner = rack.chains![0]!.devices[0]!;
    expect(inner.chainCount).toBe(2);
    expect(inner.chains).toHaveLength(2);
  });

  it('shrinks a 128-chain request to fit the cap instead of truncating the JSON', async () => {
    const { bridge, trackId } = FakeLiveBridge.withRack(bigRack(128));
    conn = await connect(bridge);
    const res = await callTool(conn.client, 'live_list_devices', {
      trackId,
      includeChains: true,
      chainLimit: 128,
    });
    const data = res.structuredContent as unknown as ListData;
    const rack = data.devices[0]!;
    expect(data._meta?.loopholeResult?.truncated).toBeFalsy();
    expect(rack.chains!.length).toBeLessThan(128);
    expect(rack.chains!.length).toBe(data.chainLimit);
    expect(JSON.stringify(res).length).toBeLessThan(25_000);
    expect(res.content[0]!.text).toContain('shrunk');
  });
});

describe('chain mixer tools', () => {
  async function firstPad(live: FakeLiveBridge): Promise<string> {
    const rack = live.listDevices(drumsTrack(live), { includeChains: true })[0]!;
    return rack.chains![1]!.id;
  }

  it('live_get_chain_mixer returns the pad mixer with no return track labels', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_get_chain_mixer', {
      chainId: await firstPad(live),
    });
    assertNoForbiddenShapes(res);
    const data = res.structuredContent as {
      index: number;
      receivingNote: number;
      volume: { paramId: string; min: number; max: number };
      sends: Record<string, unknown>[];
    };
    expect(data).toMatchObject({ index: 1, receivingNote: 38 });
    expect(data.sends).toHaveLength(2);
    expect(data.sends[0]).not.toHaveProperty('returnTrackId');
  });

  it('live_set_chain_mixer writes volume, pan and a send and reads them back', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const chainId = await firstPad(live);
    const res = await callTool(conn.client, 'live_set_chain_mixer', {
      chainId,
      volume: 0.5,
      panning: 0.25,
      sends: [{ index: 1, value: 0.9 }],
    });
    expect(res.isError).not.toBe(true);
    const read = await callTool(conn.client, 'live_get_chain_mixer', { chainId });
    const data = read.structuredContent as {
      volume: { value: number };
      panning: { value: number };
      sends: { value: number }[];
    };
    expect([data.volume.value, data.panning.value, data.sends[1]!.value]).toEqual([0.5, 0.25, 0.9]);
    expect(data.sends[0]!.value).toBe(0);
  });

  it('refuses an out-of-range value as BAD_INPUT and writes nothing', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const chainId = await firstPad(live);
    const res = await callTool(conn.client, 'live_set_chain_mixer', {
      chainId,
      volume: 0.5,
      panning: 3,
    });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('BAD_INPUT');
    const read = await callTool(conn.client, 'live_get_chain_mixer', { chainId });
    expect((read.structuredContent as { volume: { value: number } }).volume.value).toBe(0.85);
  });

  it('live_get_chain_mixer gives the volume in dB on the measured fader curve', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const res = await callTool(conn.client, 'live_get_chain_mixer', {
      chainId: await firstPad(live),
    });
    const volume = (res.structuredContent as { volume: { value: number; volumeDb: number } })
      .volume;
    expect(volume.value).toBe(0.85);
    expect(volume.volumeDb).toBe(0);
  });

  it('live_set_chain_mixer writes volumeDb on the curve and reads it back', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const chainId = await firstPad(live);
    // -6 dB is internal 0.7 on the linear part (measured on a chain in Live: -6.01 dB).
    const res = await callTool(conn.client, 'live_set_chain_mixer', { chainId, volumeDb: -6 });
    expect(res.isError).not.toBe(true);
    const written = (res.structuredContent as { volume: { value: number; volumeDb: number } })
      .volume;
    expect(written.value).toBeCloseTo(0.7, 6);
    expect(written.volumeDb).toBe(-6);
    // -24.2 dB is below the knee, on the quadratic part (measured on a chain: 0.3 gave -24.22).
    const low = await callTool(conn.client, 'live_set_chain_mixer', { chainId, volumeDb: -24.22 });
    const lowVolume = (low.structuredContent as { volume: { value: number; volumeDb: number } })
      .volume;
    expect(lowVolume.value).toBeCloseTo(0.3, 3);
    expect(lowVolume.volumeDb).toBeCloseTo(-24.22, 1);
  });

  it('live_set_chain_mixer refuses volume and volumeDb together and writes nothing', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const chainId = await firstPad(live);
    const res = await callTool(conn.client, 'live_set_chain_mixer', {
      chainId,
      volume: 0.5,
      volumeDb: -6,
    });
    expect(res.isError).toBe(true);
    const read = await callTool(conn.client, 'live_get_chain_mixer', { chainId });
    expect((read.structuredContent as { volume: { value: number } }).volume.value).toBe(0.85);
  });

  it('a stale chain is STALE_REFERENCE over the wire', async () => {
    const live = FakeLiveBridge.seeded();
    conn = await connect(live);
    const chainId = await firstPad(live);
    const rack = live.listDevices(drumsTrack(live))[0]!;
    await live.deleteDevice(rack.id);
    const res = await callTool(conn.client, 'live_get_chain_mixer', { chainId });
    expect(res.isError).toBe(true);
    expect(resultCode(res)).toBe('STALE_REFERENCE');
  });
});
